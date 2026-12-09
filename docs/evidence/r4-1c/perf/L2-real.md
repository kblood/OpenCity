# OpenCity GPU benchmark

rtx5090-runner · 2026-12-09T09:02:38.618Z · win32 10.0.26300

Build commit `unavailable` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 5 s warm-up · 20 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

Measured the existing dist. Bundle hashes are in the JSON report.

## ANGLE d3d11

Chrome/158.0.8127.109 · ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.16.2147

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 209.80 | 4.20 / 9.00 / 14.10 / 60.40 | 2 / 2 | 8.50 | 1.93 / 3.52 / 5.28 (4199) | 0.87 (7) | 225 / 1368720 |
| high | drive | 318.38 | 2.60 / 6.90 / 10.20 / 63.90 | 2 / 1 (0 / 0 away from fixture jumps) | 6.30 | 0.79 / 1.88 / 2.95 (6375) | 0.98 (40) | 122 / 1025761 |
| minimal | walk | 323.56 | 2.80 / 6.10 / 9.10 / 20.30 | 0 / 0 | 5.80 | 0.91 / 1.99 / 2.91 (6475) | — (0) | 165 / 876732 |
| minimal | drive | 501.89 | 1.70 / 3.90 / 6.50 / 71.80 | 5 / 5 (4 / 4 away from fixture jumps) | 3.50 | 0.29 / 0.77 / 1.30 (10046) | — (0) | 77 / 551179 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 0.30 | 0.60 | 0.20 | 0.10 | 0.00 | 0.70 | 0.20 | 0.20 | 0.00 | 0.00 | 0.00 | 5.80 |
| high | drive | 0.10 | 0.80 | 0.10 | 0.10 | 0.00 | 0.50 | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 4.40 |
| minimal | walk | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 0.80 | 0.20 | 0.10 | 0.00 | 0.00 | 0.00 | 4.10 |
| minimal | drive | 0.10 | 0.30 | 0.00 | 0.00 | 0.00 | 0.60 | 0.10 | 0.00 | 0.00 | 0.00 | 0.00 | 2.20 |
