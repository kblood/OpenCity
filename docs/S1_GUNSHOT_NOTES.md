# S1: gunshots that sound like gunshots

Playtest feedback: "the pistol shot sounds are pretty tame and don't sound much like gunshots." S1 replaces the single
procedural shot cue with layered gunshots from a reusable GameSystems extension, puts a limiter on the master, and makes
NPC and police gunfire audible through the same system. Police fire played no sound at all before.

## What changed

**GameSystems** (`1366a9a`, extension `gunshot-audio`, banks `audio/gunshots`):

- **Layers.** Each shot is a transient crack, a body, the weapon's mechanics and an environment tail. Each layer has three
  takes, and a take never repeats back to back. Every shot jitters its pitch and gain a little.
- **Classes.** pistol, magnum, revolver, smg, shotgun, rifle, rifle-heavy, sniper, suppressed-pistol and
  suppressed-rifle. Each has its own crack and body bank, plus mechanics per action: slide, carrier, cylinder, pump, bolt.
- **Environment tails.** Street canyons in three widths have discrete slap-back between the facades. Open ground has
  sparse echoes and a low rumble. Rooms in three sizes are short and dense. The tails were convolved offline with
  generated impulse responses, so the game runs no convolution.
- **Distance.** Dry and tail fall off at different rates, so far shots are mostly echo. Air absorption takes the highs.
  Beyond 4× the weapon's loudness radius a shot becomes a band-passed pop with a long tail. Shots fade out from 7× and
  go silent at 10×. Sound arrives with its speed-of-sound delay, and an occluded shot is muffled.
- **Catalog.** The weapons catalog now has `soundProfiles`. Profiles are keyed by `firearm.sound.kind` and the
  suppressor's `sound`, so W2's arsenal picks its sound from data. `resolveWeapon(...).sound.profile` carries the
  profile, and a suppressor keeps the weapon's own action sound.
- **Limiter.** `createMasterLimiter` is a fast compressor with its automatic make-up gain trimmed off, followed by a soft
  clip that never reaches full scale.

**OpenCity:**

- **Sync.** `tools/sync.mjs` vendors `weapons` and `gunshot-audio` and syncs the banks into the Git-ignored
  `public/gunshot-audio/`, pinned by `vendor.lock.json`.
- **Mixer** (`src/game/sound/mixer.js`):
  - Everything (pool, gunshots, radio, voices) ends in one master limiter.
  - Gunshots bypass the pool's tier compressor and use their own output at master × weapons.
  - `audio.gunshot({ sound, position })` is the new call. The gunfire cue keys (`shot`, `rifle`, `shotgun`,
    `shot-suppressed`, `rifle-suppressed`) route to it, so existing callers and W2's arsenal need no change.
  - A caller that passes `sound` (a resolved weapon sound) gets that weapon's exact profile.
  - The old cue is the fallback if the banks are not decoded yet.
- **Ducking** (C9 already ducked vehicles, ambience and radio under gunfire):
  - The player's own shot ducks them to 0.32 for 0.36 s.
  - A near NPC shot ducks them to 0.62 for 0.2 s.
  - Explosions keep 0.44 for 0.28 s.
  - A lighter duck never cuts a deeper one short.
- **Space.** `src/game/sound/city.js` reads the space around the listener with one ray per 0.2–0.4 s (±x, ±z and up,
  40 m and 30 m). That reading picks the tail: street, open or indoor. Indoor is a ceiling within reach, which is how
  B9 interiors will read.
- **Police.** `src/game/combat/pedestrians.js` emits `npc:gunfire` on every police 'fire' action. The sound layer plays
  it as a positioned, occlusion-tested gunshot.

## Tiers

| Tier | Gunshot tier | Live shots / tails | Mechanics | Filters | Panning |
| --- | --- | --- | --- | --- | --- |
| MINIMAL | minimal | 4 / 2 | none | far or occluded only | stereo |
| LOW | low | 6 / 3 | player only | far or occluded only | stereo |
| MEDIUM | mid | 10 / 4 | within 14 m | air absorption | stereo |
| HIGH | high | 16 / 6 | within 14 m | air absorption | HRTF |

On every tier a shot uses at most 4 buffer sources and 12 nodes. They are released when the shot ends, and the oldest
shot is faded out past the cap. When nobody fires, the cost is the 5 environment rays per second and nothing else.

## Proof

Listen in `docs/evidence/s1/`. Each class has three files, and in each the OLD shot plays first and the NEW one 0.35 s
later:

- `ab_<class>_1-own.ogg`: the player's own shot.
- `ab_<class>_2-30m.ogg`: an NPC 30 m away down a street.
- `ab_<class>_3-far.ogg`: a far shot in the open, 6× the loudness radius away.

The classes are pistol, revolver, smg, rifle, shotgun, sniper, suppressed-pistol and suppressed-rifle.
`spectrogram_<class>.png` shows all six renders. `metrics.md` and `metrics.json` list peak, loudness, crest, spectral
centroid, band split and decay.

The renders come from the real Web Audio graph in headless Chrome (`scripts/s1-gunshot-ab.mjs`), and the report comes
from `tools/s1_ab_report.py`.

| Pistol | Peak dBFS | LUFS | Centroid Hz | Low/Mid/High % | Decay (s) |
| --- | --- | --- | --- | --- | --- |
| own, old | -17.0 | -34.4 | 237 | 91/7/2 | 0.13 |
| own, new | -6.3 | -25.7 | 759 | 43/48/8 | 1.05 |
| 30 m street, old | -44.1 | -63.6 | 237 | 91/7/2 | 0.13 |
| 30 m street, new | -17.8 | -33.8 | 820 | 5/85/10 | 1.42 |
| 210 m open, old | -61.0 | n/a | 237 | 91/7/2 | 0.13 |
| 210 m open, new | -32.9 | -46.1 | 313 | 44/56/0 | 2.21 |

The old shot was a low thud: 91% of its energy sat under 250 Hz, and it stopped dead after 0.13 s. The new one has the
crack and mid-range bark of a real report, a tail that fits the space, and a distant version that sounds distant
instead of only quieter.

**Limiter** (`measure.json`, 60 shots in 3 s, OfflineAudioContext):

| Tier | Without limiter | With limiter |
| --- | --- | --- |
| mid | +0.64 dBFS (clips) | -1.63 dBFS |
| minimal | -0.59 dBFS | -1.83 dBFS |

**Audio-thread cost** (steady state: K shots held live in the player's node layout, against an empty graph):

| Tier | One live shot | At the tier's cap |
| --- | --- | --- |
| high (HRTF) | 1.48% of one audio core | ~24% (16 shots) |
| mid | 0.72% | ~7% (10 shots) |
| low | 0.40% | ~2.4% (6 shots) |
| minimal | 0.41% | ~1.6% (4 shots) |
| old cue (reference) | 0.08% | |

A real shot is fully live for only 0.2–0.6 s (its tail lasts 1.5–2.5 s), so a firefight stays well under the cap
figures. The JS cost of `fire()` on the main thread is 0.15 ms on average and 0.8 ms at most (in-game smoke).

**In-game smoke** (`scripts/s1-gunshot-smoke.mjs`, through the GPU farm on the RTX 5090, MEDIUM and MINIMAL; report and
screenshots in `docs/evidence/s1/smoke/`):

- The pistol (slot 1, clicks) and the carbine (slot 2, held on auto) fire with real keys and mouse buttons.
- Every other class plays through the game's gunshot API as the player's own shot. Master's arsenal has only the pistol
  and the carbine until W2 lands.
- NPC shots play at 12, 45, 140 and 300 m.
- A firefight runs 60 shots with the player and NPCs.
- Spawned police officers fire, and their gunfire plays through the same layered gunshots: 11 police shots, 11 layered
  shots, and the player loses health.
- There are no page or console errors and no load errors, and all 84 banks are decoded.
- The master peak stays under 0 dBFS everywhere: firefight -1.96 dBFS on MEDIUM and -1.83 on MINIMAL (farm job
  `jmxaq8hn52dc6` on the rebased commit).

## Sources and licences

All 84 bank files are original procedural renders from GameSystems `audio/synth_gunshots.py` (seeded, so they can be
reproduced). They are CC0-1.0 and contain no third-party recordings. `public/gunshot-audio/licences.json` lists each
file's source, author, licence, processing and SHA-256 (see also `LICENSE-NOTES.md`). Together they are 0.7 MB of Ogg
Vorbis, peak-normalised, and about 14 MB once decoded.

## Left open

- W2's arsenal (branch `w2/weapons`) can pass `sound: resolved.sound` to `audio.play(cue, …)` or call
  `audio.gunshot({ sound })` directly. Revolvers, SMGs and snipers then use their own profiles instead of the cue mapping.
- Ambient NPC gunfire beyond police, such as gangs (C4), should emit `npc:gunfire` with the weapon's sound.
- Indoor tails start when B9 interiors put a ceiling over the listener. The ceiling probe already covers it.
- HIGH's HRTF panning is the expensive part, at 1.5% of the audio thread per live shot. If HIGH firefights show audio
  underruns, lower its cap from 16.
