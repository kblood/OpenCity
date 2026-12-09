# W0: world design — the State of Solvarra

Status (2026-12-05):
- **Phase 1 is approved.** The user then asked for a much bigger map. It should be dense, roughly the reported size of GTA VI, and built section by section.
- **Part A** below is the full-state design: macro layout v1, ten build sections, and the architecture for a world of this size.
- **Part B** is the Phase 1 design, unchanged in substance. It now serves as the detail for the first four sections (the Brindle Bay metro).
- **Phase 2 is running**, in parallel with vehicle M1. It covers the world-layout kit, the legacy adapter (no visible change) and the editor.

![Full-state map](evidence/w0/world-state-map.png)

![Build sections and order](evidence/w0/world-sections-map.png)

All three maps are generated from data, not drawn by hand:
- [`evidence/w0/world-macro.v1.json`](evidence/w0/world-macro.v1.json) is the full state. It holds land, water, regions, the 10 sections, 40 districts, roads, rail, stations, bus routes, airfields, 116 POIs, 32 services, hills and habitats.
- [`tools/w0-state-map.mjs`](../tools/w0-state-map.mjs) renders the state map and the sections map. Run `node tools/w0-state-map.mjs --png`.
  - It also writes [`world-metrics.v1.json`](evidence/w0/world-metrics.v1.json): land, water and section areas raster-sampled at 48 m, roads, rail, anchor density, coverage gaps and reference trips.
  - Every full-state number in Part A comes from that file.
- [`world-macro.v0.json`](evidence/w0/world-macro.v0.json) and [`tools/w0-world-map.mjs`](../tools/w0-world-map.mjs) remain the metro detail map ([`world-map.png`](evidence/w0/world-map.png), Part B). They use the same coordinates.
- v1 is a strict superset of v0. Each v0 district keeps its shape and gains a `section` field. Only these changed:
  - Tallow Ridge gives its northern strip to Ashby Mills.
  - The v0 roads and rail lines are extended, never moved: the Spine, Turnpike, Slough Trail and freight main.

Phase 2 promotes v1 into the kit's versioned schema. The map the user approves is therefore the starting data, not a mood board.

---

# Part A — the full state

## A1. Scale decision and size research

The brief asks for a map "roughly the size of GTA VI's reported map". Rockstar has not published an area for GTA VI, only comparisons, so every figure below is an **estimate** from press or community work.

| Game | Figure | Kind | Source |
|---|---|---|---|
| GTA V (Los Santos and Blaine County) | ≈ 75.8 km² (29.3 sq mi), commonly cited, may include some water | estimate | [GamesRadar](https://gamesradar.com/gta-5s-open-world-map-was-so-ahead-of-its-time-that-its-no-surprise-people-are-still-flocking-to-it-10-years-later) |
| GTA V | ≈ 127 km² (49 sq mi) including the surrounding water; land estimates just under 50 km² | estimate | [Beebom GTA 5 map guide](https://beebom.com/gta-5-map-guide/) |
| GTA VI (Leonida) | "about twice GTA V" and about three times RDR2 (developer comparisons, no km²) | official ratio, reported | [IBTimes](https://www.ibtimes.co.uk/gta-6-update-rockstar-confirms-map-twice-size-gta-5-1829061), [GamesRadar](https://gamesradar.com/games/grand-theft-auto/gta-6-map-size-is-so-big-it-rivals-gta-4-gta-5-and-red-dead-redemption-2s-combined-and-rockstar-devs-are-still-discovering-places-theyve-never-seen) |
| GTA VI | landmass close to GTA IV + GTA V + RDR2 combined | press report, ratio | [GamesRadar](https://gamesradar.com/games/grand-theft-auto/gta-6-map-size-is-so-big-it-rivals-gta-4-gta-5-and-red-dead-redemption-2s-combined-and-rockstar-devs-are-still-discovering-places-theyve-never-seen) |
| GTA VI | ≈ 83–86 km² of land (community mapping project); a later revision reads "smaller than expected" | community estimate | [Dexerto](https://www.dexerto.com/wikis/gta-6/leonida-map-size/), [Notebookcheck](https://www.notebookcheck.net/GTA-6-New-map-shows-Leonida-in-unprecedented-detail-and-smaller-than-expected.1404443.0.html) |
| GTA VI | ≈ 125 km² from trailer-coordinate overlays; 160–170 km² in speculative figures that include sea | community estimate | [esports.gg](https://esports.gg/guides/grand-theft-auto-6/how-big-is-the-map-of-leonida-in-gta-6-full-map-size-explained/), [TweakTown](https://tweaktown.com/news/113321/grand-theft-auto-6-map-size-revealed-and-compared-to-red-dead-redemption-2-and-gta-5) |

Claims of 300 km² or more circulate without sources, and are ignored.

**Decision.** Solvarra's full state measures:
- a **16.1 × 12.3 km** box (198 km², 21 × 16 macro cells of 768 m);
- **138 km² of land** plus 11 km² of inland water (lakes, a reservoir, rivers, marsh and the harbour), so 149 km² of playable non-sea surface;
- 49 km² of sea inside the box, for the keys, the sound and the harbour approaches.

That puts it above the community land estimates for GTA VI (83–125 km²) and at about 2–3× GTA V's land. It is "GTA VI scale" by any of the published estimates, without claiming a number that nobody can verify.

The mainland continues off-map to the north (the capital) and the west (the interior). Room is therefore left for an S11+ in either direction without moving anything.

## A2. The state at a glance

| Region | Sections | What is there | Signature play |
|---|---|---|---|
| **Brindle Bay metro** (Part B) | S1–S4 | Brindle City (the C2 city in its centre), the Strand, the port, the airport, the westlands, the ridge and the Lantern Keys | Dense city, causeways, the bay, the airport |
| **North Coast** | S5 | **Northgate** suburbs: outlets, the Starfall Gardens theme park, a drive-in, a megachurch, a golf club, a high-school stadium. **Fenwick Beach** resort strip: pier, waterpark, motel row, surf camp. **Ashby Mills** mill town: paper mill, dragstrip, fireworks warehouse, Blue Hollow spring | Spring-break strip, suburban chases, a long coastal highway |
| **Port Garrow** (second city) | S6 | Old harbour city on the Garrow River mouth: downtown with the Customs Tower, Old Town market, cathedral, **Casino Pier** boardwalk, **Navy Yard** with drydocks and Fort Ashgrove, Varsity Hill university, Garrow Mills rail yards, ballpark, stadium. **Mistral Island** (lighthouse and quarantine station) by causeway. Garrow Elevated loop, Garrow Municipal airport | A second skyline, a lift bridge, an elevated loop, a naval base |
| **Orrin Basin** | S7 | **Lake Orrin** (about 5 km²) inside a levee road. **Orrin Landing** marina town. **Dunmore Cross** rail junction: truck stop, prison, rodeo, speedway. Farmlands with packing houses, grain elevators, a wind farm and fairgrounds | Lake boats and airboats, rural backroads, freight trains |
| **The Great Sedge** | S8 | National-park-scale sawgrass and cypress wetland (38 km²), crossed by the Sedge Trail causeway. **Port Sallow** stilt village, **Gladewater** fishing village, Sedge Halfway motel, ranger and research stations, the observation tower, a cargo-plane wreck, an abandoned missile site and work camp. **Corwin Field** air base. The **Hundred Holms** mangrove islets | Airboats, smuggling flights to the dirt strip, wildlife, getting lost on purpose |
| **Outer Keys** | S9 | Wick, Corbel and Ember Keys and **Fathom Key** (town, seaplane base, Sunset Pier), on the 7 km Lantern Span West | Island-hopping drive, diving, boats |
| **Thornback Highlands** | S10 | **Thornback Range** to 420 m with the peak observatory. **Lake Corran** reservoir behind **Corran Dam**. **Corran Valley** with Slatehollow (timber), a sawmill and a high ranch. **Gallowglass Forest**: ghost town, off-road park, hunting lodge, fire lookout | Mountain roads, the dam, off-road, sightlines over the whole state |

**Originality.** The genre's reference state (Leonida) has:
- a metro on the south-east coast;
- keys to the south;
- a swamp national park inland in the south-west;
- a gulf-coast city on the west;
- a sugar-industry interior town;
- a northern mountain or park.

Solvarra avoids its arrangement on purpose:
- **the second city is up the east coast** on a river-mouth harbour, not on a western gulf;
- **there is no sugar town**. The interior is a **large lake basin** with a rail-junction town;
- **the mountains are a real range** in the north-west, with a reservoir and dam, not a hill park;
- the wetland reaches the **south-west coast** and dissolves into an islet field (the Hundred Holms);
- the keys hang off **the metro's own sound**, as a westward chain.

All names are original. The real typology is Florida-like plus an invented upland, and that is real-world geography, not trade dress.

## A3. Sections and build order

A **section** is the unit that ships. It has its own manifest, data, generator version, map data and assets (§A6). The order below is the build order. Each section is a complete, verified piece before the next starts.

| # | Section | Land km² | Macro roads km | Anchors (POIs + services) | Coverage gap p95 / max | Why this position |
|---|---|---:|---:|---:|---:|---|
| 1 | **S1 Metro Core** (Brindle City; W2) | 5.7 | 22.7 | 23 | 170 m / 304 m | The brief's order: a complete city first. It contains the legacy C2 city |
| 2 | **S2 Bay, port and airport** | 3.9 | 10.0 | 5 | 260 / 399 | Runways and port for aircraft (K3) and boats (K2). Short, so it proves "add a section" early |
| 3 | **S3 Westlands and Lantern Keys** | 3.5 | 18.0 | 6 | 208 / 326 | Suburbs, the beach and the first keys. Completes the metro ring |
| 4 | **S4 Tallow Ridge and Drowned Pines** | 7.6 | 14.0 | 12 | 333 / 600 | First terrain relief and the first swamp, at a small scale |
| 5 | **S5 North Coast** | 17.0 | 30.8 | 19 | 338 / 456 | The first large-area section. Proves streaming at highway speed over 5 km, and connects the metro to Garrow |
| 6 | **S6 Port Garrow** | 19.6 | 35.2 | 19 | 396 / 869 | The second city, about 7 km from the origin. Floating-origin rebase is mandatory from here |
| 7 | **S7 Orrin Basin** | 15.6 | 35.6 | 16 | 459 / 715 | Big lake, rural density, freight. Proves the rural density rules |
| 8 | **S8 The Great Sedge** | 38.5 | 33.3 | 20 | 765 / 1,303 | The largest area and wilderness. Airboat channels count as routes |
| 9 | **S9 Outer Keys** | 1.5 | 6.8 | 7 | 265 / 321 | 7 km causeway, boats and diving. Small, so it can move earlier if boats need it |
| 10 | **S10 Thornback Highlands** | 25.3 | 32.3 | 21 | 503 / 867 | Mountains, which need the full terrain LOD and the far-field impostors. Built last, but seen from everywhere first as far-field terrain |

- **Land per section** is raster-sampled, with inland water removed. The total is 138 km².
- **Coverage gap** is the distance from a point of land to the nearest macro road, rail line, POI, service, station or navigable channel. It is a macro-level measure of "no empty filler": generators fill below it (§A4).
- **Unbuilt sections are still in the world.** They appear as far-field terrain and impostors, and on the map in grey. Their roads end at "road closed" barriers on stable portal nodes (§A6). Adding a section removes the barriers and changes nothing else.

Gate for every section (in addition to the per-section lane checks):
1. Drive, walk, boat and fly it as the player on all four tiers, with screenshots.
2. No streaming hitch at the fastest vehicle's speed.
3. Memory under budget after a 20-minute roam (§A9).
4. Old saves load.
5. The density validator passes (§A4).
6. The coverage gap p95 is no more than 800 m.

## A4. Density: what "no empty filler" means

The macro map only places **anchors**: signature POIs, services, arterials and rural roads. The density the player feels comes from generators running per tile, against these minimum rates per km² of land. The validator counts generated sites, and a section does not ship below them.

| Land use | Minimum generated content | Notes |
|---|---|---|
| Downtown / dense urban | Every block face has frontage. ≥ 40 interactive sites per km² (shop, bar, garage, lobby, rooftop, alley set piece) | Today's legacy core is the reference grain, about 15 buildings per 96 m tile |
| Neighbourhood / suburb | ≥ 15 sites per km² (strip mall, gas station, school, park, church, motel). A gas station at least every 1.5 km on arterials | Cheap house archetypes; yards and pools as fauna and crime zones |
| Industrial / port / yards | ≥ 10 sites per km² (yard, warehouse interior, crane, rail spur, scrapyard) | Large lots, big silhouettes, few draws |
| Farm / ranch / basin | A farmstead about every 400 m along rural roads. ≥ 4 sites per km² (stand, bar, church, junkyard, barn, silo, packing house). Gas and diner at every highway junction | Section-line roads give the grid; groves and pastures are instanced |
| Wetland / forest / mountain | ≥ 1.5 sites per km² (camp, fishing spot, wreck, tower, cave, hunting stand, shack, collectible). Every point within 800 m (p95) of a road, trail or airboat channel | Wildlife habitats (C14) and weather (C13) carry these areas too |
| Open water (sound, lake, harbour) | ≥ 0.5 sites per km² (wreck, buoy, fishing spot, dive site, stilt house) | Boats and seaplanes |

Every section also ships with at least:
- one mission hub;
- one race route;
- one stunt or jump line;
- one collectible set;
- one side activity native to it, for example airboat tours, the casino, the rodeo or the dam jump.

## A5. Coordinates, precision and the floating origin

- **Canonical coordinates** are metres, x east and z south, with the origin at the legacy city centre. They are JS doubles everywhere in game state: saves, missions, the map, GPS, lane graphs and macro data. They never change once a section ships.
- **Precision limits.** The far corner is about 15 km from the origin.
  - three.js builds `modelViewMatrix` from double-precision object and camera matrices on the CPU. Geometry *local to a mesh* therefore renders cleanly at any distance.
  - Three things are only float32:
    - instance matrices holding world translations, where the ulp is about 1 mm at 12 km and about 2 mm at 16 km;
    - shader maths on `modelMatrix * position` (window hashes, fog, water waves, wind);
    - **Jolt**, which is built single-precision in the wasm. Contacts and constraints degrade at the millimetre level and drift at 10+ km.
- **Decision: rebase in whole macro cells.** A local render and physics origin `O` is always a multiple of 768 m. When the player is more than 1,536 m (2 cells) from `O`, `O` snaps to the player's cell at the end of the frame:
  1. Shift every Jolt body (`SetPosition`, only the loaded tile-local set, a few hundred bodies), the camera, the tile-stream roots, traffic, particles, audio emitters, decals and trails by `-Δ`.
  2. Emit `world:rebase { dx, dz }` so every system can adjust its cached positions.

  Local coordinates then stay under about 2.3 km, plus far-field distances.
- **Rules that keep this cheap.**
  - Tile batches carry **tile-local** instance matrices, with `mesh.position` at the tile origin.
  - Shaders that hash or animate on world position take a `uWorldOffset` (`O mod period`) uniform, so the patterns do not jump at a rebase.
  - Seeds and hashes are computed from **canonical integer tile indices**, never from float positions.
- `O` starts at (0, 0). The legacy city and every test inside ±1.5 km behave exactly as today, and the legacy smokes stay bit-stable.

## A6. Sections, manifests and stable content

- **`world.json`** (index, about 40 KB gzipped) lists the following, plus the sections that **ship** in this build:
  - world seed, schema version, bounds, tile size (96 m) and macro cell (768 m);
  - the **global overlay**: coast, highways, arterials and rural roads, rail, regions, and section outlines;
  - portal nodes between sections.
- **A section manifest** has these fields:

  ```json
  { "id": "S6", "version": 3, "schema": "world-layout/1", "generator": "gen-2.1",
    "bounds": [..], "cells": [[ci, cj], ...], "requires": ["S5"], "portals": ["p:S5-S6:spine", ...],
    "contentHash": "sha256:…", "files": { "macro": "S6.macro.json", "height": "S6.h16.bin", "map": "S6.map.json", "farfield": "S6.ff.ktx2" },
    "sizes": { "download": 6.1e6, "memoryHigh": 38e6 } }
  ```

- **Tile ownership.** Each 96 m tile belongs to exactly one section, the one that contains the tile centre. Border tiles are therefore never generated twice.
- **Seeds are per section.** A tile's seed is `hash(worldSeed, sectionId, tileX, tileZ, stage)`, and the **generator version is pinned per section**. Editing or adding S6 therefore cannot change one building in S1. A generator upgrade is opt-in per section with a migration.
- **IDs are namespaced**: `S6:lane:…`, `S6:lot:…`, `S6:poi:casino`. Legacy IDs stay bare (`lane:i:r:c:…`) because the adapter owns them. Portals have global IDs (`p:S5-S6:spine`), so the lane graph joins sections by name, not by coordinate matching.
- **Unshipped sections:**
  - their far-field terrain and impostors still render, because the whole-state height grid and impostors are always shipped;
  - the map shows them greyed;
  - portals are closed with barriers;
  - `S?:` IDs never appear in saves.

## A7. On-demand generation, streaming and cache

- A tile is a pure function: `(section macro data, seed, tileX, tileZ, stage, generatorVersion) → tile data`. The stages are terrain detail, streets, lots, buildings, props, colliders and the lane-graph slice.
- It runs in a **worker** where `OffscreenCanvas` and transferables are available, otherwise in idle slices of 2 ms or less on the main thread.
- **Cache levels:**
  1. **L1** is an in-memory LRU of generated tile data: 160 / 112 / 80 / 48 tiles from HIGH to MINIMAL.
  2. **L2** (HIGH and MEDIUM, optional) is IndexedDB keyed by `(sectionId, contentHash, generator, tileX, tileZ)`, so revisits skip generation. It is evicted by age to 64 MB.
  3. **L3** is regeneration, which is always correct.
- **Prefetch cone.** A cone of about 300 m in the travel direction, widened by speed: about 10 s of warning at 30 m/s. Aircraft above 60 m drop the near radius to low detail and lean on the far field.
- **Uploads** stay at today's budget of one tile added and one removed per update. They are forced on travel of 45 m or more, as now. Boot no longer uploads all tiles; it uploads the tier radius around the spawn point.
- **Section data** loads when the player is within 1.5 km of a section's bounds, after which its macro data is resident (≤ 2 MB). Tiles stay lazy.

## A8. Far field and terrain LOD over many kilometres

The state map shows sightlines of up to 15 km: the Thornback peak over the basin, the Garrow skyline from the North Coast, the Brindle skyline across the bay. The far field has three levels plus terrain.

| Level | Unit | Content | Draws (HIGH / MED / LOW / MIN) |
|---|---|---|---|
| Near | 96 m tile | Full generated tile (today's path) | tier radius, unchanged |
| Macro proxy | 768 m cell | Merged boxes of buildings taller than 12 m with the window shader; causeway and highway decks; landmark silhouettes | 8 / 6 / 3 / 0 (to about 2.5 / 1.5 / 0.8 km) |
| Region impostor | 3,072 m (4 × 4 cells) | One mesh per region: skyline cards with baked night windows, tree-line belts, dam and bridges | 6 / 4 / 2 / 1 (to about 12 / 8 / 5 / 3 km) |
| Terrain | whole state | Camera-centred clipmap, 5 levels (4 → 64 m spacing), heights from a global 16 m grid of 1,008 × 768 Int16 (1.5 MB raw, about 0.6 MB gzipped) plus per-tile procedural detail near the camera | 2 / 2 / 1 / 1 |
| Sea and sky | — | Existing C15 water plus a horizon band | 1–2 |

- Far-field total: at most **18 draws on HIGH**, and **3 on MINIMAL**.
- Fog and haze per weather region hide the level changes.
- Physics height fields exist only for loaded non-flat tiles.

## A9. Map, minimap and GPS

- **Map data per section** is a vector file (`S?.map.json`, about 200–500 KB gzipped). It holds roads by class with names, water, district fills, labels, POI and service icons, and the local streets baked at section build time.
  - The pause map draws vectors at three zooms: state, region and street.
  - The minimap draws only the macro cells around the player into a canvas. It is cached per cell and redrawn on rebase or cell change.
- **The state overview always ships.** It is the global overlay plus greyed outlines of unbuilt sections. Players see the whole state from day one, which teases what comes next.
- **GPS is two-level.** A **global route graph** of highways, arterials, rural roads, causeways and portals (about 5k edges for the whole state) is always resident. It gives the long leg. Each section's **local lane graph** loads with the section, and gives the first and last few hundred metres. Police and taxis use the same planner.
- **Lane-graph memory.** The whole state is about 400k lane edges. Resident at any time are the global graph plus at most 3 local sections, about 60k edges and ≤ 15 MB.

## A10. Saves and coordinate stability as sections are added

- A save stamps `world: { layout: 'solvarra', schema, sections: { S1: { version, contentHash }, … } }`.
- Saves made before the world layout have no `world` key and load unchanged, because the legacy region keeps its coordinates and IDs.
- **Loading rules:**
  - A saved position inside a section that this build does not ship moves to the nearest open portal, or to a hospital in the same region.
  - Content whose section `version` is newer is checked through that section's **ID migration map**, which lists moved, renamed and removed lots, POIs and lanes. A missing ID falls back to the nearest equivalent kind, which is never silent: it writes a console report in dev.
- **Rules for content after ship:**
  - Never move a shipped portal.
  - Never reuse an ID.
  - Never change a shipped section's seed.
  - Rebalances go through the migration map.

## A11. Download and memory budgets

| Item | Budget | Notes |
|---|---|---|
| Core boot (engine, game, `world.json`, global height grid, region impostors for the whole state, map overview) | ≤ 12 MB gzipped on top of today's boot | The whole-state far field ships once |
| Per section download | macro and map ≤ 1 MB; height slice ≤ 0.3 MB; far-field atlas ≤ 2 MB (KTX2); unique assets ≤ 8 MB | Shared kits (cars, people, buildings) are not counted per section. Sections stream in the background while the player plays elsewhere |
| Full state, all sections | about 60–90 MB gzipped (estimate) | A browser build can ship S1 alone at today's size |
| L1 tile cache | HIGH 48 MB, MEDIUM 34 MB, LOW 24 MB, MINIMAL 14 MB | About 300 KB per generated tile |
| Resident section macro data | ≤ 2 MB per section, at most 3 sections | |
| Far-field GPU memory | HIGH 96 MB, MEDIUM 64 MB, LOW 32 MB, MINIMAL 16 MB | Atlases mip-dropped by tier |
| JS heap ceiling after a 20-minute roam | HIGH ≤ 1 GB, MINIMAL ≤ 600 MB | Checked in every section gate |

## A12. Phase 2

1. **GameSystems `extensions/world-layout`: landed.** See GameSystems `docs/world_layout.md`. It is standalone, with no imports from other extensions and no three.js; the boundary test enforces both. It provides:
   - schema `world-layout/1` with migrations (the unversioned v1 file migrates with the game's grid and seed);
   - geometry: polygons, ellipses, clusters and raster sampling;
   - the tile/cell grid, section ownership (every tile has exactly one owner) and per-tile seeds `tileSeed(worldSeed, section, i, j, stage)`;
   - the floating origin (768 m step, 1536 m threshold) with rebase events;
   - section manifests with per-section content hashes, portals `p:A-B:line[:n]` and the world index;
   - validation: structure, connectivity, authored slopes, access and coverage. v1 passes with 0 errors and 20 warnings (slopes and access the generators owe). The validator found 2 duplicate POI ids and 5 unjoined road groups in v1; both were fixed in `tools/w0-make-v1.py`.
   - Generator interfaces arrive with W2, where the first generator needs them.
2. **The OpenCity adapter: landed** (`src/game/world/`). Today's city sits in the kit's frame with **no visible change**:
   - Each legacy 96 m tile is exactly one kit tile; kit tile (0, 0) is centred on the origin.
   - Every tile is owned by S1, in both worlds.
   - The adapter is read-only (a test checks the generated city is byte-identical).
   - The whole city lies inside one rebase threshold, so the origin stays at (0, 0). The adapter throws if a larger city ever crosses it without rebase consumers.
   - `?world=legacy` is the default (a one-section layout spanning today's city). `?world=solvarra` loads the full-state layout as a separate chunk.
   - `window.__opencity.world()` reports it in debug runs.
   - Checks: `tests/world-adapter.test.js`, plus `scripts/w0-world-smoke.mjs`. On every tier the smoke compares the master build with this build (legacy and solvarra) using walk and drive input and fixed-camera pixel diffs.
3. **The editor: landed** (GameSystems `extensions/world-layout/tools/editor.html?src=<layout url>`). It shows layers for land, water, districts, roads, rail, POIs, grid and portals, coloured by section or district. You can edit vertices and polygons or edit an item as JSON, with undo. Validation runs live (coverage optional), a sections table is shown, and Export writes the JSON.
4. **Next: W2 = S1 as a complete city**, in parallel with vehicle M1, followed by sections in the order of §A3.

---

# Part B — the Brindle Bay metro (sections S1–S4; the Phase 1 design)

Part B is the approved Phase 1 text. Its phases W2, W3 and W4 map to sections S1, S2 and S3–S4 (§8). Where §3.3 mentions streaming, Part A §A5–§A11 supersedes it for the full state.

## 1. Constraints this design follows

These come from [GOALS.md](GOALS.md), the [project review](PROJECT_REVIEW_2026-12.md), the [A7 notes](A7_GRAPHICS_NOTES.md), [C2](C2_DISTRICTS_NOTES.md), [B9](B9_BUILDINGS_PLAN.md) and the [vehicle direction](VEHICLE_SYSTEM_DIRECTION_2026-12.md).

- **Draw-submit bound.** HIGH is limited at about 450–500 draws on a 3080 Ti. A bigger world cannot mean more of the same near the camera. It needs a cheap far field (review §3, "Streaming and LOD").
- **Tier draw distances are short.** They are 56, 88, 135 and 205 m from MINIMAL to HIGH (`src/game/quality.js`), and tiles are 96 m. A district reads at street level through its block grain, and from a distance only through silhouettes.
- **Every system has four tiers and near-zero idle cost.** Programs are compiled at boot, never during play. Lights exist for the whole tier (A7g).
- **Saves are keyed to content** (review §1.2b). Moving the legacy world would break saves, missions, races, collectibles, shops and hospital spawn points. **The legacy city keeps its exact coordinates.**
- **Originality.** The game is MIT-licensed and may be sold. Real Florida typology (art deco, MiMo, cracker houses, keys, sawgrass wetlands) is the source. No other game's map, names or landmarks are copied (see §2.3).
- **Mechanics only from the genre.** A coast, a bay with a barrier beach, keys and a swamp are real geography, not trade dress.

## 2. The place

### 2.1 Premise

**Solvarra** is a fictional subtropical state on a warm sea. Its largest metro is **Brindle City**, which grew where the **Brindle River** meets **Brindle Bay**. Old money built the downtown banks (Ledger Heights) and the river docks (Brindle Quay). The 1930s tourist boom built the art-deco hotels on **Coralline Strand**, a barrier spit that shelters the bay from the open **Solvarra Sea**. Container trade moved to the reclaimed **Gannet Island**, and the old quays became bars and lofts. To the west the city frays into suburbs, then into the **Drowned Pines** swamp. To the north-west, the low **Tallow Ridge** carries citrus groves, ranches and the small town of **Kettle Springs**. In the south-east, the **Lantern Keys** curve back from the end of the Strand around the shallow **Lantern Sound**.

### 2.2 Geography (north is up; world axes x east, z south)

| Feature | Where | What it gives play |
|---|---|---|
| Legacy C2 city (Ledger Heights core, Cinderworks, Brindle Quay, Mallowmere, Alderbank, Outer Reach loop) | the dashed square, x/z ±336 m, unchanged | Everything that works today stays where it is |
| Brindle River | from the west edge through the swamp, Saltgrass and Vesper Row to the bay mouth north of downtown; 40 m wide in the swamp to 120 m at the mouth | Boats into the city, bascule bridges, river chases, a natural district edge |
| Brindle Bay | between the mainland and the Strand; 1.5–4.5 m deep, with a 12–13 m dredged ship channel | Boats, the port, causeway views of the skyline |
| Coralline Strand | a 300 m-wide barrier spit, 3.2 km long, joined to the mainland at the airport neck in the north | Beach, art-deco strip, nightlife, piers |
| Heron Isles | three islets along the Strand Causeway | Mansions, private docks, the high span over the channel |
| Gannet Island | a reclaimed rectangle in the bay, with a road and rail bridge | Container port, cranes, smuggling missions |
| Tern Flats | the airport on flat fill north of the bay, with salt marsh beyond | Planes, helicopters, a cargo apron, runway chases |
| Lantern Keys | three keys on a two-lane overseas road, curving south-west from the Strand's tip | Long bridges, flats boating, the lighthouse at the end of the road |
| Lantern Sound | 0.4–2.5 m turquoise flats inside the keys, with mangrove islets | Shallow-draft boats, groundings, wading birds |
| Drowned Pines | swamp along the west edge, with channels 0.3–1.4 m deep | Airboats, alligators, fish camps, a prison, the Slough Trail |
| Tallow Ridge | rolling ground rising to a 55 m crest in the north-west, with farms, groves, a quarry lake, a dirt oval and a grass airstrip | Hills for bikes and off-road, rural crime, crop-duster flights |
| Southshore | the old beach-side south suburbs, with a pier, a trailer park and motels | Low-rent coastal flavour, B9 batch 5 types |

**Terrain.** Most land is 1.5–4 m above sea level, as on a real subtropical coast. The Strand has a 4–7 m dune crest. The swamp is 0–1.2 m and the keys 0.5–3 m. Only Tallow Ridge has real relief: 22–55 m knolls with grades up to about 8 %. This keeps the city flat and cheap (no terrain under the streets beyond a small grade), and puts the hills where they help bikes, off-road driving and aircraft.

### 2.3 Originality check

- The names are original and in the house style of the existing districts (Ledger, Alderbank, Brindle, Cinder, Mallowmere). Web searches for "Solvarra", "Brindle Bay", "Coralline Strand" and "Drowned Pines" found no game map or location with those names.
- The layout is not a city from any game. Barrier islands, bays, keys and swamps are real coastal forms. The arrangement is our own:
  - the beach strip is a **spit joined to the airport neck**, not a separate island;
  - downtown sits on a **river mouth**;
  - the keys **curve back** to enclose a sound;
  - farmland sits on an **inland ridge**;
  - the port is a **reclaimed island** in the bay, reached by one road and rail bridge.
- Landmarks are original: Ledger Needle, Brindle Hoist and the Cinder Twins (legacy), plus Heron High Span and Lantern Key Light.
- No real brands, shapes of real buildings, or real street names are used. "Ocean Drive" was deliberately avoided; the Strand's street is **Strand Boulevard** and its deco frontage is **Deco Row**.

## 3. Scale: why this size works in a browser

### 3.1 The numbers

| Measure | Value | Note |
|---|---|---|
| World box | **6.14 × 5.38 km = 33 km²** | 64 × 56 tiles of 96 m (today's tile size). Aligned so the legacy tiles keep their bounds |
| Land | **22.8 km²** | About **50×** today's 0.45 km² |
| Water | 11.4 km², of which 1.15 km² is inland (river, canals, lakes, quarry, marsh) | Water tiles carry no building data |
| Roads (macro) | highway 16 km, causeway 4.5 km, arterial 30.5 km, rural 4.8 km, dirt 4.4 km | Local streets and alleys come from generators, roughly 150–200 km more |
| Rail | freight 5.0 km, Metro A 4.6 km, Metro B 5.3 km (with the Strand branch), Ridge Line 1.2 km | 12 stations |
| Buildings (estimate) | about 9,000 | The table in §4 has counts per district. Most are cheap house and shed archetypes |
| Macro cells | 8 × 7 cells of 768 m (8 × 8 tiles) | The unit of the far-field proxy |

For scale, this is between a classic city-sized crime game and a modern state-sized one. It is big enough for 3–10 minute drives across varied regions, and small enough that every district can be filled by generators and checked by agents.

### 3.2 Travel times (from `world-metrics.v0.json`)

Average speeds include junction and light delays: street 9 m/s, arterial 13, highway 28 (today's Outer Reach limit, about 101 km/h), causeway 19, rural 20, dirt 11, metro 14 with stops, walk 1.4, sprint 5.5.

| Trip | Distance | Time |
|---|---:|---:|
| Ledger Needle → Tern Flats airport terminal (car) | 2.7 km | 2.0 min |
| Ledger Needle → Deco Row on the Strand (car, causeway) | 2.5 km | 2.7 min |
| Ledger Needle → Kettle Springs (car) | 4.4 km | 3.0 min |
| Ledger Needle → Lantern Key Light (car) | 4.6 km | 4.7 min |
| Larkspur Galleria → Strand Central (car, Ledger Avenue) | 4.0 km | 4.9 min |
| Airboat landing → Tern Flats terminal (car) | 5.2 km | 3.3 min |
| Tallow crest → Lantern Key Light (car, the two far corners) | 9.6 km | 8.7 min |
| Metro A, airport → Larkspur Lakes | 4.6 km | 5.4 min |
| Metro B, Ledger Central → Deco Row | 3.7 km | 4.4 min |
| Walking across the legacy downtown core | 0.29 km | 3.4 min |
| Sprinting the Strand Causeway | 1.2 km | 3.7 min |

Mission legs of 1–3 minutes reach most of the map from downtown. A police chase at 30 m/s crosses a district in 20–60 s, so it changes scenery several times. The longest drive, corner to corner, is under 10 minutes, so the map never feels like a commute. Metro rides are short enough to take as a player.

### 3.3 Streaming: what changes and what does not

**Per-frame cost does not grow with the world.** The tier radius (draw distance plus 18 m lookahead) still covers about 9–30 tiles, the same as today. Tile batches, colliders and traffic stay local. What must change:

1. **Lazy tiles.** Today boot uploads instance data for all 51 tiles (C2 notes). With about 1,900 land tiles that is not possible. A tile becomes a pure function `(macro data, seed, tileX, tileZ, generatorVersion)`. It is generated on demand, in a worker where the browser allows it, otherwise in idle slices of 2 ms or less. Results go into an LRU cache (about 160 tiles on HIGH and 64 on MINIMAL). Uploads stay at today's budget of one addition and one removal per update.
2. **Prefetch ahead of motion.** At 28 m/s a 96 m tile passes in 3.4 s. The stream prefetches a cone of about 300 m in the travel direction, giving about 10 s of warning on the highway. Faster vehicles (sports cars at about 60 m/s, aircraft) widen the cone. Aircraft above about 60 m of altitude switch the near radius to low detail and lean on the far field.
3. **Far field.** Each 768 m macro cell has a baked proxy: merged building boxes taller than about 12 m with the window shader, the coast and terrain, and the causeway and highway decks. That is one draw per cell. Budgets are 8 draws on HIGH (to about 2.5 km), 6 on MEDIUM (1.5 km), 3 on LOW (0.8 km) and 1 on MINIMAL (a horizon silhouette strip). The legacy landmark silhouettes stay. The skyline seen across the bay from the Strand is the money shot that this buys.
4. **Terrain** is one camera-centred clipmap mesh: 1–2 draws, heights read from a 4 m texture in the vertex shader. Flat urban tiles skip it and keep today's ground. Physics gets a Jolt height field per tile only where the ground is not flat (Tallow Ridge, dunes, embankments).
5. **Routing at world scale.** The lane graph for the whole world is about 50k edges, which is fine in memory. GPS and police use a two-level route: highway and arterial edges for the long leg, and the local graph near each end. Traffic bodies and spawns stay tied to loaded tiles, as today.
6. **Memory.** The macro data is 1–3 MB. A global 16 m height grid of 384 × 336 Int16 values is 258 KB. Water depth is a 16 m Uint8 grid of about 130 KB. Tile data is cached, not kept.
7. **Saves** store `world: { layout: 'solvarra', version }`. Legacy saves have no world key and load unchanged, because the legacy region is identical.

### 3.4 Density, and why it is uneven on purpose

The draw budget is spent where the player is, so density varies by design. The urban core matches today's per-tile density, about 15 buildings per tile, so a downtown street costs what it costs today. Suburbs reach a similar count with cheaper archetypes. Rural, swamp, airport and water tiles are nearly empty. They are the cheap breathing space that makes the dense parts read as dense, and they give high-speed driving and flying room.

## 4. Districts

Phases: **W2** is the metro core, **W3** the bay and airport, **W4** the wild ring (§8). Areas are from the metrics file. Columns:
- **People** is a crowd factor on the same scale as `DISTRICTS.people` today (downtown = 1).
- **Traffic** is a share of the tier's ambient car budget.
- **Crime** runs from 1 to 5, the base rate for ambient crime and police heat decay.

| District (region) | km² | Character | Buildings (mix, about how many) | Traffic | People (factor, mix) | Crime | Animals | Weather exposure |
|---|---:|---|---|---|---|---:|---|---|
| **Ledger Heights** (Brindle City) | 0.08 core | Legacy CBD. Banks and offices, the Needle, the plaza, BCPD HQ, Ledger General | Legacy 140 boxes, then the B9-3 facade grammar | Heavy, slow, gridlock at rush hour | 1.0: office workers, couriers, tourists, beggars | 3 | Pigeons, rats in alleys | Urban heat haze, flash floods in underpasses |
| **Ledger Bayfront** (Brindle City) | 0.31 | New glass condo and office towers on the bay, convention centre, a tower construction site | About 90: 40–60-storey towers on podiums, liner garages (B9 parking garages) | Heavy, with valets and taxis | 0.9: professionals, joggers, rich residents | 2 | Pigeons, ibis | Wind gusts between towers, sea fog |
| **Brindle Quay** (Brindle City) | 0.17 | Legacy docks plus riverside wharves, a fish market, a marina, a heliport and the Marine Patrol dock | About 60: warehouse lofts, bars, a seafood market | Medium, with trucks | 0.6: dock workers, drinkers, fishers | 3 | Gulls, pelicans, cats | Bay fog |
| **Cinderworks** (Brindle City) | 0.05 legacy + 0.53 north | Legacy sheds plus heavy industry north of the river: Brindle Power Station, the tank farm, the Cinder Twins | About 70 large sheds, stacks and tanks | Trucks, shift-change peaks | 0.5: shift workers, security | 3 | Rats, stray dogs, gulls | Smog on still days, industrial haze |
| **Cinder Junction** (Brindle City) | 0.74 | Freight yard, metro depot, bus depot, scrapyard with a car crusher, truck stop | About 40, plus yards | Trucks, very few cars | 0.3: rail and yard workers, drifters | 4 | Rats, stray dogs | Inland |
| **Vesper Row** (Brindle City) | 0.41 | Arts and nightlife district on the river's south bank: murals, clubs, galleries, a Latin-flavoured food street | About 450 mid-rise mixed-use buildings | Dense at night, cruising | 0.9 by day, **1.3 at night**: club-goers, artists, street vendors | 3 (4 at night) | Cats, iguanas, pigeons | Urban |
| **Saltgrass** (Brindle City) | 0.88 | Dense working-class neighbourhood: walk-ups, housing projects, corner stores, laundromats | About 900 | Medium, double-parked | 0.8: families, youths, gang crews (C4 turf) | **5** | Stray dogs, cats, rats | Urban, prone to floods |
| **Alderbank** (Brindle City) | 1.64 incl. legacy | Inner suburbs: bungalows, MiMo garden apartments, strip malls, gas stations, motels on the arterials | About 1,700 houses and 80 commercial (B9-1 types) | Medium, with school-run peaks | 0.65: families, retirees, delivery drivers | 2 | Dogs, cats, squirrels, ibis | Inland thunderstorms |
| **Mallowmere Park** (Brindle City) | 0.54 incl. legacy | Legacy park, extended south with a lake and Mallowmere Stadium | About 10 (pavilions, stadium) | Event surges | 0.8, joggers, picnics; 2.0 on event nights | 2 (4 at night) | Squirrels, ducks, ibis, dogs on leads | Open: lightning, wind |
| **Heron Isles** (Bayside) | 0.20 | Gated mansions on three islets, private docks, the Heron High Span | About 30 mansions (B9 batch 2 mansion) | Light, luxury cars | 0.2: residents, staff, guards | 1 (heists) | Herons, iguanas | Bay fog, surge-exposed |
| **Gannet Island** (Bayside) | 0.36 | Container terminal: cranes, stacks, reefer rows, customs gate | About 25 sheds and cranes | Trucks and straddle carriers | 0.2: stevedores, customs, guards | 3 (smuggling) | Gulls, pelicans | Bay, wind |
| **Ribbonwater** (Bayside) | 0.43 | Homes on finger canals with a boat in every back yard, a boat ramp | About 350 canal homes | Light | 0.4: boaters, retirees | 2 | Manatees in the canals, iguanas, herons | Surge-exposed, flooding |
| **Tern Flats** (Bayside) | 2.31 | Tern Flats International (a 1.6 km runway and a crosswind strip), terminal, cargo apron, hangars, salt marsh | About 40 | Taxis, shuttles, rental lots | 0.5 at the terminal: travellers, crews | 2 (airside 4) | Gulls, egrets in the marsh | Open coastal wind, crosswinds |
| **Coralline Strand** (Coralline Coast) | 0.89 | Deco Row of 1930s hotels, MiMo motels, North Strand resort towers, a boardwalk, Coralline Pier, South Point marina | About 550 (B9-3 deco hotels) | Cruising, slow, convertibles | **1.2**: tourists, beachgoers, skaters, nightlife | 3 | Gulls, pelicans, crabs, sandpipers | **Most exposed**: sea wind, spray, surge, waterspouts later |
| **Southshore** (Westlands) | 1.56 | Older coastal suburbs: bungalows, Palm Shade trailer park, motels, Southshore Pier, mangrove edge | About 900 (B9-5 trailer park) | Light | 0.5: retirees, fishers, drifters | 3 | Pelicans, crabs, raccoons | Coastal, surge |
| **Larkspur Lakes** (Westlands) | 1.91 | Master-planned outer suburbs: cul-de-sacs, retention lakes, golf, Larkspur Galleria mall, Larkspur Regional | About 1,600 | Medium, mall peaks | 0.5: families, mall-goers, golfers | 1 | Ducks, turtles, dogs, the odd alligator in a lake | Inland storms |
| **Drowned Pines** (wildlands) | 2.51 | Swamp, cypress domes and sawgrass channels, Slough Trail, an airboat landing and gator park, Pine Hollow fish camp, Sable Point Correctional | About 40 (shacks, camp, prison) | Very light | 0.05: anglers, hermits, airboat guides | 3 (hidden labs, body dumps) | **Alligators, herons, egrets, turtles, snakes**, frog audio | **Dawn fog**, afternoon storms |
| **Tallow Ridge** (ridge) | 6.07 | Hills, citrus groves, Copperhead ranch, Bramble horse farm, the quarry lake, Ridge Raceway (dirt oval), Ridgeback Airstrip, the town of **Kettle Springs** (main street, diner, motel, sheriff, gas station) | About 250 (about 150 in town; B9-5 farms) | Light; tractors and pick-ups | 0.15 (0.5 in town): farmhands, ranchers, townsfolk | 2 (rural crime, stills) | **Cattle, horses, chickens, deer, foxes, armadillos** | Clearer air, dust on dirt roads, lightning on the crest |
| **Lantern Keys** (keys) | 0.89 | Three keys on the Lantern Span: a fishing village, a dive shop, the coast guard station, Lantern Key Light | About 180 (conch-style wood houses) | Light, two lanes | 0.3: fishers, divers, retirees | 2 (smuggling by boat) | Pelicans, ibis, iguanas, dolphins offshore | **Exposed**: wind and surge, the first to close in storms |

**Downtown size.** The high-rise core is Ledger Heights plus Ledger Bayfront, about 0.4 km², with 60 or more towers over 20 storeys. That is about the footprint of a real subtropical CBD core. On the skyline it reads big, because the Bayfront towers (120–220 m) face the causeway and the Strand.

## 5. Networks

### 5.1 Roads: the hierarchy the kit will store

| Class | Example | Speed | Lanes | Notes |
|---|---|---:|---|---|
| highway | **Ledger Spine (SR 1)**, **Solvarra Beltway (SR 9)**, **Tern Flats Expressway**, **Ridge Turnpike (SR 40)**, legacy **Outer Reach** | 28–31 m/s | 2+2 or 3+3 | Grade-separated with ramps. The Spine is elevated over the river and the yards. Exits off-map to the north (to the capital) and north-west (to the interior) as traffic portals |
| causeway | **Strand Causeway** (with the 22 m-clearance **Heron High Span** over the ship channel), **Gannet Bridge** (road and rail), **Lantern Span** (two lanes, a bascule over the channel between Hatch and Lantern Key) | 19–25 m/s | 2+2 or 1+1 | Bridges over boats. Barriers you can break through into the water |
| arterial | **Ledger Avenue** (continues the legacy z = 0 street from Larkspur to the causeway), **Vesper Avenue**, **Saltgrass Road**, **Foundry Street**, **Alder Way**, **Mallowmere Parkway**, **Bayfront Drive**, **Strand Boulevard**, **Southshore Drive** | 13.9 m/s (today's arterial) | 2+2 | BRT lanes where marked. Bus stops every 300–400 m |
| local | generated grids and cul-de-sacs per district | 8.3 m/s (today's local) | 1+1 | Pitch per district: 48 m downtown (legacy), 60–80 m suburbs, curvilinear in Larkspur |
| alley | generated behind commercial strips and walk-ups | 5 m/s | one lane | Rats, dumpsters, chase shortcuts |
| rural | **Slough Trail (SR 41)**, **Tallow Ridge Road** | 20 m/s | 1+1 | Soft shoulders and ditches |
| dirt | **Grove Trail**, **Pine Levee Road**, **Quarry Track**, farm tracks | 11 m/s | one lane | Dirt bikes, off-road, mud (vehicle wear field) |

**Bikes and pedestrians.** Bikes get the boardwalk path along the Strand, the Mallowmere loop, a river path through Vesper Row and a rail-trail beside the Ridge Line. Painted bike lanes go on arterials. **Boats** get public ramps (Ribbonwater, South Point, Brindle Quay marina, the fish camp). **Aircraft** get Tern Flats (runways 09/27 at 1.6 km and 14/32 at 0.6 km), Ridgeback Airstrip (0.6 km of grass), and helipads on Ledger General, Strand Medical, Larkspur Regional, BCPD HQ, the Brindle Quay heliport, Gannet Island, the coast guard station and two Bayfront tower roofs.

### 5.2 Rail (for T1)

| Line | Kind | Route (stations) | Grade | Train |
|---|---|---|---|---|
| **Metro A · Harbour Line** | metro | Tern Flats Airport · Cinder Junction · Saltgrass · **Ledger Central** · Alderbank Market · Larkspur Lakes | Elevated, deck about 8 m | 3 cars, about 60 m |
| **Metro B · Bay Line** | light metro | **Ledger Central** · Riverside · Heron Isles · Strand Central, then branches to Strand North and Deco Row | Elevated to Riverside, then in the causeway median, then **street-running on Strand Boulevard** | 2 cars, about 40 m |
| **Ridge Line** | regional | Ledger Central · Saltgrass · (freight main) · Kettle Springs | At grade, with level crossings | 3–4 coaches, about 80 m |
| **Freight main** | freight | Gannet Island (port) · Gannet Bridge · Cinder Junction yard · Kettle Springs · off-map north-west | At grade, with level crossings | 10–20 wagons, 150–300 m (instanced; a single physics proxy) |

**Ledger Central** is the hub, outside the legacy loop's north-west corner and next to the river: three lines plus the main bus terminal. Depots: the metro yard and bus depot are at Cinder Junction, and the light-metro stabling is at Strand North. Level crossings (gates, bells, cars stopping) are on the Ridge Line and the freight main, which is a classic chase set piece.

### 5.3 Bus corridors (for T1)

| Route | Corridor | Notes |
|---|---|---|
| **10 Crosstown** (BRT) | Larkspur Galleria · Ledger Avenue · legacy z = 0 street · Strand Causeway · Strand Central | The backbone. It runs through the legacy downtown, **so it can be prototyped today** |
| 20 Harbour Gate | Ledger Central · Alder Way · Saltgrass Road · Gannet Bridge | Workers to the port |
| 30 Southshore | Mallowmere · Bayfront · Ribbonwater · Southshore Drive | |
| **40 Strand Shuttle** (BRT) | Airport · Strand Boulevard · South Point | Tourists |
| 50 Ridge Express | Ledger Central · Foundry Street · Beltway · Kettle Springs | Hourly; a coach rather than a city bus |
| 60 Keys Hopper | South Point · Lantern Span · Lantern Key | Small bus |
| 70 Lakes Loop | Larkspur Lakes loop | Suburban circulator |

## 6. Water and terrain (for C15)

Each water body has a **kind** and a **depth range**. Phase 2 bakes both into a 16 m depth grid plus vector shores, so C15 can ask for `getDepth(x, z)`, `bodyAt(x, z)` and the shore polylines.

| Body | Kind | Depth (m) | Waves and flow | Notes |
|---|---|---|---|---|
| Solvarra Sea | ocean | 2–6 on the shelf within 150 m of shore, 12–20 at 1 km, 25–32 at the map edge | Swell, surf on the Strand's beach and Southshore | Dark blue fades to the horizon. Boats are pushed back at the edge |
| Brindle Bay | bay | 1.5–4.5 | Chop only | Fog banks |
| Brindle Ship Channel | channel | 12–13, 140 m wide | — | Marked by buoys. Ships stay in it |
| Brindle River | river | 2.5–6.5, 40–120 m wide | A slow current to the east | Bascule bridges on the arterials. The Spine passes high above |
| Ribbonwater canals | canal | 1.8–3, 24 m wide | Still | Docks on every lot (B9-4) |
| Lantern Sound | flats | 0.4–2.5 | Still, turquoise | Grounding for deep-draft boats. Wading birds |
| Drowned Pines channels | swamp channel | 0.3–1.4, 22 m wide | Still, with surface weed | **Airboats only**. Other hulls ground |
| Mallowmere Lake, the Larkspur lakes | lake | 1.5–4 | Still | Paddle boats, alligators in the Larkspur ones |
| Tallow Quarry Lake | quarry | 4–18 | Still | Deep and clear: cliff jumps, dumping cars |
| Tern Flats salt marsh | marsh | 0.2–0.8 | Tidal | Not navigable |

**Coast types** (for the shore renderer): a sandy beach on the Strand's ocean side, Southshore and the keys; seawalls and quays downtown, at Brindle Quay, Bayfront and Gannet; mangroves on Lantern Sound and the swamp coast; riprap on the causeways.

## 7. Regions for other systems

### 7.1 Weather regions (for C13)

Weather stays global in time. Regions **modulate** it through a coarse 384 m raster with blend weights. One read per scheduler tick is enough: `regionAt(x, z) → { fog×, wind×, rainBias, surge, dust }`.

| Region | Districts | Modulation |
|---|---|---|
| coastal | Coralline Strand, Southshore, Lantern Keys | wind ×1.5, salt haze, storm surge floods low streets, the Lantern Span closes in storms |
| bay | Brindle Quay, Gannet, Heron Isles, Ribbonwater, Tern Flats, open bay | morning fog banks (fog ×2 at dawn), wind ×1.2 |
| urban | Ledger Heights, Bayfront, Vesper Row, Saltgrass, Cinderworks, Alderbank, Mallowmere | heat haze, flash floods in underpasses, smog on still days |
| inland | Larkspur Lakes | afternoon thunderstorms more likely |
| wetland | Drowned Pines | dense dawn fog, mist, storm cells, insect audio |
| ridge | Tallow Ridge | clearer air (fog ×0.5), dust behind vehicles on dirt, lightning on the crest |

### 7.2 Habitats (for C14)

Today's `fauna` zone types (`yard`, `sidewalk`, `plaza`, `park`, `alley`, `pen`, `field`, `woods`) cover the city and the ridge. The new land needs these kinds:

| Habitat | Where | Species (suggested; C14 decides) |
|---|---|---|
| `beach` | Strand ocean side, Southshore, keys | gulls, pelicans, sandpipers, ghost crabs |
| `wetland` | Drowned Pines, Tern Flats marsh, lake edges | alligators, herons, egrets, turtles, snakes |
| `mangrove` | Lantern Sound shore, keys, islets | ibis, crabs, raccoons |
| `pasture` and `pen` | Copperhead ranch, Bramble horse farm | cattle, horses |
| `farmyard` | Tallow Ridge farms | chickens, goats, farm dogs |
| `woods` and `field` | Tallow Ridge hammocks and groves | deer, foxes, rabbits, armadillos |
| `harbor` and `open-water` | quays, marinas, bay, sound, sea | pelicans, gulls, manatees (bay and canals), dolphins (sea) |
| urban (`sidewalk`, `alley`, `yard`) | all urban districts | pigeons, rats, stray cats, **iguanas** on walls and seawalls |

### 7.3 People, crime and services (for V2, the police and emergency services)

- **People.** Each district has a crowd factor and an archetype mix (§4 table), keyed by hour, for C11 and V2. For example, Vesper Row and the Strand peak at night, Cinderworks at shift change, and Mallowmere on event nights. V2's temperaments lean by district: bolder in Saltgrass, more wary in Heron Isles, tourists on the Strand are curious.
- **Police jurisdiction.** Brindle City PD has its HQ in the legacy core, plus the Strand, Westlands and Saltgrass precincts. The **County Sheriff** covers Drowned Pines, Tallow Ridge and the keys from a Kettle Springs substation, with fewer units, slower response and pick-up trucks. **Highway Patrol** covers the Beltway, Spine and Turnpike. **Marine Patrol** has docks at Brindle Quay and Lantern Key. **Airport police** cover airside. Response time and unit types follow from the region, so escaping to the swamp or the ridge is a real choice.
- **Emergency services.** There are 4 hospitals: Ledger General (the legacy hospital spawn points stay), Strand Medical, Larkspur Regional and the Kettle Springs clinic. There are 6 fire stations, including airport crash rescue and a rural volunteer station. Medevac uses the helipads listed in §5.1.

## 8. How the existing city becomes one district (phasing)

The legacy C2 city is **not regenerated**. It becomes the region `legacy-c2` of the world. A **legacy adapter** presents its blocks, tiles, lane graph, spawns, hospitals, landmarks and Outer Reach highway as authored content, with identical coordinates and IDs.

**Joining the legacy city to the new world** (the only edits to legacy content):
1. The four collision walls at `cityEdge` (`cityCollisionLayout().borders`) are removed when the world layout is active.
2. The two legacy access spurs (x = 0, north and south) stop being turnarounds. They become the junctions of the Ledger Spine.
3. The legacy z = 0 street continues west under the Outer Reach deck as Ledger Avenue, and east under the deck as the Strand Causeway approach. The deck is already 5.4 m high, and the C2 underpasses prove the clearance.
4. The waterfront plane east of the docks is replaced by C15 water along the real shore.

| Phase | Content | Size | Gate (player check, all four tiers) |
|---|---|---|---|
| **W1 · Kit and adapter** | GameSystems world-layout kit. The legacy city runs through the adapter with **no visible change**. `?world=legacy` and `?world=solvarra` switches | 0.45 km² | Fixed-camera screenshots match before and after. Lane graph IDs and spawn and save coordinates are identical. The C2 smoke and the 300 s city loop pass. Draws and p95 are unchanged |
| **W2 · Metro core** | Vesper Row, Saltgrass, Cinderworks North, Brindle Quay, Ledger Bayfront, the Alderbank and Mallowmere extensions, the river, the bay shore, the Strand Causeway, Heron Isles, Coralline Strand. Metro B and bus routes 10, 20 and 30. Edges sealed by water and by "road closed" barriers on the Spine and Beltway stubs | about 6 km² | Drive and walk every district. The causeway skyline shot. Tile generation hitches under 2 ms per frame. Uncapped p95 no worse than today. Old saves load |
| **W3 · Bay and airport** | Tern Flats, Gannet Island, Cinder Junction, Ribbonwater, the Beltway north leg, the Spine to the airport, Metro A, the freight main | +4 km² | Highway drive at 30 m/s with no streaming hitch. Runway and helipad access for K3. Port and rail for missions |
| **W4 · Wild ring** | Larkspur Lakes, Southshore, Drowned Pines, Tallow Ridge with Kettle Springs, Lantern Keys, terrain relief, the Ridge Line, the off-map portals | +13 km² | Hill driving and slopes. Airboat channels with C15. Far-field skyline from the ridge and the keys. Memory under budget after a 20-minute roam |

W2 alone is about 13× today's area and is a complete, sellable city. In the full-state plan (Part A §A3), W2 is **section S1**, W3 is **S2**, and W4 is **S3 and S4**. The user's order is S1 first as a complete city, then one section at a time.

## 9. What each lane gets from W0

| Lane | Gets | Before Phase 2 lands |
|---|---|---|
| **B9** buildings | Zoning per district, lots with frontage and building type, `waterfront` edges. The Strand's Deco Row replaces "the deco strip in Ledger Heights" in B9 §1.2. Batch 5 land (trailer park, farms, swamp shacks, scrapyard, prison) is in Southshore, Tallow Ridge, Drowned Pines and Cinder Junction | Keep using the legacy lots. The kit will expose `lotsIn(district)` with the same descriptor fields B9 already plans (`footprint`, `frontage`, `edge`) |
| **C15** water | Bodies with kind and depth, a depth grid, shore polylines with coast types, the ship channel, river flow | Build against a stub `world.water` with the same API on a test basin |
| **T1** transit | The rail splines and grades in §5.2, stations with platform lengths, depots, the bus routes and stop spacing in §5.3, level crossings | **Bus route 10 runs through the legacy city today** (the z = 0 and x = 0 streets). Trains can be built on a test corridor with the Metro B shape |
| **C14** animals | The habitat polygons and kinds in §7.2 | The existing `park`, `yard`, `alley` and `sidewalk` zones in legacy districts |
| **C13** weather | The region raster and modulation in §7.1 | Global weather, unchanged |
| **Vehicles** (K2 boats, K3 aircraft, bikes) | Waters with depth, ramps and marinas, runways and helipads, dirt and levee roads, hills | — |
| **V2, C11** | People factor and archetype mix per district and hour | Today's per-district `people` factor |
| **Police, C3** | Jurisdictions, stations, response tiers, hospitals and fire stations | Unchanged |
| **Missions, C7** | POIs, set pieces (high span, quarry, raceway, port, runway, level crossings), long routes for races | Unchanged; legacy race and jump coordinates stay valid |

## 10. Phase 2 preview (for approval, not built yet)

A standalone GameSystems extension, **`extensions/world-layout`**. It has no OpenCity vocabulary and no three.js in the core files, per the review §4.2.
- **Schema `world-layout/1`**, versioned, with migrations. It holds the terrain heightfield, water bodies and depth, the road graph (highway, arterial, local, alley, rural, dirt, with grades and bridges), rail splines with stations, bus routes and stops, districts with zoning, lots and parcels with building types, habitats, POIs, spawn regions, and weather and police regions.
- **Generators**, pure and seeded per `(tile, stage)`: local streets, block subdivision, lots, parcels, the terrain detail and road grading, props along frontage, and the far-field proxy bake. Each stage is a pure function, so it can run in a worker.
- **Editor and viewer**, a browser tool on a lab page: draw and edit districts, roads, rail, water and zoning; preview generated tiles; a minimap.
- **Validation**: graph connectivity (every lot reaches the highway graph), slopes (roads at most 8 %, rail at most 3 %, metro at most 4 %), lot access (every lot has frontage on a road), bridge clearance over navigable water, station platforms straight and flat, no overlap between water and lots.
- **OpenCity adapter**: the legacy adapter, the tile-stream and lane-graph integration, lazy tiles with an LRU, the far-field proxies, and save stamping.
- **Performance** follows A7: per-tile batches, no runtime compiles, sliced uploads, 1–2 terrain draws, far-field draw budgets per tier, near-zero idle cost.

The coordinator's R1 vendor rule applies: commit the kit to GameSystems `main`, run `npm run sync`, and commit `vendor.lock.json` with the OpenCity change. The city refactor will use its own worktree, `wt/opencity-w0`, with `npm ci` and no junctions.

## 11. Decisions (taken 2026-12-05)

1. **The map.** Approved as the metro sections S1–S4.
2. **Scale.** A really big, dense state of roughly GTA VI's reported size. It is built section by section. See Part A.
3. **Names.** Kept.
4. **Order.** The metro core (W2 = S1) is built first as a complete city. Phase 2 runs now, in parallel with vehicle M1.
5. **Rail.** The main metro line, Metro A, is **elevated**. Garrow's loop is elevated too.
