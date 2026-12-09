# M1-E: new car paint and materials

Before this lane the cars drew with their models' stock materials:
- At night the windscreens and the unlit lamp lenses read as solid white panels.
- A broken headlamp was a grey glitter speckle.
- A crash left a flat scratch overlay.

This lane brings in the GameSystems vehicle-materials kit through vehicle-render's `materialHooks`. It covers paint, metal and
chrome, glass, lamp lenses and crash marks:
- **Paint finishes:** solid, metallic, pearl, satin, matte, chrome and wrap, each with a clear coat.
- **Wear field:** a per-car wear field in UV1 holds the scrapes, gashes, primer and bare metal, and they follow the dent.
- **Glass:** laminated, tempered and acrylic glass crack the way each really breaks. A struck lamp cover goes white round the hit.
- **Windscreens:** they mirror the time-weather sky colour, so at night they go as dark as the sky.

Look first at `shots/ab-real-high-night-street-mine.jpg`, then `shots/ab-legacy-high-day-crash-target.jpg`.

The design history, every tier setting and the wiring are in docs/M1E_MATERIALS_NOTES.md. The kit's own doc is
docs/vehicle_materials.md in GameSystems.

## Sources and licences
- **Code:** all of it is shader and JavaScript code written for M1-E in the GameSystems kits (MIT, like the rest of the kits):
  - `extensions/vehicle-materials`: paint, wear field, AO and grime bake, glass, liveries and tiers;
  - the hooks and the night sky for the windscreens in `extensions/vehicle-render`.
- **No external assets:** no texture, model or other file was added. The wear field, the AO bake and the liveries are generated at
  run time.
- **Design:** the finishes are generic, copying no maker's paint, livery or another game's cars.

## Wiring
- **Where it is wired:** `src/game/vehicles/car-materials.js` builds the kit and hands its hooks to `cacheVehicleModels`.
- **Tier changes:** the quality tier, including the auto governor's steps, only sets uniforms, so a tier change never compiles a
  program.
- **Warm-up:** the paint, glass, burst and bake programs are compiled behind the entry gate, with the vehicle warm-up.
- **On-demand frames:** the city still draws on demand. The materials ask for frames only while a bake, upload or falling glass is
  busy.
- **Marked cars keep their full mesh:** a car with paint marks stays on its full mesh out to the middle mesh's range
  (`visualLOD({ marked })` in `src/game/vehicles/parking.js`), because the marks live in the full mesh's wear field. A crashed car
  or two near the player costs a few draws.
- **A/B control:** `?carMaterials=off` draws the cars as before M1-E.
- **Vendor bump:** this lane vendors GameSystems main 663d19a. Besides the materials, that bump also brings in R4-1c's and
  LOOK-1's GameSystems changes that were on main: far-field, water and facades from R4-1c, and the far-field night band height from
  LOOK-1. The sky kit is not vendored.

## Tiers
| Tier | Wear field | Livery | AO bake | Flake | Orange peel | Glass cubes |
|---|---|---|---|---|---|---|
| HIGH | 768 | 1024 | 512, 96 directions | 1 | on | 160 |
| MEDIUM | 512 | 1024 | 512, 64 directions | 0.8 | on | 90 |
| LOW | 512 | 512 | 256, 64 directions | 0.5 | off | 36 |
| MINIMAL | 384 | 512 | 256, dirt affinities and shelter only | 0 | off | crazing only |

- **Memory:** a wear field exists only for a damaged car: one RGBA texture, 2.4 MB at 768².
- **Shared materials:** the paint, glass and burst materials are shared, with no per-car texture copies.

## Verification as the player
`scripts/m1e-shots.mjs` uses real keys:
- F gets into the car, and W/A/D drive it into a parked car at about 39 km/h.
- It shoots street-level, chase-camera and crash views at 14:00 and 22:00, on all four tiers, in both worlds.
- **Cars:** in the legacy world the player's car is the Vireo coupe and the parked car is the Halden SUV. In the real world the
  player's car is the Mote hatch and the parked car is the Tolvan box van.
- **Both sides on one machine:** each tier is shot twice on the same build and machine, once with the materials and once with
  `?carMaterials=off`. Every run passed (round 3: 16 boots, 13 shots each).
- **After the crash:** both cars were on their full mesh, with their paint marks drawn.

| shot | what it shows |
|---|---|
| `shots/ab-real-high-night-street-mine.jpg` | 22:00, HIGH, M1-E left and before right: the windscreen and unlit headlamps no longer glow white |
| `shots/ab-legacy-high-day-crash-target.jpg` | the struck Halden: scrapes and dulled clear coat follow the dent, the cracked tail lamp keeps its red |
| `shots/ab-legacy-high-night-crash-mine.jpg` | the Vireo's struck headlamp cover, stress-whitened round the hit, against the old glitter speckle |
| `shots/legacy-day-crash-mine-4tiers.jpg` | the crushed Vireo on HIGH, MEDIUM, LOW and MINIMAL |
| `shots/legacy-day-crash-target-4tiers.jpg` | the struck Halden on all four tiers |
| `shots/real-day-street-mine-4tiers.jpg` | the Mote at 14:00 in the real world, all four tiers |
| `shots/real-night-street-mine-4tiers.jpg` | the Mote at 22:00, all four tiers: dark glass and paint, no white panels |

## Blind review
A fresh reviewer agent judged contact sheets each round:
- **Setup:** M1-E and `carMaterials=off` (the cars as on master) were shuffled per row, and the key was hidden.
- **Rubric:** each side was scored 0–3 per criterion: paint, metal/chrome/tyres, glass and lamps, crash marks, and free of
  artefacts.
- **Coverage:** both worlds, all four tiers, day and night, before and after the crash.

| round | rows | M1-E preferred | before preferred | equal | what it found |
|---|---|---|---|---|---|
| 1 | not tallied | | | | M1-E lost the undamaged cars: a milky grey veil over metallic paint. The night windscreens glowed white on both sides |
| 2 | 96 | 39 | 11 | 46 | Night glass fixed. M1-E lost on crash marks (15 rows): a struck lamp cover only cracked, and the parked van's marks went with its middle mesh |
| 3 | 104 | 44 | 6 | 54 | Lamp covers whiten round the hit; marked cars keep their full mesh. M1-E scores at least as well as before on every criterion |

The round-3 means, M1-E against before:

| criterion | M1-E | before | rows M1-E higher | rows M1-E lower |
|---|---|---|---|---|
| paint | 1.52 | 1.50 | 6 | 4 |
| metal, chrome, tyres | 1.55 | 1.53 | 1 | 0 |
| glass and lamps | 1.80 | 1.12 | 44 | 3 |
| crash marks | 1.20 | 1.08 | 11 | 3 |
| free of artefacts | 2.80 | 2.16 | 38 | 0 |

Round 3 per tier, as M1-E / before / equal:

| tier | legacy | real |
|---|---|---|
| HIGH | 7 / 1 / 5 | 4 / 0 / 9 |
| MEDIUM | 8 / 1 / 4 | 4 / 2 / 7 |
| LOW | 8 / 1 / 4 | 2 / 1 / 10 |
| MINIMAL | 7 / 0 / 6 | 4 / 0 / 9 |

- **What the reviewer flagged:** every problem the reviewer listed was on the before side except two: the greyer paint and the
  blue speckle in broken night lamps (both under Open issues).
- **Lane bar not met:** the lane's absolute bar (paint, glass and crash marks at 2 or more on HIGH and MEDIUM) was not met in
  round 3. Most of the shortfall scores the same on both sides: night paint scored 1 on both, and most crash rows scored 1 on
  both. The coordinator approved the landing on the relative result.

## Perf and memory
`scripts/m1e-perf.mjs` ran as one farm job on one RTX 5090, in the order ABBA then BAAB:
- **One build:** both sides use the same build. "Before" is `?carMaterials=off`.
- **Uncapped:** frame-rate limit and vsync off, so frame time is the cost.
- **Each side ran 4 times:**
  - the GPU bench's lineup (every car model up close) on all four tiers;
  - the drive on MEDIUM;
  - the load-memory probe on MEDIUM.
- **Values:** the means of the 4 runs.

| scenario | tier | frame p50 ms (M1-E / before) | frame p95 ms | draws p50 | triangles p50 | textures |
|---|---|---|---|---|---|---|
| lineup | HIGH | 3.8 / 3.8 | 8.0 / 8.3 | 382 / 382 | 1,453,366 / 1,453,366 | 879 / 970 |
| lineup | MEDIUM | 3.4 / 3.5 | 7.7 / 8.2 | 369 / 369 | 1,237,853 / 1,237,853 | 872 / 960 |
| lineup | LOW | 2.9 / 2.7 | 6.3 / 6.2 | 340 / 324 | 949,410 / 910,276 | 869 / 957 |
| lineup | MINIMAL | 2.4 / 2.6 | 5.4 / 5.5 | 288 / 288 | 1,058,289 / 1,058,289 | 860 / 920 |
| drive | MEDIUM | 4.3 / 4.3 | 10.0 / 9.5 | 372 / 372 (max 432 / 427) | 1,068,330 / 1,066,838 | 864 / 946 |

- **MEDIUM:** draws do not change. Frame p50 is equal or lower.
- **Drive p95 on MEDIUM:** 10.0 against 9.5 ms is within the run-to-run spread: M1-E's runs ranged 9.1–10.9 ms and before's
  9.0–10.5 ms. GPU p50 is 2.07 against 2.01 ms.
- **Textures:** about 90 fewer on every tier, because a model's own flake normal map is dropped from the body paint.
- **LOW lineup:** the one measured cost. It draws 16 more calls and 4 % more triangles with the same mesh levels per car, and
  frame p50 is 0.2 ms higher in all four runs (p95 is level). The cause is not found yet (Open issues).

Load-memory probe, MEDIUM, peak over one load (MB; the mean of 4, with the range):

| | M1-E | before | change |
|---|---|---|---|
| total private | 18,929 (18,901–18,960) | 18,979 (18,950–19,006) | -50 |
| renderer process private | 4,495 (4,487–4,501) | 4,562 (4,556–4,567) | -67 |
| GPU process private | 14,304 (14,273–14,343) | 14,313 (14,271–14,385) | -9 |
| total working set | 8,140 (7,944–8,236) | 7,899 (7,737–8,042) | +241 |

- **Committed memory:** private memory does not rise. The working set, the resident part, is 3 % higher; it swings by 300 MB
  between runs of one side.
- **Damaged cars:** a damaged car adds its wear field, 1 MB at MEDIUM's 512², which none of these undamaged runs had.

## Tests and gates
- **Unit suite:** `node --test --test-concurrency=3` passes 628 of 628 on the lane head after merging master.
- **Gate:** `node scripts/farm-gate.mjs --lane=m1e` (farm job jmxfzvzrq9f52, RTX 5090) on the lane head after the master merge
  and the GameSystems 663d19a vendor passes in both worlds: boot, walk, drive, shop buy, bus, wanted and chase, swim, and no page
  errors (`gate/report.json`).
- **Player-car smoke:** `scripts/l1-player-car-smoke.mjs` passes on HIGH, MEDIUM, LOW and MINIMAL (68–73 km/h, full mesh, drawn
  at the car).
- **M1-E shots:** `scripts/m1e-shots.mjs` passes all 16 boots in round 3 (both worlds, four tiers, both sides).
- **Vendor check:** `npm run sync -- --check` reports 0 problems against GameSystems 663d19a.
- **GameSystems tests:** the suite at 663d19a passes 1602 of 1620 tests. The 2 failures are not this lane's (Open issues).

## Open issues
New with M1-E:
- **Greyer undamaged coupe paint:** the undamaged Vireo's paint reads slightly flatter and greyer than before in the legacy
  street views on HIGH, LOW and MEDIUM, and the Mote's on real MEDIUM. These are 4 of the 104 round-3 rows, where the parked
  Halden reads deeper. The street-mirror share of the clear coat is the likely knob.
- **Blue speckle in broken night lamps:** the struck headlamp cover's crazing shows as a fine blue speckle at 22:00 in the real
  world on LOW and MEDIUM (round 3, S24 and S28).

Seen in the perf run, not in the review:
- **LOW lineup costs more:** the LOW lineup draws 16 more calls and 39k more triangles (frame p50 +0.2 ms on a 5090) with every
  car on the same mesh level as before. HIGH, MEDIUM and MINIMAL draw exactly what they did.
  - LOW is the only tier where the lineup's Halden is on its middle mesh, so the Halden's middle mesh is the suspect.
  - The extra triangles are about one more copy of its parts, which points at patched parts drawn outside the multi-draw pool, or
    drawn twice.
  - The cause is not confirmed. The next step is the scene's draw list at LOW, with the materials on and off.

Shared with before, or outside this lane:
- **Night paint:** it scores 1 on both sides. A sharp clear-coat reflection of a real sky needs LOOK-1's environment map. That map
  must be set before the vehicle warm-up, or every car program relinks once.
- **Windscreens without a plain-colour sky:** they fall back to the hemisphere light when the scene background is not a plain
  colour.
- **Black patches in crushed panels:** the black hood liner and the crushed inner faces show through on both sides.
- **Cyan smear:** a cyan smear lies on the road under the Mote's bumper in the real-world HIGH day crash, on both sides.
- **The Tolvan takes almost no marks:** in the real world the Mote runs under the Tolvan's underride bar, so the van takes almost
  no marks. Crash outcomes also vary from run to run, the same on both sides.
- **Night lamp blowouts:** lit lamps blow out at night (vehicle extension `emissiveIntensity` 3).
- **Pools:** patched materials are kept out of the batched multi-draw pools.
- **Tyres and chrome trim:** they keep the model's own materials; the kit has no tyre or trim shading of its own.
- **GameSystems test failures:** the GameSystems suite fails 2 tests that are not this lane's:
  - `extensions/sky` is missing from the extension-boundaries dependency list (LOOK-1's);
  - the generated schemas test (line endings).
