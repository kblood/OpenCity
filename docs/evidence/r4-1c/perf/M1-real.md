# OpenCity GPU benchmark

rtx5090-runner · 2026-12-09T08:50:19.775Z · win32 10.0.26300

Build commit `unavailable` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 5 s warm-up · 20 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

Measured the existing dist. Bundle hashes are in the JSON report.

## ANGLE d3d11

Chrome/158.0.8127.109 · ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.16.2147

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 220.82 | 4.00 / 8.10 / 13.30 / 58.60 | 1 / 1 | 7.60 | 1.82 / 3.30 / 4.50 (4417) | 0.86 (7) | 218 / 1355645 |
| high | drive | 300.91 | 2.90 / 6.80 / 10.20 / 60.30 | 1 / 1 | 6.20 | 0.90 / 1.79 / 2.70 (6023) | 0.78 (40) | 143 / 1046250 |
| minimal | walk | 318.10 | 2.70 / 6.80 / 9.40 / 16.90 | 0 / 0 | 6.40 | 0.89 / 2.11 / 2.94 (6367) | — (0) | 165 / 876746 |
| minimal | drive | 494.81 | 1.70 / 4.10 / 6.80 / 72.50 | 5 / 5 (4 / 4 away from fixture jumps) | 3.60 | 0.28 / 0.81 / 1.44 (9901) | — (0) | 77 / 551179 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 0.30 | 0.50 | 0.20 | 0.10 | 0.00 | 0.70 | 0.20 | 0.20 | 0.00 | 0.00 | 0.00 | 5.30 |
| high | drive | 0.20 | 0.80 | 0.10 | 0.10 | 0.00 | 0.50 | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 4.00 |
| minimal | walk | 0.10 | 0.30 | 0.00 | 0.00 | 0.00 | 0.80 | 0.20 | 0.10 | 0.00 | 0.00 | 0.00 | 4.60 |
| minimal | drive | 0.10 | 0.40 | 0.00 | 0.00 | 0.00 | 0.60 | 0.10 | 0.00 | 0.00 | 0.00 | 0.00 | 2.40 |
