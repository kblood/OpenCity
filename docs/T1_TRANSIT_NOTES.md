# T1 – Public transit (notes and coordination)

The transit system is a standalone GameSystems extension (`extensions/transit`, synced into `src/vendor/extensions/transit`) plus a thin
OpenCity adapter (`src/game/transit`). The extension is engine-free; OpenCity supplies roads, bodies, people, money and the player.

## Layers

| Layer | Where | Job |
| --- | --- | --- |
| Core | `GameSystems/extensions/transit` | lines, stops, timetables/headways by period (day/night), runs with three simulation levels (`schedule`, `sim`, `external`), dwell, boarding/alighting, queues, fares + transfers, rail blocks/signal aspects/movement authority, closures and suspensions, shift scoring |
| Adapter | `src/game/transit` | placeholder bus cars on the road graph (role `bus`), placeholder metro train and station structures, passenger NPCs, the player ride (seat, fare, skip, get off), the driver's job, disruption |
| Data | `src/game/transit/data/opencity.transit.json` | stops, lines, headways. Replaceable (see W0) |

### Core API (summary)

`createTransit(net, { near, maxNear, seed, hooks: { attach, detach }, fares })` →
`update(dt, { hour, observers })`, `report(run, pose)`, `setDriver`, `ensureNear`, `holdAtStop`, `board`/`alight`, `skipTo`, `etaTo`,
`arrivals(stopId, n)`, `queue(stopId)`, `closeSection`/`clearClosure`/`suspend`/`delay`, `aspects`, `authority`, `cars(run)`,
`nearestStop(x, z, { kind, within })`, `on(type, fn)`, `stats`, `release`, `configure`, `fares.charge/price`.
Events: `spawn arrive depart board leg cycle retire level closure reopen suspend`.

Cost: far runs are schedule-only (a number per run, no motion); only runs near an observer are `sim`ed or given a real car.

## Player keys

| Key | Where | Does |
| --- | --- | --- |
| F | bus stop with a bus dwelling / platform with a train / station gate | board (pays the fare, $3 bus, $4 metro, transfers free for 40 min), take the lift |
| F | riding, vehicle at a stop | get off |
| E | riding | skip to the next stop (fast travel, screen fades) |
| J | at a bus stop on foot / on a platform | start or cancel a **driver shift** (bus or train) |

Trouble on board: with 2+ wanted stars or a weapon fired, a bus is pulled over (the driver halts) and the rider is put off at the kerb;
a train lets the rider off at its next station. A driver shift ends when the player is wanted or fires a weapon twice.

## For B9 (stations and depots)

* Stations are placeholder boxes from `structures.js` (deck, platform edges, kiosk, lift). Replace the geometry; keep the contract:
  each station exposes `gate` (street entrance point), `street` (where the player lands coming down), `platform[leg]` (world pose per
  track), `centre`, `length`, `y`. `entranceOf(station)` yields the entrance a building can attach.
* Depots: buses currently spawn on the lane at the first stop of a line and retire at the last. A depot can set the spawn/retire
  position by returning a different `{ edge, s }` from `placeOf` for the spawn event; the core does not care.
* Cinder lots (checked against B9-1 after `0771578`): M1 runs on the z = -144 street, the Cinderworks frontage street. The deck is
  8.4 m wide (z -148.2 to -139.8), top 7.5 m, underside 6.6 m. The lockup-garage lot ends at z -150.3 (h 4.4 m) and the warehouse lot
  at z -150.3 (h 6 m), so the deck does not overhang either lot and clears the tallest roof by 0.6 m. Pillars stand on the street
  centre line at x = -130 (in front of the lockup door, 3 m from the lane centres) and x = -106; the 12 m offset keeps them out of
  the junctions at x = -144 and -96. Verdict: no move. The deck does cross the shot of B9's `cinder` camera (eye -108, 7, -133 looks
  through it from the far kerb). A shot without it needs the camera moved, e.g. along the street to x about -118, between the two
  pillars; the lot edge stays. If W0 relocates M1, `path` and `pillarOffset` in `opencity.transit.json` are the only things to change.

## For W0 (corridors and map data)

* Routes are data. `opencity.transit.json` has `stops[]` (`id`, `kind`, `name`, `at: [x, z]`, `dir`, optional `y`) and
  `lines[]` (`id`, `mode`, `stops`, `headway` by period, `dwell`, `vehicle`). Loading W0's `world-macro.v0.json` means mapping its
  bus routes (route 10 runs along z = 0) and metro corridors to this shape; no code outside `data.js` should need to change.
* Bus routes are snapped to the lane graph (`roads.js`): a route is a sequence of stops, the path between them is an A* over the
  road network, so rerouting around closed roads comes for free.
* Metro corridors are splines with elevation; M1 runs elevated along z = -144. Rail legs are `{ path, stops, curve }`.

## For V2 (on-board barks)

Host events: `transit:boarded { line, run, mode }`, `transit:alighted { stop }`, `transit:shift { kind, line, score, stops, pay }`,
`transit:ejected { reason }`. People aboard are counted (`run.load`) but not drawn, so barks come from these events, not from NPCs.

## Near-slot policy and cost

* Slots: HIGH 14 / MEDIUM 10 / LOW 6 / MINIMAL 4 near runs (`index.js` TIERS: the near radius is 260 / 220 / 160 / 110 m and 6 / 4 / 2 / 0
  waiting passenger NPCs).
* Slots go to the runs **nearest the observer**: candidates are taken nearest first, and when the budget is full a candidate at least 40 m
  nearer than the farthest evictable run (not riding, not driven by the player, beyond half the near radius) takes its slot. Before this,
  slots went to whichever run came first in the list, so at LOW a bus due at the player's stop could stay a timetable ghost while far buses
  held the budget (core test "near slots go to the runs closest to the observer").
* Schedule runs more than two near-radii from every observer are stepped every 4th frame (staggered, the elapsed time is banked): a
  timetable position is a function of the clock, so nothing is lost and a big network costs about a quarter of the per-frame work.
* `transit.stats()` carries `tickMs` (smoothed whole-adapter cost per frame) and `tickMaxMs`. The core-only scale bench is
  `node scripts/t1-transit-scale.mjs` (no browser; writes `test-results/t1/scale.json`).
* A bus that sits still between stops for 60 s (a gridlock) is handed back to the timetable and its car removed (`buses.js`, the `stuck`
  counter in `stats()`).

## How it was verified

* Unit: `node --test tests/transit-*.test.js` (OpenCity: roads, structures, buses on the real lane graph, stations) and GameSystems
  `webxr-demo/tests/transit-core.test.js` (26 tests: paths, profiles, service periods, blocks, fares, shifts, data, levels, closures, the
  external-run protocol, near-slot policy).
* As the player, with real key events, in headless Chrome on the GPU farm PC (`scripts/t1-transit-smoke.mjs`): `--bus` (walk to a stop, wait,
  F board, ride, bus leaves, E skip, F get off), `--metro` (gate, lift, platform, train, ride, skip, get off), `--drive` (J shift, F driver's
  seat, W), `--trouble` (a shot on board: the driver stops, the rider is put off). Each runs on MINIMAL, LOW, MEDIUM and HIGH. Screenshots
  are copied to `docs/evidence/t1/`.

## Honest limits

* **Browser evidence** (real key events, headless Chrome on the GPU, all four tiers, screenshots in `docs/evidence/t1/` and looked at):
  bus ride (wait, board, ride, skip, get off) passes on MINIMAL, MEDIUM, HIGH (final build, `bus/report-final-build-minimal-medium-high.json`)
  and LOW (`report-low.json`); metro (gate, lift, platform, board, ride, skip, get off) passes on all four; a **shot on board** stops the
  bus and puts the rider off at a stop on all four (`trouble/`); **J starts a bus shift, F takes the driver's seat, W drives off** passes on
  all four (`drive/`: the check asserts the player is in the driver seat and the bus covers more than 12 m; MEDIUM and HIGH needed 24-28 s
  because of signals and traffic). Not browser-verified: serving all six stops of a shift by hand (the headless `transit-shifts` test does
  it with a scripted driver), a train shift (J on a platform), police and wanted stars on board, rail closures.
* The shift bus the player drives is the `tolvan_box` box truck (white), not a bus body: the placeholder yellow bus visual is only drawn for
  AI buses. A real bus model drops in behind the vehicle plan section 13 interface.
* Bugs the browser runs found, all fixed: (1) a loop's lap-closing arrival was not offered to the shift, so J at the loop's first stop found no
  bus; (2) the shift ended at once because the bus car takes a few frames to exist (now a 6 s grace); (3) core: an external run carried into
  the next lap of a loop kept the lap-closing position and never arrived at a stop again (GameSystems 61c8e63); (4) a shift ending on its last
  stop threw inside the same frame; (5) F on a shift boarded the shift's own bus as a passenger (a stale board prompt) instead of entering
  the driver's seat, and the shift car was spawned `ephemeral`, which the vehicle system never offers for entry; an earlier "passing" drive
  run was a false pass for these reasons, so the check now asserts the seat and the distance.
* **Buses crawl in dense ambient traffic (the main open issue).** A bus is an ordinary traffic car, so it queues at lights and in gridlock like
  every other car. On LOW the first bus took 281 s of game time to reach the stop in the verified run, and the HIGH bus run passed on earlier
  builds, failed once, and passed again on the final build after 10 s (`bus/report-minimal-medium-high-fail.json`: no bus served the stop in 280 s; B1 averaged about 1 m/s through a jam near its first
  stop, and the 60 s watchdog handed one wedged bus back to the timetable). The timetable is honoured by `arrivals`/the HUD (the bus is late,
  not missing), but a player standing at a stop can wait minutes on HIGH. Next steps: bus priority at signals or in the lane-change logic,
  a shorter watchdog that re-spawns the bus at its next stop, and a bus-lane or lighter-traffic corridor in W0's layout.
* Police and crime on board: a shot, or two stars, halts the bus and puts the rider off (unit-covered, and the trouble smoke exercises it); a
  chase that follows the bus to the next stop, and the police boarding a train, are not modelled.
* Rail closures: `closeSection` holds trains behind the closed block and accrues delay (core test); there is no in-game trigger for a rail
  closure yet. A closed road reroutes buses (A* over open lanes, bus-layer test).
* Placeholder art: bus is the `tolvan_box` car with a drawn interior, the metro train is boxes on a spline, stations are boxes. People aboard
  are a count, not drawn. Real models plug in behind `visuals.js` and the vehicle plan section 13 interfaces without touching the core.
* Route data is the OpenCity placeholder network. W0's `world-macro.v0.json` (route 10 along z = 0) is not loaded: the map awaits approval and
  the mapping is a data change only.
* The GPU farm refused snapshots from this shared tree (vendor lock / snapshot fetch), so the smokes ran with `gpu-run.mjs --local`.
  `scripts/t1-vite.config.mjs` and `scripts/t1-fallback/` (a build config that falls back to staged copies of other lanes' mid-edit files)
  were only used for verification builds and are not committed.
* Cost: `scripts/t1-transit-scale.mjs` (headless, one thread, 30 Hz frames): the shipped city (28 vehicles) costs about 0.2-0.4 ms per frame in
  total (core 0.02-0.04 ms); 4x = 115 vehicles 0.25-1.3 ms; 10x = 290 vehicles 0.8-2.7 ms; 25x = 733 vehicles 2.4-5.0 ms (about 6 microseconds
  per extra vehicle, almost all of it the core's schedule runs). Results in `test-results/t1/scale.json`.
