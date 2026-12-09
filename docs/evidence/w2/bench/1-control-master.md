# OpenCity GPU benchmark

DESKTOP-N09QOSU · 2026-12-05T17:22:49.942Z · win32 10.0.26300

Build commit `unavailable` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 2 s warm-up · 10 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

Measured the existing dist. Bundle hashes are in the JSON report.

## ANGLE d3d11

Chrome/158.0.8127.108 · ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.16.2147

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 388.99 | 2.50 / 3.40 / 4.10 / 6.50 | 0 / 0 | 3.30 | 1.19 / 1.86 / 2.13 (3894) | 0.87 (97) | 208 / 466183 |
| high | firefight | 358.35 | 2.70 / 3.70 / 4.40 / 10.40 | 0 / 0 | 3.60 | 0.92 / 1.46 / 1.84 (3584) | 0.74 (2) | 216 / 400620 |
| medium | walk | 683.85 | 1.50 / 2.00 / 2.40 / 4.90 | 0 / 0 | 1.90 | 0.56 / 0.93 / 1.16 (6840) | 0.92 (153) | 129 / 309479 |
| medium | firefight | 406.98 | 2.30 / 3.10 / 3.80 / 10.80 | 0 / 0 | 3.00 | 0.85 / 1.19 / 1.48 (4075) | 0.01 (2) | 229 / 415670 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 0.20 | 0.40 | 0.10 | 0.10 | 0.00 | 0.60 | 0.20 | 0.20 | 0.00 | 0.00 | 0.00 | 2.20 |
| high | firefight | 0.20 | 0.50 | 0.10 | 0.10 | 0.00 | 0.30 | 0.30 | 0.20 | 0.00 | 0.00 | 0.00 | 2.30 |
| medium | walk | 0.10 | 0.30 | 0.00 | 0.00 | 0.00 | 0.30 | 0.20 | 0.10 | 0.00 | 0.00 | 0.00 | 1.20 |
| medium | firefight | 0.20 | 0.30 | 0.00 | 0.00 | 0.00 | 0.40 | 0.30 | 0.20 | 0.00 | 0.00 | 0.00 | 1.80 |
