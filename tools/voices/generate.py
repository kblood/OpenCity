#!/usr/bin/env python3
"""Generate OpenCity's NPC voice pack (lane V1) with Kokoro-82M, a local, Apache-2.0 text-to-speech model.

    python tools/voices/generate.py --models <dir with kokoro-v1.0.onnx and voices-v1.0.bin> [--jobs 4] [--only f_adult]

Writes public/audio/voices/<voice>/<category>/<line>.opus (Ogg Opus, mono 24 kHz, about 19 kbit/s), manifest.json and
LICENSE.txt. The pack is read by the GameSystems barks loader (loadVoiceManifest); no game code changes when it is remade.

Needs: pip install kokoro-onnx soundfile pyloudnorm numpy scipy (kokoro-onnx is MIT; it phonemises with espeak-ng through
espeakng-loader at generation time only; nothing of espeak ships in the pack). Model files: the kokoro-onnx v1.0 release
(kokoro-v1.0.onnx, voices-v1.0.bin), which are converted from hexgrad/Kokoro-82M (Apache-2.0). Keep them outside the repo.

Every voice is a stock Kokoro voice (or a blend of two), sometimes pitch-shifted and slowed for age or build. No voice is
cloned from a real person. All line text (tools/voices/lines.json) is original, written for OpenCity.
"""
import argparse
import hashlib
import json
import os
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor
from fractions import Fraction

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(REPO, 'public', 'audio', 'voices')
SR = 24000
OPUS_LEVEL = 0.96            # libsndfile compression level for Opus: about 19 kbit/s for speech
TARGET_LUFS = -19.0          # calm lines; shouted lines sit 3 dB hotter
PEAK = 10 ** (-1.0 / 20)     # -1 dBFS ceiling

# id: sex, age (0..1), build (-1..1), tags, kokoro voices {name: weight}, language, speed, pitch factor (<1 lower)
VOICES = {
    'f_young':       dict(sex='female', age=0.2, build=-0.3, tags=[], mix={'af_bella': 1.0}, lang='en-us', speed=1.04, pitch=1.03),
    'f_adult':       dict(sex='female', age=0.42, build=0.1, tags=[], mix={'af_heart': 1.0}, lang='en-us', speed=1.0, pitch=1.0),
    'f_adult_b':     dict(sex='female', age=0.5, build=0.2, tags=[], mix={'bf_emma': 1.0}, lang='en-gb', speed=1.0, pitch=0.99),
    'f_old':         dict(sex='female', age=0.78, build=0.2, tags=[], mix={'af_sarah': 0.7, 'bf_isabella': 0.3}, lang='en-us', speed=0.9, pitch=0.94),
    'm_young':       dict(sex='male', age=0.2, build=-0.2, tags=[], mix={'am_puck': 1.0}, lang='en-us', speed=1.05, pitch=1.03),
    'm_adult':       dict(sex='male', age=0.45, build=0.0, tags=[], mix={'am_michael': 1.0}, lang='en-us', speed=1.0, pitch=1.0),
    'm_adult_b':     dict(sex='male', age=0.55, build=0.1, tags=[], mix={'bm_george': 1.0}, lang='en-gb', speed=1.0, pitch=0.98),
    'm_adult_heavy': dict(sex='male', age=0.5, build=0.8, tags=[], mix={'am_fenrir': 1.0}, lang='en-us', speed=0.95, pitch=0.9),
    'm_old':         dict(sex='male', age=0.8, build=0.0, tags=[], mix={'bm_fable': 0.6, 'am_michael': 0.4}, lang='en-gb', speed=0.88, pitch=0.92),
    'police_m':      dict(sex='male', age=0.4, build=0.4, tags=['police'], mix={'am_onyx': 0.6, 'am_michael': 0.4}, lang='en-us', speed=1.02, pitch=0.97),
    'police_f':      dict(sex='female', age=0.38, build=0.1, tags=['police'], mix={'af_kore': 1.0}, lang='en-us', speed=1.02, pitch=0.98),
}
EXCITED = {'gunfire_panic', 'flee', 'carjacked', 'pain', 'near_miss', 'police_orders', 'bumped', 'talk_threat_comply',
           'talk_police_wanted', 'talk_police_warn', 'call_police'}

_kokoro = None


def kokoro(models):
    global _kokoro
    if _kokoro is None:
        from kokoro_onnx import Kokoro
        _kokoro = Kokoro(os.path.join(models, 'kokoro-v1.0.onnx'), os.path.join(models, 'voices-v1.0.bin'))
    return _kokoro


def style(k, mix):
    total = sum(mix.values())
    return sum(k.get_voice_style(name) * (w / total) for name, w in mix.items())


def trim(x, floor_db=-42.0, pad=0.04):
    env = np.abs(x)
    thresh = env.max() * 10 ** (floor_db / 20)
    idx = np.where(env > thresh)[0]
    if not len(idx):
        return x
    a = max(0, idx[0] - int(pad * SR))
    b = min(len(x), idx[-1] + int(pad * SR))
    y = x[a:b].copy()
    fade = min(len(y) // 4, int(0.012 * SR))
    if fade:
        ramp = np.linspace(0, 1, fade)
        y[:fade] *= ramp
        y[-fade:] *= ramp[::-1]
    return y


def loudness(x):
    try:
        import pyloudnorm as pyln
        if len(x) >= int(0.45 * SR):
            return pyln.Meter(SR).integrated_loudness(x)
    except Exception:
        pass
    # Short lines: speech-gated RMS, roughly on the LUFS scale for voice.
    frame = int(0.02 * SR)
    frames = x[: len(x) // frame * frame].reshape(-1, frame) if len(x) >= frame else x.reshape(1, -1)
    rms = np.sqrt((frames ** 2).mean(axis=1) + 1e-12)
    voiced = rms[rms > rms.max() * 0.1]
    return 20 * np.log10(np.sqrt((voiced ** 2).mean()) + 1e-12) - 0.7


def render(job):
    models, voice_id, category, text, path = job
    v = VOICES[voice_id]
    k = kokoro(models)
    excited = category in EXCITED
    speed = v['speed'] * (1.1 if excited else 1.0)
    # Pitch shift by resampling: synthesise faster (speed / pitch), then stretch back to length, lowering pitch by `pitch`.
    pitch = v['pitch']
    seed = int(hashlib.sha1(f'{voice_id}|{category}|{text}'.encode()).hexdigest()[:8], 16)
    speed *= 1 + ((seed % 1000) / 1000 - 0.5) * 0.06          # +-3 % per line, so a voice does not sound metronomic
    audio, sr = k.create(text, voice=style(k, v['mix']), speed=speed / pitch, lang=v['lang'])
    assert sr == SR, sr
    x = np.asarray(audio, dtype=np.float64)
    if abs(pitch - 1) > 1e-3:
        ratio = Fraction(1 / pitch).limit_denominator(200)
        x = resample_poly(x, ratio.numerator, ratio.denominator)
    x = trim(x)
    gain_db = (TARGET_LUFS + (3.0 if excited else 0.0)) - loudness(x)
    x *= 10 ** (gain_db / 20)
    peak = np.abs(x).max()
    if peak > PEAK:
        x *= PEAK / peak
    os.makedirs(os.path.dirname(path), exist_ok=True)
    sf.write(path, x.astype(np.float32), SR, format='OGG', subtype='OPUS', compression_level=OPUS_LEVEL)
    return path, round(len(x) / SR, 3)


def plan(lines):
    """Which lines each voice says: a rotating slice of every pool, so voices share the city's lines without all saying the same."""
    per = lines['per']
    jobs = {}
    civil = [vid for vid, v in VOICES.items() if 'police' not in v['tags']]
    police = [vid for vid, v in VOICES.items() if 'police' in v['tags']]
    for group, ids in (('civilian', civil), ('police', police)):
        for i, vid in enumerate(ids):
            for category, pool in lines[group].items():
                start = (i * per) % len(pool)
                chosen = [pool[(start + j) % len(pool)] for j in range(min(per, len(pool)))]
                for n, text in enumerate(chosen, 1):
                    jobs.setdefault(vid, []).append((category, f'l{n:02d}.opus', text, None))
    for vid in civil:
        for n, (a, b) in enumerate(lines['smalltalk'], 1):
            jobs[vid].append(('smalltalk', f'pair{n:02d}_a.opus', a, (n, 'a')))
            jobs[vid].append(('smalltalk', f'pair{n:02d}_b.opus', b, (n, 'b')))
    return jobs


LICENSE = """OpenCity NPC voice pack (lane V1), generated by tools/voices/generate.py.

Speech synthesis: Kokoro-82M by hexgrad, https://huggingface.co/hexgrad/Kokoro-82M
  Model weights and voice style vectors: Apache License 2.0 (the model card lists apache-2.0; the voices ship in the same
  repository under that licence). Run locally through kokoro-onnx (MIT, https://github.com/thewh1teagle/kokoro-onnx),
  model-files-v1.0 (a conversion of the Apache-2.0 weights). The model card states it was trained on permissive or
  non-copyrighted audio; the only CC BY datasets it names (Koniwa, SIWIS) are for Japanese and French voices, which this
  pack does not use.
  Kokoro voices used (all American or British English stock voices, none cloned from a person for this pack):
{voices}
Phonemisation at generation time: espeak-ng via espeakng-loader. It is a build tool here; no espeak code or data ships.

Line text: original, written for OpenCity (tools/voices/lines.json).
The generated audio files in this folder: CC0 1.0 (public domain dedication), to the extent any rights arise in them.
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--models', default=os.environ.get('KOKORO_DIR'), help='folder with kokoro-v1.0.onnx and voices-v1.0.bin')
    ap.add_argument('--jobs', type=int, default=4)
    ap.add_argument('--only', default=None, help='comma-separated voice ids (keeps the rest of the manifest)')
    args = ap.parse_args()
    if not args.models or not os.path.exists(os.path.join(args.models, 'kokoro-v1.0.onnx')):
        sys.exit('pass --models <dir> (or KOKORO_DIR) with kokoro-v1.0.onnx and voices-v1.0.bin')
    with open(os.path.join(HERE, 'lines.json'), encoding='utf8') as f:
        lines = json.load(f)
    jobs = plan(lines)
    only = set(args.only.split(',')) if args.only else None
    old = {}
    manifest_path = os.path.join(OUT, 'manifest.json')
    if only and os.path.exists(manifest_path):
        with open(manifest_path, encoding='utf8') as f:
            old = {v['id']: v for v in json.load(f)['voices']}
    if not only:   # a full run replaces the whole pack (the placeholder voices and any retired ids go)
        for name in os.listdir(OUT) if os.path.isdir(OUT) else []:
            if os.path.isdir(os.path.join(OUT, name)):
                shutil.rmtree(os.path.join(OUT, name))
    work = []
    for vid, items in jobs.items():
        if only and vid not in only:
            continue
        shutil.rmtree(os.path.join(OUT, vid), ignore_errors=True)
        for category, file, text, _ in items:
            work.append((args.models, vid, category, text, os.path.join(OUT, vid, category, file)))
    durations = {}
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        for i, (path, seconds) in enumerate(pool.map(render, work, chunksize=8), 1):
            durations[os.path.normpath(path)] = seconds
            if i % 100 == 0 or i == len(work):
                print(f'{i}/{len(work)}', flush=True)
    voices = []
    for vid, v in VOICES.items():
        if only and vid not in only:
            if vid in old:
                voices.append(old[vid])
            continue
        entry = {'id': vid, 'sex': v['sex'], 'age': v['age'], 'build': v['build'], 'tags': v['tags'],
                 'source': {'model': 'Kokoro-82M', 'voices': v['mix'], 'speed': v['speed'], 'pitch': v['pitch']}, 'lines': {}}
        for category, file, text, pair in jobs[vid]:
            line = {'file': file, 'text': text, 'duration': durations[os.path.normpath(os.path.join(OUT, vid, category, file))]}
            if pair:
                line['pair'], line['role'] = pair
            entry['lines'].setdefault(category, []).append(line)
        voices.append(entry)
    manifest = {'schema': 'opencity.voices.v1', 'generator': 'tools/voices/generate.py (Kokoro-82M, Apache-2.0)',
                'license': 'CC0-1.0 audio; Kokoro-82M Apache-2.0', 'voices': voices}
    with open(manifest_path, 'w', encoding='utf8', newline='\n') as f:
        json.dump(manifest, f, indent=1, ensure_ascii=False)
        f.write('\n')
    used = sorted({name for v in VOICES.values() for name in v['mix']})
    with open(os.path.join(OUT, 'LICENSE.txt'), 'w', encoding='utf8', newline='\n') as f:
        f.write(LICENSE.format(voices='\n'.join(f'    {name} (Apache-2.0)' for name in used)))
    total = sum(os.path.getsize(os.path.join(d, n)) for d, _, ns in os.walk(OUT) for n in ns)
    count = sum(len(items) for items in jobs.values())
    print(f'{count} lines, {len(voices)} voices, {total / 1048576:.2f} MiB in {OUT}')


if __name__ == '__main__':
    main()
