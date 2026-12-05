# buildings

A data-driven building kit. It is engine-free (no three.js import) and deterministic for a seed. A game turns its
output into meshes and colliders.

```
catalog (archetypes, business types, light kinds, tier rules)
  → grammar (createShell: box, trim, detail, lit, pool, pane, sign, wall-with-openings, slab-with-holes, ramp, stairs, rail,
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
| `boxes` | the shell. `solid: true` collides; `solid: false` is trim with no collider; `hidden: true` (from `shell.collider`) collides but is never drawn, e.g. a stair side behind an open breeze-block screen or an open rail. Lot paving, paint and decks on the ground run down to 0.2 m below grade: hosts render shadow maps from back faces, and a centimetre-thin slab puts its back face inside the shadow bias of its own top (acne rings) |
| `details` | interior furnishing, dropped by distance per tier. `solid` ones still collide; `tag` names it (register, bed, …). `cover: true` marks a covered floor or wall lining: a host keeps those drawn past the detail radius (sort them first and shorten the instance count), so an open roller door or shopfront still shows a room, not the sky-lit ground. Hosts should light details as indoors (direct light scaled down), so an interior looks the same on tiers with and without shadow maps |
| `glass` | panes with `id`, `smashable`, and an optional `light` group they glow with. Panes share one dark tint (`#41575f`), so a building's windows read as glass by day. A lit pane should glow one warm interior colour whatever its day tint (OpenCity uses `#ffd9a8`), so a tinted pane does not glow teal at night |
| `lit` | emissive panels in light group `light`, at a `level` share of the group |
| `pools` | light pools: the floor disc a downlight throws (`size` [2r, 0.02, 2r], `at` a few cm above the floor), in light group `light` at a `level` share. Hosts draw them as one additive decal batch, so a lit garage or forecourt reads lit at night with no real light |
| `signs` | `{ id, text, at, size, style: box/neon/glyph, color, background, light }`, packed into one atlas by `layoutAtlas`. Without a `color`, `shell.sign` picks the lettering with `ink(background)` (navy or cream, whichever has the higher contrast). `paintAtlas(ctx, atlas, { panelAlpha })` paints the panel at `panelAlpha` (0.5) and the lettering opaque: the alpha is a glow mask, so a host can make a lit sign glow mostly in its lettering. Hosts that ignore alpha see the same colours |
| `doors` | `{ id, kind: hinge/slide/roller, lock: never/always/hours/owner, business?, property?, auto, radius, vehicle?, glass? }`. `glass: true` is a glazed leaf (a shop's sliding door): draw it see-through |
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
| `motel` | 30 × 30 | motel-office | Two-storey room wing with walkway (open rail) and stairs. Office with a roof sign on posts, pool, pylon. Room 1 is rentable (owner door, bed, parking stall) |
| `parking-garage` | 30 × 30 | parking | Three ramps to the roof. 48 stall slots, a cell per level, a pay booth. Full-height fins stand proud of the parapets on the street face under a name band (cream on navy); open louvres on a sill screen the ramp bands |
| `lockup-garage` | units × 3.4 (6.75 for two-car units) by 9, 3.7 high | (none) | A row of `units` (4) garages, `slotsPerUnit` (1) cars each, behind framed roller doors with `lock: 'owner'`; a number plate above each door, wall packs on the piers and a name fascia with a coping |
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
- whether panes are separate (on every tier now: a window without its pane reads as a hole).

The runtime does no work per frame beyond a distance check per door and cell. A light group reports only when its
level moves by more than 0.02.
