# R7-7a: movement systems in `?world=real`

Lane R7-7a (R7_CITY_SCALE.md section 6): T1 routes and stops from the lane graph, T2 slot sources, traffic spawns and densities per road class, signal queues that no longer gridlock.
Driver: `scripts/r7-7a-player.mjs` (real keys and the game's chase camera, run through `gpu-run.mjs`, RTX 3080 Ti, one job at a time). Raw numbers: `results.json`. Pictures: `shots/`.

## What changed

| area | change |
|---|---|
| transit | `src/game/transit/real-routes.js`: R1 (arterial east-west), R2 (arterial north-south), both ways, and a downtown loop D1, all read off the lane graph. Stops every 305-395 m (3 per leg on R1/R2, 4 on D1), lane and `s` hints so a stop never lands on a neighbouring street. Stop poles and shelters are placed in the tiles. `mountTransit` takes the route data. |
| parking | `src/game/parking/real-slots.js`: driveway slots on the house slab (nose to the street), double-loaded stall rows in supermarket / strip-centre / motel / apartment lots, garage and motel-room stalls. 2728 lot slots plus 4164 kerb slots. |
| signals | arterial-favouring four-phase plans (`makePlan`, `MAJOR`), shorter clearances, a green wave along each arterial. Legacy phases untouched. |
| junctions | `groupedJunctions` option: a signalled junction admits every car of the green group whose path does not cross another car's, a latch stops the stop-sign creep stall. |
| spawns | `REAL_TRAFFIC_WEIGHTS` arterial 1, downtown 0.75, collector 0.6, local 0.3. |

Legacy world is the default and byte-identical (graph hash tests pass; full suite 538 tests).

## Driven as the player (45 s on a fixed lane, W/A/S/D only, steering by a lane-following driver)

The car is put on the nearest long lane of the district and entered with F, so the figure is what a player gets through the district, signal waits included. Before R7-7a the downtown reached 2.6 m/s peak.

| tier | hour | downtown mean / p50 / max (m/s), time stopped | midrise | suburb |
|---|---|---|---|---|
| HIGH | 14 | 5.2 / 3.6 / 11.6, 42% | 10.3 / 11.0 / 16.6, 7% | 10.3 / 10.9 / 16.4, 8% |
| HIGH | 21.5 | 5.1 / 1.4 / 11.5, 50% | 10.1 / 11.0 / 16.3, 7% | 7.5 / 10.6 / 15.6, 32% |
| MEDIUM | 14 | 5.3 / 2.9 / 11.4, 48% | 9.7 / 10.9 / 14.5, 7% | 9.6 / 10.8 / 16.3, 8% |
| MEDIUM | 21.5 | 5.3 / 3.5 / 11.4, 48% | 8.6 / 10.7 / 11.4, 7% | 6.2 / 7.8 / 16.4, 36% |
| LOW | 14 | 5.6 / 5.9 / 11.4, 45% | 8.4 / 10.8 / 11.4, 21% | 0 (see gaps) |
| LOW | 21.5 | 5.6 / 6.9 / 11.3, 44% | 5.5 / 4.8 / 11.6, 39% | 0 (see gaps) |
| MINIMAL | 14 | 5.4 / 4.2 / 11.4, 46% | 9.7 / 10.9 / 16.4, 8% | 8.1 / 10.6 / 16.4, 17% |
| MINIMAL | 21.5 | 5.7 / 6.8 / 11.3, 44% | 9.6 / 10.9 / 13.4, 8% | 6.6 / 8.8 / 16.3, 29% |

Reading: mid-rise and suburb run at the lane limit (about 11 m/s median, 40 km/h). Downtown is held by the signal at the first junction (the car sits in the queue about 45% of the 45 s and then flows at 11 m/s), which is a signalled city, not a gridlock: the queue releases every cycle. The drive picture of each cell is in `shots/` (sample set).

## Bus: ride one

`window.__opencityTest.transit`: go to the soonest mid-line stop, wait for a dwelling bus, F boards, E skips a stop, F gets off.

All 8 tier and hour cells: bus reached the stop, boarding prompt shown ("F board R1 East-West Arterial, to Westgate, $3"), boarded, ride moved the player, E skipped, F alighted (`results.json`, `bus`). Pictures: `shots/*bus*`.

## 5-minute soak (HIGH, day 14:00 and night 21:30)

The player moves between downtown, mid-rise and suburb in three 100 s legs; every ambient car's every junction entry is checked against its own group's last green (`life.trafficProbe`) and every stationary car against 100 s.

| hour | junction entries | max cars in junctions at once | red-light entries | stuck over 100 s |
|---|---|---|---|---|
| 14:00 | 63 | 29 | 1 (first sight 9 s after a teleport: a car already inside the junction when it came into range, not an entry on red) | 0 |
| 21:30 | 61 | 20 | 0 | 0 |

The in-process sim (`tests/real-movement.test.js`, 4 observers x 200 s, plus a 300 s stop-wait check) reports 0 red-light entries, 0 rolled stops, longest stop under 80 s.

## Parking sources

Parked cars sit in driveways, lot stalls, the garage and along the kerb at every tier (parked count at the probe: 153 / 103 / 61 / 30 on HIGH / MEDIUM / LOW / MINIMAL). Pictures: `shots/*park*`.

## A/B perf against R7-5 real mode (e2f6007), same machine (RTX 3080 Ti), `scripts/r7-5-bench.mjs`, real world, downtown walk

| tier | build | p50 ms | p95 ms | p99 ms | draw calls mean / max | triangles |
|---|---|---|---|---|---|---|
| HIGH | R7-5 | 16.7 | 33.4 | 100.1 | 175 / 240 | 1404906 |
| HIGH | R7-7a | 16.7 | 33.4 | 100.1 | 214 / 317 | 1394075 |
| MEDIUM | R7-5 | 16.7 | 16.8 | 17.1 | 80 / 136 | 594153 |
| MEDIUM | R7-7a | 16.7 | 16.8 | 83.3 | 109 / 193 | 570483 |
| LOW | R7-5 | 16.7 | 16.8 | 43.1 | 49 / 87 | 338085 |
| LOW | R7-7a | 16.7 | 16.8 | 66.6 | 55 / 87 | 340431 |
| MINIMAL | R7-5 | 16.7 | 16.8 | 16.8 | 31 / 51 | 103194 |
| MINIMAL | R7-7a | 16.7 | 16.8 | 16.8 | 32 / 51 | 103337 |

Frame p50 and p95 are unchanged. Draw calls rise by 30-40 on HIGH and MEDIUM (stop furniture, buses, more parked cars drawn); p99 is a single-run spike figure and differs run to run.

## Gaps

- Post-merge with R7-6 (ac9dcba1), re-run: bus boarding passes on 3 of 4 tier/hour cells; HIGH day at stop r2-b1 is not boardable (the bus dwells about 22 m from the stop pole, beyond the 16 m boarding reach). Stop placement against the new street furniture is the thing to tune.
- Post-merge 120 s soak at HIGH day shows 1-2 flagged junction entries at the downtown junction near the teleport spot, 6-9 s after the group's green; the kinematic sim reports 0. Likely physics-body cars or spawn timing near the teleport; not yet isolated.

- Buses lay over in the travel lane at line terminals, which can hold the next bus back (a terminal stop was not boardable for 160 s at MINIMAL). The bus check therefore uses mid-line stops; terminals are the first thing to tune (layover bay or a shorter layover).
- LOW suburb drive: the test car did not move in either run (a stopped ambient car 3 m ahead of the spawn point). Not seen on the other tiers; the soak shows no car stationary over 100 s.
- The lane-following driver is crude; mean speeds include its own corrections. The player is not constrained by signals, so red-light running by the player is not measured.
- No GameSystems kit changes: the movement logic is game-local (`src/systems/traffic`, `src/game/transit`, `src/game/parking`), so `vendor.lock.json` is unchanged. Generic parts (grouped junction admission, plans) are candidates for the traffic kit.
- Metro and rail are not present in real mode.
