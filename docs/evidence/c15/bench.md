# C15 water: uncapped frame times

Real Chrome on the GPU (R3 farm), uncapped (`--disable-frame-rate-limit --disable-gpu-vsync`). Each scene runs for 10 s per tier:

- `harbourView`: a fixed camera over the harbour, the canal and the sea.
- `walk`: the player running along the quay road with real keys, the harbour on the right.
- `drive`: a car on the C13 route downtown, with no water in view. This is the cost of water that is off screen.

Command: `node scripts/c15-water-smoke.mjs --bench --tiers=minimal,low,medium,high --seconds=10`.

## A/B pair (the numbers to quote)

Before and after ran back to back on the same machine, on the same OpenCity master, 94240b9, with the same GameSystems
60c8e1f synced:

- **Before**: master without the C15 commits, so there is no water (`water` is not vendored). Job `jmxavcp68afb4`.
- **After**: master plus the C15 commits. Job `jmxavdckcd3fe`.

GPU: NVIDIA GeForce RTX 5090 (uncapped: --disable-frame-rate-limit --disable-gpu-vsync)

| Tier | Scene | before p50 / p95 / p99 (ms) | after p50 / p95 / p99 (ms) | Δ p50 | Δ p95 | frames before / after | >33 ms before / after |
|---|---|---|---|---|---|---|---|
| minimal | harbourView | 0.40 / 0.60 / 0.70 | 0.50 / 0.70 / 0.80 | +0.10 | +0.10 | 22411 / 20870 | 0 / 0 |
| minimal | walk | 0.60 / 0.90 / 1.10 | 0.60 / 0.90 / 1.10 | +0.00 | +0.00 | 16162 / 15023 | 0 / 0 |
| minimal | drive | 0.90 / 1.50 / 1.80 | 1.00 / 1.60 / 2.00 | +0.10 | +0.10 | 10006 / 9340 | 1 / 1 |
| low | harbourView | 0.50 / 0.60 / 0.80 | 0.50 / 0.70 / 0.80 | +0.00 | +0.10 | 21438 / 19323 | 0 / 0 |
| low | walk | 0.60 / 0.90 / 1.10 | 0.70 / 1.00 / 1.20 | +0.10 | +0.10 | 15278 / 13970 | 0 / 0 |
| low | drive | 1.20 / 2.00 / 2.40 | 1.30 / 2.10 / 2.60 | +0.10 | +0.10 | 7780 / 7247 | 0 / 0 |
| medium | harbourView | 0.60 / 0.70 / 0.90 | 0.60 / 0.80 / 1.00 | +0.00 | +0.10 | 17855 / 15948 | 0 / 0 |
| medium | walk | 0.70 / 1.00 / 1.20 | 0.80 / 1.10 / 1.30 | +0.10 | +0.10 | 13845 / 12652 | 0 / 0 |
| medium | drive | 1.80 / 2.90 / 3.80 | 1.80 / 2.90 / 3.40 | +0.00 | +0.00 | 5442 / 5408 | 0 / 0 |
| high | harbourView | 0.60 / 0.80 / 0.90 | 0.60 / 0.80 / 1.00 | +0.00 | +0.00 | 17094 / 15402 | 0 / 0 |
| high | walk | 0.80 / 1.10 / 1.40 | 0.80 / 1.20 / 1.40 | +0.00 | +0.10 | 12490 / 11626 | 0 / 0 |
| high | drive | 2.50 / 3.70 / 4.50 | 2.60 / 3.90 / 4.90 | +0.10 | +0.20 | 3757 / 3587 | 0 / 0 |

Harbour view render state (draw calls, triangles, linked programs):

| Tier | before calls / tris / programs | after calls / tris / programs |
|---|---|---|
| minimal | 32 / 85343 / 156 | 36 / 114617 / 163 |
| low | 38 / 115687 / 186 | 46 / 160081 / 194 |
| medium | 43 / 124203 / 146 | 52 / 196435 / 151 |
| high | 44 / 126647 / 146 | 56 / 227089 / 151 |

The water costs at most 0.1 ms at p50 on every tier and scene, which is the bench's resolution. At p95 it costs at most
0.1 ms, except for the HIGH drive at 0.2 ms. The mean frame time rises by 0.01 to 0.13 ms, and frame counts fall by the
same share. No new frame goes over 33 ms: the MINIMAL drive has one in both runs.

The harbour view adds 4 draw calls on MINIMAL and 12 on HIGH: the water surfaces, the beds and the effects each tier
turns on. Programs grow by 5 to 8, all of them prewarmed. On every tier, the player smoke checks that swimming, diving,
climbing out and sinking a car link no program during play. The shots smoke checks the same while the camera visits
every site.

Mean frame times (ms), before → after:

| Tier | harbourView | walk | drive |
|---|---|---|---|
| minimal | 0.447 → 0.479 | 0.620 → 0.666 | 1.011 → 1.083 |
| low | 0.467 → 0.518 | 0.655 → 0.716 | 1.296 → 1.396 |
| medium | 0.560 → 0.627 | 0.722 → 0.790 | 1.856 → 1.870 |
| high | 0.585 → 0.649 | 0.801 → 0.860 | 2.664 → 2.790 |

## Earlier runs (not quoted)

- **First A/B pair** (jobs `jmxaoq0qmcf02` and `jmxaori9f326d`, master 3f9e00a, before the blind-review fixes). The water
  cost the same: at most +0.1 ms at p50 and p95, and +0.02 to +0.14 ms on the mean. The fixes (foam lips, murk, wet
  bands, the backdrop, the waterline guard) did not change the cost.
- **A drifted pair** (`baseline-bench`, then `final-bench` about an hour later, on different masters). Here "after"
  came out faster than "before" (HIGH drive: 2.4 → 2.0 ms p50). That is machine drift, so only back-to-back pairs
  are quoted.
- **The P1 key-cap prompt** (4f0b714) moved the car action to `#vehicle-prompt[data-action]`, and the drive scene
  missed the seat on MEDIUM and HIGH until the smoke learned to settle and retry F. Two benches were discarded for
  this.
