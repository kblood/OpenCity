# OpenCity T4 independent test report

Date: 2026-12-01
Tested commit: `a6966b562013acda52c9dfc5eea33643544094e6`
Environment: Windows, Chrome 158.0.8127.88, 1280×800, ANGLE SwiftShader. All frame timings below describe software rendering, not GPU or headset performance.

## Baseline

| Check | Result |
|---|---|
| `npm run sync -- --check` | Pass: 0 differences across 17 extensions and synced assets. |
| `node --test` | Pass: 37 passed, 0 failed. |
| `npm run build` | Pass: 167 modules. Existing warnings: unresolved runtime asset URL, externalized `node:worker_threads`, and 1.397 MB minified entry chunk. |
| `npm run test:browser` | Pass: all 37 checks, zero page/console/asset errors. |

The legacy browser slice passed 25 checks, the life slice passed 5 checks, and the scenario slice passed 9 checks. The combined full smoke then passed all 37 checks.

## P2–P4 scenarios

The scenario API passed both exit-side cases (wall and one blocked side) and preserved the seat when both exits were blocked. Burning and destroyed vehicles refused entry. Incoming damage interrupted a locked-car break-in. The player exited a roof-overturned car; G righted a side-overturned player car, and a civilian AI righted its side-overturned car. Lethal damage while seated cleared the driver seat and returned the player on foot with 100 health. The API seeded wanted levels 0 through 5. A four-car ignition chain destroyed all four vehicles.

The clean combined four-car chain sample contained 39 intervals: **266.9 ms median, 316.9 ms P95, 383.6 ms maximum**. An earlier overlapping browser run reached 1,583.8 ms; that outlier is likely affected by SwiftShader contention and is not the isolated result. The clean run still shows a 384 ms chain frame.

A separate one-car blast placed the player 5 m from the explosion. Armor fell from 40 to 13.56 and health from 100 to 85.76; the player survived. This confirms player damage at 5 m. The fixture API does not expose a way to place a living NPC at a controlled blast distance, so NPC blast falloff remains open.

Twelve simultaneous HIGH-tier hits reached the configured peak of 3 ragdolls and 96 blood particles. The settled decal count was 15 against a cap of 24. Civilian and police tire scenarios each stopped the moving car, ejected its driver, and saved/restored the punctured tire. Civilian speed fell from 2.00 m/s to 0.0022 m/s; police speed fell from 5.08 m/s to 0.0018 m/s. Both wheels lost 7.48 cm of radius and rendered rubber at 78% scale. Tire damage was 0.28 for civilian traffic and 0.52 for police traffic.

The life slice recorded one civilian carjack with a hit reaction and 3.58 m/s stolen-car speed. That fixture reported no fight, passenger, or police occupant. A witnessed shot made pedestrians flee, a police car arrived at 31.16 m, and moving beyond the search area cleared the wanted state. Its 60.32-second LOW traffic sample completed 18 junction movements with zero gridlock recoveries.

Quick-save/load during an active engine fire also passed on a dedicated browser check. The engine fire remained active after restore; chassis health `0.39`, engine damage `0.7625`, front-zone damage `0.8235`, and fuel `28.0 L` matched the saved snapshot. No page errors occurred.

A dedicated **300-second LOW traffic run** completed 95 junction movements. Fourteen intersections carried traffic, traffic stayed at the LOW target of 9 after startup, and there were 30 spawns, 21 despawns, and zero recovery events. An oriented 2D car-footprint check sampled 3,987 browser frames and found no overlaps; the minimum center distance was 2.65 m. This checks sampled geometry for collision candidates, not continuous physics or right-of-way for every movement. Unit tests cover signal phase separation and the pedestrian all-red phase; browser phase conflicts were not independently inspected.

## P4 traffic and soak

The ten-minute active soak ran for 605.4 seconds (619.2 seconds of game simulation), with traffic, pedestrians, pointer capture, and a three-star start. It recorded 60 samples and zero page errors. At the end, HIGH traffic had 22 active vehicles; across the run it recorded 31 spawns, 9 despawns, 19 completed junction movements, and 3 recovery events. The wanted level reached two roadblocks, then decayed to zero after about 75 seconds; police were not active for the remainder of the soak.

| Resource | First sample | Range | Final | Observation |
|---|---:|---:|---:|---|
| Renderer geometries | 132 | 132–349 | 349 | Warmed to 280 by 35 s and held near 281 through 509 s, then rose by 68 at about 539 s and stayed there. The late increase needs profiling; it is not confirmed as a leak. First file to inspect: `src/game/city/life-view.js`. |
| Renderer textures | 266 | 266–440 | 440 | Reached 440 by 35 s and remained stable. |
| Renderer materials | 222 | 222–337 | 286 | Fluctuated as traffic visuals were recycled/disposed; no monotonic growth. |
| WebGL program proxy | 24 | 24–26 | 26 | Reached 26 by 25 s and remained stable. |
| JS heap after samples / final forced GC | 33.2 MB | 33.2–63.6 MB | 45.8 MB | Variable; no rising trend in the final samples. |
| Physics bodies | 13 | 13–22 | 17 | Bounded during traffic and police activity. |
| Event listener registrations | 6 window / 8 document / 160 other | unchanged | unchanged | No registration growth detected. |

The browser rendered 1,673 frames during the soak (about 2.8 frames/s), so the simulation remained active but this software-rendered run is not a performance target. Traffic actor count peaked at 28 while police and two roadblocks were active, then settled to the 22-car HIGH civilian target. The pedestrian simulation held 12 live actor slots and 56 population records (49 statistical records); visible nearby pedestrians varied with the player's movement.

The Node life benchmark simulated 180 seconds per tier at 60 ticks/s. It recorded 143 / 98 / 60 / 35 junction traversals for HIGH / MEDIUM / LOW / MINIMAL, with zero gridlock recoveries in each run. Its total scheduler work was 0.03212 / 0.02733 / 0.01020 / 0.00724 ms per virtual frame, respectively. These core-system measurements exclude browser rendering, character animation, and rigid-body physics.

## SwiftShader frame times

Short frame samples (median / P95 / sample count) in milliseconds:

| Tier | Walking | Driving | Combat aim with ambient pedestrians | Live traffic and pedestrians |
|---|---:|---:|---:|---:|
| HIGH | 334.5 / 342.6 / 4 | 431.6 / 443.9 / 5 | 355.0 / 398.0 / 8 | 778.3 / 845.0 / 4 |
| MEDIUM | 348.4 / 348.4 / 3 | 234.3 / 248.5 / 9 | 243.6 / 243.6 / 3 | 614.4 / 1,506.2 / 6 |
| LOW | 182.8 / 222.8 / 5 | 181.4 / 193.4 / 11 | 209.9 / 465.1 / 11 | 310.1 / 562.4 / 9 |
| MINIMAL | 141.6 / 244.5 / 8 | 152.1 / 158.1 / 13 | 124.7 / 444.1 / 18 | 293.7 / 893.3 / 10 |

These short samples vary heavily and use few rendered frames. Static idle checks verify sleeping physics and no unnecessary LOW/MINIMAL renders; a reliable idle interval is therefore not applicable. A separate firefight with active police was not measured.

## Open coverage and severity

No small gameplay bug reproduced; no game code fix was made. The open findings are:

- **Medium performance concern:** explosion chain reached a 384 ms maximum frame interval in the isolated SwiftShader run. Cause unisolated; profile the vehicle-fire/explosion effects path before changing it. The 1.58 s outlier came from an overlapping browser run and is not treated as an isolated chain cost.
- **Medium resource-growth concern:** a one-time increase of 68 renderer geometries near minute 9 of the soak, followed by a plateau. Cause unisolated; start in `src/game/city/life-view.js` and distinguish lazy asset activation from retained geometry.
- **Coverage gap:** NPC damage at known distances from the explosion and exact green-phase pedestrian crossing were not verified in the browser. Player damage was verified at 5 m.
- **Coverage gap:** moving-car, fighting-driver, passenger-present, locked-car-without-incoming-damage, and police-car carjack variants were not covered. The scenario API’s carjack fixture exposed a non-fighting civilian with no passenger.
- **Coverage gap:** wanted-level escalation was seeded directly from 0 to 5 in the browser; the Node wanted test covers escalation and decay. Live roadblocks were observed in the soak, but sustained multi-star police activity was not maintained for ten minutes.
- **Coverage gap:** police spawn positions were not checked against building volumes.
- **Coverage gap:** per-tier firefight frame times with active police remain open. The five-minute browser flow run found no sampled oriented-rectangle overlaps, but exact green-phase pedestrian crossing and browser phase conflicts were not independently inspected.

## Verdict

**P2: GO for the tested driving and entry/exit flows.** **P3: conditional GO** for tested shooting, tire, active-fire save/load, death, effect caps, and player blast damage; NPC blast falloff and chain timing need follow-up. **P4: conditional GO** for tested five-minute traffic flow, carjack, pedestrian panic, wanted dispatch/escape, and live roadblocks. P4 is not fully signed off: multi-case carjacking, pedestrian crossing, sustained police activity throughout the soak, and geometry growth still need follow-up. SwiftShader measurements do not support a physical-GPU or headset claim.
