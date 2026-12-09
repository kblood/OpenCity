# OpenCity GPU benchmark

rtx5090-runner · 2026-12-09T08:59:40.438Z · win32 10.0.26300

Build commit `unavailable` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 5 s warm-up · 20 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

Measured the existing dist. Bundle hashes are in the JSON report.

## ANGLE d3d11

Chrome/158.0.8127.109 · ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.16.2147

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 150.40 | 5.50 / 13.10 / 17.40 / 75.50 | 10 / 8 | 12.50 | 2.29 / 4.34 / 5.88 (3009) | 0.52 (63) | 350 / 807002 |
| high | drive | 163.35 | 5.30 / 11.80 / 16.60 / 63.40 | 15 / 7 (11 / 6 away from fixture jumps) | 11.00 | 2.30 / 4.36 / 6.85 (3268) | 0.86 (63) | 425 / 1285748 |
| minimal | walk | 556.92 | 1.60 / 3.00 / 4.70 / 90.60 | 6 / 6 | 2.70 | 0.46 / 0.86 / 1.33 (11141) | — (0) | 129 / 288432 |
| minimal | drive | 355.43 | 2.40 / 5.10 / 8.70 / 59.30 | 8 / 6 | 4.50 | 1.09 / 2.28 / 3.45 (7114) | — (0) | 250 / 798285 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 0.20 | 0.80 | 0.20 | 0.30 | 0.00 | 2.10 | 0.20 | 0.20 | 0.00 | 0.00 | 0.00 | 8.60 |
| high | drive | 0.20 | 1.70 | 0.20 | 0.30 | 0.00 | 0.70 | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 7.40 |
| minimal | walk | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 0.10 | 0.20 | 0.10 | 0.00 | 0.00 | 0.00 | 1.80 |
| minimal | drive | 0.10 | 0.50 | 0.00 | 0.00 | 0.00 | 0.30 | 0.10 | 0.10 | 0.00 | 0.00 | 0.00 | 3.20 |
