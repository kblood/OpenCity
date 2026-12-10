# SMOKE-FIX: lane merge and smoke matrix

Six fix lanes (`lane/smokefix-{veh,econ,world,people,missions,real}`) were merged into `lane/smokefix`, then into master as
**a0d57ff2** (tree identical to `lane/smokefix` 06aa7deb, which also merges master 9e43a27b).

## Checks on the merged tree

- Unit suite: **828/828** (`node --test --test-concurrency=3`). One earlier full run failed `tests/slot-batch.test.js` "the hold cap
  skips the phases that would run past it" (a 2.4 s timing test, file untouched by these lanes); it passes alone and in the rerun.
- `npx vite build`: ok. `npm run sync -- --check`: 0 problems (GameSystems c48c30f).
- Farm gate (`gate-smoke.mjs --world=both`, job on DESKTOP-N09QOSU / RTX 5090): **legacy 9/9, real 9/9** (boot, walk, drive, shop buy,
  bus, wanted and chase, swim, memory, no page errors).

## Merge conflicts and fix-ups

- Lane merges (earlier pass): legacy hash baselines re-pinned for the merged lanes (emergency-site kerb slots, safehouse anchors, moved
  plaza ATMs; 5ccc202d); vendor lock at GameSystems c48c30f (4e0d5518); b5 rebinds to 8 because 7 is V1's Talk key (9d30277c);
  `scripts/restore-vendor.mjs` for runners without the VENDOR_DIRS fix (554abefb); opencity smoke counts the real world's stunt ramps
  (c7ec4382); the flat-tyre check scales with the tyre (c12fa3da); the crossing check reads only the walk fields (800495e1).
- Master merge (06aa7deb): `scripts/gpu-farm/core.mjs` keeps `VENDOR_DIRS` and master's `UNITY_EDITOR_CAP_MS`; `runner.mjs` imports
  both vendor-dirs and unity-build; `driving-smoke.mjs` keeps the street-parked pool-car count and the wall run's `runFrom`, with
  master's `car-wall-impact.png` name (AST-0 removed the Aster).

## Smoke matrix

"Before" is each lane's own baseline from its report (origin/master a400de7d for world; r7/8b for real; the lane start for the others).
"After" is the merged tree 06aa7deb on the farm (RTX 5090, world-matrix `--timeout=420`, 600 for crime and c1/c3), one job at a time.

Jobs G1 and L1 to L14 ran one at a time on DESKTOP-N09QOSU (RTX 5090) at 06aa7deb, from 16:22 to 21:38 on 2026-12-10. The 5090
was paused by its owner from about 16:45 to 18:46. Three jobs (L3, L4 and part of L5) fell back to this PC (3080 Ti) during that pause.
Those runs hit the 60 s boot wait at HIGH and are not counted.

| smoke | lane | before (legacy / real) | after (legacy / real) | farm job |
|---|---|---|---|---|
| b5-map | world | FAIL / FAIL | **PASS / PASS** (80 s / 71 s) | L1 |
| effective-position | world | FAIL / FAIL | **PASS / PASS** (111 / 119 s) | L1 |
| b2-audio | world | FAIL / FAIL | **PASS / PASS** (142 / 134 s) | L2 |
| c2-districts | world | FAIL / FAIL | PASS / **FAIL** (one 100 ms frame on the drive) | L2 |
| opencity `--legacy-only` | world | FAIL / FAIL | **FAIL / FAIL** (tier-switch leak check) | L3 |
| opencity `--vehicles-only` | world | FAIL / FAIL | **FAIL / FAIL** (vehicle-model smoke timeouts) | L3 |
| opencity `--scenarios-only` | world, missions | FAIL / FAIL | **PASS / PASS** (170 / 185 s) | L4 |
| opencity `--camera-only` | world | FAIL / FAIL | **PASS / PASS** (33 / 32 s) | L4 |
| opencity `--life-only` | world | FAIL / FAIL | **PASS / PASS** (220 / 223 s) | L5 |
| opencity `--combat-only` | world | FAIL / FAIL | **PASS / PASS** (101 / 127 s) | L5 |
| b3-melee | people | FAIL / FAIL | **PASS / PASS** (131 / 181 s) | L6 |
| pedestrian | people | FAIL / FAIL | **PASS / PASS** (141 / 139 s) | L6 |
| c14-animals | people | FAIL / FAIL | **PASS / PASS** (198 / 195 s) | L7 |
| v2-social | people | FAIL / FAIL | FAIL / PASS (legacy follow check) | L7 |
| crime `--types=carjack,mugging,pursuit,pit,parked` | people | FAIL / FAIL | **PASS / PASS** (229 / 332 s) | L8 |
| crime `--types=tyre,killed-foot,killed-car,refill` | people | FAIL / FAIL | **PASS / PASS** (428 / 258 s) | L8 |
| c1-missions (courier-and-slots) | missions | FAIL / FAIL | **PASS** / FAIL (real not ported yet) | L9 |
| c3-emergency | missions | FAIL / FAIL | FAIL / FAIL (case detail below) | L9 |
| c7-activities | real | PASS / FAIL | **PASS / PASS** (21 / 24 s) | L10 |
| c8-shops | real | PASS / FAIL | PASS / **FAIL** (car state after the slot reload) | L10 |
| c16-wardrobe | real | PASS / FAIL | **FAIL** / PASS (repeat-visit leak check) | L11 |
| c16-animals | real | PASS / FAIL | **PASS / PASS** (176 / 216 s) | L11 |
| t2-parked | real | PASS / FAIL | **PASS / PASS** (189 / 163 s) | L12 |
| t1-transit | real | TIMEOUT / TIMEOUT | **FAIL** / PASS (HIGH: the bus barely moves) | L12 |
| w0-world | real | TIMEOUT / TIMEOUT | **FAIL** / PASS (MINIMAL pixel diff) | L13 |
| b8-props | real | TIMEOUT / TIMEOUT | **PASS / PASS** (316 / 261 s) | L14 |

c3-emergency, case by case:

| case | legacy | real |
|---|---|---|
| tier cases (MEDIUM, HIGH, LOW, MINIMAL ambulance and fire) | MEDIUM ambulance timed out (35 s); the other 7 passed | 8/8 |
| paramedic | PASS (level completed) | FAIL (no pickup: real call sites, known) |
| firefighter | PASS | **PASS** (a3a3003d's nearest-depot fix, first browser run) |
| compatibility (fighting carjack) | PASS | FAIL (the driver never retaliated within 22 s) |

Green in both worlds after the merge: b5-map, effective-position, b2-audio, opencity scenarios, camera, life and combat, b3-melee,
pedestrian, c14-animals, both crime halves, c7-activities, c16-animals, t2-parked and b8-props (16 runs, each in both worlds).

## Still red, and why

- **opencity `--legacy-only`, both worlds.** The tier-switch check says geometries, textures and materials leak. Legacy went from 218
  to 230 textures and 545 to 554 materials, and real from 184 to 196 textures. "Vehicle batches" grew from 115 to 125. The Mote and
  Vireo lamp materials and the water geometry were drawn for the first time during the switches. The same check failed at the earlier
  merge head (run K13), before master was merged in, so the cause is in how the lanes combine, not in master. The world lane's own head
  passed it, and the cause has not been isolated.
- **opencity `--vehicles-only`, both worlds.** Legacy timed out waiting for a car to come upright after a rollover
  (`vehicle-model-smoke.mjs:191`). Real timed out waiting for the fifth model, `linden_saloon`, to reach 1 m/s (`:59`). `MODELS` is
  now `[DEFAULT_MODEL, 'vireo_coupe', 'mote_hatch', 'halden_suv', 'linden_saloon']`. AST-0 made the Mote the default, so the Mote
  is listed twice, and the Linden saloon came from car/lux after the world lane's base. This also failed at the earlier merge head (K14).
- **c2-districts real.** One 100 ms frame on the drive (`over50: 1`; p95 17 ms). This is the intermittent single slow frame the world
  lane reported.
- **v2-social legacy.** The follow check failed: the walker never "grew uneasy", which also fails the reaction and voice checks. This
  is the intermittent failure the people lane reported. It passed at the earlier merge head (K4).
- **c1-missions real.** Still blocked, as the missions lane reported: the courier route uses legacy coordinates and needs porting to
  `missionPlaces` and the safehouse anchors.
- **c3-emergency.** Real paramedic is a known gap: the real call sites are street midpoints, and the patient's 3 m sideways offset
  assumes legacy kerbs. Real compatibility, the fighting carjack's retaliation after the player gets out, timed out. The missions
  lane saw it pass once. Legacy failed one tier case (MEDIUM ambulance, 35 s wait), while all the mission cases passed.
- **c8-shops real.** After "Load slot 2", `visualStats` for the restored car returned nothing, so the restored car had no `dent`
  record (`c8-shops-smoke.mjs:295`). The car's visual was not ready when the smoke read it. The real lane passed it in r9, r11 and r12.
- **c16-wardrobe legacy.** The repeat-visit leak check gives "geometries 2230 -> 2251" against a limit of fewer than 20. The same 21
  showed at the earlier merge head (K8), so it is deterministic in the merged tree. The real lane's head passed it.
- **t1-transit legacy.** At HIGH, the bus moved 3.0 m in the 30 s after its doors closed. That looks like a bus held at a stop line or
  blocked; the cause was not isolated. The same failure showed at the earlier merge head (K9), and the real lane's head passed it.
- **w0-world legacy.** The legacy and legacy-in-solvarra MINIMAL views of brindle-quay differ on 1.49 % of pixels. It passed at the
  earlier merge head (K10), so it is probably ambient motion between the two loads.
- **Full single-browser opencity smoke.** It was not rerun. The world lane reports about 3 fps late in the run, and GOALS.md runs the
  smoke per segment.

## Not covered here

- `lane/smokefix-veh` (passthrough, player-crash, vehicle-crash, b11 moving-car) and `lane/smokefix-econ` (b4-money, b9-buildings,
  b9-capture) were merged, but their lanes had not reported results ("waiting for the farm"), so they claim no fixed smoke and were not
  rerun here.

Logs and renders were moved out of the worktree after each job (merge-step scratchpad `sfm/results/<job>`).
