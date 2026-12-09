#!/usr/bin/env python3
"""Generate the PLACEHOLDER voice pack for OpenCity's barks (goal V2). CC0, procedural, deterministic.

These are not words: each line is a short vowel "babble" (a glottal pulse train through vowel formant filters) whose
length, syllable count and pitch contour follow its caption text, so timing, captions, the head nod and the scheduler
can be tested end to end. The real voices (lane V1) drop into public/audio/voices/ as <voice>/<category>/<line>.opus
plus manifest.json and replace these without any code change (src/game/social/index.js reads the manifest).

    python tools/voice-placeholders.py

Needs numpy, scipy and soundfile (libsndfile with Ogg Opus). Output: public/audio/voices/.
All caption lines below are original text written for OpenCity.
"""
import json
import os
import shutil
import numpy as np
import soundfile as sf
from scipy.signal import lfilter

SR = 48000
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'audio', 'voices')

# id, sex, age (0..1), build (-1..1), base pitch Hz, tags
VOICES = [
    ('f_young', 'female', 0.2, -0.3, 228, []),
    ('f_adult', 'female', 0.42, 0.1, 196, []),
    ('f_old', 'female', 0.78, 0.2, 178, []),
    ('m_young', 'male', 0.2, -0.2, 128, []),
    ('m_adult', 'male', 0.45, 0.0, 112, []),
    ('m_adult_heavy', 'male', 0.5, 0.8, 98, []),
    ('m_old', 'male', 0.8, 0.0, 104, []),
    ('police_m', 'male', 0.4, 0.4, 108, ['police']),
    ('police_f', 'female', 0.38, 0.1, 190, ['police']),
]

LINES = {
    'greeting': ['Hello.', 'Hi there.', 'Morning.'],
    'compliment': ['Oh, thanks!', 'That is kind of you.'],
    'insult_reply': ['Watch your mouth.', 'Excuse me?', 'Say that again, I dare you.'],
    'threaten': ['You want trouble? Keep walking.', 'Back off. Now.'],
    'trouble': ['What are you looking at?', 'Got a problem?'],
    'mind_your_business': ['Do you mind? This is private.', 'Can we help you with something?'],
    'following_suspicion': ['Why are you following me?', 'Stop following me.'],
    'call_police': ['Hello, police? Someone is threatening people.', 'I am calling the police.'],
    'gunfire_panic': ['Gun! Get down!', 'Run! Run!'],
    'flee': ['Get away from me!', 'Help!'],
    'witness_crime': ['Did you see that?', 'Somebody call the police!'],
    'comment_armed': ['Is that a gun?', 'Put that thing away.'],
    'bumped': ['Hey, watch it!', 'Careful!'],
    'near_miss': ['Whoa! Slow down!', 'Are you out of your mind?'],
    'carjacked': ['Hey! That is my car!', 'Stop! Thief!'],
    'pain': ['Ow!', 'Argh!'],
    'beg': ['Spare some change?', 'Anything helps, friend.'],
    'comment_player': ['Hey there.', 'Nice day, is it not?'],
    'comment_car': ['Nice car.', 'Love the wheels.'],
    'weather_rain': ['Some weather, huh?', 'Of course it rains today.'],
    'animal_aww': ['Aww, look at that.', 'Who is a good one?'],
    'taxi_passenger': ['Just drop me at the corner.', 'Take the quick way, please.'],
}
POLICE_LINES = {
    'police_orders': ['Police! Stop right there!', 'Drop the weapon!', 'Hands where I can see them!'],
    'greeting': ['Evening.', 'Move along, please.'],
    'insult_reply': ['Watch it.', 'Keep talking and see what happens.'],
    'pain': ['Ugh!', 'Officer down!'],
}
SMALLTALK = [
    ('Did you catch the game last night?', 'Missed it. Was it any good?'),
    ('The new bakery on the corner is great.', 'I will have to try it.'),
    ('Traffic was terrible this morning.', 'It always is on Mondays.'),
    ('Are you still moving next month?', 'If the landlord ever calls back.'),
]
EXCITED = {'gunfire_panic', 'flee', 'carjacked', 'pain', 'near_miss', 'police_orders', 'bumped'}

# Vowel formants (F1, F2, F3) for a neutral adult male; scaled up for female and young voices.
VOWELS = [(730, 1090, 2440), (530, 1840, 2480), (270, 2290, 3010), (570, 840, 2410), (300, 870, 2240), (660, 1720, 2410)]


def resonator(x, freq, bw):
    r = np.exp(-np.pi * bw / SR)
    theta = 2 * np.pi * freq / SR
    a = [1, -2 * r * np.cos(theta), r * r]
    b = [1 - r]
    return lfilter(b, a, x)


def syllables(text):
    words = [w for w in ''.join(c if c.isalpha() or c == ' ' else ' ' for c in text).split() if w]
    count = 0
    for w in words:
        groups = 0
        prev = False
        for c in w.lower():
            v = c in 'aeiouy'
            if v and not prev:
                groups += 1
            prev = v
        count += max(1, groups)
    return max(1, count)


def babble(text, base, sex, age, rng, excited=False):
    n_syl = syllables(text)
    rate = 5.6 if excited else 4.6           # syllables per second
    seconds = 0.12 + n_syl / rate
    n = int(SR * seconds)
    t = np.arange(n) / SR
    question = text.rstrip().endswith('?')
    # Pitch contour: declination, a rise for questions, more range when excited.
    span = 0.35 if excited else 0.18
    contour = 1 + span * (0.5 - t / seconds) * (0.6 if question else 1)
    if question:
        contour += 0.28 * np.clip((t / seconds - 0.7) / 0.3, 0, 1) ** 2
    if excited:
        base *= 1.25
    f0 = base * contour * (1 + 0.012 * np.sin(2 * np.pi * 5.3 * t)) * (1 + 0.02 * rng.standard_normal(n).cumsum() / np.sqrt(n))
    phase = np.cumsum(f0 / SR)
    pulses = (np.diff(np.floor(phase), prepend=0) > 0).astype(float)
    source = lfilter([1], [1, -0.97], pulses)                     # glottal-ish tilt
    source += 0.05 * rng.standard_normal(n) * (1.4 if age > 0.7 else 1)   # breath
    scale = (1.17 if sex == 'female' else 1.0) * (1.1 if age < 0.25 else 1.0)
    out = np.zeros(n)
    # Syllable envelopes, each with its own vowel.
    edges = np.linspace(0.06, seconds - 0.06, n_syl + 1)
    for i in range(n_syl):
        a, b = int(edges[i] * SR), int(edges[i + 1] * SR)
        seg = source[a:b]
        if not len(seg):
            continue
        f1, f2, f3 = [f * scale for f in VOWELS[rng.integers(len(VOWELS))]]
        voiced = resonator(seg, f1, 90) + 0.6 * resonator(seg, f2, 120) + 0.25 * resonator(seg, f3, 170)
        m = len(seg)
        env = np.sin(np.pi * np.linspace(0, 1, m)) ** 0.7
        stress = 1.0 if i == 0 or (excited and rng.random() < 0.5) else 0.72 + 0.2 * rng.random()
        out[a:b] += voiced * env * stress
    out /= max(1e-6, np.max(np.abs(out)))
    fade = np.minimum(1, np.minimum(t / 0.01, (seconds - t) / 0.03))
    return (out * fade * (0.8 if excited else 0.62)).astype(np.float32)


def main():
    if os.path.isdir(ROOT):
        shutil.rmtree(ROOT)
    manifest = {
        'schema': 'opencity.voices.v1',
        'generator': 'tools/voice-placeholders.py (procedural placeholder babble, CC0)',
        'license': 'CC0-1.0',
        'voices': [],
    }
    total = 0
    for vi, (vid, sex, age, build, pitch, tags) in enumerate(VOICES):
        rng = np.random.default_rng(9100 + vi)
        police = 'police' in tags
        lines = {}
        table = dict(POLICE_LINES) if police else dict(LINES)
        for category, texts in table.items():
            entries = []
            for li, text in enumerate(texts):
                audio = babble(text, pitch, sex, age, rng, excited=category in EXCITED)
                rel = f'{vid}/{category}/l{li + 1:02d}.opus'
                path = os.path.join(ROOT, rel)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                sf.write(path, audio, SR, format='OGG', subtype='OPUS', compression_level=1.0)
                total += os.path.getsize(path)
                entries.append({'file': f'l{li + 1:02d}.opus', 'text': text, 'duration': round(len(audio) / SR, 3)})
            lines[category] = entries
        if not police:
            entries = []
            for pi, pair in enumerate(SMALLTALK):
                for role, text in zip('ab', pair):
                    audio = babble(text, pitch, sex, age, rng)
                    name = f'pair{pi + 1:02d}_{role}.opus'
                    path = os.path.join(ROOT, vid, 'smalltalk', name)
                    os.makedirs(os.path.dirname(path), exist_ok=True)
                    sf.write(path, audio, SR, format='OGG', subtype='OPUS', compression_level=1.0)
                    total += os.path.getsize(path)
                    entries.append({'file': name, 'text': text, 'duration': round(len(audio) / SR, 3), 'pair': pi + 1, 'role': role})
            lines['smalltalk'] = entries
        manifest['voices'].append({'id': vid, 'sex': sex, 'age': age, 'build': build, 'tags': tags, 'lines': lines})
    with open(os.path.join(ROOT, 'manifest.json'), 'w', encoding='utf-8', newline='\n') as f:
        json.dump(manifest, f, indent=1)
        f.write('\n')
    with open(os.path.join(ROOT, 'LICENSE.txt'), 'w', encoding='utf-8', newline='\n') as f:
        f.write('Placeholder voice pack generated by tools/voice-placeholders.py. CC0 1.0 (public domain dedication).\n'
                'Procedural vowel babble, not speech; the caption texts are original. Replace with the real pack (V1).\n')
    print(f'{sum(len(v["lines"]) for v in manifest["voices"])} categories, {total / 1024:.0f} KiB of audio in {ROOT}')


if __name__ == '__main__':
    main()
