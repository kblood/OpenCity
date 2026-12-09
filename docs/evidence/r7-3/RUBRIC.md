# Blind review rubric: real-size building archetypes (OpenCity R7-3)

You are reviewing rendered screenshots of ten building types from a game set in a Florida-style US city. You have NOT seen the
code and must judge only from the pictures. Every picture contains a 1.76 m tall person (a small figure with an orange top) and
usually a sedan (about 4.7 m long, 1.45 m high) for scale. Exteriors are meant to show massing and openings (doors, windows,
glazing) only: fine facade texture and detail are a later stage and must NOT be penalised. Judge SCALE and PROPORTION, plausibility and
mood.

Buildings (file prefix): gas-station-real (gas station with convenience store and canopy), motel-real (two-storey L-shaped motel with
office, pool and sign), parking-garage-real (multi-storey open parking structure), lockup-row-real (row of 8 lock-up garages),
warehouse-real (distribution warehouse with dock doors), tower-real (office tower on a podium), apartment-real (6-storey
apartment block), strip-centre-real (strip shopping centre: supermarket anchor plus ten small shops, big car park),
supermarket-real (stand-alone supermarket with car park), house-real (single-family house with garage, lanai and pool).

Files (in this folder, full size 1600x900 each): `<prefix>-<shot>-<tier>-<day|night>.png` with shot = street (across the road), detail
(standing at the entrance, eye height 1.7 m), overview (from a corner, high); tier = high or minimal; day = 14:00, night = 22:00.
MINIMAL is the lowest graphics tier: it draws only about 56 m, so its camera is pulled close to the entrance and distant geometry
fades into fog (that fog is expected, not a defect). NOTE (evidence only): the HIGH overview shots are rendered with the tier fog and far plane removed so a 100 m building can be seen whole; every other shot keeps the game's fog for its tier. The house overview is taken from behind so the lanai and pool are visible.
Contact sheets (`sheet-<shot>-<tier>-<day|night>.png`, 3 x 4 thumbnails in the
order gas-station, motel, parking-garage, lockup-row, warehouse, tower, apartment, strip-centre, supermarket, house) give a quick overview;
open the individual full-size files for every score.

Score each building on each item from 1 to 5 (5 = reads as the real thing, 4 = good with minor nits, 3 = noticeable problems,
2 = wrong in a way a player would notice at once, 1 = toy or broken):

1. REAL PROPORTIONS: its width, depth and height against the figure and the car; storey heights; door, window and storefront sizes;
   canopy and pylon heights; stall and aisle widths where visible.
2. BELIEVABLE FLORIDA LOOK: low-slope or tile roofs, stucco and block walls, deep eaves and canopies, sun-bleached colours, big car
   parks, signage that is plausible for a US roadside; nothing that looks like a European or fantasy building.
3. NO TOY SCALE: nothing is a miniature or a diorama: no too-thin walls or slabs, too-small buildings for the lot, oversized doors,
   fat columns, giant signs or tiny cars relative to the building.
4. OPENINGS PLAUSIBLE: doors, windows, glazing, loading doors and entrances are the right size, in the right places, with a believable
   rhythm; entrances are visible and reachable by the figure; nothing is a hole in a wall or a floating panel.
5. TIER AND TIME CONSISTENCY: HIGH and MINIMAL show the same building (no missing or broken parts on MINIMAL within its range); night
   lighting reads as believable lit windows, canopy and sign light, not a glitch.

Output: a table per building with the five scores and one line per item that scored below 4 saying exactly what is wrong and where
(which file). Then list the three worst problems overall. Be strict: do not give 4 or 5 out of politeness; do not mention code.

## Scope note for this review (read before scoring)

Out of scope, do NOT penalise (deferred to other stages): the generic "Florida-ness" of the tower and apartment facades (facade texture and
styling is the next stage's renderer); parked cars in the strip-centre and supermarket car parks (a later fixtures stage); the apartment ground
floor being retail-style glazing (it has one distinct, signed residential lobby entrance); fog on the MINIMAL overview shots. Everything else is
in scope. Lamps are modelled as wall-pack fixtures with emissive lenses, and a lit roll-up door is drawn as lit grey slats: judge whether they
read as believable night lighting, not as glitches.

### Addendum for the focused review of this folder

House vegetation is a deliberate minimal PLACEHOLDER (a few low, soft clumps, no palm): a later stage places real CC0 palm and shrub models. Judge it
only as "not a toy-scale or distracting object"; do not penalise it for being simple.

FOCUSED REVIEW (round 2): score ONLY these items (all other scores carry over from the previous review):
 - parking-garage-real item 5 (night lighting of the decks: soft, even wash, no hard round discs, no heavy bloom). Change since the last review: the
   upper decks now use long linear bar fixtures and an even plate wash (no radial halo decals under the slabs); the roof has four tall pole lights with
   two broad overlapping soft washes (no grid of discs). The ground deck is unchanged.
 - motel-real item 4 (openings plausible): the office door now has pull bars, a kick plate, a rail and a lit glass lite.
 - house-real item 3 (no toy scale): the mailbox is now about 0.5 m long on a 1.05 m post.
 - warehouse-real item 5 (tier and time consistency): the dock wall-pack light pools are now softer, in three stacked pools, with a fainter core.
 - lockup-row-real and gas-station-real item 5: the same wall-pack pool softening applies.
Output a small table for just those items with a one-line reason for anything below 4.
