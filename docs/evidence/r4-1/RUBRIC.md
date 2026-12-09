# Look target and blind review rubric: skyline and far field (OpenCity R4-1)

## Look target

A contemporary Florida-style US coastal city seen the way a player sees it from a street, a quay or a roof. The city
does not end in a fog wall a few hundred metres out. It carries on to the horizon: more city, suburbs, low hills and open
sea, fading into a real atmosphere.

- **Massing.** Past the playable streets the skyline goes on with buildings of the right size and spacing: a tower
  cluster downtown, mid-rise blocks, low suburbs with pitched roofs, industrial sheds. They have real proportions and
  varied heights. They are not a field of grey boxes.
- **Materials at a distance.** Distant walls keep their colour and material: stucco, brick, concrete, glass. Window rows
  still read on towers by day.
- **Night.** Windows are lit across the skyline in an irregular warm and cool mix, not a checkerboard. Street lights
  trace the road grid out to the horizon. Nothing flickers or swims.
- **Atmosphere.** Aerial perspective: distant things lose contrast and shift toward the sky colour, smoothly with
  distance. The haze is a gradient. There is no hard fog line and no obvious "end of the world" edge.
- **Horizon.** A believable horizon line: terrain, low hills, the coast and open sea. Coastlines are clean. The sea far
  out meets the near water without a seam, a colour jump or stripes.
- **Hand-off.** Where the playable city ends and the far field begins, there is no visible gap, no doubled building and
  no pop.
- **Tiers.** HIGH and MEDIUM show silhouettes beyond 1.5 km. LOW shows them beyond 600 m. MINIMAL is the cheapest
  version, with a shorter view and fewer distant buildings, but it must still have no artefacts.

## Rubric for the blind reviewer

You are reviewing rendered screenshots from a game set in a Florida-style US coastal city. You have not seen the code
and must judge only from the pictures.

This review is about what lies **beyond the nearby streets**: the distant city, skyline, horizon, sea and atmosphere. Do
not penalise near-field cars, people, trees, street furniture or the HUD, unless they hide the distance completely. If a
view is blocked, say so and score it from what is visible.

You get pairs of the same view, `A` and `B`, in random order. One is the current game and one is the candidate. Judge
each side on its own merits and do not guess which is which.

Files are 1920x1080 JPGs named `<world>-<tier>-<spot>-<day|night>-<A|B>.jpg`:

- `world`: real or legacy (two different city layouts).
- `tier`: high, medium, low or minimal (the four graphics settings, most to least expensive).
- `spot`: downtown (a street among towers), midrise (a residential street), waterfront (a quay looking out to sea) or
  high (a tower roof looking across the city).
- `day` is 14:00 and `night` is 22:00.

Score each item from 1 to 5, separately for A and B:

- 5: reads as the real thing;
- 4: good, with minor nits;
- 3: noticeable problems;
- 2: wrong in a way a player would notice at once;
- 1: toy, flat, or broken.

1. **DEPTH:** the world continues believably into the distance. There is no fog wall or empty void a few hundred metres
   out.
2. **SKYLINE:** distant buildings have believable sizes, spacing, variety and colour, not a field of grey boxes.
3. **ATMOSPHERE:** haze and aerial perspective fade the distance smoothly, with no hard fog line.
4. **HORIZON:** the terrain, hills, coast and sea read as a real place. Shorelines are clean. The sea has no seams,
   stripes or colour jumps where the near water meets the far sea.
5. **NIGHT:** at night, the distant windows and street lights read as a living city, not as noise or a flat glow.
   Score only the night images.
6. **SEAMS:** there are no visible gaps, doubled buildings, floating objects or popping edges where the near city meets
   the distance.

For each item and side, give one sentence of reasons and name the files that drove the score. Then list:

- every artefact you see, with its file and its place in the frame;
- an overall verdict: which side is better overall, and whether the better side passes.

**Pass:** the candidate needs every item at 3 or above, and a mean of 3.8 or above over all items.
