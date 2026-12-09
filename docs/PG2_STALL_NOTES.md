# PG step 2 activation stalls

The focused benchmark uses the driving, firefight and walking fixtures. It records traffic route acceptance, vehicle LOD transitions and officers reaching the street alongside render submission, resource deltas, shader program IDs and sampled WebGL call timings.

```powershell
node scripts/opencity-activation-bench.mjs --tiers=low,medium --cold-activation
node scripts/opencity-activation-bench.mjs --tiers=low,medium
```

Build the same production bundle before both runs. The runner holds the shared build lock, uses port 5421 and rejects software rendering. The detailed trace adds per-call timing overhead. GPU timing and render submission measure different work. A long render callback generally appears as a long frame interval on the following sample. The report's activation windows match each event to the first render finishing after it and compare submission with the median of the preceding six renders.

## Initial hardware trace

On the RTX 3080 Ti with Chrome and ANGLE D3D11, a 15-second LOW drive reached 300.4 ms between frames. The preceding callback spent 301.1 ms in render submission and added 67 geometries, three textures and four programs. Buffer uploads accounted for 1.0 ms and texture uploads for 4.4 ms in the synchronous WebGL calls timed in that capture. The 15-second MEDIUM drive peaked at 316.9 ms between frames and 169.3 ms in submission, with 87 geometries, three textures and one program registered on the peak submission.

LOW walking had a 150.1 ms interval bracketed by callbacks of 3.9 and 5.7 ms with zero resource deltas. That trace leaves the source of the inter-callback gap unresolved. MEDIUM walking and firefight also showed long intervals despite maximum render submission of 16.5 and 19.6 ms, respectively.

## Activation changes

- **Vehicle LODs.** The model cache prepares shared GLTF geometry, textures and material programs during loading, one source at a time. MINIMAL omits full-detail vehicles from speculative loading. An occupied MINIMAL vehicle can still request its full-detail source.
- **Pedestrians and police.** The existing pool retains its actor identities and uses preallocated officer caps. A startup draw uploads each pooled rig before it can enter the view, including the traffic seat rigs. Three.js asynchronous compilation prepares the shader programs, and the scissored draw initializes the buffers and textures.
- **Traffic routes.** Route acceptance is stamped in the focused trace at the point where the scheduler commits the new route. This provides a timestamp independent of the model LOD transition and officer deployment.

## Paired capture

The cold run used the same bundle as the prewarmed run, with the startup warmup disabled through the benchmark's test hook. Both ran with 20 seconds of capture, five seconds of fixture warmup, seed 1704, a 1280 × 800 drawing area at DPR 1 and Chrome 158.0.8127.91 on the RTX 3080 Ti with driver 32.0.15.8180.

The cold LOW firefight identified actor upload work directly. The two officer deployment frames added 12 geometries and 29 textures apiece with no new programs. Their submission times rose 398.6 and 412.5 ms above the local median. The timed texture subimage calls consumed 62.0 and 86.0 ms, while the wanted scheduler itself took 1.2 and 0.8 ms. The raw timings account for part of the render callback. The costs of texture preparation, mipmap generation and asynchronous driver work were outside the timed calls in this capture.

A separate cold LOW driving callback added 58 geometries, three textures and four programs after a vehicle LOD switch. It spent 273.7 ms in submission, of which 253.5 ms was in four synchronous program info-log queries. That establishes a shader first-use wait on the vehicle path in addition to the actor upload stall.

| Tier and fixture | Max frame interval, cold → warm (ms) | Max render submission, cold → warm (ms) |
|---|---:|---:|
| LOW drive | 934.1 → 134.0 | 940.5 → 13.1 |
| LOW firefight | 417.2 → 133.4 | 417.2 → 9.5 |
| LOW walk | 50.1 → 16.9 | 60.2 → 6.5 |
| MEDIUM drive | 1,017.6 → 216.8 | 1,015.0 → 17.7 |
| MEDIUM firefight | 400.3 → 116.7 | 399.6 → 13.6 |
| MEDIUM walk | 717.2 → 216.8 | 720.2 → 15.3 |

- **Police deployment.** The cold deployment submissions added 380.3–412.5 ms above the preceding median across LOW and MEDIUM. The warmed deployments added 1.0 and 2.7 ms, with zero geometry, texture and program deltas. Total callback increases were 2.7 and 4.6 ms. The render submission met the 4 ms target in both samples. The MEDIUM total callback exceeded 4 ms.
- **Vehicle LOD transitions.** In LOW driving, the worst submission increase in a frame following a logged transition fell from 270.1 to 2.5 ms. In MEDIUM driving it fell from 120.1 to 12.3 ms. Each warmed fixture's peak submission had zero resource deltas.
- **Traffic routes.** City simulation time, including scheduler path work, reached at most 1.8 ms on cold frames with a recorded route and 1.7 ms on warmed ones. The trace gives no evidence of route acceptance causing the render stalls.
- **Frame intervals.** The 100 ms target remains open. Five warmed fixtures exceeded it despite short callbacks and zero resource deltas on both sides of their longest interval. MEDIUM driving and walking each reached 216.8 ms.

[Cold per-frame report](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-01T23-08-55.276Z.json) · [Warm per-frame report](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-01T23-12-12.927Z.json)

A follow-up LOW drive captured the Chrome timeline with `--browser-timeline`. It reproduced a 183.4 ms frame interval with a run-wide maximum render submission of 11.7 ms. The renderer main thread had no recorded task over 0.5 ms during approximately 170 ms between animation callbacks. In the same window, Chrome's GPU process spent 169.4 ms of wall time and 0.46 ms of thread CPU time in `gpu/command_buffer/service/scheduler.cc::RunNextTask`. This locates the wait in Chrome's GPU command processing. The trace leaves the underlying GPU command unresolved. [Timeline capture](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-01T23-18-39.050Z-d3d11-low-drive.trace.json)

Prewarming moves GPU residency and asset loading earlier in the session. It adds no recurring warmup task. The initial quality determines the warmed shader configuration, so switching to HIGH after starting with shadows off can still introduce shadow variants. Sharing immutable NPC texture sources across cloned characters would lower both the startup upload cost and GPU residency. That change belongs in the CharacterCreator extension and its resource ownership tests.

## Verification

`npm test` passed 74 tests in the shared checkout. The first fresh hardware smoke hit its 14-second HIGH startup deadline. The follow-up overlaps vehicle fetch and decode with rig uploads and yields between staged draws. The 55-check hardware smoke remains unverified for that revision.

The startup path now schedules its first city frame before loading speculative vehicle LODs or warming pooled actors. It submits one staged upload per task, with at least 32 ms between submissions. Staged draws use a private framebuffer, and each live object returns to its parent before gameplay can run again. Blood particles and splats get one staged draw on tiers that enable them. The GPU benchmark and the smoke's renderer resource comparison still wait for the background uploads to settle. Scenario readiness checks use the first city frame and keep their original deadlines.

The hardware readiness probe measured seconds from the browser load event through the first city frame. Each cell has one sample per mode. The enabled query ran before the disabled query in each pair. The pre-prewarm build ignores that query, so its measurements show the size of the order effect.

| Tier | Pre-prewarm enabled / disabled | c043b56 enabled / disabled | Background warmup enabled / disabled |
|---|---:|---:|---:|
| HIGH | 8.16 / 6.14 | 12.50 / 6.02 | 8.03 / 6.10 |
| MEDIUM | 7.22 / 5.10 | 11.93 / 5.37 | 6.99 / 5.18 |
| LOW | 6.58 / 4.55 | 11.59 / 4.74 | 6.50 / 4.59 |
| MINIMAL | 4.21 / 4.36 | 9.17 / 4.55 | 4.35 / 4.20 |

The original staged uploads added roughly 4–7 seconds to readiness in the paired c043b56 samples. The background implementation's differences are comparable to the order effect in the pre-prewarm build. Navigation also releases the old WebGL context, and the staging light uses a 16×16 shadow map because the warmup only needs the shader variant.

The historical hardware smoke at fc3d284^ reached 30 checks. The overturned car began at rest in midair, so the first stopped sample could qualify before gravity advanced. The revised fixture waits for physics to advance. The f0f1baa smoke passed 55/55. The c043b56 smoke reached 26 checks before timing out on police arrival. Wanted registered and the responding unit was at a red light. The next green began 0.7 seconds after the 36-second deadline. That fixture now allows 50 seconds for the 44.5-second signal cycle and the remaining travel.
