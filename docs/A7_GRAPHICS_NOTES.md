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
