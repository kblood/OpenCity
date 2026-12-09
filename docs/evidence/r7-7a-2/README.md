# R7-7a-2: closing the R7-7a gaps (`?world=real`)

Player-driven matrix (`scripts/r7-7a-player.mjs --modes drive,bus,soak`, 4 tiers x day 14:00 / night 21:30, 120 s soak per cell) on the farm, RTX 3080 Ti. Raw data: `player.json`; pictures: `shots/` (97).

## Changes
- Signals: real cycle 69 s to 49 s (arterial 21 s / cross 8 s, even junctions 12 s, protected lefts 3.1 s).
- Spawns: no new car on a lane with a stopped car within 90 m downstream, none on a lane running the player's way within 160 m ahead of a moving player, none within 28 m of a signal (the first cars after a teleport entered on red at 4-7 m/s: 3 flags in the previous soak).
- `traffic.clearAhead`: taking a car removes stopped ambient cars within 15 m ahead of it (and not moving cars, buses, pursuit cars).
- Buses: a bus dwelling at a line terminal pulls 3.2 m out of the travel lane (layby) and drops out of the lane queue; the stop's lane and distance are kept with the edge map (`map.places`) so a bus halts at the stop itself.
- Tests: all stops are reached within 9 m of the pole (headless), terminal layby, `clearAhead`.

## Results
| gap | result |
|---|---|
| red-light flags | 0 in all 8 soak cells (was 1-3 per 120 s); 0 stuck cars |
| bus | boarded, ridden, skipped, alighted in all 8 cells; stop within 5 m of the player |
| terminal layover | layby covered by a unit test; the browser bus test uses mid-line stops |
| downtown hold | not met (see below) |
| LOW suburb | one LOW cell was still held (0.67-0.76 of 45 s) |

Held fraction (speed < 1 m/s) in the 45 s drive, per tier (day / night): downtown HIGH 0.71 / 0.49, MEDIUM 0.07 / 0.62, LOW 0.45 / 0.46, MINIMAL 0.63 / 0.63; midrise 0.06-0.14 everywhere (about 10 m/s); suburb 0.07-0.76.

## Perf A/B, same machine (RTX 3080 Ti), real world, downtown walk (`scripts/r7-5-bench.mjs`)
Baseline is master before this lane (37f415f2); lane is this branch.

| tier | build | p50 | p95 | p99 | draw calls mean / max | triangles |
|---|---|---|---|---|---|---|
| HIGH | base | 16.7 | 33.7 | 133.8 | 208 / 257 | 1452457 |
| HIGH | lane | 16.7 | 33.4 | 116.8 | 239 / 284 | 1453631 |
| MEDIUM | base | 16.7 | 16.8 | 17.1 | 84 / 147 | 561905 |
| MEDIUM | lane | 16.7 | 33.5 | 83.8 | 107 / 175 | 568251 |
| LOW | base | 16.7 | 16.9 | 33.4 | 68 / 105 | 408003 |
| LOW | lane | 16.7 | 16.8 | 33.4 | 68 / 106 | 406171 |
| MINIMAL | base | 16.7 | 16.8 | 17.7 | 47 / 65 | 181331 |
| MINIMAL | lane | 16.7 | 17.0 | 18.6 | 47 / 65 | 181472 |

Draw calls: +31 HIGH, +23 MEDIUM, 0 on LOW and MINIMAL. The stop furniture is not the cause: it is pushed into each tile's "Building masses" instanced batch (one draw per tile, no extra calls). The rise follows the tiers where buses are drawn near the player (near radius 260 / 220 m on HIGH / MEDIUM against 160 / 110 m), so it is the bus visuals; parked cars do not explain it (LOW draws 61 of them with no rise). Instancing bus parts belongs to the vehicle-render kit. MEDIUM p95 33.5 against 16.8 is a single-run spike figure.

## Gaps
- Downtown hold stays high from a standing start (0.45-0.71 on 3 of 4 tiers): the drive begins in the queue of the first signal, and the signal retiming alone changed the offline measure from 0.46 to 0.41 (over 150 s) and 0.28 to about 0.36 (first 45-60 s). Spawn density barely moves it (0.36 at full density, 0.32 at 0.3). Real relief needs actuated signals (arterial rests on green until a cross-street car is detected), which `signalPhase(time)` as a pure function cannot express.
- Spawn path cap and queue skip are in place; neither measurably cut the offline hold.
- LOW and MINIMAL suburb cells can still hold the test car (a queue ahead beyond 15 m).
- At LOW and MINIMAL the chase camera shows the player figure crouched on the road where the car should be (HUD speed 38-39 km/h): a vehicle-render LOD issue, not caused by this lane, not fixed here.
- The r2-b1 bus dwelling 22 m away is not reproduced after the merge; the stop is boardable in all cells now, and the headless test pins the dwell point within 9 m of every pole.
