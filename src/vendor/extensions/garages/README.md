# garages

A vehicle-ownership registry and garages. It is engine-free and class-aware.

The registry knows:
- which owned vehicles exist, and each one's build record (stored opaquely, e.g. `gamesystems.vehicle-build.v1`);
- where each vehicle is: `out`, `stored`, `delivering`, `impounded` or `destroyed`;
- which garages the player owns, at which capacity tier;
- which slot kinds fit which vehicle classes.

It never spawns, renders or prices anything. The host does that from the events and records.

```js
import { createVehicleRegistry } from './extensions/garages/index.js';
const registry = createVehicleRegistry({ now: () => clock.seconds, emit });
registry.addGarage({ id: 'home', kind: 'safehouse', owned: true, slots: [{ id: 'bay-1', kind: 'car', position, yaw }, …],
  tiers: [{ slots: 2, price: 0 }] });
const { id } = registry.register({ class: 'car', model: 'coupe', build, status: 'out', worldId: car.id });
registry.store(id, 'home');        // parks it: the host despawns the world car and shows it in the display slot
registry.retrieve(id, newCar.id);  // takes it out again
```

## Slot kinds and classes

| slot kind | fits |
| --- | --- |
| `car` | car, motorcycle, bicycle |
| `bike` | motorcycle, bicycle |
| `berth` | boat |
| `pad` | helicopter |
| `hangar` | helicopter, plane |

Garage kinds: `safehouse`, `lockup`, `warehouse`, `lot`, `boathouse`, `berth`, `hangar`, `helipad`, `impound`.

## Capacity tiers

A garage lists tiers as `[{ slots, price }]`:
- `quote(id)` returns the next action and its price: `purchase` while the garage is unowned, `upgrade` while a higher tier exists.
- `purchase(id)` and `upgrade(id)` apply it.

Only the first `capacity(id)` slots take vehicles.

## Losing a car

| call | what it does |
| --- | --- |
| `destroyed(id)` | Marks the vehicle destroyed |
| `claim(id, { fee, delay })` | Insured vehicles only. Repairs the build with the `resetCondition(build, record)` option and delivers the vehicle to a garage after `delay`. Pass the vehicle lane's repair (vehicle-spec `resetCondition`). Without one, the build is kept as it is |
| `impound(id, { fee, lot })` | Moves the vehicle to an impound lot |
| `recover(id)` | Returns the fee and the lot |
| `deliver(id, { position, yaw, delay, fee })` | The "call your car" valet: a stored vehicle arrives at `position` after `delay` |

`step()` completes deliveries on the injected clock.

## Saving

`capture()` and `prepareRestore(state)` → `{ commit, notify }` (schema `gamesystems.garages.v1`) plug into the checkpoint
system. A damaged save throws in `prepareRestore` and leaves state untouched. World ids are never saved: the host
re-binds the vehicles it respawns.
