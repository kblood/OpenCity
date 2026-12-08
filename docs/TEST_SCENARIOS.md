# OpenCity test scenarios

Open the game with `?test=1` and wait for `window.__opencityTest`. You can also build with `VITE_OPENCITY_TEST=1` to enable it without a query parameter. A regular session skips loading the scenario module, creating fixtures and sampling frame intervals. The separate `?debug=1` query enables the older browser diagnostics.

```js
const test = window.__opencityTest;
const { car, wallX } = test.run('wall-exit');
// Press F after the car settles.
test.player();
test.car(car);
```

`run(name, options)` returns vehicle IDs, pedestrian IDs or the wanted readout for that fixture. Controls and simulation continue normally after setup. Click **Click to look around** for gameplay involving moving traffic, crossings or police. Use a fresh page for a clean ambient simulation, effect counters and weapon state. Starting a new fixture removes the previous fixture vehicles, restores player health, clears wanted heat and returns the pedestrians used by the hit, blast or crossing fixture to their initial positions. Wait for the hospital respawn before switching away from a lethal fixture.

| Name | Options | Returned handles and expected behavior |
|---|---|---|
| `vehicle` | `{ modelId: 'aster_sedan', yaw: 0, road: false }` | `{ car, modelId, driver, seats, cargoPart }`. Spawns the selected model on the plaza (or, with `road: true`, on the straight perf-drive lane facing down the street) and places the player by its driver door. |
| `vehicle-damage` | `{ stage: 'clean' }` | `{ cars }`. Lines up all four models and places the player facing their engine bays. Use HIGH to see four smoke plumes at once. |
| `wall-exit` | — | `{ car, wallX }`. The player starts seated with the left door against a building. F exits to the right. |
| `boxed-exit` | `{ both: false }` | `{ car, blockers }`. A sedan blocks the left exit. With `both: true`, the right door is blocked as well and the player stays seated. |
| `burning-car`, `destroyed-car` | — | `{ car }`. The player starts near a door. Press F during the burn or at the wreck to read the entry refusal. |
| `entry-under-fire` | `{ damage: 35 }` | `{ car }`. Starts a locked-car break-in and applies an incoming shot through the normal player damage path. |
| `carjack` | `{ variant: 'moving', modelId }` | `{ car, variant, initialSpeed }`. Press F at the driver’s door. Use `'moving'`, `'fighting'`, `'passenger'`, `'full'`, `'locked'` or `'police'` to exercise braking and ejection, retaliation, two occupants, a stopped car with a driver, a front passenger and (on the Aster and Halden) a rear passenger behind the driver, an uninterrupted break-in, or a police car theft. Police default to a Halden. F at any occupied door pulls that occupant out (`approachSeat(car, seat)` picks the door); the other occupants climb out through their own doors. |
| `tipped-car` | `{ orientation: 'roof', driver: 'player', modelId }` | `{ car }`. Use `'roof'` or `'side'`. The seated player can exit with F or right the car with G after it settles. A `'civilian'` driver tries to right the car after three settled seconds. |
| `explosion-chain` | `{ count: 4, models: ['aster_sedan'] }`, 1–12 cars | `{ cars }`. Cycles through the model IDs. The first engine ignites and the others have pre-damaged engines. Subsequent ignition and explosions use normal blast falloff and fuses. The row stands on open plaza floor 2 m south of the shop row (the shops are solid, and a car spawned in one never burns out), with the player 15 m back; `node scripts/explosion-chain-tiers.mjs` runs it on all four tiers. |
| `explosion-blast` | `{ distances: [3, 5, 9] }`, 1–4 distances from 3 to 12 meters | `{ car, people, distances }`. Places living pedestrians at fixed horizontal offsets from a burning car. Read their health after the fuse expires. |
| `simultaneous-hits` | `{ count: 8 }`, 1–12 | `{ people, effects }`. All hits land before the next render. Choose HIGH quality and at least eight targets to exercise the higher ragdoll and blood caps. |
| `pedestrian-crossing` | — | `{ id, intersection, from, to, phase }`. With pointer lock active, places a pedestrian waiting at a signalized crossing and follows the regular movement and right-of-way rules. |
| `seated-death` | — | `{ car }`. Applies a lethal shot to the seated player. The driver seat clears when the hospital respawn returns the player to walking. |
| `wanted-level` | `{ stars: 1 }`, 0–5 | `{ wanted }`. Official witness reports seed the specified wanted level. Pursuit and decay then run normally. |
| `traffic-flat` | `{ wheel: 'FL', modelId }` | `{ car, role, wheel, shootFrom }`. Starts a moving civilian car with a flat and triggers the regular stop reaction. |
| `traffic-car` | `{ role: 'civilian', wheel: 'FL', modelId }` | `{ car, role, wheel, shootFrom }`. Starts a moving, intact vehicle. Use `role: 'police'` to seed a one-star pursuit with a Halden unless a model is specified. |
| `emergency-patient` | — | `{ person, aim }`. Places a stationary pedestrian and the player near a street. Combat input produces the injury and queues a real ambulance response. |
| `emergency-fire` | — | `{ car, aim }`. Places a heavily damaged Vireo at the curb. Combat input ignites its engine and queues a real fire-engine response. |

Model IDs are `aster_sedan`, `vireo_coupe`, `mote_hatch` and `halden_suv`. Civilian fixtures default to the Aster.

```js
const test = window.__opencityTest;
const { car, cargoPart } = test.run('vehicle', { modelId: 'mote_hatch' });
test.approachPart(car, cargoPart);
test.openPart(car, cargoPart);
// Wait for test.car(car).cargo.accessible before storing.
test.putCargo(car);
test.car(car).cargo;
test.takeCargo(car);
```

`seat(id, seatId)` reads the world-space seat, entry and exit anchors. `approachSeat(id, seatId)` places the player outside that seat's door. Press F for the usual entry or Shift+F to choose the nearest passenger seat. Shift+F uses the front door and requests a front-seat fold when taking a rear seat in the Vireo or Mote. `approachPart(id, partId)` places the player beside an openable panel. Press E to toggle the nearest panel or call `openPart(id, partId, fraction)` with a target from zero to one. The default target is one. `putCargo(id)` boxes reserve ammo for the selected weapon and `takeCargo(id)` returns it to reserve. Both use the same access checks as X and T and return `{ ok, reason?, item?, rounds? }`. `inventory()` reads weapon ammo and collected pickup flags. K saves the car, cargo and inventory. L restores them.

Use `player()` for the pose, health, armor, occupied car, entry action, death state and last vehicle message. `car(id)` returns the model, chassis pose, speeds, occupants, panel fractions and locks, cargo, chassis mass, loaded visual LOD, controls, engine and per-wheel state. `person(id)` returns a pedestrian's position, health, mode, visibility and any crossing in progress. `crossing(intersection)` reports the current phase and vehicle IDs in the intersection, plus the phase and traffic recorded when the fixture pedestrian started crossing. `effects()` reports observed ragdolls, blood particles, decals, fire effects and quality caps. `wanted()` reports heat, state and police counts. `buildingAt(point)` returns the building volume that contains a world-space point or `null`. To check a ground-level spawn, sample at the vehicle or officer’s body height. `frameTimes()` reports up to 240 recent rendered-frame intervals with the sample count, median, P95 and maximum in milliseconds. Use a fresh fixture when measuring an event so earlier frames are excluded.

`wheelPoint(id, wheel)` returns the current world-space hub for `FL`, `FR`, `RL` or `RR`. `tireVisualScale(id, wheel)` reads the rubber mesh scale when the car has its own rendered model. In aim mode, call `aimAt(point)` to aim at a fixed point or `trackWheel(id, wheel)` to keep the crosshair on a moving hub. Fire with the regular mouse input. `reset()` clears the current fixture. After building, use `npm run test:browser -- --scenarios-only` for the city-life checks or `npm run test:browser -- --vehicles-only` for the fleet.

`setDamageStage(id, stage)` sets the engine of a live car to `'clean'`, `'light'`, `'dark'` or `'fire'` and returns the resulting vehicle state. Fire uses the regular 3.2-second fuse. `car(id)` exposes `health`, `zones`, `engineHealth` and `engineStage`. `effects().vehicleEffects` reports burning car IDs, thermal smoke and the pre-fire emitter and particle counts. K and L save and restore the stage, remaining fuse and chassis damage.

```js
const test = window.__opencityTest;
const { cars } = test.run('vehicle-damage', { stage: 'light' });
test.setDamageStage(cars[1], 'dark');
test.car(cars[1]).engineStage;
```

After building, run `node scripts/vehicle-damage-smoke.mjs` to check the four stages and capture the lineup and HUD in `test-results/opencity-damage/`.

## Ambient crime

`window.__opencityTest.crime` drives the NPC crime system described in `docs/AMBIENT_CRIME.md`.

- `trigger(type, { seed, near })` forces an incident now, ignoring the frequency timer and the tier cap. `type` is `'carjack'` or `'mugging'`; `seed` fixes the incident's random choices; `near` is `{ x, z }` or `[x, z]` (default: the player). It returns `{ id }` or `{ error }` (for example when no stopped car or pedestrian is available yet, in which case retry a moment later).
- `incidents()` returns snapshots of every open incident plus the most recent finished ones, with `state`, `phase`, `outcome`, ids, `unitIds` and timestamps.
- `setRate(x)` scales the ambient frequency (`1` = about one incident per 80 s, `0` = none; forced incidents still work).
- `stats()` and `abandonAll()` report counters and close every open incident as `abandoned`.

```js
const test = window.__opencityTest;
const { id } = test.crime.trigger('carjack', { seed: 21 });
// ...wait; then:
test.crime.incidents().find(item => item.id === id).outcome; // 'arrested' | 'escaped' | 'suspect-killed' | 'abandoned'
test.wanted().stars; // stays 0: NPC crimes never raise the player's wanted level
```

Events go out on `window.__opencity.on(...)`: `crime:committed`, `incident:reported`, `incident:dispatched`, `incident:pursuit`, `incident:resolved`.

After building, run `OPENCITY_SMOKE_GPU=1 node scripts/crime-smoke.mjs` (port 5441) to force a carjack and a mugging and wait for both to resolve; it writes `test-results/crime/`.

## Emergency services

`test.emergency()` reports the current dispatch cap, active units, call phases and recent outcomes. `test.activities().emergency` reports the active shift, its timed objective and its map targets.

Run `node scripts/c3-emergency-smoke.mjs` against the production build on a hardware GPU. It uses port 5593 and writes `test-results/c3-emergency/`. Optional case arguments are `medium`, `high`, `low`, `minimal`, `paramedic`, `firefighter` and `compatibility`. Responders run with ordinary ambient traffic enabled. The shift cases stage the straight approaches, then use the normal controls to drive, stop and complete the objectives.

## B3 melee hardware check

After building, run `node scripts/b3-melee-smoke.mjs`. The script stages civilian archetypes and uses captured mouse and keyboard input to check default fists, each quality tier, fight-back, guard and sidestep, knockdown and recovery, the punched-victim wallet demand, firearm transitions, and one-star arrest. It records the actual WebGL renderer and saves captures in `test-results/b3-melee/`. Set `OPENCITY_SMOKE_BUILD` for a separate build directory.
