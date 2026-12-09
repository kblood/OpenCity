# gunshot-audio

Layered gunshots for Web Audio. Each shot is built from separate takes of four layers: a transient **crack**, a
**body**/boom, **mechanics** (slide, carrier, cylinder, pump, bolt), and an **environment tail**: slap-back in a street
canyon, sparse echoes and rumble in the open, or a short dense room. The same model covers the player's own shots and
NPC or police fire at any distance. A distant shot loses its highs and body and becomes a band-passed pop with a long tail.

The banks are original procedural recordings rendered by `audio/synth_gunshots.py`: 84 Ogg files, about 720 KiB, all
CC0-1.0, listed with their hashes in `audio/gunshots/licences.json`. Nothing is sampled from third-party recordings. The
tails were convolved offline with generated impulse responses, so the game runs no convolution.

## Files

| File | What it does |
| --- | --- |
| `mix.js` | Pure rules: `resolveProfile`, `shotMix` (distance → layer gains, filter, delay), `jitter`, `pickTake`, `TIER_LIMITS`, `fileName` |
| `environment.js` | `environmentFromProbes` (4 horizontal ray lengths + ceiling → street/open/indoor and a tail take), `createEnvironmentTracker` (hysteresis) |
| `player.js` | `createGunshotPlayer`: loads and decodes banks per context, fires shots (≤4 sources, ≤12 nodes, released when they end), steals the oldest voice past the tier cap |
| `limiter.js` | `createMasterLimiter`: a fast compressor with its automatic make-up gain trimmed off, then a soft-clip WaveShaper that never reaches 0 dBFS |
| `index.js` | Re-exports everything, plus `capabilities` |

## Profiles

Sound profiles live in the weapons catalog (`extensions/weapons/catalog.json`, `soundProfiles`), keyed by
`firearm.sound.kind` and the suppressor's `sound`: pistol, magnum, revolver, smg, shotgun, rifle, rifle-heavy, sniper,
suppressed-pistol and suppressed-rifle. Each profile names its bank, its mechanism, the layer gains, the per-shot pitch and
gain jitter, and the far-pop band. `resolveWeapon(...).sound.profile` carries it, and a suppressor swaps the blast but
keeps the weapon's own action.

## Distance model (L = the weapon's loudness radius in metres)

- dry (crack, body, mechanics): `1 / (1 + d / 0.12L)`; the tail falls 5 times slower, so distance means more echo.
- air absorption: low-pass at `20 kHz · exp(-d / 2.2L)`.
- beyond 4L: no body or mechanics; the crack goes through a band-pass at `farPop`.
- silent beyond 10L, fading from 7L; arrives `d / 343` s late (at most 1.5 s).
- occluded: dry × 0.4 and a low-pass of 900 Hz or less.

## Tiers

| Tier | Shots | Tails | Mechanics | Panning | Near filter |
| --- | --- | --- | --- | --- | --- |
| minimal | 4 | 2 | none | stereo | no |
| low | 6 | 3 | player only | stereo | no |
| mid | 10 | 4 | all within 14 m | stereo | yes |
| high | 16 | 6 | all within 14 m | HRTF | yes |

Measured cost (OfflineAudioContext, 200 shots): audio-thread time per shot is about 4.6 ms on high (HRTF), 1.7 ms on
mid, 0.9 ms on low and 1.3 ms on minimal. `fire()` takes about 0.2 ms of JS on the main thread.

## Use

```js
import { createGunshotPlayer, createMasterLimiter, createEnvironmentTracker } from './vendor/extensions/gunshot-audio/index.js';

const limiter = createMasterLimiter(ctx);            // master -> limiter.input; limiter.output -> destination
limiter.output.connect(ctx.destination);
const shots = createGunshotPlayer({ profiles: catalog.soundProfiles, quality: 'mid',
  load: file => fetch(`audio/gunshots/${file}`).then(r => r.arrayBuffer()) });
shots.attach(ctx, weaponsBus);                       // weaponsBus -> ... -> limiter.input
await shots.preload(['pistol', 'rifle']);
shots.setListener(cameraPosition, cameraForward);
shots.setEnvironment(tracker.update({ walls: [px, pz, nx, nz], ceiling }));
shots.fire({ sound: resolved.sound, own: true });    // resolved = resolveWeapon(index, id, attachments)
shots.fire({ sound: 'pistol', position: [x, y, z] });
```

Rebuild the banks with `python audio/synth_gunshots.py` (needs numpy, scipy and soundfile). The render is seeded, so the
output is reproducible. `tests/gunshot-audio.test.js` checks the catalog profiles, the bank files and licences, the
distance model, the tiers and the player's node budget.
