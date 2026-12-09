# OpenCity T2B edge-case test report

Date: 2026-12-01  
Measured commit: `e0a61f6d6e1d1c23557733a686bf1d8ea14595fb`  
Environment: Chrome 158.0.8127.88, headless, ANGLE SwiftShader, 1280×800. Frame timings are software-rendered and are not GPU or headset results. Built with `npx vite build --outDir dist-test` to avoid touching the shared `dist` output.

## Executed checks

| Check | Result |
|---|---|
| `node scripts/opencity-edge.mjs` | Partial pass; five checks passed, five remain untested (see below). No page errors. |
| `node scripts/opencity-soak.mjs --minutes=10` | Pass: 10 min 2.5 s, 60 samples, 5,392 rendered frames, no page errors. Warm-up allocation plateaued; detail below. |
| `npx vite build --outDir dist-test` | Pass: 145 modules; 467 ms. Same advisory unresolved asset URL, externalized `node:worker_threads`, and >500 kB entry chunk warnings as prior report. |
| `node --test` | Pass: 32 passed, 0 failed, 777 ms. This was run after P4 commit `0b27464844629feb3e6dca0d2ea30a58ddca735d`, while P4 had additional uncommitted worktree changes. |
| `node --check scripts/opencity-edge.mjs` and `node --check scripts/opencity-soak.mjs` | Pass. |

## Measured edge cases

| Scenario | Result and measurements |
|---|---|
| Switch weapon during reload | Pass. Fired one Kestrel round (15→14), started reload (reload timestamp present), switched to Tern. Kestrel reload remained active; its rounds/reserve were unchanged at switch. |
| Exit while rolling | Pass. Restored a saved driver state with 2.0 m/s forward velocity; F did not exit, retained the same occupied vehicle, and displayed “Stop on level ground to exit.” |
| Normal vehicle exit | Pass. Exited, returned to grounded on-foot state at [6.17, 0.160, 23.626]. Not a wall or adjacent-car obstruction test. |
| Ammo bounds | Pass for observed state. Kestrel 15/29, Tern 30/60; these values were within capacities 15/60 and 30/90. This run observed one-shot reload completion but did not repeatedly collect pickups to test reserve saturation. |
| Quick-save/load mid-drive | Pass. Checkpoint captured at 0.80 m/s; restored car position error was 0 m and reported speed remained 0.80 m/s. |

## Not exercised

- Exit beside a wall or another car; entry into burning/destroyed cars; entry while being shot.
- Quick-save/load while an engine fire is active.
- Multi-car explosion chain and frame-time spike.
- Rollover/stuck-car recovery.
- Simultaneous-hit ragdoll and gore limits. At observation, HIGH configuration reported caps of 3 ragdolls, 96 blood particles, and 24 decals; observed live ragdolls 0 and gore stats unavailable (`null`). This is configuration evidence only, not a stress test.
- Player death while seated and post-respawn car/camera state.
- Reserve-ammo saturation through repeated pickups.

## Ten-minute scripted-play soak

The soak was measured on commit `e0a61f6d6e1d1c23557733a686bf1d8ea14595fb`, using the separately built `dist-test`. It alternated walking, sprinting, strafing, jumping, and quality changes. Samples were collected every 10 seconds.

| Metric | First sample | Range over 60 samples | Last sample | Observation |
|---|---:|---:|---:|---|
| Renderer geometries | 126 | 126–271 | 271 | Rose during startup/tier warm-up, then held at 271 from minute 4 through minute 10. |
| Renderer textures | 266 | 266–266 | 266 | Stable. |
| Live WebGL programs | 21 | 21–60 | 60 | Reached 60 by minute 4 and stayed there. The debug API does not expose `renderer.info.programs`, so the runner counts WebGL program creation/deletion calls as a live-program proxy. |
| JS heap (CDP `Runtime.getHeapUsage`) | 39.1 MB | 23.8–51.7 MB | 25.2 MB at final snapshot | Variable with GC; no upward drift in the final six minutes. |
| Physics bodies | 13 | 12–13 | 12 | Stable range. |
| Event-listener registrations (window/document/other targets) | 6 / 8 / 87 | Same throughout | 6 / 8 / 87 | No listener-registration growth detected. Counts include 82 `abort` registrations attached to elements. |

The renderer geometry and WebGL program rises are finite warm-up allocations in this run; both plateaued by minute 4. Heap was not monotonic and ended below its first sample. This supports no ongoing leak in the observed scripted route; it is not proof for unvisited content or other browsers/GPU drivers.

## Bugs and severity

No bug reproduced by the executed edge checks. The untested cases above remain coverage gaps; they are not reported as bugs. The vehicle debug surface does not expose a setter for angular velocity, so rollover recovery needs a physics-driven reproduction. Source locations to inspect when continuing those cases include [interaction.js](../src/game/vehicles/interaction.js), [vehicles/index.js](../src/game/vehicles/index.js), [combat/index.js](../src/game/combat/index.js), and [vehicle-fire.js](../src/game/combat/vehicle-fire.js).

## Artifacts

The edge runner writes its raw browser measurements to ignored `test-results/edge-cases.json`; the soak runner writes `test-results/edge-soak.json`. Those generated files are local run artifacts and are not committed.
