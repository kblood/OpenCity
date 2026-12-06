# C15 water: uncapped frame times

Real Chrome on the GPU (R3 farm), uncapped (`--disable-frame-rate-limit --disable-gpu-vsync`). Each scene runs for 10 s per tier:

- `harbourView`: a fixed camera over the harbour, the canal and the sea.
- `walk`: the player running along the quay road with real keys, the harbour on the right.
- `drive`: a car on the C13 route downtown, with no water in view. This is the cost of water that is off screen.

Command: `node scripts/c15-water-smoke.mjs --bench --tiers=minimal,low,medium,high --seconds=10`.

## A/B pair (the numbers to quote)

Before and after ran back to back on the same machine, on the same OpenCity master, 128921c, with the same GameSystems
38410da synced:

- **Before**: master without the C15 commits, so there is no water (`water` is not vendored). Job `jmxazym710cbc`.
- **After**: master plus the C15 commits. Job `jmxazz5hk28b7`. The same job then ran `--player` on every tier: 32 of 32
  checks pass.

GPU: NVIDIA GeForce RTX 5090 (uncapped: --disable-frame-rate-limit --disable-gpu-vsync)

| Tier | Scene | before p50 / p95 / p99 (ms) | after p50 / p95 / p99 (ms) | Δ p50 | Δ p95 | frames before / after | >33 ms before / after |
|---|---|---|---|---|---|---|---|
| minimal | harbourView | 0.50 / 0.60 / 0.70 | 0.50 / 0.70 / 0.80 | +0.00 | +0.10 | 21425 / 19412 | 0 / 0 |
| minimal | walk | 0.70 / 0.90 / 1.10 | 0.70 / 0.90 / 1.10 | +0.00 | +0.00 | 14740 / 13866 | 0 / 0 |
| minimal | drive | 0.90 / 1.40 / 1.60 | 1.00 / 1.40 / 1.70 | +0.10 | +0.00 | 9885 / 9690 | 1 / 1 |
| low | harbourView | 0.50 / 0.70 / 0.80 | 0.60 / 0.70 / 0.90 | +0.10 | +0.00 | 19306 / 17832 | 0 / 0 |
| low | walk | 0.70 / 1.00 / 1.20 | 0.80 / 1.00 / 1.20 | +0.10 | +0.00 | 13849 / 13039 | 0 / 0 |
| low | drive | 1.40 / 2.00 / 2.40 | 1.50 / 2.00 / 2.50 | +0.10 | +0.00 | 6830 / 6405 | 0 / 0 |
| medium | harbourView | 0.60 / 0.80 / 1.00 | 0.70 / 0.90 / 1.00 | +0.10 | +0.10 | 15461 / 14196 | 0 / 0 |
| medium | walk | 0.80 / 1.10 / 1.30 | 0.90 / 1.10 / 1.30 | +0.10 | +0.00 | 12064 / 11253 | 0 / 0 |
| medium | drive | 2.20 / 3.10 / 3.70 | 2.20 / 3.10 / 4.00 | +0.00 | +0.00 | 4346 / 4290 | 0 / 0 |
| high | harbourView | 0.70 / 0.90 / 1.00 | 0.80 / 1.00 / 1.10 | +0.10 | +0.10 | 14187 / 12995 | 0 / 0 |
| high | walk | 0.90 / 1.20 / 1.50 | 1.00 / 1.20 / 1.50 | +0.10 | +0.00 | 10771 / 10163 | 0 / 0 |
| high | drive | 3.00 / 3.90 / 4.80 | 3.10 / 4.20 / 5.30 | +0.10 | +0.30 | 3204 / 3089 | 0 / 0 |

Harbour view render state (draw calls, triangles, linked programs):

| Tier | before calls / tris / programs | after calls / tris / programs |
|---|---|---|
| minimal | 32 / 85343 / 159 | 36 / 114617 / 166 |
| low | 38 / 115687 / 190 | 46 / 160081 / 198 |
| medium | 43 / 124203 / 152 | 52 / 196435 / 157 |
| high | 44 / 126647 / 152 | 56 / 227089 / 157 |

The water costs at most 0.1 ms at p50 on every tier and scene, which is the bench's resolution. At p95 it costs at most
0.1 ms, except for the HIGH drive at 0.3 ms. The mean frame time rises by 0.02 to 0.12 ms, and frame counts fall by 1 to
9 %. No new frame goes over 33 ms: the MINIMAL drive has one in both runs.

The harbour view adds 4 draw calls on MINIMAL and 12 on HIGH: the water surfaces, the beds and the effects each tier
turns on. Programs grow by 5 to 8, all of them prewarmed. On every tier, the player smoke checks that swimming, diving,
climbing out and sinking a car link no program during play. The shots smoke checks the same while the camera visits
every site.

Mean frame times (ms), before → after:

| Tier | harbourView | walk | drive |
|---|---|---|---|
| minimal | 0.467 → 0.515 | 0.679 → 0.722 | 1.021 → 1.042 |
| low | 0.518 → 0.561 | 0.723 → 0.768 | 1.464 → 1.562 |
| medium | 0.647 → 0.704 | 0.829 → 0.889 | 2.302 → 2.334 |
| high | 0.705 → 0.770 | 0.929 → 0.985 | 3.129 → 3.249 |

Two changes came after this pair and are not in it: GameSystems 7d22570 (the bed's bank colour, one `mix` per bed pixel)
and the pond's 0.5 m bed grid (3,456 bed triangles instead of 864, one draw call as before).

## Earlier runs (not quoted)

- **Second A/B pair** (jobs `jmxavcp68afb4` and `jmxavdckcd3fe`, master 94240b9, GameSystems 60c8e1f, before the
  second review's polish). The same cost: at most +0.1 ms at p50 and +0.2 ms at p95, and +0.01 to +0.13 ms on the mean.
- **First A/B pair** (jobs `jmxaoq0qmcf02` and `jmxaori9f326d`, master 3f9e00a, before the blind-review fixes). The water
  cost the same: at most +0.1 ms at p50 and p95, and +0.02 to +0.14 ms on the mean. The fixes (foam lips, murk, wet
  bands, the backdrop, the waterline guard) did not change the cost.
- **A drifted pair** (`baseline-bench`, then `final-bench` about an hour later, on different masters). Here "after"
  came out faster than "before" (HIGH drive: 2.4 → 2.0 ms p50). That is machine drift, so only back-to-back pairs
  are quoted.
- **The P1 key-cap prompt** (4f0b714) moved the car action to `#vehicle-prompt[data-action]`, and the drive scene
  missed the seat on MEDIUM and HIGH until the smoke learned to settle and retry F. Two benches were discarded for
  this.
