# C15 water: uncapped frame times

Real Chrome on the GPU (R3 farm), uncapped (`--disable-frame-rate-limit --disable-gpu-vsync`). Each scene runs for 10 s per tier:

- `harbourView`: a fixed camera over the harbour, the canal and the sea.
- `walk`: the player walking the beach road.
- `drive`: a car driving the coast road.

Command: `node scripts/c15-water-smoke.mjs --bench --tiers=minimal,low,medium,high --seconds=10`.

## A/B pair (the numbers to quote)

Before and after ran back to back on the same machine. Both are on the same OpenCity master, 3f9e00a:

- **Before**: master with GameSystems c43ffc9 synced, without the C15 commits (no water). Job `jmxaoq0qmcf02`.
- **After**: master plus the C15 commits. Job `jmxaori9f326d`.

GPU: NVIDIA GeForce RTX 5090 (uncapped: --disable-frame-rate-limit --disable-gpu-vsync)

| Tier | Scene | before p50 / p95 / p99 (ms) | after p50 / p95 / p99 (ms) | Δ p50 | Δ p95 | frames before / after | >33 ms before / after |
|---|---|---|---|---|---|---|---|
| minimal | harbourView | 0.50 / 0.60 / 0.70 | 0.50 / 0.70 / 0.80 | +0.00 | +0.10 | 21921 / 20155 | 0 / 0 |
| minimal | walk | 0.60 / 0.90 / 1.00 | 0.70 / 0.90 / 1.10 | +0.10 | +0.00 | 16101 / 14680 | 0 / 0 |
| minimal | drive | 0.90 / 1.30 / 1.60 | 0.90 / 1.40 / 1.70 | +0.00 | +0.10 | 10279 / 10021 | 1 / 1 |
| low | harbourView | 0.50 / 0.70 / 0.80 | 0.50 / 0.70 / 0.80 | +0.00 | +0.00 | 20498 / 19076 | 0 / 0 |
| low | walk | 0.60 / 0.90 / 1.10 | 0.70 / 1.00 / 1.10 | +0.10 | +0.10 | 15371 / 14306 | 0 / 0 |
| low | drive | 1.00 / 1.70 / 2.00 | 1.10 / 1.80 / 2.10 | +0.10 | +0.10 | 9191 / 8455 | 0 / 0 |
| medium | harbourView | 0.60 / 0.80 / 0.90 | 0.60 / 0.80 / 0.90 | +0.00 | +0.00 | 17353 / 16185 | 0 / 0 |
| medium | walk | 0.70 / 0.90 / 1.10 | 0.70 / 1.00 / 1.30 | +0.00 | +0.10 | 14472 / 13333 | 0 / 0 |
| medium | drive | 1.30 / 2.40 / 3.00 | 1.40 / 2.30 / 2.70 | +0.10 | -0.10 | 7053 / 6960 | 0 / 0 |
| high | harbourView | 0.60 / 0.80 / 0.90 | 0.70 / 0.90 / 1.00 | +0.10 | +0.10 | 16783 / 14888 | 0 / 0 |
| high | walk | 0.70 / 1.00 / 1.20 | 0.80 / 1.00 / 1.20 | +0.10 | +0.00 | 13619 / 12576 | 0 / 0 |
| high | drive | 1.90 / 2.60 / 3.10 | 2.00 / 2.70 / 3.40 | +0.10 | +0.10 | 5100 / 4797 | 0 / 0 |

Harbour view render state (draw calls, triangles, linked programs):

| Tier | before calls / tris / programs | after calls / tris / programs |
|---|---|---|
| minimal | 31 / 85443 / 155 | 35 / 114681 / 161 |
| low | 37 / 115787 / 186 | 45 / 160109 / 193 |
| medium | 40 / 123423 / 148 | 49 / 195559 / 152 |
| high | 41 / 124635 / 148 | 53 / 224969 / 152 |

The water costs at most 0.1 ms at p50 and p95 on every tier and scene, which is the bench's resolution. The mean frame
time rises by 0.02 to 0.14 ms (1 to 13 %). The largest rises are the HIGH harbour view (0.60 to 0.67 ms) and the LOW
drive (1.09 to 1.20 ms). The frame counts fall by the same share. No new frame goes over 33 ms: MINIMAL drive has one in
both runs.

The harbour view adds 4 draw calls on MINIMAL and up to 12 on HIGH: the water surfaces and the effects each tier
turns on. Programs grow by 4 to 7, and all of them are prewarmed. The player smoke checks on every tier that swimming, diving,
climbing out and sinking a car link no program in the frame.

Mean frame times (ms), before → after:

| Tier | harbourView | walk | drive |
|---|---|---|---|
| minimal | 0.457 → 0.497 | 0.622 → 0.682 | 0.982 → 1.007 |
| low | 0.489 → 0.524 | 0.651 → 0.700 | 1.089 → 1.197 |
| medium | 0.576 → 0.618 | 0.692 → 0.751 | 1.435 → 1.454 |
| high | 0.596 → 0.673 | 0.735 → 0.795 | 1.965 → 2.109 |

## Earlier pair (drifted, not quoted)

`baseline-bench` (wt-base, before) and `final-bench` (wt-water, after) ran about an hour apart on the 5090. They were on
different masters, with other jobs in between. In that pair "after" came out faster than "before" (for example drive
on HIGH: 2.4 to 2.0 ms p50). That is machine drift, not a water gain, so the A/B pair above replaced it.

GPU: NVIDIA GeForce RTX 5090 (uncapped: --disable-frame-rate-limit --disable-gpu-vsync)

| Tier | Scene | before p50 / p95 / p99 (ms) | after p50 / p95 / p99 (ms) | Δ p50 | Δ p95 | frames before / after | >33 ms before / after |
|---|---|---|---|---|---|---|---|
| minimal | harbourView | 0.60 / 0.70 / 0.80 | 0.50 / 0.70 / 0.80 | -0.10 | +0.00 | 17484 / 20388 | 0 / 0 |
| minimal | walk | 0.70 / 1.00 / 1.20 | 0.70 / 0.90 / 1.10 | +0.00 | -0.10 | 13110 / 14946 | 0 / 0 |
| minimal | drive | 1.10 / 1.80 / 2.10 | 0.90 / 1.40 / 1.80 | -0.20 | -0.40 | 8459 / 9859 | 0 / 1 |
| low | harbourView | 0.60 / 0.80 / 0.90 | 0.50 / 0.70 / 0.80 | -0.10 | -0.10 | 16431 / 19311 | 0 / 0 |
| low | walk | 0.80 / 1.00 / 1.20 | 0.70 / 0.90 / 1.10 | -0.10 | -0.10 | 12615 / 14583 | 0 / 0 |
| low | drive | 1.30 / 2.10 / 2.40 | 1.10 / 1.80 / 2.10 | -0.20 | -0.30 | 7337 / 8448 | 0 / 0 |
| medium | harbourView | 0.70 / 0.90 / 1.00 | 0.60 / 0.80 / 0.90 | -0.10 | -0.10 | 13738 / 16212 | 0 / 0 |
| medium | walk | 0.80 / 1.10 / 1.30 | 0.70 / 1.00 / 1.20 | -0.10 | -0.10 | 11656 / 13389 | 0 / 0 |
| medium | drive | 1.70 / 3.00 / 3.50 | 1.30 / 2.40 / 2.90 | -0.40 | -0.60 | 5317 / 6724 | 0 / 0 |
| high | harbourView | 0.80 / 0.90 / 1.00 | 0.60 / 0.90 / 1.00 | -0.20 | +0.00 | 13090 / 15282 | 0 / 0 |
| high | walk | 0.90 / 1.10 / 1.30 | 0.80 / 1.00 / 1.20 | -0.10 | -0.10 | 11030 / 12736 | 0 / 0 |
| high | drive | 2.40 / 3.30 / 3.70 | 2.00 / 2.80 / 3.30 | -0.40 | -0.50 | 4027 / 4761 | 0 / 0 |

Harbour view render state (draw calls, triangles, linked programs):

| Tier | before calls / tris / programs | after calls / tris / programs |
|---|---|---|
| minimal | 31 / 85443 / 155 | 35 / 114681 / 161 |
| low | 37 / 115787 / 186 | 45 / 160109 / 193 |
| medium | 40 / 123423 / 148 | 49 / 195559 / 152 |
| high | 41 / 124635 / 148 | 53 / 224969 / 152 |
