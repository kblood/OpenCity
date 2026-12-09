# OpenCity GPU benchmark

rtx5090-runner · 2026-12-09T08:47:21.743Z · win32 10.0.26300

Build commit `unavailable` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 5 s warm-up · 20 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

Measured the existing dist. Bundle hashes are in the JSON report.

## ANGLE d3d11

Chrome/158.0.8127.109 · ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.16.2147

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 148.71 | 5.50 / 14.10 / 18.50 / 68.70 | 11 / 10 | 13.80 | 2.35 / 4.61 / 5.88 (2976) | 0.57 (39) | 348 / 823932 |
| high | drive | 156.50 | 5.30 / 13.60 / 21.50 / 75.20 | 19 / 10 (15 / 10 away from fixture jumps) | 13.10 | 2.34 / 5.08 / 7.11 (3134) | 0.59 (64) | 420 / 1307190 |
| minimal | walk | 542.17 | 1.60 / 3.30 / 4.90 / 91.20 | 5 / 5 | 3.10 | 0.46 / 0.92 / 1.34 (10850) | — (0) | 129 / 288608 |
| minimal | drive | 336.58 | 2.50 / 6.50 / 8.80 / 100.90 | 8 / 5 | 5.70 | 1.13 / 2.52 / 3.66 (6738) | — (0) | 251 / 802497 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 0.20 | 0.90 | 0.20 | 0.30 | 0.00 | 1.90 | 0.20 | 0.20 | 0.00 | 0.00 | 0.00 | 9.50 |
| high | drive | 0.20 | 1.80 | 0.20 | 0.30 | 0.00 | 0.80 | 0.20 | 0.30 | 0.00 | 0.00 | 0.00 | 9.40 |
| minimal | walk | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 0.10 | 0.20 | 0.10 | 0.00 | 0.00 | 0.00 | 2.00 |
| minimal | drive | 0.10 | 0.60 | 0.00 | 0.00 | 0.00 | 0.40 | 0.10 | 0.10 | 0.00 | 0.00 | 0.00 | 4.20 |
