# R7-5: real-scale core (`?world=real`)

`?world=real` boots a real-scale city of about 1.22 x 1.22 km (1.5 km2 of tiles, 46 tiles of 192 m): two 30.3 m arterials, four
districts (downtown, mid-rise, corridor, suburb) laid out by the R7-1 kit frame, the R7-2 multi-lane lane graph, and R7-3
buildings (404 sites: 12 towers, 98 apartment blocks, 16 garages, 254 houses, shops, gas stations, motels). The default stays
legacy. Code: `src/game/city/real-city.js` (generator), `real-props.js` (lamps, hydrants, bins, signal poles), `real-tiles.js`,
`world/index.js` and `world/load.js` (REAL_GRID: tile 192, cell 768, anchors -48 / -432), `main.js` (the `world=real` branch).

## Numbers

Generator: 46 tiles, 51 blocks, 404 sites, 300 553 structures of which 140 186 are solid colliders, 86 junctions, 340 lanes,
892 connectors, about 1 s to generate. Tests: `tests/real-city.test.js` (12 tests: tile slicing, slab/road overlap, widths,
lane graph, sites, colliders, props, world adapter alignment incl. cell anchor -432). Full suite: 490 tests, all pass; lint clean
apart from pre-existing warnings.

## Perf: legacy against real, one machine (RTX 5090, headless, vsync-capped)

`scripts/r7-5-bench.mjs` (`bench.json`): boot, then 12 s of real-key sprinting on a sidewalk. Frame time is pinned at the 56 fps
cap on every row, so p95 shows no difference; the draw, triangle and heap columns are the signal.

| Tier | world | boot s | p50 ms | p95 ms | draws (mean / max) | triangles | heap MB |
|---|---|---|---|---|---|---|---|
| HIGH | legacy | 20.9 | 17.9 | 18.1 | 445 / 487 | 613k | 2458 |
| HIGH | real | 13.4 | 17.9 | 18.1 | 60 / 110 | 554k | 2636 |
| MEDIUM | legacy | 20.3 | 17.9 | 18.1 | 271 / 318 | 472k | 2451 |
| MEDIUM | real | 13.5 | 17.8 | 18.1 | 50 / 93 | 522k | 2620 |
| LOW | legacy | 21.2 | 17.9 | 18.1 | 179 / 211 | 367k | 2422 |
| LOW | real | 13.7 | 17.9 | 18.1 | 51 / 86 | 373k | 2650 |
| MINIMAL | legacy | 10.4 | 17.9 | 18.1 | 159 / 202 | 259k | 2332 |
| MINIMAL | real | 10.9 | 17.8 | 18.1 | 28 / 54 | 108k | 2515 |

Real draws are far lower because B9 sites, B10 shops, water, animals, transit and the economy are off in real mode (see gaps).
Heap is about 190 MB higher in real (300k structures held per tile).

## Verified as the player

`scripts/r7-5-player.mjs --drive`: real keys and mouse, the game's chase camera, no override. Per tier (HIGH, MEDIUM, LOW,
MINIMAL), day (14:00) and night (21:30), downtown, mid-rise and suburb: stand on a sidewalk, click in, walk, turn, sprint,
enter the nearest car with F, drive. All 24 runs per tier set pass: the player moved 14 to 20 m on keys, entered a car, and drove
(mid-rise 9 to 21 m/s, suburb 15 m/s). Downtown the car sits in a signal queue, so it reaches 2 to 4 m/s after pulling out
round the queue (MINIMAL day: 2.6 m/s, flagged by the script).

Sheets (rows: day on foot, night on foot, day driving; columns: downtown, mid-rise, suburb), every frame looked at:

- `sheet-high.jpg`, `sheet-medium.jpg`, `sheet-low.jpg`, `sheet-minimal.jpg`
- single frames: `<tier>/<day|night>-<spot>-<walk|drive>.jpg`

What the frames show: real-size kerbs, 30 m arterial, parking strips, bike lanes and lane markings; real garages, 56 m
apartment blocks with balconies and shopfronts, suburban houses with pergolas and lawns; traffic and pedestrians on the R7-2
lanes; lamp pools at night. Fog makes the city read small until R4-1 (not worked around).

## Known gaps (handoffs)

- R7-6: B9 enterable interiors, doors, locks, garages and B10 shops and businesses are off in real mode (`buildingsOn` false);
  sites are exterior-only structures. Glass panes get no facade params (a 196 m pane exceeds the facade atlas bay limit).
- R7-7a: transit, parking-slot placement (`parking/city-slots.js`), traffic densities and districtVehicleSpawns are not tuned;
  downtown signal queues block the first lane.
- R7-7b: water, police ranges, minimap detail, animals, sound zones, economy locations, missions and activities are gated off.
- R7-8: anchors and smokes for real mode; no vegetation or street trees (needs CC0 assets); alleys are not drawn; no corner
  radii; industrial and docks left out; night street lighting is weak on LOW and MINIMAL; the suburb spawn sidewalk
  physics sits at y 0 rather than the 0.16 slab.
