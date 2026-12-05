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
- **Plaza storefronts (B9-2).** B10 dresses interim storefronts for the C8 plaza kiosks (`src/game/business/plaza.js`)
  and skips a kiosk's parts and colliders when its id is in `city.replacedKiosks`: `store`, `armory`, `outfitter`,
  `barber`, `atm-0` and `atm-1`. A B9-2 storefront site that stands on a kiosk adds the same id in `applySites`; B10
  then drops its interim unit with that id. Store x−3, armory x+11.25, outfitter x−10.5 and barber x+5, all at z+5
  from the plaza block, with doors opening to −z (`economyLocations()` in `src/game/economy/locations.js`).
  Until then B10's interim units (`src/game/business/plaza.js`, `UNITS`) hold the four ids. A B9-2 shell that takes a
  kiosk over builds its interior around the same economy origin so the counter hit boxes and C16's fitting rooms still
  line up: the market counter at the origin z, the armory counter at z+1.03, the outfitter fitting spot at z−0.35 and
  the barber chair at z−0.2, all facing +z. Keep the id in the set and delete the unit's `UNITS` entry in `plaza.js`.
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

## Open items

- Safehouse respawn: `property.safehouse()` names the current safehouse, but death and arrest still respawn at the
  old points. This needs a hook in the life/respawn code.
- Rent is collected up front. When rent lapses, the room door re-locks for the tenant, but stored cars in its lot
  stall stay stored.
- Bay 2 at Wren Flat leaves about 0.6 m between the driver door and the dividing wall. The player gets in, but a
  wider shell or a bigger bay gap would read better.
