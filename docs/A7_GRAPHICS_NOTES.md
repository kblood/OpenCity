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
