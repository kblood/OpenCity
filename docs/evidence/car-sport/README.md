# CAR-SPORT evidence: the Skarv GT

The Skarv GT (`skarv_gt`) is an original mid-engine two-seat sports car, built with carkit on GameSystems
(`vehicles/skarv_gt/seed.py`, direction B). For the car itself, see `docs/CAR_SPORT_NOTES.md`.

- **GameSystems** (`car/sport`, merged into `main`): 418abd1 is the model in this evidence. 7a74b3a is the generic
  carkit change behind it (`intake_surround.backing_mat`). Earlier commits: d4e5540, ba9cb13, b80c9df, 2ce39df,
  6300d5a and 168a8a1.
- **Asset source**: the design file is on the asset-source repo at be091a7.
- **OpenCity**: `lane/car-sport` vendors GameSystems 418abd1 (`vendor.lock.json`).

## The model
| LOD | Triangles | Budget | Materials | Textures |
|---|---|---|---|---|
| 0 | 91,179 | 100,000 | 33 | 0 |
| 1 | 44,529 | 45,000 | 32 | 0 |
| 2 | 7,913 | 8,000 | 21 | 0 |

- The carkit clip check passes: nothing of the cabin, bay, tubs or liners crosses the body or glass (0 clip, 2 touch: the
  rear arch liners meet the body at their rim, as they should).
- The anchors check passes (`derive_anchors.mjs --check`).
- All twelve lamp channels are present at every LOD.
- **Shared materials.** The GLBs embed no textures, so the game holds no per-car texture copies. Every surface uses
  a standard carkit slot (`Paint`, `Glass_*`, `Lamp_*`, `Interior_*`, `Cavity_Black`, `Trim_*`, `Metal_*`,
  `Rubber_Tire`), which the vehicle-materials system finishes like any other car's.

## Played: car-sport-smoke (real keys, every tier, both worlds)
`scripts/car-sport-smoke.mjs` runs each tier with real key input:
- park the car and walk round it by day and at night;
- get in, launch and drive in the chase camera;
- crash into a parked car;
- get out.

Round-3 model, farm jobs jmxgt4lnk32ed (RTX 5090) and jmxguepkyc5b4 (RTX 3080 Ti). Every tier passed with 0 page
errors, the car upright after the crash, and only the front zone damaged.

| World | Tier | 0-50 km/h | Speed reached | Crash | Health |
|---|---|---|---|---|---|
| legacy | HIGH | 1.52 s | 61.5 km/h | 84.1 km/h into the parked car | 1.00 → 0.89 |
| legacy | MEDIUM | 1.51 s | 63.2 km/h | 85.7 km/h | 1.00 → 0.88 |
| legacy | LOW | 1.52 s | 62.4 km/h | 85.7 km/h | 1.00 → 0.89 |
| legacy | MINIMAL | 1.51 s | 64.4 km/h | 85.7 km/h | 1.00 → 0.89 |
| real | HIGH | 1.52 s | 61.5 km/h | 84.4 km/h | 1.00 → 0.89 |
| real | MEDIUM | 1.51 s | 61.8 km/h | 82.9 km/h | 1.00 → 0.88 |
| real | LOW | 1.51 s | 62.4 km/h | 82.9 km/h | 1.00 → 0.89 |
| real | MINIMAL | 1.51 s | 62.4 km/h | 85.5 km/h | 1.00 → 0.89 |

For comparison, the Vireo coupe in the same legacy smoke runs 0-50 in 3.08 s and hits the parked car at 57.7 km/h
(HIGH).

`scripts/l1-player-car-smoke.mjs --model=skarv_gt` gets in with F and drives with W, sampling the car the player
sees. Every tier passed in both worlds, drawn at LOD 0 at the player's car:

| World | HIGH | MEDIUM | LOW | MINIMAL |
|---|---|---|---|---|
| legacy | 123.3 km/h | 117.8 km/h | 111.9 km/h | 112.6 km/h |
| real | 121.6 km/h | 115.4 km/h | 116.7 km/h | 116.1 km/h |

The script now takes `--model=<id>`. Peak VRAM on that job: 1336 MB.

## Gate and tests
- **Farm gate** (`npm run gate -- --lane=car-sport`, job jmxgvhcjaaa60, RTX 3080 Ti, MEDIUM): every check passed in
  both worlds (boot, walk, drive, shop buy, bus, wanted and chase, swim, memory, no page errors).

  | World | Heap | Textures | Geometries | Budget |
  |---|---|---|---|---|
  | legacy | 518 MB | 300 | 2857 | 950 MB, 440 textures |
  | real | 794 MB | 286 | 4419 | 950 MB, 440 textures |

  Peak VRAM was 1289 MB.

- **Unit tests** (`node --test --test-concurrency=3`): 742 of 743 passed. The one failure was
  `slot-batch.test.js` "the hold cap skips the phases…", a timing test that ran out its 0.04 min hold while the PC
  was busy. The file passes 12/12 on its own; it is unrelated to this lane.

## Blind review (3 rounds, the brief's maximum)
Each round went to a fresh reviewer agent with no access to code or names. The reviewer got contact sheets of the
same in-game views of the Skarv and of the Vireo coupe (the reference), with A and B shuffled per row:
- tiers HIGH and LOW;
- by day: front 3/4, rear 3/4, side and cabin;
- driving: chase camera by day and at night, and a crash;
- at night: front 3/4, rear 3/4, side and cabin.

The reviewer scored each row 1-10 on seven criteria: proportions and stance; surfaces and panel gaps; lamps; wheels
and tyres; glass, cabin and clipping; artefacts (10 = none); overall realism. The averages below are over the rows.

| Round | Skarv GT | Vireo coupe | Fixed after the round |
|---|---|---|---|
| 1 | 5.4 | 4.8 | Exported each material's own Principled, so the paint no longer read as matte clay (GameSystems 8e4e43f, found by CAR-LUX). Squarer tail corners (2-4 cm). 26 mm plate recess. Silver-painted alloys. Lit low-beam projectors and bowl. |
| 2 | 5.4 | 4.9 | Lower intake edge moved off the nose seam (the cut had torn a paint tooth into the opening). Matte intake backing. Softer lower side line. 9 mm wing chrome on the head lamp. 11 mm tail light guides. |
| 3 | 4.9 | 5.7 | None (last round) |

Round 2 and round 3 got the same Vireo images, and the Vireo still moved from 4.9 to 5.7, so the spread between
reviewers is as large as the gap between the cars.

Round 3 per criterion:

| Car | Proportions | Surfaces | Lamps | Wheels | Glass/cabin | Artefacts | Overall realism |
|---|---|---|---|---|---|---|---|
| Skarv GT | 5.0 | 4.9 | 4.1 | 6.0 | 4.9 | 4.7 | 4.8 |
| Vireo coupe | 6.0 | 6.0 | 5.5 | 6.0 | 5.3 | 5.1 | 5.9 |

The Skarv defects still open after round 3 are listed under "Known limits".

## Performance and memory (MEDIUM)
A/B on one machine (DESKTOP-4CE4B1R, RTX 3080 Ti), MEDIUM tier, uncapped.
- The **lane** is OpenCity master 9027bbec plus this lane (job jmxgw6rpn302e).
- The **base** is master 9027bbec itself, with no Skarv in the catalog (job jmxgwt4ol04b9).
- Each side ran `opencity-gpu-bench.mjs --scenarios=drive,lineup` and `load-memory-probe.mjs`, one run each.

| Scenario | | Renders/s | Frame p50 / p95 ms | GPU p50 / p95 ms | Draws p50 | Triangles p50 |
|---|---|---|---|---|---|---|
| drive | base | 45.5 | 20.5 / 35.0 | 12.1 / 17.2 | 395 | 948,806 |
| drive | lane | 40.5 | 23.4 / 32.5 | 13.5 / 19.8 | 490 | 973,585 |
| lineup | base | 78.3 | 12.3 / 15.6 | 8.8 / 10.9 | 343 | 1,151,966 |
| lineup | lane | 63.7 | 15.1 / 32.4 | 10.0 / 12.1 | 411 | 1,288,784 |

- **lineup.** The scene parks one car of every parking model in front of the camera, so the lane's lineup has one
  more car at LOD0.
  - That car costs +68 draws (its 33 material slots plus their shadow draws), +137k triangles and about 1.2 ms of
    GPU p50.
  - The frame p95 rises with the CPU's render submit (16.0 ms against 13.2 ms p95).
- **drive.** Traffic picks change with the catalog: the Skarv takes 3 % of the city-wide share, and the traffic seed
  then draws different models. The two runs therefore don't show the same cars.
- Both sides are single runs on a PC that other lanes were using for CPU work, so treat the frame percentiles as
  ±10 %.

Memory (`load-memory-probe.mjs --tier=medium`):

| | Renderer private peak | GPU private peak | JS heap | Geometries | Textures | Programs | Texture MB |
|---|---|---|---|---|---|---|---|
| base | 1241 MB | 2199 MB | 467 MB | 2060 | 203 | 158 | 588 |
| lane | 1278 MB | 2165 MB | 494 MB | 2421 | 210 | 160 | 568 |

- The Skarv adds about 37 MB of renderer memory and 27 MB of heap: three LODs of geometry, +361 geometries.
- It adds 2 programs and 7 textures. The GLBs carry no textures, so the vehicle systems make the new ones at runtime
  per model, not per car. One example is vehicle-materials' grime map, baked once per model and shared by every car
  of that model.

## Shots
- `game/`, round-3 model:
  - `legacy-*`: every view at HIGH; front 3/4, chase by day and at night, crash and night rear at MEDIUM, LOW and
    MINIMAL.
  - `real-*`: the same in `?world=real`, without the crash shot (the real world's crash camera looks into the wall
    the car hit).
  - `l1-<world>-<tier>-drive`: the L1 player-car smoke's driving frame.
- `studio/`: Cycles studio renders. The front 3/4, side, rear 3/4 and both lamp close-ups are the round-3 build
  (GameSystems 418abd1). The cabin, arch, bay, door and open-lid views are GameSystems d4e5540; round 3 did not
  change those areas.
- `look/`: the A and B look drafts the owner chose between.

## Known limits
- **Lamps at night.** The game drives every lamp channel at emissive intensity 3 times the material's emissive
  colour.
  - carkit's `Lamp_LED_Red` (1, .04, .02) then tone-maps to orange, so the Skarv's tail bar reads amber at night.
  - The hand-made Vireo has no emissive colour, so it falls back to its darker base colour and stays red.
  - The fix is a lamp emissive colour and level for M1-E; this lane does not touch materials.
- **Grey corner ducts.** Even matte cavity black lights up grey at grazing angles in the corner ducts, because the
  game has no specular occlusion. A mesh insert in the ducts (carkit's grille mesh does not reach round the
  corner yet) would hide the backing.
- **Far headlamp.** From a front 3/4 view, the far headlamp's DRL and chrome still read as a small badge on the nose.
- **Crash.** At 85 km/h the front lid swings open on the empty black front tub, and the fascia falls away. That is the
  generic damage rig on a mid-engine nose with nothing modelled in front of the axle.
- **Plates and mirrors.** The plates are blank (no plate text or plate lamp in any car), and the mirror faces have
  no mirror material. Both are game-wide.
- **Reviewer view.** The reviewer saw no difference between HIGH and LOW on the car. Its LOD0 is drawn on every
  tier; only shadows differ.
