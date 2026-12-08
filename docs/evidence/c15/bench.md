# C15 water: uncapped frame times

Real Chrome on the GPU (R3 farm), uncapped (`--disable-frame-rate-limit --disable-gpu-vsync`). Each scene runs for 10 s per tier:

- `harbourView`: a fixed camera over the harbour, the canal and the sea.
- `walk`: the player running along the quay road with real keys, the harbour on the right.
- `drive`: a car on the C13 route downtown, with no water in view. This is the cost of water that is off screen.

Command: `node scripts/c15-water-smoke.mjs --bench --tiers=minimal,low,medium,high --seconds=10`.

## A/B pair (the numbers to quote)

Before and after ran back to back on the same machine, on the same OpenCity master, 20e90de (with B9-1's buildings), with
the same GameSystems 2238387 synced:

- **Before**: master without the C15 commits, so there is no water (`water` is not vendored). Job `jmxb7dzje50cd`.
- **After**: master merged into the C15 branch (2c862fb). Job `jmxb7eiwe75f2`. The same job then ran `--player` (32 of
  32 checks) and `--shots` (4 of 4) on every tier.

GPU: NVIDIA GeForce RTX 5090 (uncapped: --disable-frame-rate-limit --disable-gpu-vsync)

| Tier | Scene | before p50 / p95 / p99 (ms) | after p50 / p95 / p99 (ms) | Δ p50 | Δ p95 | frames before / after | >33 ms before / after |
|---|---|---|---|---|---|---|---|
| minimal | harbourView | 0.60 / 0.70 / 0.80 | 0.60 / 0.80 / 0.90 | +0.00 | +0.10 | 17264 / 15344 | 0 / 0 |
| minimal | walk | 0.80 / 1.00 / 1.20 | 0.80 / 1.10 / 1.30 | +0.00 | +0.10 | 12619 / 11583 | 0 / 0 |
| minimal | drive | 1.10 / 1.60 / 1.90 | 1.10 / 1.60 / 2.00 | +0.00 | +0.00 | 8560 / 8248 | 1 / 1 |
| low | harbourView | 0.60 / 0.80 / 0.90 | 0.70 / 0.90 / 1.00 | +0.10 | +0.10 | 15524 / 13980 | 0 / 0 |
| low | walk | 0.80 / 1.10 / 1.20 | 0.90 / 1.10 / 1.30 | +0.10 | +0.00 | 11952 / 11284 | 0 / 0 |
| low | drive | 1.50 / 2.20 / 2.60 | 1.60 / 2.20 / 2.70 | +0.10 | +0.00 | 6478 / 6101 | 0 / 0 |
| medium | harbourView | 0.80 / 1.00 / 1.10 | 0.80 / 1.00 / 1.20 | +0.00 | +0.00 | 12530 / 11930 | 0 / 0 |
| medium | walk | 1.00 / 1.20 / 1.40 | 1.00 / 1.30 / 1.50 | +0.00 | +0.10 | 10141 / 9736 | 0 / 0 |
| medium | drive | 2.50 / 3.40 / 4.10 | 2.50 / 3.70 / 4.90 | +0.00 | +0.30 | 3943 / 3730 | 0 / 0 |
| high | harbourView | 0.80 / 1.00 / 1.20 | 0.90 / 1.10 / 1.30 | +0.10 | +0.10 | 11703 / 10901 | 0 / 0 |
| high | walk | 1.00 / 1.30 / 1.70 | 1.10 / 1.40 / 1.80 | +0.10 | +0.10 | 9326 / 8605 | 0 / 0 |
| high | drive | 3.40 / 4.70 / 6.00 | 3.50 / 4.90 / 6.40 | +0.10 | +0.20 | 2790 / 2682 | 0 / 0 |

Harbour view render state (draw calls, triangles, linked programs):

| Tier | before calls / tris / programs | after calls / tris / programs |
|---|---|---|
| minimal | 32 / 84191 / 172 | 36 / 114641 / 180 |
| low | 38 / 113251 / 203 | 45 / 159541 / 211 |
| medium | 43 / 121383 / 159 | 52 / 196003 / 165 |
| high | 44 / 123827 / 159 | 56 / 227041 / 165 |

The water costs at most 0.1 ms at p50 on every tier and scene, which is the bench's resolution. At p95 it costs at most
0.1 ms, except for the drive on MEDIUM (+0.3 ms) and HIGH (+0.2 ms). The mean frame time rises by 0.04 to 0.14 ms, and
frame counts fall by 4 to 11 %. No new frame goes over 33 ms: the MINIMAL drive has one in both runs.

The harbour view adds 4 draw calls on MINIMAL and 12 on HIGH: the water surfaces, the beds and the effects each tier
turns on. The 22 ladders are batched into the city's structure boxes and add none. Programs grow by 6 to 8, all of them
prewarmed. On every tier, the player smoke checks that swimming, diving, climbing out and sinking a car link no program
during play. The shots smoke checks the same while the camera visits every site.

Mean frame times (ms), before → after:

| Tier | harbourView | walk | drive |
|---|---|---|---|
| minimal | 0.580 → 0.652 | 0.794 → 0.864 | 1.180 → 1.226 |
| low | 0.645 → 0.716 | 0.837 → 0.887 | 1.548 → 1.639 |
| medium | 0.798 → 0.839 | 0.987 → 1.027 | 2.565 → 2.680 |
| high | 0.855 → 0.917 | 1.072 → 1.163 | 3.585 → 3.729 |

Changes after this pair (round-4 fixes, GameSystems c38fbfb): the pond and fen sheen (a multiply-add per water pixel),
a bank's rain darkening (a multiply per bed pixel), the storm fog colour and the lido walls 3 cm further in. None adds a
draw call, a program or a texture read.

## Earlier runs (not quoted)

- **Third A/B pair** (jobs `jmxazym710cbc` and `jmxazz5hk28b7`, master 128921c, GameSystems 38410da, before the third
  review's fixes). At most +0.1 ms at p50 and +0.3 ms at p95 (HIGH drive), and +0.02 to +0.12 ms on the mean.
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
