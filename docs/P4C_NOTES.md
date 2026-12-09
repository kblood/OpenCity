# P4C follow-up

The browser runs used Chrome 158 at 1280 × 800 with ANGLE SwiftShader on Windows. The measurements describe software rendering on this machine. A frame interval includes simulation, rendering and browser scheduling.

## Vehicle explosion chain

The [independent T4 run](T4_TEST_REPORT.md) measured 266.9 ms median, 316.9 ms P95 and 383.6 ms maximum across 39 intervals. A fresh MINIMAL profile with pointer capture and normal traffic recorded zero WebGL program links during the chain. Fire FX already uses persistent instanced meshes, a fixed particle pool and a fixed number of lights for each quality tier.

The first detonation spent 36–51 ms inside the animation callback in three baseline runs. A separate instrumented run counted 11 full-fleet dynamics restore transactions through the four-car chain. Their prepare and commit steps took 17.9 ms in total. The largest rendered intervals occurred after the first detonation, on callbacks that processed no detonation.

OpenCity now applies the wreck and all of one blast’s chassis hits in one restore. It applies the blast impulses before capturing dynamics so the restore preserves them. Expired fuses drain in order at one detonation per rendered frame. The browser check requires all four wrecks and distinct detonation frames.

| MINIMAL chain sample | Intervals | Median | P95 | Maximum |
|---|---:|---:|---:|---:|
| Independent T4 baseline | 39 | 266.9 ms | 316.9 ms | 383.6 ms |
| Three fresh baseline profiles, pooled | 122 | 266.8 ms | 300.2 ms | 683.8 ms |
| Batched damage and split detonation frames only, three profiles pooled | 129 | 233.9 ms | 302.7 ms | 779.4 ms |
| Final production build, three profiles pooled | 126 | 248.0 ms | 296.8 ms | 452.9 ms |
| Final production build, full browser smoke | 39 | 279.1 ms | 404.1 ms | 1,177.5 ms |

Each fresh profile used a new page at MINIMAL, captured the pointer and warmed at least eight renders. The sample begins at the four-car fixture setup and ends at the final wreck. The per-run final maxima were 268.2, 452.9 and 404.0 ms. All three occurred before the first detonation. The three baseline maxima each occurred exactly three frames after the first detonation.

The full smoke also completed the chain, with four separate detonation frames. Its timings came from the long combined browser session. Its aggregate sample does not locate the 1,177.5 ms interval relative to a detonation, so that remaining long interval is unattributed.

Across the fresh profiles, the detonation callbacks’ JavaScript median fell from 31.2 to 21.6 ms and the maximum fell from 51.3 to 29.3 ms. The transaction count fell from 11 to four. Prepare and commit took 7.1, 9.5 and 14.0 ms in the three batched runs.

A render ablation left the simulation running and hid only selected effect meshes. The control peaked at 332.5 ms, hiding only explosion particles peaked at 317.1 ms, and hiding only the ground scorch peaked at 250.4 ms. Two runs with all fire effect meshes and smoke hidden peaked at 249.3 and 249.2 ms. MINIMAL now skips explosion scorch stamps under the existing zero-decal budget. Sparks, flames, smoke, sound, impulses and damage still run.

The shared extension rebuilds all physical vehicle bodies when committing a restore. In GameSystems, `extensions/vehicle-dynamics/index.js:460` captures the fleet, `:473` validates the complete snapshot, and `:537` allocates replacement bodies. A public per-vehicle chassis damage method could reuse the extension’s existing impact damage rules and update the live damage state while preserving bodies, wheel state and contacts.

The other tiers use the shared procedural scorch material in `extensions/fire-fx/three-layer.js:78`. Its fragment shader evaluates noise at `extensions/fire-fx/shaders.js:111`. A precomputed decal mask would be a candidate for further profiling if those tiers show the same first-use cost.

## Renderer geometry growth

Rendering a close HIGH-tier Aster uploads pieces of the high-detail GLB that were previously outside the camera and shadow frusta. Each Aster GLB has 76 unique geometries. Traffic and parked model clones share their source tier’s geometries. Retiring a traffic visual releases its instance materials, and the source bundle owns geometry disposal at game teardown.

The controlled HIGH test uploaded 60 additional high-detail Aster geometries on first close approach, completing the 16 uploaded earlier. The smoke regression recorded 217 → 277 → 277 → 277 geometries on approach, departure and return. The 603-second instrumented follow-up recorded 76 low-detail Aster uploads, seven high-detail Aster uploads at startup and another two high-detail uploads at 206 seconds. The run ended at 295 geometries with no page errors. The T4 increase of 68 with steady textures is consistent with the rest of the high-detail Aster becoming visible. The original frame had no per-geometry trace, and the follow-up route did not repeat that exact jump.

The smoke regression approaches, leaves and returns to a parked Aster and requires a stable renderer geometry count after the first close approach. Assets retain their first-use upload behavior.

## Scenario checks

- The moving Aster started at 1.65 m/s and ejected its driver at 0.02 m/s. The passenger variant spawned a separate passenger at the opposite door. The fighting driver landed a hit on the player after they exited. The uninterrupted break-in unlocked the doors and seated the player at full health.
- A pursuing cruiser used to deploy an officer during an ongoing carjack. Traffic failed to detach the held chassis but marked it stationary, so police added a static collision body over the live chassis. Deployment now waits for the entry action. The fixture verifies the police driver’s ejection, the absence of an overlapping deployment and the increase from one to two wanted stars.
- At 3, 5 and 9 m from an 8 m blast, living NPCs retained 17.98, 70.47 and 100 health, respectively.
- The crossing fixture observed a pedestrian waiting at a curb during a vehicle green, entering during WALK with no connector occupants and reaching the other curb. The pedestrian now releases the crossing reservation at the far curb and records completion once, including when their next decision is to wait.
- The focused run found both dispatched cruiser spawns, one roadblock spawn and one officer spawn outside the city’s building volumes.

## Active police samples

Each short sample started with three seeded stars and at least one officer on foot. The player fired the carbine during the sample, and pursuit reached five stars in each tier. Each row contains 11 rendered intervals, so P95 equals the maximum for these samples.

| Tier | Median | P95 and maximum | Player shots | Police hits on player |
|---|---:|---:|---:|---:|
| HIGH | 513.7 ms | 694.9 ms | 12 | 0 |
| MEDIUM | 446.9 ms | 1,090.9 ms | 12 | 0 |
| LOW | 374.3 ms | 2,094.0 ms | 11 | 1 |
| MINIMAL | 150.6 ms | 300.2 ms | 11 | 0 |

## Verification

| Check | Result |
|---|---|
| `npm run sync -- --check` | 0 differences across 17 extensions and synced assets |
| `node --test` | 37 passed |
| `npm run build` | Passed, 167 modules. Vite reported the runtime asset URL, worker module externalization and chunk size warnings. |
| `npm run test:browser` | 46 passed, zero console, page or asset errors |

## Open validation

The geometry soak started at three wanted stars and then let pursuit decay. A ten-minute sustained pursuit, a complete live escalation from zero to five stars, and citywide browser checks of vehicle phase conflicts remain open. The browser measurements cover SwiftShader at the stated viewport. Physical GPU and headset timings remain open.
