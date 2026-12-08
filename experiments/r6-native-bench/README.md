# R6: browser vs Electron vs native Rust

One small OpenCity-shaped workload, built four ways with the same seed, so the cost of the browser can be measured
instead of argued. Findings: [`docs/research/R6_BROWSER_VS_NATIVE.md`](../../docs/research/R6_BROWSER_VS_NATIVE.md).

## The workload (identical in every target)

- A 14 × 14 block city on OpenCity's 48 m pitch, grouped into 7 × 7 chunks of 2 × 2 blocks (96 m, like OpenCity tiles).
- **2,000 buildings**: five archetypes, one instanced batch per archetype per chunk (245 batches), plus one merged road
  mesh and one merged pavement mesh per chunk (98), the ground, and six dynamic instanced batches: **350 draw calls**
  (the R4 budget). No culling, so every target draws all 350 every frame. 4× MSAA, Lambert lighting, 1280 × 720.
- **30 Rapier ray-cast vehicles** (DynamicRayCastVehicleController, 4 wheels each) steering round their block,
  **100 kinematic rail cars** (kinematic position-based bodies), **2,000 static building colliders**.
- **60 walkers**: seek-the-carrot steering with O(n²) separation (pure maths, like OpenCity's far crowd).
- **Fixed 60 Hz step** (at most 4 steps per frame), a **scripted 60 s camera** orbit, 3 s warm-up excluded.
- Rapier is the same Rust core everywhere: rapier.js 0.21.0 is built from rapier 0.36.0; the Rust targets use 0.36.1.
- `web/workload.js` and `native/src/workload.rs` are line-for-line mirrors (same mulberry32 PRNG, same call order,
  f64 maths). Both report the layout checksum (`86361.764117660`); the harness records it per run.

| Target | What | Code |
|---|---|---|
| A | three.js 0.170 (WebGL2) + rapier.js in Chrome, headed (`chrome-headed`) and headless (`chrome-headless`) | `web/bench.js` |
| B | The same page in Electron 45 (`electron`) | `electron/main.cjs` |
| C | Rust, wgpu 29 directly (DX12 and Vulkan) + native Rapier, winit window (`native-dx12`, `native-vulkan`) | `native/src/*` |
| D | The C code compiled to wasm32, in Chrome over WebGL2 (`wasm-webgl`) and WebGPU (`wasm-webgpu`) | `native/src/web.rs`, `web/wasm.html` |

Harness-cost variants of A: `chrome-headed-pptr` (puppeteer, headed), `chrome-headless-poll` (plus smoke-style
`waitForFunction` polling at 100 ms and a screenshot every 5 s), `chrome-headless-uncapped` (plus
`--disable-gpu-vsync --disable-frame-rate-limit`, as 10 smokes pass), `chrome-headless-swiftshader` (software GL,
20 s, reported separately and never as a headline number).

## Build

```sh
cd experiments/r6-native-bench
npm install                       # three, rapier.js, esbuild, puppeteer-core, electron, binaryen (all MIT/Apache)
npm run build:web                 # esbuild -> web/dist
CARGO_BUILD_JOBS=4 npm run build:native   # cargo release exe + wasm32 + wasm-bindgen + wasm-opt -O3
```

Needs Rust (stable, `rustup target add wasm32-unknown-unknown`) and `wasm-bindgen-cli` matching the locked
`wasm-bindgen` (0.2.130: `cargo install wasm-bindgen-cli --version 0.2.130 --locked`).

## Run

Every run goes through the GPU queue, one job per run, never a bare browser:

```sh
# from the OpenCity checkout root
node scripts/gpu-run.mjs --lane=r6 --local -- node experiments/r6-native-bench/harness/run-bench.mjs --target=native-dx12
node experiments/r6-native-bench/harness/run-matrix.mjs --rounds=3     # every target, 3 rounds, rotated order
node experiments/r6-native-bench/harness/report.mjs                    # results/summary.{json,md}
node experiments/r6-native-bench/harness/sizes.mjs                     # results/sizes.json
```

`run-bench.mjs` writes `results/runs/<target>-<time>.json`. What it measures:

- **Self-timing** inside the page or exe: sim ms (all fixed steps in the frame), render-submit ms (transform sync,
  camera, `renderer.render()` or wgpu encode + submit; the native acquire/present vsync wait is reported separately
  and excluded), GPU ms from `EXT_disjoint_timer_query_webgl2` or wgpu timestamp queries.
- **Process-tree CPU** (`harness/proc-sampler.ps1`): CPU time of the launched process and every descendant (Chrome's
  GPU, renderer and utility processes; Electron's; the exe), snapshotted at warm-up end and at done. Reported as
  cores busy, % of the 16-thread machine, and CPU ms per frame across all processes. It is also split by process
  type (`--type=` on the command line: browser main, `gpu-process`, `renderer`, utilities).
- **Memory**: summed working set and private bytes of the tree at the end of the run.
- **GPU utilisation** from `nvidia-smi` at 200 ms, for targets without a GPU timer (WASM on WebGL2).
- **Startup**: harness launch to the first rendered frame.
- **Harness cost**: the node harness's own CPU (puppeteer client) during the measured window.

CPU pinning: this PC pins chrome, node and cmd to 4 of 16 logical cores (mask `0xF000`). Electron and the native exe
are not on that list, so `run-bench.mjs` applies the same mask to itself before launching anything; every target's
tree inherits it (the masks seen are recorded per run). Absolute numbers are therefore 4-core numbers; the
comparison between targets is like for like. `R6_AFFINITY=none` disables this.

The headed runs open a 1280 × 720 window on the desktop. Every process a run starts is closed by its own pid when the
run ends (`taskkill /T` on that pid, `browser.close()`, or `quit` on the exe's stdin).
