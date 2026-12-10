# OpenCity GPU benchmark

DESKTOP-4CE4B1R · 2026-12-10T01:55:01.247Z · win32 10.0.19045

Build commit `0396ddc803cb945fdd5785d0bbc1813d2ab838bf` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 5 s warm-up · 30 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

## ANGLE d3d11

Chrome/158.0.8127.108 · ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Ti (0x00002208) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.15.8180

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| medium | drive | 40.49 | 23.40 / 32.50 / 55.40 / 103.00 | 374 / 55 (359 / 43 away from fixture jumps) | 30.30 | 13.52 / 19.80 / 23.49 (1211) | 1.17 (110) | 490 / 973585 |
| medium | lineup | 63.74 | 15.10 / 32.40 / 34.60 / 35.30 | 109 / 83 | 18.00 | 9.99 / 12.14 / 13.35 (1910) | 2.08 (5) | 411 / 1288784 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| medium | drive | 0.80 | 7.00 | 0.80 | 0.80 | 0.00 | 1.10 | 0.20 | 0.50 | 0.00 | 0.10 | 0.00 | 20.00 |
| medium | lineup | 0.00 | 0.20 | 0.00 | 0.00 | 0.00 | 0.20 | 0.10 | 0.00 | 0.00 | 0.00 | 0.00 | 16.00 |
