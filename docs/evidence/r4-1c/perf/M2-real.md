# OpenCity GPU benchmark

rtx5090-runner · 2026-12-09T08:56:26.567Z · win32 10.0.26300

Build commit `unavailable` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 5 s warm-up · 20 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

Measured the existing dist. Bundle hashes are in the JSON report.

## ANGLE d3d11

Chrome/158.0.8127.109 · ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.16.2147

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 221.77 | 4.00 / 8.80 / 13.30 / 56.50 | 2 / 1 | 8.30 | 1.83 / 3.17 / 4.69 (4439) | 0.96 (7) | 218 / 1358156 |
| high | drive | 285.13 | 3.00 / 7.20 / 10.80 / 59.80 | 1 / 1 | 6.60 | 0.94 / 1.97 / 2.93 (5709) | 0.88 (40) | 151 / 1046248 |
| minimal | walk | 305.83 | 2.90 / 6.80 / 9.40 / 14.00 | 0 / 0 | 6.40 | 0.95 / 2.13 / 3.02 (6119) | — (0) | 167 / 876744 |
| minimal | drive | 506.71 | 1.60 / 3.90 / 6.40 / 57.40 | 4 / 4 | 3.60 | 0.28 / 0.78 / 1.31 (10142) | — (0) | 77 / 551185 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 0.30 | 0.50 | 0.20 | 0.10 | 0.00 | 0.70 | 0.20 | 0.20 | 0.00 | 0.00 | 0.00 | 5.80 |
| high | drive | 0.30 | 0.80 | 0.10 | 0.10 | 0.00 | 0.50 | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 4.20 |
| minimal | walk | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 0.80 | 0.20 | 0.10 | 0.00 | 0.00 | 0.00 | 4.70 |
| minimal | drive | 0.10 | 0.40 | 0.00 | 0.00 | 0.00 | 0.60 | 0.10 | 0.00 | 0.00 | 0.00 | 0.00 | 2.30 |
