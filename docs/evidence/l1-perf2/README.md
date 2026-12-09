# L1-perf2: cheaper car and character rigs per frame

Lane goal: reach the renders/s target on HIGH, MEDIUM and LOW, measured on one machine against the 63b5ca2 baseline. The
target is at most 15 % below the baseline. The lane works by cutting the per-frame CPU cost of live car and character scene
graphs (matrices, skeletons, scene walk), with no visible change.

**Result: the −15 % vs baseline target is not met.** The lane is +3–18 % vs master and −23–43 % vs 63b5ca2:
- Against master d12a68d3, the lane gains +15 % on HIGH, +3 % on MEDIUM and +18 % on LOW.
- Against 63b5ca2, it is still −23 % on HIGH, −42 % on MEDIUM and −43 % on LOW.
- Most of what is left of the gap is outside the rig CPU cost; see "Where the rest of the gap is".

## What changed

**GameSystems `extensions/lod`.** These are generic kit features (the kit stays pure: no three import, the classes are passed
in). They are on GameSystems main and locked here at 489ae34.

- `installMatrixCache(Object3D, { Skeleton, stats })` patches `updateMatrixWorld` so that only what moved does work:
  - A node composes its local matrix only when its position, quaternion or scale changed. The cache compares 10 floats.
  - A node multiplies its world matrix only when it or its parent changed.
  - Scene graph edits are caught: `add`, `attach`, `remove`, `lookAt`, `applyMatrix4`, a matrix kept by hand
    (`matrixAutoUpdate = false`), and `matrixWorldAutoUpdate` switched off and back on.
  - `uninstall()` restores three's own methods.
- `markRig(root)` holds a skinned rig whose pose stands still:
  - The bones keep their world matrices, and so does `bindMatrixInverse`. `Skeleton.update` (the bone texture upload) is
    skipped while the root moves.
  - The skinning stays exact, because the shader uses meshWorld × bindMatrixInverse × boneWorld × boneInverse.
  - Anything hung under a bone (a hat, a weapon) follows the root through one delta matrix.
  - The hold breaks when a bone moves or a child is added or removed under the rig.
- `skipHidden(root)`: hidden nodes under `root` are not walked until they are shown. Their matrices are forced up to date
  when they are shown.
- `hideBones(root)` marks bone branches that hold nothing to draw as invisible, so three's `projectObject` prunes them.
  The marking follows children added or removed under any bone.
- Tests: `webxr-demo/tests/lod-matrix-cache.test.js` (10 tests) and `lod-hide-bones.test.js`.
  - The cache's world matrices are compared with plain three's after random edits, re-parenting, hand-kept matrices, and
    skinned meshes (the bone matrices are float32, so the tolerance is 1e-5).

**OpenCity**
- `src/game/main.js` installs the cache at boot.
  - `?matrixCache=off` switches it off for A/B runs.
  - With `?debug=1`, `window.__opencity.matrixStats` counts nodes visited, composed, multiplied and held.
- `combat/quality.js` `poseHz` sets the animation LOD. A calm pedestrian at rig level 1 or 2 is posed at:
  - HIGH 45 / 30 Hz;
  - MEDIUM 30 / 20 Hz;
  - LOW 24 / 15 Hz;
  - MINIMAL 15 / 8 Hz.

  Level 0, fights, officers with weapons, melee reactions and ragdolls are posed every frame (`poseDue` in
  `combat/pedestrians.js`). The player's own rig is not touched.
- People rigs (`combat/pedestrians.js`) and parked-car driver rigs (`city/life-view.js`) are `markRig` and `hideBones`.
- `transit/visuals.js`:
  - The 'Transit' root is `skipHidden`, so hidden vehicles and panes are not walked.
  - During the lane, the placeholder train cars and cabins drew one merged mesh per material (transit draws 44 → 23 in
    the profiles below). BUS-2 on master has since replaced them with the instanced metro fleet, so the final merge
    takes master's fleets and drops that merge. Buses and trains are master's instanced fleets, unchanged.
- `scripts/l1-perf-probe.mjs`:
  - `--graphcost` prints the cache counters.
  - New `--programs` mode lists the materials whose program is looked up again in a frame, with their users and the
    stored render state at each draw.

The player's car and character are never held or posed at a lower rate. Their rig is never marked, and a batched car's root
keeps its own settle logic. Moving traffic, people, buses, carjackings and ragdolls recompute through the normal path,
because anything that moves breaks the cache.

## Profiles (self time, uncapped, 6.5 s, DESKTOP-4CE4B1R)

Walk view, master d12a68d3 against this lane (`profiles/walk-master-vs-after-medium-high.log`):

| | MEDIUM master | MEDIUM after | HIGH master | HIGH after |
|---|---:|---:|---:|---:|
| frames in the window | 472 | 423 | 366 | 453 |
| scene matrix update per frame | 1.37 ms | 1.04 ms | 2.34 ms | 1.43 ms |
| `updateMatrixWorld` self | 7.1 % | 5.3 % | 7.3 % | 6.4 % |
| `multiplyMatrices` self | 4.0 % | 2.2 % | 5.2 % | 2.0 % |
| `projectObject` self | 4.4 % | 4.2 % | 3.7 % | 3.2 % |
| `WebGLObjects.update` (skeleton update, instance uploads) | 2.5 % | 4.4 % | 5.0 % | 2.7 % |
| nodes walked / all | 1903 / 2766 | 1729 / 2589 | 2252 / 3447 | 1899 / 2949 |

The MEDIUM frame count is lower in this one window, but the benches below are not (+3 %). Profiles of one window vary by
about ±10 %.

Bench view, master ffc1f8f3 at the start of the lane against round 1 (`profiles/bench-view-*.log`):

| Tier | Frames before → after | Matrix update ms/frame |
|---|---|---|
| MEDIUM | 390 → 416 | 1.97 → 1.52 |
| HIGH | 281 → 263 (6.9 s → 6.5 s window) | 2.75 → 2.00 |
| LOW | 619 → 691 | 1.36 → 0.92 |

In the same view, pedestrian `animate` fell from 8.3 % to 4.0 % of MEDIUM.

Matrix cache counters (walk, MEDIUM, per frame):
- visited 1888;
- composed 80;
- multiplied 380 (648 before the transit merge);
- held 1–7 rigs.

With plain three, every visited node composes and multiplies.

## Bench: renders in 30 s

Setup:
- `scripts/opencity-gpu-bench.mjs --uncapped --existing-dist --scenarios walk --tiers high,medium,low`;
- DESKTOP-4CE4B1R (RTX 3080 Ti, D3D11, farm 50 % CPU cap);
- one machine, both run orders, two runs per build:
  - run C: after, master, base;
  - run D: base, master, after.

| Build | HIGH | MEDIUM | LOW |
|---|---:|---:|---:|
| 63b5ca2 baseline (C, D) | 2049, 2040 → **2045** | 3257, 3028 → **3143** | 5871, 5373 → **5622** |
| target (−15 %) | 1738 | 2671 | 4779 |
| master d12a68d3 (C, D) | 1421, 1325 → **1373** | 1828, 1720 → **1774** | 2876, 2533 → **2705** |
| this lane (C, D) | 1636, 1527 → **1582** | 1796, 1867 → **1832** | 3469, 2898 → **3184** |
| lane against master | +15 % | +3 % | +18 % |
| lane against baseline | −23 % | −42 % | −43 % |

Per-system p95 CPU on MEDIUM (ms; base / master / lane):
- Render submit 8.1 / 15.8 / 14.0;
- Effects (people) 1.0 / 2.5 / 2.0.

GPU p50 on MEDIUM is 4.9 / 8.7 / 8.4 ms. Triangles p50 are 333k / 582k / 575k, and draws are 248 / 297 / 301.

Earlier runs, kept for the record (`test-results` only):
- AB1 and BA2 compare round 1 with the baseline before BUS-1 reached master. Round 1 was 1464 / 1920 / 3015 and 1413 /
  1840 / 2911.
- The baseline in those runs was 1952 / 3326 / 5304 and 1772 / 2895 / 5580.

### Where the rest of the gap is

Measured with `l1-perf-probe --draws` (walk, MEDIUM; `profiles/draws-walk-*.log`):
- GPU and triangles:
  - Vehicle batches draw 104 times with up to 1.8 M triangles counted across instances (78 draws and 0.46 M in
    63b5ca2). The cause is the L1 LOD rebuild (real simplified models instead of boxes).
  - The far field adds 147k triangles and 10 draws, and the water bay 13 tile draws. Those are R4 and water work.
  - GPU p50 on MEDIUM roughly doubled from 63b5ca2 (4.9 → 8.4 ms) and is unchanged by this lane, because the lane only
    cuts CPU work.
- Per-draw CPU: `setProgram` and the uniform uploads are about 24 % of a MEDIUM frame. They scale with the draw count
  (248 → 301), not with rigs.
- Program lookups:
  - `--programs` finds 26 vehicle-batch materials (interiors, lenses, plates) whose program cache key is computed once
    every frame.
  - three's `getProgram` and `getParameters` cost about 2 % of a frame. `getProgram` is called from `setProgram`.
  - The stored render state of those materials does not change between draws, so the trigger is in the batch layer. That
    layer is A8's (batches.js pools), and this lane does not touch it.

## Look (blind A/B)

**Setup**
- `opencity-gpu-bench --scenarios drive,crowd --tiers high,medium,low,minimal --duration 10` was run with master d12a68d3
  and with this lane, on the same machine and seed.
- Each pair was put side by side with the sides shuffled, and the key was written to a file that was read only after the
  sheets were judged (`shots/blind-<tier>-<scenario>.jpg`, `shots/KEY.json`).

**Verdict before the key was read: no difference on any tier.**
- Crowd: the same people, pigeons, bench, shops and lighting.
- Drive: the player's car is drawn at the same place behind the chase camera. Only the traffic positions differ, which is
  timing.
- The mean pixel difference of the crowd pairs is 0.4–0.6 of 255.
- The drive pairs differ by 13–65 of 255. That comes from traffic and camera timing; no rendering difference was found.

**MINIMAL drive (both builds).** At the end of the drive capture, the chase camera sits at road level. A dark road plane
fills the left half (the right half in the other build), and the player's car is not in the frame. This is the same in
master, so the lane did not cause it. It is listed as a follow-up. The player-car smoke below checks the driven car on
MINIMAL with its own camera.

## Gates

The gates below ran on lane head `1600d9fd` (origin/master merged in, GameSystems lock `f4251dd`). After the last
master merge (`2ddf96b2`: R4-5, R4-1c, BUS-2; GameSystems lock `663d19a`, which contains `f4251dd`; conflicts in
`main.js` and `transit/visuals.js`), the unit suite and `npm run gate` ran again (see the table). All ran through
`gpu-run.mjs --lane=l1-perf2`, one job at a time, with timeouts unchanged. They ran on the farm's RTX 5090 runner unless
noted.

| Gate | Result |
|---|---|
| Unit suite (`node --test --test-concurrency=3`) | 612 / 612 pass; 626 / 626 after the final merge |
| `tools/sync.mjs --check` | 0 problems |
| C8 shops | pass (5090). On DESKTOP-4CE4B1R it fails at its 16 s `ready()` wait; that limit was not raised. |
| C16 wardrobe | pass on HIGH, MEDIUM, LOW, MINIMAL |
| W2 store | pass |
| W2 weapons | pass |
| B9 buildings | pass (all tiers, garage + plaza doors) |
| B10 business, legacy world | pass |
| B10 business, real world | pass |
| `l1-player-car-smoke`, legacy world | pass on all 4 tiers: 59–67 km/h, LOD 0, drawn 0 m from the car |
| `l1-player-car-smoke --world=real` | pass on all 4 tiers: 66–67 km/h, LOD 0, drawn 0 m from the car |
| `npm run gate` (gate-smoke, both worlds) | 16 / 16 pass on `1ceaf17f` (farm job jmxfw0ick8c8f, DESKTOP-4CE4B1R; two earlier 5090 submissions were cancelled from outside the lane while queued and resubmitted once) and again 16 / 16 pass on the final merge `2ddf96b2` (job jmxfz5hjl7259, DESKTOP-4CE4B1R) |

The player-car chase shots from the smoke (`shots/player-car-legacy-high.jpg`, `shots/player-car-legacy-minimal.jpg`) show the driven car under the camera at speed,
and the HIGH shot shows people walking.

## Follow-ups (not in this lane)

- **Per-frame program lookups in the vehicle batches (for the A8 / draw-1 lane).** The probe's `--programs` mode finds
  26 vehicle-batch materials (interiors, lenses, plates) whose program cache key is computed once every frame. Three's
  `getProgram` / `getParameters` cost about 2 % of a MEDIUM frame. The stored render state of those materials does not
  change between draws, so the trigger is in the `batches.js` pools. To reproduce:
  `node scripts/l1-perf-probe.mjs --programs` (output in `profiles/program-lookups-medium.log`,
  `profiles/callers-medium.log`). Not fixed here.
- **MINIMAL drive chase camera at road level (older than this lane).** At the end of the bench drive capture on
  MINIMAL, the chase camera sits at road level and the player's car is out of frame. Master shows the same, so this
  lane did not cause it. The player-car smoke's own camera on MINIMAL is fine.
- **The remaining distance to the perf target** is GPU and draw-count growth since 63b5ca2 (car LOD models, far field,
  water tiles). See "Where the rest of the gap is" above.
