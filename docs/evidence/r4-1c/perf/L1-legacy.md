# OpenCity GPU benchmark

rtx5090-runner · 2026-12-09T07:43:38.576Z · win32 10.0.26300

Build commit `unavailable` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 5 s warm-up · 20 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

Measured the existing dist. Bundle hashes are in the JSON report.

## ANGLE d3d11

Chrome/158.0.8127.109 · ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.16.2147

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 156.08 | 5.30 / 13.40 / 17.20 / 76.30 | 11 / 7 | 13.10 | 2.36 / 4.57 / 6.04 (3123) | 0.70 (67) | 349 / 801798 |
| high | drive | 156.92 | 5.40 / 12.70 / 20.30 / 67.20 | 17 / 8 (12 / 8 away from fixture jumps) | 11.90 | 2.50 / 4.85 / 7.80 (3142) | 0.74 (63) | 512 / 1320246 |
| minimal | walk | 550.84 | 1.60 / 3.20 / 5.00 / 93.20 | 5 / 5 | 2.90 | 0.46 / 0.86 / 1.34 (11021) | — (0) | 129 / 288432 |
| minimal | drive | 385.11 | 2.20 / 4.90 / 8.20 / 62.00 | 8 / 5 | 4.30 | 0.96 / 2.28 / 3.30 (7707) | — (0) | 185 / 784478 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 0.20 | 0.80 | 0.20 | 0.30 | 0.00 | 1.60 | 0.20 | 0.20 | 0.00 | 0.00 | 0.00 | 9.10 |
| high | drive | 0.20 | 1.90 | 0.20 | 0.30 | 0.00 | 0.50 | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 8.30 |
| minimal | walk | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 0.10 | 0.20 | 0.10 | 0.00 | 0.00 | 0.00 | 1.90 |
| minimal | drive | 0.10 | 0.50 | 0.00 | 0.00 | 0.00 | 0.30 | 0.10 | 0.10 | 0.00 | 0.00 | 0.00 | 3.00 |
