# V2: NPC social interaction and voice barks

Pedestrians, officers and drivers now notice the player and each other. They react by temperament, talk to each other, take offence, get suspicious when followed, and speak short voiced lines ("barks") with captions. This is our own design. No other game's UI, prompts, names or lines are copied.

The reusable parts live in GameSystems (`extensions/perception`, `extensions/social`, `extensions/barks`; see `GameSystems/docs/perception_social_barks.md`). OpenCity hosts them in `src/game/social/`.

## What the player can do

| Key | Verb | On foot | In a car |
|---|---|---|---|
| 4 | greet / call out | the person in front of you (5.5 m, 75° cone) | the nearest pedestrian within 14 m, or the nearest civilian car's driver |
| 5 | compliment | same | same |
| 6 | insult / yell | same; also emits an `insult` stimulus nearby people hear | same; also emits a `yell` stimulus |

The player character speaks their own line first, as a caption that ignores range. The target answers 0.55–0.9 s later.

**How they answer.** `social.respond()` decides, using the person's temperament and mood, what they already saw (session memory only), and context: armed, aiming, in a car, night, wanted level, distance.

| Outcome | What the pedestrian does |
|---|---|
| smile, nod | holds, faces you, greeting |
| ignore | nothing |
| brush off | "mind your business"-type line |
| retort, threaten | holds, faces you; the threat comes with a raised arm |
| fight | attacks through the existing melee path |
| flee | runs from you |
| cower | crouches; aimed-at people cower |
| call the police | holds a phone and reports `harassment` (11 heat, so one call stays under a star) |

A gun pointed at someone within 16 m reports `menacing` (21 heat = one star), at most once per 25 s. A driver answers through the traffic system: drives off (`flee`), shouts back, or reports.

## What people do without being asked

- **Witnessing.** Gunshots, assaults, carjacks, crashes, near misses, drawn weapons and aiming all go through one perception system. A nervous person flees, cowers or calls the police. A bold one stares or comments. An unarmed stranger walking past at most gets a glance or a hello. The existing wanted witness path is used, so every call is visible as a phone pose (`reportUntil`) and a `call_police` bark.
- **Overheard conversations.** Pairs of pedestrians within 2.8 m, up to 24 m from the player, start talking: people at plaza `talk` spots always do, walkers with p = 0.35. They hold and face each other for up to 30 s and alternate smalltalk lines that keep question and answer pairs together. If you linger within 3.6 m at a walk, after about 5 s the bolder one says "mind your business". After about 10 s they break up, or a hot-tempered one confronts you.
- **Following.** Stay behind someone (inside 70° of their back, 1.5–14 m) and keep pace, on foot or in a car below 4 m/s. They glance back, then say something and walk 45 % faster for 20 s. In the end they confront you, flee, or call the police (`harassment`).
- **Initiative.** City-wide, at most one remark every 7–13 s: comments on your weapon or car, weather talk, begging (about 1 in 29 people are beggars), or trouble from hot-tempered people at night.
- **Officers.** Officers with the `police` perception profile bark orders at drawn weapons, aiming, gunfire, assaults and carjacks, and while you have stars and are within 30 m.
- **Cars.** Driving faster than 7 m/s within 4.2 m of a pedestrian makes them shout (`near_miss`, at most once per 6 s each). A carjacked driver shouts a `carjacked` line. Running someone over or hitting them gives a pain bark. Crashes are a `crash` stimulus that people turn to.

There is **no permanent per-person memory**. A person's short memory lasts 180 s and is forgotten 45 s after they leave range. Lasting consequences go through the wanted system only.

## Bodies

Small hunks in `src/game/combat/pedestrians.js`, kept apart from the character work:

- `socialPose()` runs after the walk pose and before `applyPose`, only while `actor.social` is set (idle cost is zero).
  - **Head look-at.** Yaw toward `social.look`, clamped to ±60° and smoothed.
  - **Talking.** A head nod and a right-arm gesture driven by the speaking level. The level comes from the line's precomputed amplitude envelope (`handle.level()`), or is synthetic for caption-only lines.
- **Public API.** `combat.pedestrians.social`: `near`, `get`, `hold(id, s, now, face, mode)`, `look(id, point, until)`, `talk(id, level, until)`, `hurry(id, factor, until)`, `flee`, `cower`, `fight`.

## Audio and voices

- **Voice packs.** A pack is `public/audio/voices/<voice>/<category>/<line>.opus` plus `manifest.json`, read by the GameSystems `loadVoiceManifest`. The real pack from lane V1 (`output/<voice>/<category>/<line>.opus` + manifest) drops into `public/audio/voices/` with no code change. Any manifest shape in `perception_social_barks.md` works, and sex, age and build are read from the voice ids when the manifest leaves them out.
- **Placeholder pack.** `tools/voice-placeholders.py` makes 9 voices (f_young, f_adult, f_old, m_young, m_adult, m_adult_heavy, m_old, police_m, police_f) of procedural vowel babble with original caption text, 396 lines in about 0.7 MiB, CC0 (`LICENSE.txt`). Run `python tools/voice-placeholders.py` to remake it (needs numpy and soundfile).
- **Voice choice.** `pickVoice` scores sex, age and build (taken from the pedestrian's look and silhouette width) and spreads look-alikes over near-equal voices. The choice is seeded per person, so a person keeps one voice. Officers use police-tagged voices.
- **Playback.**
  - Barks play through `combat.voiceBus()`, a gain node in the sound mixer at master × voice volume that respects mute, so they need no AudioContext of their own.
  - Lines load lazily, with at most 3 in flight, into a 6 MB LRU of decoded PCM. A line that is not ready in time is skipped, and its caption still shows.
  - Panning follows the camera.
- **Captions.** Lines are captioned when Settings → subtitles is on (`.social-captions`, at most 3 lines). The player's own lines are marked.

## Tiers and cost

| Tier | Social hz | Radius (m) | People | Conversations | Followers tracked | Bark concurrency | Perception per step / rays |
|---|---|---|---|---|---|---|---|
| MINIMAL | 5 | 22 | 10 | 1 | 1 | 1 | 6 / 2 |
| LOW | 6 | 28 | 14 | 1 | 2 | 2 | 10 / 4 |
| MEDIUM | 8 | 34 | 20 | 2 | 3 | 3 | 16 / 6 |
| HIGH | 10 | 40 | 28 | 3 | 4 | 4 | 24 / 10 |

- **Scheduling.** The layer is one job in the simulation scheduler (`social`). It runs only while the city is active, or at 4 Hz while a bark plays, and otherwise at 0 Hz.
- **Perception cost.** Perception uses its own uniform-grid hash and a round-robin slice per step with a ray budget. A deferred check is retried, never dropped.
- **Nearby people.** These come from the scheduler's spatial hash (`scheduler.spatial.query`), not from a scan of all pedestrians.
- **Tiers change budgets, never outcomes.**

Frame time: see "Measurements" below.

## URL parameters

- `?social=off`: the layer is not created (A/B and bisecting).
- `?captions=off`: no social captions.
- `?voices=off`: captions only, no audio.
- `?voices=<url>`: another manifest.

## Test API

`window.__opencityTest.social`: `stats()`, `debug()` (bark log of the last 96 lines, interactions, conversations, people), `act(code)`, `converse(id, other)`. Every bark also emits `social:bark` on the host bus.

## Vehicle dependencies (the only car contact)

The car system may be rebuilt (see `docs/VEHICLE_SYSTEM_DIRECTION_2026-12.md`). V2 touches cars only through `src/game/social/vehicle-adapter.js`, so a new vehicle kit only needs that file changed. It reads:

| Used | For |
|---|---|
| `vehicles.driving` (bool) | whether the player is in a car |
| `vehicles.current.id`, `vehicles.current.linear` (velocity `[x, y, z]`) | player car speed: near misses, the follow speed cap, yelling |
| `vehicles.current.class` (default `'car'`) | which class rules apply (below) |
| `vehicles.target` / `vehicles.heading` | player car position and heading |
| scheduler spatial entries with `kind: 'traffic'`, `role`, `pose {x, z, yaw}`, `speed`, `id`, optional `class` | civilian cars near a point (police and other roles are skipped) |
| `life.reactTraffic(id, 'flee', seconds)` → traffic `react()` | a yelled-at driver drives off |
| `driverLook(\`${carId}:driver\`)` from `people/appearance.js` | the driver's look (stable per car), for their voice |

Events (host bus):

| Event | Fields used | For |
|---|---|---|
| `vehicle:carjacked` | `id`, `position`, `look`, `fight`, `police`, `animated`, optional `carjack` (seat mode) and `class` | carjack stimulus and the driver's `carjacked` bark (non-animated jacks only) |
| `vehicle:carjack-landed` | `id`, `position`, `look`, optional `carjack` and `class` | the same for animated jacks, once the driver lands |
| `vehicle:pedestrian-hit` | `id`, `other.userData.pedestrianId` | the pain bark; counts as the player's when `id === vehicles.current.id` |
| `vehicle:impact` | `id`, `point`, `speed` | the crash stimulus |

No car generator, mesh, damage, scratch or internal code is edited.

**Vehicle classes** (direction doc §13). `vehicles.current.class` is read with a default of `'car'`, as is a `class` field on traffic entries. The seat's `carjack` mode on a carjack event wins over the class rule when the event carries one (`null` means no street carjack). `VEHICLE_CLASS_RULES` in the adapter:

| Class | Verbs reach people outside | Near miss from | Carjack |
|---|---|---|---|
| car (and any unknown class) | yes | 7 m/s | `door`: the driver shouts about the car |
| motorcycle | yes | 7 m/s | `knock_off`: the rider yanked off cries out in pain |
| bicycle | yes | 4.5 m/s | `knock_off` |
| boat | yes | never | none |
| heli, plane | no (keys 4–6 fall through to other systems) | never | none |

Tested in `tests/social-vehicle-adapter.test.js`.

## Shared perception (police, animals: C14)

`social.perception` is one `createPerceptionSystem` for the city. Pedestrians use the `pedestrian` profile, officers `police`, and drivers `driver`. The `animal` profile (wide angle, keen hearing) is ready for a fauna lane, which registers its animals with `perception.addPerceiver(id, { …, profile: 'animal' })` and reacts in its own handler. The current `onPerceive` ignores perceivers whose records it does not own, so this needs a small dispatch by profile. Police response can ask `perception.witnesses(x, z, r, { kind })` instead of keeping its own line-of-sight list. No C14 notes existed when this was written.

## Measurements

All runs used the RTX 3080 Ti on this PC through the GPU farm (`scripts/gpu-run.mjs`; benches are pinned to this PC).

**Frame time, dense crowd, uncapped.** `scripts/opencity-gpu-bench.mjs --uncapped --scenarios=crowd`, 5 s warm-up and 20 s capture per tier. The runs went in the order off, on, off in a single lock hold (job `jmxaioct6e61f`). Reports are in `test-results/v2/bench-off1`, `bench-on` and `bench-off2`.

Each cell is frame p95 in ms, with GPU p95 in brackets.

| Tier | social off (1st) | social on | social off (2nd) |
|---|---|---|---|
| HIGH | 29.8 (9.7) | 22.0 (9.1) | 19.7 (8.5) |
| MEDIUM | 14.0 (6.8) | 13.7 (6.6) | 31.4 (8.7) |
| LOW | 8.4 (4.3) | 12.7 (5.5) | 13.1 (6.0) |
| MINIMAL | 7.5 (3.6) | 6.9 (3.4) | 10.4 (4.2) |

- **The bench cannot resolve the layer's cost.** The machine is shared with other lanes. The two social-off runs differ by up to 17 ms p95 (MEDIUM), which is far more than any gap between off and on. Social on sits inside the off/off spread on every tier.
- **The MINIMAL social-on run.** Its 58 frames over 33 ms came from an outside stall, not from the layer. The frames arrived on a steady ~122 ms cadence for about 2 s, while the frame callback stayed at ~4–5 ms and the city tick at ~0.5 ms.
- **The lock hold was 902 s**, 2 s over the 15-minute cap, because the three bench passes ran in one hold.

**The layer's own CPU cost** is measured inside the game: the `social` job's time from `social.stats()` in the smoke runs.

| Tier | ms per tick | max ms per tick |
|---|---|---|
| HIGH (verbs) | 0.42 | 5.0 (a single tick; the full run below peaks at 1.7) |
| HIGH (full scenario run, 79 s, 604 ticks) | 0.355 | 1.7 |
| MEDIUM | 0.51 | 1.6 |
| LOW | 0.48 | 1.4 |
| MINIMAL | 0.56 | 1.3 |

- **Per-second budget.** At HIGH's 10 Hz that is about 3.5 ms of CPU per second, or roughly 0.06 ms per frame at 60 fps. On idle frames the per-frame `frame()` hook only steps the captions and talkers.
- **When idle the job is off.** With nobody talking and the sim paused, its rate is 0 Hz.
- **Audio memory is bounded.** After the full HIGH run the decoded-line LRU held 22 lines in 6.03 MB, against a 6 MB soft cap, after 8 evictions. Audio decoded 30 lines and played 33, with 0 failures.
- **Bark traffic.** 153 requests became 38 spoken barks. The rest were rejected: 96 by category cooldown, 14 out of range, 3 already speaking, 2 by speaker cooldown, and 0 preempted. The per-category cooldowns are what keep a crowd from chattering.
- **Perception at HIGH.** Over 604 steps it ran 11,552 checks and 893 rays, with 1 deferred and 0 dropped.

**Social job rate while playing.** `--only=rate` measures this on a fresh page, pointer locked, over 5 s of wall time. It reads each scheduler job's calls from `getState().simulation`. The evidence is in `docs/evidence/v2/`: `report-rate-high-minimal.json`, and the logs `farm-smoke-rate.log`, `farm-smoke-final.log` and `farm-smoke-rate-high.log`.

| Tier | Machine, fps | social Hz (target) | parked-cars Hz (fixed 10) | pedestrians Hz | traffic Hz |
|---|---|---|---|---|---|
| MEDIUM | 3080 Ti, 53.6 | 8.13 (8) | 9.92 | 16.1 | 14.9 |
| MEDIUM | 3080 Ti, 49.7 | 7.76 (8) | 9.55 | 14.9 | 13.9 |
| LOW | 3080 Ti, 43.9 | 5.98 (6) | 9.97 | 12.0 | 10.0 |
| MINIMAL | 3080 Ti, 56.4 | 4.98 (5) | 9.96 | 8.0 | 7.0 |
| MINIMAL | 5090 runner, 15.4 | 4.20 (5) | 4.40 | 4.2 | 4.6 |
| HIGH | 5090 runner, 18.9 | 5.18 (10) | 5.58 | 10.0 | 8.6 |
| HIGH | 3080 Ti, contended, 7.9 | 3.85 (10) | 3.85 | 5.9 | 4.6 |

- **At normal frame rates every tier holds its target.**
- **When the frame loop slows, every scheduler job drops together.** Social keeps the same share as the fixed-rate parked-cars job, so it is not starved by its neighbours.
  - The HIGH runs only happened on loaded machines: a remote runner at 18.9 fps, and this PC at 7.9 fps while other lanes' smokes shared the CPU.
  - At 7.9 fps pedestrians took 5.5 ms per call against the usual 0.4 ms, so the 2 ms HIGH budget let about one job run per frame.
  - The smoke check accepts social at 80% of its target, or 80% of parked-cars' share.
- **The fall in rate is not the scheduler itself.** A pure scheduler simulation at the same frame rates keeps every job at its target down to 8 fps: `createSimulationScheduler` with a fake clock and the measured job costs. The drop is in the frame pipeline (frames on which the scheduler does no work), so it is a follow-up for the scheduler and frame-loop owner, not for V2.
- **The earlier low tick counts are explained.** MEDIUM 38, LOW 37 and MINIMAL 12 in the per-tier stats came from the short pointer-locked windows of the verb runs, because the job is off while the game is paused.

## Evidence

The real-input GPU smoke is `scripts/v2-social-smoke.mjs`. It runs Chrome with the GPU on, pointer lock and real key presses, on all four tiers.

- **The full run passed 19/19 with 0 page errors** (job `jmxaifadn7471`): `docs/evidence/v2/report-full-19of19.json`.
- **Final run on the final code** (`farm-smoke-final.log`). Before the one-hour wait limit stopped it, it passed every HIGH scenario (verbs, conversation, follow, car yell, armed and unarmed walks, gunfire), plus MEDIUM verbs and rate and LOW verbs. MINIMAL was covered by the rate runs. Its one FAIL was the HIGH rate check on a contended machine at 7.9 fps (see Measurements); that check now compares social against its peer job.
- **Car and HIGH-verbs rerun**, after the caption placement fix: 4/4.
- **Follow, armed and gunfire rerun** on the final code (job `jmxaiqh2me904`): 8/8, `docs/evidence/v2/report-follow-armed-gunfire.json`.
  - The follow reaction is now spoken: "Why are you following me?", then "Hello, police? …".
  - An armed walk drew "Put that thing away.", and an unarmed walk past the same crowd drew no panic.

| Screenshot (`docs/evidence/v2/`) | What it shows |
|---|---|
| `high-verb-0-greet-0.jpg`, `high-verb-0-insult-4.jpg` | Greet and an escalated insult on HIGH: the player's line (blue) and the reply, captioned. |
| `conversation-overheard.jpg`, `conversation-mind-your-business.jpg` | Two people talking (smalltalk overheard); lingering gets "Can we help you with something?". |
| `follow-uneasy.jpg`, `follow-react.jpg` | Followed: "Why are you following me?", then a call to the police. |
| `car-insult.jpg` | Yelling from the car ("Learn to drive!") and a pedestrian answering; captions sit above the drive-key bar. |
| `walk-armed.jpg` | Walking past people with a pistol drawn (the reactions are in the report log). |
| `gunfire-call-police.jpg` | After gunfire: panic and a witness phoning it in. |
| `minimal-verb-0-greet-0.jpg` | MINIMAL tier: greet and reply still work with one voice slot. |

**Fixes the smoke found**

- **GameSystems 91cfd9d.** The player's own lines took MINIMAL's only voice slot, so no reply could follow. The player's lines no longer count against the NPC voice limit.
- **GameSystems d1bafd6 and the react bark.** A calm confront after being followed said the "threaten" line, and the 8 s speaker cooldown could swallow the reaction after the "uneasy" line. A calm confront now says "mind your business", and the react bark is forced.
- **Caption placement.** Captions overlapped the taller drive-key bar in a car. They now sit above whichever key bar is visible.
- **Bounded interaction log.** The interaction log grew without limit; it now keeps the last 48 entries.
- **Pointer lock in the smoke.** Headless Chrome sometimes drops pointer lock, which pauses the sim. The smoke takes it back with a real click before each scenario and records `lockLosses`.

## Left / follow-ups

- The real V1 voice pack: drop it in and run `node --test tests/voice-pack.test.js`.
- Radio ducking under barks (about −6 dB), for C9's radio bus.
- Fauna dispatch in `onPerceive` once C14 registers animals.
- Lip-sync beyond nod and gesture (a jaw bone) once C12's rigs settle.
- Police response reading `perception.witnesses()`.
- Scheduler and frame loop (not V2): at low frame rates every scheduler job runs below its rate, although the scheduler alone keeps them on rate in simulation. See Measurements.
