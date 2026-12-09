# Look target and blind review rubric: building facades (OpenCity R7-4)

## Look target (written before any renderer change)

A contemporary Florida-style US city photographed at street level, not a stylised or low-poly one. At a glance a
player should read every wall as a real material and every window as glass with a room behind it.

- **Walls.** Sun-bleached painted stucco with a faint trowel texture. Board-formed and precast concrete with panel joints
  and tie holes. Running-bond brick with mortar lines. CMU block on sheds. Ribbed metal cladding on industrial units.
  Fibre-cement siding on houses. Every material shows a little weathering: rain streaks under sills, darker grime at the
  base, slight sun fading. No two neighbouring buildings look identical, and no texture visibly repeats.
- **Window grid.** It follows real storeys (3.0–3.3 m residential, 3.6–4.2 m office, 4.5–6 m ground-floor retail). Bays
  are 1.2–1.8 m windows on 3–4.5 m centres, with frames, mullions, sills and heads. No half windows are cut by a
  building edge, and no window grid floats off its storey.
- **Glass by day.** Dark, slightly blue-green glass that reflects the sky, stronger at grazing angles. Behind it, rooms
  are visible: a back wall, a ceiling, furniture and light fittings, which shift with parallax as the camera moves. Some
  windows have blinds or curtains half drawn.
- **Glass at night.** An irregular mix of lit and dark rooms, roughly 25–45 % lit, with warm and cool variation. Lit
  rooms show their interiors, not a flat glowing square. Towers keep some lit office floors. Nothing reads as a
  checkerboard or as noise.
- **Street level.** Retail bays have tall shop windows that show shop interiors (shelves, counters, a café), with
  storefront frames, awnings or canopies and doors. Garages and warehouses have roll-up doors.
- **Roofs and edges.** Parapets and cornices cap the walls. Roof membranes are light grey or white.
- **Distance.** Window rows stay visible and stable (no shimmer or moiré) out to the tier's draw distance. The overview
  reads as a dense real city, not a field of coloured boxes.
- **Tiers.** HIGH and MEDIUM add parallax interiors and normal detail. LOW and MINIMAL show the same buildings, colours and
  window layout from a cheaper baked look: flat room pictures behind the glass and no parallax. They must not fall back
  to plain boxes.

## Rubric for the blind reviewer

You are reviewing rendered screenshots of a game city set in a Florida-style US city. You have not seen the code and
must judge only from the pictures. This review is about building exteriors only: walls, windows, glass, shop fronts,
roofs and edges. Do not penalise cars, people, trees, roads, sky or lighting unless they hide the buildings.

Files are 1600x900 PNGs named `<camera>-<tier>-<day|night>.png`:

- `camera`:
  - downtown-street: sidewalk, eye height, looking down a street;
  - downtown-detail: about 6–7 m from a tower wall, looking up;
  - downtown-corner: across the road, two storeys up;
  - downtown-overview: 45 m up;
  - suburb-street;
  - industrial;
  - motel;
  - parking-garage.
- Archetype lab shots are named `<archetype>-<street|detail|overview>-<tier>-<day|night>.png`.
- `tier` is high, medium, low or minimal (the four graphics settings). LOW and MINIMAL draw a shorter distance, and the
  fog that hides distant buildings is expected.
- `day` is 14:00 and `night` is about 21:30–22:00.

Score each item from 1 to 5:

- 5: reads as the real thing;
- 4: good, with minor nits;
- 3: noticeable problems;
- 2: wrong in a way a player would notice at once;
- 1: toy, flat or broken.

1. **MATERIALS:** walls read as real materials (stucco, concrete, brick, block, metal, siding) at street distance, with
   visible surface texture and joints, not flat colour or plastic.
2. **WINDOW SCALE AND RHYTHM:** windows sit on believable storeys at believable sizes, with frames, mullions and sills.
   The grid fits each wall: no cut-off half windows, no windows stretched across corners, no floating grids.
3. **GLASS AND INTERIORS (DAY):** windows read as glass with depth (sky reflection, rooms behind), not painted-on
   rectangles. Windows vary: blinds or curtains, different rooms.
4. **NIGHT WINDOWS:** the lit and dark pattern is plausible and varied, lit windows show interiors, and nothing reads as
   checkerboard, noise or uniform glow.
5. **STREET LEVEL:** ground floors read as what they are (shop windows with visible shop interiors, entrances, awnings,
   roll-up doors on industrial units), not as copies of the upper floors.
6. **WEAR AND VARIATION:** subtle weathering (grime, streaks, fading). Buildings differ from their neighbours, and no
   texture tiling or repetition is visible.
7. **DISTANCE STABILITY:** no shimmering, moiré, swimming or crawling patterns. Detail holds up at mid and far distance,
   and the overview reads as a real city.
8. **TIER CONSISTENCY:** LOW and MINIMAL show the same buildings, colours and window layout as HIGH. Cheaper is fine, but
   they must not look crude, blank or like a different city.
9. **OVERALL REALISM:** at a glance, the exteriors would pass in a modern realistic open-world game.

Output:

- A table of the nine scores, one per item. Score each item over all pictures, and name the worst picture for it.
- For every item that scored below 4, one line saying exactly what is wrong and in which file.
- The three worst problems overall.

Be strict. Do not give a 4 or a 5 out of politeness, and do not mention code.

Pass bar: every item ≥ 4.
