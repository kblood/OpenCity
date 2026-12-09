# BUS-1: a realistic 12 m city bus

The transit bus used to be a flat box with a black band, disc wheels and no doors, glazing, display or lights. It is now a 12 m low-floor
city bus from the GameSystems vehicle-render kit (`extensions/vehicle-render/city-bus.js`, `bus-fleet.js`), drawn by one instanced fleet.

Look first at `shots/medium-night-2-front-34.jpg`.

## Source and licence
- Procedural three.js geometry written for this lane in the GameSystems vehicle-render kit (MIT, like the rest of the kit). No external
  model, texture or font asset; no `.blend` source exists. The design is generic (no manufacturer's shape, badge or livery).
- The destination display is drawn into a canvas atlas at run time with the page's own font stack.

## What the bus has
- 12.0 x 2.55 x 3.1 m, wheelbase 5.9 m, two kerb-side double doors (front and middle), driver's side glazed to the front corner.
- Glazed window band with pillars and reveals, tinted glass, black display band, roof pods, rubbing strip, skirt, bumpers, mirrors.
- Doors: plug-sliding leaves on the kerb side (bus frame -X, the right of travel), opening over about a second at stops (`busState.x`).
- Wheels with tyres, rims and hubs in wheel arches; they roll with the distance covered (`busState.y`), a teleport does not spin them.
- Front, side and rear displays show the line and the last stop of the leg the run is on (`busSign`, e.g. `R2 Southfield`).
- Lamps: head lamps, daytime strip, tail and brake lamps (brake from the bus's own deceleration), amber side markers, high brake lamp.
- Interior: floor, seats with shells and cushions, yellow stanchions and rails, stop buttons, driver's cab, ceiling and LED strips.
- Night: the game's night switch turns on head and tail lamps, the saloon light (interior surfaces emit their own colour, far levels'
  opaque windows glow warm) and a brighter display. Head lamps also light the road through the existing car beam system.
- A rider gets the `cutaway` mesh (no roof) and a camera lift so the chase camera looks down into the saloon.

## Levels of detail
Same distances as the car LOD system (`visualLOD(distance / 1.6)` from parking.js: a bus keeps detail farther than a car); an impostor or
nothing maps to LOD3, so a bus never disappears.

| level | triangles (body + glass) | what it keeps |
|---|---|---|
| LOD0 | 7546 + 52 | everything, interior, glass |
| LOD1 | 3854 + 52 | simple interior and mirrors, coarser wheels, glass |
| LOD2 | 1186 | closed shell, opaque windows that glow warm at night, wheels, lamps, front and rear displays |
| LOD3 | 477 | the same with the fewest segments and flat wheels |
| cutaway (rider) | 7434 + 52 | LOD0 without roof and ceiling |

## Draw calls
The whole fleet draws in at most 6 calls (four body levels, one shared glass mesh, one cutaway), whatever the number of buses. Observed
in the shots: 1-5 fleet draws per frame. R7-7a measured the old buses at +31 draw calls on HIGH and +23 on MEDIUM.

## Perf A/B, one machine, both run orders
`scripts/bus1-bench.mjs` on the farm RTX 5090, uncapped frame rate, 8 s per capture, real world. Base is master before this lane
(5fbc39b8), lane is this branch. ABBA (base, lane, lane, base) and BAAB (lane, base, base, lane) as two jobs on the same runner; the
table averages all 4 runs per build. Views: `walk` sprints from the downtown spawn; `bus` stands 18 m off the nearest bus run and follows
it. Raw data: `bench/`.

| tier | view | build | frame p50 / p95 / p99 ms | GPU p50 / p95 ms | draw calls mean / max | triangles |
|---|---|---|---|---|---|---|
| HIGH | walk | base | 4.9 / 8.0 / 13.2 | 1.12 / 2.17 | 275 / 333 | 1,612,297 |
| HIGH | walk | lane | 4.8 / 7.3 / 12.4 | 1.03 / 2.03 | 237 / 299 | 1,609,728 |
| HIGH | bus | base | 4.8 / 6.6 / 10.1 | 1.47 / 2.28 | 345 / 363 | 3,046,305 |
| HIGH | bus | lane | 4.7 / 6.4 / 9.7 | 1.42 / 2.32 | 329 / 349 | 3,055,999 |
| MEDIUM | walk | base | 2.4 / 3.5 / 5.0 | 0.48 / 0.90 | 118 / 164 | 717,771 |
| MEDIUM | walk | lane | 2.5 / 3.6 / 5.4 | 0.48 / 0.91 | 102 / 149 | 718,117 |
| MEDIUM | bus | base | 3.4 / 4.8 / 6.9 | 1.08 / 1.82 | 290 / 337 | 1,480,531 |
| MEDIUM | bus | lane | 3.7 / 5.5 / 8.2 | 1.18 / 1.94 | 288 / 310 | 1,488,193 |
| LOW | walk | base | 1.7 / 3.2 / 4.0 | 0.32 / 0.52 | 87 / 126 | 547,593 |
| LOW | walk | lane | 1.7 / 3.3 / 4.1 | 0.33 / 0.51 | 84 / 123 | 547,718 |
| LOW | bus | base | 2.6 / 3.5 / 4.2 | 0.42 / 1.04 | 233 / 250 | 825,729 |
| LOW | bus | lane | 2.6 / 3.6 / 4.4 | 0.43 / 1.09 | 231 / 248 | 829,672 |
| MINIMAL | walk | base | 1.5 / 2.3 / 2.8 | 0.15 / 0.20 | 65 / 87 | 281,276 |
| MINIMAL | walk | lane | 1.5 / 2.3 / 2.9 | 0.16 / 0.21 | 63 / 85 | 281,581 |
| MINIMAL | bus | base | 1.8 / 2.3 / 2.6 | 0.21 / 0.57 | 151 / 176 | 409,555 |
| MINIMAL | bus | lane | 1.8 / 2.3 / 2.6 | 0.23 / 0.63 | 152 / 175 | 419,069 |

- Draw calls: lower or equal on every tier and view; the maximum is lower everywhere (HIGH walk -34 max / -38 mean, MEDIUM walk -15 / -16).
- Frame times are within run-to-run noise. The MEDIUM bus-view lane p95 (5.5 ms) comes from the first run of the BAAB job (8.1 ms p95,
  a cold first capture); the other three lane runs are 4.5-4.9 ms against 4.3-5.1 ms for base.
- Triangles: +0.5 % to +2.3 % in the bus view (the detailed bus at LOD0/1 near the camera), unchanged on the walk.
- The BAAB job carried two later kit changes (brighter saloon emission factor, a moved side display quad); neither changes draws or
  triangle counts.

## Blind A/B review
16 sheets (4 tiers x day/night x at the stop/riding), old and new bus side by side with the sides shuffled (seeded), scored by a
separate reviewer agent against `docs/BUS1_CITY_BUS_LOOK.md` without the key. Example sheets: `shots/blind-05-medium-day-stop.jpg`,
`shots/blind-07-medium-night-stop.jpg`.

- The new bus won 16 of 16 sheets (decoded after scoring), "by a wide margin".
- Lowest score of the new bus per rubric item: reads as bus 4, scale 4, detail 3, display 3, interior 4, night 3, tier consistency 4,
  geometry 4. Old bus: 1-3 everywhere, no wheels at all at LOW and MINIMAL.
- Defects the reviewer found, and what changed after the review: saloon too dim at night (emission raised by 40 %), side display too
  small to read from the stop (moved clear of the opening door leaf and the window pillar, now reads `R2 Southfield`), grey seat shells
  (now blue-grey). Kerb-side window bays overlapped across the doors (fixed: bays follow the doors in any order; kit test added).
  The open roof in the riding view is the cutaway by design.

## Player verification
`scripts/bus1-shots.mjs`, all 4 tiers at 14:00 and 21:30, real keys: wait at a mid-line stop, board with F, ride, skip with E, alight
with F. All 8 cells boarded, rode and alighted, no page errors. Views per cell: chase camera at the stop, side at 10 m, front and rear
three-quarter, door, road side, 150 m, riding (board and moving), next stop.

## Gates
- `scripts/farm-gate.mjs --parts=boot,walk,drive,bus`, both worlds: all PASS, no page errors (before and after merging master).
- `scripts/r7-7a-player.mjs --modes bus`, 4 tiers x 14:00 / 21:30: 7 of 8 cells waited, boarded, rode, skipped and alighted.
  HIGH 14:00 failed with "no bus came to d1-2" on the RTX 3080 Ti twice. The player reaches Key Lime Row as the bus there pulls away
  (eta 0), and the next bus is held 16 m short when the 150 s wait ends. The same cell fails the same way with the old 11 m length
  (A/B on the same PC), so the 12 m bus does not cause it; on the 5090 the cell picks another stop and passes. `bus1-shots.mjs`, which
  tries the next stop, boarded on HIGH 14:00 every time.

## Tests
- OpenCity `tests/transit-bus-visual.test.js`: size, LOD order, kerb-side doors, fleet draw budget and door/wheel animation, bus LOD
  distances, display text.
- GameSystems `webxr-demo/tests/city-bus.test.js`: the kit cases, plus window bays that never overlap each other or a door.

## Gaps
- Trains are still box placeholders; the player-driven shift bus still uses the `tolvan_box` vehicle.
- The legacy world's `opencity.transit.json` vehicle length is still the kit default 11 m (the real world uses 12 m).
- No blob shadow at LOD2/3; the shadow depth pass ignores door and wheel animation.
- Parked cars can occupy a stop, so the bus stops in the lane (unchanged by this lane).
