# buildings

A data-driven building kit. It is engine-free (no three.js import) and deterministic for a seed. A game turns its
output into meshes and colliders.

```
catalog (archetypes, business types, light kinds, tier rules)
  → grammar (createShell: box, trim, detail, lit, pool, pane, sign, wall-with-openings, slab-with-holes, ramp, stairs, rail,
             door, ladder, cell, spawn, slot, light, business)
  → generators (one per archetype, in lot space; storefronts.js for the storefront row, parts.js for the shared
                palettes, the business-slot factory and facade pieces)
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
| `details` | interior furnishing, dropped by distance per tier. `solid` ones still collide; `tag` names it (register, bed, …). `cover: true` marks a covered floor or a wall or ceiling lining (soffits under canopies and walkways too): a host keeps those drawn past the detail radius (sort them first and shorten the instance count), so an open roller door or shopfront still shows a room, not the sky-lit ground. Hosts should light details as indoors (direct light scaled down, and faces pointing down lit by a neutral side light rather than a hemisphere's ground colour), so an interior looks the same on tiers with and without shadow maps and a white ceiling stays white |
| `glass` | panes with `id`, `smashable`, and an optional `light` group they glow with. Panes share one dark tint (`#41575f`), so a building's windows read as glass by day. A lit pane should glow one warm interior colour whatever its day tint (OpenCity uses `#ffd9a8`), so a tinted pane does not glow teal at night |
| `lit` | emissive panels in light group `light`, at a `level` share of the group |
| `pools` | light pools: the soft disc a light throws (`size` [2 across, 0.02, 2 along], `at` a few cm off the surface), in light group `light` at a `level` share. `surface` is `floor` (the default), `ceiling` (the halo round a ceiling light, facing down) or `wall` (a wash below a wall lamp, facing the pool's yaw, `along` running up the wall). Hosts draw them as one additive decal batch, so a lit garage, forecourt or facade reads lit at night with no real light |
| `signs` | `{ id, text, at, size, style: box/neon/glyph, color, background, light }`, packed into one atlas by `layoutAtlas` (when the faces do not fit at `pixelsPerMetre`, it steps the density down until they do, so no sign is left blank; the result's `pixelsPerMetre` says what it used, and a host should size its atlas so a city keeps about 96). Without a `color`, `shell.sign` picks the lettering with `ink(background)` (navy or cream, whichever has the higher contrast). `paintAtlas(ctx, atlas, { panelAlpha })` paints the panel at `panelAlpha` (0.5) and the lettering opaque: the alpha is a glow mask, so a host can make a lit sign glow mostly in its lettering. Hosts that ignore alpha see the same colours |
| `doors` | `{ id, kind: hinge/slide/roller, lock: never/always/hours/owner, business?, property?, auto, radius, vehicle?, glass? }`. `glass: true` is a glazed leaf (a shop's sliding door): draw it see-through |
| `cells` | interior volumes `{ id, center, size, yaw, portals: [doorId], light? }` for enter/leave events. `light` names the group that lights the room: a host can give the furnishings inside a little fill from it at night (OpenCity adds `diffuse × level × darkness` to details in the cell), so a lit shop seen through clear glass shows its stock instead of a dark box behind glowing glass |
| `spawns` | NPC spots `{ id, role: staff/customer/resident, at, yaw, business? }` |
| `slots` | vehicle and service spots (`service` pumps, `car` parking stalls) |
| `businesses` | business slots, see below |
| `lights` | groups `{ id, kind, business?, property? }`. The kind (`LIGHT_KINDS`) says how the group follows dark and trading: `shop` (a shop's ceiling panels: on while trading, a few night lights when shut), `fascia` (a shop's name sign: lit through the evening whether it trades or not), `open` (an OPEN placard: lit only while trading), and `sign`, `canopy`, `interior`, `walkway`, `pool`, `window` |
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
| `gas-station` | 30 × 30 | convenience, fuel | Store with sliding doors, counter, aisles and fridges. Canopy with a light soffit, a brand fascia under a painted capping band and a lit edge strip, a grey roof membrane, and 4 pumps (vehicle service points), a road-scale price pylon (4.4 × 5 m panel, 10 m high, 0.5 m figures), roof ladder |
| `motel` | 30 × 30 | motel-office | Two-storey L of rooms round the lot (a west-facing wing turns the corner, the stair sits in the inner corner) with walkways (open rail). Office with a roof sign on posts, pool, a two-faced pylon (name and VACANCY on deep navy). Room 1 is rentable (owner door, bed, parking stall) |
| `parking-garage` | 30 × 30 | parking | Three dark asphalt ramps with painted lane edges to the roof; a lit entry band (soffit, drive pools, kerb lamps, an ENTER sign, a clearance plate lit with the sign) so the entry reads open; the ground floor under the deck is a covered lining, so it reads as shade on every tier, shadow maps or not. 48 stall slots, a cell per level, a pay booth. Full-height fins stand proud of the parapets on the street face under a name band (cream on navy); open louvres on a sill screen the ramp bands |
| `lockup-garage` | units × 3.4 (6.75 for two-car units) by 9, 3.7 high | (none) | A row of `units` (4) garages, `slotsPerUnit` (1) cars each, behind framed roller doors with `lock: 'owner'`; a number plate above each door, wall packs on the piers (lit lens, a short dim scallop under the lamp, apron pool) and a name fascia with a coping under two gooseneck lamps. Inside, dressed to read through an open door past a parked car: two-tone painted block linings, a batten light washing the back wall (on while the unit is owned), open steel shelving of boxes and tubs, a workbench with a vice under a pegboard of tools, a red tool chest, a stack of spare tyres with jerry cans under a wall cabinet, a ladder hung on the side wall, the car bay kept clear |
| `garage-warehouse` | 16 × 15 | (none) | 8 display bays opened by capacity tiers |
| `storefront-row` | units' width × `depth` (default 18) | 22 storefront trades | Two storeys at real dimensions (a 5.0 m retail floor with a 3.9 m shop ceiling, a 3.6 m upper storey, 1.1 × 2.2 m doors under a glazed transom, glazing from a 0.45 m riser to a 3.2 m head): walk-in shop units on the ground floor, solid party walls between them (stall riser, glazing, glass hinge door under a transom, eyebrow canopy with a 0.4 m fascia, end returns and downlights, a box sign standing on the canopy slab behind the fascia (kept a metre in from the row's ends) so the canopy never cuts it, an OPEN placard inside one glazing pane that lights only while trading, while the name sign and a few night lights stay on after hours), upper windows you cannot enter, a streamline parapet with a stepped pediment carrying the building name in 0.6 m letters (cream on navy, so only the lettering glows at night). `units: [{ id, type, from, to, door?, name?, accent?, anchor?, mirror?, hours?, slot? }]` places each unit (default: four equal shops); `anchor` is the counter's z for counter trades and the customer's spot for `clothing` and `barber`, which face a mirror on a partition behind `mirror`, so a host's own counter hit boxes and fitting rooms line up. `depth` is the row's depth on plan (real shops are 15 to 25 m deep; deep rooms get an island gondola in a market and a stock room behind a gun store's counter). Dressed types: `convenience` (till counter, fridge wall, gondola, menu board), `gun-store` (glass display case with posts, rails and a strip light over handguns on felt, a long-gun rack on a pale board, ammunition shelving down the side walls past the counter's 3.4 m customer zone, posters beside the counter), `clothing` (mirrors that show the room rather than daylight, a fitting cubicle with side panels, a half-drawn pleated curtain and a lettered FITTING ROOM header, a slatwall bay of face-out shirts kept behind the mirror's plane, a look-book banner, the till at the back on the rail side, a rail of garments on hangers toward the windows, folded stock, mannequins), `barber` (mirror wall, a hydraulic barber's chair, a lettered price board, checker floor, waiting bench, a lit pole on the pilaster at the unit line); the rest get a counter and stocked shelves |
| `safehouse-garage` | 14 × 14 | (none) | Flat over a free 2-car garage |

Facade parts in `parts.js` work on any wall: `faceFrame(axis, plane, facing)` maps `(along, y, out)` onto a wall on the
`z` or `x` axis facing either way, and `hollowWindow(..., { face })` dresses a window on it. `glaze(..., frames, level)`
takes the glass's own glow share: low (about 0.15) in front of a lit, furnished room, higher where nothing is behind.

The real-size profile is described under *Real-size profile* below. To add a legacy archetype, add a catalog entry (`ARCHETYPES`, plus `naming` for its name list) and a generator in
`GENERATORS`. A generator receives `{ random, name, ...options }` and returns a lot-space descriptor. Keep every name
original: `isAllowed` checks names against `DENIED` (real brands and other games' businesses).

Build new archetypes at real-world dimensions: a retail ground floor 4.5 to 6 m floor to floor, upper storeys 3 to 4 m,
doors 0.9 to 1.1 m wide and 2.1 to 2.2 m high (shop doors at the top of that, under a glazed transom), real footprints (a convenience store
250 to 400 m², shop depths 15 to 25 m). The B9-1 generators (gas station, motel, parking garage) still have fixed sizes
for a 30 × 30 m lot; their storeys and doors are real, but their stores and decks are smaller than real ones. New buildings at real size belong in the real profile below.

## Real-size profile (`profile: 'real'`, R7-3)

The archetypes above are the toy-scale kit (30 x 30 m lots, 3 m storeys). Milestone 0.4 builds the city at real size, so the
kit also has a **real profile**: separate catalog entries (`REAL_ARCHETYPES` in `real-catalog.js`, ids ending `-real`) and
generators (`REAL_GENERATORS`). The legacy descriptors are untouched, so a host chooses a scale by choosing an id.
`buildSite({ archetype: 'supermarket-real', ... })` places both kinds the same way. Every dimension is built from the
sourced table in `real-scale.js` (`RANGES`, `DOORS`, `WINDOWS`, `STOREY`, `PARKING`, `CORRIDOR`, `PLAYER`), and
`webxr-demo/tests/buildings-real.test.js` checks each descriptor against it.

| archetype | lot (m) | building | storeys | `enterable` |
| --- | --- | --- | --- | --- |
| `gas-station-real` | 50 x 45 | 20 x 14 m store = 280 m2 (NACS 283); 24 x 14 m canopy at 5.0 m clear, 3 islands, 12 positions; 9.2 m pylon | 1 x 4.5 | `full`: store cell, slider, till, aisles, pumps |
| `motel-real` | 60 x 45 | L of two-storey wings, 4.0 x 8.2 m rooms, 1.5 m galleries, 14 x 9.5 m office, 11 x 5.5 m pool | 2 x 3.1 | `full`: office and room 1; other rooms exterior |
| `parking-garage-real` | 42 x 62 | 36.6 x 56.7 m (two 18.3 m bays, 9.15 x 8.1 m columns), 4 decks, sloped east bay | 4 x 3.2 | `full`: ground deck, stairs, ramp |
| `lockup-row-real` | 28 x 12 | 8 units of 3.3 x 6.5 m, 2.9 x 2.4 m roll-up doors | 1 x 2.9 | `full`: every unit is a rentable cell |
| `warehouse-real` | 104 x 190 | 96 x 150 m tilt-up shed, 9.75 m clear, 20 dock doors, 12 m office corner, trailer court | 1 x 10.5 | `exterior` |
| `tower-real` | 64 x 76 | podium 60 x 56 m (5.5 + 2 x 3.9), shaft 52 x 46 m = 2,392 m2 x 22 floors of 3.9, crown 36 x 30 m: 106.9 m | 27 | `lobby`: 24 x 14 m lobby |
| `apartment-real` | 56 x 40 | 48 x 20 m block, 4.5 m lobby floor and 5 x 3.1 m residential floors, balconies, front car park | 6 | `lobby`: 12 x 8 m lobby |
| `strip-centre-real` | 150 x 96 | 60 x 58 m = 3,480 m2 anchor and ten 8.4 x 18 m inline suites (5.0 m), 38 m car park | 1 x 5.5 | `full`: anchor store, two suites; other suites exterior |
| `supermarket-real` | 100 x 110 | 60 x 60 m = 3,600 m2, 5.5 m high, 6 checkouts, 16 gondola rows 2.4 m apart | 1 x 5.5 | `full` (tier A) |
| `house-real` | 21 x 37.5 | 17.4 x 12 m = 209 m2 (garage 5.8 m door), 4:12 gable roof, lanai cage and 9 x 4.5 m pool | 1 x 2.9 | `exterior` |

### `enterable` (R7 �3.4)

Every real descriptor carries `enterable`: `full` (tier A: cells, portals, doors, staff and customer spots, business slots),
`lobby` (tier B: one lobby cell and its street door; the rest sealed) or `exterior` (tier C: no cells and no live doors; a
door is a flat leaf on the wall). The catalog holds the default per archetype. Descriptor fields beyond the legacy ones:
`profile: 'real'`, `schema: 'gamesystems.building-real.v1'`, `enterable`, `storeys: [{ use, height }]` (floor to floor, metres,
from the ground up), `height` (their sum), `footprint` (= the lot), `facade` and `plan`. `plan` is a bag of numbers a test
or host reads (`lot`, `lotArea`, `building`, areas, counts) and `plan.entrance: [x, z]` is the main door in **lot space**
(not moved by `placeDescriptor`; use `lotTransform(lot).point`). Door objects carry `use`, a row of `DOORS`.

Real dimensions to know: storeys `retailGround` 4.5-6.1 m, upper 3.0-4.0 m (office 3.9, residential 3.1, mixed 3.5), lobby
4.5-7.0 m, parking 2.9-3.7 m; doors: personal 0.91 x 2.13, residential 0.91 x 2.03, storefront pair 1.83 x 2.13, slider 2.44,
lobby pair 2.44 x 2.74, double garage 4.9 x 2.1, lock-up 2.9 x 2.4; the player's 1.76 m / 0.34 m capsule fits every walking door
and every aisle (`CORRIDOR`: shop aisle 0.915 m, dwelling 0.91 m, commercial 1.12 m); stalls 2.7 x 5.5 m on a 7.3 m aisle.

### Facade spec (`gamesystems.facade-spec.v1`) for the facade renderer (R7-4)

`descriptor.facade` says what the walls are made of, so a renderer can instance trim-sheet modules and interior-mapped
windows without reading the massing boxes. The massing itself is built **from** the spec (`real-envelope.js`), so the two cannot
disagree: every opening, pane and door in `boxes`/`glass`/`doors` is a bay below.

```js
facade = {
  schema: 'gamesystems.facade-spec.v1', profile: 'real',
  style,                       // a trim-sheet row id: FACADE_STYLES (stucco, stucco-band, brick, precast, tilt-up, block-cmu,
                               //   curtain-wall, metal-panel, storefront-metal, concrete-open, siding)
  palette: { wall, trim, accent, glass, roof },      // hex colours
  storeys: [{ index, use, y, height }],              // the storey table, y = floor level above the ground
  totalHeight,
  faces: [{ id, origin: [x, 0, z], yaw, length, height, rows: [...] }],
  trims: { parapet, band, plinth, gallery, canopy, balcony, ... },   // relief bands drawn only near the camera
  roof: { kind: 'flat' | 'gable', parapet | pitch, ridge, rise, overhang },
  night: { windowLit: { <use>: fraction } },         // what share of a use's windows glow at night
  notes,
}
face.rows[i] = { id, y0, y1, storeys: [first, last + 1], repeat, bays: [...] }
bay          = { kind, width, from, to, ...kind fields }
```

Conventions (lot space, metres, y up; `placeDescriptor` moves `origin` and adds the lot yaw to every `yaw` like any other point):

- A **face** is one outer wall. `origin` is its LEFT end on the ground, seen from outside. `yaw` is the outward direction: yaw 0
  faces +z (the street). The rightward axis is `u = (cos yaw, 0, -sin yaw)` and the outward normal `n = (sin yaw, 0, cos yaw)`. A bay
  spans `origin + u * from` to `origin + u * to`.
- A **row** is a band `y0..y1` of the face (metres above the ground). `storeys: [a, b]` are the storey indices it stands for.
  `repeat` > 1 means the same floor repeated: `y1 - y0` is ONE floor and copy `k` sits at `y0 + k * (y1 - y0)` (a tower's
  typical floor is one row with `repeat: 22`).
- **Bays** cover a row from 0 to `face.length` without gaps (`validateFacade` checks it). `bay.kind` is one of `BAY_KINDS`:
  `storefront`, `entrance`, `lobby`, `window`, `ribbon`, `curtain`, `balcony`, `spandrel`, `blank`, `garage-door`,
  `loading-door`, `louvre`, `screen`, `open`.
- Glazed kinds (`window`, `storefront`, `curtain`, `ribbon`, `balcony`) carry `glazing: { inset, sill, head }`: the glass is
  `inset` m in from each bay edge, from `sill` to `head` above the row base. A `window` bay is the structural module; the window
  is the glazing inside it (`windowBay(width, { win, sill, head })`). Runs of adjacent `ribbon`/`curtain` bays are one opening in
  the massing (the mullions are the renderer's job).
- `entrance`, `lobby`, `garage-door` and `loading-door` bays carry `use` (a row of `DOORS`) and, when the door is live, `door`
  (the id of the door in `descriptor.doors`); without `door` the leaf is a flat painted panel (`color`).
- `open`/`louvre`/`screen` bays are openings without glass (parking decks, vents); `sill` (default 1.0 m) is the guard height, `pier` (m, default 0) the
  column width left at each bay edge and `beam` (default 0.5 m) the beam depth under the row top.
- Optional bay hints for the massing and the renderer: `glow: true` (a pane that is always lit at night, lobbies and shop fronts), `paneGroup: n` (a merged
  `ribbon`/`curtain` run is cut into panes of n modules, so night windows light one by one), `mull: true` (merged run gets a mullion per module). `envelope()`
  also takes `backing: { depth, color }`: a visual back wall behind the glazing of the upper rows until interior cards replace it.
- `card` names the interior-mapping room card for a window: `apartment`, `office`, `hotel`, `shop`, `storage`, `lobby`, `garage`,
  `dark` (a shut room), `none` (flat glass). `balcony: depth` is the slab depth. A blank bay may carry `panel` (a style override).
- `envelope()` tags what it builds for the facade renderer (`extensions/facades`, `kitSite`): its wall pieces carry
  `facade: 'wall'`, the `roofEdge` slab `facade: 'roof'`, and a pane of a bay with a `card` carries
  `facade: { card, room: [width, height, sill] }`: the room it looks into (one bay wide, a storey tall) and the height of the
  pane's bottom edge above that room's floor.
- Heights inside a face are the storey table's; `face.height` is the face's top, `totalHeight` the building's.

Verified by the tests: bays contiguous, rows inside faces, every `door` exists with a matching use and fits its bay, storey
heights sum to `height`.

## Tiers

`TIER_RULES` sets, per tier (`minimal`, `low`, `mid`, `high`; `medium` is accepted):

- the detail and sign draw radius;
- the NPC spots per building. Staff of an open business always spawn; customers fill the rest;
- the active interior cells;
- whether panes are separate (on every tier now: a window without its pane reads as a hole).

The runtime does no work per frame beyond a distance check per door and cell. A light group reports only when its
level moves by more than 0.02.
