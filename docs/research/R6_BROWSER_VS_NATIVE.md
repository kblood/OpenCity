# R6: what the browser costs OpenCity, measured

R6 builds one OpenCity-shaped workload four ways and measures each: three.js in Chrome, the same page in Electron,
native Rust (wgpu + Rapier), and that Rust compiled to WASM in Chrome. Each target ran 3 times for 60 s through the
GPU queue (33 runs, all passed). The code and how to reproduce it are in
[`experiments/r6-native-bench/`](../../experiments/r6-native-bench/README.md). The raw runs are in
`experiments/r6-native-bench/results/runs/`, and the tables come from `results/summary.md`.

## Short answer

1. **The browser costs 6–8× the CPU of a well-optimised native build, but at this scale that is 4.4 % of the machine.**
   At 60 fps the three.js page in Chrome uses **11.7 ms of CPU per frame** across all its processes. Native wgpu uses
   **1.4 ms (Vulkan) to 2.0 ms (DX12)**. On the main thread, the one that limits a game, the gap is **3.6 ms vs
   0.8–1.6 ms** out of a 16.7 ms frame. Native is a big win in ratio and a small win in absolute milliseconds at
   today's scale.
2. **Most of the browser's cost is in Chrome's GPU process, not in JavaScript.** Of Chrome's 11.7 ms per frame,
   7.1 ms is the GPU process (ANGLE, the command buffer and validation) and 4.4 ms is the renderer (JS, WASM and
   WebGL calls). This cost runs on its own core, off the main thread, but it is real CPU.
3. **Rust alone does not remove the browser's cost.** The same Rust code costs 1.4 ms per frame natively, 5.0 ms in
   Chrome over WebGPU and 8.6 ms in Chrome over WebGL2. In the browser, switching from WebGL to WebGPU saves more
   (−42 %) than switching from JS to Rust (−26 %).
4. **Electron is the same engine and no faster.** It uses 4 % less CPU (11.2 ms per frame), 85 MB less working set
   and reaches the first frame 360 ms sooner, but it is a 156 MB gzip download against 1.7 MB.
5. **The tests are heavy because of their flags, not because they run in a browser.** Headless Chrome costs the same
   as headed Chrome (11.4 vs 11.7 ms per frame). SwiftShader costs **520 ms of CPU per frame (45×)** and the uncapped
   flags render 260 fps on **3.4 cores (5×)**. With test processes pinned to 4 cores, either one fills the whole
   pinned set by itself.
6. **Recommendation: stay browser-first.** Fix the test flags now. Move the render path to WebGPU next. Use Rust/WASM
   only for measured hot loops. Do not port to native now. If a port is ever needed, use **Bevy**; the cost is
   about 30–45 agent-lane-weeks plus forking the GameSystems kits (see the last section).

## Workload (identical in every target)

- **City:** 2,000 instanced buildings on a 14 × 14 block grid, split into 49 chunks, plus per-chunk road and pavement
  meshes. That is **350 draw calls**, matching the R4 budget, drawn every frame with no culling.
- **Vehicles:** 30 Rapier ray-cast vehicles, 100 kinematic rail cars and 2,000 static building colliders.
- **Walkers:** 60 walkers with O(n²) separation steering.
- **Timing and camera:** a fixed 60 Hz step (at most 4 steps per frame) and a scripted 60 s camera orbit after a
  3 s warm-up.
- **Rendering:** 4× MSAA, Lambert lighting, 1280 × 720.
- **Same work everywhere:** every target has the same seed and reports the same layout checksum (`86361.764117660`).

The targets:

| Target | Stack |
|---|---|
| **A** `chrome-headed`, `chrome-headless` | three.js 0.170 (WebGL2 via ANGLE/D3D11) + rapier.js 0.21 (Rapier 0.36 compiled to WASM), Chrome 158 |
| **B** `electron` | the same page, Electron 45 (Chromium 156) |
| **C** `native-dx12`, `native-vulkan` | Rust: wgpu 29 + rapier3d 0.36.1 + winit, release build with thin LTO |
| **D** `wasm-webgl`, `wasm-webgpu` | the C code compiled to wasm32 (wasm-bindgen + wasm-opt -O3) in Chrome 158 |

**Why wgpu rather than Bevy for C.** The question is what a well-optimised native build costs, and three.js is a
renderer, not an engine. wgpu is the like-for-like native peer of three.js and the lower bound that any Rust
engine pays on top of. It is also what Bevy renders through. The same crate compiles to WASM for D, so C and D
differ only by platform. Bevy would add its ECS scheduler and render graph to the measurement, and a long compile on
a machine shared with other lanes. All crates and npm packages are MIT or Apache-2.0.

## Results

Each cell is the median of 3 runs of 60 s, with the min–max range in brackets.

- **Main thread** is sim plus render submit, measured inside the page or exe.
- **CPU, all processes** is the CPU time of the launched process and every child process, sampled at the end of
  the warm-up and at the end of the run.
- **GPU util** comes from `nvidia-smi`, sampled every 200 ms.

| Target | FPS | Sim ms | Render submit ms | Main thread p95 ms | CPU ms/frame, all processes | % of machine | Working set MB | Launch → first frame ms |
|---|---|---|---|---|---|---|---|---|
| **A** Chrome headed | 59.9 (59.4–59.9) | 1.05 (1.04–1.18) | 2.50 (2.47–2.98) | 4.7 (4.7–7.0) | **11.7** (11.5–12.5) | 4.4 (4.3–4.6) | 433 (430–435) | 860 (791–881) |
| **A** Chrome headless | 59.9 (59.9–59.9) | 1.03 (1.02–1.10) | 2.56 (2.50–2.79) | 4.6 (4.5–5.4) | **11.4** (11.4–12.1) | 4.3 (4.3–4.5) | 436 (436–438) | 985 (967–1004) |
| **B** Electron | 60.0 (60.0–60.0) | 1.20 (1.19–1.25) | 2.65 (2.65–2.84) | 4.8 (4.7–5.8) | **11.2** (11.2–11.8) | 4.2 (4.2–4.4) | 347 (345–348) | 500 (494–507) |
| **C** native DX12 | 60.0 (60.0–60.0) | 0.37 (0.35–0.38) | 1.24 (1.16–1.24) | 2.1 (1.9–2.3) | **2.0** (1.8–2.0) | 0.7 (0.7–0.7) | 217 (217–217) | 1184 (1180–1196) |
| **C** native Vulkan | 60.0 (60.0–60.0) | 0.35 (0.33–0.36) | 0.46 (0.43–0.48) | 1.2 (1.0–1.3) | **1.4** (1.3–1.4) | 0.5 (0.5–0.5) | 188 (188–188) | 536 (504–572) |
| **D** Rust WASM, WebGL2 | 59.8 (59.6–60.0) | 0.72 (0.65–0.74) | 1.02 (0.88–1.08) | 2.4 (2.0–2.8) | **8.6** (7.8–8.7) | 3.2 (2.9–3.2) | 408 (404–409) | 797 (761–819) |
| **D** Rust WASM, WebGPU | 60.0 (59.9–60.0) | 0.68 (0.63–0.70) | 0.36 (0.34–0.38) | 1.4 (1.2–1.5) | **5.0** (4.7–5.0) | 1.9 (1.7–1.9) | 486 (481–487) | 959 (919–983) |

Where the CPU goes, in ms per frame by process (median of 3):

| Target | GPU process | Renderer (page) | Browser/app main | Total |
|---|---|---|---|---|
| A Chrome headed | 7.05 | 4.42 | 0.25 | 11.7 |
| B Electron | 6.67 | 4.61 | 0.0 | 11.2 |
| D Rust WASM, WebGL2 | 5.96 | 2.54 | 0.1 | 8.6 |
| D Rust WASM, WebGPU | 3.05 | 1.84 | 0.0 | 5.0 |
| C native Vulkan | — | — | 1.36 (the exe) | 1.4 |
| C native DX12 | — | — | 1.97 (the exe) | 2.0 |

### GPU

- **The GPU is not the bottleneck for any target.** The RTX 3080 Ti is 13–25 % busy for every target.
  `nvidia-smi` utilisation is too coarse to rank targets.
- **The native timers are trustworthy.**
  - wgpu timestamp queries report 0.7 ms (DX12) and 2.0 ms (Vulkan) of GPU time per frame.
  - WebGPU in Chrome reports 0.5 ms.
- **WebGL's timer is not.** Chrome's `EXT_disjoint_timer_query_webgl2` reports 4.4 ms (headed), 12.3 ms (headless)
  and 15.6 ms (Electron) for the same scene. It measures queueing inside the GPU process, not GPU work, so this
  report does not use it.

### Size

| Target | Raw | gzip |
|---|---|---|
| A three.js + rapier.js web build | 4.6 MB | 1.7 MB |
| B Electron (unpacked runtime + page; `electron.exe` alone is 250 MB) | 362 MB | 156 MB |
| C native exe (wgpu + Rapier, one file) | 7.3 MB | 3.2 MB |
| D Rust WASM web build | 4.5 MB | 1.7 MB |

### Memory and startup

- **Memory.**
  - Native uses about half the working set: 188–217 MB, against 433 MB for Chrome and 347 MB for Electron.
  - Native private bytes are higher (390–430 MB), because the D3D12 and Vulkan drivers commit staging memory that
    is never touched.
  - Chrome splits its memory across 7 processes.
- **Startup.**
  - Electron (500 ms) and native Vulkan (536 ms) reach the first frame fastest.
  - Chrome takes 860–985 ms, because it starts a profile and loads the page over HTTP.
  - Native DX12 is slowest at 1.18 s, because it compiles its shaders through FXC/DXC at startup.

## What the browser costs

These numbers compare the browser targets with native Vulkan, the cheaper native backend.

| | Chrome (three.js) | Native (wgpu Vulkan) | Browser cost |
|---|---|---|---|
| Main-thread ms per frame (sim + submit) | 3.55 | 0.80 | **+2.75 ms (4.4×)**; DX12: +1.9 ms (2.2×) |
| Main-thread share of the 16.7 ms frame | 21 % | 5 % | +16 points |
| CPU ms per frame, all processes | 11.7 | 1.4 | **+10.3 ms (8.4×)**; DX12: +9.7 ms (5.9×) |
| Share of a 16-thread machine at 60 fps | 4.4 % | 0.5 % | +3.9 points |
| Working set | 433 MB | 188 MB | +245 MB |

The 10.3 ms breaks down into three steps, each measured:

| Step | CPU ms per frame | Saving |
|---|---|---|
| three.js + rapier.js in Chrome (WebGL2) | 11.7 | — |
| Same scene in Rust/WASM in Chrome (WebGL2) | 8.6 | −3.1 ms: JS → Rust |
| Rust/WASM in Chrome over WebGPU | 5.0 | −3.6 ms: WebGL → WebGPU |
| Rust native (Vulkan) | 1.4 | −3.6 ms: leaving the browser |

- **Physics alone.**
  - Rapier steps in 1.05 ms per frame through rapier.js and 0.70 ms as Rust compiled to WASM. The 0.35 ms
    difference is JS glue and the JS walker and sync loops.
  - It steps in 0.35 ms natively. Same Rapier version, so WASM itself costs about 2×.
  - OpenCity's Jolt is also WASM, so it pays the same 2×.
- **Draw submission.**
  - three.js on WebGL costs about 7 µs per draw on the main thread (2.5 ms for 350 draws), plus about 20 µs per
    draw of GPU-process CPU on another core.
  - Native wgpu costs 1.3 µs per draw (Vulkan) to 3.5 µs (DX12), including the per-frame instance upload.
  - R4 measured 18 µs per draw in the real game, which has more materials, scene-graph traversal and state changes
    than this bench. The bench is the lower bound for what three.js can reach.

## What Electron adds

**Nothing for speed.** Electron 45 ships Chromium 156, two versions behind Chrome 158, with the same ANGLE/D3D11 path.

- **CPU:** 11.2 ms per frame against Chrome's 11.7 (−4 %), within about one spread of Chrome.
- **Main thread:** 3.85 ms against 3.55. Sim is slightly slower (1.20 vs 1.05 ms), probably because of the older V8.
- **Memory and startup:**
  - working set 347 MB against 433 MB, private 252 MB against 320 MB;
  - 4 processes against 7;
  - first frame 500 ms against 860 ms.
- **Download:** 156 MB gzip against 1.7 MB.

Electron is still R4's escape hatch for what it uses the browser for, not for performance. Those uses are
SharedArrayBuffer without COOP/COEP headers, threads, disk access and no tab eviction. It is not "too heavy" at
runtime: it is slightly lighter than Chrome. It is heavy only as a download.

## Is native Rust a big or small win?

- **Big in ratio.** It costs 5.9–8.4× less total CPU, 2.2–4.4× less main-thread time and half the working set.
- **Small in absolute terms at today's scale.**
  - It saves 2–3 ms of a 16.7 ms main-thread frame.
  - It frees about 10 ms per frame of CPU on other cores (the GPU process), which the game does not use yet.
  - Both versions run at a locked 60 fps.
- **Where the ratio would matter.**
  - **Draw-bound scenes:** R4 measured 5.9 ms of submission at 322 draws. At about 3× three.js's cost per draw, a
    1,000-draw scene still fits natively but not in three.js on WebGL.
  - **Low-end CPUs:** the 10 ms per frame in the GPU process competes with the game for cores.
  - **Heavy multithreaded sim:** native gets real threads with shared memory.
- **Rust in the browser keeps most of the cost.** The same Rust is 3.6× more expensive in Chrome over WebGPU than
  natively, and 6.2× over WebGL. "Rewrite it in Rust" helps only if the build also leaves the browser.

## Is the browser why tests are heavy?

**No, the flags are.** Same workload, each variant run 3 times:

| Variant | FPS | CPU ms per frame, all processes | % of machine | Cores busy | Harness (node) CPU ms per s |
|---|---|---|---|---|---|
| Chrome headed, plain launch | 59.9 | 11.7 | 4.4 | 0.70 | 0.5 |
| Chrome headed under puppeteer | 59.6 | 12.2 (+4 %) | 4.5 | 0.73 | 1.1 |
| Chrome headless (puppeteer) | 59.9 | 11.4 | 4.3 | 0.68 | 0.3 |
| + smoke-style polling (`waitForFunction` every 100 ms, screenshot every 5 s) | 59.7 | 13.1 (+15 %) | 4.8 | 0.78 | 12.3 |
| + `--disable-gpu-vsync --disable-frame-rate-limit` | **259** | 13.1 | **21.3** | **3.4** | 3.0 |
| SwiftShader (software GL, 20 s runs) | **7.3** | **520** (45×) | **23.6** | **3.8** | 1.7 |

- **Headless is not the cost.** It is the same as headed. Puppeteer attached and idle adds about 0.5 ms per frame.
- **Polling costs 15 %.** A 100 ms `waitForFunction` loop plus screenshots adds about 1.7 ms per frame inside Chrome
  and 12 ms per second in node. It is measurable but small.
- **The uncapped flags multiply the cost by 5×.** The per-frame cost is unchanged, but Chrome renders 4.3× as many
  frames. That uses 3.4 cores, 85 % of the 4 cores the test processes are pinned to. Ten OpenCity scripts pass
  these flags, including `opencity-gpu-bench`, `a7g-hitch` and several smokes.
- **SwiftShader multiplies the per-frame cost by 45×.** It still manages only 7 fps and saturates the pinned cores
  (3.8 cores). Several OpenCity smokes fall back to `--use-angle=swiftshader` when hardware mode is not requested.
  Thirty-four scripts mention SwiftShader; most only assert that it is not in use.

**What to change in the tests (cheap):**

1. Never fall back to SwiftShader on a machine with a GPU. Fail instead, or run the logic-only parts with WebGL
   stubbed out.
2. Use uncapped flags only in the one benchmark that needs maximum fps. Smokes should run at vsync, or limit the
   frame rate themselves.
3. Poll every 250–500 ms rather than every 100 ms, and take screenshots only at checkpoints.

## Recommendation

**Stay browser-first. Fix the tests now, move rendering to WebGPU next, and use Rust/WASM only where a profile proves
the need. Do not port to native now.**

1. **Tests.** Apply the three changes above. They target the measured 5× and 45× multipliers and touch no game code.
2. **WebGPU render path.** This is the largest browser-side saving measured: −42 % total CPU and −65 % render submit
   for the same Rust code. The game's equivalent is three.js `WebGPURenderer`. That renderer has its own JS cost,
   which R6 did not measure. The next experiment is to run this bench's `web/bench.js` on `WebGPURenderer` (about
   one lane-day), then the real game's draw profile (`a7f-draw-profile`).
3. **Rust/WASM for hot paths, selectively.** The measured gain is about 0.35 ms per frame for physics glue plus
   whatever the JS AI loops cost. Candidates are traffic and crowd AI, and streaming generation in a worker. Physics
   is already WASM (Jolt).
4. **Electron** stays the escape hatch for threads, SharedArrayBuffer and disk, as R4 said. It is not a speed fix.
5. **Revisit native** if, after WebGPU and workers, the real game still misses its main-thread budget on target
   hardware. Native would also be the answer if the city scale grows past about 1,000 visible draws or tens of
   thousands of simulated agents.

**If native: Bevy.** Bevy is MIT/Apache-licensed and Rust. It renders through the wgpu stack measured here, so C's
numbers apply to it. It integrates Rapier or Avian, and its code-first ECS fits OpenCity's procedural, kit-based
code.

The alternatives:

- **Godot 4 + godot-rust (gdext)** brings an editor, animation tooling and a mature renderer. Its scripting
  boundary, though, is the same kind of seam we would be leaving the browser to avoid.
- **Fyrox** has a smaller ecosystem.

**Rough porting cost (estimated, not measured):**

- **Code to port:**
  - 29k lines of game code in `src/game`;
  - 2.7k lines in `src/systems`;
  - 44k lines of vendored GameSystems kits;
  - 22 files with custom shaders.
- **Effort:** roughly **30–45 agent-lane-weeks**, for example 8 parallel lanes for 4–6 weeks of wall-clock. That
  covers the renderer and materials, the city generator, vehicles and damage, the animation graph, crowds, the UI,
  and tests rebuilt as native smokes.
- **Hidden costs:**
  - **Kits:** the GameSystems kits are shared with other projects (BladeArena and others), so a port forks them or
    doubles their upkeep.
  - **Web delivery:** the public web preview and WebXR are lost.
  - **Downloads:** they become per-platform builds.

## Caveats

- **CPU pinning.** This PC pins test processes (chrome, node, cmd) to 4 of 16 logical cores (mask `0xF000`). The
  harness applies the same mask to itself, so Electron and the native exe inherit it too. Every run recorded
  `0xF000`. Absolute numbers are 4-core numbers. The comparison between targets is like for like.
- **Rapier, not Jolt.** OpenCity uses Jolt WASM. The bench uses Rapier because the same Rust core runs in all four
  targets. Both physics engines are WASM in the browser, so the WASM-versus-native ratio carries over.
- **Simpler than the game.** The bench has one material per archetype, no shadows, no skinned meshes and no culling.
  Real three.js submission costs more per draw (R4: about 18 µs), so the absolute browser cost here is a lower
  bound.
- **Not the identical renderer.** D runs the same Rust as C, but A uses three.js. The JS→Rust step therefore mixes
  "JS vs Rust" with "three.js vs a hand-written renderer".
- **Browser versions.** Electron 45 is Chromium 156; Chrome is 158.
- **One machine.** Every number comes from this one machine (Ryzen 7 5700G, RTX 3080 Ti, Windows 10, 60 Hz
  display). Each target ran 3 × 60 s, in a rotated order, through the shared GPU queue. GPU jobs from other lanes did
  not overlap with them (the build lock runs one job at a time). Other lanes' CPU-only work could have; the spreads
  show how much that mattered.

Related: [R4_CITY_STREAMING.md](R4_CITY_STREAMING.md). R4 found 18 µs per draw and the main thread as the bottleneck,
and concluded "browser-first, Electron as the escape hatch". R6 confirms that conclusion with numbers and adds
WebGPU as the next lever.
