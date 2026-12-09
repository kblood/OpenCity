# OpenCity GPU benchmark

rtx5090-runner · 2026-12-09T07:46:37.493Z · win32 10.0.26300

Build commit `unavailable` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 5 s warm-up · 20 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

Measured the existing dist. Bundle hashes are in the JSON report.

## ANGLE d3d11

Chrome/158.0.8127.109 · ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.16.2147

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 202.35 | 4.30 / 9.40 / 13.90 / 56.90 | 5 / 2 | 8.90 | 2.06 / 3.57 / 5.04 (4048) | 1.23 (7) | 232 / 1419678 |
| high | drive | 272.87 | 3.10 / 7.90 / 11.40 / 42.40 | 2 / 1 (1 / 1 away from fixture jumps) | 7.20 | 0.98 / 2.06 / 3.20 (5458) | 0.90 (39) | 153 / 1044002 |
| minimal | walk | 306.65 | 2.80 / 6.70 / 9.80 / 22.80 | 0 / 0 | 6.40 | 0.96 / 2.14 / 3.03 (6137) | — (0) | 165 / 876732 |
| minimal | drive | 482.45 | 1.70 / 4.40 / 6.80 / 72.30 | 4 / 4 (3 / 3 away from fixture jumps) | 4.00 | 0.29 / 0.87 / 1.48 (9659) | — (0) | 77 / 551183 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 0.30 | 0.60 | 0.20 | 0.10 | 0.00 | 0.70 | 0.20 | 0.20 | 0.00 | 0.00 | 0.00 | 6.20 |
| high | drive | 0.30 | 1.00 | 0.10 | 0.10 | 0.00 | 0.50 | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 4.70 |
| minimal | walk | 0.10 | 0.20 | 0.00 | 0.00 | 0.00 | 0.90 | 0.20 | 0.10 | 0.00 | 0.00 | 0.00 | 4.60 |
| minimal | drive | 0.10 | 0.40 | 0.00 | 0.00 | 0.00 | 0.60 | 0.10 | 0.00 | 0.00 | 0.00 | 0.00 | 2.60 |
