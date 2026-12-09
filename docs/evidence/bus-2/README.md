# BUS-2: transit stand-ins out

The metro ran box trains on a bare deck, bus stops were a glass box with no frame, and the bus shift handed the player a box van
(`tolvan_box`). This lane replaces all three:

- An original procedural metro trainset (three 12.4 m cars) on a proper slab track with overhead line.
- A framed bus shelter with a bench, a lit panel and a stop pole at every stop.
- The shift bus is now BUS-1's 12 m city bus, drivable, with a driver's-seat view.

Look first at `shots/legacy-high-day-train-platform-end.jpg`, then `shots/real-high-night-shelter-5m.jpg`.

## Sources and licences
- **Code:** all geometry is procedural three.js written for this lane in the GameSystems kits (MIT, like the rest of the kits):
  - `extensions/vehicle-render/metro-train.js` and `train-fleet.js`;
  - `extensions/transit/shelter.js` and `shelter-view.js`;
  - `extensions/vehicle-render/city-bus-vehicle.js`, the drivable definition of BUS-1's bus.
- **No external assets:** no model, texture or font file, and no `.blend` source.
- **Design:**
  - The train is a generic stainless light-metro car, copying no operator's train, livery or another game's design.
  - Its door leaves and the window-band stripe take the line colour.
  - The destination display, the network map, the adverts, the stop flag and the timetable are drawn at run time into canvas
    atlases with the page's font stack.

## The metro trainset
`METRO_CAR_12M` (`vehicle-render/metro-train.js`), three cars per train:

- **Body:**
  - stainless flat sides with a dark window band;
  - two double-leaf pocket sliding doors per side in the line colour, which open on the platform side at a dwell;
  - a raked cab with a front destination display (`M1 Eastport`) and head and tail lamps.
- **Running gear:** open gangways with bellows between cars, two bogies per car (frames, wheels, axle boxes) and a single-arm
  pantograph on the leading car.
- **Interior:** floor, longitudinal and transverse seats, grab poles and rails, and ceiling light strips.
  - At night the saloon lights up; far levels' opaque windows glow warm instead.
- **One geometry per car:** each end exists twice, as a cab and as a gangway, and a per-vertex part id picks the right one per car
  in the fleet shader.
  - That part id is packed into `busHub.x` so the car stays within WebGL's guaranteed 16 vertex attributes (a test checks this).
- **Track and platforms** (`src/game/transit/structures.js`):
  - slab track with rails at standard gauge;
  - overhead line with masts and a contact wire;
  - parapets;
  - 40 m platforms with a yellow edge strip;
  - canopies with line-colour fascias and a pale soffit;
  - two benches per platform, back fences and name boards.
  - These boxes go into the city's chunk batches, so they add no draw calls.

| level | triangles per car (body + glass) |
|---|---|
| LOD0 | 5604 |
| LOD1 | 3416 |
| LOD2 | 1490 |
| LOD3 | 702 |

The fleet draws every train in at most 5 calls (four levels and one glass mesh). The shots measured 2 to 5.

## Bus shelters
`BUS_SHELTER` (`transit/shelter.js`), at every bus stop in both worlds:

- **Frame and roof:** a three-bay shelter of glass in a thin steel frame, with 60 mm posts and a thin flat roof that overhangs the
  kerb by 0.4 m.
- **Glass:** a frit-dot band at eye height, which fades out with distance.
- **Bench:** slatted, on two legs.
- **Lit panel:** double-sided, with the network map inside and an advert outside; both are lit at night.
- **Stop pole:** stands by the bus's front door, with a flag (route plate) for the lines that stop there and a timetable.

| part | triangles | draw calls |
|---|---|---|
| frame, roof, bench, panel case, pole (35 boxes, 33 visible) | about 396 | 0: in the chunk batches |
| glass, map, advert, flag and timetable (13 panes) | 26 | 1 instanced draw for every shelter within 170 m of the eye |

## The shift bus
- **The vehicle:** J at a stop starts a bus shift with `city_bus`, a procedural vehicle in the vehicle catalogue
  (`src/game/vehicles/procedural.js`). Its body is drawn by BUS-1's bus fleet, and its physics, seat and entry come from
  `city-bus-vehicle.js`.
- **Views:**
  - F takes the driver's seat; the ordinary vehicle controls drive it.
  - B toggles the driver's-seat view, which shows the dash, the wheel and the windscreen.
- **Riders:** no camera can see an open roof.
  - The rider cut-away mesh is no longer used.
  - Inside a bus or a train the camera is clamped to the cabin box (`src/game/camera.js`).
- **Legacy data:**
  - legacy buses are 12 m, up from 11 m;
  - legacy metro trains are three 12.4 m cars;
  - legacy platforms are 40 m;
  - no cars park inside bus-stop zones (`src/game/parking/city-slots.js`).
- **BUS-1 gaps closed:**
  - LOD2 and LOD3 buses keep a soft contact shadow (`busShade`);
  - bus-stop zones are clear of parked cars.
- **The shift bus no longer spawns inside a dwelling bus.** When an AI bus is still standing at the stop, the shift bus is placed
  13.5 m (one bus and a gap) back along the lane, up to three places back (`clearPlace` in `src/game/transit/buses.js`). Before,
  the two overlapped and the physics pushed the hero bus away from the player, so F sometimes found no door to use.
- **The vehicle HUD on the train platform was the shot script, not the game.** In the first shots the player was still seated in
  the shift bus when the camera moved to the platform, so the drive HUD and the shift card were correct for the player's state.
  The script now brakes, gets out with F and ends the shift with J, and checks that the drive HUD and the shift card are gone on
  every tier before it shoots the trains. The game clears both when the player leaves the bus.

## Fixture hashes updated on purpose
`tests/legacy-fixture.test.js`:
- legacy expanded and full tiles: new track, platform, canopy, bench and shelter boxes;
- collision: the new structures;
- expanded kerb slots: the bus-stop zones.

`tests/legacy-graph-hash.test.js`: the 12 m legacy bus.

## Perf A/B
**Method:**
- Script: `scripts/bus2-bench.mjs`.
- Machine: this PC's RTX 3080 Ti, through `gpu-run --local`; the 5090 runner was not live. Uncapped frame rate, 8 s per capture,
  under the farm's CPU governor (the job tree capped at 50 % of the cores).
- Base: master just before this lane (74fba815, R4-1b included). Lane: this branch.
- Both builds use this tree's vendored kits; the base imports only what it imported before.
- Run order: ABBA (base, lane, lane, base) and BAAB (lane, base, base, lane) as two jobs on the same machine. The table averages all
  4 runs per build.
- Raw data: `bench/`.

**Views:**
- real walk: R7-5's sprint from the downtown spawn.
- real stop: 12 m off a mid-line bus stop.
- legacy station: along the M1 platform at Old Quarter while trains come and go.
- legacy walk: the legacy spawn sprint.

| tier | world view | build | n | frame p50 / p95 / p99 ms | GPU p50 / p95 ms | CPU p50 ms | draw calls mean / max | triangles |
|---|---|---|---|---|---|---|---|---|
| HIGH | real walk | base | 4 | 14.2 / 29.5 / 38.9 | 4.23 / 8.36 | 12.1 | 108 / 158 | 789,011 |
| HIGH | real walk | lane | 4 | 13.7 / 22.9 / 34.1 | 4.26 / 7.62 | 11.5 | 112 / 155 | 792,632 |
| HIGH | real stop | base | 4 | 24.1 / 42.1 / 58.8 | 9.82 / 15.93 | 21.4 | 398 / 462 | 1,385,659 |
| HIGH | real stop | lane | 4 | 24.6 / 42.6 / 70.0 | 10.65 / 17.25 | 22.1 | 409 / 489 | 1,403,870 |
| HIGH | legacy station | base | 4 | 20.7 / 51.5 / 73.1 | 11.47 / 24.58 | 18.9 | 424 / 449 | 1,011,801 |
| HIGH | legacy station | lane | 4 | 20.3 / 33.5 / 40.2 | 11.01 / 14.93 | 18.5 | 330 / 361 | 1,002,489 |
| HIGH | legacy walk | base | 4 | 27.8 / 47.5 / 66.5 | 12.90 / 19.88 | 25.8 | 431 / 504 | 1,102,972 |
| HIGH | legacy walk | lane | 4 | 29.9 / 48.8 / 73.0 | 13.87 / 20.74 | 27.9 | 361 / 445 | 1,145,353 |
| MEDIUM | real walk | base | 4 | 13.8 / 30.2 / 43.8 | 3.89 / 9.95 | 11.1 | 90 / 109 | 764,528 |
| MEDIUM | real walk | lane | 4 | 12.7 / 25.5 / 36.3 | 3.66 / 7.54 | 10.2 | 91 / 110 | 765,465 |
| MEDIUM | real stop | base | 4 | 20.4 / 40.3 / 69.0 | 8.73 / 15.52 | 17.4 | 344 / 384 | 1,240,040 |
| MEDIUM | real stop | lane | 4 | 21.1 / 59.4 / 121.5 | 9.13 / 20.84 | 18.3 | 336 / 370 | 1,209,225 |
| MEDIUM | legacy station | base | 4 | 14.4 / 31.6 / 34.5 | 7.93 / 12.15 | 13.1 | 357 / 398 | 774,264 |
| MEDIUM | legacy station | lane | 4 | 13.9 / 26.1 / 33.2 | 7.45 / 10.71 | 12.4 | 284 / 313 | 733,534 |
| MEDIUM | legacy walk | base | 4 | 22.5 / 41.5 / 69.4 | 10.60 / 19.16 | 19.9 | 354 / 400 | 794,982 |
| MEDIUM | legacy walk | lane | 4 | 21.6 / 35.9 / 46.5 | 10.55 / 15.55 | 18.9 | 304 / 369 | 815,851 |
| LOW | real walk | base | 4 | 9.2 / 13.3 / 15.6 | 2.13 / 4.58 | 7.1 | 80 / 94 | 582,028 |
| LOW | real walk | lane | 4 | 9.3 / 13.0 / 15.5 | 2.26 / 4.94 | 7.1 | 80 / 95 | 584,033 |
| LOW | real stop | base | 4 | 18.1 / 46.4 / 98.4 | 6.21 / 24.01 | 15.3 | 264 / 324 | 756,375 |
| LOW | real stop | lane | 4 | 16.9 / 31.8 / 71.2 | 6.29 / 16.97 | 14.4 | 272 / 319 | 780,394 |
| LOW | legacy station | base | 4 | 12.8 / 23.4 / 28.4 | 6.69 / 10.14 | 11.4 | 278 / 293 | 577,506 |
| LOW | legacy station | lane | 4 | 10.8 / 14.7 / 26.4 | 5.18 / 8.00 | 9.2 | 227 / 269 | 523,521 |
| LOW | legacy walk | base | 4 | 15.8 / 30.3 / 61.4 | 7.21 / 12.08 | 13.3 | 230 / 261 | 472,917 |
| LOW | legacy walk | lane | 4 | 12.8 / 26.3 / 49.2 | 6.03 / 11.76 | 11.1 | 205 / 240 | 484,871 |
| MINIMAL | real walk | base | 4 | 8.1 / 12.5 / 15.6 | 1.72 / 3.80 | 6.1 | 61 / 79 | 313,709 |
| MINIMAL | real walk | lane | 4 | 7.5 / 11.9 / 14.8 | 1.46 / 3.60 | 5.5 | 62 / 80 | 314,840 |
| MINIMAL | real stop | base | 4 | 12.5 / 16.9 / 30.2 | 5.62 / 8.88 | 10.5 | 275 / 323 | 666,324 |
| MINIMAL | real stop | lane | 4 | 11.8 / 19.4 / 29.6 | 5.34 / 8.74 | 10.0 | 276 / 327 | 666,203 |
| MINIMAL | legacy station | base | 4 | 9.1 / 15.8 / 20.9 | 4.99 / 8.54 | 7.6 | 252 / 253 | 430,329 |
| MINIMAL | legacy station | lane | 4 | 8.0 / 10.9 / 13.5 | 4.15 / 6.36 | 6.5 | 208 / 209 | 378,758 |
| MINIMAL | legacy walk | base | 4 | 12.2 / 27.6 / 65.8 | 5.62 / 10.45 | 10.1 | 169 / 215 | 423,504 |
| MINIMAL | legacy walk | lane | 4 | 11.1 / 26.5 / 66.8 | 5.35 / 9.43 | 9.2 | 167 / 214 | 425,659 |

**Reading:**
- **Legacy, draw calls fall** at every tier:
  - station view: -94 on HIGH, -73 on MEDIUM, -51 on LOW, -44 on MINIMAL;
  - walk: -70 on HIGH, -50 on MEDIUM, -25 on LOW.
  - Why: the box trains were separate meshes per car; the trainset draws in at most 5 calls; the track, platforms and shelters are
    in the chunk batches.
- **Legacy, frame and GPU time:** p95 and p99 drop markedly in the station view (HIGH p95 51.5 → 33.5 ms, MINIMAL 15.8 → 10.9 ms).
- **Real world, draw calls do not fall:**
  - walk: equal within 4 calls;
  - stop view: +11 on HIGH, -8 on MEDIUM, +8 on LOW, +1 on MINIMAL. That view swings with the traffic in shot: on HIGH the base's
    four run means span 387-412 and the lane's 393-423.
  - The structural change is exactly +1: the shelter panes' instanced draw, drawn only within 170 m of a stop. The real world had
    no box trains to take out, so nothing pays that call back. **The brief's "draw calls must not rise" holds in the legacy world,
    not in the real world, where it is +1 near stops.**
- **Real world, frame and GPU time:** p50 is within noise in every view; the real-stop p95/p99 are noisy in both directions
  (MEDIUM worse, LOW better).

## Blind A/B
**Method:**
- Frames: the first base and first lane run of each tier in the ABBA bench, for the real stop view and the legacy station view.
- Sheets: shuffled left and right with a fixed seed (`blind/key.json`), with the perf overlay cropped off.
- Reviewer: one independent reviewer, given only the sheets and asked to judge transit realism 1-5 per side.

**Result:** lane 3.50, base 2.13 (mean of 8). Lane preferred on 6 of 8 sheets, never the base; 2 ties.

| sheet | lane | base | preferred |
|---|---|---|---|
| 01 HIGH stop | 3 | 3 | tie (a bus hides the base's stop: timing) |
| 02 HIGH station | 4 | 2 | lane |
| 03 MEDIUM stop | 3 | 3 | tie (the base frame is a bus close-up: timing) |
| 04 MEDIUM station | 4 | 2 | lane |
| 05 LOW stop | 3 | 2 | lane |
| 06 LOW station | 4 | 1 | lane |
| 07 MINIMAL stop | 3 | 2 | lane |
| 08 MINIMAL station | 4 | 2 | lane |

**The reviewer's notes on the lane:**
- The lit panel reads as a plain blue square by day.
- The pantograph, bogies and destination display were not visible from the bench camera (the shots show them).
- Shelter and train look almost the same at MINIMAL as at HIGH.

## Tests and gates
- **Unit suite:** `node --test --test-concurrency=3`: 617 pass, 0 fail on the lane after merging master (b863a025).
- **CI steps** (`node tools/ci.mjs --step ...`, one at a time): lint, vendor and assets ok.
- **Smokes:** `scripts/t1-transit-smoke.mjs --drive` (the shift bus) and `--metro` (the trains) green on all four tiers.
- **Shots:** `scripts/bus2-shots.mjs`, all four tiers, day and night, both worlds; every check passed in the final runs
  (`shots/`). The shift check gets out of the bus and ends the shift, then checks the drive HUD and the shift card are gone.
- **Farm gate:** `npm run gate -- --lane=bus-2` on the merged lane (b863a025), farm job `jmxfkqxd70492` on this PC's RTX 3080 Ti:
  16/16 PASS (legacy and real: boot, walk, drive, shop buy, bus, wanted and chase, swim, no page errors).

## Riding HUD (follow-up on master)
R7-8b's gate shots showed a seated bus rider getting on-foot prompts ("F Steal car (pull the driver out)") and the on-foot
controls bar. `bus2-ride-shots.mjs` boards a real bus at its stop, waits until it pulls away and shoots the rider:

| shot (before the fix) | car prompt | controls bar |
|---|---|---|
| `ride/legacy-medium-riding-before.jpg` | none | on-foot (WASD Move, Sprint, Jump, Punch, Weapons) |
| `ride/legacy-low-riding-before.jpg` | none | on-foot |
| `ride/real-medium-riding-before.jpg` | F Steal car (pull the driver out) | on-foot |
| `ride/real-low-riding-before.jpg` | F Steal car (pull the driver out) | on-foot |

**The fix** (b396eb64, on master after the lane merged, so the bench above stays as measured):
- `src/game/navigation/context.js` (`hudContext`) decides the HUD mode and which car prompts may show, in one place: only a
  player on foot can reach a car's door, seat, panel or boot. `main.js` takes the mode and every car prompt from it.
- A transit rider gets mode `rider`: E next stop, F get off at the stop, look around (RB, X and RS on a pad).
- The vehicles system refuses car actions from a transit seat (`toggle`, `recover`, panels, cargo), and `hud()` offers nothing.
- The controls sheet (F1) gains a "Bus and metro" section.
- `tests/transit-rider-hud.test.js`: 7 tests (modes, "too fast", remapped keys, on foot, aiming and dead, driver and car
  passenger, the wiring).

**After** (farm job `jmxfoxaltb353`, RTX 5090): every rider shows no car prompt and the bar
"E Next stop · F Get off at the stop · Mouse Look around · F1 All controls" (`ride/*-riding-after.jpg`, `ride/ride-after.json`).
The before shots ran on this PC's RTX 3080 Ti; the fix is HUD logic, so the machine does not matter here.

## Gaps
- The replay draws nothing for a recorded `city_bus`: the procedural bus has no replay visual. Recording and playback skip its
  panels instead of crashing.
- The city bus has no animated entry or exit: F seats the player as for any car.
- In the real world, the shelter panes add one draw call within 170 m of a stop. Nothing in the real world gives one back (it had
  no box trains to remove).
