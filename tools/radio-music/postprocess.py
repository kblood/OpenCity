#!/usr/bin/env python
"""Post-process raw takes: trim silence, normalise to -14 LUFS (2-pass loudnorm), encode
.opus (96 kbps) + .mp3 fallback into output/<station>/, run automatic QA, write review.md.

  python postprocess.py --station synthwave
  python postprocess.py --all
  python postprocess.py --station synthwave --fade-out 3     # optional: add a 3 s fade-out (default: off)

The QA numbers are mechanical (clipping, silence, ending, duration, loudness). They say
NOTHING about musical quality / vocal clarity / lyric accuracy - that needs a human ear.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
import pyloudnorm as pyln
import soundfile as sf

ROOT = Path(__file__).resolve().parent
FFMPEG = os.environ.get("FFMPEG_BIN") or next(
    iter(sorted(Path("C:/Tools/ffmpeg").glob("*/bin/ffmpeg.exe"))), None
) or "ffmpeg"
FFMPEG = str(FFMPEG)
FORMATS_USED: list[str] = []
LEN_RANGE = [100.0, 200.0]

TARGET_LUFS = -14.0
TARGET_TP = -1.5       # leaves headroom for lossy-codec overshoot
TARGET_LRA = 11.0
SIL_THRESH_DB = -50.0  # RMS threshold for "silence"
LONG_SILENCE_S = 2.0   # interior gap that gets flagged
EDGE_SILENCE_S = 1.0   # leading/trailing silence flagged above this
MIN_DUR_S, MAX_DUR_S = 100.0, 200.0
# encoders: key -> (extension, ffmpeg codec args)
FORMATS = {
    "opus": ("opus", ["-c:a", "libopus", "-b:a", "96k", "-vbr", "on", "-application", "audio", "-ar", "48000"]),
    "mp3": ("mp3", ["-c:a", "libmp3lame", "-b:a", "160k", "-ar", "48000", "-id3v2_version", "3"]),
    "ogg": ("ogg", ["-c:a", "libvorbis", "-q:a", "3", "-ar", "44100"]),   # Ogg Vorbis ~110-125 kbps VBR (game manifest)
}


def run(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")


# --------------------------------------------------------------------------- analysis
def frame_rms_db(x: np.ndarray, sr: int, win_s=0.05) -> np.ndarray:
    n = int(sr * win_s)
    mono = x.mean(axis=1) if x.ndim == 2 else x
    nfr = len(mono) // n
    fr = mono[: nfr * n].reshape(nfr, n)
    rms = np.sqrt((fr**2).mean(axis=1) + 1e-12)
    return 20 * np.log10(rms + 1e-12)


def runs(mask: np.ndarray):
    """yield (start, end) index pairs of True runs (end exclusive)."""
    if not mask.any():
        return
    d = np.diff(np.concatenate([[0], mask.astype(np.int8), [0]]))
    for s, e in zip(np.where(d == 1)[0], np.where(d == -1)[0]):
        yield int(s), int(e)


def analyse_raw(path: Path, requested_s: float) -> dict:
    x, sr = sf.read(str(path), dtype="float32", always_2d=True)
    dur = len(x) / sr
    peak = float(np.abs(x).max())
    peak_db = 20 * np.log10(peak + 1e-12)

    # clipping: runs of >=3 consecutive samples at/near full scale
    clip = (np.abs(x) >= 0.999).any(axis=1)
    clip_runs = [r for r in runs(clip) if r[1] - r[0] >= 3]
    clipped_samples = int(clip.sum())

    lufs = float(pyln.Meter(sr).integrated_loudness(x))

    db = frame_rms_db(x, sr)
    fr = 0.05
    silent = db < SIL_THRESH_DB
    lead = trail = 0.0
    if silent.any():
        nz = np.where(~silent)[0]
        if len(nz) == 0:
            lead = trail = dur
        else:
            lead = nz[0] * fr
            trail = (len(silent) - 1 - nz[-1]) * fr
    interior = []
    for s, e in runs(silent):
        if s * fr <= lead + 1e-6 or e * fr >= dur - trail - 1e-6:
            continue
        if (e - s) * fr >= LONG_SILENCE_S:
            interior.append((round(s * fr, 2), round((e - s) * fr, 2)))

    # ending: is the music still at full level on the last 250 ms? (no decay/fade)
    body = db[~silent] if (~silent).any() else db
    body_med = float(np.median(body))
    tail_idx = max(0, len(db) - 5 - int(trail / fr))
    tail_db = float(db[tail_idx : tail_idx + 5].mean()) if len(db) else -120.0
    tail_drop = body_med - tail_db        # dB below typical level at the end (bigger = softer ending)
    # level over the last 2 s vs the body, to tell "fade/decay" from a hard cut
    last2 = float(db[max(0, len(db) - 40 - int(trail / fr)) : len(db) - int(trail / fr)].mean()) if len(db) else -120

    # dynamics: short-term loudness spread (flat = static loop, huge = sparse)
    st = db[~silent]
    spread = float(np.percentile(st, 90) - np.percentile(st, 10)) if len(st) else 0.0

    return dict(
        duration_s=round(dur, 2), sr=sr, channels=int(x.shape[1]),
        peak_dbfs=round(peak_db, 2), clipped_samples=clipped_samples,
        clip_runs=len(clip_runs), clipped_pct=round(100 * clipped_samples / len(x), 4),
        lufs_raw=round(lufs, 2),
        lead_silence_s=round(lead, 2), trail_silence_s=round(trail, 2),
        interior_silences=interior,
        tail_drop_db=round(tail_drop, 1), last2s_drop_db=round(body_med - last2, 1),
        loudness_spread_db=round(spread, 1),
    )


def make_flags(a: dict, requested_s: float, min_dur: float = MIN_DUR_S, max_dur: float = MAX_DUR_S) -> list[str]:
    f = []
    if a["clip_runs"] >= 5 or a["clipped_pct"] > 0.01:
        f.append(f"CLIPPING ({a['clip_runs']} runs, {a['clipped_pct']}% of samples)")
    elif a["clip_runs"] > 0:
        f.append(f"minor clipping ({a['clip_runs']} runs)")
    for s, d in a["interior_silences"]:
        f.append(f"LONG SILENCE {d}s at {s}s")
    if a["lead_silence_s"] > EDGE_SILENCE_S:
        f.append(f"leading silence {a['lead_silence_s']}s")
    if a["trail_silence_s"] > EDGE_SILENCE_S:
        f.append(f"trailing silence {a['trail_silence_s']}s")
    if a["tail_drop_db"] < 8 and a["last2s_drop_db"] < 8:
        f.append("ABRUPT ENDING (still at full level on the last samples - hard cut, no fade/decay)")
    elif a["tail_drop_db"] < 8:
        f.append("abrupt-ish ending (tail level close to body level)")
    d = a["duration_s"]
    if d < min_dur:
        f.append(f"TOO SHORT ({d}s)")
    if d > max_dur:
        f.append(f"TOO LONG ({d}s)")
    if requested_s and abs(d - requested_s) / requested_s > 0.05:
        f.append(f"duration {d}s differs from requested {requested_s:.0f}s")
    if a["loudness_spread_db"] < 4:
        f.append(f"very flat dynamics (p90-p10 = {a['loudness_spread_db']} dB) - possible static loop")
    if a["lufs_raw"] < -26:
        f.append(f"very quiet raw level ({a['lufs_raw']} LUFS)")
    return f


# --------------------------------------------------------------------------- ffmpeg
def af_chain(fade_out: float, dur_after_trim: float | None = None) -> str:
    # trim leading silence (keep 50 ms) and trailing silence (keep 300 ms); interior gaps untouched
    chain = (
        f"silenceremove=start_periods=1:start_threshold={SIL_THRESH_DB}dB:start_silence=0.05,"
        f"areverse,"
        f"silenceremove=start_periods=1:start_threshold={SIL_THRESH_DB}dB:start_silence=0.3,"
        f"areverse"
    )
    return chain


def loudnorm_pass1(src: Path, fade_out: float) -> dict:
    flt = af_chain(fade_out) + f",loudnorm=I={TARGET_LUFS}:TP={TARGET_TP}:LRA={TARGET_LRA}:print_format=json"
    r = run([FFMPEG, "-hide_banner", "-nostats", "-i", str(src), "-af", flt, "-f", "null", "-"])
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", r.stderr, re.S)
    if not m:
        raise RuntimeError("loudnorm pass 1 failed:\n" + r.stderr[-1500:])
    return json.loads(m.group(0))


def encode(src: Path, dst: Path, m: dict, codec_args: list[str], fade_out: float, trimmed_dur: float):
    flt = af_chain(fade_out) + (
        f",loudnorm=I={TARGET_LUFS}:TP={TARGET_TP}:LRA={TARGET_LRA}"
        f":measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}"
        f":measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true"
    )
    # tiny fades remove clicks at the trim points; optional longer fade-out
    fo = max(fade_out, 0.04)
    flt += f",afade=t=in:d=0.01,afade=t=out:st={max(trimmed_dur - fo, 0):.3f}:d={fo}"
    r = run([FFMPEG, "-hide_banner", "-nostats", "-y", "-i", str(src), "-af", flt, "-map_metadata", "-1", *codec_args, str(dst)])
    if r.returncode != 0:
        raise RuntimeError(f"ffmpeg failed for {dst.name}:\n{r.stderr[-1500:]}")


def measure_file(path: Path) -> dict:
    """integrated loudness + true peak of an encoded file, decoded back."""
    r = run([FFMPEG, "-hide_banner", "-nostats", "-i", str(path), "-af", "ebur128=peak=true", "-f", "null", "-"])
    t = r.stderr
    i = re.findall(r"\bI:\s+(-?[\d.]+) LUFS", t)
    p = re.findall(r"Peak:\s+(-?[\d.]+) dBFS", t)
    lra = re.findall(r"\bLRA:\s+(-?[\d.]+) LU", t)
    dm = re.findall(r"Duration: (\d+):(\d+):([\d.]+)", t)
    dur = None
    if dm:
        h, mi, s = dm[0]
        dur = round(int(h) * 3600 + int(mi) * 60 + float(s), 2)
    return dict(
        lufs=float(i[-1]) if i else None, true_peak_dbtp=float(p[-1]) if p else None,
        lra=float(lra[-1]) if lra else None, duration_s=dur,
    )


# --------------------------------------------------------------------------- main
def process_station(station: str, raw_root: Path, out_root: Path, fade_out: float, force: bool, formats: list[str], min_dur: float, max_dur: float):
    meta_p = raw_root / station / "meta.json"
    if not meta_p.exists():
        sys.exit(f"missing {meta_p} (run generate.py first)")
    meta = json.loads(meta_p.read_text(encoding="utf-8"))
    out_dir = out_root / station
    out_dir.mkdir(parents=True, exist_ok=True)
    rows = []
    for e in meta["takes"]:
        raw = raw_root / station / e["file"]
        if not raw.exists():
            continue
        stem = raw.stem
        outs = {k: out_dir / f"{stem}.{FORMATS[k][0]}" for k in formats}
        print(f"[{station}] {stem}")
        a = analyse_raw(raw, e.get("duration_requested_s", 0))
        flags = make_flags(a, e.get("duration_requested_s", 0), min_dur, max_dur)
        if force or not all(p.exists() for p in outs.values()):
            m = loudnorm_pass1(raw, fade_out)
            trimmed = max(a["duration_s"] - max(a["lead_silence_s"] - 0.05, 0) - max(a["trail_silence_s"] - 0.3, 0), 1)
            for k, dst in outs.items():
                encode(raw, dst, m, FORMATS[k][1], fade_out, trimmed)
        files, post_flags = {}, []
        for k, dst in outs.items():
            mm = measure_file(dst)
            files[k] = dict(file=dst.name, kb=round(dst.stat().st_size / 1024), **mm)
            kbps = round(files[k]["kb"] * 1024 * 8 / max(mm["duration_s"] or 1, 1) / 1000)
            files[k]["avg_kbps"] = kbps
        main = files[formats[0]]
        if main["lufs"] is not None and abs(main["lufs"] - TARGET_LUFS) > 1.0:
            post_flags.append(f"post-norm loudness {main['lufs']} LUFS off target {TARGET_LUFS} (limited by true-peak ceiling / LRA)")
        if main["true_peak_dbtp"] is not None and main["true_peak_dbtp"] > -0.5:
            post_flags.append(f"true peak {main['true_peak_dbtp']} dBTP")
        rows.append(dict(entry=e, analysis=a, flags=flags + post_flags, files=files, main=main))
        e["postprocess"] = dict(
            raw_analysis=a, flags=flags + post_flags,
            files=files,
            target_lufs=TARGET_LUFS, true_peak_ceiling_db=TARGET_TP, fade_out_s=fade_out,
            processed_at=dt.datetime.now().isoformat(timespec="seconds"),
        )
    # meta.json for the shipped files (generation info + post-process info)
    (out_dir / "meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    (out_dir / "playlist.m3u8").write_text(
        "#EXTM3U\n" + "".join(f"{r['main']['file']}\n" for r in rows), encoding="utf-8")
    return meta, rows


def write_review(results: dict, path: Path, fade_out: float):
    L = []
    L.append("# Radio music - automatic quality pass\n")
    L.append(f"_Generated {dt.datetime.now():%Y-%m-%d %H:%M} by `postprocess.py`._\n")
    L.append("**Read this first:** every number below is mechanical (clipping, silence, ending, length, loudness). "
             "I cannot hear the audio, so this says **nothing about musical quality, vocal intelligibility, lyric accuracy, "
             "or whether a take sounds good**. Treat flags as 'check this one first', and rely on your ears for the rest.\n")
    L.append("## Method\n")
    L.append(f"- Raw takes: 48 kHz stereo 16-bit WAV straight from ACE-Step v1 (`raw/<station>/`).\n"
             f"- Normalisation: two-pass EBU R128 `loudnorm` to **{TARGET_LUFS} LUFS**, true-peak ceiling {TARGET_TP} dBTP, linear mode.\n"
             f"- Silence trim: leading silence cut to 50 ms, trailing to 300 ms (threshold {SIL_THRESH_DB} dB RMS); interior gaps are NOT removed, only flagged (>= {LONG_SILENCE_S}s).\n"
             f"- 10 ms fade-in / 40 ms fade-out on every file to avoid clicks at trim points" + (f"; plus a {fade_out}s fade-out." if fade_out else "; **no** musical fade-out added (so hard-cut endings are audible as-is).") + "\n"
             f"- Encodes: {', '.join(FORMATS_USED)} (tags stripped).\n"
             f"- Flag thresholds: clipping = runs of >=3 full-scale samples (flag at >=5 runs); length OK between {LEN_RANGE[0]:.0f}-{LEN_RANGE[1]:.0f}s and within 5% of requested; "
             f"'abrupt ending' = level over the last 250 ms is within 8 dB of the track's median level.\n")
    for station, (meta, rows) in results.items():
        L.append(f"\n## {meta.get('station_name', station)}  (`{station}`)\n")
        n_flag = sum(1 for r in rows if r["flags"])
        L.append(f"{len(rows)} takes, {n_flag} with at least one flag. Files: `output/{station}/`.\n")
        L.append("| take | kind | len (s) | raw LUFS | raw peak | clip runs | lead/trail sil (s) | tail drop (dB) | final LUFS / dBTP | size KB (kbps) | flags |")
        L.append("|---|---|---|---|---|---|---|---|---|---|---|")
        for r in rows:
            e, a, o = r["entry"], r["analysis"], r["main"]
            sizes = " / ".join(f"{v['kb']} ({v['avg_kbps']})" for v in r["files"].values())
            kind = "inst" if e["instrumental"] else "vocal"
            L.append(f"| {Path(e['file']).stem} | {kind} | {a['duration_s']} | {a['lufs_raw']} | {a['peak_dbfs']} | {a['clip_runs']} | "
                     f"{a['lead_silence_s']}/{a['trail_silence_s']} | {a['tail_drop_db']} | {o['lufs']} / {o['true_peak_dbtp']} | {sizes} | "
                     f"{'; '.join(r['flags']) if r['flags'] else '-'} |")
        L.append("\n### Per-take notes\n")
        for r in rows:
            e, a = r["entry"], r["analysis"]
            L.append(f"**{Path(e['file']).stem}** - _{e['title']}_ ({'instrumental' if e['instrumental'] else 'vocal'}, seed {e['seed']})")
            L.append(f"- prompt: `{e['prompt']}`")
            L.append(f"- generated in {e['gen_seconds']} s ({e['gen_seconds_per_audio_minute']} s per audio-minute), VRAM torch-peak {e['vram_peak_torch_allocated_gb']} GB")
            notes = []
            if r["flags"]:
                notes += [f"FLAG: {x}" for x in r["flags"]]
            else:
                notes.append("no automatic flags")
            if a["interior_silences"]:
                notes.append("interior gaps (start s, length s): " + ", ".join(f"({s},{d})" for s, d in a["interior_silences"]))
            notes.append(f"loudness spread p90-p10 {a['loudness_spread_db']} dB; raw {a['lufs_raw']} LUFS -> {r['main']['lufs']} LUFS final; LRA {r['main']['lra']} LU")
            if not e["instrumental"]:
                notes.append("TO CHECK BY EAR: are the vocals intelligible and singing the supplied lyrics (not mumbling/garbled), does the vocal run for the whole track, is the hook memorable")
            else:
                notes.append("TO CHECK BY EAR: no stray vocals/humming in an instrumental; groove and arrangement hold up for the full length")
            for n in notes:
                L.append(f"- {n}")
            L.append("")
    path.write_text("\n".join(L), encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--station", action="append")
    g.add_argument("--all", action="store_true")
    ap.add_argument("--raw-dir", default=str(ROOT / "raw"))
    ap.add_argument("--out-dir", default=str(ROOT / "output"))
    ap.add_argument("--review", default=str(ROOT / "review.md"))
    ap.add_argument("--fade-out", type=float, default=0.0, help="optional musical fade-out in seconds (default 0 = off)")
    ap.add_argument("--force", action="store_true", help="re-encode even if outputs exist")
    ap.add_argument("--lufs", type=float, default=-14.0, help="loudness target (default -14; the game manifest wants -16)")
    ap.add_argument("--formats", default="opus,mp3", help="comma list from: " + ",".join(FORMATS) + " (first one is the 'main' file)")
    ap.add_argument("--min-dur", type=float, default=MIN_DUR_S)
    ap.add_argument("--max-dur", type=float, default=MAX_DUR_S)
    args = ap.parse_args()

    global TARGET_LUFS
    TARGET_LUFS = args.lufs
    formats = args.formats.split(",")
    FORMATS_USED[:] = [f"{k} ({FORMATS[k][1][FORMATS[k][1].index('-c:a')+1]})" for k in formats]
    LEN_RANGE[:] = [args.min_dur, args.max_dur]
    raw_root, out_root = Path(args.raw_dir), Path(args.out_dir)
    stations = sorted(p.name for p in raw_root.iterdir() if (p / "meta.json").exists()) if args.all else args.station
    results = {}
    for st in stations:
        results[st] = process_station(st, raw_root, out_root, args.fade_out, args.force, formats, args.min_dur, args.max_dur)
    write_review(results, Path(args.review), args.fade_out)
    print(f"\nreview written to {args.review}")


if __name__ == "__main__":
    main()
