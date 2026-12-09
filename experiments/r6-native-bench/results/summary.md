| Target | Runs | FPS | Sim ms (mean) | Render submit ms (mean) | Main thread ms (p95) | GPU ms (timer p50) | GPU util % | CPU ms/frame, all processes | % of machine (16 threads) | Working set MB | Private MB | Launch → first frame ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| chrome-headed | 3 | 59.9 (59.4–59.9) | 1.05 (1.04–1.18) | 2.50 (2.47–2.98) | 4.70 (4.70–7.00) | 4.43 (4.41–4.43) | 22 (22–22) | 11.7 (11.5–12.5) | 4.4 (4.3–4.6) | 433 (430–435) | 320 (317–325) | 860 (791–881) |
| electron | 3 | 60.0 (60.0–60.0) | 1.20 (1.19–1.25) | 2.65 (2.65–2.84) | 4.80 (4.70–5.80) | 15.57 (15.51–15.58) | 16 (16–17) | 11.2 (11.2–11.8) | 4.2 (4.2–4.4) | 347 (345–348) | 252 (251–255) | 500 (494–507) |
| native-dx12 | 3 | 60.0 (60.0–60.0) | 0.37 (0.35–0.38) | 1.24 (1.16–1.24) | 2.10 (1.86–2.25) | 0.69 (0.69–0.78) | 13 (13–13) | 2.0 (1.8–2.0) | 0.7 (0.7–0.7) | 217 (217–217) | 392 (391–392) | 1184 (1180–1196) |
| native-vulkan | 3 | 60.0 (60.0–60.0) | 0.35 (0.33–0.36) | 0.46 (0.43–0.48) | 1.24 (0.97–1.31) | 1.97 (1.97–2.09) | 25 (25–26) | 1.4 (1.3–1.4) | 0.5 (0.5–0.5) | 188 (188–188) | 431 (430–431) | 536 (504–572) |
| wasm-webgl | 3 | 59.8 (59.6–60.0) | 0.72 (0.65–0.74) | 1.02 (0.88–1.08) | 2.40 (2.00–2.80) | — | 23 (23–23) | 8.6 (7.8–8.7) | 3.2 (2.9–3.2) | 408 (404–409) | 305 (295–309) | 797 (761–819) |
| wasm-webgpu | 3 | 60.0 (59.9–60.0) | 0.68 (0.63–0.70) | 0.36 (0.34–0.38) | 1.40 (1.20–1.50) | 0.49 (0.49–2.16) | 20 (19–31) | 5.0 (4.7–5.0) | 1.9 (1.7–1.9) | 486 (481–487) | 370 (363–375) | 959 (919–983) |
| chrome-headed-pptr | 3 | 59.6 (57.1–60.0) | 1.11 (1.07–1.34) | 2.77 (2.69–3.41) | 5.10 (4.80–8.30) | 12.90 (12.42–12.99) | 17 (17–17) | 12.2 (11.8–14.3) | 4.5 (4.4–5.1) | 441 (437–443) | 330 (325–333) | 968 (960–973) |
| chrome-headless | 3 | 59.9 (59.9–59.9) | 1.03 (1.02–1.10) | 2.56 (2.50–2.79) | 4.60 (4.50–5.40) | 12.34 (12.33–12.86) | 12 (12–12) | 11.4 (11.4–12.1) | 4.3 (4.3–4.5) | 436 (436–438) | 320 (317–320) | 985 (967–1004) |
| chrome-headless-poll | 3 | 59.7 (59.0–59.9) | 1.12 (1.06–1.18) | 2.92 (2.59–3.05) | 5.90 (4.70–6.00) | 12.19 (12.16–13.11) | 12 (12–12) | 13.1 (11.9–13.2) | 4.8 (4.5–4.9) | 453 (447–455) | 330 (323–337) | 967 (941–1005) |
| chrome-headless-uncapped | 3 | 259.4 (254.6–276.2) | 0.32 (0.28–0.34) | 3.21 (3.05–3.27) | 5.50 (4.90–5.90) | 3.01 (3.00–3.03) | 25 (25–26) | 13.1 (13.1–13.4) | 21.3 (21.3–22.5) | 477 (475–502) | 359 (356–369) | 990 (977–1045) |
| chrome-headless-swiftshader | 3 | 7.3 (7.1–7.3) | 3.98 (3.80–4.04) | 4.08 (3.84–4.22) | 9.70 (9.60–10.60) | 125.16 (123.69–125.52) | 0 (0–1) | 520.1 (514.2–520.4) | 23.6 (23.2–23.7) | 527 (519–527) | 490 (483–494) | 1098 (897–1810) |

| Target | Harness (node) CPU ms per s | Processes in tree | Affinity masks seen | Renderer |
|---|---|---|---|---|
| chrome-headed | 0.5 (0.3–0.8) | 7 (7–7) | 0xf000 | ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Ti (0x00002208) Direct3D11 vs_5_0 ps_5_0, D3D11) |
| electron | 1.1 (0.3–1.6) | 4 (4–4) | 0xf000 | ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Ti (0x00002208) Direct3D11 vs_5_0 ps_5_0, D3D11) |
| native-dx12 | 1.1 (0.0–1.9) | 1 (1–1) | 0xf000 | NVIDIA GeForce RTX 3080 Ti (Dx12, driver 32.0.15.8180 ) |
| native-vulkan | 0.8 (0.3–1.1) | 1 (1–1) | 0xf000 | NVIDIA GeForce RTX 3080 Ti (Vulkan, driver NVIDIA 581.80) |
| wasm-webgl | 1.4 (0.6–1.4) | 7 (7–7) | 0xf000 | ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Ti (0x00002208) Direct3D11 vs_5_0 ps_5_0, D3D11) (Gl, driver  WebGL 2.0 (OpenGL ES 3.0 Chromium)) |
| wasm-webgpu | 0.3 (0.3–2.2) | 7 (7–7) | 0xf000 |  (BrowserWebGpu, driver  ) |
| chrome-headed-pptr | 1.1 (0.8–3.0) | 7 (7–7) | 0xf000 | ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Ti (0x00002208) Direct3D11 vs_5_0 ps_5_0, D3D11) |
| chrome-headless | 0.3 (0.3–0.5) | 7 (7–7) | 0xf000 | ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Ti (0x00002208) Direct3D11 vs_5_0 ps_5_0, D3D11) |
| chrome-headless-poll | 12.3 (11.8–15.0) | 7 (7–7) | 0xf000 | ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Ti (0x00002208) Direct3D11 vs_5_0 ps_5_0, D3D11) |
| chrome-headless-uncapped | 3.0 (2.7–3.6) | 8 (8–11) | 0xf000 | ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Ti (0x00002208) Direct3D11 vs_5_0 ps_5_0, D3D11) |
| chrome-headless-swiftshader | 1.7 (0.4–3.1) | 7 (7–7) | 0xf000 | ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) |

| Target | CPU ms/frame by process type, median (min–max) |
|---|---|
| chrome-headed | gpu-process 7.05 (6.99–7.40); renderer 4.42 (4.32–4.82); main 0.25 (0.22–0.25) |
| electron | gpu-process 6.67 (6.53–6.92); renderer 4.61 (4.54–4.89) |
| native-dx12 | main 1.97 (1.85–1.98) |
| native-vulkan | main 1.36 (1.26–1.40) |
| wasm-webgl | gpu-process 5.96 (5.57–6.05); renderer 2.54 (2.18–2.62) |
| wasm-webgpu | gpu-process 3.05 (2.86–3.14); renderer 1.84 (1.75–1.88) |
| chrome-headed-pptr | gpu-process 7.29 (7.03–8.35); renderer 4.69 (4.59–5.65); main 0.18 (0.17–0.25) |
| chrome-headless | gpu-process 6.92 (6.86–7.26); renderer 4.36 (4.24–4.67); main 0.14 (0.11–0.22) |
| chrome-headless-poll | gpu-process 7.53 (7.00–7.68); renderer 4.99 (4.52–5.09); main 0.50 (0.39–0.52) |
| chrome-headless-uncapped | gpu-process 9.23 (9.19–9.37); renderer 3.85 (3.77–3.92); main 0.06 (0.05–0.08) |
| chrome-headless-swiftshader | gpu-process 509.91 (504.30–510.22); renderer 9.73 (9.68–9.79); main 0.31 (0.25–0.31); utility:network.mojom.NetworkService 0.06 (0.00–0.12) |
