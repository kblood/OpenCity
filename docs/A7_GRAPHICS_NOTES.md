# A7 graphics optimisation

## Starting profile

The December 1 RTX 3080 Ti / ANGLE D3D11 captures ranked Three.js render submission first on both walking and driving. Its p95 was 6.2 ms walking and 14.3 ms driving on HIGH. HIGH driving's next reported CPU systems were vehicle updates at 1.7 ms and combat effects at 0.9 ms. The GPU spent 9.91 ms p95 across game passes on HIGH driving frames. Shadow refreshes ran on 83 of 1,699 frames and took 1.30 ms p95 when they ran. The fixed HIGH car lineup reached 490 draws and 864,157 triangles at the median, so vehicle views remain a priority for draw reduction. [PG hardware baseline](PG_GPU_RESULTS.md)

| Tier | Walk draws / triangles p50 | Walk frame p50 / p95 ms | Drive draws / triangles p50 | Drive frame p50 / p95 ms |
|---|---:|---:|---:|---:|
| HIGH | 276 / 269,729 | 16.70 / 16.80 | 487 / 529,312 | 16.70 / 16.80 |
| MEDIUM | 179 / 194,496 | 16.70 / 16.80 | 240 / 402,662 | 16.70 / 16.80 |
| LOW | 208 / 137,622 | 16.70 / 16.80 | 238 / 394,782 | 16.70 / 16.80 |
| MINIMAL | 76 / 48,875 | 16.70 / 16.80 | 220 / 329,688 | 16.70 / 16.80 |

These are historical fixtures from two earlier builds. The A7 paired experiment uses two render paths in the same build to control for the concurrent traffic and city-life changes.

## Static city change

Each tile already instances building masses and sidewalks, road markings, facades, roof caps, and any park canopies. Roof caps now occupy the end of the mass batch, sharing the same box geometry, material, and shadow flags. The existing per-tile distance LOD adjusts the instance count and invalidates the shadow cache when it changes. Both LOD states use the startup buffers. This removes one draw for an enabled roof batch whenever both original batches would have been visible. A bounding sphere enclosing the full batch conservatively handles culling at both LODs. MINIMAL has roof details disabled.

The city-life lane owns lightweight pedestrian batches. The roof batching implementation uses the city view's static assets.

## Paired capture

Run the GPU benchmark with `--scenarios idle,walk,drive --port 5511 --draw-profile --screenshots`. Add `--separate-roofs` for the control. Use `--existing-dist` on repeats to retain the bundle. The runner acquires the shared build lock. GPU timers, CPU marks, frame percentiles, and resource counts come from the normal perf capture. The optional draw profile wraps Three.js submission for a separate short window afterward, counts material instances and shader programs used, and groups submissions by scene root or object name. Anonymous scene roots can group together. Shadow submissions are included in these counts.

The RTX 3080 Ti runs used Chrome 158, ANGLE D3D11, seed 1704, and 1280 × 800 at DPR 1 under the shared build lock. The bundle includes the other lanes' local traffic and city-life changes from the build snapshot. Each cell reports the range across two six-second captures per mode, after a two-second fixture warm-up. Arrows run from separate roof batches to combined roof batches. A single value is shared by both modes. Draws and triangles use the per-capture median. GPU rows use per-pass p95, with shadow timings conditional on a refresh.

| Tier | Fixture | Draws p50 | City draws/frame | Triangles p50 | Frame p50 / p95 ms | Scene GPU p95 ms | Shadow GPU p95 ms | CPU submit p95 ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| HIGH | idle | 160 → 154 | 29.0 → 23.0 | 392,201 → 392,273 | 83.40 / 100.70 | 8.25–8.26 → 5.73–7.78 | — | 7.00 → 6.00–6.60 |
| HIGH | walk | 452 → 448 | 20.7 → 16.7 | 393,221 → 393,221–393,287 | 16.70 / 16.80 | 7.25–7.30 → 6.26–6.52 | 0.36 → 0.36–0.38 | 9.20–9.30 → 8.70–9.10 |
| HIGH | drive | 596–631 → 589 | 25.6 → 20.8 | 608,064–672,734 → 600,401–600,661 | 16.70 / 16.80 | 8.83–9.90 → 8.87–9.16 | 1.30–1.32 → 1.53–2.14 | 10.40–13.60 → 9.50–11.10 |
| MEDIUM | idle | 114 → 111 | 22.0 → 19.0 | 281,066 → 281,138 | 83.40 / 100.70–100.80 → 100.60–100.70 | 4.26–4.37 → 4.08–4.52 | — | 4.50–5.80 → 4.80–4.90 |
| MEDIUM | walk | 309 → 306 | 19.0 → 16.0 | 287,347 → 287,323–287,347 | 16.70 / 16.80 | 5.17–5.99 → 5.98–6.50 | — | 5.50–6.00 → 5.60–5.70 |
| MEDIUM | drive | 491–501 → 424–450 | 22.0–23.8 → 16.6–18.6 | 541,405–543,629 → 485,710–562,938 | 16.70 / 16.80 | 6.83–7.19 → 6.15–7.60 | — | 7.10–7.60 → 8.10–10.40 |
| LOW | idle | — | — | — | — / — | — | — | — |
| LOW | walk | 103 → 101 | 15.0 → 12.0 | 81,997 → 81,472 | 16.70 / 16.80 | 3.58–4.46 → 4.06–4.59 | — | 3.00 → 2.90–3.20 |
| LOW | drive | 294 → 275–288 | 12.4 → 10.4–11.1 | 393,678–393,934 → 377,348–393,678 | 16.70 / 16.80 | 6.82–6.99 → 6.73–7.03 | — | 5.90–6.90 → 6.70–7.30 |
| MINIMAL | idle | — | — | — | — / — | — | — | — |
| MINIMAL | walk | 261–265 → 254–265 | 10.0 | 196,654–206,970 → 195,608–206,970 | 16.70 / 16.80 | 6.32–6.48 → 6.35–6.42 | — | 3.60–3.70 → 3.50 |
| MINIMAL | drive | 177 → 165–177 | 8.1–9.0 → 7.3–8.5 | 287,343–288,131 → 284,404–288,131 | 16.70 / 16.80 | 5.42–5.86 → 1.41–4.74 | — | 4.90–6.00 → 3.90–5.30 |

Resource counts and heap are per-capture medians. Material IDs and program IDs are distinct values encountered in the subsequent draw attribution window. JS heap is the browser estimate, sampled without forcing GC.

| Tier | Fixture | Geometries | Textures | Resident programs | Drawn materials / programs | Heap MiB |
|---|---|---:|---:|---:|---:|---:|
| HIGH | idle | 1,357 | 501 | 89 | 121 / 24 | 1,628.6–1,628.7 → 1,628.5 |
| HIGH | walk | 1,357 | 501 | 89 | 205 / 35 | 1,644.6–1,645.3 → 1,642.5–1,645.1 |
| HIGH | drive | 1,357 | 501 | 89 | 178–185 → 185 / 40–42 → 42 | 1,644.4–1,645.2 → 1,643.2–1,643.6 |
| MEDIUM | idle | 1,321 | 413 | 88 | 85 / 24 | 1,410.0–1,415.9 → 1,416.1–1,416.3 |
| MEDIUM | walk | 1,321 | 413 | 88 | 92 / 28 | 1,427.5–1,427.6 → 1,427.0–1,427.4 |
| MEDIUM | drive | 1,333 → 1,321–1,333 | 442 → 413–442 | 88 | 112–134 → 168–171 / 32–33 → 36–39 | 1,484.5–1,489.1 → 1,435.6–1,497.7 |
| LOW | walk | 1,297 | 354 | 87 | 38 / 24 | 1,277.2 → 1,274.8–1,277.2 |
| LOW | drive | 1,297 | 354 | 87 | 89–101 → 101–115 / 30 → 30–31 | 1,276.7–1,280.6 → 1,278.3–1,280.1 |
| MINIMAL | walk | 780 | 395 | 74 | 54 / 26 | 1,385.0–1,386.3 → 1,384.0–1,384.2 |
| MINIMAL | drive | 879 → 879–891 | 424 → 424–453 | 74 | 89–98 → 98–121 / 25–30 → 30 | 1,473.6–1,475.4 → 1,467.7–1,525.3 |

### Ranked submission and timing

Render submission remained the largest measured CPU span. On HIGH walks, effects came next at 1.6–1.8 ms p95 with separate batches and 1.7 ms with combined batches. Vehicle updates followed at 1.3 ms and 1.2–1.3 ms, respectively. On HIGH drives the next spans were vehicle updates at 2.0–2.5 ms and 1.9–2.2 ms, then the city tick at 0.9–1.1 ms and 0.9–1.0 ms. The scene was the most expensive GPU pass in both modes.

The draw attribution window grouped GLTF scenes named `Scene` together. That bucket dominated active views in both modes. Within the city bucket the reduction repeated at fixed idle and walk views. The combined batch's shared culling bounds can submit additional triangles near a frustum edge. The HIGH and MEDIUM idle medians rose by 72 triangles each. Larger changes in total driving draws and triangle counts also reflect traffic and LOD variation. MINIMAL's timing spread illustrates the size of that noise because its roof LOD is off. Active frame p95 remained 16.8 ms across the measurements. LOW and MINIMAL rendered zero idle frames, and all tiers took zero idle physics steps.

Raw captures include per-system CPU spans, pass samples, screenshot paths, build identity and bundle hashes. [Control 1](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-03T06-34-47.358Z.json) · [Batched 1](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T06-39-30.077Z.json) · [Batched 2](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T06-44-11.162Z.json) · [Control 2](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T06-48-50.094Z.json)

| Tier | Fixture | GLTF Scene draws/frame | City draws/frame |
|---|---|---:|---:|
| HIGH | walk | 436.5–437.2 | 20.7 → 16.7 |
| HIGH | drive | 632.4–651.8 → 614.4–616.8 | 25.6 → 20.8 |
| MEDIUM | walk | 240.0 | 19.0 → 16.0 |
| MEDIUM | drive | 439.4–474.2 → 576.3–603.7 | 22.0–23.8 → 16.6–18.6 |
| LOW | walk | 47.0 | 15.0 → 12.0 |
| LOW | drive | 250.2 → 250.2–265.7 | 12.4 → 10.4–11.1 |
| MINIMAL | walk | 240.0 | 10.0 |
| MINIMAL | drive | 152.1–155.3 → 140.8–156.1 | 8.1–9.0 → 7.3–8.5 |

## Screenshot comparison

The paired captures use live keyboard input and have small differences in camera position, traffic, and animation phase. In the reviewed pairs the roof edges, facades, intersection markings, and HIGH building shadows match visually. The LOW view has roof caps and plain walls. The MINIMAL view has plain walls and omits the caps.

| View | Separate roof batches | Combined roof batches |
|---|---|---|
| HIGH drive | [Control](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-03T06-34-47.358Z-d3d11-high-drive.png) | [Batched](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T06-39-30.077Z-d3d11-high-drive.png) |
| MEDIUM walk | [Control](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-03T06-34-47.358Z-d3d11-medium-walk.png) | [Batched](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T06-39-30.077Z-d3d11-medium-walk.png) |
| LOW drive | [Control](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-03T06-34-47.358Z-d3d11-low-drive.png) | [Batched](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T06-39-30.077Z-d3d11-low-drive.png) |
| MINIMAL walk | [Control](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-03T06-34-47.358Z-d3d11-minimal-walk.png) | [Batched](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T06-39-30.077Z-d3d11-minimal-walk.png) |

## Verification

- `npm test` passed 345 tests, including the roof LOD and instance buffer regression.
- The hardware smoke passed 55 checks, including keyboard and mouse controls and runtime quality switching. [Hardware smoke report](../test-results/opencity/report.json)
- Hardware crime smoke passed. [Crime smoke report](../test-results/crime/report.json)
- The 300-second MEDIUM city loop at seed 1704 passed every watchdog rule on D3D11. It recorded 54 completed trips and 16.8 ms frame p95. [City loop summary](../test-results/city-loop/2026-12-03T07-11-57.402Z/summary.json)

## Follow-up

Profile repeated opaque vehicle parts by model and LOD before choosing a batch representation. The batching path needs to preserve glass ordering, driver visibility, independently rotating wheels, and geometry ownership when dents begin. Use the existing activation prewarm and shadow cache as the starting point for further changes. [PG2 stalls](PG2_STALL_NOTES.md) · [T6A residency](T6A_MEMORY_NOTES.md)

## A7b · Vehicle batching and uncapped measurements

The medium- and far-detail vehicle models share merged opaque geometry by source asset, material, and moving pivot. Parked and traffic cars using the same mesh pool their draws. Wheels and steering carriers retain their individual transforms, and paint remains per car. Glass, lamp channels, seated occupants, and emergency equipment stay in their normal rendering paths. Opening a panel or taking damage returns the affected vehicle to its original meshes, so deformation can keep its copy-on-write geometry. Only the far Aster removes the high-polygon inner wheel cavity. The tire, barrel, brake rotor, and rim remain.

With two far Asters fully in view, an isolated scene-graph check counted 174 → 59 mesh submissions and 159,606 → 84,102 triangles. The goal tracker records the A5 city-life change from 318 to 525 HIGH draws. The in-game comparison below includes those pedestrians and traffic.

The new LOD0 thresholds are 5.5, 4.5, 3.25, and 0 m from HIGH to MINIMAL. LOD1 extends to 23, 17, 11, and 7 m. The existing switch hysteresis, maximum draw distances, and LOD0 for the occupied vehicle still apply. Shadow casting is disabled on the medium and far models. The close models retain their authored shadow flags. Distant pedestrian silhouettes already use instancing. Loading compiles vehicle shader variants with Three.js `compileAsync` and uses the existing private render target to upload the original and batched geometry.

The benchmark pairs the original vehicle path and the optimized path from one production bundle. The control restores the original LOD distances and renders the original vehicle meshes. Both modes use the same city, spawn seed, and GameSystems sources. Chrome runs with `--disable-frame-rate-limit` and `--disable-gpu-vsync`. Idle keeps the game's own render throttling. Its frame intervals measure that cadence, while the GPU query and CPU submit columns measure work on the frames that run.

```powershell
$env:GAMESYSTEMS_DIR = 'C:/Devstuff/GameDev/temp/gs-visible-dents'
node scripts/opencity-gpu-bench.mjs --uncapped --compare-vehicles --scenarios idle,walk,drive,lineup --warmup 2 --duration 6 --port 5587 --screenshots
```

### RTX 3080 Ti results

The captures use Chrome 158.0.8127.91, ANGLE D3D11, driver 32.0.15.8180, Jolt, seed 1704, and 1280 × 800 at DPR 1. Each pair uses a two-second fixture warm-up and a six-second capture. Arrows run from control to optimized. A single value is shared by the two modes. Shadow timings are conditional on a shadow pass running.

The four runs reused the pinned bundle built at OpenCity `1b4d9cd` with the shared checkout's in-progress changes. The raw reports record the bundle hashes, and the HIGH report records the source fingerprint and synced GameSystems deformation revision `4a5271e`. The table captures A7b before the separate A3b glass change.

| Tier | Fixture | Renders | Draws p50 | Triangles p50 | Frame p50 / p95 ms | Scene GPU p95 ms | Shadow GPU p95 ms | CPU submit p95 ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| HIGH | idle | 65 | 201 | 397,398 | 93.10 / 96.90 → 93.50 / 96.90 | 8.35 → 8.46 | 1.53 → 1.47 | 6.80 → 6.30 |
| HIGH | walk | 509 → 545 | 487 → 314 | 395,887 → 364,658 | 11.30 / 14.30 → 10.60 / 13.10 | 6.41 → 8.77 | 1.17 → 1.01 | 9.50 → 8.80 |
| HIGH | drive | 507 → 540 | 764 → 518 | 650,564 → 536,845 | 11.40 / 13.80 → 10.20 / 21.40 | 8.50 → 10.30 | 1.23 → 1.11 | 10.20 → 14.00 |
| HIGH | lineup | 495 → 481 | 728 → 688 | 1,000,720 | 12.10 / 13.10 → 12.20 / 15.00 | 7.61 → 8.84 | 0.38 → 0.37 | 11.20 → 12.80 |
| MEDIUM | idle | 65 | 158 → 184 | 286,263 → 275,381 | 93.10 / 96.60 → 93.10 / 96.50 | 4.88 → 6.96 | 0.31 → 1.18 | 5.90 → 6.80 |
| MEDIUM | walk | 578 → 646 | 364 → 240 | 292,762 → 222,240 | 9.20 / 12.30 → 8.40 / 11.30 | 5.47 → 7.42 | 1.10 → 1.39 | 8.20 → 7.40 |
| MEDIUM | drive | 456 → 529 | 595 → 466 | 532,838 → 549,883 | 9.90 / 15.70 → 9.60 / 12.50 | 8.43 → 7.45 | 1.16 → 1.06 | 11.30 → 9.10 |
| MEDIUM | lineup | 572 → 630 | 667 → 505 | 853,540 → 564,802 | 10.10 / 13.20 → 9.30 / 10.80 | 7.94 → 7.55 | 1.28 → 0.86 | 11.20 → 8.80 |
| LOW | idle | 3 | 125 → 151 | 150,588 → 200,648 | 2510.90 / 2511.10 → 2511.00 / 2511.00 | 3.80 → 7.33 | — | 5.10 → 4.60 |
| LOW | walk | 1,127 → 1,193 | 144 → 154 | 83,177 → 96,801 | 5.20 / 7.00 → 4.90 / 6.20 | 2.90 → 4.66 | — | 4.40 → 3.80 |
| LOW | drive | 632 → 741 | 338 → 276 | 376,544 → 338,068 | 7.40 / 10.80 → 6.10 / 12.10 | 5.19 → 6.81 | — | 6.90 → 7.40 |
| LOW | lineup | 676 → 745 | 604 → 480 | 526,773 | 8.50 / 11.30 → 7.90 / 9.10 | 6.65 → 6.46 | — | 9.40 → 7.30 |
| MINIMAL | idle | 3 | 114 → 140 | 146,724 → 196,784 | 2511.00 / 2511.00 | 3.74 → 6.53 | — | 4.70 → 4.00 |
| MINIMAL | walk | 979 → 1,118 | 308 → 176 | 212,993 → 137,661 | 5.80 / 8.60 → 5.20 / 7.30 | 4.21 → 4.84 | — | 5.90 → 4.80 |
| MINIMAL | drive | 831 | 211 → 186 | 291,681 → 291,467 | 5.50 / 10.20 → 4.70 / 8.20 | 4.53 → 4.22 | — | 6.00 → 4.90 |
| MINIMAL | lineup | 758 → 871 | 530 → 324 | 319,723 → 276,683 | 7.70 / 9.40 → 6.70 / 8.40 | 5.82 → 6.55 | — | 7.50 → 6.70 |

HIGH driving cut median draws by 32% and triangles by 17% with 22 active traffic cars in both modes. The first pair improved median frame time and increased the tail interval. The fixed lineup now includes the Tolvan as a fifth model. At HIGH, the close models keep their detail and the triangle count stays the same. The optimized HIGH drive retained 213 more renderer geometries and 34 more programs. Both modes had 513 textures. [HIGH raw capture](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-03T15-41-25.488Z.json)

MEDIUM driving cut median draws by 22% and CPU submit p95 by 2.2 ms. Median triangles rose 3%. The MEDIUM lineup removed 288,738 triangles and cut frame p95 by 2.4 ms. Idle stayed at 65 renders with zero physics steps, and the MEDIUM idle capture added 26 draw calls per render. [MEDIUM raw capture](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T15-51-34.310Z.json)

LOW walking submitted more draws and triangles, with a shorter frame interval and lower CPU submit p95. Driving cut median draws by 18% and triangles by 10%. LOW idle had three maintenance renders and zero physics steps in both modes. The idle GPU p95 is the highest of three samples. [LOW raw capture](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T15-58-16.029Z.json)

MINIMAL walking cut median draws by 43%, and the lineup cut them by 39%. Driving improved both frame percentiles. MINIMAL idle also did three maintenance renders in six seconds with zero physics steps. All four tiers' active frame medians were below the old 16.7 ms display interval. [MINIMAL raw capture](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T16-06-28.153Z.json)

### Screenshot comparison

I reviewed the HIGH idle, walk, drive, and parked lineup pairs. The lineup shows the same roof lines, tints, panes, wheels, and trim. Both drive views show the Aster's cabin through the rear glass. Cross traffic occupies different positions in the two runs, including an oncoming yellow car with its driver visible in the optimized capture. [HIGH comparisons](../test-results/a7b/high-comparison.png)

The MEDIUM lineup retains its paint and glass, with some simplified fascia detail on the SUV. The MEDIUM drive capture ends farther along the lane in the optimized pass. The parked blue car and the player Aster are recognizable in both views. [MEDIUM comparisons](../test-results/a7b/medium-comparison.png)

The LOW lineup matches in silhouette and the parked wheels and panes are present in both frames. The drive pairs show similar Aster bodywork and cabin detail from behind. The crosswalk and sidewalk characters are in different positions relative to the camera. [LOW comparisons](../test-results/a7b/low-comparison.png)

The MINIMAL lineup shows the far Tolvan with a darker windscreen, simpler grille and wheel trim, and a flatter cargo box finish. The other cars retain their overall shapes and paint colours. In the drive pair, the control already shows an impact and the Asters are at different points in the intersection. [MINIMAL comparisons](../test-results/a7b/minimal-comparison.png)

### Verification

- `npm test` passed 368 tests on the shared checkout, including independently posed wheel instances, retained lamp and glass meshes, and the shared geometry fallback before deformation.
- `npm run build` passed with the existing asset URL, browser externalization, and bundle size warnings. The integrated hardware smoke passed 25 core checks with clean console and asset loading. Geometry, texture, and material counts matched after 24 runtime quality switches. The scenario and vehicle suites also passed in separate hardware runs. [Core smoke](../test-results/c8-shops/gpu-core-smoke.json) · [Scenarios](../test-results/c8-shops/scenario-final.json) · [Vehicle models](../test-results/c8-shops/vehicle-model-smoke.json)
- The integrated 300-second MEDIUM city loop at seed 1704 passed every watchdog rule on the RTX 3080 Ti. It completed 50 trips, dropped zero samples, and recorded 17.5 ms frame p95. Three pedestrian stops and three state-duration events stayed within the soft limits. [City loop summary](../test-results/city-loop/2026-12-03T16-01-17.562Z/summary.json)
- C3's browser checks captured the ambulances and fire units working on all four tiers. The responder kit, exit door, and crew are visible in the reviewed MEDIUM shot. The separate paramedic shift retry passed. [Response checks](../test-results/c3-emergency/report.json) · [Paramedic shift](../test-results/c3-emergency/report-paramedic.json)
- A targeted MEDIUM hardware probe on the pinned build verified a Vireo at LOD1. Both headlamp intensities changed from 0 during the day to 3 at night. A left-side impact hid the left headlamp, kept the right lamp lit, dented six meshes, and restored the damaged car's original meshes. [Lamp and damage probe](../test-results/a7b/batched-vireo-lamps.json)

The paired captures use pre-C2 bundles. The later shared-source production build included the expanded C2 map.

### HIGH ambulance render cadence

The uncapped test reproduced the C3 street view during active treatment, with the ambulance, open door, paramedic and casualty visible in both captures. Each capture spans about one second of the same treatment phase. The two runs share a post-A3b, pre-C2 bundle. The scheduled run uses the game's normal wake policy. The continuous run uses the benchmark's test-only render override.

| HIGH treatment | Renders | Draws / triangles p50 | Frame p50 / p95 ms | Scene GPU p95 ms | Shadow GPU p95 ms | CPU submit p95 ms | CPU callback p95 ms | Emergency job p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Scheduled | 38 | 525 / 415,347 | 26.10 / 33.00 | 12.49 | 1.25 | 14.00 | 18.00 | 0.10 |
| Continuous | 65 | 524 / 415,347 | 15.00 / 26.50 | 11.53 | 1.06 | 14.40 | 18.10 | 0.00 |

The 21 FPS HUD value in the C3 screenshot is one observation. The repeat shows that wake cadence accounts for most of the gap between callback cost and observed frame intervals. When the player is stationary, the game schedules around idle deadlines, including HIGH traffic's nominal 20 Hz, and reacts to invalidations. Continuous scheduling increased render throughput by 71% at essentially the same per-frame CPU cost. The emergency update stayed at or below 0.1 ms p95. Render submission dominates the measured CPU work, and the continuous capture still has frame spikes above 16.7 ms. [Scheduled capture and data](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T16-18-43.529Z.json) · [Continuous capture and data](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T16-21-52.327Z.json)

## A3b · Close vehicle glass

The close model uses blue-grey window glass (`#263b4a`) at 0.55 opacity, with a lightly tinted dielectric highlight. The prior 0.28 opacity is available for comparison with `?test=1&nearGlass=off`. Lamp lenses and distant glass retain their original material settings.

I reviewed the Aster's chase view at all four tiers after entering with **F** and accelerating with **W**. The dark blue-grey rear pane reads as part of the closed cabin, with the headrests still visible. The HIGH front view shows both the driver and passenger through the darker windscreen. The view and speed are closely matched within each pair, and every occupied Aster used LOD0. [HIGH chase and windscreen](../test-results/a7b/a3b-high-comparison.png) · [MEDIUM chase](../test-results/a7b/a3b-medium-comparison.png) · [LOW chase](../test-results/a7b/a3b-low-comparison.png) · [MINIMAL chase](../test-results/a7b/a3b-minimal-comparison.png) · [Material and occupancy checks](../test-results/a7b/a3b-glass.json)

## A7c · Driving tails and visible activity

The original optimized HIGH drive held 1,677 geometries and 128 shader programs throughout the sample. Its preceding callback spent 17.4 ms in render submission before the 33.0 ms worst interval. The corresponding control held 1,464 geometries and 94 programs throughout. The stable counts rule out new geometry residency and shader compilation as the explanation for HIGH's observed tail in that capture. The existing instancing loop still uploaded every visible batch's transforms and paint each render, even when they were unchanged. It warmed temporary one-instance meshes and disposed their buffers before the live pools used them. It also shared non-paint material objects with unbatched GLTF meshes. Three.js caches instancing state on the material, so alternating those draw paths can force program setup in steady state. [Original HIGH trace](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-03T15-41-25.488Z.json)

The LOW pilot reproduced three intervals of 371.9–409.0 ms. The previous submissions registered 12 geometries and 29 textures apiece with no new programs. The traced texture sub-image calls in those submissions accounted for 59.1–62.5 ms. This matches the pooled CharacterCreator rig signature from PG2. The staging draw made the pedestrian's group visible, while the detailed rig could remain hidden inside it after the first population update. Staging the rig directly uploads its mesh and textures even when the actor starts as a silhouette. [LOW attribution pilot](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T16-41-09.035Z.json) · [PG2 rig attribution](PG2_STALL_NOTES.md)

The vehicle prewarm now uploads the same instanced meshes used in play. A pool starts with eight slots per part, grows if needed, and marks only changed transform or paint ranges. Dedicated material instances keep ordinary and instanced shader state independent. A hidden original leaf skips world-matrix updates while its rigid part is batched. Detaching from the pool restores its original transform flags before panel motion and damage use it. The LOD bands and hysteresis from A7b remain in place.

The game now separates a simulation wake from a render request. The traffic and population systems check the camera frustum using their existing actor lists, and emergency dispatch checks the active crews. Visible activity requests the next animation frame. Rail traffic poses, responder walking, treatment and hose spray are sampled for each render. The simulation retains its tier-specific scheduler rates. The game also renders at the display cadence during visible player animation, combat effects, doors, debris and weather transitions. When nothing changes, a short simulation probe can run without submitting a frame. The city clock can refresh ambient lighting at its maintenance cadence during quiet parts of the day. The page visibility guard stops gameplay callbacks in a hidden tab. The replay viewer retains its own animation frame loop while playing.

The optimized capture passed the 16 hardware fixtures on the RTX 3080 Ti and ANGLE D3D11 with Chrome 158, Jolt, seed 1704, and 1280 × 800 at DPR 1. Captures used uncapped Chrome, a two-second fixture warm-up, six-second intervals for idle, walk and drive, and 1.1 seconds during the ambulance treatment phase. The idle fixture released the pointer and held the daylight value steady. It submitted zero renders and took zero physics steps on all four tiers. Three maintenance callbacks per tier used 0.8–1.3 ms of JavaScript over the six-second sample.

In the optimized LOW drive, p50/p95/p99/max were 7.2/11.0/13.8/16.5 ms, and CPU submission topped out at 9.6 ms. The largest texture increase on a submitted frame was one. The HIGH drive preserved the A7b 10.2 ms median. Its p95 was still 22.4 ms, p99 was 29.5 ms, and the worst interval was 33.0 ms. Thirty-two of its 33 intervals over 20 ms occurred between 1.58 and 2.56 seconds on the first driving leg. The A7b optimized capture shows the same concentration, with no new programs or geometries. HIGH submit p95 was 13.6 ms. The remaining HIGH regression is sustained work through that section of the route, with CPU submission and GPU scene time elevated together. The capture leaves the dominant cause within Three.js or the driver unresolved. [Optimized raw data](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T17-08-05.372Z.json) · [Paired-build fingerprint](../test-results/a7c-build-pair.json)

### Paired hardware timings

The control keeps the A7b batch buffers and pedestrian warmup and selects the legacy render schedule. Both bundles include the same C2 map and B9 recorder. The benchmark draws and triangle counts are medians. CPU submit and GPU passes are p95 in milliseconds. A dash in the static rows means no frames were submitted. Shadow timing is conditional on a pass running. [Control raw data](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T17-25-20.264Z.json) · [A7c raw data](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T17-08-05.372Z.json)

| Tier | Fixture | Draws / triangles p50 | Frame p50 / p95 / p99 / max ms | CPU submit p95 ms | Scene / shadow GPU p95 ms | Renders/s |
|---|---|---:|---:|---:|---:|---:|
| HIGH | idle | 217 / 412,456 → — / — | 93.10 / 96.50 / 97.00 / 97.00 → — / — / — / — | 10.90 → — | 17.89 / — → — / — | 10.81 → 0.00 |
| HIGH | walk | 379 / 354,321 → 380 / 354,197 | 12.90 / 17.40 / 30.00 / 33.50 → 11.90 / 15.90 / 32.40 / 36.00 | 12.00 → 10.80 | 8.64 / 0.98 → 9.26 / 1.47 | 74.42 → 79.38 |
| HIGH | drive | 507 / 417,441 → 517 / 417,695 | 10.60 / 19.00 / 30.60 / 41.50 → 10.20 / 22.40 / 29.50 / 33.00 | 12.20 → 13.60 | 9.27 / 1.12 → 9.47 / 1.20 | 87.58 → 89.26 |
| HIGH | emergency | 550 / 445,900 | 36.90 / 37.50 / 37.50 / 37.50 → 13.90 / 15.20 / 17.10 / 17.10 | 12.50 → 11.10 | 12.82 / — → 8.62 / — | 28.77 → 71.67 |
| MEDIUM | idle | 188 / 279,211 → — / — | 93.10 / 96.90 / 98.50 / 98.50 → — / — / — / — | 5.10 → — | 6.64 / — → — / — | 10.81 → 0.00 |
| MEDIUM | walk | 273 / 246,331 → 277 / 246,515 | 9.10 / 13.10 / 15.80 / 372.30 → 9.00 / 10.50 / 12.80 / 34.20 | 8.70 → 6.80 | 8.06 / 1.61 → 7.75 / 1.22 | 98.37 → 108.82 |
| MEDIUM | drive | 458 / 445,230 → 569 / 681,412 | 9.70 / 12.30 / 14.40 / 28.70 → 11.40 / 20.20 / 32.90 / 64.40 | 8.50 → 13.20 | 7.05 / 1.00 → 9.44 / 0.97 | 102.08 → 83.07 |
| MEDIUM | emergency | 463 / 433,113 → 463 / 433,125 | 58.00 / 70.60 / 70.60 / 70.60 → 12.70 / 17.30 / 32.10 / 32.10 | 11.20 → 13.00 | 11.63 / — → 8.61 / — | 17.03 → 74.91 |
| LOW | idle | 155 / 204,478 → — / — | 2511.00 / 2511.00 / 2511.00 / 2511.00 → — / — / — / — | 4.80 → — | 5.62 / — → — / — | 0.50 → 0.00 |
| LOW | walk | 201 / 117,548 → 217 / 125,143 | 5.00 / 6.30 / 7.80 / 11.40 → 5.10 / 6.30 / 7.00 / 11.80 | 3.90 → 3.80 | 5.17 / — → 5.14 / — | 195.82 → 198.21 |
| LOW | drive | 271 / 334,941 → 297 / 347,601 | 5.90 / 11.20 / 14.00 / 370.10 → 7.20 / 11.00 / 13.80 / 16.50 | 7.30 → 7.00 | 5.98 / — → 6.33 / — | 134.57 → 131.84 |
| LOW | emergency | 285 / 145,430 → 298 / 180,775 | 79.60 / 93.10 / 93.10 / 93.10 → 7.60 / 9.40 / 11.40 / 12.50 | 6.40 → 6.70 | 8.56 / — → 5.80 / — | 11.79 → 127.36 |
| MINIMAL | idle | 144 / 200,730 → — / — | 2510.90 / 2511.00 / 2511.00 / 2511.00 → — / — / — / — | 4.10 → — | 6.88 / — → — / — | 0.50 → 0.00 |
| MINIMAL | walk | 164 / 99,164 → 176 / 106,121 | 4.70 / 5.50 / 6.40 / 11.70 → 5.10 / 6.10 / 7.20 / 11.70 | 3.50 → 3.80 | 4.38 / — → 4.72 / — | 213.52 → 195.41 |
| MINIMAL | drive | 187 / 292,511 → 187 / 292,719 | 4.70 / 6.50 / 9.00 / 388.60 → 4.60 / 7.10 / 9.20 / 26.10 | 3.80 → 4.10 | 3.42 / — → 3.64 / — | 180.88 → 204.26 |
| MINIMAL | emergency | 195 / 99,566 | 124.00 / 132.00 / 132.00 / 132.00 → 5.00 / 5.70 / 6.20 / 7.70 | 5.60 → 4.30 | 4.81 / — → 3.73 / — | 7.26 → 197.80 |

Static CPU totals include game callbacks that skipped drawing. GPU totals sum the captured game passes per second.

| Tier | Game callbacks/s | Main-thread game callback ms/s | GPU pass ms/s |
|---|---:|---:|---:|
| HIGH | 17.14 → 0.50 | 91.77 → 0.22 | 81.00 → 0.00 |
| MEDIUM | 17.80 → 0.50 | 64.33 → 0.13 | 62.13 → 0.00 |
| LOW | 0.50 | 2.71 → 0.17 | 2.36 → 0.00 |
| MINIMAL | 0.50 | 2.30 → 0.17 | 2.55 → 0.00 |

The matched HIGH pair raised drive p95 from 19.0 to 22.4 ms while reducing the median and maximum. The MEDIUM A7c run hit oncoming traffic on the second leg. The player car slowed to 0.004 m/s at the leg boundary, versus 17.43 m/s in the control. The collision changed the camera path, traffic exposure, damage and draw load. The MEDIUM figures describe two different driving workloads. LOW's worst interval fell from 370.1 to 16.5 ms. MINIMAL's fell from 388.6 to 26.1 ms.

The control's worst MEDIUM walk, LOW drive, and MINIMAL drive submissions each added 12 geometries and 29 textures, with no new programs. Their following frame intervals were 372.3, 370.1 and 388.6 ms. The signature was absent in the paired A7c samples.

A separate instrumented HIGH repeat measured 10.6/14.7/28.5/34.7 ms and 10.1 ms submit p95. It recorded zero buffer allocations and zero program compilation or residency changes during the capture. The CPU profile concentrated its rendering samples in program selection, world-matrix updates, render-list traversal and draw binding. The two A7c HIGH observations differ by 7.7 ms at p95. The available measurements establish the cold-rig fix, while a consistent improvement of the sustained HIGH tail remains open. [HIGH repeat](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T17-37-07.880Z.json) · [CPU profile](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T17-37-07.880Z-high-drive.cpuprofile)

### Screenshot comparison

I reviewed the four idle, walking, driving and ambulance pairs. The plaza and market keep their building, street and prop details at each tier. The Aster's roof, rear glass, cabin and paint match in the chase views. The MEDIUM after shot includes the traffic collision and a detached panel. The LOW control includes an effect in the foreground. Pedestrian, traffic and treatment poses differ across capture times. The ambulance equipment, open door, treatment pose and casualty remain visible on all four tiers. I found no missing vehicle parts or static scenery in the matched views. [HIGH](../test-results/a7c-high-comparison.png) · [MEDIUM](../test-results/a7c-medium-comparison.png) · [LOW](../test-results/a7c-low-comparison.png) · [MINIMAL](../test-results/a7c-minimal-comparison.png)

### Verification

The implementation is in `2651eb2`. Commit `34f3152` invalidates static test-camera changes. Commits `f41ae3c` and `9fe49e6` update the driving smoke for C2's district parking and the vehicle's actual resting pose after the wall impact.

- `npm test` passed in the shared checkout. Its 375 reported results include repeated test files in archived builds. The isolated follow-up below reports the 162 canonical tests. The vehicle batch test verifies that live draws use the staged buffers, stationary copies need no matrix or paint upload, wheel pivots move independently, and damage restores the originals. [Unit log](../test-results/a7c-unit.log)
- `npm run build` passed with the existing asset URL, browser externalization and bundle size warnings. The prebuild sync from `fix/visible-deformation` `4a5271e` reported zero differences. [Build log](../test-results/a7c-build-pair.log)
- The shared 300-second MEDIUM city loop at seed 1704 passed every watchdog rule on the production bundle containing A7c, C2 and B9. It completed 36 trips, recorded 17.6 ms frame p95, and dropped zero samples. Three stuck events and two state-duration events stayed within the soft limits. [City loop summary](../test-results/city-loop/2026-12-03T17-20-07.739Z/summary.json)
- B9's hardware check passed wall and traffic replay, playback controls and the tier checks on the shared build. The replay still uses its own animation-frame callback. [Replay report](../test-results/b9/report.json)
- With Chrome's frame limit enabled, the stationary-player views with active traffic rendered at 56.19, 57.40, 56.94 and 56.99 renders/s from HIGH to MINIMAL, with a render on every game callback. Each 1.8-second hidden-tab sample recorded zero game callbacks, renders and GPU pass time. Bringing the tab forward resumed rendering. A camera change also invalidated the settled test view on each tier. [Capped visibility probe](../test-results/a7c-visibility.json)
- The hardware smoke passed 25 core checks with clean console and asset loading. Static idle stopped in all four tiers, and geometry, texture and material counts matched after 24 runtime quality switches. The first attempt still expected ten parked cars after C2 had added four. The second stopped at a camera check that assumed the vehicle pointed at the wall after impact. The updated fixtures derive the parking count from the city layout and aim the camera at the wall from the actual resting pose. [Hardware smoke](../test-results/a7c-smoke.json)

### C2 performance attribution

The original C2 benchmark used three seconds of driving after a one-second warm-up. The combined C2, A7c and B9 runs above used six seconds after two seconds of warm-up. A single MEDIUM run included an oncoming collision and drew 681,412 median triangles, versus 445,230 in the expanded-map A7b control. The map and stream were present in both runs. To attribute the differences, the follow-up changes the map and vehicle path independently in the same production snapshot and repeats the MEDIUM fixture. Raw events identify significant vehicle impacts, and the timing report measures city view updates and collider streaming separately from render submission.

Commit `6b45051` keeps static city object matrices fixed because each instance already carries its world transform. Streetlight selection runs only when local lights can contribute and selects the nearest two in one pass. A loaded-tile query now checks its grid cell and any adjacent cells sharing the point on the edge. The streaming radii, activation budget, colliders, landmark shader and camera far plane retain the C2 settings. The added district test compares indexed tile membership to the old bounds scan across loaded and unloaded tiles, including shared edges.

The paired bundles were built from the committed snapshot at `6b45051` because the live checkout had in-progress B3 imports outside the pinned GameSystems revision. The city-work control restores only the earlier view and tile-stream modules. The ambient-free fixture from `dbf3e09` keeps the same driven route and excludes rail traffic and pedestrian activity. The draw profile from `00bbf9a` records city mesh groups by name, including landmarks. [Build fingerprint](../test-results/a7c-c2-build.json) · [Build log](../test-results/a7c-c2-build.log)

| MEDIUM ambient workload | Draws p50 | Triangles p50 | Frame p50 / p95 ms | CPU submit p95 ms | Scene GPU p95 ms |
|---|---:|---:|---:|---:|---:|
| Core city, original vehicle path | 605–816 | 530,030–645,778 | 10.0–10.6 / 16.4–22.5 | 12.0–15.3 | 8.28–10.25 |
| Core city, A7b/A7c vehicle path | 433–441 | 442,771–570,096 | 9.3–22.5 / 17.8–33.0 | 12.6–20.2 | 8.81–13.98 |
| Expanded city, original vehicle path | 605–606 | 507,040–508,981 | 9.7–10.4 / 20.1–21.5 | 13.3–14.0 | 9.09–10.78 |
| Expanded city, A7b/A7c vehicle path | 463–464 | 445,230–445,366 | 8.9–9.3 / 17.2–17.4 | 11.6–11.9 | 7.79–8.08 |

With ambient traffic, the expanded-map A7b/A7c path saved 141–143 median draws and improved MEDIUM frame p95 by 2.9–4.1 ms against the original vehicle path. Neither expanded optimized trial logged a player impact at 3 m/s or above. The core optimized trials varied more than the map change, including one run with 33.0 ms p95. The separate post-drive attribution sample counted about 24 City draws per frame on the core map and 29.5 on the expanded map. City-view and collider-streaming p95 rounded to at most 0.1 ms in the rendered callbacks. [Crossed MEDIUM comparison](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T17-54-14.168Z.json)

The expanded-map baseline with the original C2 view and tile code measured 17.4–18.1 ms frame p95 using A7b/A7c vehicles, against 17.2–17.4 ms with the cleanup. The repeat ranges overlap. The cleanup removes recurring work while the remaining gap to roughly 11 ms is larger than this pair can attribute to those changes. [Pre-cleanup expanded control](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T17-58-00.039Z.json)

| Optimized vehicle path | Core → expanded draws p50 | Core → expanded triangles p50 | Core → expanded p50 / p95 ms | Core → expanded scene GPU p95 ms |
|---|---:|---:|---:|---:|
| HIGH | 484 → 514 | 556,582 → 417,608 | 10.3 / 16.1 → 9.7 / 23.5 | 8.32 → 11.33 |
| LOW | 278 → 305 | 343,466 → 424,394 | 6.4 / 10.3 → 8.2 / 11.8 | 5.84 → 7.33 |
| MINIMAL | 198 → 179 | 324,278 → 292,029 | 5.9 / 8.7 → 4.5 / 6.8 | 6.23 → 3.43 |

These are single ambient runs per layout and tier. The MINIMAL core run included an impact at 4.27 m/s. The expanded map also changes the ambient route network and scene composition. [Other tiers](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T17-59-05.197Z.json)

With ambient traffic suspended, MEDIUM driving submitted 290 draws and 297,408–297,792 triangles on the core map, versus 294 draws and 301,318 triangles on the expanded map. Frame p95 was 7.5–12.2 ms on the core and 6.0–6.3 ms on the expanded map. Scene GPU p95 was 4.35–6.98 ms and 4.05–4.63 ms, respectively. City-view and collider update p95 rounded to 0.0 ms in all four captures, with each max at 0.1 ms during the measured drive. This control measures the extra static geometry, streaming and the driven car together with the same camera far plane policy. C2's three landmark silhouette batches have one submission each. The long far plane from C2's first build is absent from both comparison modes. [Ambient-free controls](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T18-01-59.919Z.json)

In the expanded MEDIUM city, enabling the ambient workload raised median draws from 294 to 463–464 and median triangles from 301,318 to about 445,000. CPU submit p95 rose from 4.0–4.3 to 11.6–11.9 ms, and scene GPU p95 rose from 4.05–4.63 to 7.79–8.08 ms. Submission alone is around the requested frame budget with the full traffic and population workload. The static city and streaming cleanup leaves that draw workload in place.

I compared the MEDIUM expanded-map chase images before and after the cleanup. Facade detail, asphalt, shadows, parked-car geometry and visible road markings match. The ambient-free core and expanded captures show C2's taller buildings and changed facade colors. A separate scene-state check matched the previous and optimized visible point-light positions and intensities across 60 tier, location and daylight combinations. [C2 comparison images](../test-results/a7c-c2-medium-comparison.png) · [Light-selection check](../test-results/a7c-c2-night-lights.log)

The expanded ambient-free drive with the pre-cleanup C2 modules recorded 6.8 ms frame p95, 4.5 ms submit p95 and 4.94 ms scene GPU p95. The post-drive profile counted about 29.5 City draws per frame, including one each for Ledger Needle, Brindle Hoist and the Cinder Twins. Masses and sidewalks accounted for 8.1 of those draws, road markings 7.0 and facades 4.4. The collider stream held 10 active tiles at the end of the run. [Geometry and collider baseline](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T18-08-51.473Z.json)

The longer, 30-second expanded MEDIUM drive with ambient traffic recorded 9.8/13.9/28.4/285.6 ms frame intervals and 9.6 ms submit p95. Two player impacts exceeded 3 m/s. The 285.6 ms interval followed a 13.45 m/s collision, a 224.9 ms submission and two new `Glass_Tinted` programs. The next 248.0 ms interval followed a 231.0 ms submission with two new `Lens_Clear` program IDs. City-view and collider updates each peaked at 0.1 ms during frames in the capture. The first-use damage stall is distinct from the sustained submission budget that keeps MEDIUM above roughly 11 ms. [30-second drive](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T18-15-44.903Z.json)

The expanded-city snapshot passed 162 canonical unit tests, including the tile boundary and missing-neighbor cases. The pinned production build passed with the existing warnings. Its RTX 3080 Ti hardware smoke passed 25 core checks, with zero browser errors and stable resource counts after 24 tier switches. [Build log](../test-results/a7c-c2-build.log) · [Hardware smoke](../test-results/a7c-c2-smoke.json)

The first 300-second seed-1704 MEDIUM run after the C2 cleanup recorded 306.8 seconds and 32 trips at 17.6 ms frame p95. It recorded zero dropped samples, browser errors and hard anomalies. One police dispatch timeout at 177.1 seconds exceeded the soft rate limit of four per police-agent hour. The unit, `traffic-18`, waited in traffic queues before the traffic system despawned it for gridlock at 144.6 seconds. The earlier shared build passed every watchdog rule. [Cleanup run summary](../test-results/city-loop/2026-12-03T18-23-00.062Z/summary.json)

The subsequent 300-second seed-1704 MEDIUM run on the integrated B3 bundle `index-Hisn7ZYd.js`, which includes the C2 cleanup and `d2719ab`, passed every watchdog rule. It recorded 306.6 seconds, 35 trips and 17.6 ms frame p95 on the RTX 3080 Ti D3D11 renderer. It had zero dropped samples, browser errors and hard anomalies. Four stuck events and two state-duration events were within their soft limits. [Integrated run summary](../test-results/city-loop/2026-12-03T18-48-18.564Z/summary.json)

### Cracked-glass first use

`d2719ab` stages the actual damaged glass material through the existing vehicle warmup and retains the compiled programs for the life of the model cache. I tested the same left-door hit on a MEDIUM Vireo with and without damage warmup in the pinned production build. With warmup disabled, each LOD compiled four shaders for two new `Glass_Tinted` programs at the first cracked-glass draw. With warmup enabled, neither LOD compiled a shader or registered a new program during the hit. [GPU trace](../test-results/a7c-crack.json)

| Vireo LOD | Worst CPU submit ms, cold → warm | Scene GPU ms on that submission, cold → warm | New programs, cold → warm |
|---|---:|---:|---:|
| 1 | 223.7 → 14.5 | 222.62 → 12.17 | 2 → 0 |
| 0 | 49.5 → 4.6 | 48.80 → 4.22 | 2 → 0 |

The paired screenshots show the same open door, cracked side panes, paint and wheel geometry. They have identical draw and triangle counts within each LOD. Warmup retained 12 extra geometries, 14 textures and eight more programs at the measured peak against the cold capture. The targeted test covers the daylight Vireo crack. `Lens_Clear` first use from the longer collision capture and other lighting variants are unverified. [LOD1 cold](../test-results/a7c-crack-cold-lod1.png) · [LOD1 warm](../test-results/a7c-crack-warm-lod1.png) · [LOD0 cold](../test-results/a7c-crack-cold-lod0.png) · [LOD0 warm](../test-results/a7c-crack-warm-lod0.png)

The pinned build with the glass change passed `npm run build` and all 162 canonical `npm test` cases. The full benchmark matrix above predates the damage warmup. [Build log](../test-results/a7c-crack.log) · [Unit log](../test-results/a7c-crack-unit.log)

## A7d · Traffic and parked-vehicle submission

Commit `8b21bf0` merges medium- and far-detail vehicle geometry across wheel pivots where the material and vertex layout match. Each instance carries the chassis transform and paint. A shared texture carries each visible car's pivot transforms, so steering, spin and suspension travel remain independent for each wheel. Opaque lamps in a shared channel use the bound material's current emissive value per car. Transparent lenses and windows render individually. Commit `c57b1e3` keeps the batched lamps' original world matrices current so the night headlight pools and spotlights follow their vehicles. Opening a panel or taking damage releases the batched parts back to the original meshes. The ambulance kits use the live vehicle state, and replay uses its recorded poses.

An isolated scene with two fully visible cars at each LOD saved 13–34 submissions across the five models with identical triangle counts within each pair. The Aster at LOD1 dropped from 63 to 29 draws with 159,606 triangles. The Halden at LOD2 dropped from 35 to 9 draws with 15,648 triangles. The attribution samples counted 13 scene submissions per visible detailed walker and zero shadow submissions even on HIGH refreshes. The detailed walkers use the low CharacterCreator preset, which disables shadow casting. Distant walkers already use three instanced meshes for heads, torsos and animated limbs, and distant seated occupants use three more meshes. The MEDIUM drive pilot had one detailed walker near the end. Submissions under the vehicle batch root went from 92 to 52 per frame, and the GLTF scene bucket went from 204.6 to 160.9. City submissions held at about 29.5.

### Hardware comparison

The first paired capture used `index-D5BNeHvB.js`. The follow-up build with the headlight transform fix uses `index-DDxMXtUk.js`. The control disables the new pivot and lamp batches and retains the A7c vehicle renderer. The snapshot includes in-progress A1, B1 and B3 integration. It uses `fix/visible-deformation` at `4a5271e` with the B1 animation and melee overlay at `552c91f`. The captures use Chrome 158.0.8127.91 on the RTX 3080 Ti and ANGLE D3D11, driver 32.0.15.8180, with Jolt, seed 1704 and 1280 × 800 at DPR 1. Chrome runs uncapped. Active samples use a two-second fixture warm-up and a six-second capture. The ambulance sample covers 1.1 seconds during treatment. Draws and triangles are medians. Shadow GPU timing includes only frames with a refresh. Arrows run from A7c to A7d. [Paired drive pilot and source fingerprint](../test-results/a7d/DESKTOP-4CE4B1R-2026-12-03T19-18-43.781Z.json)

The first HIGH drive met the 16 ms p95 target at 15.9 ms. MEDIUM reached 12.9 ms against the 11–12 ms target. Both improved median frame time and CPU submit p95 without a player impact at 3 m/s or above. The worst intervals grew to 92.6 ms on HIGH and 61.3 ms on MEDIUM. Their preceding callbacks spent 79.2 and 56.3 ms in submission, respectively, and their GPU scene queries recorded 75.33 and 54.61 ms. Renderer geometry, texture and program counts held steady on those frames. The first pair leaves the cause of those spikes unresolved.

| Pilot fixture | Draws / triangles p50 | Frame p50 / p95 / p99 / max ms | CPU submit p95 ms | Scene / shadow GPU p95 ms |
|---|---:|---:|---:|---:|
| HIGH drive | 506 / 533,687 → 448 / 531,768 | 12.80 / 28.70 / 33.20 / 35.30 → 11.60 / 15.90 / 29.40 / 92.60 | 15.00 → 10.40 | 10.49 / 1.87 → 9.05 / 1.09 |
| MEDIUM drive | 475 / 447,268 → 389 / 447,476 | 10.10 / 14.10 / 16.70 / 34.10 → 8.70 / 12.90 / 18.80 / 61.30 | 9.90 → 8.40 | 8.13 / 1.21 → 7.00 / 0.95 |

The production pair with the lens transform fix met the HIGH drive target at 15.3 ms p95. That sample had 32% more median triangles and 35 fewer draws than its control. Both MEDIUM drive samples encountered traffic impacts in the second leg, at 12.6 and 9.4 m/s in the two modes. Those runs measured 15.3 → 14.8 ms p95. The MEDIUM crowd fixture began with 23 people in range and three on full rigs in both modes. Its render attribution counted 39 scene draws from the three rigs. [HIGH capture](../test-results/a7d/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T19-38-51.322Z.json) · [MEDIUM capture](../test-results/a7d/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T19-34-00.707Z.json)

The second HIGH pair recorded a 107.0 ms interval at 1.67 seconds, close to the pilot's 92.6 ms interval at the same point. A separate instrumented HIGH run measured 15.3 ms p95 and a 64.3 ms worst interval later in the route. On the preceding callback, nine `getProgramInfoLog` calls took 42.9 of the 56.7 ms spent in CPU submission. Texture updates on that callback took less than the timer's precision. The trace recorded zero shader compiles, links, buffer allocations and texture allocations during capture. It shows synchronous first-use program diagnostics can stall a frame with stable residency. It leaves the earlier two spikes unattributed. [HIGH instrumented capture](../test-results/a7d/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T19-43-50.377Z.json)

| Tier | Fixture | Draws / triangles p50 | Frame p50 / p95 / p99 / max ms | CPU submit p95 ms | Scene / shadow GPU p95 ms | Renders |
|---|---|---:|---:|---:|---:|---:|
| HIGH | idle | — / — | — / — / — / — | — | — / — | 0 |
| HIGH | walk | 379 / 381,931 → 301 / 381,943 | 12.80 / 14.90 / 19.50 / 33.00 → 12.00 / 14.40 / 27.80 / 66.10 | 10.00 → 9.40 | 9.32 / 1.04 → 8.56 / 1.04 | 465 → 489 |
| HIGH | drive | 489 / 404,569 → 454 / 533,751 | 10.40 / 14.00 / 20.50 / 30.40 → 11.60 / 15.30 / 31.40 / 107.00 | 9.00 → 10.50 | 8.04 / 1.35 → 8.37 / 1.07 | 557 → 487 |
| HIGH | crowd | 376 / 372,479 → 290 / 381,502 | 11.70 / 13.40 / 20.00 / 29.20 → 11.30 / 13.90 / 22.50 / 31.30 | 8.10 → 8.40 | 9.48 / 1.05 → 8.71 / 1.22 | 504 → 517 |
| HIGH | ambulance | 572 / 482,038 → 484 / 483,266 | 14.00 / 15.40 / 17.60 / 17.60 → 13.60 / 15.40 / 17.20 / 17.20 | 11.20 → 10.70 | 9.75 / — → 8.78 / — | 79 → 80 |
| MEDIUM | idle | — / — | — / — / — / — | — | — / — | 0 |
| MEDIUM | walk | 277 / 246,515 → 203 / 246,515 | 9.10 / 11.60 / 15.50 / 17.20 → 8.50 / 10.30 / 15.00 / 31.20 | 7.30 → 6.50 | 8.13 / 1.21 → 6.74 / 0.86 | 637 → 698 |
| MEDIUM | drive | 515 / 556,770 → 416 / 562,001 | 11.20 / 15.30 / 24.00 / 63.60 → 10.80 / 14.80 / 28.50 / 48.00 | 10.60 → 10.30 | 8.50 / 0.88 → 8.26 / 1.09 | 508 → 527 |
| MEDIUM | crowd | 317 / 331,702 → 237 / 333,082 | 8.50 / 10.40 / 14.80 / 33.50 → 8.30 / 10.60 / 13.30 / 14.80 | 6.60 → 6.80 | 7.43 / 0.99 → 7.26 / 1.66 | 683 → 702 |
| MEDIUM | ambulance | 461 / 439,535 → 408 / 439,671 | 11.80 / 14.00 / 28.30 / 28.30 → 11.90 / 14.60 / 15.80 / 15.80 | 9.70 → 10.00 | 8.40 / — → 7.40 / — | 93 → 91 |
| LOW | idle | — / — | — / — / — / — | — | — / — | 0 |
| LOW | walk | 222 / 125,417 → 169 / 126,227 | 5.30 / 6.40 / 7.30 / 12.10 → 4.80 / 5.90 / 6.50 / 11.30 | 3.90 → 3.50 | 5.30 / — → 4.11 / — | 1,148 → 1,253 |
| LOW | drive | 297 / 418,958 → 258 / 383,688 | 7.20 / 10.50 / 12.20 / 16.50 → 7.20 / 11.10 / 13.90 / 42.30 | 7.00 → 7.20 | 5.94 / — → 6.22 / — | 813 → 784 |
| LOW | crowd | 234 / 159,540 → 178 / 160,726 | 5.70 / 7.50 / 9.20 / 10.90 → 5.20 / 6.40 / 7.80 / 8.90 | 4.70 → 3.90 | 5.77 / — → 4.92 / — | 1,035 → 1,145 |
| LOW | ambulance | 299 / 180,995 → 277 / 216,548 | 7.80 / 9.00 / 11.20 / 11.90 → 7.90 / 9.20 / 9.90 / 11.10 | 6.10 → 6.60 | 6.09 / — → 5.70 / — | 140 |
| MINIMAL | idle | — / — | — / — / — / — | — | — / — | 0 |
| MINIMAL | walk | 180 / 106,197 → 124 / 99,080 | 5.30 / 6.70 / 8.10 / 12.60 → 4.90 / 6.70 / 8.30 / 11.00 | 4.20 → 4.10 | 5.28 / — → 4.24 / — | 1,113 → 1,189 |
| MINIMAL | drive | 189 / 293,979 → 175 / 293,979 | 5.00 / 7.10 / 8.40 / 12.20 → 5.10 / 7.10 / 8.20 / 24.10 | 4.30 | 3.84 / — → 3.76 / — | 1,153 → 1,150 |
| MINIMAL | crowd | 172 / 140,065 → 131 / 141,183 | 4.50 / 6.40 / 8.30 / 16.60 → 4.10 / 5.10 / 6.90 / 8.70 | 4.70 → 3.60 | 4.90 / — → 4.15 / — | 1,265 → 1,405 |
| MINIMAL | ambulance | 194 / 99,346 → 180 / 99,554 | 5.20 / 5.80 / 6.60 / 8.50 → 5.10 / 6.00 / 7.90 / 8.20 | 4.30 | 3.80 / — | 212 |

All 40 fixtures passed their browser checks. Both modes submitted zero renders and took zero physics steps in the four idle fixtures. Each idle fixture ran three maintenance callbacks. Total callback time was 1.0–2.0 ms in the control and 0.9–1.3 ms with A7d. Population counts within range at the settled camera were 40, 24, 12 and 6 across the four tiers.

The separate LOW attribution window measured a 0.7 ms median for Three.js world-matrix updates during walking and 0.9 ms during driving in both modes. MINIMAL driving recorded 0.8 ms in both modes. The largest anonymous LOW driving group contained 105 children and submitted about 36.5 draws per frame, about 24 of them box meshes. It contributed the same draw workload in both modes. [LOW capture](../test-results/a7d/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T19-56-32.126Z.json) · [MINIMAL capture](../test-results/a7d/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T20-20-29.476Z.json)

### Screenshot comparison

The HIGH and MEDIUM pairs show matching storefront geometry, road markings, paint and wheel shapes where the camera and traffic align. Both crowd views show the existing simplified figures moving close to the camera as well as figures across the plaza. The HIGH chase views have different crossing cars, and the MEDIUM chase views record different front damage. The ambulance's white-and-teal kit, open door and paramedic are visible in both tiers. The screenshots catch the paramedic after the timed treatment sample. [HIGH comparison](../test-results/a7d/a7d-high-comparison.jpg) · [MEDIUM comparison](../test-results/a7d/a7d-medium-comparison.jpg)

The LOW chase pair shows the navy car passing on the left with matching front lamps, windows, wheel arches and rims. The crowd pair shows small figures across the plaza and a truck at the far right. The ambulance's open door and crew are visible against the simplified LOW building walls. [LOW comparison](../test-results/a7d/a7d-low-comparison.jpg)

The MINIMAL views show the same fogged skyline, plain building surfaces and parked cars at the edges of the camera. The distant figure near the right edge of the crowd view appears in both captures. Ambulance paint and the open door remain readable in the hazier street. [MINIMAL comparison](../test-results/a7d/a7d-minimal-comparison.jpg)

The paired melee views show the same detailed near walker bending after a jab while the player guards. The walker appears briefly suspended in that reaction in both modes. The optimized melee check registered contact, 89 remaining health and the guard in all four tiers. The HIGH control saved its screenshots and recorded contact and damage, then failed the B3 audio assertion for `melee-body`. [Close-up comparison](../test-results/a7d/a7d-melee-side-comparison.jpg) · [A7c melee control](../test-results/a7d/a7d-melee-a7c.json) · [A7d melee check](../test-results/a7d/a7d-melee-a7d.json)

### Verification

`npm test` passed all 175 tests in the pinned snapshot. The new regression checks independent wheel transforms and lamp brightness, world-space lens placement, reuse of warmed buffers and restoration of the original meshes. `npm run build` passed with a zero-difference sync and the existing Vite warnings. [Unit log](../test-results/a7d/a7d-unit.log) · [Build log](../test-results/a7d/a7d-build.log)

The 300-second MEDIUM city loop at seed 1704 passed every watchdog rule on the RTX 3080 Ti. It observed 306.8 seconds and 48 completed trips with zero dropped samples, browser errors and hard anomalies. Two stuck events and two state-duration events stayed within the soft limits. Frame p95 was 17.6 ms. [City loop summary](../test-results/a7d/a7d-city-loop-summary.json) · [City loop report](../test-results/a7d/a7d-city-loop-report.html)

The MEDIUM lighting probe found six active headlight pools at night and zero in daylight. All 14 batched headlight lenses sampled at night had current world transforms. A front impact on an LOD1 Aster reduced its health to 0.35, dented nine meshes and detached both headlamps. [Night](../test-results/a7d/a7d-night.png) · [Day](../test-results/a7d/a7d-day.png) · [Lighting and damage report](../test-results/a7d/a7d-lights.json)

B9 replay passed the wall impact at 71.9 km/h, the traffic impact at 61.5 km/h and all four tier checks. The traffic clip reproduced dents on both cars. Recording cost was 0.20 ms p95 on HIGH, MEDIUM and LOW, and the MINIMAL capture recorded zero samples as configured. [Replay report](../test-results/a7d/a7d-replay.json) · [Traffic replay after impact](../test-results/a7d/a7d-replay-traffic-after.png)

The full hardware smoke reached 25 passing checks, including keyboard and mouse controls, live quality switching, driving, opening an Aster door, wall collision, seated and on-foot checkpoint restore, and combat hit reactions. Commit `d323fdf` makes the driving smoke sample the actual door opening and wait for the seated animation state before saving a checkpoint.

The full smoke stopped in the MINIMAL B1 carjack fixture. The player claimed the traffic car while the animated victim was still active. The fixture expected a positive pedestrian hit-reaction counter at that point. The B1 path hands the victim from its animation to an upright pedestrian on landing. The report also recorded two `Cannot read properties of null (reading 'kind')` page errors whose source remains unverified. The full GPU smoke has no passing result for this snapshot. [Initial smoke](../test-results/a7d/a7d-smoke-initial.json) · [Full smoke after fixture update](../test-results/a7d/a7d-smoke-full.json) · [Occupied traffic car](../test-results/a7d/a7d-occupied-car.png)

## A7e · Frame spikes and pedestrian skinning

`d424197` adds an uncapped capture that retains every rendered interval in the 60-second fixtures. Each interval over 25 ms identifies the preceding and following callback samples. Samples report physics step counts plus game-system time, GL upload calls, shader calls and resource deltas. Chromium trace events add renderer-main garbage collection, layout and paint inside the interval. Replay, minimap, HUD and audio have their own timings. A frame interval spans the preceding submission and the time until the next render. GPU queries can resolve later, so the report associates them with the submission that created them.

Three r170 links programs during `compileAsync` and reflects their uniforms and attributes on first use. A7e finishes this initialization for compiled programs during warm-up, in slices that yield to the browser. The staging scene uses the visible light configuration, including lights nested under the city root. The HUD reuses text nodes and updates visibility only when it changes.

The earlier pedestrian renderer submitted separate instanced draws for bodies, heads and limbs. The replacement packs the same silhouettes into one draw across outfit colours. Each instance has four independently posed limbs in a shared bone texture. Full rigs use tier-specific entry distances of 18, 13, 10 and 7 m, with a 1.5 m exit margin. Active hit reactions, fights, scripted actors, injuries and guards can keep a full rig at longer distances. The population and simulation distances use the existing settings. Seated people, close melee and the emergency crew retain their normal rig paths.

The A7d MEDIUM drive includes two more clues for A7e. The 45 and 48 ms intervals after a 9.41 m/s impact followed 45.1 and 45.9 ms game callbacks. Vehicle work took 31.8 and 33.3 ms, and submission took 9.8 and 8.1 ms. The two callbacks added nine and one geometries, respectively. That places most of those callbacks in vehicle work around the damage event. A separate 34.3 ms interval had only 17.9 ms of preceding callback time. [A7d MEDIUM capture](../test-results/a7d/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T19-34-00.707Z.json)

The paired source snapshots include the same in-progress gameplay changes. The seven runtime file differences are A7e's warm-up, HUD and pedestrian changes. The production builds are `index-RzOCkCL2.js` for the control and `index-DdupXc2T.js` for A7e, with the same profiling chunk `perf-10wMX2J3.js`. Both use the synced GameSystems sources from `temp/gs-main` and the existing melee overlay. [Source fingerprints](../test-results/a7e/sources.json)

`npm test` passed all 563 discovered cases in the shared checkout. The direct run against the canonical `tests/` directory passed all 183 cases. `npm run build` passed with a zero-difference vendor sync and the existing Vite warnings. Its runtime chunks match the pinned candidate. [Full test log](../test-results/a7e/unit-final.log) · [Canonical test log](../test-results/a7e/unit-canonical.log) · [Build log](../test-results/a7e/build.log)

### A7e results: crash dents, engine-smoke compile and what is left

**What produced the worst frames.** The A7d MEDIUM drive's 45 and 48 ms intervals came from vehicle work around a crash. A hit cloned each dentable body mesh, ran the vertex scan and called `computeVertexNormals` and `computeBoundingSphere`, all in the frame that received the impact event. On the 38 k-vertex Aster the clone cost 1.4 ms, the normal recompute 4.8 ms and the bound 0.6 ms per mesh, and a detailed car has several dentable meshes, so the `vehicles` mark reached 85 ms in one instrumented baseline frame, with 153–173 ms frames on HIGH in the earlier profile runs. The fix has four parts:

- `src/game/vehicles/dent-queue.js` queues dents per car, merges hits on the same 0.4 m cell into one (damage capped at 1, the newest contact point kept) and runs them under one shared 3 ms per-frame budget, with at least one job per call. The vehicle renderer pumps it at the start of its render and keeps the loop awake until the backlog is empty. `damageStats`, `partCentres` and `dentField` flush it first, so every reader sees finished dents. Replay mode dents synchronously. Part and glass state still change in the frame of the impact.
- GameSystems `vehicle-damage` (branch `feature/a7e-dent-slices`, fast-forwarded into `main` at `b170eb4`) splits a dent into one job per mesh (`dentJobs`). The jobs read the contact point in the vehicle's own frame, so they land in the right place on a car that has moved by the time they run. A unit test checks that the vertex positions equal `dent`'s after the root moved.
- The same package patches only the vertices a dent moved: it keeps a cached vertex-to-triangle table and re-sums the area-weighted face normals of the touched triangles (0.3–0.4 ms against 4.8 ms). A unit test compares the result with a full recompute on indexed, non-indexed and box geometry (within 1e-5).
- The damaged-engine smoke built its instanced `ShaderMaterial` on the first puff, a 28 ms link and draw on the first frame a car smoked. `engineSmoke.warm(draw)` builds the mesh early and the combat `warmGore` hook draws it during activation warm-up.

**Attribution of every interval over 25 ms.** Sources: the CPU profile (`--cpu-profile` with `scripts/opencity-profile-spikes.mjs`), the per-system marks and GL resource deltas on each sample, the browser trace for GC, layout and paint, and the fixture's own event log.

| Spike class | Evidence | Size | Status |
|---|---|---|---|
| Crash dent (clone, normals, bounds) | `vehicles` mark 32–85 ms in the callback of `vehicle:impact`; the profile shows `dent`, `computeVertexNormals` and `clone` | 45–173 ms | Fixed. Worst `vehicles` mark 21 ms in the A7e runs, worst MEDIUM frame 31–45 ms |
| First engine-smoke puff compiles its shader | 28 ms frame with one new program and no other work | 28 ms, once per page | Fixed by `warm` during activation |
| Fixture teleports (`drivingLeg` moves the car every 2.5 s) | Intervals at multiples of 2.5 s, GPU-bound by a whole new street, present with page-timer and CDP probes alike | 26–31 ms, about half of all drive frames over 25 ms | Harness artefact. Counted separately in the report as "away from fixture jumps" |
| Render cadence waits | 2.5 s in `idle`. 125–140 ms in MINIMAL `crowd`, in 2–4 s episodes at 19.2 s and again at 43 s or 57 s: callback 3–5 ms, GPU idle, interval equal to 1000 / 7 Hz, the MINIMAL traffic idle rate. It happens with the default 60 Hz cap too (54.7 renders/s) | 125–2,500 ms | By design: nothing visible is moving, so the loop sleeps (step 3 found the same for the melee captures). Excluded in the "excluding idle-cadence waits" column |
| Draw-heavy HIGH frames | Callback 15–23 ms, of which `renderSubmit` 10–17 ms, 450–500 draws, 4 physics steps, interval 33–35 ms. Runs with more draws have more of them, in both builds | 33–35 ms, 1–25 per 60 s | Open. The GPU is not the limit (p95 8–9 ms). Fewer draws or cheaper submission would remove them |
| Impact and LOD frames in `vehicles` | 17–21 ms marks with no dent function in the profile | 20–33 ms, 0–3 per 60 s | Open, small |
| Traffic route planning (`traffic` / `cityTick`) | One 16.8 ms frame | 25–33 ms, rare | Open |
| Garbage collection, layout, paint | One 12 ms major GC in a 60 s trace; layout and paint about 0.4 ms per frame | negligible | No action |

Far-pedestrian instancing (step 2) was not needed. The silhouette batching from `d424197` already puts the crowd under target: HIGH crowd p95 10.2 ms, MEDIUM 8.4 ms, LOW 5.3 ms and MINIMAL 4.9 ms in the first table below.

**Step 3, the low FPS in `test-results/b3-melee/*.png`.** It is the render cadence, not slow frames. The HUD counts renders per second, and a guard or takedown scene with nothing animating renders at the combat idle rate. The bench's melee and takedown fixtures render at 59.99 and 60.08 renders per second on MEDIUM with frame p95 16.8 ms and no frame over 25 ms. The player does not see 17 FPS; the screen is not changing.

**Before and after, 30 s per fixture, uncapped, 5 s warm-up.** Each cell is A7d control → A7e. The control is the pre-A7e build `index-RzOCkCL2` and the candidate is `index-CovJLu6n`, both driven by the same bench, so the counts compare. The `idle` rows count the 2.5 s maintenance renders, so their over-25 numbers are cadence, not hitches. Source: `test-results/a7e/baseline-matrix` and `candidate-matrix`.

| Tier | Fixture | Draws p50 | Frame p50 / p95 / p99 / max ms | Frames over 25 / 33 ms | Same, excluding idle-cadence waits | Renders/s |
|---|---|---:|---:|---:|---:|---:|
| HIGH | idle | 217 → 176 | 2508.2 / 2527.6 / 2527.6 / 2527.6 → 2506.8 / 2517.5 / 2517.5 / 2517.5 | 10 / 10 → 11 / 11 | 0 / 0 → 0 / 0 | 0.4 → 0.4 |
| HIGH | walk | 289 → 274 | 11.3 / 14.6 / 16.4 / 67.9 → 9.5 / 12.3 / 14.7 / 32.6 | 10 / 3 → 3 / 0 | 10 / 3 → 3 / 0 | 85.9 → 103.2 |
| HIGH | drive | 448 → 413 | 12.0 / 16.1 / 29.6 / 38.5 → 10.7 / 13.6 / 20.0 / 33.7 | 42 / 5 → 25 / 1 | 42 / 5 → 25 / 1 | 79.9 → 90.8 |
| HIGH | crowd | 281 → 293 | 9.9 / 13.0 / 15.7 / 35.3 → 8.2 / 10.2 / 11.3 / 28.5 | 8 / 2 → 1 / 0 | 8 / 2 → 1 / 0 | 96.6 → 121.5 |
| HIGH | ambulance | 440 → 438 | 14.6 / 32.8 / 34.3 / 34.3 → 12.7 / 14.4 / 15.2 / 15.2 | 7 / 2 → 0 / 0 | 7 / 2 → 0 / 0 | 65.0 → 77.4 |
| MEDIUM | idle | 161 → 133 | 2508.7 / 2516.7 / 2516.7 / 2516.7 → 2511.0 / 2515.0 / 2515.0 / 2515.0 | 11 / 11 → 11 / 11 | 0 / 0 → 0 / 0 | 0.4 → 0.4 |
| MEDIUM | walk | 183 → 152 | 8.0 / 10.2 / 11.9 / 16.4 → 5.7 / 7.7 / 9.0 / 30.0 | 0 / 0 → 1 / 0 | 0 / 0 → 1 / 0 | 127.5 → 171.1 |
| MEDIUM | drive | 442 → 419 | 11.1 / 14.0 / 18.0 / 46.6 → 9.6 / 11.8 / 14.5 / 30.9 | 20 / 1 → 12 / 0 | 20 / 1 → 12 / 0 | 89.7 → 103.1 |
| MEDIUM | crowd | 238 → 218 | 8.4 / 10.2 / 11.9 / 15.5 → 6.6 / 8.4 / 9.7 / 12.9 | 0 / 0 → 0 / 0 | 0 / 0 → 0 / 0 | 117.5 → 147.6 |
| MEDIUM | ambulance | 398 → 396 | 11.3 / 13.7 / 29.2 / 29.2 → 10.8 / 12.5 / 13.6 / 13.9 | 1 / 0 → 0 / 0 | 1 / 0 → 0 / 0 | 86.6 → 91.7 |
| LOW | idle | 128 → 113 | 2509.0 / 2519.5 / 2519.5 / 2519.5 → 2506.9 / 2525.5 / 2525.5 / 2525.5 | 11 / 11 → 10 / 10 | 0 / 0 → 0 / 0 | 0.4 → 0.4 |
| LOW | walk | 142 → 137 | 4.8 / 5.9 / 6.7 / 10.5 → 4.0 / 5.3 / 6.4 / 16.9 | 0 / 0 → 0 / 0 | 0 / 0 → 0 / 0 | 208.2 → 244.5 |
| LOW | drive | 308 → 310 | 8.4 / 10.8 / 13.2 / 31.4 → 7.4 / 9.7 / 12.0 / 23.6 | 4 / 0 → 0 / 0 | 4 / 0 → 0 / 0 | 117.7 → 134.6 |
| LOW | crowd | 176 → 174 | 5.5 / 6.8 / 8.6 / 11.0 → 4.2 / 5.3 / 6.2 / 9.6 | 0 / 0 → 0 / 0 | 0 / 0 → 0 / 0 | 179.7 → 236.1 |
| LOW | ambulance | 250 → 262 | 7.1 / 8.7 / 10.6 / 10.7 → 6.7 / 7.5 / 10.7 / 10.8 | 0 / 0 → 0 / 0 | 0 / 0 → 0 / 0 | 136.8 → 147.2 |
| MINIMAL | idle | 117 → 102 | 2511.8 / 2523.5 / 2523.5 / 2523.5 → 2507.9 / 2515.2 / 2515.2 / 2515.2 | 10 / 10 → 11 / 11 | 0 / 0 → 0 / 0 | 0.4 → 0.4 |
| MINIMAL | walk | 118 → 114 | 4.5 / 5.8 / 6.5 / 18.3 → 3.5 / 4.8 / 5.6 / 22.8 | 0 / 0 → 0 / 0 | 0 / 0 → 0 / 0 | 219.8 → 279.0 |
| MINIMAL | drive | 187 → 173 | 5.8 / 8.1 / 9.2 / 14.3 → 4.4 / 6.1 / 7.1 / 11.0 | 0 / 0 → 0 / 0 | 0 / 0 → 0 / 0 | 167.5 → 224.1 |
| MINIMAL | crowd | 155 → 153 | 4.1 / 5.1 / 6.3 / 138.3 → 3.7 / 4.9 / 6.3 / 140.1 | 21 / 21 → 16 / 16 | 0 / 0 → 0 / 0 | 215.9 → 242.5 |
| MINIMAL | ambulance | 166 → 178 | 4.8 / 5.3 / 6.6 / 7.8 → 4.4 / 6.2 / 8.3 / 8.7 | 0 / 0 → 0 / 0 | 0 / 0 → 0 / 0 | 205.2 → 217.5 |

**60 s drive and crowd.** The same set-up with 60 s captures (`baseline-long`, `candidate-long`), one run per cell, so read the HIGH drive row together with the repeats below.

| Tier | Fixture | Draws p50 | Frame p50 / p95 / p99 / max ms | Frames over 25 / 33 ms | Same, excluding idle-cadence waits | Renders/s |
|---|---|---:|---:|---:|---:|---:|
| HIGH | drive | 423 → 503 | 11.5 / 14.4 / 17.4 / 36.5 → 12.5 / 17.0 / 32.0 / 44.6 | 35 / 2 → 120 / 25 | 35 / 2 → 120 / 25 | 86.2 → 78.3 |
| HIGH | crowd | 277 → 274 | 10.8 / 12.8 / 15.5 / 48.2 → 8.8 / 10.7 / 13.1 / 30.3 | 10 / 3 → 2 / 0 | 10 / 3 → 2 / 0 | 93.0 → 113.7 |
| MEDIUM | drive | 494 → 422 | 12.1 / 15.1 / 29.3 / 66.1 → 10.5 / 13.0 / 15.9 / 34.5 | 77 / 18 → 33 / 1 | 77 / 18 → 33 / 1 | 81.1 → 94.2 |
| MEDIUM | crowd | 215 → 218 | 8.4 / 10.4 / 12.3 / 31.7 → 7.2 / 8.8 / 10.9 / 35.3 | 1 / 0 → 2 / 1 | 1 / 0 → 2 / 1 | 117.6 → 138.5 |
| LOW | drive | 277 → 266 | 8.2 / 12.2 / 14.6 / 51.4 → 7.1 / 10.6 / 12.0 / 35.1 | 17 / 4 → 3 / 1 | 17 / 4 → 3 / 1 | 118.7 → 135.9 |
| LOW | crowd | 173 → 154 | 5.5 / 6.6 / 8.0 / 25.3 → 4.4 / 5.7 / 6.9 / 26.4 | 1 / 0 → 2 / 0 | 1 / 0 → 2 / 0 | 181.4 → 221.9 |
| MINIMAL | drive | 199 → 185 | 6.0 / 8.2 / 9.7 / 34.2 → 4.7 / 7.1 / 11.1 / 16.2 | 1 / 1 → 0 / 0 | 1 / 1 → 0 / 0 | 163.9 → 205.1 |
| MINIMAL | crowd | 153 → 139 | 4.5 / 5.3 / 6.6 / 140.2 → 3.4 / 4.8 / 7.5 / 136.0 | 46 / 46 → 21 / 20 | 0 / 0 → 1 / 0 | 199.4 → 273.7 |

**Repeated 60 s drives, MEDIUM and HIGH.** Three runs per build. "Away from jumps" excludes the intervals from 5 ms before to 90 ms after each fixture teleport. `Vehicles max` is the worst per-frame `vehicles` mark.

| Tier | Run | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | Away from jumps | Vehicles max ms | Draws p50 |
|---|---|---|---|---|---:|---:|
| MEDIUM | A7d control 1 | 11.5 / 14.2 / 17.4 / 64.7 | 39 / 4 | 20 / 3 | 17 | 420 |
| MEDIUM | A7d control 2 | 10.9 / 13.5 / 16.3 / 33.6 | 28 / 1 | 9 / 1 | 22 | 457 |
| MEDIUM | A7d control 3 | 10.1 / 12.4 / 27.3 / 156.4 | 68 / 28 | 52 / 27 | 41 | 447 |
| MEDIUM | A7e 1 | 10.5 / 13.2 / 24.1 / 45.2 | 47 / 3 | 30 / 3 | 6 | 450 |
| MEDIUM | A7e 2 | 9.6 / 12.4 / 15.4 / 33.2 | 16 / 1 | 7 / 1 | 6 | 435 |
| MEDIUM | A7e 3 | 10.0 / 12.6 / 15.2 / 32.4 | 20 / 0 | 6 / 0 | 18 | 427 |
| HIGH | A7d control 1 | 12.1 / 14.6 / 28.6 / 64.3 | 62 / 22 | 35 / 10 | 36 | 483 |
| HIGH | A7d control 2 | 10.3 / 14.3 / 16.7 / 35.0 | 23 / 2 | 7 / 1 | 5 | 422 |
| HIGH | A7d control 3 | 10.8 / 15.6 / 17.6 / 35.3 | 38 / 7 | 25 / 6 | 9 | 416 |
| HIGH | A7e 1 | 11.5 / 14.5 / 19.2 / 39.9 | 45 / 6 | 23 / 6 | 21 | 489 |
| HIGH | A7e 2 | 11.0 / 14.2 / 20.0 / 45.6 | 43 / 6 | 20 / 5 | 11 | 466 |
| HIGH | A7e 3 | 10.0 / 12.6 / 15.4 / 34.3 | 24 / 1 | 5 / 0 | 10 | 442 |

**Reading the numbers honestly.** The same build varies a lot from run to run on this shared machine, and the variation follows the scene: drives that show 480–500 draws have several times more intervals at 33–35 ms than drives with 420 draws, for both builds. What changed is the tail. The worst MEDIUM drive frame across the five control runs (three repeats, the 30 s and the 60 s run) was 65, 34, 156, 47 and 66 ms; across the five A7e runs it was 45, 33, 32, 31 and 35 ms. The worst `vehicles` mark was 41 ms in the control repeats and 21 ms in A7e. MEDIUM drive p99 is at or below 20 ms in four of five A7e runs against three of five control runs (the 24.1 ms run contains the teleport frames), and p95 is 11.8–13.2 ms against 12.4–15.1 ms. In the 60 s runs MEDIUM drive had one frame over 33 ms against 18, LOW drive one against four and MINIMAL none against one.

The "no frame over 33 ms" target is **not** met on HIGH drive. The five A7e runs have 6, 6, 1, 1 and (the 60 s run, at 503 draws) 25 such intervals against 22, 2, 7, 5 and 2 for the control. Every one is 33–35 ms with the game callback at 15–23 ms and `renderSubmit` at 10–17 ms, so they sit on the 30 Hz boundary of a 500-draw frame rather than being spikes. Removing them needs fewer HIGH draws or cheaper submission; prewarming and amortising cannot. MEDIUM crowd, LOW and MINIMAL meet the target apart from single 33–35 ms intervals.

**Screenshots inspected.** The HIGH drive capture (`m1-c3-profile/…high-drive.png`) shows the Aster on a crossing with traffic and a pedestrian, the HUD at 27 ms for that frame with `renderSubmit` 10 ms and the damage readout at "Front 35%". The scene is intact: facades, cars, the pedestrian, the marker ring and the minimap all draw. The head-on crash captures (`vehicle-crash/head-on-2-after-aster.png`, `head-on-3-after-halden.png`), taken with the queued dents, show the Aster with its bonnet open, a cracked windscreen, steam and a smoking engine, and the Halden with a cracked windscreen and its front end pushed in. There is no stored before image from the control build, so I did not compare the dent depth by eye. Tests cover it instead: `dentJobs` gives the same vertex positions as `dent`, patched normals match a full recompute, and the replay path still reproduces dents on both cars. The melee and takedown captures from the bench (`c1-melee/*.png`) show the same poses as the control, and their low HUD FPS is the cadence described above.

**Verification.**

- `npm test` passed 575 of 575, including the new dent-queue tests ([log](../test-results/a7e/unit-a7e.log)). The ten GameSystems `vehicle-damage` tests passed through a path-rewritten copy run from this checkout before the fast-forward.
- `npm run build` passed with a zero-difference vendor sync; the bundle is `index-CovJLu6n.js` ([log](../test-results/a7e/build-a7e.log)).
- Against that build on the RTX 3080 Ti: `vehicle-damage-smoke`, `vehicle-crash-smoke`, `crime-smoke` and `b9-capture-smoke` passed. The 300 s MEDIUM city loop at seed 1704 passed with frame p50 16.7 ms and p95 16.8 ms ([log](../test-results/a7e/verify.log)).
- `opencity-smoke` (the GPU smoke) failed in `scripts/scenario-smoke.mjs:29` at the `wall-exit` step: after F the player's `car` is still `traffic-1000001` instead of `null`. B1 (`70a72c7`) made the exit an animation that hands the avatar back when it finishes, and the scenario asserts at once. This looks like a stale expectation owned by B1 and touches nothing A7e changed, but I have not run the control, because the A7d build predates B1 and so cannot serve as one.

**Left for later.** Draw reduction or cheaper submission on HIGH street scenes; a `damage` perf system so the queue shows in the HUD marks; amortising traffic route planning; skipping the per-job bounding sphere; sharing the index and UV buffers in the dent clone.

## A7f · Storefront and full-detail vehicle submission

The GameSystems `static-instances` extension batches fixed economy boxes by 64 m cell. The market, armory, ATMs, garage, station props and sign backings share box geometry and material, with the original dimensions and colors stored per instance. The tier change adjusts how many instances each cell draws. The sign faces keep their original textures. Clerk arms, alarm beacons and pickups remain independently animated. GameSystems `defeedf` supplies the batch implementation.

Closed, undamaged full-detail vehicles use the existing opaque material and pivot batches. Wheel transforms and supported lamp channels remain per car. Transparent panes and parts with authored shadow participation keep their original draws. Opening a panel, changing tire geometry or damaging a car restores its original meshes.

### Uncapped driving comparison

The control is OpenCity `61176bd`. The candidate applies the rendering change to that revision. Both production builds use GameSystems `d8b1b1c` so the concurrent crumple work is present in both. The benchmark uses live traffic, seed 1704, D3D11, a five-second warm-up and 30 seconds of uncapped driving per tier. Control and candidate alternate order across five pairs. The harness resets the driving leg every 2.5 seconds, and all frame intervals are counted.

Three further changes finish the A7f candidate:

- **Merged glass.** Pristine vehicles merge their static transparent panes into one `Vehicle glass` mesh per car and material, instead of one draw per pane. The merged geometry is built once per model from the pane meshes (baked into the car's frame) and shared by every car; the mesh uses the car's own glass material, so tint, opacity and `depthWrite` are unchanged. The original panes are hidden with the existing layer switch while the car is batched. Any damage, open panel or tyre change turns batching off and the original panes return. Panes on a wheel anchor, under a `Lamp_` node, in the cargo, or with shadow participation keep their own draws.
- **Mirrored parts.** The batcher used to skip any node whose transform had a negative determinant. It now bakes the mirror into the vertices and reverses each triangle's winding, so mirrored left/right parts batch too. A mirrored part that has tangents still keeps its own draw. A unit test checks the baked winding against the vertex normals.
- **Lamp housings.** Dull trim inside a lamp assembly (no emissive colour or map, not paint, not a `Lamp_` material) batches with the other trim. Lamp materials and paint under a lamp node keep their own meshes.
- **Sign atlas.** The 11 shop signs each had a 512×96 canvas texture and two plane draws. They now share one atlas texture, with 8 px gutters filled in the sign's colour, and one merged mesh per 128 m cell. Text, colours and the two facing sides are the same as before.

Where the HIGH draws went in the plaza profile (`scripts/a7f-draw-profile.mjs`, 3 s window, 2 s after drive start): 296 draws per frame with the first A7f build, 228 with this one. Vehicle glass fell from 62 to 3.9 draws, sign faces from 20 to 2.8, and MoteHatch trim from 6.7 to 0. What remains is mostly the city tiles (37), the batched vehicle instances (67), skinned pedestrians (31 for three near people), marker rings and activity props (30).

### A7f results (uncapped drive, 30 s per tier, seed 1704, D3D11, five alternating pairs)

Control is the `master` build (OpenCity `61176bd` code, GameSystems `c6a9e8f`). Candidate is the same tree plus the changes above. Source: `test-results/a7f/bench3/` and `test-results/a7f/bench3-comparison.json`, built from the `OpenCity-a7f-head` and `OpenCity-a7f-candidate` worktrees. The medians are over five runs; the sums count frames over 33 ms in all five.

| Tier | Build | Draws p50 | `renderSubmit` p50 / p95 ms | Frame p95 ms | Frame p99 ms | Worst frame ms | Frames over 33 ms |
|---|---|---:|---:|---:|---:|---:|---:|
| HIGH | control | 468 | 7.9 / 10.1 | 15.2 | 27.3 | 64.0 | 44 |
| HIGH | A7f | 322 | 5.9 / 8.0 | 12.7 | 16.3 | 38.9 | 22 |
| MEDIUM | control | 437 | 7.2 / 9.4 | 13.4 | 17.6 | 35.6 | 10 |
| MEDIUM | A7f | 223 | 5.7 / 7.2 | 11.2 | 13.7 | 35.4 | 9 |

HIGH draws fall 31%, MEDIUM draws fall 49%. Submission costs 2 ms less at p50. Four of five pairs on each tier show the candidate cleaner; run 5 of the candidate (HIGH 232 draws, 13 frames over 33 ms; MEDIUM 8) is the outlier. It has the lowest draw count but the highest submit time, and it ran while other lanes were using the machine, so I kept it in the totals rather than re-running it. Without it the candidate has 9 HIGH and 1 MEDIUM frames over 33 ms.

| Run | HIGH control draws / p95 / >33 | HIGH A7f | MEDIUM control | MEDIUM A7f |
|---:|---|---|---|---|
| 1 | 468 / 15.2 / 7 | 287 / 11.9 / 3 | 440 / 13.8 / 2 | 223 / 11.2 / 0 |
| 2 | 462 / 14.3 / 9 | 333 / 12.7 / 3 | 425 / 13.4 / 2 | 220 / 10.9 / 0 |
| 3 | 461 / 16.4 / 12 | 330 / 12.8 / 1 | 424 / 14.0 / 3 | 223 / 10.4 / 0 |
| 4 | 468 / 16.0 / 11 | 322 / 12.5 / 2 | 437 / 12.3 / 2 | 228 / 11.6 / 1 |
| 5 | 475 / 15.1 / 5 | 232 / 16.3 / 13 | 440 / 12.7 / 1 | 228 / 14.8 / 8 |

### A7f player check

`scripts/a7f-shots.mjs` (real ArrowUp driving, chase camera at 12 m and 31 m, plus the market plaza) and `scripts/a7f-closeups.mjs` (the five-car lineup, a near view of the Aster and Halden, and a braking chase view) capture both builds on all four tiers with the hardware RTX 3080 Ti. Side-by-side images are in `test-results/a7f/shots2/*-comparison.jpg` and `test-results/a7f/closeups/*-cmp.jpg`. The traffic and pedestrians differ between captures because the simulation is live, but the player's Aster, the parked cars, the glass, the lamps, the sign text (WREN CORNER MARKET, LATCH & LEAD) and the lighting match on HIGH, MEDIUM, LOW and MINIMAL. Nothing pops, disappears or loses shadows in these shots. I did not capture a damaged car beside a pristine one in this pass; the unit test and the smokes cover the restore.

### A7f verification

- `npm test`: 592 of 592 passed, including the merged-glass, mirrored-part and lamp-housing cases ([log](../test-results/a7f/unit-final.log)). `npm run build` passes with a zero-difference sync ([log](../test-results/a7f/build-final.log)).
- Against the candidate build, on the hardware GPU: `vehicle-damage-smoke`, `vehicle-crash-smoke` (side, head-on, traffic, pursuit, bump) and `crime-smoke` passed ([log](../test-results/a7f/checks2.log)).
- The 300 s MEDIUM city loop at seed 1704 passed on the control and on a second candidate run. The first candidate run failed only the soft `dispatch-timeout` rule (one incident, threshold 4 per agent-hour) with every hard rule clean, which is simulation timing and not rendering. I did not find a cause beyond that.
- Not run: `opencity-smoke` (the GPU smoke), whose `wall-exit` step belongs to the carjack-verification lane.

### A7f left

The remaining HIGH draws are the 37 city-tile instances, 67 vehicle batches (one per model, material and LOD variant), the near pedestrians' skinned rigs (about 10 meshes per person), the activity props and marker rings. Skipping the tongue and teeth meshes beyond a few metres would save about five draws per three near people. Batching transparent panes across cars, or one atlas per model for the vehicle lamps, would need a sort fix for blended draws and was left out.

## A7g · Uncapped frame spikes after B7

B7 reported an uncapped p99 of 297/237 ms on HIGH and 494/220 ms on MEDIUM at 0★/5★. These were real stalls, not artefacts of the fixture. Every one was ANGLE (D3D11, `KHR_parallel_shader_compile`) blocking the main thread inside a draw. The draw either waited on a program link (`GetProgramiv` → `MainLinkLoadEvent::wait` → `D3DCompile`, 150–470 ms each) or uploaded a whole car's buffers in one frame. The stalls were attributed with a per-frame profiler (`scripts/a7g-hitch.mjs`, `scripts/a7g-attribute.mjs`: the renderer's info deltas and the new program names per long interval), Chrome traces (`scripts/a7g-trace-scan.mjs`) and program-key diffs (`scripts/a7g-program-diff.mjs`) against three r170's `cacheKey` layout.

### Spike classes and fixes

1. **The activation warm-up drew programs that were not ready, and in the wrong variant.** The staged draw went into an ordinary render target, so three picked the linear, untone-mapped program, a second variant per material that nothing had compiled. The warm-up target is now flagged as an output target, as WebXR does, so it uses the canvas programs. Every actor waits for `compileAsync` before it is drawn; gore and smoke only compile (`src/game/activation.js`).
2. **The light count changed in play.** Every change in the number of lights relinks every lit program in the same frame. The helicopter spotlight was added and removed at 5★; city point lights toggled `visible`; the sun's `castShadow` flipped at dusk and dawn; and at night the vehicle headlight spots went from 1 to 5 on HIGH as cars came close (1.4–3 s at dusk). Each light now exists for the whole tier and is switched off by its intensity alone: `beams.setQuality(tier)` (4 spots on HIGH, 2 on MEDIUM, none below), `police-air` and `police-response` persistent spots, city lights by tier, and the sun shadow by tier.
3. **The first crash made new damage variants.** Cracked lenses and unnamed glass, cracked glass with the scratch skin, and mirrored panes (`flipSided`) each linked at the first impact. The warm-up now cracks every glass mesh that `classifyMesh` finds, on whole-car clones with and without the scratch skin, in place so the mirrored panes keep their sign (`crackGlass` in `src/game/vehicles/visuals.js`).
4. **The first knocked-over loose prop** used a non-instanced variant with vertex colours. `props.warmRoots` now adds one loose bin and the water-jet points.
5. **Whole-car uploads.** One staged draw of a car (about a hundred geometries, up to eight textures) held the main thread for 75–130 ms. The warm-up now uploads textures and meshes in slices of about 8 ms (`drawSliced`) and skips geometry an earlier root has already uploaded.
6. **The race with the warm-up.** A car that appeared before the warm-up reached its model linked its programs and uploaded its buffers in one frame (0.3–0.6 s, 4★ police on HIGH). Before the first car of each model file and wheel variant is shown, `load()` now waits for `prepareRoot`: `compileAsync` of the car and of its batched instances, then a sliced upload. A late car appears a few frames later, without a stall.

### Results (uncapped, D3D11 RTX 3080 Ti, real keys, 5 control and 5 candidate runs per row)

The control is master `8b7f2f2`. The candidate is the same tree with the changes above (build `dist-cand10`). The B7 rows use the B7 fixture (0★, 4★ and 5★, about 10 s each). The long drive is a night drive in rain across districts by highway (about 100 s per run). Source: `test-results/a7g/bench/` (per-run JSON and screenshots). The p95 and p99 columns are medians over the runs. Worst is the worst frame in any run. The last column is the total number of frames over 100 ms in all five runs.

| Tier | Scenario | Control p95 / p99 ms | Candidate p95 / p99 ms | Control worst ms | Candidate worst ms | Control frames >100 ms | Candidate frames >100 ms |
|---|---|---:|---:|---:|---:|---:|---:|
| HIGH | B7 0★ | 11.8 / 127.0 | 17.2 / 43.1 | 749 | 104 | 38 | 1 |
| HIGH | B7 4★ | 12.6 / 19.5 | 12.5 / 16.5 | 388 | 65 | 7 | 0 |
| HIGH | B7 5★ | 12.3 / 32.6 | 12.0 / 15.3 | 940 | 88 | 25 | 0 |
| HIGH | night/rain drive | 7.7 / 10.4 | 9.7 / 12.9 | 1356 | 719 | 91 | 2 |
| MEDIUM | B7 0★ | 12.0 / 28.6 | 10.4 / 20.9 | 408 | 66 | 37 | 0 |
| MEDIUM | B7 4★ | 9.2 / 12.2 | 9.7 / 12.5 | 291 | 43 | 3 | 0 |
| MEDIUM | B7 5★ | 8.7 / 16.1 | 8.4 / 11.9 | 884 | 46 | 34 | 0 |
| MEDIUM | night/rain drive | 5.2 / 6.8 | 6.1 / 8.4 | 1808 | 80 | 63 | 0 |

Frames over 100 ms went from 298 to 3 across the 40 runs per build. The B7 p99 at 0★/5★ is now 43/15 ms on HIGH and 21/12 ms on MEDIUM.

What it costs:

- **The persistent lights cost GPU time.** Lights that used to be removed are now drawn at zero intensity, so every lit fragment loops over them. Long-drive MEDIUM GPU p50 rose from 1.4–1.7 to 2.0–2.1 ms, and B7 HIGH 5★ GPU time from 5.2–6.4 to 5.9–7.5 ms. Frame time stays CPU-bound, but the long-drive p95 is 1–2 ms higher at the median, and so is the HIGH 0★ p95. The HIGH 0★ p95 is higher partly because the warm-up still runs inside that capture.
- **Activation takes longer.** The warm-up finishes about 1–3 s later, because uploads are sliced and more variants are staged. In the B7 4★/5★ runs it ends 0.4–1.9 s into the capture; the control ended at or just before its start. On the long drive it ends 7.8–9.5 s in on HIGH and 5.0–6.3 s on MEDIUM; the control ended at 5.7–8.1 s. The game is playable meanwhile, and a car that appears early waits for `prepareRoot`.
- The candidate creates 143 programs on the long drive where the control ended with 324–331. The control linked those extra variants during play.

The screenshots (`test-results/a7g/bench/*/*.png`) match the control: headlight pools on the wet road at night, street lights, the 5★ helicopter and the crashed Aster's broken glass. The traffic differs, because the simulation is live.

### A7g verification

Commit `3a11af4` (the candidate tree). All runs used the hardware GPU (`OPENCITY_SMOKE_GPU=1`) and the shared build lock, one run at a time. Logs are in `test-results/a7g/regress/`.

- `npm test`: 255 of 255 passed. `npm run build` passed, and the sync made no changes.
- These passed against the candidate build: `opencity-smoke --scenarios-only`, `vehicle-damage-smoke`, `b7-police-smoke` (every tier: helicopter spotlight, spike strip, roadblock, swap, respray) and `b8-props-smoke`. The 300 s MEDIUM city loop with seed 1704 passed.
- `vehicle-crash-smoke` failed only the `bump` case (`dentedMeshes` 0, expected null). The control build `8b7f2f2` fails it the same way, so the failure was already there. Side, head-on, traffic and pursuit passed.
- `crime-smoke` passed every scenario except the staged PIT, which is intermittent on both builds. The candidate passed 1 of 3 runs: one run damaged other cars, and in one a damaged car had a damage visual with no dent. The control passed 2 of 3, and its failing run had the same damaged-other-cars symptom. The no-dent car already had its damage visual, so the candidate's model-load gate did not delay it.

### Left

- The staged PIT in `crime-smoke` and the crash-smoke `bump` expectation need their own fix (above).
- One HIGH long run of ten had a 719 ms frame at 1.3 s, while activation was still running (`Leather` and `Paint` programs linked in-frame). A car or variant reached the screen before both the warm-up and the load gate. It did not happen again in 9 further runs, and the trace did not identify the variant.
- Single 100–210 ms frames during the first seconds of activation: a few on the long drive, and the one in the HIGH 0★ run. They have no program or upload delta; they are main-thread time outside the frame sections (warm-up slices and asset decode).
- To cut the GPU cost of the persistent lights, the spots could be culled to a fixed light count with a shader-side mask instead of intensity 0.

## A7h · Warm-up stalls behind the loading screen

### Where the early 100–210 ms frames came from

A7g left two things: one 719 ms frame and a few 100–210 ms frames early in a session. The second kind was the activation warm-up itself. `perf.js` measures frame time as the difference between `requestAnimationFrame` timestamps, which lags a stall that sits between two callbacks. The A7h tools therefore also record the gap between the *starts* of consecutive frame callbacks (`startGapMs` in `scripts/a7g-hitch.mjs`) and a CPU profile of the run (`--cpu-profile`, read with `scripts/a7h-busy.mjs`, `a7h-chain.mjs` and `a7h-gaps.mjs`). A baseline profile of the first 10 s showed main-thread tasks of 50–150 ms outside the frame sections, all in `warmActivation`:

- **First-use program waits in the `drawSliced` chunks** (50–150 ms each, about 400 ms in total per activation). three's `onFirstUse` calls `getProgramInfoLog`, which on ANGLE D3D11 blocks until the program is really linked, even after `compileAsync` reported it ready (`KHR_parallel_shader_compile`). Turning `checkShaderErrors` off only moves the wait to `useProgram` and the first draw, so that change was tried and dropped.
- **Vehicle batch baking**: `vehicle-batches` `template()` and `warm()` merge the geometry on the CPU, 25–50 ms per model and LOD variant.
- **One 55 ms `texSubImage2D`** upload.
- About 170 ms of `compileAsync` JavaScript in all.

None of these ran inside a frame callback, so none of them showed in the A7g frame histogram, but a player who started moving in the first seconds felt them as hitches.

### The 719 ms frame

It was one run of ten on HIGH in A7g. Its two programs, `Leather` and `Paint`, exist only in the car models (`aster_sedan`, `halden_suv`, `vireo_coupe` and their LODs; checked in the GLBs). So a car variant was first linked in a live frame, before the warm-up reached it and in spite of the load gate. The class of cause is the same as above, a first-draw ANGLE wait, but the exact path was not reproduced: the 24 candidate and 24 control runs of the protocol below did not show it again. With the gate (below) a player cannot reach the street before the warm-up has finished.

### Fix

The warm-up moves behind the loading screen. The entry button reads "Preparing graphics…" and stays disabled until `warmActivation` resolves, with a 90 s cap after which it opens anyway and the warm-up carries on in the background as before. While gated, the warm-up uses a faster pace (`PACE.gated` in `src/game/activation.js`: 30 ms slices, 2 ms pauses, 24 pending compiles, instead of 8 ms, 16 ms and 6) because nothing is being played. `?activationGate=off` restores the old behaviour; test pages keep the immediate button unless `?activationGate=on` (`a7g-hitch.mjs --gate`).

The gate does not change what is drawn. It changes when the player may start.

### Results (uncapped, D3D11 RTX 3080 Ti, real keys, control = master `bb25ef8` (build `dist-base`), candidate = `bb25ef8` plus the A7h changes of `1a3a411` (build `dist-cand`))

The protocol was shortened: **three alternating repetitions instead of five** (24 runs per build: HIGH and MEDIUM × B7 0★/4★/5★ and the night/rain long drive). A repetition took about an hour because the GPU lock was shared with six or more other agents, and the rest would have kept it from them for hours. Raw per-run output is in `test-results/a7h/bench/{base,cand}`; `node scripts/a7h-report.mjs <base dir> <cand dir>` prints the tables.

The machine was loaded by other agents in some runs, which shows in the number of frames drawn in a fixed time (`n`). The long drive normally draws 8300–14300 frames; three long runs drew 3084–4996 (control HIGH r1, candidate HIGH r1 and r3), with p95 at 29–38 ms. Those are counted in the first rows below and left out of the second pair.

| Rows | Build | Runs | Frames >100 ms | Frames >50 ms | Worst frame ms | Start gaps >100 ms | Start gaps >50 ms |
|---|---|---:|---:|---:|---:|---:|---:|
| all runs | control | 24 | 35 | 261 | 500 | 34 | 213 |
| all runs | candidate | 24 | 14 | 117 | 357 | 14 | 91 |
| without the 3 loaded long runs | control | 23 | 32 | 220 | 500 | | |
| without the 3 loaded long runs | candidate | 22 | 3 | 68 | 190 | | |

By row (all runs, three per cell):

| Tier | Scenario | Control >100 / >50 / worst | Candidate >100 / >50 / worst |
|---|---|---|---|
| HIGH | B7 0★ | 9 / 40 / 288 | 0 / 11 / 79 |
| HIGH | B7 4★ | 2 / 38 / 149 | 0 / 19 / 88 |
| HIGH | B7 5★ | 2 / 33 / 148 | 1 / 30 / 178 |
| HIGH | night/rain drive | 8 / 63 / 224 | 11 / 49 / 357 (one loaded run, see above) |
| MEDIUM | B7 0★ | 5 / 33 / 198 | 1 / 4 / 187 |
| MEDIUM | B7 4★ | 0 / 11 / 84 | 0 / 0 / 35 |
| MEDIUM | B7 5★ | 2 / 12 / 140 | 0 / 3 / 56 |
| MEDIUM | night/rain drive | 7 / 31 / 500 | 1 / 1 / 190 |

Notes on reading this:

- The control numbers are much worse than the A7g ones (3 frames over 100 ms in 40 runs). The control here is the A7g tree plus other agents' later commits, run on a machine that was often busy, so the absolute counts say more about the machine than about the code. The candidate-against-control comparison ran alternately, minutes apart.
- In every candidate run the warm-up had finished before the capture started (4.9–8.4 s before it). In the control runs it ended between 0 and 12.5 s into the capture (median about 4 s), which is where its stalls landed.
- Programs created during a capture were recorded only in the runs started with `--program-keys` (the benchmark runs did not). In those, the three quiet candidate drives (`prof-resid`) created none, the 40 s-cap run described below created five car programs, and the second run of the 40 s-cap build created a single points-material program.
- Three further profiled candidate long drives made while the machine was quiet (`prof-resid/z1..z3`, HIGH, 7500–12600 frames each) had 0, 0 and 1 frames over 50 ms, a worst frame of 35.5, 33.5 and 50.4 ms and no start gap over 37 ms.
- The remaining candidate frames over 100 ms (a 173 ms callback at 7 s in HIGH B7 5★, 202 ms and 215 ms gaps in the HIGH and MEDIUM first-repetition long drives, the cluster in the loaded HIGH r3 run) created no programs. They were not attributed to code: with a profile attached the same scenario was clean, and the loaded run drew half the usual frames. They may be other processes on the machine.

What it costs:

- **The entry button waits for the warm-up.** On this machine it enabled 11–63 s after the world was ready (median about 29 s; 11–18 s in the quietest B7 4★/5★ runs, about 30 s with the CPU profiler attached; control: 0–2 s). The activation used to run during play, finishing 3–12 s into the drive; the same work now happens before the first click, and at a faster pace. It is the price of no hitch in the first seconds; a slow machine can shorten it with `?activationGate=off`.
- **A first gated attempt with a 40 s cap was too short for a loaded machine.** The button opened with the warm-up unfinished, car programs (`Leather`, `Rubber_Tire`) linked in play and a 543 ms frame followed. The cap is now 90 s.

### Verification

- `npm run build` passed. `node --test`: 2258 of 2258 passed in the shared checkout (a worktree at `bb25ef8` showed three failures in `tests/scratches.test.js`; this change does not touch that file).
- Screenshots (`scripts/a7h-shots.mjs`, `scripts/a7h-imgdiff.py`, `test-results/a7h/shots`): plaza and drive views on HIGH, MEDIUM, LOW and MINIMAL, control against candidate. Shading, materials, lighting and HUD are identical. What differs is live traffic and pedestrians (a truck appears at the end of the plaza street in one pair, the walker and the traffic cars move) and about 0.3 m of camera position in the drive shots. Plaza pixel differences over 8/255: HIGH 7.4%, MEDIUM 5.6%, LOW 0.6%, MINIMAL 0.35%; the drive shots differ by 3–28% from moving traffic and a camera that is 0.3 m apart.
- GPU runs (`OPENCITY_SMOKE_GPU=1`, shared lock, one at a time, at most 15 minutes per hold) are the benchmark and screenshot runs above; the existing GPU smokes were not rerun, because the change touches only the order of start-up work and the entry button.

### Left

- The 719 ms frame is explained only as a class (a first-draw ANGLE wait for a car variant). It has not recurred.
- Frames over 100 ms still appear on a loaded machine (about 3 in 22 runs once the loaded runs are set aside). They created no programs and were not attributed.
- Two more repetitions of the protocol (five were asked for).
- The gate wait: slicing `template()` baking and the 55 ms upload further would shorten it.
