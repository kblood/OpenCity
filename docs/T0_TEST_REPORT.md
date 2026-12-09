# OpenCity P0 independent test report

Date: 2026-12-01  
Tested revision: P0 commits `d33b554` and `79055e1`, plus the test/report commit recorded below.

## Result

**GO for starting P2 driving integration.** The city graph, spawn placement, player collision and controller contracts exercised here are suitable to build on. Keep performance optimization open: Chrome with ANGLE SwiftShader rendered active movement at only about 5–11 frames per second in the final run. This is a software-rendering measurement and does not predict physical GPU or Quest performance. No headset or hardware-GPU claim is made.

No functional P0 bug requiring a game-code fix was found. The browser debug state now exposes renderer resource counts so the runtime tier-switch test can detect leaks. Tests and smoke coverage were expanded; no GameSystems files were changed.

## Commands and outcomes

| Check | Result |
|---|---|
| `npm run sync -- --check` | Pass; 0 differences across 9 extensions and Contracts. |
| `node --test` | Pass; 9 tests, 0 failures. Covers deterministic output for six seeds, distinct output across five seeds, connected directed graphs at 2×2, 5×5, 6×6 and 12×12, non-crossing lane segments, turn directions, vehicle and sidewalk spawns outside building footprints, collision layout and quality ordering. |
| `npm run build` | Pass. Vite emitted the existing vendored asset-URL warning, unused `node:worker_threads` browser-externalization warning, and a 1.01 MB minified entry-chunk warning. |
| `npm run test:browser` | Pass in headless Chrome 158.0.8127.88, 1280×800 DPR 1, ANGLE SwiftShader. Zero console, page or asset errors. |

The first sync check found two differences in the copied `vehicle` extension while GameSystems was changing upstream. The build's prebuild sync refreshed those generated copies; the final sync check then reported 0 differences. No GameSystems source was modified here.

## Browser measurements

Steady view statistics from the default spawn, looking north:

| Tier | Draw calls | Triangles | Idle renders / 750 ms | Idle physics steps | Visible chunks |
|---|---:|---:|---:|---:|---:|
| HIGH | 44 | 44,415 | 6 | 0 | 9 |
| MEDIUM | 37 | 43,471 | 1 | 0 | 9 |
| LOW | 32 | 42,807 | 0 | 0 | 9 |
| MINIMAL | 25 | 40,435 | 0 | 0 | 5 |

HIGH shadow refresh: 58 calls and 47,611 triangles. The world used 11 static bodies and 12 total bodies including the player. A moving-camera frame performed one obstacle sweep. Repeatedly switching all four tiers 24 times left renderer counts unchanged: 17 geometries, 34 textures and 17 materials before and after.

Active walking frame intervals, sampled for 900 ms per tier (software renderer):

| Tier | Median interval | 95th percentile | Max interval |
|---|---:|---:|---:|
| HIGH | 217.9 ms | 294.3 ms | 294.3 ms |
| MEDIUM | 202.2 ms | 285.6 ms | 285.6 ms |
| LOW | 146.6 ms | 243.0 ms | 243.0 ms |
| MINIMAL | 95.6 ms | 145.4 ms | 145.4 ms |

The smoke walked and sprinted, jumped and landed, traversed the curb in both directions, and tested a building wall. The capsule stopped 0.34 m from the wall; the camera retracted to 0.26 m and stayed outside tested building volumes. A 550 ms main-thread stall did not make the player fall through the sidewalk; it settled at Y=0.159 m. Window blur coasted 0.045 m after movement cleared. Releasing pointer lock also cleared held input. The debug player API returned the documented pose fields, accepted a world-space teleport, and rejected a malformed pose.

## Findings

| Severity | Status | Finding |
|---|---|---|
| Medium | Open | Software-rendered active frame intervals are slow in every tier (65–163 ms median). Verify on a physical GPU before setting a performance target or making a Quest readiness claim. |
| Low | Open | The production build still prints three known warnings: unresolved vendored default asset URL, browser externalization of an unused cloth-worker Node import, and the 1.01 MB entry chunk. The game smoke loaded its own avatar assets without errors. |
| None | No issue found | No P0 gameplay, connectivity, spawn overlap, controller, focus-loss, camera-obstruction or tier-switch resource leak was reproduced. |

Two early runs of the expanded smoke exposed test-harness issues: a tier-switch wait sampled its frame baseline after the key event, and headless Chrome did not release pointer lock on a synthetic Escape press. The wait now captures its baseline before switching; pointer-lock loss is tested through the browser's `exitPointerLock()` event path. The final smoke passes. These were test changes, not confirmed game defects.

## Recommendation

Proceed with P2 driving integration. Preserve the current lane graph and controller contracts, and keep the open software-renderer performance result visible until a GPU-backed run is available. The final smoke report and tier screenshots are generated under ignored `test-results/opencity/`.
