# T6A memory notes: renderer geometry, texture and heap growth

Question: do the renderer geometry, texture and post-GC JS heap counts that rise during each five-minute `t6a:b:leak` run indicate a real leak, or bounded warm-up?

**Answer: bounded warm-up.** No leak was found, so no dispose or lifecycle code was changed. The growth in `t6a:b:leak` was lazy GPU upload of pooled assets. Each pooled character, vehicle LOD or FX mesh uploads its geometries and textures the first time the camera draws it. The curve climbs in steps and flattens at the size of the asset set. Activation prewarm (`src/game/activation.js`, already in the tree) now uploads that set before gameplay. A 20-minute churn stress finds no growth in geometry, texture or heap counts.

## Method

`scripts/t6a-b-leak-trace.mjs` is a long-run version of `t6a-b-leak.mjs`. It runs the same mixed-play legs (drive, firefight with an ignited car, walk), sampled every 30 s for as long as requested. It adds an in-page tracer, enabled by `?trace=1`, that:

- Wraps `BufferGeometry` and `Texture` upload hooks. Every geometry and texture that reaches the GPU is recorded with its creating call site and whether it is still reachable from the scene graph.
- Cross-checks against `renderer.info.memory`. Tracked geometries equal `info.memory.geometries` exactly, so the tracer sees all of them. Tracked textures are about 5% above `info.memory.textures`, because three counts one GPU texture per shared source.
- Records scene node, material and program counts, physics bodies, traffic spawn and despawn counters, and post-GC `Runtime.getHeapUsage`.

It serves the working tree through the Vite dev server, so stack frames carry source names. It runs on port 5411 by default. The only game change is a debug line in `main.js` that exposes `{ scene, renderer, … }` when `?trace=1`.

Options:

| Option | Effect |
|---|---|
| `--seconds N` | Run length in seconds. |
| `--interval 30` | Sampling interval. |
| `--mode mixed\|churn\|idle` | `churn` rotates through explosion chains, 8 simultaneous pedestrian hits, wanted level 5, burning and destroyed cars, police traffic, tipped cars, driving, seated death, crossings and the firefight, 5 s each. It cycles the quality tier with Q every 2 minutes. |
| `--warmup off` | Passes `activationWarmup=off`, which restores lazy GPU upload. |
| `--perf off` | Runs without the perf HUD. |
| `--reset off` | Skips the `beginCapture()` reset between samples. |

`scripts/leak-analysis.mjs` holds the slope, chunk-mean and classification maths (`flat`, `bounded`, `growing`). It is unit-tested in `tests/leak-analysis.test.js`. `t6a-runner.mjs` now honours `T6A_PORT` so a run can avoid the shared lane ports.

Reports are in `test-results/t6a/b/leak-trace-*/` (`report.json`, `summary.md`).

## Before and after

All figures are post-GC. "Geo" and "tex" are `renderer.info.memory`.

### Before: lazy upload, no prewarm

Two original `npm run t6a:b:leak -- --seconds 300` runs against the previous `dist/`:

| Run | geo | tex | programs | heap MiB | fitted slopes |
|---|---|---|---|---|---|
| A, t = 1 s → 300 s | 106 → 972 | 179 → 411 | 24 → 49 | 36.5 → 46.8 | 46 geo/min, 12 tex/min, 0.73 MiB/min |
| B, t = 0 s → 300 s | 106 → 984 | 179 → 440 | 24 → 46 | 32.7 → 46.8 | 60 geo/min, 18 tex/min, 0.59 MiB/min |

The geometry steps (672 → 736 → 840 → 960 → 972, and 748 → 868 → 984) are individual assets becoming visible for the first time.

The same lazy-upload mode run for 20 minutes with the tracer (`--warmup off`):

| t | 0 s | 60 s | 120 s | 240 s | 300 s | 600 s | 900 s | 1200 s |
|---|---|---|---|---|---|---|---|---|
| geo | 106 | 856 | 960 | 985 | 985 | 985 | 997 | 1021 |
| tex | 179 | 374 | 382 | 440 | 440 | 440 | 469 | 527 |
| heap MiB | 30.2 | 44.9 | 48.3 | 51.4 | 52.7 | 52.8 | 54.4 | 54.1 |

The curve keeps climbing in rare steps (a vehicle model's second LOD, a character texture variant) toward 1021 geo / 527 tex. That equals the 1022 / 527 that prewarm uploads at load, so the ceiling is the asset set, not time.

### After: activation prewarm, current tree

Original runner, `npm run t6a:b:leak -- --seconds 300`, current `dist/`, two runs:

| Run | geo | tex | programs | heap MiB | fitted slopes |
|---|---|---|---|---|---|
| 1 | 1022 → 1025 | 527 → 527 | 48 → 50 | 43.7 → 48.7 | 0 geo/min, 0 tex/min, 0.18 MiB/min |
| 2 | 1022 → 1025 | 527 → 527 | 48 → 50 | 43.6 → 48.4 | 0 geo/min, 0 tex/min, 0.34 MiB/min |

Runs use the tracer with `--perf off`, so the HUD ring buffer is excluded. These are 15 minutes of mixed play:

| t | 0 s | 60 s | 300 s | 600 s | 900 s |
|---|---|---|---|---|---|
| geo | 1022 | 1025 | 1025 | 1026 | 1026 |
| tex | 527 | 527 | 527 | 527 | 527 |
| programs | 48 | 50 | 50 | 51 | 51 |
| heap MiB | 42.0 | 46.7 | 48.4 | 48.7 | 48.8 |

After 5 minutes the heap mean is 48.7 MiB in the first half and 48.8 MiB in the second, a slope of 0.03 MiB/min, within noise.

Churn stress, 20 minutes, quality tier cycled:

| t | 0 s | 60 s | 180 s | 300 s | 600 s | 900 s | 1200 s |
|---|---|---|---|---|---|---|---|
| geo | 1022 | 1028 | 1028 | 1028 | 1028 | 1028 | 1028 |
| tex | 527 | 529 | 529 | 529 | 529 | 529 | 529 |
| programs | 48 | 53 | 91 | 127 | 127 | 129 | 128 |
| heap MiB | 43.9 | 49.0 | 52.4 | 56.3 | 57.0 | 56.2 | 57.1 |

The fixtures ran 20 times each and the quality key 10 times. The +6 geo / +2 tex are first-use creations, all within the first 60 s and none repeated: the gore effects (4 meshes plus the blood-dot and splat textures, built by `readyGore` on the first pedestrian hit), the engine-smoke mesh and the three weapon-view meshes.

## Findings

| Finding | Cause | Action |
|---|---|---|
| Geometries 106 → ~980 and textures 179 → ~440 over the first 2–5 minutes of each 5-minute run. The earlier +68 geometries near minute 9 is the same effect. | Lazy GPU upload. three.js uploads a geometry or texture on its first draw. The 12 pedestrian slots, 4 driver characters, 4 vehicle models × 3 LODs and the FX meshes only reach the GPU once the camera sees them, and the order in which pools fill is gameplay-dependent. `--warmup off` reproduces the exact stepped curve and shows it converging on 1021 geo / 527 tex. | Already fixed by activation prewarm (`src/game/activation.js`). With it, upload moves to load time and the in-play delta is +3 geo, 0 tex. |
| Post-GC heap +10 MiB over the first ~4 minutes of any `perf=1` session. | The perf HUD keeps a ring of the last 12,000 frame samples (about 0.9 KB each) until `beginCapture()` clears it. | The HUD is opt-in and bounded by design, so it is unchanged. The leak script clears it every sample. With `--perf off` the plateau is 48.8 MiB, versus 54.3 MiB with the ring full. |
| Post-GC heap +5 MiB in the first 60 s after load. | Asset decode and CPU-side attribute copies, JIT and system caches filling. | Bounded. Flat to ±0.4 MiB for the rest of every run. |
| Shader programs 53 → 128 in the churn run. | Each quality tier compiles its own program variants (shadows, light counts, FX), and the churn run visits every tier. Counts level off at 127–129 and drop when materials are disposed. | Bounded by tiers × material variants. |
| Geometry +1 and programs +1 once, around minute 8–12, in the mixed runs. | `engine-smoke.js` builds its instanced mesh on the first engine smoke. | One-time, intended lazy init. |
| Gore effects (+4 geo, +2 tex) and weapon view meshes first appear in play, not at load. | `readyGore` creates the gore pools on the first pedestrian hit. They are not part of activation prewarm. | One-time and bounded. This is a first-hit upload hitch candidate for the activation-prewarm owner, not a leak. |

## Dispose and lifecycle paths verified

Each item below was checked against the 20-minute mixed and churn runs (no growth) and by reading the dispose code.

- **Traffic cars**: 607 spawned and 583 despawned in the 20-minute mixed run, and 720 and 700 in churn, with 20–24 alive at the end. The model cache returns every loaded root through `release()`, and per-instance paint and lamp clones are disposed with the binding. No growth in geometry, texture or material counts followed.
- **Vehicle visuals**: `tests/vehicle-visual-lifecycle.test.js` pins the contract directly. A LOD swap disposes the old per-instance paint clone and releases the old root. `dispose()` is idempotent. A load that resolves after `dispose()` or after a newer LOD request is released and never attached.
- **Pedestrians and NPCs**: fixed slots (`AMBIENT_SLOTS + RESERVED_SLOTS`) recycled by `recycle()` and `expire()`. Hit reactors are disposed on recycle or expiry. 20 rounds of 8 simultaneous hits and seated death left no residue. Physics `bodies` stay at 18–20.
- **Gore decals, blood particles and chunks**: allocated once in the gore extension as fixed pools (`decals.max` splats, 256 wounds, 96 chunks). Oldest entries are overwritten.
- **Fire, smoke and fuel pools**: `fire-fx` allocates its meshes and lights once and caps flames, scorches and particles. `vehicle-fire.js` caps pools (`MAX_POOLS = 24`) and disposes `flow` systems on stop. 20 explosion chains, 20 burning cars and 20 wrecks added no resources.
- **Projectiles and tracers**: `weapon-view.js` reuses one flash and one tracer geometry.
- **Scene graph size**: node counts oscillate by scenario (about 1,800–3,200) with no upward trend. Chunk means in the 20-minute mixed run were 2,501, 2,796, 2,677 and 2,731.

## Coverage and limits

- Longest single session measured is 20 minutes, with five distinct configurations. Nothing longer than that was run.
- The churn mode uses the existing test fixtures. It does not play the ambient-crime or vehicle→pedestrian gore paths other agents are changing, so re-run `--mode churn` after those land.
- Not instrumented: audio nodes and CPU-side Web Audio buffers, and canvas elements outside the scene (HUD).
- The vendored extensions were reviewed for dispose gaps and none was found, so nothing needs to change in `GameSystems`.

## Reproduce

```
node scripts/t6a-b-leak-trace.mjs --seconds 1200                        # mixed play, prewarm on
node scripts/t6a-b-leak-trace.mjs --seconds 1200 --warmup off          # reproduces the original curve
node scripts/t6a-b-leak-trace.mjs --seconds 900 --mode churn           # lifecycle stress
node scripts/t6a-b-leak-trace.mjs --seconds 900 --perf off             # heap without the HUD ring buffer
```

Hold `.build-lock` and use a port other than 5401–5403 (the default is 5411).
