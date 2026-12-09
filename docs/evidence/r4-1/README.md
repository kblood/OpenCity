# R4-1 Skyline: render, perf and review evidence

The city no longer ends in a fog wall a few hundred metres out. Past the playable streets the far field draws the rest
of the city, then the W0 macro region (suburbs, towns, industry, causeways), then a 16 km ring of land, hills and sea
under an aerial-perspective haze. Windows and street lights are lit to the horizon at night.

The code is the GameSystems `far-field` kit (`src/vendor/extensions/far-field/`, README there) plus the OpenCity glue in
`src/game/city/far-field.js`. `?farField=off` is the old fog wall, kept as the A/B baseline.

## What is drawn

- **City.** Every building of the playable city is drawn as massing: oriented boxes per volume (podium, shaft, crown,
  wings) and pitched roofs. Walls use the R7-4 facade shader, so window grids read on towers by day and rooms light up at
  night. Batches are per 768 m cell. Roofs come from the facade kit's own roof membrane (bitumen, gravel, pale and
  green-grey), the same on the near buildings and their far masses, so nothing changes tone at the hand-off. Region
  buildings without a facade get the same roof tones, rooftop plant and a darker street-level band.
- **Hand-off with L1.** A city mass is drawn exactly when its near tile is not (`setNearTiles` on
  `cityView.shownVersion`). A per-instance flag uploads a few kB on a tile change. There is no gap, no doubled building
  and no building pop.
- **Region.** The W0 districts outside the city are filled by profile: cbd, midrise, resort, suburb, industrial, village
  and rural. Lots and buildings get real sizes, with wider brick, stucco, concrete and metal palettes. Street lights run
  down the block streets and causeways, and causeways get low concrete decks over the water, so their lights stand on
  something.
- **Horizon.**
  - A polar ring grid out to 16 km: W0 terrain and hills, land cover and a field patchwork.
  - Straight coasts via `shoreline()`, with a short beach ramp through sea level.
  - The far sea is shaded with the water kit's open-sea model: deep scattering colour, the sky mirrored by Schlick
    Fresnel (horizon to zenith) and the sun's glint, fed the same sun, sky and horizon as the game's water
    (`setSeaLighting`). It fades in over the last 500 m of the game's own bay, drawn after the near water with no depth
    writes, and stays off the water within 60 to 200 m of the camera, where the near water's waves are the detail.
  - The ring floor under the bay is kept deep (-40 m), out to 900 m past it, so the near water shader still reads open
    sea and the ring's sparse triangles cannot climb into its last band.
  - On MINIMAL the sea is painted into the land mesh. Under the bay it stays at the floor, so it cannot z-fight the near
    water (this was a stripe artefact in an earlier pass).
- **Fog.** The far-field kit patches three.js's fog chunk with a far-field mode (`installFarFog`, `setFarFog`): a fog
  with a negative `near` is exponential haze, `1 - exp(-d / L)` with L the tier's haze length, the same curve the far
  field's aerial perspective uses, so the near city and the far masses fade alike. Fog banks and storms blend it back to
  the old linear fog wall by the weather's fog weight (`applyFarFog`). A fog with `near >= 0` is plain three.js fog, so
  `?farField=off` and the underwater fog are unchanged.
- **Near cull.** The old far plane (near distance + 9 m) also culled business lamps, shutters and signs, economy props and
  activity markers. `createNearCull` puts that cull back for those roots: they leave layer 0 past the old distance. This
  removes about 50 draws from a roof on the real city.

## Tiers

| tier | far field draws (max) | haze L | far plane | silhouettes |
|---|---|---|---|---|
| HIGH | 18 (15 mass batches + land + sea + lights) | 5200 m | 16 km | city 4 km, region 9.8 km |
| MEDIUM | 14 | 3800 m | 12 km | city 3 km, region 6.5 km |
| LOW | 8 | 2400 m | 7 km | city 2 km, region 3.6 km |
| MINIMAL | 3 (one mass batch + land with painted sea + street lights) | 1800 m | 5.5 km | city 1.8 km, region 3.2 km |

The silhouette targets are 1.5 km or more on HIGH and MEDIUM and 600 m or more on LOW. All three are met.

## Files

- `RUBRIC.md`: the look target and blind-review rubric.
- `before-after-<world>-<tier>-<high|waterfront>.jpg`: left is `?farField=off`, right is R4-1; top is 14:00, bottom is
  22:00. All four tiers, both worlds, from the roof view and the waterfront view.
- `tiers-<world>-<tier>.jpg`: the final shot set per tier (build `0d5bbb3c`). Rows are downtown street, mid-rise street, waterfront and roof;
  the columns are day and night.
- `<world>-high-<high|waterfront>-<day|night>.jpg`: full-size HIGH finals.
- `shots-final.json`, `shots-before.json`: draw calls, triangles, far-field stats and fps per shot.
- `perf/ab-on-first.jsonl`, `perf/ab-off-first.jsonl`: the raw perf A/B rows.

### How the shots were taken

`scripts/r4-1-skyline-shots.mjs` drives the real game in Chrome on the RTX 5090 through `scripts/gpu-run.mjs`:

- **Spots.** The player is placed at a spot (a street, the quay, a tower roof) and turned with the mouse. On the roofs
  the player walks to the edge with W held. The chase camera follows.
- **Worlds.** `?world=real` and legacy.
- **Tiers and times.** All four tiers, at 14:00 and 22:00.

The roof spots are a 107 m roof edge downtown on the real city and a 56 m tower roof on legacy.

## Performance (RTX 5090, ANGLE D3D11, uncapped)

`scripts/r4-1-perf-ab.mjs --uncapped`, far field on against `?farField=off`, same build, one machine. Two views per run:

- **high:** the roof view over the city, the far field's worst case.
- **drive:** in a car with W held through the street, under the chase camera.

The two jobs ran on the RTX 5090 farm runner (`--same-machine-as`). The page loaded second in a job pays a measurable penalty, so the two orders ran as separate farm jobs (a farm step is
capped at 15 min): on first, then off first. The table averages them (n = 2 per side). Run-to-run noise on frame p95 is
about 0.3 ms. Drive call counts move with the traffic on the route.

| world | tier | view | GPU p50 on / off (Δ ms) | GPU p95 on / off (Δ ms) | frame p95 on / off (Δ ms) | calls on / off |
|---|---|---|---|---|---|---|
| real | HIGH | high | 0.64 / 0.49 (+0.15) | 0.70 / 0.52 (+0.18) | 3.4 / 3.1 (+0.2) | 151 / 123 |
| real | HIGH | drive | 1.21 / 1.10 (+0.11) | 2.29 / 2.17 (+0.11) | 7.2 / 7.2 (+0.0) | 214 / 200 |
| real | MEDIUM | high | 0.47 / 0.36 (+0.11) | 0.51 / 0.40 (+0.11) | 2.3 / 2.2 (+0.1) | 88 / 68 |
| real | MEDIUM | drive | 0.55 / 0.49 (+0.05) | 1.38 / 1.30 (+0.07) | 4.0 / 4.0 (+0.0) | 99 / 80 |
| real | LOW | high | 0.34 / 0.31 (+0.03) | 0.45 / 0.45 (-0.00) | idle-rate view | 53 / 46 |
| real | LOW | drive | 0.43 / 0.40 (+0.03) | 0.58 / 0.47 (+0.11) | 2.3 / 2.2 (+0.1) | 70 / 54 |
| real | MINIMAL | high | 0.38 / 0.21 (+0.16) | 0.64 / 0.56 (+0.07) | idle-rate view | 37 / 33 |
| real | MINIMAL | drive | 0.20 / 0.19 (+0.01) | 0.29 / 0.24 (+0.04) | 1.8 / 1.8 (+0.0) | 59 / 44 |
| legacy | HIGH | high | 1.59 / 1.62 (-0.03) | 2.21 / 2.30 (-0.09) | 6.2 / 7.3 (-1.2) | 463 / 422 |
| legacy | HIGH | drive | 2.41 / 2.65 (-0.24) | 3.90 / 4.71 (-0.80) | 9.8 / 11.7 (-1.8) | 618 / 588 |
| legacy | MEDIUM | high | 1.34 / 1.32 (+0.02) | 1.84 / 1.76 (+0.07) | 4.8 / 4.8 (+0.0) | 415 / 353 |
| legacy | MEDIUM | drive | 1.75 / 1.77 (-0.02) | 2.97 / 3.36 (-0.39) | 6.3 / 7.7 (-1.4) | 529 / 486 |
| legacy | LOW | high | 0.80 / 0.65 (+0.16) | 1.15 / 1.00 (+0.15) | 3.3 / 3.1 (+0.2) | 269 / 230 |
| legacy | LOW | drive | 1.18 / 1.08 (+0.09) | 1.98 / 1.79 (+0.19) | 4.8 / 4.5 (+0.3) | 380 / 340 |
| legacy | MINIMAL | high | 0.24 / 0.24 (-0.01) | 0.35 / 0.35 (-0.01) | 1.6 / 1.6 (-0.1) | 118 / 118 |
| legacy | MINIMAL | drive | 0.61 / 0.55 (+0.06) | 1.06 / 1.02 (+0.04) | 2.8 / 2.8 (+0.0) | 206 / 194 |

On real LOW and MINIMAL the roof view renders at the idle rate (`idleHz: 0`, the player stands still), so its frame p95 is
not a frame cost.

**Against the budget:**

- **HIGH GPU (≤ 0.5 ms):** met. The worst case is +0.15 ms p50 and +0.18 ms p95, from the 107 m roof with the whole
  skyline in frame.
- **Drive p95 (within 0.5 ms):** met. The worst drive row is +0.3 ms frame p95 (legacy LOW), within the 0.3 ms noise;
  legacy HIGH and MEDIUM drive faster, because the far plane no longer clips the near city into a fogged edge.
- **Far-field draws:** 18 on HIGH, 14 on MEDIUM, 8 on LOW and 3 on MINIMAL, checked in `tests/far-field.test.js`. The
  frame's own call count rises further, because the clear haze now shows near content that the old 214 m far plane cut
  off. `scripts/r4-1-draw-probe.mjs` lists it by system:
  - **The bay's own water tiles:** up to +34 on the real waterfront. The far sea's seamless blend relies on them.
  - **Trains and buses:** up to +53 on legacy MEDIUM from the roof.
  - **B9 sites within the near distance:** seen from a roof.

  These are real objects a clear day should show, and fading them at 214 m would make them pop. They are listed under
  gaps for L1-perf.

## Blind A/B review

A fresh subagent scored 36 pairs against `RUBRIC.md`: both worlds, all four tiers, the waterfront and roof views by day
and night, and the HIGH street views by day. Each pair is the same view with `?farField=off` and R4-1 in random A/B
order, with no code and no labels. The pass bar is every item at 3 or more and a mean of 3.8 or more.

| round | build | R4-1 mean | baseline mean | DEPTH | SKYLINE | ATMOSPHERE | HORIZON | NIGHT | SEAMS |
|---|---|---|---|---|---|---|---|---|---|
| 1 | linear fog, flat far sea | 3.06 | 1.68 | 3.67 | 2.56 | 3.06 | 2.88 | 2.94 | 3.25 |
| 2 | exponential fog, water-model sea, roof membranes, MINIMAL lights | 2.85 | 1.71 | 3.67 | 2.31 | 2.72 | 2.72 | 2.62 | 3.03 |

Round 2 per tier: HIGH 3.03, MEDIUM 2.98, LOW 2.86, MINIMAL 2.57. **The bar is not met.** R4-1 beats the fog wall on
every roof view and on depth everywhere, but the reviewer marked:

- **Skyline (2.3).** Far masses read as boxes: few distinct tower forms, similar heights, little colour variety from the
  quay. This is the main gap.
- **Night (2.6).** Far windows read as noise at a distance, and the far street lights are too cold and white.
- **Waterfront.** A pale band where the near water's last tiles meet the far sea (this round's `0d5bbb3c` widens the
  blend to 500 m), and a hard horizon line under the far shore. On four waterfront pairs the reviewer preferred the fog
  wall.
- **MINIMAL.** The short haze reads as a fog wall, and on legacy the painted sea meets the bay in a straight edge.

The final shots (`tiers-*`, `before-after-*`) are from the build after round 2. No third round was run.

## Gaps and follow-ups

- **Street views.** The real city's street-tree canopy (R7-7) hides most of the distance from the street spots. The
  skyline shows at street ends, from the quay and from roofs.
- **No far trees.** Region land reads by cover colour and speckle, with no tree massing.
- **The strand causeway** that starts inside the playable city is left to the city's own road; the far field skips it.
- **L1-perf.** The clear haze means the near city is seen further away. Near water tiles, transit and B9 sites past the
  old 214 m far plane cost up to about 50 draws. A transit or water LOD past the near distance belongs to L1-perf or R4-2.
- **Near-chunk dither** at the tile hand-off belongs to R4-4. The building hand-off itself does not pop.
- **MINIMAL roof view.** A straight tone step on the legacy sea where the game's own bay ends and the painted sea begins.
  MINIMAL has no far-sea mesh to blend with.
- **Blind review below the bar** (see above). The skyline needs more distinct tower forms, height spread and colour
  from a distance; the far night windows and street lights need a warmer, calmer mix.
- **The near water's last tiles** keep a thin pale line at their far edge (it is there with `?farField=off` too); the
  far sea now blends over it instead of meeting it at a step. A water-kit fix belongs to the water lane.
- **The facade kit's roof membrane** (bitumen, gravel, pale, green-grey) changes the near city's roofs too, by design, so
  near and far roofs match.
