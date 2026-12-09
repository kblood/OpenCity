# PG desktop GPU baseline

The December 1, 2026 run used Windows 10 build 19045, an AMD Ryzen 7 5700G, and an NVIDIA GeForce RTX 3080 Ti with driver `32.0.15.8180`. Chrome 158.0.8127.91 ran in new headless mode. The game's unmasked WebGL renderer identified NVIDIA's D3D11 backend, and Chrome's GPU inventory identified the same adapter. This is the desktop baseline for PG, replacing the older SwiftShader timings as performance evidence.

## Method

Each sample uses a fresh Chrome browser context, seed `1704`, a 1280 × 800 CSS-pixel viewport, and device pixel ratio 1. MINIMAL's render buffer is 1024 × 640. The other tiers render at 1280 × 800. The test API sets up each fixture, then the runner warms up and captures the game's normal rendered frames. Input and fixture actions follow fixed scripts while the game keeps its real rendering and physics clocks.

| Fixture | Workload |
|---|---|
| Idle | Default spawn with the pointer released. The game controls its idle cadence. |
| Walk | Hold forward through the plaza with ambient traffic and pedestrians. Start the same leg again every eight seconds. |
| Drive | Hold the accelerator down on the arterial between two junctions with ambient traffic. Reset to the start of the straight leg every 2.5 seconds. |
| Firefight | Seed three wanted stars, fire rifle bursts and reload, and ignite separate cars through the normal damage path at 0 and 15 seconds. Refill health and armor between volleys to keep the pursuit active. Damage feedback and effects continue across refills. |
| Lineup | View the Aster Sedan, Vireo Coupé, Mote Hatch, and Halden SUV at a fixed close camera position. The fixture requests continuous renders with ambient traffic suspended. |

Frame percentiles use intervals between actual renders. GPU timers are asynchronous WebGL2 elapsed-time queries. The frame GPU time sums the scene, any shadow-map refresh, and any offscreen render-target segments. It covers the game's WebGL command stream. The captured frame interval also reflects browser scheduling and is distinct from CPU callback time. Shadow percentiles are conditional on a pass running. Three.js counters include shadow draws when the cache refreshes.

CPU times are per rendered callback, including zero on frames when a system did no work. `renderSubmit` is wall time inside Three.js, including traversal, draws, and any synchronous driver wait. GPU elapsed time can include gaps between commands. The CPU and GPU timelines overlap. `vehicles` covers stepping, state refresh, visuals, and parked-car LOD updates, with the nested physics step removed. `pedestrians` combines the pedestrian and population scheduler jobs. `police` covers the wanted scheduler job. `effects` covers combat tick and render, including firing, damage, and effect updates. The aggregate `cityTick` overlaps its named scheduler jobs. CPU spans appear under `OpenCity/` in a browser Performance recording. Heap is Chromium's `usedJSHeapSize` estimate sampled during rendering.

## D3D11 results

Each case warmed up for five seconds and captured for 30 seconds. Quantiles are nearest rank. Frame and GPU columns report p50 / p95 / p99 in milliseconds. Draws and triangles are medians. All four idle cases took zero physics steps. HIGH and MEDIUM used the game's throttled idle cadence, while LOW and MINIMAL rendered zero frames during the capture.

### Idle, walk, and lineup

The build recorded OpenCity `8fb8a101268c73a85f65f5e0b212cae85815bb6b` with the in-progress P6a vehicle-damage changes. The raw report preserves the dirty path list, source digest, and bundle digests for that snapshot. [Raw JSON](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-01T20-28-19.927Z.json) · [Generated summary](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-01T20-28-19.927Z.md)

| Tier | Fixture | Renders | Frame ms | GPU ms | JS p95 ms | Draws / triangles |
|---|---|---:|---:|---:|---:|---:|
| HIGH | Idle | 351 | 83.40 / 100.70 / 100.80 | 3.99 / 4.81 / 7.30 | 5.70 | 135 / 323,439 |
| HIGH | Walk | 1,693 | 16.70 / 16.80 / 16.80 | 4.51 / 7.33 / 7.90 | 8.80 | 276 / 269,729 |
| HIGH | Lineup | 1,799 | 16.70 / 16.80 / 16.80 | 5.92 / 7.63 / 9.20 | 8.70 | 490 / 864,157 |
| MEDIUM | Idle | 352 | 83.40 / 100.70 / 100.90 | 2.05 / 3.58 / 4.38 | 4.40 | 99 / 250,549 |
| MEDIUM | Walk | 1,659 | 16.70 / 16.80 / 16.80 | 2.62 / 6.40 / 8.21 | 6.90 | 179 / 194,496 |
| MEDIUM | Lineup | 1,799 | 16.70 / 16.80 / 16.80 | 2.69 / 4.42 / 6.39 | 6.40 | 452 / 756,038 |
| LOW | Idle | 0 | — | — | — | — |
| LOW | Walk | 1,764 | 16.70 / 16.80 / 16.80 | 2.91 / 4.47 / 6.55 | 4.80 | 208 / 137,622 |
| LOW | Lineup | 1,799 | 16.70 / 16.80 / 16.80 | 4.93 / 6.15 / 7.21 | 5.40 | 410 / 467,066 |
| MINIMAL | Idle | 0 | — | — | — | — |
| MINIMAL | Walk | 1,797 | 16.70 / 16.80 / 16.80 | 2.62 / 3.85 / 4.68 | 3.60 | 76 / 48,875 |
| MINIMAL | Lineup | 1,799 | 16.70 / 16.80 / 16.80 | 4.45 / 5.86 / 6.88 | 5.10 | 343 / 261,808 |

### Driving and firefight

These captures used clean game sources at OpenCity `4fd3aeb8e56f1649655b51626fd7baa29d4bf56e`. Every driver stayed in the seat. The four firefights each recorded 45–48 shots, two explosions, and officers on foot. Each rendered frame in both tables returned a GPU timer result. [Raw JSON](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-01T20-36-23.957Z.json) · [Generated summary](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-01T20-36-23.957Z.md)

| Tier | Fixture | Renders | Frame ms | GPU ms | JS p95 ms | Draws / triangles |
|---|---|---:|---:|---:|---:|---:|
| HIGH | Drive | 1,699 | 16.70 / 16.80 / 33.40 | 5.71 / 9.91 / 21.14 | 17.90 | 487 / 529,312 |
| HIGH | Firefight | 1,769 | 16.70 / 16.80 / 16.80 | 4.92 / 6.58 / 8.15 | 11.90 | 411 / 306,531 |
| MEDIUM | Drive | 1,700 | 16.70 / 16.80 / 16.80 | 4.38 / 6.93 / 9.01 | 7.70 | 240 / 402,662 |
| MEDIUM | Firefight | 1,728 | 16.70 / 16.80 / 16.80 | 3.00 / 6.72 / 7.59 | 9.80 | 313 / 327,257 |
| LOW | Drive | 1,684 | 16.70 / 16.80 / 16.80 | 2.03 / 6.25 / 7.74 | 7.30 | 238 / 394,782 |
| LOW | Firefight | 1,745 | 16.70 / 16.80 / 16.80 | 2.04 / 5.66 / 6.75 | 6.90 | 288 / 217,349 |
| MINIMAL | Drive | 1,719 | 16.70 / 16.80 / 16.80 | 4.04 / 6.85 / 20.16 | 6.60 | 220 / 329,688 |
| MINIMAL | Firefight | 1,767 | 16.70 / 16.80 / 16.80 | 1.24 / 4.08 / 6.37 | 5.60 | 191 / 135,946 |

The first long drive route ended in a fatal crash in three tiers. The stationary firefight ended in a hospital respawn in all four. The first raw report retains those runs. The shorter drive legs and the between-volley refills produced the captures above. Earlier pilots also exposed shorthand catalog IDs and a missing `damageBody` method when syncing from the default GameSystems checkout. The baseline uses the full catalog IDs and the vehicle-dynamics worktree.

### ANGLE backend comparison

Both backends reported the RTX 3080 Ti and ran the same HIGH lineup from `4fd3aeb8e56f1649655b51626fd7baa29d4bf56e`. Each submitted a median 490 draws and 864,157 triangles. Chrome reported Vulkan 1.4.312 for the Vulkan run. [Raw JSON](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-01T20-46-04.107Z.json) · [Generated summary](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-01T20-46-04.107Z.md)

| ANGLE backend | Renders | Frame p50 / p95 / p99 ms | GPU p50 / p95 / p99 ms | Render submit p95 ms |
|---|---:|---:|---:|---:|
| D3D11 | 1,799 | 16.70 / 16.80 / 16.80 | 3.53 / 5.28 / 6.50 | 7.80 |
| Vulkan | 1,623 | 16.70 / 33.30 / 33.40 | 4.52 / 5.08 / 5.31 | 7.70 |

Keep D3D11 as the Windows benchmark default based on the steadier frame intervals in this fixed view. The earlier D3D11 lineup's 7.63 ms GPU p95 also shows variation between runs of the fixture.

## PG step 2 priorities

1. **Verify activation prewarming and isolate remaining stalls.** The baseline LOW drive reached 867.4 ms between frames after 874.9 ms in submission. MEDIUM walking reached 750.6 ms as geometries rose from 222 to 246 and programs held at 28. Each tier's longest firefight interval fell within 500 ms of an officer deployment, with 12 geometries added in each callback. Step 2 adds an activation trace and warms pooled rigs and vehicle LOD sources during loading. See [PG2 stall notes](PG2_STALL_NOTES.md) for the hardware attribution and status against the frame and deployment budgets.
2. **Reduce draw submissions in car and crowd views.** HIGH driving spent 14.3 ms p95 submitting at a median 487 draws. The fixed HIGH lineup spent 7.8 ms p95 at 490 draws with no active traffic. Both exceed the proposed 2 ms HIGH submission budget. Profile material and object counts by model, then test shared material groups and batching for repeated models.
3. **Isolate scene GPU cost at higher load.** HIGH driving reached 9.91 ms p95 GPU and 21.14 ms p99. Its 83 shadow refreshes cost 1.30 ms p95 when they ran. Compare vehicle LOD, draw distance, and resolution at the same camera pose before changing the shadow cache. The HIGH lineup alone submitted a median 864,157 triangles.
4. **Use event windows for effect and simulation work.** HIGH firefight p95 was 0.30 ms for physics, 0.50 ms for traffic, 0.40 ms for pedestrians, and 0.20 ms for the wanted scheduler. The six-render windows starting at its two explosions peaked at 2.00 ms in effects and 6.99 ms GPU. Preserve those budgets and remeasure collision-heavy workloads as the player and NPC load grows.

## Verification

All 49 Node tests passed. Sync check reported zero differences with the benchmark's GameSystems worktree. The production builds emitted the existing asset URL, cloth worker, and chunk-size warnings. The hardware HUD smoke confirmed that the profiler module loaded on **P**, exported a JSON download with a GPU sample, and removed the HUD and capture API on the second key press.

## Repeat the desktop run

```powershell
node scripts/opencity-gpu-bench.mjs
node scripts/opencity-gpu-bench.mjs --angles=d3d11,vulkan --tiers=high --scenarios=drive,firefight,lineup
```

Use `--headed` for a visible browser or `--chrome` to select an installed Chrome or Edge executable. The runner synchronizes the configured GameSystems source, builds with the shared `.build-lock`, and checks the renderer string and driver inventory on the game's WebGL context. It writes JSON with individual frames, system distributions, scenario checks, build fingerprints and browser errors, alongside a Markdown summary in `test-results/gpu/`.

This run set `GAMESYSTEMS_DIR` to the vehicle-dynamics worktree at `9c133de`. With the vehicle-damage changes present, point `GAMESYSTEMS_DIR` to a GameSystems checkout containing that dynamics API before running the build.

## Quest browser HUD

Serve the production build with `npm run preview -- --host 0.0.0.0`. In Quest Browser, open `http://<PC-LAN-IP>:4173/?perf=1&quality=medium` from the same network. Repeat with `high`, `low`, and `minimal` as needed. A connected keyboard can toggle the HUD with **P**. Let the scene and vehicle models load, perform the route, and release pointer lock with **Esc** if captured. Select **Export perf JSON**. Reload or toggle the HUD to start a new capture.

The export records the actual drawing buffer and reports GPU time and JS heap when the browser exposes them. Record the headset model, browser version, and refresh rate alongside the export. For immersive WebXR and compositor timing, pair a future headset run with the platform performance metrics. This baseline used a desktop browser.
