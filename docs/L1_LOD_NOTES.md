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
| **Cars, after** | LOD0 < 30, LOD1 < 70, LOD2 < 120, impostor to 205 | 20 / 45 / 80, impostor to 135 | 10 / 24 / 42, impostor to 88 | 6 / 14 / 26, impostor to 56 |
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
  instance, lamps glow by night) and the source roughness. Glass is captured dark and glossy, metallic paint darker by its
  metalness, so the photograph matches the LOD2 at the switch. A damaged, moving or occupied car never becomes an impostor
  (`window.__opencityTest.car(id).impostorBlock` says why).
- **People**: the pooled CharacterCreator rigs draw run-time mesh LODs of themselves (`people/rig-lod.js`: index-only levels of
  the same skinned geometry, sharing vertices, skin weights and morphs; built lazily, one rig per frame), then a yaw-ring
  impostor (`people/far-people.js`): each look photographed from 8 directions at 6 walk phases plus standing, stepped by the
  distance walked, lit by the scene from baked normals.

## Memory and cost

Impostor atlases (two RGBA8 textures with mips): cars 31.5 / 24.1 / 12.3 / 7.9 MB, people 61.2 / 30.0 / 9.8 / 3.8 MB
(HIGH / MEDIUM / LOW / MINIMAL). Car impostors draw in one call per model (5), people in one.

Player-view frames at 1920x1080 (`scripts/l1-lod-shots.mjs`, the street down the x = 0 avenue, walking with W, driving with W):

| Tier | Street draws / triangles | Walk | Drive |
|---|---|---|---|
| HIGH | 385 / 0.76 M -> 890 / 3.78 M | 338 / 0.95 M -> 874 / 3.54 M | 490 / 1.03 M -> 1022 / 3.53 M |
| MEDIUM | 190 / 0.36 M -> 590 / 1.78 M | 206 / 0.56 M -> 630 / 1.87 M | 340 / 0.71 M -> 689 / 1.98 M |
| LOW | 77 / 0.18 M -> 386 / 0.84 M | 146 / 0.51 M -> 393 / 1.23 M | 244 / 0.51 M -> 452 / 1.11 M |
| MINIMAL | 95 / 0.22 M -> 202 / 0.37 M | 117 / 0.30 M -> 105 / 0.65 M | 141 / 0.38 M -> 266 / 0.69 M |

Where the triangles go (frustum-culled breakdown, HIGH street): instanced car batches ~3.1 M, CharacterCreator rigs 0.29 M,
the city, props and buildings under 0.15 M together. The growth is the cars: parked and traffic cars are now real meshes to
120 m (HIGH) instead of 250-triangle boxes past 12 m, at 18-80k triangles each.

BENCH_TABLE

Boot: the first frame comes ~5 s later on HIGH (16.5 -> ~21.7 s to the first frame under the farm's 50 % CPU cap): ~2.6 s
more first-frame update (more cars and people placed) and ~3 s more first render (more meshes uploaded). The 8 extra spare
rigs now load after the city opens instead of before.

## Evidence

- Contact sheets: `docs/evidence/l1/` (`sweep-<tier>.png`: car and person at 25 / 50 / 100 / 150 / 250 / 400 m, before and
  after; `switch-<tier>.png`: each car switch photographed at the same spot on the nearer and the further level, with the
  difference x4; `player-<tier>.png`: street, walking and driving frames).
- Regenerate: `node scripts/gpu-run.mjs --lane=l1 --local -- node scripts/l1-lod-shots.mjs --label after --edges`, the same
  with `--label before --dist <a build of the old commit>`, then `python scripts/l1-contact-sheets.py test-results/l1/shots
  docs/evidence/l1` (`--blind` writes unlabelled A/B sheets for a blind review).
- Bench: `scripts/opencity-gpu-bench.mjs --uncapped --existing-dist --scenarios walk,drive,crowd --tiers high,medium,low,minimal`
  on DESKTOP-4CE4B1R (RTX 3080 Ti), before and after, one machine.

BLIND_REVIEW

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
- Boot: spread the first frame's car and people placement over the first frames.
- Trees are still box crowns at every distance (not a LOD; needs real tree assets, CC0).
- The replay stage still builds primitive figures for people (`replay/stage.js`).
- The pale translucent band at the far end of the street view is in the before build as well (not L1).
- GameSystems `extension-boundaries` lists `gunshot-audio`, `onboarding` and `parking` without DEPS entries (other lanes).
