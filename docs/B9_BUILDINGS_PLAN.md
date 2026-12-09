# B9 buildings: research, gap analysis and plan

Brief (2026-12-05): give the city the full range of buildings a modern open-world crime game has, and the systems those
buildings need. The Wave B row `B9` was already taken by crash replay, so this lane is filed in GOALS.md under
"Buildings (B9 brief)" with the IDs `B9-1`, `B9-2`, … (the C12/C15 precedent: never reuse a row).

Rules this plan follows: original content only (no names, brands, layouts or presentation copied from any game);
assets CC0 first (CC-BY with credits, never NC or ND); every system has four quality tiers and near-zero idle cost; the
A7 performance rules (below); reusable systems live in GameSystems and OpenCity keeps a thin adapter.

---

## 1. Research

### 1.1 The genre reference: what the 2026 Florida-set crime game shows

Used for **ideas only**: which *kinds* of places a player in a Florida-like state expects. No name, brand, layout, logo
or presentation is copied. Legend: **C** = confirmed by the publisher (official site, trailers, screenshots);
**R** = reported by press or community tallies, not official; **S** = speculation (ours or the press's).

| Finding | Status | Source |
|---|---|---|
| A fictional Florida-like state with six named regions: a Miami-like city, an island chain (the keys), a swamp region, a run-down Gulf-coast town, an industrial inland area and a mountain/forest national park. | C | Publisher's official site, summarised by [Gfinity](https://www.gfinityesports.com/article/gta-6-all-confirmed-locations) and [allthings.how](https://allthings.how/gta-6-map-locations-every-confirmed-region-in-leonida/) |
| The swamp region is shown with alligators and airboats. | C (screenshots) / R (airboat rides) | [PC Gamer screenshot roundup](https://www.pcgamer.com/games/grand-theft-auto/gta-6-screenshots), [PC Gamer map](https://www.pcgamer.com/games/grand-theft-auto/gta6-map), [VideoGamer](https://www.videogamer.com/?p=1162335) |
| The industrial region is an inland factory district. | C/R | [Sportskeeda trailer-2 locations](https://www.sportskeeda.com/gta/gta-6-map-locations-details-5-key-locations-confirmed-trailer-2), [GamesRadar](https://www.gamesradar.com/games/grand-theft-auto/gta-6-locations) |
| Trailer 2 shows, among others, a gun store, a nightclub, a beach hotel, a boat yard and marina, and a bank; the beach strip and the beach itself are shown. | C (trailer) / R (identifications) | [GamesRadar](https://www.gamesradar.com/games/grand-theft-auto/gta-6-locations), [VideoGamer trailer-2 breakdown](https://www.videogamer.com/news/gta-6-trailer-2-breakdown-every-detail-exposed), [Techwiser](https://techwiser.com/gta-6-second-trailer-breakdown-details-you-might-have-missed/) |
| Many gas stations exist across the map (community location lists). | R | [allthings.how map list](https://allthings.how/gta-6/map/) |
| "Hundreds" of hand-made interiors. | R (Bloomberg, via press) | [Tech4Gamers](https://tech4gamers.com/gta-6-hundreds-of-interiors-to-explore/), [MP1st](https://mp1st.com/news/gta-6-feature-hundreds-interior-spaces-players-can-enter-story-closer-rdr2-than-gta5) |
| A community tally after launch counts about 1,560 of 5,500+ buildings as enterable (about 28 %). | R (unofficial) | [TweakTown](https://www.tweaktown.com/news/114890/28-of-gta-6-buildings-can-be-entered-according-to-player-findings/index.html), [SlashGear](https://www.slashgear.com/2321396/gta-6-can-enter-more-buildings-than-gta-5/) |
| Released 2026-11-19; reviews praise the density and life of the world. | C/R | [Kotaku review](https://kotaku.com/grand-theft-auto-6-the-kotaku-review-2000757842), [Digital Trends](https://digitaltrends.com/gaming/gta-6-review), [Dexerto](https://www.dexerto.com/gta/grand-theft-auto-6-review-3429400/) |
| County names and a "full map" circulating before launch. | R, partly disputed as fake | [Beebom (leak, disputed)](https://beebom.com/full-gta-6-map-leaked-online-and-its-massive/amp/), [Gfinity full map guide](https://www.gfinityesports.com/article/gta-6-full-map-guide-all-leonida-counties-pois-islands) |
| Trailer parks, strip malls, motels and a shopping mall as typical places. | S for the game (not verified in the sources above); **real** for Florida (§1.2) | — |

**What we take from it** (ideas, not content): a crime game set in a Florida-like state is judged by *variety of
place*: beach strip, nightlife, marinas and boat yards, swamp and rural fringe, industrial inland, and a large share of
enterable buildings (the 28 % tally sets the bar; OpenCity is at 0 % for real interiors today). Roughly one in four
buildings enterable is the long-run target; a sliced, high-value subset is the near-term one.

### 1.2 Real Florida and Miami urban typology (the source we actually design from)

| Type | What defines it (for modelling) | Source |
|---|---|---|
| Art Deco (1923–43) hotels and apartments | 2–4 storeys, stucco, symmetrical front, vertical fin or "eyebrow" sunshades over windows, rounded corners, a central stepped parapet with the name, pastel body with a contrasting trim band, porthole windows, neon at night. Miami Beach has the largest collection in the world (800+ buildings in the district). | [Miami Beach architecture](https://www.miamibeachfl.gov/architecture), [Miami & Beaches architecture guide](https://miamiandbeaches.com/things-to-do/history-and-heritage/miami-s-architectural-guide) |
| MiMo (Miami Modern, 1945–65) | Garden apartments and motels: cantilevered concrete eyebrows, breeze-block (perforated) screens, angled pylon signs, open exterior walkways, mosaic walls, carports. | [Miami Beach MiMo districts](https://www.miamibeachfl.gov/mimo-on-the-beach__trashed/districts/), [e-architect MiMo guide](https://www.e-architect.com/articles/guide-to-miami-modernist-architecture) |
| Mediterranean Revival (1920s) | Stucco, red barrel-tile roofs, arched loggias, courtyards and balconies instead of porches; mansions and civic buildings. | [City of Miami historic preservation](https://miami.gov/My-Government/Departments/Planning/Historic-Preservation-Main-Page), [MDPL design styles](https://mdpl.org/?p=367) |
| Florida cracker house | Low wood-frame house raised on piers, big porch, metal roof, single-pen origin; rural and swamp fringe. | [Wikipedia: Florida cracker architecture](https://en.wikipedia.org/wiki/Florida_cracker_architecture) |
| Conch house (Keys) | Bahamian-built wood houses on posts, porches, shutters; Key West, Overtown, Coconut Grove. | [Wikipedia: Conch house](https://en.wikipedia.org/wiki/Conch_house) |
| Vernacular / tropical modern, bungalows, Brutalist civic | Practical tropical-climate houses, deep overhangs; concrete civic blocks. | [Miami New Times: styles that aren't Art Deco](https://miaminewtimes.com/arts/miami-architectural-styles-brutalist-tropical-modern-bungalow-19973036) |
| Urban transect T1–T6 | Natural → rural → sub-urban (houses) → urban general (2–3 storeys) → urban centre (2–5 storeys, shopfronts) → urban core (8–48+ storeys). Parking structures may be wrapped by "liner" buildings so the garage does not face the street. | [Miami 21 Article 3](https://www.miami21.org/PDFs/May2011/Article3-GeneraltoZones-May2011.pdf), [T6-8 zone sheet](https://gis.miami.gov/miami21Docs/T6-8.PDF), [Miami 21 Article 4 tables](https://www.miami21.org/PDFs/May2011/Article4-Standards&Tables-May2011.pdf) |
| Florida housing mix | Single-family, condos, mobile homes and manufactured-home parks are a large share of stock. | [Wikipedia: Housing in Florida](https://www.wikipedia.org/wiki/Housing_in_Florida) |
| Strip malls, gas stations with convenience stores, motels on arterials, parking garages downtown | Ordinary US Sun Belt commercial typology (one-storey row of 4–8 units behind a front parking lot, a pump canopy in front of a kiosk store, a two-storey motel with exterior walkways around a pool, a split-level concrete garage with ramps). | Common knowledge; the transect source above for where each sits |

How it maps to OpenCity's districts (original names kept): **Ledger Heights** (T6 core: condos, offices, garages,
the deco strip), **Alderbank** (T3/T4 suburbs: houses, strip malls, gas stations, motels on the arterial),
**Brindle Quay** (port, marina, warehouses, waterfront: C15 hooks), **Cinderworks** (factories, scrapyard, power
plant), **Mallowmere Park** (park, stadium later). The rural, swamp and keys types need map area that does not exist yet
(see batch 5).

---

## 2. What OpenCity has now (inventory)

Source files: `src/game/city/{generate,districts,expanded,landmarks,highway,view,tile-stream}.js`,
`src/game/economy/{locations,storefronts,shops,index}.js` (C8), `src/game/missions/index.js` (C1 safehouse),
`src/game/emergency/*` (C3), `src/game/props/*` (B8), `src/game/activities/*` (C7).

| What | Exterior | Interior | Gameplay | NPCs |
|---|---|---|---|---|
| Downtown generic buildings (Ledger Heights, 6×6 blocks, 4 per block, 7–63 m) | Box mass + one tiled window texture on four planes + roof cap, per-tile instanced, windows lit at night by a shader hash | none (solid collider) | none | none |
| Ledger Needle, Brindle Hoist, Cinder Twins (landmarks) | Box/cylinder silhouettes visible past the far plane | none | map markers | none |
| Alderbank houses | Box + gable roof + door and two window decals, lawn, drive, fence | none | none | none |
| Brindle Quay containers and gantries, waterfront plane | Boxes | none | none | none |
| Cinderworks sheds | Box sheds, loading door decal, roof units | none | none | none |
| Mallowmere Park | Paths, pond, benches, trees | — | benches used by walkers | idle walkers |
| Outer Reach highway | Deck, ramps, barriers, underpasses (bridges/overpasses **exist**) | — | driving | traffic |
| Wren Corner Market (C8) | Open-front kiosk of boxes, sign | counter only | buy items, **holdup**, alarm beacon | box clerk with animated arms |
| Latch & Lead armory (C8) | Walk-in three-wall booth, sign | counter | buy gun and ammo | none |
| Quay Credit ATMs (C8) | Box ATMs | — | deposit, withdraw | none |
| Slant Motor Works (C8) | Canopy bay on a lot | — | repair, respray (breaks police description) | none |
| Wren Flat Garage + safehouse (C1/C8) | Canopy, sign, desk; a marker for the "flat" | none (bed is a marker) | buy/sell/register car, save slots | none |
| Police station | **A sign only** | none | busted/bail use the wallet | officers spawn from the police pool |
| Hospitals (5) | **No building** (sidewalk spawn points) | none | wasted respawn + fee | paramedics on calls (C3) |
| Fire depot | **No building** (a point) | none | firefighter job | crews on calls |
| Street props (B8) | Lamps, hydrants, bins, benches, fences, bollards (smashable) | — | smash, sound, police | — |

Systems relevant to buildings that already exist: per-tile instanced static city with distance LOD and tile streaming
(C2/A7), `static-instances` batches with per-id hide (A7f/B8), `smashables` (B8), the shop dialog and prompts (C8, key
**J**), `pedestrians.crime.script/walk/hold/release` (scripted NPCs reuse ambient people), the city clock with `dark`
(B6), and lights that exist for the whole tier (A7g). Missing: any building shell with openings, doors, locks, opening
hours, interiors, building NPC schedules, property ownership, ladders or roof access, multi-level parking.

---

## 3. Division of work (set by the coordinator, 2026-12-05)

| Lane | Owns |
|---|---|
| **B9 (this lane)** | Shells: exteriors, interiors, doors and locks, signage with original names, NPC **spawn points**, lights, the building kit and its grammar, parking structures, roof access, smashable windows. **Garages and the vehicle-ownership registry** (high priority). The **business slot contract** (§6) every business binds to. |
| **B10** Businesses & services | The function layer of every business: inventories and menus, eating and drinking effects, fuel pumps and refuelling, bank accounts and ATMs, opening hours (the truth; B9 only ships defaults), staff and customer behaviour, robbery hooks. Binds to §6. |
| C12 | Clothing-store and barber flow (B9 ships the shells). |
| W2 | Gun store flow (B9 ships the shell). |
| Vehicle M5 | Mod and tuning shop flow (B9 ships the shell; the registry stores the build record, §7). |
| W0 world designer | Where each type goes per district. The B9-1 lots below are provisional and move to W0's mix when its plan lands. |
| C15 / C10 | Water and coastline; aircraft. B9 leaves hooks (§10). |

## 4. Gap table

Columns: **Ext** exterior shell, **Int** enterable interior, **Fn** gameplay function and who owns it, **NPC** spawn
points (B9) and behaviour (owner). ✔ exists · ◐ partial · ✘ missing. **Pri**: P0 this batch, P1 next, P2 later, P3 needs
new map area or another lane first. The shell is always B9; the batch column says which archetype family builds it.

### 4.1 Garages and vehicle ownership (coordinator: high priority)

| Type | Ext | Int | Fn (owner) | NPC | Pri | Batch / family |
|---|---|---|---|---|---|---|
| Safehouse garage (attached to a safehouse or property) | ◐ (Wren Flat canopy bay) | ✘ | ◐ one registered car (C8) → **multi-car registry (B9)** | — | **P0** | B9-1 |
| Lock-up garage, multi-car garage and lot with capacity tiers (2 / 4 / 8) | ✘ | ✘ | ✘ buy, upgrade, store, retrieve (B9 registry) | — | **P0** | B9-1 |
| Garage interior display slots | ✘ | ✘ | ✘ (B9) | — | **P0** | B9-1 |
| Impound lot, recovery, insurance; "call your car" (valet) | ✘ | — | ✘ registry hooks (B9); prices and UI (B10/B9) | tow driver (B10) | **P0** hooks, P1 lot shell | B9-1 hooks, B9-5 lot |
| Boathouse and marina berth | ✘ | ✘ | ✘ registry class `boat` (B9), boats (K2) | — | P2 | B9-7 (C15) |
| Hangar and helipad | ✘ | ✘ | ✘ registry classes `helicopter`, `plane` (B9) | — | P2 (shells) | B9-7 |
| Mod and tuning shop | ◐ (C8 respray canopy) | ✘ | ◐ repair, respray (C8) → tuning (M5) | mechanic spot | P1 | B9-4 roadside |
| Car dealership (showroom + lot) | ✘ | ✘ | ✘ sales (B10) into the registry (B9) | salesperson spot | P1 | B9-4 roadside |
| Bike shop | ✘ | ✘ | ✘ (B10) into the registry | clerk spot | P2 | B9-2 storefront |
| Public parking garage (ramps, roof) | ✘ | ✔ (it is interior) | ◐ roof escape (B7 heli), parked cars | attendant spot | **P0** | B9-1 |

### 4.2 Homes

| Type | Ext | Int | Fn | NPC | Pri | Batch |
|---|---|---|---|---|---|---|
| Motel with pool (rentable room = safehouse + one parking slot) | ✘ | ✘ | ✘ room rent (B9 property ledger), save (C1) | office clerk, residents | **P0** | B9-1 |
| High-rise condo / penthouse | ◐ generic box | ✘ | ✘ property | residents | P2 | B9-8 skyline |
| Art-deco hotel and hotel lobby | ✘ | ✘ | ✘ room rent | desk clerk, guests | P1 | B9-6 hospitality |
| Suburban house | ◐ | ✘ | ✘ burglary later | residents | P2 | B9-8 |
| Apartments / projects | ◐ | ✘ | ✘ (C4 turf) | residents | P2 | B9-8 |
| Mansion | ✘ | ✘ | ✘ heist target, property | guards | P2 | B9-8 |
| Trailer park | ✘ | ✘ | ✘ | residents | P3 | B9-9 rural |

### 4.3 Shops and services (function: B10 unless noted)

| Type | Ext | Int | Fn | NPC | Pri | Batch / family |
|---|---|---|---|---|---|---|
| **Gas station + convenience store** | ✘ | ✘ | ✘ fuel, shop, robbery (B10) | clerk, customers | **P0** | B9-1 |
| Convenience store (stand-alone) | ◐ C8 kiosk | ◐ | ✔ C8 → B10 | clerk | P1 | B9-2 storefront |
| Fast food with drive-thru | ✘ | ✘ | ✘ menu, drive-thru window | cook, cashier, car queue | P1 | B9-4 roadside |
| Café / coffee shop, bakery, pizza | ✘ | ✘ | ✘ menus | barista, customers at tables | P1 | B9-2 storefront |
| Food truck (prop with a service window) | ✘ | — | ✘ menu | vendor spot | P1 | B9-2 (prop) |
| Diner | ✘ | ✘ | ✘ | cook, booths | P1 | B9-4 roadside |
| Supermarket / grocery | ✘ | ✘ | ✘ | checkout staff, shoppers | P1 | B9-3 big box |
| Liquor store, pharmacy, phone shop, electronics | ✘ | ✘ | ✘ | clerk | P1 | B9-2 storefront |
| Hardware store | ✘ | ✘ | ✘ | clerk | P2 | B9-3 big box |
| Laundromat, dry cleaner | ✘ | ✘ | ✘ | attendant | P1 | B9-2 storefront |
| Nail / beauty salon, barber (C12), tattoo | ✘ | ✘ | ✘ (C12 for hair) | stylist chairs | P1 | B9-2 storefront |
| Clothing (C12) | ✘ | ✘ | ✘ C12 | clerk, changing room | P1 | B9-2 storefront |
| Pawn shop | ✘ | ✘ | ✘ sell loot | clerk | P1 | B9-2 storefront |
| Pet store (fits C14 animals) | ✘ | ✘ | ✘ | clerk | P2 | B9-2 storefront |
| Gun store (W2) | ◐ C8 booth | ◐ | ✔ C8 → W2 | clerk | P1 | B9-2 storefront |
| Bank branch + ATMs | ◐ ATMs (C8) | ✘ | ◐ accounts (B10), heist later | tellers, guard | P1 | B9-5 civic |
| Post office | ✘ | ✘ | ✘ | clerk | P2 | B9-2 storefront |
| Self-storage (rows of roll-up units; shares the lock-up grammar) | ✘ | ✘ | ✘ storage (B10), stash | — | P1 | B9-4 roadside |
| Car wash (tunnel or bay) | ✘ | — | ✘ cleans the build record's dirt (B10 + registry) | attendant | P1 | B9-4 roadside |
| Strip mall (row of 4–6 storefront units) | ✘ | ✘ | ✘ per unit | per unit | P1 | B9-2 storefront |
| Mall | ✘ | ✘ | ✘ | crowds | P2 | B9-3 big box |

### 4.4 Leisure and nightlife

| Type | Ext | Int | Fn | NPC | Pri | Batch |
|---|---|---|---|---|---|---|
| Bar, nightclub | ✘ | ✘ | ✘ drinks, fights (B3) | bartender, crowd | P1 | B9-6 hospitality |
| Strip club (exterior only, per the brief) | ✘ | — | — | doorman spot | P2 | B9-6 |
| Cinema, arcade, bowling alley | ✘ | ✘ | ✘ minigames later | staff, crowd | P2 | B9-3 big box |
| Gym | ✘ | ✘ | ✘ stat hook | members | P2 | B9-3 big box |
| Beach structures, lifeguard towers, piers | ✘ | — | — | lifeguard spot | P2 | B9-7 (C15) |
| Stadium | ✘ | ✘ | ✘ events | crowds | P3 | B9-9 |
| Construction site | ✘ | — | ✘ climb, ramps | workers | P2 | B9-8 |
| Parks, bridges and overpasses | ✔ | — | ✔ | ✔ | — | exists (C2) |

### 4.5 Civic and industrial

| Type | Ext | Int | Fn | NPC | Pri | Batch |
|---|---|---|---|---|---|---|
| Police station (busted respawn, impound counter) | ◐ sign | ✘ | ◐ | officers (B7) | P1 | B9-5 civic |
| Hospital (wasted respawn, ER bay) | ✘ | ✘ | ◐ respawn | paramedics (C3) | P1 | B9-5 civic |
| Fire station (bay doors) | ✘ | ✘ | ◐ job (C3) | crews (C3) | P1 | B9-5 civic |
| Courthouse, prison, schools, churches | ✘ | ✘ | ✘ | — | P2–P3 | B9-5 / B9-9 |
| Port, container yard, warehouses, factories | ◐ C2 boxes and sheds | ✘ | ✘ | workers | P2 | B9-7 / B9-8 |
| Scrapyard (crusher: dispose of a hot car) | ✘ | — | ✘ registry `destroy` + wanted (B10) | — | P2 | B9-4 roadside |
| Power plant, airport | ✘ | ✘ | ✘ | — | P3 | B9-9 |
| Swamp shacks, farms | ✘ | ✘ | ✘ | — | P3 | B9-9 rural |

Building **systems** gap (all B9): shells with real openings ✘ · doors and locks ✘ · interiors ✘ · building NPC spawn
points ✘ · lights by time of day ◐ (windows only) · property ownership ◐ (one registered car) · vehicle registry ✘ ·
parking ramps ✘ · ladders and roof access ✘ · smashable windows ✘.

---

## 5. Architecture

### 5.1 GameSystems `extensions/buildings` (standalone, engine-free core)

Flat files (the OpenCity sync copies top-level files only). Nothing imports three.js; the one renderer helper takes
`THREE` as a parameter. Time and randomness are injected.

| File | Role |
|---|---|
| `catalog.js` | Archetypes as data: category, footprint, storeys, palette, signage slots, doors and locks, business units, NPC spots, light slots, default hours, tier rules. |
| `grammar.js` | Shell primitives: walls split around openings, slabs, storefront glazing, canopies, roofs, stairs and ramps, all as boxes in lot space. |
| `generators.js` | One generator per archetype family: `gas-station`, `motel`, `parking-garage`, `lockup-garage`, `garage-warehouse` (B9-1); `storefront-unit`, `strip-mall`, `big-box`, `roadside`, … (later batches). Output: a **descriptor** (below). Deterministic, pure, unit-tested. |
| `names.js` | Original fictional business names from word lists (seeded), with a deny-list of real brand words. |
| `layout.js` | `placeDescriptor(descriptor, lot)` → world space (yaw in quarter turns), and the business slots (§6). |
| `runtime.js` | Doors (hinge, slide, roller) with lock rules (always, hours, owner, never), interiors (portal activation with hysteresis and a per-tier budget), lights (lit factors from `dark` and open state), occupancy (which spawn points want an NPC now). |
| `property.js` | Ownership and rent ledger with a versioned `capture()`/`prepareRestore()` (checkpoint contract). |
| `three-batches.js` | Descriptor parts → instance lists the host turns into batches (`THREE` injected). |

**Descriptor** (lot space, metres, y up, the street side faces +z): `boxes` (shell, collidable or not, with a material
class), `details` (interior furnishings, tier-dropped), `glass` (panes, smashable), `lit` (emissive panels: signs' light
boxes, canopy lights, walkway lamps, interior ceiling panels), `signs` (text, size, style), `doors`, `ladders`, `cells`
(interior volumes with their portal doors), `spawns` (NPC spots by role), `slots` (vehicle slots with a class), and
`businesses` (§6).

### 5.2 GameSystems `extensions/garages` (vehicle-ownership registry, engine-free)

See §7.

### 5.3 OpenCity adapter `src/game/buildings/`

`sites.js` reserves lots (deterministic, provisional until W0), clears the generic content there and turns every shell
box into a `tile.structures` entry, so the existing per-tile batch draws it (**zero extra draws**) and the existing
tile compound collides with it (no new bodies; ramps use `pitch`). `view.js` adds per site tile one detail batch, one
lit batch, one sign batch and one global door batch, all with materials created at boot and warmed. `index.js` runs
doors, interiors, lights and spawn points, the garage flow (store, retrieve, display slots, valet, impound and
insurance hooks) and map markers, and exposes `buildings.businesses()` for B10.

### 5.4 Performance rules (A7) the kit follows

- No program compiles at runtime: every building material exists at boot and is in `warmRoots`.
- Lights exist for the whole tier; signs, canopies and interiors light by a uniform or an instance attribute only.
- Shell boxes go into the tile's existing box batch (0 extra draws). Detail, lit and sign batches exist only on tiles
  with kit buildings and only within the tier's detail radius.
- Door leaves: one instanced batch for the city; matrices are written only while a door moves.
- Collision: shell boxes in the existing tile compounds; a closed locked door is one small static body, suspended while
  the door is open.
- Idle cost: nothing updates while no door moves and the hour has not changed.

---

## 6. Business slot contract (for B10, C12, W2, M5)

Every business unit in a B9 shell publishes one **slot**. B10 (and C12, W2, M5 for their shops) bind to it; B9 never
implements menus, stock, prices, staff behaviour or robberies. World space, metres, yaw in radians (0 faces +z).

```js
{
  schema: 'gamesystems.business-slot.v1',
  id: 'gas-1:store',            // stable for a seed: `<building>:<unit>`
  building: 'gas-1',
  type: 'convenience',          // one of BUSINESS_TYPES below
  name: 'Saltmarsh Fuel & Go',  // original (names.js); the binder may rename
  district: 'suburbs',
  interior: { center: [x, y, z], size: [w, h, d], yaw },   // the unit's walkable volume (the interior cell)
  entrances: [{ door: 'gas-1:store-door', position: [x, y, z], yaw }],  // outside point in front of the door
  counters: [{ id: 'till', position: [x, y, z], yaw, staff: [x, y, z] }], // customer stands at position, staff behind
  service: [{ id: 'pump-1', kind: 'pump', position: [x, y, z], yaw, radius: 2.2, vehicle: true }],
                                  // kinds: pump | drive-thru | window | atm | wash-bay | bay | desk | key-drop
  queue: [[x, y, z], ...],       // ordered, first is at the counter
  staff: [{ id: 'clerk', role: 'clerk', position: [x, y, z], yaw }],   // roles: clerk | cook | cashier | attendant | guard | mechanic | stylist | teller
  customers: [[x, y, z], ...],   // browse points for customer NPCs
  stock: [{ id: 'aisle-1', kind: 'shelf', position: [x, y, z], size: [w, h, d], yaw }], // shelf | fridge | rack | display | table | pump
  seats: [{ id: 'booth-1', position: [x, y, z], yaw }],
  robbery: { anchor: [x, y, z], register: [x, y, z], safe: null, alarm: [x, y, z] },
  hours: { open: 6, close: 24 },  // default only; B10 owns the truth. { always: true } for 24 h
  lights: ['gas-1:store'],       // the light groups the kit switches with the open state
}
```

`BUSINESS_TYPES`: convenience, fuel, fast-food, cafe, bakery, pizza, diner, food-truck, supermarket, liquor, pharmacy,
hardware, electronics, phone, car-dealer, bike-shop, laundromat, dry-cleaner, nail-salon, barber, clothing, tattoo,
pet-store, pawn, gun-store, bank, post-office, hotel, motel-office, bar, nightclub, cinema, arcade, bowling, gym,
car-wash, self-storage, mod-shop, parking.

Runtime (OpenCity `buildings`, the same names in the kit's `createBuildingRuntime`):

| Call or event | Meaning |
|---|---|
| `businesses()`, `business(id)` | All slots, or one (frozen). |
| `setOpen(id, open)` | B10 says whether the unit trades now. The kit locks or unlocks its entrances and switches its lights. Without a binder the kit follows `hours`. |
| `doors.state(id)`, `doors.lock(id, locked)`, `doors.open(id)`, `doors.close(id)` | Door control (a robbery lockdown, a police raid). |
| events `building:entered` / `building:left` `{ building, cell, who }` | The player crossed a portal (NPCs later). |
| events `door:opened`, `door:closed`, `door:locked`, `window:broken` | For alarms, police and sound. |
| `spawns(buildingId)` | Every NPC spot of a building (staff, customers, residents), for whichever lane drives NPCs. |

## 7. Vehicle-ownership registry and garages (for the vehicle lanes, M5, B10)

GameSystems `extensions/garages`, engine-free, vehicle-class aware. OpenCity keeps a thin adapter.

- **Classes**: car, motorcycle, bicycle, boat, helicopter, plane. **Slot kinds** and what fits: `car` (car, motorcycle,
  bicycle), `bike` (motorcycle, bicycle), `berth` (boat), `pad` (helicopter), `hangar` (helicopter, plane).
- **Garage**: `{ id, kind: safehouse | lockup | warehouse | lot | boathouse | berth | hangar | helipad | impound,
  label, slots: [{ id, kind, position, yaw }], tiers: [{ slots, price }], tier, owned, property }`. Capacity is the
  first `tiers[tier].slots` slots. Upgrading opens more.
- **Vehicle record**: `{ id, class, model, build, status: out | stored | delivering | impounded | destroyed, garage,
  slot, insured, fee, readyAt }`. Every owned vehicle keeps **one reserved slot**, so ownership is bounded by owned
  capacity. `build` is the vehicle lane's build record (`gamesystems.vehicle-build.v1`, VEHICLE_SYSTEM_DIRECTION §9); the
  registry stores it opaquely and never interprets anything but `class` and `model`.
- **Calls**: `addGarage`, `purchase`, `upgrade`, `register`, `store`, `retrieve`, `move`, `updateBuild`, `bind` /
  `unbind` / `byWorld` (host entity ids), `destroyed`, `claim` (insurance: back to its slot after a delay, condition
  reset by a host callback), `impound` / `recover` (fee), `deliver` (valet, "call your car": ready after a delay at a
  host point), `sell`, `displaySlots(garage)`, `step(now)`, `capture()` / `prepareRestore()` (`gamesystems.garages.v1`,
  migration chain).
- **Events**: `garages:registered`, `stored`, `retrieved`, `destroyed`, `impounded`, `recovered`, `claimed`,
  `delivered`, `sold`, `purchased`, `upgraded`.
- **OpenCity B9-1 use**: Wren Flat gets a 2-slot safehouse garage (free); a lock-up row sells 2-slot units; a warehouse
  garage sells 4 → 8 slots with display slots; the motel room includes 1 lot slot. Store: drive an owned car into a free
  slot and press J; the car stays on display while the garage tile is loaded and is rebuilt from its record when you
  come back. Retrieve: get in and drive out. Insurance, impound and valet are registry hooks with a simple J menu at
  Wren Flat until B10 or M5 build the real UI.

---

## 8. Batches

Families share a generator, so each later batch is one sub-agent in its own worktree.

| Batch | Family | Types |
|---|---|---|
| **B9-1** (this lane) | kit + garages | The kit, the business slot contract and the registry. Shells: **safehouse garage (Wren Flat), lock-up garage row, warehouse garage (display slots), gas station with store, motel with pool, public parking garage** |
| B9-2 | storefront unit + strip mall | One 8–12 m unit grammar: strip mall, convenience, café, bakery, pizza, liquor, pharmacy, phone, electronics, laundromat, dry cleaner, nail/beauty salon, barber (C12), clothing (C12), tattoo, pawn, pet store, gun store (W2), post office, bike shop; the food truck prop |
| B9-3 | big box | Supermarket, hardware, mall anchor, cinema, arcade, bowling alley, gym |
| B9-4 | roadside | Fast food with drive-thru, diner, car wash, car dealership (into the registry), mod shop (M5), self-storage, scrapyard |
| B9-5 | civic | Police station (impound counter), hospital, fire station, bank branch + ATMs, impound lot shell |
| B9-6 | hospitality and nightlife | Art-deco hotel and lobby, bar, nightclub, strip club exterior |
| B9-7 | waterfront and air (C15, C10) | Pier, marina berths, boathouse, port warehouse, lifeguard towers, beach kiosks, hangar, helipad |
| B9-8 | skyline and homes | Facade grammar over the existing generic towers (draw-neutral), condos, apartments, houses, mansion, construction site |
| B9-9 | needs new land | Trailer park, farm, swamp shack, prison, stadium, power plant, airport |

## 9. Visual gate

1. **Look target** before code: `docs/B9_BUILDINGS_LOOK.md` (per type: silhouette, palette, signage, what must read at
   chase distance and close-up, with real-world references from §1.2).
2. **Fixed-camera baselines** of the four lots before the change and the same cameras after, all four tiers:
   `docs/evidence/b9/`.
3. **Rubric** (1–5, pass is 4 or more on every item, below 3 blocks): reads as its type at chase distance · scale
   plausible against cars and people · Florida typology without copying any game · signage legible and original ·
   interior reads as a place (counter, shelves, beds) · night lighting plausible · tier consistency (LOW may simplify,
   must not look broken) · no z-fighting, popping or floating parts.
4. **Blind review** by a second agent with only the contact sheet, the look target and the rubric.

## 10. Water, coastline and air hooks (C15, C10)

Archetypes carry a `waterfront` flag and an `edge` (which side faces water). `sites.js` exposes
`city.buildingSites.waterfront()` for the water lane. Brindle Basin's shoreline is the plane east of the docks today;
when C15 lands a real coastline, piers, berths and the marina (B9-7) take their lot edges from it. The registry already
has the `boat`, `helicopter` and `plane` classes and the `berth`, `pad` and `hangar` slot kinds, so a boathouse or
hangar is a shell plus a garage entry. Notes go in
`docs/B9_BUILDINGS_NOTES.md` under "For C15".

## 11. Assets and provenance

Batch 1 uses procedural geometry and canvas atlases generated in code (CC0, original). Any later GLB comes from a
scripted Blender export in GameSystems with its generator script and hash in the asset licence manifest
(`tools/asset-licences.mjs`). No third-party textures, fonts beyond the system sans-serif, or logos.
