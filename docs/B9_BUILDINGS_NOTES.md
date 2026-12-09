# B9 buildings: notes for the other lanes

B9-1 adds the GameSystems kits `extensions/buildings` and `extensions/garages`, and the OpenCity adapter in
`src/game/buildings/` (`sites.js` places the shells, `view.js` draws them, `index.js` wires the runtime, the registry,
doors, the J pages and the save). The plan and the contracts are in [B9_BUILDINGS_PLAN.md](B9_BUILDINGS_PLAN.md).
`?buildings=off` turns the whole lane off, for A/B checks.

## For B10 (business function layer)

- Business slots come from `buildings.businesses(filter)` and `buildings.business(id)` in the
  `gamesystems.business-slot.v1` format (plan §6). In B9-1 the slots are the fuel shop (Egret Fuel Stop: `convenience`
  and `fuel`), the motel office and the parking garage.
- **Merge them with your provisional lots; don't replace them.** `src/game/business/index.js` reads
  `buildings?.businesses?.() ?? city.businessLots.slots`. If you pass the B9 object as it stands, every provisional lot
  disappears, because B9 has only three slots so far. Register both lists, and drop a provisional lot only when a B9
  slot of the same kind stands within about 40 m of it.
- Order in `main.js`: `createCityBuildings` now runs just before `createCityBusinesses`. Pass that result
  (`buildings`, which has `businesses(filter)`), not `city.buildings`, which is never set. B9 only sets
  `city.buildingSites` (the placed descriptors).
- **Plaza storefronts (B9-2, done).** The `plaza-row` site (`SITES` in `src/game/buildings/sites.js`, kit archetype
  `storefront-row`) is one two-storey streamline row on the plaza's south half, *Sawgrass Commons*, with four walk-in
  shops: Latch & Lead (armory), Brass Comb Barbers, Wren Corner Market (store) and Thread & Tack (outfitter). It is
  built at real dimensions: a 5.0 m shop floor (3.9 m ceiling), a 3.6 m upper storey, 1.1 × 2.2 m glass doors under a glazed transom,
  29 × 9.4 m on plan (see "For R7" for why not deeper). Its units
  are built round the economy origins (`plazaRowUnits(city, lot)`): each door stands on its origin's x, 3.4 m in front
  of it; the market counter is on the origin, the armory's at z+1.03, the outfitter's fitting spot at z−0.35 and the
  barber chair at z−0.2, all facing +z. Behind the armory counter a partition closes off a stock room; the market has
  an island gondola down the middle. `applySites` adds `store`, `armory`, `outfitter` and `barber` to
  `city.replacedKiosks`, and each unit's business slot carries `kiosk: <id>`.
- B10's four interim units are gone from `UNITS` in `src/game/business/plaza.js`. Only the two ATM booths are left
  there. `reservePlazaUnits` now **adds** to `city.replacedKiosks` instead of replacing the set, so B9's ids survive.
- The armory slot keeps C8's hours (`OPEN_HOUR`/`CLOSE_HOUR` from `economy/store-logic.js`). Its door locks after hours.
  The other three trade round the clock, as the kiosks did. A shop's `hours` door never traps a player who is inside
  when it shuts: the door still opens from inside its own cell (kit runtime, `'hours'` and `'owner'` locks; `'always'`
  and manual locks still hold).
- Hours: a slot's `hours` lock its `hours` doors (store, office) when it is closed. You own trading truth, so call
  `buildings.runtime.setOpen(slotId, true | false | null)` to force it open or shut, or to hand it back to its hours,
  and `setHours(slotId, hours)` to change them. A single door can also be held shut with
  `runtime.doors.lock(doorId, true)`.
- Lights: a slot's `lights` are runtime light ids, and `runtime.lights()` gives their levels. A robbery or a closed
  business can dim them.

## Night lighting without lights (for A7 and any lane adding shells)

- Lit panels only emit, so before the visual pass a garage or forecourt read dark at night: nothing fell on the
  floor. Every downlight now also declares a **light pool** (`shell.pool(at, radius, color, light)`, descriptor
  `pools[]`): a floor disc in the same light group. `view.js` draws a site's pools as one additive, unlit, fogless
  decal batch, driven by the same per-instance `aLevel` attribute as the panels. A pool costs one fill pass on the
  pixels it covers and no light, no shadow map and no program switch at runtime.
- Hollow windows (Wren Flat, motel rooms you cannot enter) get a dark curtain 0.4 m behind warm glass, so the opening
  is dark by day and glows when its light group is on.
- Interiors are lit as indoors: the detail batch scales direct light (the sun) by 0.22, so a garage floor or a store
  looks the same on LOW and MINIMAL (no shadow maps) as on HIGH, where the slab shadows it. Details marked `cover`
  (covered floors, linings) sort first and stay drawn past the tier's detail radius (the instance count is cut, no
  upload), so an open roller door never shows the sunlit lot ground.
- Panes share one dark day tint (`#41575f`, the kit default) and glow one warm interior colour (`#ffd9a8`) whatever
  that tint, so a lit window reads as a room behind glass and never glows teal. Motel rooms that are not taken stay
  nearly dark, so the row does not read as a lit strip.
- Signs glow through the atlas alpha: the lettering is opaque and the panel half transparent. The sign material's glow
  is `colour × mix(0.45, 1, alpha mask) × smoothstep(0.04, 0.35, max channel)`, so bright lettering glows in full, a
  panel glows at about half, and dark lettering on a light panel stays dark (a light box under black letters) instead of
  washing out to grey. Lettering colour comes from the kit's `ink(background)` (navy or cream) unless a sign names one.
- Lot paving, paint lines and decks laid on the ground run 0.2 m below grade in the kit (`paved()`). three.js renders
  shadow maps from back faces, and the back face of a 1.2 cm slab sits inside the sun's bias: HIGH and MEDIUM showed
  concentric acne rings across every lot until the slabs got thick.
- Pools also lie on ceilings and walls (`surface: 'ceiling' | 'wall'`, `radius` as `[across, along]`). A canopy light
  gets a halo on the soffit round it, and a wall pack throws a short scallop on the wall just under it as well as the
  apron pool, so its light starts at the wall base instead of floating a metre out. Same batch, same program; the view
  only picks the plane's pitch per surface. Keep wall pools short and dim (B9-2: the core half a metre under the lens,
  at most 0.8 m along, 0.1 to 0.12 of the group). A wash the height of the wall read as a lit egg in the blind review,
  on a narrow pier between two roller doors as a white strip, and centred a metre down as a disc floating free of the
  lamp.
- A sign that must read from across a square or a road wants dark plaques with light lettering (cream `#f3ead6` or amber
  on navy `#1d2a36`): a light plaque glows as a white slab at night even at half alpha. Size lettering for its distance:
  the plaza pediment's name is 0.6 m high, the gas pylon's prices 0.5 m. A shop's box sign stands on its canopy's front
  edge; on the facade band above a 1.5 m canopy, the canopy edge hid the lettering's lower third from the square.
- The city's hemisphere light has a brown ground colour (`#8f7e68` in main.js), which turns any face pointing down
  khaki: a white canopy underside rendered at about RGB 126,109,85. Shell boxes ride the city batch and its material,
  so soffits that must read light (the gas canopy, the motel walkway, ceilings) are `cover` detail linings. The detail
  material lights faces pointing down with the hemisphere's neutral side light (the luminance of the sky and ground
  average) instead of the ground colour: bounce under a roof is grey, not earth. A lane that wants the same for shell
  boxes needs it in the city material (A7).
- **Interior night fill (B9-2).** A cell may name a light group (`cell(id, center, size, portals, { light })`). Every
  detail inside that cell takes the group's level as its `aLevel`, and the detail material adds
  `diffuse × level × dark × 0.42` to its emissive. `dark` is one shared uniform that `view.setDark()` sets each frame
  from the weather clock. A lit shop then reads lit through its glass at night (shelves, counters, floor) instead of
  showing only its ceiling panels, and it goes dark when the business shuts. It costs no light, no program and no
  per-frame upload. All B9 cells name their group now. Store glass itself glows at 0.15 (`SHOP_GLOW`), so the goods
  behind it read through it instead of a flat amber pane.

## For the vehicle lanes (A-lane vehicles, M5 mods)

- New in `src/game/vehicles/index.js`:
  - `keep(id, kept)`: a kept car is not parked traffic, so it does not despawn.
  - `setOwned(id)`: sets or clears C8's single `ownedId`.
  - `spawnOwned(position, { modelId, paint, yaw })`: a kept car at a garage slot or a valet drop. It returns null if
    another car stands within 3 m.
  - `storable()`, `despawnKept(id)`, and `registerCheckpoint(name, provider, empty)`. The last one adds a provider to
    the driving checkpoint and commits it after the cars. Older saves give it `empty`.
- **Build record:** `opencity.vehicle-build.v1` is `{ modelId, paint }` only. Damage, fuel, tyres and mods are not
  stored, so a stored car comes back clean. M5 should put its mod list into `build`. The registry keeps it opaque,
  and `registry.updateBuild(id, build)` replaces it.
- **ownedId:** C8 keeps one registered car in `vehicles.ownedId`. B9 registers that car in the garage registry the
  first time it is set, and from then on the registry is the source of truth. `ownedId` follows the car you last got
  into, among your registered cars.
- Car forward is local +z (`heading = atan2(fx, fz)`). Slot yaws are world yaws in that convention. Stored cars stand
  nose to the door, so a retrieved car drives straight out.
- `exitTo(position, yaw)` (new): stands the seated player at a point, with the car at rest. B9 uses it when you store a
  car in a bay whose doors are both blocked (Wren Flat bay 2 next to a parked car, a two-car lock-up): the player is
  placed on the garage apron facing the street instead of reading "Both exits are blocked." It emits `vehicle:exited`
  with `placed: true`. A lane with an exit animation may want to play a short one there.
- The parking garage declares 48 `car` stall slots (`d.parking` in the site descriptor) with painted bays. Nothing
  parks there yet. The new GameSystems `parking` extension (T2's slot registry and deterministic occupants) could take
  them as one more slot source and fill a share, which would make the decks read used.

## For C8 (economy) and the missions lane

- When the B9 Wren Flat shell is placed (`city.buildingSites` has `wren-garage`), C8's back sign over the home bay
  (`buildStorefronts({ homeShell })` in `src/game/economy/storefronts.js`) and the missions lane's `WREN FLAT` panel
  (`src/game/missions/index.js`) stand down, so the shell's own fascia is the one sign. With `?buildings=off` both come
  back. `city.replacedKiosks` is not used for this: it names the plaza kiosks only.
- Since B9-2, `city.replacedKiosks` holds `store`, `armory`, `outfitter` and `barber` as soon as `applySites` runs, so
  `economy/storefronts.js` and `shopCollisionLayout` skip those kiosks' boxes, shelves and signs. The market clerk
  (`store + (0, 1.44, 0.85)`) stands behind the row's counter as before.
- The market alarm beacon (`economy/index.js`) stood on the kiosk's front wall (`store + (−1.9, 2.26, −1.93)`), which
  floats inside the row's shop. When `replacedKiosks.has('store')` it now hangs at the market unit's own alarm point
  (`robbery.alarm` of the slot with `kiosk: 'store'`, on its side wall near the back, 2.6 m up). With
  `?buildings=off` it is back on the kiosk.

## For C16 (wardrobe and animals)

- The outfitter and barber fitting rooms (`fittingRooms` in `economy/locations.js`) stay clear: no solid part of the
  row stands in the walk-in areas, and no part stands between the spot and the mirror camera's clip plane (origin
  z + 1.62). The partition that carries the mirror glass stands just past that plane (the glass is 0.27 m beyond it).
  Party walls close each shop, so the shops do not open into one another. The kit test and
  `tests/buildings.test.js` check both.
- The plaza's south pigeon flock (`pigeon:plaza:<block>:s` in `src/game/animals/sites.js`) used the square's south
  half, where the row now stands. It moves to the paving strip behind the row (block centre z+13.2 to z+17, world
  z 37.2 to 41, centre (24, 39.1)) when a building site covers the old area. The key and the flock size are unchanged,
  so `c16-animals-smoke` still finds it. Its shot step still works relative to the flock centre: the player stands at
  (cx−12, cz+3) = (12, 42.1) and the dog at (cx−6, cz−3.5) = (18, 35.6), both on open paving (the row's back wall is at
  z 35.15). **Open for C16:** the `06-shot-flee` fixed camera at (cx−13, 3, cz−9) = (11, 3, 30.1) stands inside the row
  (the outfitter). From the south edge of the paving, (cx−13, 3, cz+2.5), it frames the same flight.

## For police and map lanes

- The impound counter and lot are B9-5 shells. `registry.impound(id, { fee })` and `registry.recover(id)` already
  exist, so a police lane can impound an owned car that is left in a crime scene now, without a building.
- The map markers are `map:marker` with `kind: 'home-garage'`, one per owned garage, and `id` is the garage id. The
  Wren Flat marker reuses C8's id `wren-garage`. Site footprints are not on the minimap yet. `siteFootprints(city)`
  gives `{ id, name, archetype, bounds, height }` for when the map lane wants them.

## For C15 (water) and C10 (air)

- `waterfrontSites(city)` in `src/game/buildings/sites.js` returns the sites that face water, with their water-edge
  normal. A `SITES` entry opts in with `waterfront: '+z' | '-z' | '+x' | '-x'` (lot axes). None of the B9-1 sites
  faces water, so the result is empty today.
- The registry already knows the `boat`, `helicopter` and `plane` classes and the `berth`, `pad` and `hangar` slot
  kinds. A boathouse or hangar is a shell plus a garage entry (B9-7).

## For W0 (district placement)

- The six lots are provisional and listed in `SITES`. Each entry has a block, an offset and a yaw. `applySites` clears
  generic buildings, trees and street props under the footprints and the driveways, and the tests check that every
  course gate, spawn, shop and parked slot stays clear.
- Wren Flat stands behind C8's carport. The lot is shifted 0.825 m so that the carport posts frame the garage door.

## For R7 (city scale, 0.4)

The kit builds at real dimensions from B9-2 on. The storefront row: a 5.0 m retail floor (floor to floor), a 3.6 m
upper storey, a 3.9 m shop ceiling, shop glazing from a 0.45 m stall riser to a 3.2 m head, 1.1 × 2.2 m glass doors under a glazed transom,
upper windows 1.2 × 1.55 m at a 0.9 m sill, the canopy underside at 3.85 m. Its default depth is 18 m (catalog lot
29 × 19.8 m). What still holds the city at toy scale:

- **The plaza row is 9.4 m deep, the most the plaza allows.** The economy origins (`economyLocations`, C8) are pinned
  3.4 m behind the plaza face, B10's east ATM booth (x 38.6 to 41.0, z 35.35 to 37.55) stands behind the armory's back
  corner, and the block island is 36 m across. The market is about 7.8 × 9.2 m inside (71 m²); a real convenience
  store is 250 to 400 m². On R7's bigger blocks the row wants 18 to 25 m of depth, and the economy origins should move
  with the units (or C8 reads the counters from the business slots, which already carry them).
- **Unit widths** come from `PLAZA_ROW.lines` (6.8 to 8 m each). Real small-shop frontages are 5 to 10 m, so the widths
  can stay; it is the depth that is short.
- **The B9-1 lots are 30 × 30 m** (`catalog.js`: gas station, motel, parking garage), and the generators take their
  sizes from local constants (`const [x0, x1, zb, zf, h] = [...]` in `generators.js`), not from the lot. A bigger lot
  needs generator parameters first. Per archetype:
  - Gas station: the store is 16 × 9 m (144 m²) and 4.2 m high; a real forecourt store is 200 to 300 m² and 4.5 to
    5.5 m high. The 5.0 m canopy clearance, the 2.4 × 2.6 m sliding door and (from B9-2) the price pylon (4.4 × 5 m
    panel, 10 m high) are real. A real site is about 50 × 60 m with 4 to 6 pump islands (the kit has 2).
  - Motel: 3.0 m storeys and 4 × 8 m rooms are real. The lot holds 12 rooms; real roadside motels have 20 to 40.
  - Parking garage: 3.2 m between decks and 2.6 m stalls are real, but 30 × 30 m is one bay and a ramp; a real
    garage is 35 × 60 m or more (two 17 m bays).
  - Lock-ups (3.4 m units, 7.5 m deep, 2.7 × 2.55 m doors), the garage warehouse (16 × 15 m, 6 m high, 5.4 × 4.2 m door)
    and Wren Flat (3.2 m storeys, 5.4 × 2.5 m garage door) are already real sizes.
- R7's plan landed in 739f80b (`docs/research/R7_CITY_SCALE.md`): R7-3 resizes these archetypes and adds the new
  families, R7-6 turns `SITES` and the plaza units into slot requests and podium bays. B9-3 to B9-9 wait until the
  coordinator folds them into R7-3 and R7-6; the storefront row's `depth` and `units` already take R7's 15 to 21 m bays.

## Open items

- B9-2 blind review round 6 passed with notes (`docs/evidence/b9/REVIEW-B9-2.md`). Polish for a later pass, none
  below 4:
  - Fine shadow acne on the eyebrow fascias and soffit band (HIGH and MEDIUM by day).
  - The dark-red stock box on the market's back wall has no visible mount.
  - The navy and brown sign panels go near-black at night, though the letters stay legible.
  - LATCH & LEAD's panel is small.
  - The barber's price board is cut by a mullion when seen through the window.
  - The parking entry shows a slight lip at the deck edge.
  - The gas store's night glow is weak.
  - The outfitter's mirrors can read as dark glass doors.
  - The barber chair is blocky.
  - The armory reads as gallery-like from the street.
  - The stucco is close to pure white.
  - The armory's OPEN placard shows red letters while unlit.
- Cinder Lock-ups are now a row of four one-car units (unit 1 nearest the warehouse is at world x about −133.6). Two-car
  units are a kit option (`slotsPerUnit: 2`) for later rows.
- The B9 player smoke runs with `ambient=off` (no traffic or pedestrians), so a car does not block the bays mid-run.
- The uncapped HIGH `idle` bench scenario times out (`Runtime.callFunctionOn`) on DESKTOP-4CE4B1R even with
  `buildings=off`, so it is not B9's. The B9 A/B uses the walk, drive and crowd scenarios.

- Safehouse respawn: `property.safehouse()` names the current safehouse, but death and arrest still respawn at the
  old points. This needs a hook in the life/respawn code.
- Rent is collected up front. When rent lapses, the room door re-locks for the tenant, but stored cars in its lot
  stall stay stored.
- Bay 2 at Wren Flat leaves about 0.6 m between the driver door and the dividing wall. The player gets in, but a
  wider shell or a bigger bay gap would read better.

## R7-6: sites and businesses as slot requests (`?world=real`)

`src/game/city/real-slots.js` holds the requests; the real city resolves them to placed sites and business slots by id.

- `SITE_REQUESTS` (plaza row, high street, Heron fuel, Sawgrass motel, Ledger parking, Cinder lock-ups): each takes the unclaimed
  site of its archetype and district nearest its reference; role requests (plaza, high street) are laid out by the generator as rows.
  `city.requests.sites` records the answer.
- `PLAZA.units` (market 20 m, armory 16, outfitter 16, barber 12; 18 m deep, so the market is ~355 m2): the economy's origins are
  derived from the placed row, keyed by unit id (`city.economy.locations`, read by `economyLocations`), so C8's counters, C16's
  fitting rooms and the minimap markers follow the row wherever the generator puts it.
- `BUSINESS_REQUESTS` = the B10 `LOT_PLAN`; each takes the first free slot of its type (`city.requests.businesses`). Only
  `burger-1` (a drive-thru) is unresolved: no real family builds a drive-thru lane yet.
- The buildings runtime (doors, locks, garages, property ledger, building view with glass and the lanai screen panes) now runs in
  real mode; legacy is unchanged and remains the default.
