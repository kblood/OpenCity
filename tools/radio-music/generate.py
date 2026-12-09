#!/usr/bin/env python
"""Batch music generator for the OpenCity car radio (ACE-Step v1, Apache-2.0).

Reads prompt sheets  stations/<station>.yaml  and writes
  raw/<station>/<track_id>_t<take>.wav   (48 kHz stereo, straight from the model)
  raw/<station>/meta.json                (prompt, lyrics, seed, model, version, licence, timings, VRAM)

Resumable: takes whose WAV already exists AND is listed in meta.json are skipped
(use --force to regenerate).  Seeds are deterministic per (station, track, take),
so a "test batch" (--max-tracks 4 --takes 2) is a strict subset of the full batch.

Examples
  python generate.py --station synthwave --max-tracks 4 --takes 2     # test batch
  python generate.py --all                                            # full batch
  python generate.py --station jazz --tracks lobby_lights --takes 1
  python generate.py --all --dry-run                                  # list what would run
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import subprocess
import sys
import threading
import time
import zlib
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent
STATIONS_DIR = ROOT / "stations"
RAW_DIR = ROOT / "raw"
MODEL_DIR = ROOT / "models" / "ACE-Step-v1-3.5B"
MODEL_INFO = json.loads((ROOT / "MODEL_INFO.json").read_text(encoding="utf-8"))

# ACE-Step recommended defaults (README / examples/default)
DEFAULT_PARAMS = dict(
    infer_step=60,
    guidance_scale=15.0,
    scheduler_type="euler",
    cfg_type="apg",
    omega_scale=10.0,
    guidance_interval=0.5,
    guidance_interval_decay=0.0,
    min_guidance_scale=3.0,
    use_erg_tag=True,
    use_erg_lyric=True,
    use_erg_diffusion=True,
)


# --------------------------------------------------------------------------- helpers
def load_sheet(station: str) -> dict:
    path = STATIONS_DIR / f"{station}.yaml"
    if not path.exists():
        sys.exit(f"No prompt sheet: {path}")
    sheet = yaml.safe_load(path.read_text(encoding="utf-8"))
    sheet.setdefault("id", station)
    return sheet


def list_stations() -> list[str]:
    return sorted(p.stem for p in STATIONS_DIR.glob("*.yaml") if not p.stem.startswith("_"))


def seed_for(station: str, track: str, take: int) -> int:
    return zlib.crc32(f"{station}/{track}/{take}".encode()) % (2**31 - 1)


def build_prompt(sheet: dict, track: dict) -> str:
    parts: list[str] = []
    parts += list(sheet.get("genre_tags", []))
    parts += list(track.get("tags", []))
    bpm = track.get("tempo_bpm", sheet.get("tempo_bpm"))
    if bpm:
        parts.append(f"{bpm} bpm")
    mood = track.get("mood", sheet.get("mood"))
    if mood:
        parts += [mood] if isinstance(mood, str) else list(mood)
    if track.get("instrumental"):
        parts.append("instrumental")
    # de-dup, keep order
    seen, out = set(), []
    for p in parts:
        k = str(p).strip().lower()
        if k and k not in seen:
            seen.add(k)
            out.append(str(p).strip())
    return ", ".join(out)


def build_lyrics(track: dict) -> str:
    if track.get("instrumental"):
        return "[instrumental]"
    lyr = (track.get("lyrics") or "").strip()
    if not lyr:
        sys.exit(f"Track {track.get('id')} has no lyrics and is not instrumental")
    return lyr


def git_head(path: Path) -> str:
    try:
        return subprocess.check_output(["git", "-C", str(path), "rev-parse", "HEAD"], text=True).strip()
    except Exception:
        return MODEL_INFO.get("code_commit", "unknown")


class VramPoller(threading.Thread):
    """Samples whole-device memory.used via nvidia-smi (includes other processes' baseline)."""

    def __init__(self, interval=1.0):
        super().__init__(daemon=True)
        self.interval, self.peak_mib, self._stop_evt = interval, 0, threading.Event()

    def run(self):
        while not self._stop_evt.is_set():
            try:
                out = subprocess.check_output(
                    ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], text=True
                )
                self.peak_mib = max(self.peak_mib, int(out.strip().splitlines()[0]))
            except Exception:
                pass
            self._stop_evt.wait(self.interval)

    def stop(self):
        self._stop_evt.set()
        self.join(timeout=3)


def gpu_baseline_mib() -> int:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], text=True
        )
        return int(out.strip().splitlines()[0])
    except Exception:
        return -1



def _patch_torchaudio_save():
    """torchaudio>=2.9 dropped the soundfile backend (now needs torchcodec). ACE-Step calls
    torchaudio.save(..., backend="soundfile"); route that to the soundfile package instead
    so we don't have to edit the upstream source tree."""
    import soundfile as sf
    import torchaudio

    def save(uri, src, sample_rate, channels_first=True, format=None, backend=None, **kw):
        data = src.detach().cpu().float().numpy()
        if channels_first and data.ndim == 2:
            data = data.T
        sf.write(str(uri), data, int(sample_rate), subtype="PCM_16", format=(format or "wav").upper())

    torchaudio.save = save

# --------------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--station", action="append", help="station id (stations/<id>.yaml); repeatable")
    g.add_argument("--all", action="store_true", help="every sheet in stations/")
    ap.add_argument("--tracks", help="comma-separated track ids to include")
    ap.add_argument("--max-tracks", type=int, help="only the first N tracks of each sheet (test batch)")
    ap.add_argument("--takes", type=int, help="override takes per track")
    ap.add_argument("--duration", type=float, help="override duration (s) for every track (e.g. 30 for a smoke test)")
    ap.add_argument("--steps", type=int, help="override infer_step (default 60)")
    ap.add_argument("--raw-dir", default=str(RAW_DIR))
    ap.add_argument("--force", action="store_true", help="regenerate even if the take exists")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--overlapped-decode", action="store_true", help="lower VRAM decode for long clips")
    ap.add_argument("--cpu-offload", action="store_true")
    args = ap.parse_args()

    stations = list_stations() if args.all else args.station
    wanted_tracks = set(args.tracks.split(",")) if args.tracks else None
    raw_root = Path(args.raw_dir)

    # ---- plan
    jobs = []  # (sheet, track, take)
    for st in stations:
        sheet = load_sheet(st)
        tracks = sheet["tracks"]
        if args.max_tracks:
            tracks = tracks[: args.max_tracks]
        if wanted_tracks:
            tracks = [t for t in tracks if t["id"] in wanted_tracks]
        for t in tracks:
            takes = args.takes or t.get("takes") or sheet.get("takes", 2)
            for k in range(1, takes + 1):
                jobs.append((sheet, t, k))

    def out_path(sheet, t, k):
        return raw_root / sheet["id"] / f"{t['id']}_t{k}.wav"

    todo = [j for j in jobs if args.force or not out_path(*j).exists()]
    print(f"[plan] {len(jobs)} takes requested, {len(jobs) - len(todo)} already exist, {len(todo)} to generate")
    for sheet, t, k in todo:
        dur = args.duration or t.get("duration") or sheet.get("duration", 150)
        print(f"   {sheet['id']:<10} {t['id']:<22} take {k}  {dur:>5.0f}s  {'(inst)' if t.get('instrumental') else '(vocal)'}")
    if args.dry_run or not todo:
        return

    # ---- load model (once)
    import torch
    _patch_torchaudio_save()
    from acestep.pipeline_ace_step import ACEStepPipeline

    baseline_mib = gpu_baseline_mib()
    t0 = time.time()
    pipe = ACEStepPipeline(
        checkpoint_dir=str(MODEL_DIR),
        dtype="bfloat16",
        torch_compile=False,
        cpu_offload=args.cpu_offload,
        overlapped_decode=args.overlapped_decode,
    )
    pipe.load_checkpoint(str(MODEL_DIR))
    load_s = time.time() - t0
    print(f"[model] loaded in {load_s:.1f}s; torch {torch.__version__}, {torch.cuda.get_device_name(0)}")

    code_commit = git_head(ROOT / "src" / "ACE-Step")
    meta_cache: dict[str, dict] = {}

    def meta_for(sheet):
        sid = sheet["id"]
        if sid not in meta_cache:
            mp = raw_root / sid / "meta.json"
            if mp.exists():
                meta_cache[sid] = json.loads(mp.read_text(encoding="utf-8"))
            else:
                meta_cache[sid] = {"station": sid, "station_name": sheet.get("name"), "takes": []}
            meta_cache[sid].update(
                {
                    "station_name": sheet.get("name"),
                    "tagline": sheet.get("tagline"),
                    "model": {
                        "name": MODEL_INFO["name"],
                        "hf_repo": MODEL_INFO["hf_repo"],
                        "version": MODEL_INFO["hf_commit"],
                        "licence": MODEL_INFO["licence"],
                        "code_repo": MODEL_INFO["code_repo"],
                        "code_commit": code_commit,
                        "code_licence": MODEL_INFO["code_licence"],
                    },
                    "licence_note": "Output generated with ACE-Step v1 (Apache-2.0 code + weights). Lyrics/prompts are original, written for OpenCity.",
                    "torch": torch.__version__,
                    "gpu": torch.cuda.get_device_name(0),
                }
            )
        return meta_cache[sid]

    # ---- generate
    for n, (sheet, t, k) in enumerate(todo, 1):
        sid = sheet["id"]
        dur = float(args.duration or t.get("duration") or sheet.get("duration", 150))
        prompt = build_prompt(sheet, t)
        lyrics = build_lyrics(t)
        seed = seed_for(sid, t["id"], k)
        params = dict(DEFAULT_PARAMS)
        params.update(sheet.get("params", {}) or {})
        params.update(t.get("params", {}) or {})
        if args.steps:
            params["infer_step"] = args.steps
        wav = out_path(sheet, t, k)
        wav.parent.mkdir(parents=True, exist_ok=True)

        print(f"\n[{n}/{len(todo)}] {sid}/{t['id']} take {k} seed={seed} dur={dur:.0f}s\n   prompt: {prompt}")
        torch.cuda.synchronize()
        torch.cuda.reset_peak_memory_stats()
        poll = VramPoller()
        poll.start()
        t1 = time.time()
        result = pipe(
            format="wav",
            audio_duration=dur,
            prompt=prompt,
            lyrics=lyrics,
            manual_seeds=[seed],
            save_path=str(wav),
            batch_size=1,
            **params,
        )
        torch.cuda.synchronize()
        gen_s = time.time() - t1
        poll.stop()

        info = result[-1] if isinstance(result[-1], dict) else {}
        side = wav.with_name(wav.stem + "_input_params.json")
        if side.exists():
            side.unlink()  # everything in it is recorded in meta.json

        entry = {
            "file": f"{wav.name}",
            "track_id": t["id"],
            "title": t.get("title", t["id"]),
            "take": k,
            "seed": seed,
            "instrumental": bool(t.get("instrumental")),
            "prompt": prompt,
            "lyrics": lyrics,
            "duration_requested_s": dur,
            "params": params,
            "model": MODEL_INFO["name"],
            "model_version": MODEL_INFO["hf_commit"],
            "licence": MODEL_INFO["licence"],
            "gen_seconds": round(gen_s, 2),
            "gen_seconds_per_audio_minute": round(gen_s / (dur / 60.0), 2),
            "realtime_factor": round(dur / gen_s, 2),
            "pipeline_timecosts": info.get("timecosts"),
            "vram_peak_torch_allocated_gb": round(torch.cuda.max_memory_allocated() / 2**30, 2),
            "vram_peak_torch_reserved_gb": round(torch.cuda.max_memory_reserved() / 2**30, 2),
            "vram_peak_device_used_gb": round(poll.peak_mib / 1024, 2),
            "vram_baseline_other_procs_gb": round(baseline_mib / 1024, 2),
            "generated_at": dt.datetime.now().isoformat(timespec="seconds"),
        }
        print(f"   done in {gen_s:.1f}s ({entry['gen_seconds_per_audio_minute']} s per audio-minute), "
              f"VRAM torch peak {entry['vram_peak_torch_allocated_gb']} GB, device peak {entry['vram_peak_device_used_gb']} GB")

        meta = meta_for(sheet)
        meta["takes"] = [e for e in meta["takes"] if e["file"] != entry["file"]] + [entry]
        meta["takes"].sort(key=lambda e: e["file"])
        meta["model_load_seconds"] = round(load_s, 1)
        (raw_root / sid / "meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")

    print("\n[done]")


if __name__ == "__main__":
    main()
