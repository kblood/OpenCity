# OpenCity P4 city life

The reusable scheduler, traffic, population and wanted systems live in `src/systems`. They accept host callbacks and plain data. The game adapters own Three.js, Cannon, input and audio.

## Traffic and witnesses

- The traffic index derives arc-length paths from the city lane graph. It adds parallel lanes on arterial segments with room for them and offsets through lanes beside parked Asters. A* routes by travel time and invalidates cached paths when a lane closes.
- A shared path queue services civilian routes, police routes and pedestrian escape paths. The spatial hash serves lane obstacles, pedestrian collision proxies, fear propagation and witnesses. The scheduler staggers work by tier, distance and visibility. At the capture screen, ambient traffic pauses.
- IDM follows leaders and stop lines. MOBIL checks both lane followers on HIGH and MEDIUM. Signal phases separate through roads and protected left turns, and each intersection admits one connector at a time. Stop signs and yield approaches use gap acceptance. Gridlock recovery recycles cars that stay blocked.
- Aster sedans carry posed CharacterCreator occupants nearby and instanced head and torso proxies farther away. The traffic adapter promotes cars to Cannon within 60 m and keeps them until 90 m when the tier's body cap allows. The controller tracks a look-ahead point on the route and brakes for pedestrians and signals.
- F on the driver's side of a slow occupied sedan brakes it, opens the door and applies a hit reaction as the victim gets out. The driver flees or fights back. The player's seat then uses the existing driving controls and checkpoint path. Selected parked cars require a timed break-in with a glass cue. A puncture or engine fire can make traffic occupants abandon their car.
- Pedestrians walk a graph derived from road approaches and cross during the walk phase. Perception and the spatial hash drive bounded panic propagation. Utility scores select walking, crossing, idle and reporting goals. Population pools recycle out-of-view slots, with statistical records beyond the live ring. Physical ragdolls and gore use the P3 tier caps.
- A valid witness must finish reporting before a crime adds heat. Police route to the last sighting, use sirens and visible beacons, and can deploy officers using the GameSystems guard brain and squad coordinator. Three stars add roadblocks and route closures. Losing sight starts a search around the last sighting. Stars decay after the player gets away.

## Tier settings

| Tier | Civilian traffic target | Traffic bodies | Traffic update near / visible / far | Ambient pedestrians | Police cars / officers / roadblocks maximum |
|---|---:|---:|---:|---:|---:|
| HIGH | 22 | 5 | 20 / 12 / 4 Hz | 8 | 5 / 4 / 2 |
| MEDIUM | 15 | 3 | 15 / 9 / 3 Hz | 6 | 4 / 3 / 2 |
| LOW | 9 | 2 | 10 / 6 / 2 Hz | 4 | 3 / 2 / 1 |
| MINIMAL | 5 | 0 | 7 / 4 / 2 Hz | 2 | 2 / 1 / 1 |

## Verification

Run `node --test`, `node scripts/opencity-life-bench.mjs`, `npm run build` and `npm run test:browser`. The smoke saves JSON and screenshots in `test-results/opencity/`. Pass `--life-only` after the npm argument separator to run the P4 scenarios alone. The older movement, driving and combat checks use the debug traffic-off switch so their original fixed fixtures still apply.

`node --test` passed 32 tests. The production Vite build passed against the current vendor snapshot using `npm --ignore-scripts run build`. The sync check found eight upstream file differences across `vehicle` and `vehicle-dynamics`. The usual unresolved character asset URL, externalized cloth worker dependency and chunk size warnings remain. The entry chunk is about 1.38 MB minified.

### Node benchmark

Node 24.6.0 on Windows ran 180 simulated seconds per tier at 60 ticks per second. Times are milliseconds per virtual frame, measured with the extension cores, synthetic population slots and one continuously observed wanted star. The test excludes browser rendering, character animation and rigid-body physics.

| Tier | Cars / live population / statistical records | Junction traversals / recoveries | Traffic | Population | Wanted | Path queue | Scheduler total | Idle scheduler |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| HIGH | 22 / 8 / 48 | 150 / 0 | 0.02011 | 0.00043 | 0.00032 | 0.00122 | 0.02307 | 0.00063 |
| MEDIUM | 15 / 6 / 50 | 98 / 0 | 0.01542 | 0.00028 | 0.00017 | 0.00113 | 0.01779 | 0.00038 |
| LOW | 9 / 4 / 51 | 60 / 0 | 0.00443 | 0.00020 | 0.00012 | 0.00037 | 0.00557 | 0.00036 |
| MINIMAL | 5 / 2 / 55 | 35 / 0 | 0.00143 | 0.00025 | 0.00006 | 0.00034 | 0.00258 | 0.00050 |

### Browser measurements

The full smoke passed 29 checks with zero console, page or asset errors in Chrome 158.0.8127.88 on Windows, using ANGLE SwiftShader at 1280 × 800 and DPR 1. The ambient samples ran for about 3.1 seconds per tier. Draw calls and triangles are the snapshot at the end of each sample and can include a shadow refresh. The shorter HIGH sample makes its percentiles sensitive to individual frames.

| Tier | Cars / physical / drawn | Visible occupants / pedestrians | Renders | Median / P95 frame ms | Draw calls | Triangles |
|---|---:|---:|---:|---:|---:|---:|
| HIGH | 22 / 5 / 16 | 17 / 8 | 6 | 536.0 / 1039.0 | 576 | 829,929 |
| MEDIUM | 15 / 3 / 8 | 9 / 6 | 10 | 314.3 / 642.7 | 299 | 449,863 |
| LOW | 9 / 2 / 7 | 8 / 4 | 15 | 201.5 / 385.2 | 187 | 297,690 |
| MINIMAL | 5 / 0 / 3 | 3 / 2 | 21 | 154.4 / 295.1 | 169 | 259,537 |

CPU milliseconds per render come from task timings over the same ambient samples. Wanted work stayed asleep in these samples. The separate pursuit check tested the active wanted flow, and the Node benchmark timed the wanted core under continuous pursuit.

| Tier | Traffic | Pedestrians | Population | Parked-car LOD | Path queue | City visuals | Wanted |
|---|---:|---:|---:|---:|---:|---:|---:|
| HIGH | 0.557 | 2.014 | 0.043 | 0.000 | 0.057 | 0.800 | 0.000 |
| MEDIUM | 0.309 | 1.400 | 0.045 | 0.009 | 0.000 | 0.345 | 0.000 |
| LOW | 0.175 | 1.081 | 0.013 | 0.012 | 0.013 | 0.325 | 0.000 |
| MINIMAL | 0.190 | 0.105 | 0.029 | 0.000 | 0.000 | 0.143 | 0.000 |

The LOW smoke recorded 18 junction traversals in 60.19 seconds, with activity in each 20-second window and zero gridlock recoveries. Two nearby junctions completed a traversal during each window. In the MINIMAL carjacking scenario, the stolen Aster reached 2.78 m/s under normal keyboard controls. One witnessed shot produced 24 heat and a star. Police approached to 30.87 m, then the smoke relocated the player beyond the search area and verified the search state, zero stars and police stand-down.

Earlier runs found a missing visual panel value on rail cars and an incorrect pedestrian position in vehicle obstacle checks. The combined smoke also missed a moving pedestrian with its old fixed aim sample. The final run verified the corrected traffic and tracked aim. An intermediate build caught a malformed fuel-leak listener, which was corrected before the final build.

## Known gaps

- Signal admission is deliberately conservative. A junction releases one vehicle at a time and uses a shared pedestrian phase. The seeded grid has limited parallel lanes and no dynamically generated road network.
- The game uses a procedural seated pose. The player avatar still uses the existing hidden seated view. Break-in uses a timed interaction and an audio cue.
- The original P4 verification used the previous vendor snapshot. [P4b records the tire integration and follow-up checks](P4B_NOTES.md).
- Browser smoke covers one-star pursuit. The five-star heat range is covered in Node. Officer combat and roadblock collisions have no dedicated browser scenario in this run.
- The tested browser uses ANGLE SwiftShader. Physical GPU, XR and headset performance await hardware measurements.
