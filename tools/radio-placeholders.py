#!/usr/bin/env python3
"""Generate the PLACEHOLDER radio content for OpenCity (goal C9).

Everything here is a throwaway test signal: short procedural loops, station-ID chimes and two fake
"ad" jingles, rendered offline to mono Ogg Vorbis. It exists so the radio system can be exercised
end to end. The real music, DJ and ad clips come later through a separate content pipeline and are
dropped into public/audio/radio/ with a matching stations.json (see docs/C9_RADIO_NOTES.md).

    python tools/radio-placeholders.py

Needs numpy and soundfile (libsndfile with Vorbis). The output is deterministic.
"""
import json
import os
import numpy as np
import soundfile as sf

SR = 22050
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'audio', 'radio')
rng = np.random.default_rng(1704)


def midi(m):
    return 440.0 * 2 ** ((np.asarray(m, dtype=float) - 69) / 12)


def tone(freq, seconds, harmonics=(1.0,), decay=6.0, attack=0.004, bend=0.0):
    n = int(SR * seconds)
    t = np.arange(n) / SR
    f = freq * (1 + bend * np.exp(-t * 18))
    phase = 2 * np.pi * np.cumsum(f) / SR
    out = sum(a * np.sin((i + 1) * phase) for i, a in enumerate(harmonics))
    env = np.minimum(1, t / attack) * np.exp(-t * decay)
    return out * env


def noise(seconds, decay, highpass=True):
    n = int(SR * seconds)
    t = np.arange(n) / SR
    x = rng.standard_normal(n)
    if highpass:
        x = np.diff(x, prepend=0)
    return x * np.exp(-t * decay)


def place(track, clip, at_seconds, gain=1.0):
    i = int(at_seconds * SR)
    if i >= len(track):
        return
    j = min(len(track), i + len(clip))
    track[i:j] += clip[:j - i] * gain


def finish(x, peak=0.5, fade=0.03):
    x = np.tanh(x * 1.2)
    x = x / (np.max(np.abs(x)) + 1e-9) * peak
    k = int(SR * fade)
    x[:k] *= np.linspace(0, 1, k)
    x[-k:] *= np.linspace(1, 0, k)
    return x.astype(np.float32)


def groove(bpm, root, bars, progression):
    """Four-on-the-floor test loop: kick, hats, saw-ish bass and a sine arpeggio."""
    beat = 60.0 / bpm
    out = np.zeros(int(SR * beat * 4 * bars))
    kick = tone(52, 0.30, (1.0,), decay=9, bend=2.0)
    hat = noise(0.05, 70)
    snare = noise(0.14, 22, False) * 0.35 + tone(190, 0.14, (1.0,), decay=24)
    for bar in range(bars):
        chord = progression[bar % len(progression)]
        for step in range(4):
            at = (bar * 4 + step) * beat
            place(out, kick, at, 0.9)
            place(out, hat, at + beat / 2, 0.25)
            if step in (1, 3):
                place(out, snare, at, 0.45)
            bass = tone(midi(root + chord[0] - 24), beat / 2, (1.0, 0.5, 0.33, 0.2), decay=5)
            place(out, bass, at, 0.5)
            place(out, bass, at + beat / 2, 0.3)
        for k in range(8):
            note = chord[(k * 2) % len(chord)] + 12 * (k % 2)
            place(out, tone(midi(root + note), beat / 2, (1.0, 0.25), decay=8), (bar * 4 + k / 2) * beat, 0.16)
    return finish(out)


def pad(bpm, root, bars, progression):
    """Slow test pad: detuned sine chords plus a sparse bell."""
    beat = 60.0 / bpm
    out = np.zeros(int(SR * beat * 4 * bars))
    for bar in range(bars):
        chord = progression[bar % len(progression)]
        for note in chord:
            for detune in (-0.07, 0.0, 0.07):
                place(out, tone(midi(root + note + detune), beat * 4.2, (1.0, 0.3), decay=0.55, attack=0.4),
                      bar * 4 * beat, 0.16)
        if bar % 2 == 1:
            place(out, tone(midi(root + chord[-1] + 24), beat * 3, (1.0, 0.4, 0.15), decay=2.6), (bar * 4 + 1.5) * beat, 0.3)
    return finish(out)


def blips(bpm, root, bars, scale):
    """Marimba-ish pentatonic test pattern."""
    beat = 60.0 / bpm
    out = np.zeros(int(SR * beat * 4 * bars))
    pick = np.random.default_rng(root)
    for k in range(bars * 8):
        if pick.random() < 0.72:
            degree = scale[int(pick.integers(len(scale)))] + 12 * int(pick.integers(2))
            place(out, tone(midi(root + degree), beat * 0.9, (1.0, 0.15, 0.4), decay=7), k * beat / 2, 0.4)
    for bar in range(bars):
        place(out, tone(midi(root - 12), beat * 3.5, (1.0, 0.3), decay=2.5), bar * 4 * beat, 0.5)
    return finish(out)


def station_id(root, notes):
    """A 2.5 s test jingle: rising chime and a noise swish. Stands in for a DJ stinger."""
    out = np.zeros(int(SR * 2.6))
    for i, n in enumerate(notes):
        place(out, tone(midi(root + n), 1.0, (1.0, 0.5, 0.2), decay=3.2), 0.16 * i, 0.5)
    place(out, noise(0.6, 5) * 0.2, 0.0)
    return finish(out, 0.45)


def ad_spot(root):
    """A 4 s test ad: two 'ka-ching' stabs and a falling sweep. Stands in for an ad clip."""
    out = np.zeros(int(SR * 4.2))
    for at in (0.2, 2.0):
        place(out, tone(midi(root + 19), 0.9, (1.0, 0.6), decay=5), at, 0.5)
        place(out, tone(midi(root + 24), 0.9, (1.0, 0.4), decay=5), at + 0.11, 0.5)
        place(out, noise(0.08, 40), at, 0.6)
    t = np.arange(int(SR * 1.2)) / SR
    sweep = np.sin(2 * np.pi * np.cumsum(900 * np.exp(-t * 1.3)) / SR) * np.exp(-t * 1.5)
    place(out, sweep, 3.0, 0.35)
    return finish(out, 0.45)


MINOR = [(0, 3, 7), (-4, 0, 3), (3, 7, 10), (-2, 2, 5)]
SLOW = [(0, 4, 7, 11), (-3, 0, 4, 7), (-7, -3, 0, 4), (-5, -1, 2, 7)]
PENT = [0, 2, 4, 7, 9]


def write(rel, data):
    path = os.path.join(ROOT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    sf.write(path, data, SR, format='OGG', subtype='VORBIS')
    return round(float(sf.info(path).duration), 3)


def track(rel, title, data):
    return {'title': title, 'artist': 'Placeholder', 'src': [rel], 'duration': write(rel, data)}


def clip(rel, title, data):
    return {'title': title, 'src': [rel], 'duration': write(rel, data)}


stations = []
spec = [
    ('placeholder-pulse', 'Placeholder Pulse', '88.1', 'Test grooves', 'Test signal', '#ff4fd8', [
        ('pulse-a', 'Test Groove A', lambda: groove(104, 45, 8, MINOR)),
        ('pulse-b', 'Test Groove B', lambda: groove(112, 50, 8, MINOR))], 52, (0, 7, 12, 16)),
    ('placeholder-pad', 'Placeholder Pad', '94.7', 'Test pads', 'Test signal', '#5cd2ff', [
        ('pad-a', 'Test Pad A', lambda: pad(66, 48, 6, SLOW)),
        ('pad-b', 'Test Pad B', lambda: pad(72, 53, 6, SLOW))], 48, (0, 4, 7, 11)),
    ('placeholder-blips', 'Placeholder Blips', '101.3', 'Test blips', 'Test signal', '#9dff6b', [
        ('blips-a', 'Test Blips A', lambda: blips(120, 57, 8, PENT)),
        ('blips-b', 'Test Blips B', lambda: blips(100, 62, 8, PENT))], 57, (0, 5, 9, 14)),
]
for sid, name, freq, genre, mood, color, tracks, root, jingle in spec:
    short = sid.split('-')[1]
    stations.append({
        'id': sid, 'name': name, 'frequency': freq, 'genre': genre, 'mood': mood, 'color': color,
        'placeholder': True,
        'tracks': [track('tracks/%s.ogg' % key, title, make()) for key, title, make in tracks],
        'dj': [clip('dj/%s-id.ogg' % short, name + ' ID (test chime)', station_id(root, jingle))],
        'ads': [clip('ads/%s-ad.ogg' % short, 'Test ad spot', ad_spot(root))],
        'rotation': {'tracksPerBreak': 1, 'adEvery': 3},
    })

manifest = {
    'version': 1,
    'note': 'PLACEHOLDER content generated by tools/radio-placeholders.py. Replace with real stations; see docs/C9_RADIO_NOTES.md.',
    'stations': stations,
}
with open(os.path.join(ROOT, 'stations.json'), 'w', encoding='utf-8') as handle:
    json.dump(manifest, handle, indent=2)
    handle.write('\n')
total = sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(ROOT) for f in fs)
print('wrote %d stations, %.0f KB' % (len(stations), total / 1024))
