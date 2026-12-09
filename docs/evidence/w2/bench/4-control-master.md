# OpenCity GPU benchmark

DESKTOP-N09QOSU · 2026-12-05T17:54:35.346Z · win32 10.0.26300

Build commit `unavailable` · 1280×800 CSS pixels · DPR 1

Seed 1704 · 2 s warm-up · 10 s capture · new headless

Chrome frame-rate limit and GPU vsync disabled.

Measured the existing dist. Bundle hashes are in the JSON report.

## ANGLE d3d11

Chrome/158.0.8127.108 · ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11) · driver 32.0.16.2147

| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 392.57 | 2.50 / 3.30 / 4.10 / 16.80 | 0 / 0 | 3.20 | 1.18 / 1.83 / 2.07 (3927) | 0.88 (99) | 226 / 506715 |
| high | firefight | 365.14 | 2.70 / 3.60 / 4.30 / 11.20 | 0 / 0 | 3.40 | 0.89 / 1.42 / 1.72 (3652) | 0.80 (2) | 216 / 400610 |
| medium | walk | 656.72 | 1.50 / 2.10 / 2.40 / 14.30 | 0 / 0 | 2.00 | 0.62 / 1.03 / 1.22 (6578) | 0.37 (136) | 135 / 309479 |
| medium | firefight | 401.09 | 2.40 / 3.20 / 4.00 / 9.70 | 0 / 0 | 3.10 | 0.77 / 1.21 / 1.55 (4014) | 0.66 (2) | 233 / 408429 |

CPU p95 per rendered frame in milliseconds.

| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| high | walk | 0.20 | 0.40 | 0.10 | 0.10 | 0.00 | 0.60 | 0.20 | 0.20 | 0.00 | 0.00 | 0.00 | 2.10 |
| high | firefight | 0.20 | 0.40 | 0.10 | 0.10 | 0.00 | 0.30 | 0.30 | 0.20 | 0.00 | 0.00 | 0.00 | 2.20 |
| medium | walk | 0.10 | 0.30 | 0.00 | 0.00 | 0.00 | 0.30 | 0.20 | 0.10 | 0.00 | 0.00 | 0.00 | 1.30 |
| medium | firefight | 0.20 | 0.30 | 0.00 | 0.00 | 0.00 | 0.40 | 0.30 | 0.20 | 0.00 | 0.00 | 0.00 | 1.90 |
