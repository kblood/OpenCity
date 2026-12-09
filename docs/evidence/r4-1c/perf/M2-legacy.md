# OpenCity GPU benchmark

rtx5090-runner · 2026-12-09T08:53:27.012Z · win32 10.0.26300

Build commit `unavailable` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 5 s warm-up · 20 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

Measured the existing dist. Bundle hashes are in the JSON report.

## ANGLE d3d11

Chrome/158.0.8127.109 · ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.16.2147

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 157.59 | 5.30 / 12.10 / 16.50 / 61.10 | 10 / 6 | 11.80 | 2.26 / 4.15 / 5.59 (3153) | 0.43 (96) | 348 / 814628 |
| high | drive | 156.75 | 5.50 / 12.10 / 17.20 / 59.00 | 9 / 6 (8 / 6 away from fixture jumps) | 11.20 | 2.28 / 4.53 / 6.76 (3140) | 0.67 (64) | 429 / 1310713 |
| minimal | walk | 563.15 | 1.50 / 3.10 / 4.90 / 109.40 | 5 / 5 | 2.80 | 0.46 / 0.87 / 1.34 (11269) | — (0) | 129 / 288896 |
| minimal | drive | 348.14 | 2.40 / 5.70 / 8.80 / 303.10 | 7 / 5 (6 / 5 away from fixture jumps) | 5.00 | 1.08 / 2.30 / 3.47 (6969) | — (0) | 251 / 784592 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 0.20 | 0.80 | 0.20 | 0.30 | 0.00 | 1.80 | 0.20 | 0.20 | 0.00 | 0.00 | 0.00 | 8.00 |
| high | drive | 0.20 | 1.70 | 0.20 | 0.30 | 0.00 | 1.00 | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 7.80 |
| minimal | walk | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 0.10 | 0.20 | 0.10 | 0.00 | 0.00 | 0.00 | 1.80 |
| minimal | drive | 0.10 | 0.50 | 0.00 | 0.00 | 0.00 | 0.30 | 0.10 | 0.10 | 0.00 | 0.00 | 0.00 | 3.70 |
