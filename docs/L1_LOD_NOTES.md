# L1: levels of detail (cars, people, buildings)

Play-test: the low-poly LODs were far too crude and switched in far too close; the target is hyper-realism.

Scope as agreed with the coordinator: every crude stand-in leaves the game (box and silhouette cars, primitive people figures,
the separate hand-made low models). A level of detail is now the **same model with fewer triangles** (GameSystems
`tools/lod`, a port of IWSDK `tools/assetctl` lod/optimize on meshoptimizer + gltf-transform), and far away an **octahedral
impostor baked from the real model** (GameSystems `extensions/impostors`, after three.ez octahedral-impostor, MIT). Switches sit far out,
hold a margin (hysteresis) and cross-fade with a dither.

## Inventory: distances per tier (metres from the player), before and after

| | HIGH | MEDIUM | LOW | MINIMAL |
|---|---|---|---|---|
| Draw distance / fog (near 0.46x) | 205 | 135 | 88 | 56 (unchanged) |
| **Cars, before** | LOD0 < 5.5-7, LOD1 < 23-30, LOD2 < 68; parked cars past 12 m a ~250-triangle box silhouette (`far-cars.js`) to 74; traffic drawn to 84 | LOD0 < 4.5-5, LOD1 < 17-22, LOD2 < 56; silhouette past 9 m to 62; traffic to 65 | LOD0 < 3.3, LOD1 < 11-14, LOD2 < 44; silhouette past 8 m to 50; traffic to 50 | LOD1 < 7-8, LOD2 < 34; silhouette past 6 m to 40; traffic to 39 |
| **Cars, after** | LOD0 < 18, LOD1 < 70, LOD2 < 120, impostor to 205 | 14 / 45 / 80, impostor to 135 | 10 / 24 / 42, impostor to 88 | 6 / 14 / 26, impostor to 56 |
| Car hold / fade | | 8 % past each edge; impostor dithers in over 0.35 s, the mesh stays until it is opaque | | |
| Parked car models (slots) | radius 74 -> 122, max 90 -> 190 | 62 -> 97, 60 -> 120 | 50 -> 62, 38 -> 56 | 40 -> 38, 20 -> 22 |
| Parked slots past the radius | nothing -> impostor from the slot plan to 205 | -> to 135 | -> to 88 | -> to 56 |
| Traffic drawn / lives to | 84 / 105 -> 128 / 130 | 65 / 88 -> 106 / 108 | 50 / 69 -> 78 / 80 | 39 / 53 -> 54 / 56 |
| **People, before** | CC rig < 18, primitive instanced figure (`pedestrian-batch.js`) to 58; 40 people | rig < 13, figure to 44; 24 | rig < 10, figure to 34; 12 | rig < 7, figure to 24; 6 |
| **People, after** | rig < 30 (mesh LOD1 past 12 m, LOD2 past 22 m), yaw-ring impostor to 130; 56 people | rig < 22 (9 / 16), impostor to 106; 36 | rig < 14 (5.6 / 10), impostor to 72; 18 | rig < 9 (3.6 / 6.6), impostor to 48; 8 |
| Seated people (traffic drivers) | | baked seated impostors (one frame, 8 yaws) behind the glass of far traffic | | |
| **Buildings** detail (facade panes, signs) | 130 -> 230 | 95 -> 160 | 60 -> 110 | 35 -> 75 |
| City facades / roof caps | 106 / 120 -> 223 / 223 | 55 / 66 -> 153 / 153 | 0 / 38 -> 106 / 106 | 0 / 0 -> 74 / 74 |
| Shadows | camera +-39 m, far 145 (unchanged) | same | off | off |
| Animals (lod / draw) | [10, 28] / 85 (unchanged) | [8, 22] / 65 | [6, 16] / 50 | [5, 12] / 38 |
| Props (fountain particles) | 95 (unchanged) | 75 | 55 | 0 |
| Trees | box crowns at every distance (unchanged, see follow-ups) | | | |

Facades and roofs now reach past the draw distance on every tier (the city chunks stream to distance + 18), so a building
never turns into a plain box as it recedes.

## How it works

- **Car mesh LODs** (`GameSystems tools/lod/lod.mjs --manifest vehicles`): each primitive simplified on its own with
  meshoptimizer's attribute-aware simplifier (normals and UVs weigh in) under an error bound (0.8 % / 2.5 % of the car's
  extent); glass, lamps, badges and plates keep twice the triangles. Node hierarchy and names, materials, UVs, wheels, doors and
  lamps are kept, so game code (doors, damage, lamps, wheel pivots) works at every level. Checks: structure preserved, bounds
  drift <= 3 % (max seen 0.75 %), every level smaller than the one before.

  | Model | LOD0 | Old hand-made LOD1 / LOD2 | Generated LOD1 / LOD2 |
  |---|---:|---:|---:|
  | aster_sedan (schema 1, one far file) | 237,307 | 79,803 | 61,359 (25.9 %) |
  | vireo_coupe | 136,360 | 41,492 / 7,306 | 50,516 / 21,350 |
  | mote_hatch | 139,908 | 44,344 / 7,512 | 51,222 / 18,009 |
  | halden_suv | 155,934 | 42,956 / 7,418 | 67,367 / 31,843 |
  | tolvan_box | 166,164 | 51,951 / 9,322 | 80,590 / 33,574 |

  The generated LOD2s are 2.5-3.6x the old crude ones: each car has ~121 primitives, and the error bound stops the simplifier
  before it would cut a part's outline (a 0.1 error bound still leaves halden at 17-19k). That is the price of keeping the shape.
- **Car impostors** (`vehicle-render/impostors.js`): one octahedral bake per model from its LOD1 (12x12 views of 64 px on HIGH,
  56 / 48 / 48 px below), albedo plus a normal target whose alpha packs the part class (paint takes the car's colour per
  instance, lamps glow by night) and the source roughness. Glass is captured at the pale blue-grey the glossy far pane shows by day (the impostor has no
  environment reflection), metallic paint darker by its metalness, so the photograph matches the LOD2 at the switch. Paint is
  captured at mid grey and scaled back up by the tint: the albedo atlas is mip-mapped but the part classes cannot be, so far
  texels at a paint edge read as trim instead of white specks. Capture stand-ins re-read the source colours on every bake, so
  a pooled people rig recoloured in place is photographed in the look being baked, not the first one it wore. A damaged, moving or occupied car never becomes an impostor
  (`window.__opencityTest.car(id).impostorBlock` says why).
- **People**: the pooled CharacterCreator rigs draw run-time mesh LODs of themselves (`people/rig-lod.js`: index-only levels of
  the same skinned geometry, sharing vertices, skin weights and morphs; built lazily, one rig per frame), then a yaw-ring
  impostor (`people/far-people.js`): each look photographed from 8 directions at 6 walk phases plus standing, stepped by the
  distance walked, lit by the scene from baked normals.

## Memory and cost

Impostor atlases (two RGBA8 textures with mips, measured in the shots): cars 26.3 / 20.1 / 10.3 / 6.6 MiB, people
61.3 / 31.3 / 8.2 / 3.2 MiB (HIGH / MEDIUM / LOW / MINIMAL). Car impostors draw in one call per model (5), people in one.

Player-view frames at 1920x1080 (`scripts/l1-lod-shots.mjs`, the street down the x = 0 avenue, walking with W, driving with W;
before = master 2539123, after = this branch on master 63b5ca2, so the after city also has R7's textured shells):

| Tier | Street draws / triangles | Walk | Drive |
|---|---|---|---|
| HIGH | 385 / 0.76 M -> 756 / 3.07 M | 338 / 0.95 M -> 784 / 3.22 M | 490 / 1.03 M -> 698 / 3.13 M |
| MEDIUM | 190 / 0.36 M -> 526 / 1.65 M | 206 / 0.56 M -> 508 / 1.90 M | 340 / 0.71 M -> 671 / 2.02 M |
| LOW | 77 / 0.18 M -> 363 / 0.85 M | 146 / 0.51 M -> 362 / 1.12 M | 244 / 0.51 M -> 375 / 0.68 M |
| MINIMAL | 95 / 0.22 M -> 172 / 0.34 M | 117 / 0.30 M -> 119 / 0.68 M | 141 / 0.38 M -> 267 / 0.70 M |

Where the triangles go (frustum-culled breakdown, HIGH street): instanced car batches 2.57 M, skinned rigs 0.25 M, traffic cars 0.19 M,
the city, props and buildings ~0.17 M together. The growth is the cars: parked and traffic cars are now real meshes to
120 m (HIGH) instead of 250-triangle boxes past 12 m, at 18-80k triangles each. Where the draws go (HIGH street, main pass,
`scripts/l1-perf-probe.mjs --draws`): 269 before, 510 after; 239 are instanced car batches, one per model x paint variant x
level x material (Cavity_Black alone is 27), and 53 the CharacterCreator rigs.

Frame-time regressions found on the way and fixed (CPU profiles of the HIGH walk, same harness):

- People bake thrash: the yaw-ring atlas LRU evicted looks still on screen, so every frame re-baked one. Slots now sized to
  the population (HIGH 56 / MEDIUM 36), a slot used within 30 frames is never evicted (`hold`), one bake per frame, and a
  re-dressed pedestrian frees its old look (`forget`).
- Morph textures: three.js builds a morph DataArrayTexture per geometry, so each rig LOD level paid one. The levels now bake
  the rig's fixed morph weights into their positions and normals (`geometryLODs(..., { morphInfluences })`).
- One bake = 7 material swaps and 7 tile passes; now one swap and one pass with a pose callback per tile.
- Batched parked cars kept their frozen leaf meshes in the graph, so updateMatrixWorld and projectObject walked thousands of
  hidden nodes; they are detached while batched and restored on unbatch.
- Far cars drew their glass and the lenses of multi-primitive rear lamps per car (8 lens meshes x 18 cars plus ~110 glass
  groups on the HIGH street); past LOD0 the panes and lenses now join the instanced batches (685 -> 510 main-pass draws), and
  LOD2 hides the cabin parts nobody sees through far glass (carpet, headliner, gauges, engine, cargo floor).
- Far people are photographed at rig LOD1 instead of LOD0 (a bake is 56 renders of the rig).
- LOD0 cars (136-237k triangles) now end at 18 m on HIGH and 14 m on MEDIUM (were 30 / 20).

Together: 23 -> 142 frames in the same 5.6 s profile window.

Uncapped bench, before = master 63b5ca2, after = this branch merged on it, same evening, one machine (DESKTOP-4CE4B1R,
RTX 3080 Ti, D3D11, Chrome under the farm's 50 % CPU cap at idle priority, 1920x1080; `scripts/opencity-gpu-bench.mjs
--uncapped --existing-dist --scenarios walk,drive,crowd --tiers high,medium,low,minimal`). Draws and triangles are the
per-frame p50 of the whole frame; first frame is from page load. Every run passed its checks with no browser errors.

| Tier / scenario | renders/s | frame p50 / p95 ms | GPU p95 ms | draws p50 | triangles p50 | first frame s |
|---|---|---|---|---|---|---|
| high walk | 65.2 -> 30.9 | 14.8 / 31.6 -> 30.5 / 46.5 | 11.1 -> 17.7 | 339 -> 631 | 0.53 M -> 2.35 M | 19.5 -> 30.8 |
| high drive | 57.9 -> 24.3 | 16.3 / 31.7 -> 36.1 / 69.6 | 13.1 -> 22.9 | 360 -> 674 | 0.79 M -> 3.34 M | 9.5 -> 16.0 |
| high crowd | 78.8 -> 32.1 | 12.4 / 15.7 -> 30.1 / 38.3 | 9.5 -> 16.1 | 312 -> 670 | 0.48 M -> 2.76 M | 9.0 -> 14.7 |
| medium walk | 102.4 -> 42.7 | 9.6 / 12.8 -> 22.7 / 27.0 | 7.7 -> 13.3 | 248 -> 574 | 0.30 M -> 1.15 M | 15.0 -> 23.5 |
| medium drive | 63.2 -> 40.2 | 15.0 / 31.9 -> 23.0 / 33.9 | 12.0 -> 15.9 | 349 -> 515 | 0.72 M -> 1.87 M | 7.0 -> 14.4 |
| medium crowd | 92.6 -> 43.8 | 10.5 / 13.1 -> 22.0 / 29.0 | 8.3 -> 12.4 | 279 -> 539 | 0.36 M -> 1.31 M | 6.7 -> 13.7 |
| low walk | 187.3 -> 86.3 | 5.1 / 7.0 -> 11.3 / 13.7 | 3.1 -> 8.2 | 141 -> 336 | 0.15 M -> 0.43 M | 19.6 -> 23.5 |
| low drive | 79.9 -> 70.1 | 12.2 / 16.4 -> 13.5 / 18.2 | 9.1 -> 10.3 | 321 -> 370 | 0.63 M -> 1.10 M | 7.7 -> 10.8 |
| low crowd | 159.8 -> 89.5 | 6.1 / 8.3 -> 10.7 / 13.5 | 3.8 -> 7.8 | 159 -> 338 | 0.19 M -> 0.49 M | 7.9 -> 10.4 |
| minimal walk | 212.3 -> 177.0 | 4.5 / 6.6 -> 5.4 / 7.4 | 2.8 -> 4.1 | 103 -> 159 | 0.11 M -> 0.17 M | 10.1 -> 9.7 |
| minimal drive | 134.2 -> 99.7 | 7.2 / 10.0 -> 9.7 / 12.5 | 6.0 -> 9.1 | 158 -> 241 | 0.40 M -> 0.68 M | 8.5 -> 9.7 |
| minimal crowd | 235.6 -> 207.7 | 3.9 / 6.0 -> 4.5 / 6.6 | 3.0 -> 3.8 | 113 -> 153 | 0.15 M -> 0.17 M | 8.0 -> 9.9 |

**The cost grows, honestly a lot on HIGH and MEDIUM**: about half the renders per second on HIGH (65 -> 31 walking, 58 -> 24
driving) and MEDIUM (102 -> 43 walking), 1.6-2.3x the frame p50, 1.9x the draws and 4x the triangles. LOW loses 12-54 %,
MINIMAL 12-26 %. The frame is mostly CPU (GPU p95 stays at 8-23 ms while frame p50 doubles): one instanced draw per model x
level x material for the far cars (~240 draws on the HIGH street) and the larger crowd of real rigs (rig to 30 m instead of
18 m). The previous L1 build, before the draw and bake fixes listed above, was at 19 / 17 renders/s on HIGH walk / drive.
Cuts not done yet, in order of payoff: one BatchedMesh (multi-draw) per material across all car models and levels instead of
one InstancedMesh per model and level (~-200 draws on HIGH); a far-only merged LOD2 (~8k triangles per car instead of
18-34k); shorter rig distance on MEDIUM.

Boot: the first frame comes 4-11 s later on HIGH and MEDIUM, 0-4 s on LOW and MINIMAL (column above, under the farm's 50 %
CPU cap): more first-frame update (more cars and people placed) and a longer first render (more meshes uploaded). The 8 extra spare
rigs now load after the city opens instead of before.

## Perf round (L1-perf, 2026-12-07)

Target: every tier no more than 15 % below 63b5ca2 in renders/s, the after-look kept, the first frame within 2 s of
the baseline, and the C8 / W2 / C16 / B10 / B9 smokes green.

**What changed**
- GameSystems vehicle-render (219a7fa, eff9413):
  - One BatchedMesh multi-draw per material look across car models and levels (`multiDraw`).
  - A merged far LOD2: each car's opaque parts are one simplified geometry of ≤ 8k triangles and one draw.
  - Pool clone, impostor and glass-tint fixes.
  - The settle of parked batched cars, which stops their matrix walk.
- `lodDetail` per tier, `full | balanced`, defaulting to `balanced`. Balanced sets:
  - car ranges, LOD0 / LOD1 / LOD2: HIGH 7 / 22 / 48 m, MEDIUM 5 / 16 / 36 m, LOW 3.5 / 11 / 24 m (the impostor beyond);
  - the facade ranges back at the pre-L1 values;
  - people: 40 / 24 / 12, rig 18 / 13 / 10 m, no spare rigs.

  `?lodDetail=full` brings the round-1 ranges back.
- Rig LOD hides the mouth and lash meshes past level 0.

**Boot**
- The R7-4b facade program is one link of 9–16 s on this PC's D3D11. Every start-up compile of the whole scene waited for
  it: the water prewarm, then the city tiles with the far field. That is why the smokes' `ready()` (third frame within
  16 s) timed out.
- Now the meshes that draw facades get a plain stand-in of their material before the warm-ups. The facade program links
  after the first frames, and the facades swap in once it is ready (`activation.deferFacadePrograms`).
- The entry button already waits for this through `waitForActivation`, so a player never sees the stand-ins.
- `?facadeLink=early|late|off` is for boot A/B runs.
- Boot time to `ready()` on DESKTOP-4CE4B1R, measured back to back with `scripts/l1-boot-time.mjs` (median of 2–3 runs):

  | Build | ready() |
  |---|---|
  | 63b5ca2 | 17.0 s |
  | this round (`late`, the default) | 17.4 s (water prewarm 5 s, city tiles 3 s) |
  | `facadeLink=off` | 22.2 s (water prewarm 13–15 s) |
  | `farField=off` | 16.0 s |

  The far field from master costs about 1.4 s.
- The 16 s `ready()` of the smokes is tight even for the baseline on this PC under the farm cap (16.5–19 s over the day).
  The gates therefore ran on the farm's RTX 5090, as the smokes normally do.

**Player's car (fixed)**
- The kit's settle froze the root matrix of any batched car that was moving. The driven car kept being drawn where it
  had last been walked, so the chase camera showed the driver sitting on the road (R7-7a-2 shots, on every tier).
- GameSystems eff9413 settles a car only while its pose is unchanged.
- `scripts/l1-player-car-smoke.mjs` checks this on every tier with real keys. It drives above 35 km/h and asserts that
  the car is at mesh level 0, is in the drawn scene, and is drawn within 1.5 m of where it is. It takes a chase-camera shot
  per tier.
- With the fix, all four tiers pass at 69–71 km/h, with the car drawn 0 m from where it is.
- The same build with the old kit renderer fails: the car is drawn 12.6 m (MEDIUM) and 12.9 m (LOW) behind at 36 km/h,
  and the shot shows the driver crouched on the road.
- Shots and reports: `docs/evidence/l1/player-car/`.
- GameSystems test: `a batched car settles while it stands still and keeps its root walked while it moves`.

**Gates.** All green on the farm's RTX 5090, on this branch's snapshot, with unchanged timeouts:
- C8 shops (all tiers);
- W2 store and W2 weapons;
- C16 wardrobe;
- B10 business;
- B9 buildings, 3 of 3 runs. The test car reaches the bay, and the x > −37.6 check passes.

**Bench**
- Uncapped walk, 30 s, renders, DESKTOP-4CE4B1R (RTX 3080 Ti, D3D11, farm 50 % CPU cap).
- Two sessions on one afternoon on a shared PC. Runs of the same build differ by up to ±25 %, so each figure is the
  mean of the runs listed.

| Build | HIGH | MEDIUM | LOW |
|---|---|---|---|
| 63b5ca2 (baseline, 2 runs) | 1449 (48 r/s) | 2403 (80 r/s) | 4250 (142 r/s) |
| target (−15 %) | 1232 | 2043 | 3613 |
| this round, balanced (4 runs: bal7 ×2, bal8 ×2) | 1054 (−27 %) | 1349 (−44 %) | 2579 (−39 %) |
| this round, `lodDetail=full` (round-1 look) | 685 (−53 %) | 885 (−63 %) | 1836 (−57 %) |

- **The target is not met** on any tier.
- Balanced roughly halves the gap from round 1, whose ratios were 0.47 / 0.42 / 0.46 against 0.73 / 0.56 / 0.61 now.
- Mean frame callback: 63b5ca2 19 / 12 / 6 ms; balanced 25–29 / 18–28 / 10–12 ms.
- The GPU stays at 9–14 ms on HIGH. Triangles: 0.5–0.7 M against 0.5 M.

Where the rest goes, from uncapped CPU profiles and ablations (`scripts/l1-perf-probe.mjs --ablate`, `--graphcost`):
- The render call costs +6.3 ms a frame on MEDIUM: projectObject +1.9, updateMatrixWorld +1.5, setProgram +1.8, and the
  animation update +1.2.
- Cars: 24 live car models are walked each frame against 6. Before L1 a parked car past ≈ 12 m was a box.
- People: the eight nearest people get real rigs (103 skinned meshes against 52). Before L1 they were primitive figures.
- Rig LOD builds and morph uploads cause 2–3 s of stalls per 30 s.
- A bare city (ambient, parking and animals off) is within 7 % of the baseline, so the gap is the real cars and people.

Things tried and dropped:
- A per-frame rig cap: −25 % on MEDIUM, because the rig swaps cost more than they saved.

Getting back to −15 % needs fewer live car and rig scene graphs, not fewer triangles. Options:
- draw parked cars past LOD1 straight from the batches with no per-car Object3D;
- a pooled rig set that does not rebuild on swap;
- skinning the far rigs on the GPU in one batched draw.

**Look**
- The blind review compared balanced against full (the round-1 look) on unlabelled A/B sheets with the round-1 rubric
  (labelled sheets: `docs/evidence/l1/perf-sweep-<tier>.jpg` and `perf-player-<tier>.jpg`, before = full, after = balanced).
  The reviewer found no difference a player would notice on any tier. The player frames matched almost pixel for pixel,
  and in every drive frame the player's car was drawn.
- Defects the reviewer found in both rows:
  - people drop out before the cars (50 m MINIMAL, 100–150 m elsewhere);
  - at 50 m on MINIMAL the car looks doubled during the impostor cross-fade;
  - a pale band crosses the road at 250–400 m on MINIMAL (the far field).

## Perf round 2 (L1-perf2, 2026-12-07)

The lane's goal was to make each frame's car and character rigs cheaper on the CPU, with no visible change. Details,
profiles, bench runs and the blind sheets are in `docs/evidence/l1-perf2/README.md`.

What changed:
- GameSystems `extensions/lod` (489ae34):
  - `installMatrixCache`: compose and multiply only what moved.
  - `markRig`: a still skinned rig holds its bones and skips `Skeleton.update` while its root moves.
  - `skipHidden`.
  - `hideBones`: bone branches with nothing to draw are pruned from `projectObject`.
- OpenCity:
  - the cache is on at boot (`?matrixCache=off` turns it off);
  - people and seated-driver rigs are marked;
  - calm people at rig LOD1 and LOD2 are posed at `poseHz`;
  - placeholder train cars and cabins are merged per material, and the hidden transit cabins are not walked.

Renders in 30 s (walk, uncapped, DESKTOP-4CE4B1R, both run orders):

| Build | HIGH | MEDIUM | LOW |
|---|---|---|---|
| 63b5ca2 | 2045 | 3143 | 5622 |
| master d12a68d3 | 1373 | 1774 | 2705 |
| L1-perf2 | 1582 | 1832 | 3184 |

The lane gains +15 % on HIGH, +3 % on MEDIUM and +18 % on LOW against master. **The −15 % target against 63b5ca2 is still not
met** (−23 / −42 / −43 %). What is left is GPU time and per-draw CPU from more triangles and draws:
- car LOD models;
- the far field;
- water tiles;
- a per-frame program lookup for 26 vehicle-batch materials (see the README).

Rig matrices are not the main cost any more.

## Evidence

- Contact sheets: `docs/evidence/l1/` (`sweep-<tier>.png`: car and person at 25 / 50 / 100 / 150 / 250 / 400 m, before and
  after; `switch-<tier>.png`: each car switch photographed at the same spot on the nearer and the further level, with the
  difference x4; `player-<tier>.png`: street, walking and driving frames).
- Regenerate: `node scripts/gpu-run.mjs --lane=l1 --local -- node scripts/l1-lod-shots.mjs --label after --edges`, the same
  with `--label before --dist <a build of the old commit>`, then `python scripts/l1-contact-sheets.py test-results/l1/shots
  docs/evidence/l1` (`--blind` writes unlabelled A/B sheets for a blind review).
- Bench: `scripts/opencity-gpu-bench.mjs --uncapped --existing-dist --scenarios walk,drive,crowd --tiers high,medium,low,minimal`
  on DESKTOP-4CE4B1R (RTX 3080 Ti), before and after, one machine.

Blind review (a fresh reviewer, unlabelled A/B sheets in random order per tier, rubric of 7 items scored 0-3): the after
build is preferred on all four tiers. HIGH and MEDIUM: before loses cars and people by 100 m and has box cars close up;
LOW and MINIMAL: before has windowless grey building boxes and loses the car by 50 m. Defects the reviewer found in the after
build, still open:

- The car impostor switch (120 m HIGH, 80 m MEDIUM, 42 m LOW, 26 m MINIMAL) changes the whole outline in the x4 difference:
  the impostor is softer, its roof greyer and the edge fringed. LOD1 -> LOD2 is clean; LOD0 -> LOD1 brightens the windscreen.
- A far impostor car reads as a pale translucent smear in fog (HIGH 150 m, MINIMAL 50 m); a person is gone by 150 m on HIGH
  (people impostors end at 130 m while cars reach 205 m).
- The LOW street frame of the after run caught the camera inside a passing vehicle (a capture fault, not a LOD).

## Credits and licences

- three.ez octahedral-impostor (MIT, Andrea Gargaro): the octahedral capture, grid maths and projection, adapted into GameSystems
  `extensions/impostors` with its licence file.
- meshoptimizer 0.25.0 (MIT, Arseny Kapoulkine): the simplifier, at build time (npm) and run time (vendored module).
- gltf-transform 4.4.1 (MIT, Don McCurdy): GLB I/O and weld / prune / texture resize in `tools/lod`.
- IWSDK `@iwsdk/assetctl` lod / optimize (MIT): the tool structure, weights and checks that `tools/lod` ports.
- Car models and CharacterCreator assets are the project's own (unchanged licences); every LOD and impostor is derived from them.

## Follow-ups

- Car LOD2 triangles: merge each car's ~121 primitives by material before simplifying (a far-only flattened level) to cut
  LOD2 to the old ~8k without losing the outline; it needs the batch layer to accept a merged level.
- Far-car draws: one BatchedMesh (multi-draw) per material across car models and levels (~-200 draws on HIGH).
- Boot: spread the first frame's car and people placement over the first frames.
- Trees are still box crowns at every distance (not a LOD; needs real tree assets, CC0).
- The replay stage still builds primitive figures for people (`replay/stage.js`).
- The pale translucent band at the far end of the street view is in the before build as well (not L1).
- GameSystems `extension-boundaries` lists `gunshot-audio`, `onboarding` and `parking` without DEPS entries (other lanes).
