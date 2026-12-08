# OpenCity: cross-cutting performance architecture (browser)

The budgets below are proposed targets. The P0–P3 SwiftShader timings describe the earlier browser smokes. For measured frame, render submission, and GPU times on desktop hardware, see the [PG desktop GPU baseline](../PG_GPU_RESULTS.md).

## 1. Context and constraints

- Stack: three.js 0.170, cannon-es 0.20 behind `GameSystems/extensions/adapters/physics-cannon.js`, Vite. Tiers HIGH / MEDIUM / LOW / MINIMAL with near-zero idle cost (PLAN.md).
- Current city: 6x6 grid, 140 buildings, 11 static bodies (185 box shapes), 10 Aster cars (P2), 12 bodies total with the player. P0 measured 25-44 draw calls and 40-48k triangles per spawn view, dominated by the CharacterCreator mesh.
- Quest-class target: 72 Hz is the safe default (13.9 ms per frame, CPU and GPU each). Desktop target: 60 fps (16.6 ms).

## 2. Recommended architecture

Three layers, all driven from one scheduler:

1. **Cells (streaming).** Split the city into square cells (start at 96 m, about 2x2 blocks). Each cell owns its instanced buildings, props, lane-graph slice, and physics bodies. Activation rings: *render* at the tier's draw distance (56-205 m, from P0); *physics bodies* only within about 60 m of the player; *traffic/pedestrian simulation* within about 150 m; everything else is data only. Hysteresis of about 10% on every radius prevents thrash. Load and unload work runs on a time slice, never more than one cell per frame.
2. **Simulation LOD scheduler (central).** One module, `sim/scheduler.js`, owns every update loop except the physics fixed step. Each registered system declares: `tier` (FULL, REDUCED, COARSE, DORMANT), `rateHz` per tier, and `budgetMs`. The scheduler computes a priority per entity from distance to player, screen visibility (frustum result from the previous frame), and event importance (for example, a car being shot). It then time-slices: each frame it spends its system budget in priority order and defers the rest. Systems never read the clock or poll each other; they receive `dt` for their own cadence.
3. **Shared spatial index.** One uniform grid (cell size about 8-16 m, the same as the cell layout) holding entity IDs, used by traffic, pedestrians, perception and the car-to-car proximity checks. A grid is O(1) to update for moving agents and allocation-free if its buckets are typed arrays. Use a BVH (three-mesh-bvh) only for static geometry raycasts (camera occlusion, shooting), where build cost is paid once per cell. An octree adds nothing here because the city is essentially 2D.

### Per-frame budget (proposed)

| System | HIGH desktop (ms) | MEDIUM desktop | Quest 72 Hz, MEDIUM (ms) | LOW / MINIMAL Quest (ms) |
|---|---:|---:|---:|---:|
| Render submit (CPU, draw calls) | 2.0 | 1.5 | 3.0 | 2.0 |
| GPU render (all passes) | 9.0 | 6.0 | 9.0 | 6.0 |
| Shadows | 1.5 | 0.5 | 0 (off) | 0 |
| Physics (cannon-es fixed step) | 1.5 | 1.0 | 1.5 | 0.8 |
| Vehicles (dynamics + core) | 1.0 | 0.8 | 1.0 | 0.5 |
| Traffic + pedestrians (scheduler) | 1.0 | 0.8 | 1.0 | 0.5 |
| Character anim + skinning | 0.8 | 0.6 | 1.2 | 0.6 |
| Streaming + GC headroom | 0.5 | 0.5 | 0.5 | 0.5 |
| **Total CPU (must fit)** | **about 7.8** | **about 5.2** | **about 8.2** | **about 4.4** |

Rules: CPU column stays under 16.6 ms desktop and 13.9 ms Quest; GPU column under 16.6 and 13.9 ms. Quest GPU is the likely bottleneck, so fixed foveated rendering (FFR) and resolution scaling are the first knobs. Quest rows are estimates to be replaced by OVR metrics.

## 3. Simulation LOD scheduler design

```
Scheduler.register(name, { tiers: {HIGH:{hz,budgetMs}, ...}, update(dt, ctx), cost() })
Scheduler.tick(frameDt):
  ctx = { player, frustumHits (prev frame), tier }
  for each system: priority = f(distance, visible, eventBoost)
  sort by priority; run update() while budget remains; the rest get dt accumulated
```

- Traffic: lane-graph agents run at MINIMAL (about 2 Hz, kinematic) past 150 m. Within 60 m they promote to full dynamics via the same vehicle core. Promotion and demotion happen on cell boundaries.
- Pedestrians: 0 Hz beyond 80 m (position only), crowd steering at 10-15 Hz within 40 m.
- Cars: already tiered in P2 (HIGH and MEDIUM dynamics for the occupied car, LOW within 28 m, MINIMAL and out of the Cannon world beyond). Move that logic into the scheduler so it is not duplicated.
- The physics fixed step sleeps only when no system requests it. Keep P0's rule and add "any awake body or active agent requests the step".

## 4. Physics: stay on cannon-es or move

**Recommendation: keep cannon-es now, and put the Rapier swap behind the existing `physics.js` interface when the trigger below is met. Do not adopt Jolt.**

Evidence:
- Rapier's JS/WASM build is documented as cross-platform deterministic, and it ships as an npm package with standard and deterministic variants. [rapier.rs determinism guide](https://rapier.rs/docs/user_guides/javascript/determinism)
- Forum reports favour Rapier on speed and say cannon-es sleeps poorly and degrades past a few hundred dynamic bodies. These are anecdotes, not controlled benchmarks. [three.js forum: Rapier vs cannon](https://discourse.threejs.org/t/rapier-vs-cannon-performance/53475)
- The three.js manual lists Jolt and Rapier as WASM options with the best performance but more setup for WASM memory management. The Jolt JS build in npm 1.1.0 requires manual memory handling. [three.js physics manual](https://threejs.org/manual/en/physics) and [jolt-physics README](https://unpkg.com/jolt-physics@1.1.0/README.md)
- I found no Jolt-vs-Rapier browser benchmark, and no source on Rapier's JS sleeping or broadphase internals. Treat those as open questions.

Trigger to switch to Rapier: more than about 150 simultaneously awake dynamic bodies (traffic at MEDIUM plus ragdolls), or CCD is needed for bullets or fast cars. Measure the cannon-es step time with `performance.now()` at that point to confirm.

Broadphase and sleeping at city scale: keep static city geometry out of the dynamic broadphase (static compounds, as in P0). Only bodies within the physics ring are active. Use cannon-es `SAPBroadphase` or a grid broadphase, not `NaiveBroadphase`. Enable sleeping on all dynamic bodies.

## 5. Rendering checklist

- **Instancing:** Use `InstancedMesh` for one geometry with many instances (buildings, props, trees, cars sharing geometry with paint tints). Use `BatchedMesh` only for several geometries in one material. Forum reports show `BatchedMesh` can be slower than plain meshes, so measure. [three.js BatchedMesh docs](https://threejs.org/docs/pages/BatchedMesh.html) and [forum: InstancedMesh vs BatchedMesh](https://discourse.threejs.org/t/how-to-choose-between-instancedmesh-and-batchedmesh/81221)
- **Draw call target:** under 100 for Quest, under 300 for desktop. Check `renderer.info.render.calls` every frame in dev builds. Meta's guidance is that draw calls are CPU cost and batching is the fix. [Meta WebXR performance best practices](https://developers.meta.com/horizon/documentation/web/webxr-perf-bp/)
- **Culling:** frustum culling is on by default. Add a per-cell bounding sphere so whole cells skip traversal. Occlusion culling is not worth it in three.js for this scale. Cell-level visibility is enough.
- **LOD:** `THREE.LOD` with three levels for characters (CharacterCreator mesh is the largest triangle cost) and cars (existing high and low GLB switch at 13 m). Swap to billboards or impostors beyond draw distance.
- **Shadows:** HIGH keeps the local cached building shadow map (P0). MEDIUM uses one cascade or a contact shadow only. LOW and Quest use no dynamic shadows. Shadow passes count toward draw calls, as Meta notes.
- **Textures:** KTX2 with Basis (ETC1S for size, UASTC for quality). Call `detectSupport(renderer)`. Quest reports show random WASM failures when many large KTX2 textures are loaded and disposed, so keep textures at 1K-2K and dispose unused ones. [three.js KTX2Loader](https://threejs.org/docs/pages/KTX2Loader.html) and [forum: Quest 2 KTX2 crash](https://discourse.threejs.org/t/loading-multiple-ktx2-files-causes-random-crash-quest2-oculus-browser-not-on-firefox/28559.md)
- **Foveation and multiview:** Use WebXR `XRWebGLLayer` foveation (set `foveation` near 0.66 as a starting point). Multiview cuts CPU draw-call work in half versus multi-pass; check that the WebXR layer path uses it. [Meta WebXR perf workflow](https://developers.meta.com/horizon/documentation/web/webxr-perf-workflow/)
- **Cross-origin isolation:** SharedArrayBuffer and pthreads need COOP `same-origin` and COEP `require-corp`. Check `self.crossOriginIsolated`. [Chrome: enabling SharedArrayBuffer](https://developer.chrome.com/blog/enabling-shared-array-buffer) and [web.dev cross-origin isolation guide](https://web.dev/articles/cross-origin-isolation-guide.md.txt)

## 6. Workers, GC and hot loops

- **Web workers:** Move traffic routing and lane-graph path queries to a worker. Use `postMessage` with transferable typed arrays. Use `SharedArrayBuffer` only if COOP and COEP can be guaranteed on the deployed host. OffscreenCanvas is not needed until rendering is the bottleneck.
- **GC-free loops:** Pool `Vector3`, `Quaternion` and `Matrix4` temps at module scope. Store agent state in typed arrays (struct-of-arrays). Avoid `Array.map` and closures in the per-frame scheduler. Reuse `Raycaster` and pre-size spatial-grid buckets.

## 7. Profiling plan

1. **Desktop, real GPU (first):** Chrome with `--enable-gpu` on a real GPU, not SwiftShader. Record `renderer.info` (calls, triangles, textures) and `performance.mark` around each scheduler system. Export a Chrome trace (DevTools Performance panel, or `--trace-startup`) and look at GPU vs main-thread time per frame.
2. **Scheduler budget report:** a debug overlay reads per-system ms and the deferred count. Fail a smoke if any system exceeds its budget in a 300-frame run.
3. **Quest:** Meta's Horizon OS performance metrics (OVR Metrics Tool) for CPU/GPU frame time, plus the Meta WebXR workflow guide for disabling rendering to check CPU vs GPU bound. [Meta WebXR perf workflow](https://developers.meta.com/horizon/documentation/web/webxr-perf-workflow/). Verify headset behaviour with the quest-adb skill; no headset claim without hardware.
4. **Method:** warm up 5 s, sample 30 s, report median and 95th percentile frame time, not averages. Run at 30/60/90 FPS caps for determinism (as in PLAN T0).

## 8. Prioritized implementation list

1. Add `sim/scheduler.js` with registration, tiers and time-slicing; move P2 car tiering into it. (Small, no visual change.)
2. Add `performance.mark` and `renderer.info` to the debug overlay; record baseline on a real GPU desktop and a Quest.
3. Introduce the 96 m cell layout with render, physics and simulation rings, plus hysteresis.
4. Shared uniform grid for traffic and pedestrians; wire to the scheduler's priority.
5. Build the traffic agent pool with typed arrays and the MINIMAL tier.
6. Convert textures to KTX2 with a Quest test; add `THREE.LOD` for characters.
7. Move lane-graph path queries to a worker.
8. Re-evaluate Rapier after step 5: switch only if the trigger in section 4 is met and the measured step is over budget.
9. Quest WebXR path: foveation, multiview check, 72 Hz budget with OVR numbers.

Sources
- Rapier determinism: https://rapier.rs/docs/user_guides/javascript/determinism
- Rapier vs cannon forum: https://discourse.threejs.org/t/rapier-vs-cannon-performance/53475
- three.js physics manual: https://threejs.org/manual/en/physics
- Jolt README: https://unpkg.com/jolt-physics@1.1.0/README.md
- BatchedMesh: https://threejs.org/docs/pages/BatchedMesh.html
- InstancedMesh vs BatchedMesh: https://discourse.threejs.org/t/how-to-choose-between-instancedmesh-and-batchedmesh/81221
- Meta WebXR performance best practices: https://developers.meta.com/horizon/documentation/web/webxr-perf-bp/
- Meta WebXR perf workflow: https://developers.meta.com/horizon/documentation/web/webxr-perf-workflow/
- KTX2Loader: https://threejs.org/docs/pages/KTX2Loader.html
- Quest 2 KTX2 crash thread: https://discourse.threejs.org/t/loading-multiple-ktx2-files-causes-random-crash-quest2-oculus-browser-not-on-firefox/28559.md
- Chrome SharedArrayBuffer: https://developer.chrome.com/blog/enabling-shared-array-buffer
- web.dev cross-origin isolation: https://web.dev/articles/cross-origin-isolation-guide.md.txt
- GDC (not found for cell streaming; closest Guerrilla talk): https://www.guerrilla-games.com/read/scaling-tools-for-millions-of-assets-for-horizon-forbidden-west

Gaps: no controlled Rapier/cannon-es/Jolt benchmark found; no GDC cell-streaming talk confirmed; all budgets above need replacing with measured values.
