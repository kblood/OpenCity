# R7: Realistic city scale

Lane R7, 2026-12-06. Research and planning, plus step zero (a central dimension table, no behaviour change). Measured on
`origin/master` at `38dd9bc`. GTA is used only as a scale reference; nothing is copied from it. The city stays an
original Florida-like place (W0).

The playtest said three things. Buildings and shops are far too small. Because they are small, there are too many roads,
which also costs performance. And most buildings should be exterior-only, with interiors only in selected ones.

![Today's downtown next to the proposed blocks, all at one scale](../evidence/r7/r7-blocks-current-vs-real.png)

*All four panels use one scale (2.4 px/m). Panel A is the generator's real output. Panels B, C and D are the proposal.
Rebuild it with `node docs/evidence/r7/export-current.mjs c.json && python docs/evidence/r7/diagram.py c.json out.png`.*

## 0. Summary

1. **The human-scale parts are about right. The plan is compressed.** The player (1.76 m), the cars (4.1–4.8 m), the doors
   (0.9–2.4 m wide, 2.1–2.6 m tall), the window module (3.0 × 3.2 m), the motel rooms (4 × 8 m) and the 12 m kerb-to-kerb
   street are all close to real. What is too small is everything measured in plan: the blocks, the lots, the footprints
   and the shops. **So the fix is a new plan, not a uniform scale factor.** Scaling everything by N would also make the
   doors, cars and lanes wrong.
2. **Blocks are 36 m.** The road grid repeats every **48 m**. Real US blocks run from 61 m (Portland, the smallest
   well-known grid) to 100 × 200 m (Chicago) and 80 × 274 m (Manhattan). Florida suburbs hang off arterials **1.6 km**
   apart.
3. **Roads and sidewalks take 58 % of the ground** (asphalt 44 %, sidewalks 14 %). Real US counties put 17–21 % of their
   land in streets (30 % in Brooklyn). There are **≈ 434 junctions per km²**, and each one has a signal, so a car meets a
   red light every 48 m.
4. **Footprints are 3–30× too small.** A downtown building is 13.5 m wide (median, 154 m²). A suburban house is
   **45 m²** (real median 212 m²) on a **219 m²** lot (real 780 m²). The plaza "corner market" is **38 m²** (real
   convenience store 283 m²). The "Fennel Grocer" supermarket is **≈ 124 m²** (real 3,900 m², **32×**).
5. **The plan:** compress the *distance between districts* (arterials every 800 m instead of 1.6 km), never the *size of
   what stands in them*. Use a four-class street hierarchy with real cross-sections, and district blocks of
   90 × 120 m (downtown) up to 200 × 300 m (industrial). That brings the right-of-way share to 16–29 % and the junction
   density to 14–66 per km², which is **7–30× fewer junctions per km²**.
6. **Interiors are the exception.** About 10–15 % of downtown ground-floor units and the gameplay buildings (shops,
   safehouses, garages, police, hospital, one supermarket per district) are enterable. Towers, apartments and hotels get a
   lobby. Everything else is facade only: instanced modules on a trim-sheet atlas, with interior-mapped windows on
   MEDIUM and HIGH.
7. **Performance.** Fewer, larger blocks cut **CPU and instance counts** a lot: 2.5× less road and kerb length per km²,
   7–30× fewer junctions, signals and lane connectors per km². They cut **draw calls** only when tiles grow with the
   blocks. With 192 m tiles (four to a 768 m world-layout cell), the HIGH tier sees about **9 tiles instead of 24**, so
   the city-tile draws fall from about 37 to about 15.
8. **Milestone: 0.4, together with R4.** A real-scale city covers 6× today's area for the same object count. It reads as
   a city only with R4-1 (skyline) and needs R4-5 (worker tiles) beyond about 2 km². Step zero has landed now. The kit
   lanes can start in 0.4 alongside R4-1 to R4-3. The cutover is the last 0.4 lane, and it slips to 0.5 if R4-5 slips.
9. **Step zero is done.** `src/game/city/scale.js` holds `CITY_SCALE.legacy`, today's values moved out of the
   generators, and `CITY_SCALE.real`, the sourced target. `generate.js`, `expanded.js` and `lane-graph.js` read the legacy
   profile. The generated city is **bit-identical**: same SHA-256 for 3 seeds × core and expanded, and all 494 unit tests
   pass.

---

## 1. Measured today

Read from the code and from running the generator (`generateCity({ expanded: true })` plus `applySites`, seed 1704).

### 1.1 Grid, roads and blocks

| Item | Value | Where |
|---|---|---|
| Road grid pitch (road centre to road centre) | **48 m**, both axes | `GRID.pitch`, `src/game/city/generate.js` (now `scale.js`) |
| Kerb-to-kerb road width | **12 m** for every street (one lane each way, centre line 3 m off the axis, kerb parking in the outer 3 m) | `GRID.roadWidth`, `lane-graph.js`, `parking/city-slots.js` (`KERB_OFFSET`) |
| Sidewalk | 2.45 m band inside each island, kerb 0.16 m | `GRID.sidewalk`, `GRID.curb` |
| Island (block incl. sidewalks) | **36 × 36 m**; buildable 31.1 × 31.1 m | `pitch − roadWidth` |
| Plot (a quarter of an island) | 15.55 × 15.55 m (242 m²) | `generate.js` (`plot`) |
| Street grid extent | 11 × 11 road lines, 480 × 480 m = **0.23 km²**, 100 blocks (36 downtown, 64 district), 54 tiles of 96 m. The Outer Reach ring highway lies outside it | `expanded.js` |
| Road share of the ground | **asphalt 43.8 % + sidewalk 14.3 % = 58 %**; buildable 42 %; building coverage 14 % | per 48 m cell |
| Junctions | **≈ 434 per km²** (one per 48 m cell); 121 grid junctions + 4 spur nodes | lane graph |
| Lane graph | 936 lane edges, 1,226 turn connectors, 1,872 nodes | `createLaneGraph` |
| Signals | every grid junction, 41 s cycle | `src/systems/traffic/signals.js` |
| Speed limits | arterial 13.9 m/s (the two centre lines), local 8.3, feeder 11.1, turns 5, highway 28 | `lane-graph.js`, `highway.js` |
| Highway deck | 17.8 m wide, 5.4 m high | `highway.js` |
| Street props on 0.23 km² | 384 bollards, 191 bins, 165 lamps, 96 hydrants, 79 fences, 62 benches | `props/layout.js` |
| Static colliders | 1,827 building and prop boxes, 112 island surfaces, 54 compounds | `cityCollisionLayout` |
| Draws (HIGH) | about 322 per frame, of which about 37 are city-tile batches (≈ 7 per tile) | GOALS A7, A7_GRAPHICS_NOTES |

### 1.2 Buildings, lots, storeys and doors

| Item | Value | Where |
|---|---|---|
| Downtown generic building | 10.3–14.7 m wide (median 13.5 m), footprint 106–205 m² (median 154 m²), height 8–63 m (median 23 m), 4 per island | `generate.js`, `expanded.js` |
| Suburban house | **7.5 × 6 m = 45 m²**, walls 3.1–3.7 m plus a gable, on a **14.8 × 14.8 m** yard (219 m²), 4 per island | `districts.js` |
| Industrial shed | 14.3 × 20.5 m (293 m²), 5.6–8.4 m tall, 2 per island | `districts.js` |
| Dock containers | 2.8 × 2.45 × 8.8 m | `districts.js` |
| Facade window module | 3.0 m bay × 3.2 m storey; the ground floor uses the same 3.2 m | `view.js` facade shader |
| B9 gas station | 30 × 30 m lot, store **16 × 9 m = 144 m²**, 4.2 m tall, 4 pumps | GameSystems `buildings/generators.js` |
| B9 motel | 30 × 30 m lot, 12 rooms of 4 × 8 m on 2 storeys of 3.0 m | same |
| B9 parking garage | 30 × 30 m, 4 decks of 3.2 m, stalls 2.6 × 6 m | same |
| B9 safehouse, lock-ups, warehouse garage | 14 × 14 m (storey 3.2 m), 13.5 × 9 m, 16 × 15 m | same |
| B10 business lots | one plot quadrant: shell ≈ **15 × 8.3 m = 124 m²**, 3.4 m tall; gas uses two quadrants. The supermarket, pharmacy, bank and diner all get this size | `src/game/business/lots.js` |
| B10 plaza shops | market **6 × 6.3 m (38 m²)**, gun store 7.2 × 7 m (50 m²), outfitter 6 × 7 m, barber 4.8 × 7 m; sign at 3.0 m | `src/game/business/plaza.js` |
| Doors | B10 shop opening 2.2 × 2.4 m; B9 store sliding pair 2.4 × 2.6 m; staff door 1.0 × 2.2 m; motel room 0.95 × 2.12 m; house door 0.92 × 2.1 m; garage roller 5.4 × 4.2 m | `lots.js`, `generators.js`, `view.js` |
| Landmark tower (Ledger Needle) | 63 m on a ≈ 14 m plot | `landmarks.js` |

### 1.3 Reference bodies

| Item | Value |
|---|---|
| Player | capsule **1.76 m** tall, radius 0.34 m; walk 1.95 m/s, run 4.55 m/s (`player.js`) |
| Cars | 4.05–4.82 m long, 2.0–2.3 m wide over the mirrors; box truck 7.62 × 3.11 × 3.4 m (`*.vehicle.json`) |

**Reading the tables.** A 12 m local street with kerb parking is realistic. The doors, cars and storey module are
realistic. The 48 m pitch, and everything that has to fit inside a 31 m buildable square, is not.

## 2. Real-world references (US and Florida)

| Item | Real value | Today | Factor | Source |
|---|---|---|---|---|
| Travel lane | 3.0–3.6 m on urban arterials (AASHTO via FHWA); FDOT wants 3.66 m on undivided two-lane roads, 3.35 m allowed with buffered bike lanes, never over 4.27 m | one lane each way in a 6 m half-road, centre 3 m off the axis | — | [FHWA lane width](https://www.fhwa.dot.gov/planning/css/resources/lanewidth), [FDOT FDM 210](https://fdotwww.blob.core.windows.net/sitefinity/docs/default-source/roadway/fdm/2021/2021fdm210arterialscollectors.pdf) |
| Sidewalk through zone | 1.5–2.1 m residential, 2.4–3.7 m downtown, plus a 0.8–3 m frontage zone | 2.45 m everywhere | ok | [NACTO sidewalk design](https://nacto.org/publication/urban-street-design-guide/street-design-elements/sidewalks/sidewalk-design/), [PSRC](https://psrc.org/media/7877) |
| Florida arterial grid | section-line arterials every 1 mile (1,609 m), half-section collectors between; ROW ≥ 130 ft (40 m) and ≥ 80 ft (24 m) | arterial tag on one line, every street the same 12 m | — | [Miami-Dade TPO arterial grid study](https://www.miamidadetpo.org/library/archives/mdtpo-arterial-grid-analysis-study-executive-summary-2007-archived.pdf), [2007 presentation](https://www.miamidadetpo.org/library/archives/mdtpo-arterial-grid-analysis-study-presentation-2007-archived.pdf) |
| Block length | Portland 61 × 61 m (200 ft, 18 m ROW); Chicago 100 × 200 m (330 × 660 ft); Manhattan 80 × 274 m | **36 × 36 m** | 1.7–7.6× | [ULI on Portland](https://urbanland.uli.org/planning-design/northwestern-small-blocks-history-rationale-behind-urban-model?submitted=true), [Wikipedia: City block](https://en.wikipedia.org/wiki/City_block), [HERE](https://www.here.com/learn/blog/finding-the-goldilocks-of-city-blocks) |
| Street share of land | 17–21 % in 20 US urban counties (14 % Middlesex MA to 30 % Brooklyn); about 22 % of urbanised land nationally; 13–30 % in post-war city estimates | **58 %** | 2–3× too much | [Millard-Ball, JAPA](https://informahealthcare.com/doi/full/10.1080/01944363.2021.1903973), [Planetizen summary](https://www.planetizen.com/news/2021/06/113614-how-much-land-lost-wide-streets), [Wharton/Guerra et al.](https://realestate.wharton.upenn.edu/wp-content/uploads/2023/12/Urban-roadway-in-America-20231014.pdf) |
| Storey height | office 3.9 m, residential and hotel 3.1 m, mixed 3.5 m floor-to-floor | 3.2 m module | ok | CTBUH height calculator (copy at [pdfcoffee](https://pdfcoffee.com/ctbuh-tall-building-height-calculator-pdf-free.html); verify on heightcalculator.ctbuh.org) |
| Retail ground floor | 15–18 ft (4.6–5.5 m) is good practice, 20 ft (6.1 m) advocated; codes from 12 ft clear to 15 ft floor-to-floor minimum; shopfronts at least 25 ft (7.6 m) deep | 3.2–4.2 m, shops 6–8 m deep | 1.3–1.6× | [SPUR](https://www.spur.org/publications/article/2014-06-03/designing-ground-level), [ecode360 AGFU overlay](https://ecode360.com/43450732) |
| Convenience store | NACS average 3,041 sq ft (**283 m²**) in 2023; formats from < 800 sq ft kiosks to 4,000–5,000 sq ft | 38 m² (plaza), 124 m² (B10), 144 m² (B9 gas) | 2–7× | [NACS: What is a convenience store](https://www.convenience.org/Research/Convenience-Store-Fast-Facts-and-Stats/What-is-a-Convenience-Store), [Chain Store Age](https://chainstoreage.com/store-spaces/convenience-stores-getting-bigger-building-operating-costs-going-up) |
| Supermarket | FMI average 42,453 sq ft (**3,944 m²**) in 2024; older medians 47,500 sq ft (4,400 m²) | ≈ 124 m² | **32×** | [FMI supermarket facts](https://www.fmi.org/our-research/supermarket-facts), [Supermarket News](https://www.supermarketnews.com/grocery-operations/combination-superstores-are-gaining-ground-fmi) |
| Strip centre | under about 30,000 sq ft GLA (2,800 m²), 4+ tenants; shops 40–70 ft (12–21 m) deep, grocery 100–120 ft (30–37 m) deep; inline suites 1,200–1,400 sq ft | none | — | [MIT course note](https://stuff.mit.edu/afs/athena/course/4/4.293/!Phoenix/Assignment%206%20-%20Final%20Writeup/Retail%20Store%20Dimensions%20and%20Lease%20Terms.doc), [Matthews](https://www.matthews.com/market_insights/exploring-undefined-territory-strip-retail-centers) |
| House | median new single-family home 2,286 sq ft (**212 m²**) in 2023 (South 2,335) | 45 m² | 4.7× | [Census CHARS highlights](https://www.census.gov/construction/chars/highlights.html) |
| House lot | median 8,400–8,543 sq ft (**780–794 m²**), 2023–2025 | 219 m² | 3.6× | [NAHB 2024](https://www.nahb.org/blog/2024/07/share-smaller-lots-reaches-new-high), [NAHB 2026](https://www.nahb.org/blog/2026/07/median-lot-sizes-new-homes-2025) |
| Office floor plate | average 25,000–28,000 sq ft rentable (2,300–2,600 m²); core to glass 42–47 ft (12.8–14.3 m) | 154 m² | 10–17× | [ULI: Pillars of Design](https://urbanland.uli.org/office/pillars-of-design) |
| Parking | 9 × 18 ft stall (2.7 × 5.5 m), 22–26 ft (6.7–7.9 m) two-way aisle at 90° | 2.6 × 6 m stalls (B9) | ok | [U. Idaho parking layout](https://www.webpages.uidaho.edu/niatt_labmanual/chapters/parkinglotdesign/theoryandconcepts/ParkingStallLayoutConsiderations.htm), [North Salt Lake code](https://codelibrary.amlegal.com/codes/northsaltlakeut/latest/northsaltlake_ut/0-0-0-18261) |
| Doors | IBC minimum clear 32 in × 80 in (0.81 × 2.03 m); a standard leaf is 3 × 7 ft (0.91 × 2.13 m) | 0.92–1.0 × 2.1–2.2 m | ok | [Stanley Access, door specs](https://www.stanleyaccess.com/insights/standard-commercial-door-heights-widths-specs-and-requirements), [US Access Board ch. 4](https://www.access-board.gov/ada/guides/chapter-4-entrances-doors-and-gates/) |
| Freight container | ISO 668: 40 ft box 12.19 × 2.44 × 2.59 m; 20 ft box 6.06 m long | 8.8 × 2.8 × 2.45 m | wrong shape | ISO 668 (standard dimensions) |
| Warehouse | modern distribution sheds 60–120 m deep, 9–12 m clear height | 14 × 20 m, 6–8 m | 15–40× in area | common practice; not sourced here |

**GTA as a scale reference only.** Open-world city games compress the *distance between districts*. Their buildings,
lanes and doors stay near real size. W0 §A1 already sets the overall map size from published estimates. R7 takes only
this principle, and nothing of GTA's layout or content.

## 3. The plan

### 3.1 Principle

> **Compress the macro network, never the micro scale.** Arterials are 800 m apart instead of Florida's 1,609 m, and
> collectors 400 m apart. Everything a player stands next to is real size: lanes, sidewalks, blocks, lots, footprints,
> storeys, doors and parking.

All numbers below are in `CITY_SCALE.real` (`src/game/city/scale.js`). The unit test keeps them inside the sourced
ranges.

### 3.2 Street hierarchy (cross-sections, property line to property line)

| Class | Strips | ROW | Kerb to kerb | Lanes | Speed | Junction control | Where |
|---|---|---|---|---|---|---|---|
| **Arterial** | walk 3.0, verge 1.5, bike 1.5, 2 × 3.35, median 4.9, 2 × 3.35, bike, verge, walk | **30.3 m** (a 3 + 3 lane variant is about 37 m, inside Miami-Dade's 40 m) | 24.3 m | 2 + 2 | 17.9 m/s (40 mph) | signals; median openings only at collectors | every 800 m; the BRT and bus corridors (W0 §5.3) |
| **Downtown street** | walk 3.7, parking 2.4, 2 × 3.35, parking, walk | **18.9 m** (Portland's ROW is 18.3 m) | 11.5 m | 1 + 1 | 11.2 m/s (25 mph) | signals at downtown junctions | the downtown and midrise grid |
| **Collector** | walk 2.4, verge 1.2, parking 2.4, 3.35, centre turn lane 3.05, 3.35, parking, verge, walk | **21.8 m** (Miami-Dade half-section ≥ 24.4 m) | 14.6 m | 1 + 1 + turn | 13.4 m/s (30 mph) | signals where it meets an arterial, otherwise all-way stop | every 400 m; industrial and corridor blocks |
| **Local** | walk 1.5, verge 1.8, 2 × 3.05, parking 2.1, verge, walk | **14.8 m** (50 ft) | 8.2 m | 1 + 1 | 11.2 m/s | stop or yield signs, no signals | suburb streets, cul-de-sacs |
| **Alley** | one 6.1 m lane | 6.1 m | — | shared | 6.7 m/s | none | behind midrise blocks; service, chases |
| Highway | unchanged (Outer Reach deck 17.8 m; W0 spine 3 + 3 at 3.66 m) | — | — | 2+2 or 3+3 | 28 m/s | ramps | — |

### 3.3 Districts

| District (W0 name) | Block face (inside ROW) | Bounding street | Lots | Buildings | ROW share | Junctions / km² |
|---|---|---|---|---|---|---|
| **Downtown** (Ledger Heights) | **90 × 120 m** | downtown street | 2 rows × 4 lots of 30 × 45 m | towers on paired lots: 2,300–2,600 m² floor plate, core to glass 12.8–14.3 m, 6–40 storeys at 3.9 m over a 5.5 m lobby; midrise 4–8 storeys; podium retail 5.0 m ground floor | **29 %** | **66** |
| **Midrise** (Vesper Row) | 80 × 160 m with a 6.1 m alley | downtown street | 20–30 m frontage, 37 m deep | apartment blocks 18–20 m deep (double-loaded), 4–8 storeys of 3.1–3.5 m over 5.0 m retail | 28 % | 57 |
| **Arterial corridor** (strip) | 120 × 250 m, 60–120 m frontage depth | arterial + collector | pads of 40 × 55 m (fast food), 50 × 45 m (gas) | strip centre: inline bays 7.5 × 21 m, anchor supermarket ≈ 64 × 62 m (4,000 m²), a parking field of 18.3 m double-loaded modules in front | 22 % | 26 |
| **Suburb** (Alderbank) | 75 × 230 m | local | 21 × 37.5 m (790 m²) | single-storey house 210 m² incl. a two-car garage, 7.5 m front setback, pool in a third of yards | 22 % | 45 |
| **Industrial** (Cinderworks) | 200 × 300 m | collector | 1–4 parcels per block | warehouses 60–120 × 100–200 m, 9.75 m clear, truck courts 40 m; ISO containers in the yards | 16 % | 14 |
| Park, docks | follow the authored W0 shapes | — | — | — | — | — |

Today: **58 % ROW, ≈ 434 junctions/km²** everywhere.

**A real-scale core for 0.4.** An area of about **1.2 × 1.2 km**: 4 × 4 downtown blocks, one arterial corridor with a
strip centre, about 0.5 km² of suburb, and the industrial and dock edge. That is about 6× today's 0.23 km² street grid
with a similar object count: about 130 downtown buildings (134 today), about 480 cheap houses (48 today), and about
70 junctions (125 today). It is a quarter of W0's S1 Metro Core.

### 3.4 Which buildings are enterable

| Tier | What | Examples | Cost |
|---|---|---|---|
| **A · full interior** (B9 shells: cells, portals, doors, staff spots) | Everything with a gameplay verb | B10 business types with a counter (convenience/gas, gun store, clothing, barber, pharmacy, diner, fast food, bar, pawn, liquor, bank lobby), one supermarket per district, safehouses and garages, the motel room, the parking garage (drive-in), police station lobby and cells, hospital ER, mission set pieces | per-tile detail batches exist only where sites are (B9 plan); interiors load by distance (the `detailRadius` per tier) |
| **B · lobby only** | Tall buildings you can step into | office towers, hotels, apartment blocks, the mall entrance: a 6–10 m deep lobby behind the doors, the rest sealed; roofs reached by ladder or helicopter only where a mission needs it | one cell per building |
| **C · exterior only** (the default) | Everything else | most offices and apartments, houses, warehouses, inline shops without a function | facade modules and interior-mapped windows; doors are trim, not doors |

Target: about **10–15 % of downtown ground-floor units** are Tier A, one or two per block face. That keeps W0 §A4's
≥ 40 interactive sites per km² downtown. In suburbs, a few safehouse or mission houses are Tier A. The `enterable` tier
is a field on the lot descriptor, so a mission can promote a building.

### 3.5 Exterior detail without interiors (and without draws)

1. **Facade grammar as instanced modules.** Each facade is split into ground-floor bays (storefront, lobby, blank,
   garage, loading) and upper bays (window, balcony, spandrel), plus cornice and parapet trims. The bay widths and storey
   heights come from `CITY_SCALE.real.storey`. Today's facade batch is already one instanced plane per wall with a
   repeating 3.0 × 3.2 m window tile. It gains per-instance attributes (style row, storey height, ground-floor height,
   bay width) and reads a **trim-sheet atlas** (one 2048² KTX2 sheet once R4-3 lands). Same batch, **0 extra draws**.
2. **Interior mapping** (van Dongen 2008) in the same facade shader on MEDIUM and HIGH. It fakes a room behind each
   pane by ray-casting the room's walls, floor and ceiling in the fragment shader, from a small set of room cards in the
   atlas. LOW and MINIMAL keep today's flat lit or unlit panes. The cost is ALU on glass pixels only, with no geometry.
   Sources: [80.lv on interior mapping](https://80.lv/articles/interior-mapping-rendering-real-rooms-without-geometry),
   [UDK Interior Mapping gem](https://docs.unrealengine.com/udk/Three/DevelopmentKitGemsInteriorMapping.html).
3. **Shop windows of closed units.** An interior-mapped "shop" room card (shelves, a counter) plus the existing instanced
   sign and awning batches. From the sidewalk a Tier C shop looks like a shop.
4. **Relief near the camera only.** Sills, cornices, balconies and AC units are instanced trims inside today's facade
   radius (`QUALITY.facade` 55 / 106 m on MEDIUM and HIGH) and dropped beyond it. This is the existing LOD switch.
5. **Far field** is R4-1: merged massing per 768 m cell with the same window shader and night lights.

### 3.6 Effect on draws, roads and CPU

Per km² of district, today against proposed:

| Measure | Today | Downtown | Suburb | Industrial | Why it matters |
|---|---|---|---|---|---|
| Street centre line, km per km² | 41.7 | 16.4 | 15.2 | 7.6 | markings, kerbs, lamps, bollards, lane edges |
| Kerb length, km per km² | 62.5 | 27.8 | 27.7 | 14.0 | street props (≈ 4,600 per km² today), sidewalk graph, parking runs |
| Junctions per km² | 434 | 66 | 45 | 14 | signals, crosswalk stripes, turn connectors (≈ 10 per junction), path solving |
| Right-of-way share | 58 % | 29 % | 22 % | 16 % | more ground for buildings |

- **Draw calls** do not depend on how many blocks a tile holds. Each 96 m tile draws about 7 batches (masses and
  sidewalks, markings, canopies, gables, ponds, facades, roofs), whatever is in it. Fewer blocks alone save almost no
  draws. **The draw saving comes from growing the tile with the block.** Tiles within the tier radius of the camera
  (`(πr² + 4rs + s²)/s²`):

  | Tile | MINIMAL 56 m | LOW 88 m | MEDIUM 135 m | HIGH 205 m |
  |---|---|---|---|---|
  | 96 m (today) | 4.4 | 7.3 | 12.8 | 23.9 |
  | **192 m** (proposed) | 2.4 | 3.5 | 5.4 | 8.9 |

  With about 7 batches per tile, HIGH city-tile draws fall from **≈ 37 to ≈ 15**, and MEDIUM from about 25 to about 12.
  That is ≈ 0.4 ms of submission at 18 µs per draw (R4). B9's per-site detail, lit and sign batches are per tile too, so
  they fall the same way. R4-1's far field then adds back ≤ 18 on HIGH. Net, **HIGH stays near or below today's 322
  draws** while showing a horizon. A 192 m tile is four kit tiles and a quarter of a 768 m cell, so the world-layout
  grid takes it as is.
- **Road mesh.** The asphalt is already one ground plane per city (`view.js`). The "road mesh" cost is the per-block
  markings and kerb props. Instances per km² fall about 2.3× for kerb props and about 4× for markings, which are
  dominated by crosswalks at junctions.
- **CPU.** About 7× fewer junctions per km² downtown means fewer signal phases, fewer turn connectors for traffic path
  solving, and fewer sidewalk-graph crossings for walkers. Over the 1.2 km² core the totals stay close to today's (about
  70 junctions against 125), while the area grows 6×. That is the point: the frame cost belongs to what is near the
  player, not to the map. Cars also stop for a red light every 110–250 m instead of every 48 m.
- **Larger footprints, fewer objects.** About 600 downtown buildings per km² at real scale, against about 1,700 per km²
  today. Exterior-only buildings are one collider box each, so the colliders over the 1.2 km² core stay near today's
  1,827. Most new boxes are Tier A shells.

## 4. Migration impact

W0 §1 and §8 say "the legacy city keeps its exact coordinates". **R7 reverses that decision, and the user has to approve
it.** The recommendation: rebuild the legacy core at real scale under the same names and content ids (Ledger Heights,
the plaza, the Needle, Wren Corner Market and so on), add a relocation table keyed by content id for saves and missions
(W0 §A10's world stamp), and keep `?world=legacy` as a frozen test fixture until 0.5.

| System | What depends on the scale today | Change | Lane |
|---|---|---|---|
| **Traffic and lanes** | one lane each way, `laneOffset = roadWidth/4`, a signal at every junction, the "arterial" picked as the centre line | multi-lane edges from the cross-section, lane choice at junctions (no mid-block lane changes at first), a control kind per junction (signal, all-way stop, yield), speeds per class | R7-2 |
| **Parking (T2)** | `KERB_OFFSET` 1.55 and `JUNCTION_MARGIN` assume a 3 m lane centre and a 6 m half-road; slots on every lane edge; driveway mouths of 48 m blocks | kerb runs from the cross-section's parking strip only (downtown, collector, one side of locals); lot parking fields come from the strip-centre and garage descriptors | R7-2, R7-7a |
| **Transit (T1)** | `opencity.transit.json` holds literal stop coordinates (±88.8, ±72 …) on the 48 m grid; the M1 deck was checked against the B9 lots | routes from the W0 §5.3 corridors on arterials, stops every 300–400 m, generated from the lane graph; the elevated deck re-checked for clearance | R7-7a |
| **B9 sites** | `SITES` by legacy `[row, column]` plus offsets; 30 × 30 m lots | sites become slot requests (archetype, district, frontage class) that the generator resolves; real-size archetypes from R7-3 | R7-3, R7-6 |
| **B10 shops** | `LOT_PLAN` by block quadrants; plaza units at offsets from the plaza centre (`economyLocations`); the C16 fitting rooms are shop-local | units become podium bays (5.0 m ground floor, 7.5–9 m bays, 15–21 m deep) and strip-centre bays; economy locations keyed by unit id, not plaza offsets; the fitting rooms keep their shop-local frames | R7-6 |
| **Water (C15)** | canal, pond, lido and fen placed by block columns and `pitch` (`water/layout.js`); `islandPieces` cut 36 m islands | placed from W0's authored water bodies via world-layout; the quay and canal walls follow block faces | R7-7b |
| **Police and wanted** | sight range 44 m, air 58 m, escape and search radii tuned to 48 m blocks (many corners); stations at legacy points | longer blocks mean longer sightlines: re-tune the escape ranges by district, add alleys for breaking line of sight, base dispatch ETA on road distance | R7-7b |
| **Walker navmesh** | the sidewalk graph is derived from the lane graph with a `(roadWidth + sidewalk)/2` offset | the offset comes from each class's cross-section; mid-block crossings on long blocks; plaza and park paths authored | R7-2 |
| **Minimap** | `navigation/map.js` draws islands as `pitch − roadWidth` squares | draw road polylines by class and building footprints from tile data; W0 §A9's per-cell cached canvas | R7-7b |
| **Animals, sound, props** | zones are island and sidewalk rectangles from `pitch` | zones from the block polygons and the cross-section strips | R7-7b |
| **Missions, races, C7, emergency** | literal coordinates and hospital spawns from sidewalk spawns | POI ids and named anchors; the relocation table maps old ids to new places | R7-8, R7-9 |
| **World adapter (W0 Phase 2)** | `WORLD_GRID` tile 96, anchor −48, legacy tile = kit tile | real world on 192 m tiles (anchor still a cell corner: (−432 + 48) / 192 = −2); sections and seeds unchanged | R7-5 |
| **Tests and smokes** | 8 unit-test files read `pitch` or `GRID`; 38 of 112 scripts place things at literal positions (teleports, `at: [...]`); the 300 s city loop drives fixed routes | named anchors (`city.anchors['plaza-market']`) that resolve in both worlds; legacy kept as the fixture world; farm smokes run on both until the cutover | R7-8 |
| **R4 streaming (0.4)** | everything is generated at boot and the far field ends in fog at 56–205 m | a 6× larger area needs the R4-1 skyline to read as a city, and R4-5 worker tiles beyond about 2 km² | R4-1, R4-5 |

## 5. Milestone

**0.4, together with R4.** The reasons:

- Without R4-1 a real-scale city looks *smaller*. The 205 m fog on HIGH covers fewer than two downtown blocks, and the
  towers that make it read as a city vanish into it.
- A bigger area means more boot generation. Today every tile is built at boot. About 1.5 km² is fine. Beyond about
  2 km², R4-5 (worker tiles) is required.
- The cutover touches traffic, parking, transit, water, police, the map, the shops and every smoke. That is a milestone
  of its own, not a fix.

**How it fits.**
- Step zero is behaviour-neutral, so it is on master now, which is 0.3.
- In 0.4 the kit lanes (R7-1, R7-3, R7-8) start in wave 1 next to R4-1, R4-2 and R4-3.
- The real world is built behind `?world=real`.
- The flip to default (R7-9) is the last 0.4 lane, after R4-1 and R4-5. If R4-5 slips, 0.4 ships real scale behind the
  flag and the flip moves to 0.5.

## 6. Lane split

One agent per lane, each in its own worktree, branched from the 0.4 branch. Models follow the lane roles: Sol or Sonnet
for code, Luna or Haiku for tests, Opus at high or xhigh effort for the facade shader. Times are wall-clock agent days.

| Lane | Scope | Depends on | Model | Time |
|---|---|---|---|---|
| **R7-0** ✅ | `CITY_SCALE` table; generators read `legacy`; `real` profile with sourced ranges; this report | — | — | done |
| **R7-1** Streets and blocks kit | GameSystems `world-layout`: `streets.js` (cross-section → ROW, kerb lines, lane centre lines, sidewalk bands) and `blocks.js` (subdivide a district polygon into blocks and lots by profile). Pure, seeded per tile, tests. The generic half of `REAL_SCALE` moves upstream (standalone-systems rule); OpenCity keeps the game profile | R7-0 | Sol / Sonnet | 2 |
| **R7-2** Multi-lane graph and junctions | lanes per direction from the cross-section, lane choice at junctions, signal, stop and yield kinds, speeds per class; parking kerb runs and the sidewalk-graph offset from the cross-section. First run on `legacy`: same graph, same tests | R7-1 | Sol | 3 |
| **R7-3** Real-size archetypes | GameSystems `buildings`: resize the gas station (50 × 45 m lot, 280 m² store), motel (60 × 45 m), parking garage (36.6 m modules). New families: tower (podium + shaft, Tier B lobby), apartment block, strip centre (inline bays and an anchor), supermarket (Tier A), house (210 m², garage, pool), warehouse. Storeys and doors from the table; an `enterable` tier on every descriptor | R7-0 (parallel with R7-1) | Sonnet | 3–4 |
| **R7-4** Facade renderer | trim-sheet atlas, per-instance facade parameters on the existing batch, interior-mapped windows on MEDIUM and HIGH, shop-window cards; 0 extra draws; four tiers. Works on legacy masses first | R7-3 (facade spec); R4-3 for KTX2 | **Opus, high/xhigh** | 3–4 |
| **R7-5** Real-scale core | `?world=real`: arterial frame from W0 S1, district blocks from R7-1, buildings from R7-3, 192 m tiles in the tile stream, physics and the world adapter; about 1.2 × 1.2 km | R7-1, R7-2, R7-3; R4-1 to look right | Sol (ultracode candidate: splits per district) | 4–6 |
| **R7-6** Businesses and sites | B9 `SITES` and B10 `LOT_PLAN` become slot requests resolved by R7-5; economy locations by unit id; plaza shops become podium units on a real plaza; C16 fitting rooms re-anchored | R7-5 | Sonnet | 2 |
| **R7-7a** Movement systems | T1 routes and stops from the lane graph; T2 slot sources (kerb strips, lot fields, driveways); traffic spawns and densities per class | R7-5 | Sonnet | 2–3 |
| **R7-7b** World systems | C15 water from W0 bodies; police (stations, ranges, alleys); minimap from polylines; animals, sound and prop zones; emergency spawns | R7-5 | Sonnet | 3 |
| **R7-8** Anchors and fixtures | `city.anchors` named points in both worlds; 38 smokes and the city loop moved from literal positions to anchors; `?world=legacy` frozen as the fixture; farm gate runs both worlds | R7-0 (starts in wave 1 on legacy) | Luna / Haiku | 2–3 |
| **R7-9** Cutover | default `?world=real`; save world stamp and relocation table; verify as the player (real input, chase-cam screenshots on all four tiers); A/B perf against legacy on the farm; GOALS and milestone list | all R7 lanes; R4-1, R4-5 | Sol + Luna | 2 |

**Waves.** (1) R7-1, R7-3 and R7-8, beside R4-1, R4-2 and R4-3. (2) R7-2 and R7-4. (3) R7-5, beside R4-5. (4) R7-6,
R7-7a and R7-7b. (5) R7-9. With 3–4 lanes in parallel that is about **2–3 weeks wall-clock** for R7, overlapping R4.

## 7. Step zero (this commit)

- **New:** `src/game/city/scale.js` exports `CITY_SCALE = { legacy, real }`, `LEGACY_SCALE`, `REAL_SCALE`,
  `rightOfWay()` and `kerbToKerb()`. Both profiles are deep-frozen. The cross-sections are lists of strips, so ROW is
  computed rather than typed.
- **Generators read `legacy`:**
  - `generate.js`: `GRID` (still exported under that name) and the downtown footprint and height ranges;
  - `expanded.js`: the district rings and the downtown height boost;
  - `lane-graph.js`: the lane centre share and the four speed limits.
- **No behaviour change.** SHA-256 of the generated city plus its collision layout is identical before and after for
  seeds 1704, 7 and 99, core and expanded. The full unit suite passes (494 of 494), including the new
  `tests/city-scale.test.js`. The test pins the legacy values and keeps `real` inside the sourced ranges.
- **Not read yet:** `REAL_SCALE`. R7-1 is its first reader.
- **Evidence:** the diagram, `docs/evidence/r7/export-current.mjs` and `docs/evidence/r7/diagram.py`.

## 8. Risks

| Risk | Mitigation |
|---|---|
| ~~The user may want to keep W0's "legacy keeps its coordinates"~~ | **Decided 2026-12-06: the user chose R7.** The core is rebuilt at real scale under the same names, with a relocation table for old saves. This replaces W0's "legacy keeps its coordinates" rule |
| The city reads smaller and emptier before R4-1 lands | R7-5 gated on R4-1 for anything player-facing; the flag stays off by default |
| Boot time and memory grow with area | Cap the core at about 1.5 km² until R4-5; 192 m tiles are sliced into the existing 96 m sub-batches for uploads |
| Multi-lane traffic is new AI behaviour (lane choice, merges) | Lane choice only at junctions at first; R7-2 runs on the legacy graph first (identical output) before any real-scale use |
| Walking takes longer (a 230 m suburb block is 2 minutes at walk speed); mission timers and C7 activities were tuned on 48 m blocks | Buses every 300–400 m, mid-block paths, parked cars, re-timed missions in R7-9 |
| Chases change: longer blocks mean longer sightlines and fewer corners | Alleys behind midrise blocks, re-tuned wanted ranges (R7-7b) |
| C15's water was just tuned to the 48 m blocks | Re-place from W0's authored bodies; keep the bed, wall and climb code |
| Interior mapping costs GPU on HIGH at high resolution | MEDIUM and HIGH only, on glass pixels only; A/B on the farm with a budget of ≤ 0.5 ms GPU |
| Larger tiles cull more coarsely (more off-screen instances drawn) | GPU vertex cost is small next to submission; R7-5 measures both |
| The estimates here are paper numbers | R7-5 and R7-9 measure draws, p95 and heap on the farm against legacy |
| Shared trees with other lanes' staging | This lane committed from a detached worktree on `origin/master`, staging only its own files |

## Sources

Roads and blocks: [FHWA lane width](https://www.fhwa.dot.gov/planning/css/resources/lanewidth) ·
[FDOT FDM 210 (2021)](https://fdotwww.blob.core.windows.net/sitefinity/docs/default-source/roadway/fdm/2021/2021fdm210arterialscollectors.pdf) ·
[Miami-Dade TPO arterial grid, executive summary 2007](https://www.miamidadetpo.org/library/archives/mdtpo-arterial-grid-analysis-study-executive-summary-2007-archived.pdf) and
[presentation 2007](https://www.miamidadetpo.org/library/archives/mdtpo-arterial-grid-analysis-study-presentation-2007-archived.pdf) ·
[NACTO sidewalk design](https://nacto.org/publication/urban-street-design-guide/street-design-elements/sidewalks/sidewalk-design/) ·
[PSRC sidewalk widths](https://psrc.org/media/7877) ·
[ULI, Portland small blocks](https://urbanland.uli.org/planning-design/northwestern-small-blocks-history-rationale-behind-urban-model?submitted=true) ·
[Wikipedia: City block](https://en.wikipedia.org/wiki/City_block) ·
[HERE, block sizes](https://www.here.com/learn/blog/finding-the-goldilocks-of-city-blocks) ·
[Millard-Ball, "The width and value of residential streets", JAPA](https://informahealthcare.com/doi/full/10.1080/01944363.2021.1903973) ·
[Planetizen summary](https://www.planetizen.com/news/2021/06/113614-how-much-land-lost-wide-streets) ·
[Guerra et al., urban roadway in America](https://realestate.wharton.upenn.edu/wp-content/uploads/2023/12/Urban-roadway-in-America-20231014.pdf).

Buildings: [CTBUH height calculator (third-party copy)](https://pdfcoffee.com/ctbuh-tall-building-height-calculator-pdf-free.html) ·
[SPUR, designing the ground level](https://www.spur.org/publications/article/2014-06-03/designing-ground-level) ·
[Active ground floor overlay example](https://ecode360.com/43450732) ·
[NACS, what is a convenience store](https://www.convenience.org/Research/Convenience-Store-Fast-Facts-and-Stats/What-is-a-Convenience-Store) ·
[Chain Store Age, c-store size](https://chainstoreage.com/store-spaces/convenience-stores-getting-bigger-building-operating-costs-going-up) ·
[FMI supermarket facts](https://www.fmi.org/our-research/supermarket-facts) ·
[Supermarket News, store size](https://www.supermarketnews.com/grocery-operations/combination-superstores-are-gaining-ground-fmi) ·
[MIT, retail store dimensions](https://stuff.mit.edu/afs/athena/course/4/4.293/!Phoenix/Assignment%206%20-%20Final%20Writeup/Retail%20Store%20Dimensions%20and%20Lease%20Terms.doc) ·
[Matthews, strip centres](https://www.matthews.com/market_insights/exploring-undefined-territory-strip-retail-centers) ·
[Census, characteristics of new housing](https://www.census.gov/construction/chars/highlights.html) ·
[NAHB lot sizes 2024](https://www.nahb.org/blog/2024/07/share-smaller-lots-reaches-new-high) and
[2025](https://www.nahb.org/blog/2026/07/median-lot-sizes-new-homes-2025) ·
[ULI, office design](https://urbanland.uli.org/office/pillars-of-design) ·
[University of Idaho, parking stall layout](https://www.webpages.uidaho.edu/niatt_labmanual/chapters/parkinglotdesign/theoryandconcepts/ParkingStallLayoutConsiderations.htm) ·
[North Salt Lake parking code](https://codelibrary.amlegal.com/codes/northsaltlakeut/latest/northsaltlake_ut/0-0-0-18261) ·
[Stanley Access, commercial door specs](https://www.stanleyaccess.com/insights/standard-commercial-door-heights-widths-specs-and-requirements) ·
[US Access Board, entrances and doors](https://www.access-board.gov/ada/guides/chapter-4-entrances-doors-and-gates/) ·
ISO 668 (freight container dimensions).

Rendering: [80.lv, interior mapping](https://80.lv/articles/interior-mapping-rendering-real-rooms-without-geometry) ·
[UDK, interior mapping](https://docs.unrealengine.com/udk/Three/DevelopmentKitGemsInteriorMapping.html).

Caveats: the CTBUH figures come from a third-party copy of the calculator, so verify them on the official site. The
warehouse range is common practice and has no source here. The draw and CPU effects in §3.6 are estimates that R7-5
measures.
