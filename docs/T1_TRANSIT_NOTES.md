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

## Honest limits

See the report at the end of the lane for what was verified in a real browser and what was not.
