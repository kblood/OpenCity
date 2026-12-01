# OpenCity test scenarios

Open the game with `?test=1` and wait for `window.__opencityTest`. You can also build with `VITE_OPENCITY_TEST=1` to enable it without a query parameter. A regular session skips loading the scenario module, creating fixtures and sampling frame intervals. The separate `?debug=1` query enables the older browser diagnostics.

```js
const test = window.__opencityTest;
const { car, wallX } = test.run('wall-exit');
// Press F after the car settles.
test.player();
test.car(car);
```

`run(name, options)` returns vehicle IDs, pedestrian IDs or the wanted readout for that fixture. Controls and simulation continue normally after setup. Click **Click to look around** for gameplay involving moving traffic or police. Use a fresh page for a clean ambient simulation, effect counters and weapon state. Starting a new fixture removes the previous fixture vehicles and restores player health, wanted level and any pedestrians displaced by the hit fixture. Wait for the hospital respawn before switching away from a lethal fixture.

| Name | Options | Returned handles and expected behavior |
|---|---|---|
| `wall-exit` | — | `{ car, wallX }`. The player starts seated with the left door against a building. F exits to the right. |
| `boxed-exit` | `{ both: false }` | `{ car, blockers }`. A sedan blocks the left exit. With `both: true`, the right door is blocked as well and the player stays seated. |
| `burning-car`, `destroyed-car` | — | `{ car }`. The player starts near a door. Press F during the burn or at the wreck to read the entry refusal. |
| `entry-under-fire` | `{ damage: 35 }` | `{ car }`. Starts a locked-car break-in and applies an incoming shot through the normal player damage path. |
| `tipped-car` | `{ orientation: 'roof', driver: 'player' }` | `{ car }`. Use `'roof'` or `'side'`. The seated player can exit with F or right the car with G after it settles. A `'civilian'` driver tries to right the car after three settled seconds. |
| `explosion-chain` | `{ count: 4 }`, 1–12 | `{ cars }`. The first engine ignites and the others have pre-damaged engines. Subsequent ignition and explosions use normal blast falloff and fuses. |
| `simultaneous-hits` | `{ count: 8 }`, 1–12 | `{ people, effects }`. All hits land before the next render. Choose HIGH quality and at least eight targets to exercise the higher ragdoll and blood caps. |
| `seated-death` | — | `{ car }`. Applies a lethal shot to the seated player. The driver seat clears when the hospital respawn returns the player to walking. |
| `wanted-level` | `{ stars: 1 }`, 0–5 | `{ wanted }`. Official witness reports seed the specified wanted level. Pursuit and decay then run normally. |
| `traffic-flat` | `{ wheel: 'FL' }` | `{ car, role, wheel, shootFrom }`. Starts a moving civilian car with a flat and triggers the regular stop reaction. |
| `traffic-car` | `{ role: 'civilian', wheel: 'FL' }` | `{ car, role, wheel, shootFrom }`. Starts a moving, intact vehicle. Use `role: 'police'` to seed a one-star pursuit with a police unit. |

Use `player()` for the pose, health, armor, seat, entry action, death state and last vehicle message. `car(id)` returns the chassis pose, speeds, occupants, controls, engine and per-wheel state. `effects()` reports observed ragdolls, blood particles, decals, fire effects and quality caps. `wanted()` reports heat, state and police counts. `frameTimes()` reports up to 240 recent rendered-frame intervals with the sample count, median, P95 and maximum in milliseconds. Use a fresh fixture when measuring an event so earlier frames are excluded.

`wheelPoint(id, wheel)` returns the current world-space hub for `FL`, `FR`, `RL` or `RR`. `tireVisualScale(id, wheel)` reads the rubber mesh scale when the car has its own rendered model. In aim mode, call `aimAt(point)` to aim at a fixed point or `trackWheel(id, wheel)` to keep the crosshair on a moving hub. Fire with the regular mouse input. `reset()` clears the current fixture. Use `npm run test:browser -- --scenarios-only` for the focused browser checks after building.
