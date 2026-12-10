# OpenCity GPU benchmark

DESKTOP-4CE4B1R · 2026-12-10T02:27:06.898Z · win32 10.0.19045

Build commit `9027bbecf3ae7ed8aded1424815dd199b3936a8d` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 5 s warm-up · 30 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

## ANGLE d3d11

Chrome/158.0.8127.108 · ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Ti (0x00002208) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.15.8180

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| medium | drive | 45.49 | 20.50 / 35.00 / 54.50 / 79.00 | 318 / 136 (303 / 124 away from fixture jumps) | 30.60 | 12.14 / 17.22 / 30.99 (1364) | 1.11 (108) | 395 / 948806 |
| medium | lineup | 78.33 | 12.30 / 15.60 / 17.50 / 35.00 | 12 / 5 | 15.20 | 8.81 / 10.87 / 12.29 (2347) | 1.30 (5) | 343 / 1151966 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| medium | drive | 0.80 | 6.50 | 0.80 | 0.70 | 0.00 | 1.60 | 0.20 | 0.60 | 0.00 | 0.10 | 0.00 | 18.70 |
| medium | lineup | 0.00 | 0.20 | 0.00 | 0.00 | 0.00 | 0.30 | 0.10 | 0.00 | 0.00 | 0.00 | 0.00 | 13.20 |
