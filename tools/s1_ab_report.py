"""S1 gunshot A/B report: turns scripts/s1-gunshot-ab.mjs renders into listenable A/B files, spectrograms and a table.

  python tools/s1_ab_report.py [raw dir] [evidence dir]     (defaults: test-results/s1-ab/raw, docs/evidence/s1)

For each class three files, OLD first and NEW 0.35 s after it:
  ab_<class>_1-own.ogg      the player's own shot
  ab_<class>_2-30m.ogg      an NPC shot 30 m away in a street
  ab_<class>_3-far.ogg      a far shot (6 x the loudness radius) in the open
spectrogram_<class>.png shows all six renders in that order. (libsndfile's Vorbis writer crashes on files over ~14 s,
which is one reason the pairs are separate files.)
Needs numpy, soundfile, matplotlib and pyloudnorm.
"""
import base64
import glob
import json
import os
import sys

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np
import pyloudnorm
import soundfile as sf

raw = sys.argv[1] if len(sys.argv) > 1 else 'test-results/s1-ab/raw'
out = sys.argv[2] if len(sys.argv) > 2 else 'docs/evidence/s1'
SR = 48000
meter = pyloudnorm.Meter(SR)


def pcm(row):
    chans = [np.frombuffer(base64.b64decode(c), dtype='<f4') for c in row['pcm']]
    return np.stack(chans, axis=1).astype(np.float64)


def db(x):
    return 20 * np.log10(max(x, 1e-9))


def metrics(x):
    mono = x.mean(axis=1)
    peak = np.max(np.abs(x))
    i = int(np.argmax(np.abs(mono)))
    head = mono[i: i + int(.05 * SR)]
    rms50 = np.sqrt(np.mean(head ** 2)) if len(head) else 0
    try:
        lufs = meter.integrated_loudness(x)
    except Exception:
        lufs = float('nan')
    # spectrum of the first 120 ms from the onset
    seg = mono[max(0, i - 200): i + int(.12 * SR)]
    spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
    f = np.fft.rfftfreq(len(seg), 1 / SR)
    tot = spec.sum() + 1e-20
    centroid = float((f * spec).sum() / tot)
    low, mid, high = [float(spec[(f >= a) & (f < b)].sum() / tot * 100) for a, b in ((20, 250), (250, 2500), (2500, 24000))]
    # decay: time from the peak until the 20 ms envelope stays 40 dB under the peak
    env = np.sqrt(np.convolve(mono ** 2, np.ones(960) / 960, mode='same'))
    limit = env.max() * 10 ** (-40 / 20)
    above = np.where(env > limit)[0]
    decay = (above[-1] - i) / SR if len(above) else 0
    return dict(peak=db(peak), lufs=lufs, crest=db(peak) - db(rms50), centroid=centroid, low=low, mid=mid, high=high, decay=decay)


def silence(seconds):
    return np.zeros((int(seconds * SR), 2))


def main():
    os.makedirs(out, exist_ok=True)
    table = []
    for path in sorted(glob.glob(os.path.join(raw, '*.json'))):
        if path.endswith('measure.json'):
            continue
        data = json.load(open(path))
        cls = data['class']
        parts, marks, t = [], [], 0.0
        rows = data['rows']
        names = ['1-own', '2-30m', '3-far']
        for k in range(0, len(rows), 2):
            pair = []
            for j, row in enumerate(rows[k: k + 2]):
                x = pcm(row)
                # trim the long silent end of short renders so the file stays compact
                parts.append(x)
                marks.append((t, row['mode'].upper() + ' ' + row['label']))
                t += len(x) / SR
                m = metrics(x)
                table.append(dict(cls=cls, mode=row['mode'], label=row['label'], **m))
                gap = .35 if j == 0 else .8
                pair += [x, silence(.35 if j == 0 else .2)]
                parts.append(silence(gap))
                t += gap
            sf.write(os.path.join(out, f'ab_{cls}_{names[k // 2]}.ogg'), np.concatenate(pair).astype(np.float32), SR,
                     format='OGG', subtype='VORBIS')
        audio = np.concatenate(parts)
        # spectrogram (mid channel), 0-16 kHz, dB
        mono = audio.mean(axis=1)
        fig, ax = plt.subplots(figsize=(16, 4.2), dpi=90)
        ax.specgram(mono + 1e-9, NFFT=1024, Fs=SR, noverlap=768, cmap='magma', vmin=-140, vmax=-20)
        ax.set_ylim(0, 16000)
        ax.set_ylabel('Hz')
        ax.set_xlabel('s')
        ax.set_title(f'S1 gunshot A/B: {cls} (OLD then NEW for each distance)')
        for start, label in marks:
            ax.axvline(start, color='white', lw=.6, alpha=.6)
            ax.text(start + .03, 15000, label, color='white', fontsize=8, va='top')
        fig.tight_layout()
        fig.savefig(os.path.join(out, f'spectrogram_{cls}.png'))
        plt.close(fig)
        print('wrote', cls)

    lines = ['| Class | Distance | Mode | Peak dBFS | Loudness LUFS | Crest dB (50 ms) | Centroid Hz (120 ms) | Low/Mid/High % | Decay to -40 dB (s) |',
             '|---|---|---|---|---|---|---|---|---|']
    for r in table:
        lufs = 'n/a' if np.isnan(r['lufs']) or np.isinf(r['lufs']) else f"{r['lufs']:.1f}"
        lines.append(f"| {r['cls']} | {r['label']} | {r['mode']} | {r['peak']:.1f} | {lufs} | {r['crest']:.1f} | {r['centroid']:.0f} | "
                     f"{r['low']:.0f}/{r['mid']:.0f}/{r['high']:.0f} | {r['decay']:.2f} |")
    with open(os.path.join(out, 'metrics.md'), 'w', newline='\n') as fh:
        fh.write('\n'.join(lines) + '\n')
    with open(os.path.join(out, 'metrics.json'), 'w', newline='\n') as fh:
        json.dump(table, fh, indent=1)
    print('\n'.join(lines))


if __name__ == '__main__':
    main()
