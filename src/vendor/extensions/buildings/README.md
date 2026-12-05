# buildings

A data-driven building kit. It is engine-free (no three.js import) and deterministic for a seed. A game turns its
output into meshes and colliders.

```
catalog (archetypes, business types, light kinds, tier rules)
  → grammar (createShell: box, trim, detail, lit, pane, sign, wall-with-openings, slab-with-holes, ramp, stairs, rail,
             door, ladder, cell, spawn, slot, light, business)
  → generators (one per archetype, in lot space)
  → layout (placeDescriptor: lot space → world space)
  → runtime (doors, locks, interiors, lights, business open state, NPC spawn points per tier)
property (ledger: buy, rent, safehouse, checkpoint)      signs (atlas layout + paint on an injected Canvas2D)
```

## Quick start

```js
import { buildSite, createNamer, seeded, createBuildingRuntime, createPropertyLedger } from './extensions/buildings/index.js';

const namer = createNamer(seeded(1704));                      // unique, original names city-wide
const station = buildSite({ archetype: 'gas-station', id: 'gas-1', namer,
  lot: { x: -168, y: 0.16, z: -72, yaw: Math.PI / 2 } });     // lot +z (the street side) faces +x

const property = createPropertyLedger({ today: () => clock.day });
const runtime = createBuildingRuntime({
  owns: id => property.owns(id),
  onDoor: (door, openness, passable) => { /* move the door mesh; suspend the blocker body while passable */ },
  onLight: (group, level) => { /* set emissive / light intensity for the group */ },
  emit: (type, detail) => bus.emit(type, detail),
});
runtime.add(station);
// every frame
runtime.frame({ hour, dark, viewer: player.position, vehicle: player.inVehicle });
runtime.step(dt);
```

## Descriptor

All parts are boxes: `{ at, size, color, yaw, pitch }`, with `at` at the centre. A host can therefore draw a whole
city of shells in one instanced draw and collide with the same boxes. Rotation is `Euler(pitch, yaw, 0, 'YXZ')`.

| field | what |
| --- | --- |
| `boxes` | the shell. `solid: true` collides; `solid: false` is trim with no collider |
| `details` | interior furnishing, dropped by distance per tier. `solid` ones still collide; `tag` names it (register, bed, …) |
| `glass` | panes with `id`, `smashable`, and an optional `light` group they glow with |
| `lit` | emissive panels in light group `light`, at a `level` share of the group |
| `signs` | `{ id, text, at, size, style: box/neon/glyph, color, background, light }`, packed into one atlas by `layoutAtlas` |
| `doors` | `{ id, kind: hinge/slide/roller, lock: never/always/hours/owner, business?, property?, auto, radius, vehicle? }` |
| `cells` | interior volumes `{ id, center, size, yaw, portals: [doorId] }` for enter/leave events |
| `spawns` | NPC spots `{ id, role: staff/customer/resident, at, yaw, business? }` |
| `slots` | vehicle and service spots (`service` pumps, `car` parking stalls) |
| `businesses` | business slots, see below |
| `lights` | groups `{ id, kind, business?, property? }`. The kind (`LIGHT_KINDS`) says how the group follows dark and trading |
| `garages` | garage declarations for the `garages` extension: `{ id, kind, label, slots, tiers, owned?, door, entry, cell, property? }` |
| `properties` | ownable or rentable units: `{ id, kind: buy/rent/free, label, price?, rentPerDay?, safehouse, bed?, door, garage? }` |
| `ladders` | `{ id, bottom, top, yaw }` |

## Business slot contract (`gamesystems.business-slot.v1`)

One slot per trading unit. The shell provides the places; a binder (for example the `business` extension) provides
what happens there.

```
{ schema, id, building, type, name, district?, interior: { center, size, yaw } | null,
  entrances: [{ door, position, yaw }], counters: [{ id, position, yaw, staff }], service: [{ id, kind, position, yaw, radius, vehicle }],
  queue: [point], staff: [{ id, role, position, yaw }], customers: [point], stock: [{ id, kind, position, size, yaw }],
  seats: [{ id, position, yaw }], robbery: { anchor, register, safe, alarm } | null, hours: { always } | { open, close }, lights: [groupId] }
```

Hours use 0–24, and `close` below `open` crosses midnight. The binder owns the trading truth. It calls
`runtime.setOpen(id, bool | null)` or `setHours`, and the doors with `lock: 'hours'` and the sign and interior lights follow.

## Archetypes

| archetype | lot | hosts | notes |
| --- | --- | --- | --- |
| `gas-station` | 30 × 30 | convenience, fuel | Store with sliding doors, counter, aisles and fridges. Canopy with 4 pumps (vehicle service points), price pylon, roof ladder |
| `motel` | 30 × 30 | motel-office | Two-storey room wing with walkway and stairs. Office, pool, pylon. Room 1 is rentable (owner door, bed, parking stall) |
| `parking-garage` | 30 × 30 | parking | Three ramps to the roof. 48 stall slots, a cell per level, a pay booth |
| `lockup-garage` | units × 6.75 by 9 | (none) | One garage per unit behind a roller door with `lock: 'owner'` |
| `garage-warehouse` | 16 × 15 | (none) | 8 display bays opened by capacity tiers |
| `safehouse-garage` | 14 × 14 | (none) | Flat over a free 2-car garage |

To add an archetype, add a catalog entry (`ARCHETYPES`, plus `naming` for its name list) and a generator in
`GENERATORS`. A generator receives `{ random, name, ...options }` and returns a lot-space descriptor. Keep every name
original: `isAllowed` checks names against `DENIED` (real brands and other games' businesses).

## Tiers

`TIER_RULES` sets, per tier (`minimal`, `low`, `mid`, `high`; `medium` is accepted):

- the detail and sign draw radius;
- the NPC spots per building. Staff of an open business always spawn; customers fill the rest;
- the active interior cells;
- whether panes are separate.

The runtime does no work per frame beyond a distance check per door and cell. A light group reports only when its
level moves by more than 0.02.
