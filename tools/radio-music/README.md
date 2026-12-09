# Radio music generator (C9)

Makes the car-radio tracks with **ACE-Step v1** (3.5B). Code and weights are **Apache-2.0** (repo `LICENSE`, HF card `ACE-Step/ACE-Step-v1-3.5B`, checked 2026-12-05). MusicGen/AudioCraft weights (CC-BY-NC) and Stable Audio Open (revenue-capped Community licence) are deliberately NOT used.

- `stations/<id>.yaml` is a prompt sheet: genre/mood tags plus original lyrics or `instrumental: true`. Prompts must stay generic (no artist, song or "in the style of" references).
- `generate.py` writes `raw/<station>/<track>_t<take>.wav` plus `meta.json` (prompt, lyrics, seed, model, HF commit, licence, timings, VRAM). Seeds are deterministic per (station, track, take).
- `postprocess.py` trims silence, normalises, encodes and writes a mechanical QA report. Game settings: `--lufs -16 --formats ogg`.

Setup (not committed: `.venv/`, `models/`, `src/`): `uv venv --python 3.11 .venv`, torch >= 2.7 with cu128 for Blackwell GPUs, `git clone https://github.com/ace-step/ACE-Step src/ACE-Step` at the commit in `MODEL_INFO.json`, `uv pip install -e src/ACE-Step pyyaml pyloudnorm`, then download the HF repo into `models/ACE-Step-v1-3.5B`. ffmpeg with libvorbis is needed (`FFMPEG_BIN` overrides the lookup). A 110 s track takes about 6 s on an RTX 5090 (~10 GB VRAM).

```
python -I generate.py --station synthwave --tracks night_lane --takes 2 --duration 110 --raw-dir raw_game
python -I postprocess.py --all --raw-dir raw_game --out-dir output_game --lufs -16 --formats ogg --min-dur 60 --max-dur 125
```
Then copy the chosen `.ogg` into `public/audio/radio/tracks/<station>/`, record it in `stations.json` and `provenance.json`, and run `node tools/radio-durations.mjs --write`.
