# M1-E: vehicle materials (lane notes)

The design history below names the blind-review rounds of the lab and city runs before the 0.3 landing. The Aster Sedan it
mentions has since left the game (lane AST-0); the kit keeps no Aster-specific code.

The materials stack from §8 of docs/VEHICLE_SYSTEM_DIRECTION_2026-12.md, built as the standalone GameSystems extension
`extensions/vehicle-materials` (docs/vehicle_materials.md in GameSystems). It covers paint finishes, the UV1 wear field, the grime
and AO bake, glass v2 and liveries. OpenCity wires it in `src/game/vehicles/car-materials.js`. The parked A3e rendering work
(`a3e/rendering-wip`: reflections, contact shadows, paint detail) was read for ideas only; nothing was merged or built on it.

## What the player sees
- **Paint.** Seven finishes: solid, metallic (flake glints only where the sun catches them, tinted by the paint and kept soft so
  they never read as hot pixels, and it darkens edge-on; each flake is a pinpoint disc about a seventh of its cell, faded by its pixel
  coverage, so at a distance the flake reads as a faint sparkle, not as grain (blind review 9). Seven cells in ten hold a flake,
  and a flake glints within ~2–5° of the sun's half vector: sparser, fainter flakes left only a dozen specks in a sill's glint, and
  the metallic read as solid in blind review 13. A model's own flake normal map on
  the body paint is dropped, because its noise read as grain on top of the flake), pearl (a warm face turning a clear cool
  lilac-blue across the turn; a weaker shift read as gloss white in blind review 12), satin (one layer at roughness 0.36: a broad,
  soft band of sky over the hood and roof, where a solid shows a deep base under a thin, sharp coat line), matte,
  chrome (a mirror of a sharper sky: a deeper zenith, a low skyline 3–9° high whose height and shade ease from one 6° block to the
  next (stepped, each block's edge drew a hard vertical seam down a flat chrome door: blind review 13), shaded under 2:1 and rippled along its
  top, and a neutral street darkening from the horizon in; where a curved face sweeps through a block or more per pixel, the
  blocks fade to their mean, which keeps them from aliasing into a comb of streaks on a bumper corner) and wrap (a printed film under a soft satin laminate). A mirror's
  upright faces reflect as if they leaned in ~7°, like a real door's tumblehome, so a horizon line runs along a chrome side with
  the skyline and sky above it. The cars' sides are flat and upright: seen from above, a chrome door mirrored only the street and
  read as dark grey paint (blind review 12). Faces turned to the ground (a sill underside, an arch lip) see little sky and read dark. Orange
  peel shows in the clear coat on HIGH and MEDIUM. Under the clear coat the base takes sky fill only by its metal or pearl content,
  so a solid colour stays deep rather than milky, and that fill takes the paint's own hue, so a metallic hood facing the sky keeps
  its colour instead of a grey film (blind review 7). The authored model colour picks the finish (metallic above
  metalness 0.3, otherwise solid). The game's per-car paint tint still works. A finish and colour go to the body paint only: a box
  van's white box, steel bumpers and brake calipers keep their own look, and still take scratches and grime.
- **Scratches v2.** The vehicle-damage stroke format is unchanged, but strokes are now painted into a per-car wear field in UV1. Marks
  follow dents and stay where the contact was. Light scrapes cut the clear coat and read pale, with a little of the paint's hue;
  gashes show a mid-grey primer and metal, and drag torn tails down their slide, 0.4–1.2 w past their lumps, narrowing and
  fading. Gate 28's long gash streaks had been the pad texels' smear; without them a gash was one smudge from play distance
  (blind review 15). Each line fades out at its own end, so a band has no stair of square ends along its edge, and each few
  rows of a scrape band start and stop up to 20 cm further in than the next, so the band's ends are ragged rather than one
  column (blind review 15). Up close the haze sits in a mark's core (no pale halo); from a few metres, once a pixel covers more
  than ~3 mm, the whole scuff hazes so the mark still reads. There the haze is 1.6 times the scuff, still in proportion so the
  edge stays soft, as it carries the fine lines' pale too: at the scuff alone a scraped door read as untouched from play
  distance (blind review 15). From there a gouge is torn tone, not lines: the coat crazed pale round it and grey primer at its
  core, in proportion to the gouge, the core's edge broken by a 14 mm noise. As lines only a gash fell to their thin mean, two
  faint lines from play distance; a torn patch drawn at every distance was a flat putty blob close up (gate 32). A crash's gashes spread with its delta-v (0.12–0.45 m from the contact), so a crumpled
  fender carries marks along its creases. The field stores
  each stroke's across coordinate (metres on the surface, at right angles to the slide) as a phase, not a direction in UV1, so a
  line runs straight over triangles and atlas seams. The phase is measured along the across direction up to sign, snapped to a
  model axis within 10°, so the strokes of one hit, and two level hits on one panel slid either way, share one set of lines
  (opposite slides used to bend into each other: a fan of curved lines where the marks met). The field is read with a
  smooth (B-spline) filter, so a line never steps at texel edges. Where the atlas is too steep to hold the phase (a wheel-arch lip)
  only the haze is drawn. The lines' run lengths, a gouge's chipped edge and the haze's streak drift are noise of the
  model-frame point at rest, not of UV1. As UV1 noise they broke at every generated-chart seam, a comb of band edges along the
  Vireo's shoulder crease (blind review 14). Of each mesh's own frame they jumped at every shut line between meshes with their
  own nodes: the Vireo's door node sits 1.7 m from its body's, and its scrape ran dense on the door and thin on the wing
  (blind review 15). Each car's paint copy carries its mesh's place in the model at rest (`uOcRest`, from prepare), one copy
  per placement (most meshes share the model's frame and one copy). That holds for a paint copy the host already made for the
  car (the game's per-car tint): the first placement keeps it and the others get copies of it, or every door kept the body's
  frame (gate 31); a crushed copy of a geometry finds it through its rest
  geometry, and a door that swings carries its frame with it. On a light paint (white, cream) the scuff and its fine lines turn a grey darker than the paint, as
  a scuff holds the grime it was ground with. Pale, they read as white-on-white fog on the Tolvan's box. The fine lines there
  stay paler than the primer: at the same grey the light and deep marks read as one kind (blind review 19). From a few metres,
  while the haze's streaks still resolve (lines under ~3 cm per pixel), they are sharp, and they also break a gouge's torn tone
  along the slide. Soft, a scrape there was a blurred smudge on the Tolvan's box and the Halden's door (blind review 19). Past ~5 mm per pixel the 14 mm streaks can only blur, so there they are 4 cm runs instead; with the 14 mm ones alone, marks at three quarters read faint or soft (blind review 20). A box skin takes marks as well as paint. Black plastic trim (rub strips, arch lips) takes grime and AO
  but no scratches: in the blind review a grey wash over a rub strip read as mask bleed. A firm scrape already drags a few
  grooves through to primer and metal, and the clear coat is cut over a gouge's shadowed wall. A gouge is narrow and chipped: a
  primer band round a dull metal core. Bright, pointed bars read as chrome trim in blind review 10.
- **Crash marks.** vehicle-damage's crumple writes a `crumple` vertex attribute (Uint8, normalised vec2):
  - x is the crush the spot took on a face turned into the hit, 1 at 25 cm. It eases in from 60° to ~25° off the push, so a
    wing shoved back with the nose takes marks only on its leading face (blind review 11 found it scuffed all over).
  - y is how sharply the surface there is bent beyond its rest shape, 1 at ~57°, equal on both sides of a welded seam.

  The paint reads the attribute, so the marks bend with the dent and stay on the face that hit:
  - The clear coat is ground evenly dull, with a frayed edge where the contact fades. It keeps some of its gloss: a streaked
    patch smeared, and a stripped clear coat showed the sky as pale-blue facets (blind review 11).
  - Fine scrape lines run across the body's up axis on a 4 mm pitch. Each line has its own length noise. The lines and the
    grooves below draw only where the dented surface stands within about 25° of upright, and are gone below about 55°. Level rows
    are horizontal in space, so on a face sloping up a fold they are its contour lines, a different slant on each facet. Gate 28
    still showed the tented Halden hood's grid after the crease grooves went. The gate reads the dented vertex normals'
    interpolated tilt, so the lines fade across a fold rather than stopping at a facet's edge. A hood keeps its dulling and its
    crazing. The crush's own lines also stay off wherever the hit's strokes have marked the wear field. Those lines run along the
    slide and fold with the metal, and gate 29 showed level rows crossing them into a grid on a steep facet of the Halden's tent.
    The strokes' lines win where they reach; the crush draws its own beyond them.
  - Where the crush was deep, about a quarter of the lines gouge to primer, and half of those show bare metal at the deepest point.
  - On HIGH and MEDIUM, coarser torn grooves (a 28 mm pitch, 3–7 mm wide) cross the deepest crush, half of them with a sliver of
    bare steel. They read from play distance, where the 4 mm lines fade to their mean; blind review 12 still found the crumpled
    nose and fender without marks. Only the face that hit is torn. The grooves run level, as it slid. A crease took them too until
    blind review 14 read a crumpled hood's as a grid of straight lines across the folds: level rows on a fold's tilted facets
    are its contour lines. Paint cracked off a crease in grain-sized flakes read as camouflage over a folded wing (gate 23).
  - Along a sharp fold the clear coat crazes and whitens in its cracks, a network with no direction, so it follows the crease.
    Plastic whitens where it bent and scuffs pale where it hit.
  - The dulling's streaks scale the haze rather than gate it, so each one fades out with the scuff. Gated, their ends stacked into
    a stair along a mark's edge at play distance (blind review 12).

  The noise is 3D in the model frame at rest (as the wear lines' is), and the up axis is the model's Y. That is the glTF convention and holds for all six cars; a model with another up axis would get slanted scrapes. Round chips and flakes laid on noise read as camouflage however they were clustered (lab gates 19q–19s), so the marks are lines and streaks. LOW and MINIMAL draw only the dulling and the fold crazing. A line under ~3 px draws its mean coverage. Blind review 10 found crushed panels with no marks, and strokes laid over a whole panel ran straight across a folded wing.
- **Grime.** Dirt and mud affinity plus AO come from a GPU bake per model, time-sliced over a few seconds after load. Dirt and mud
  amounts are per fleet or per car. Road film is light and even with a gentle breakup; mud gathers low behind the wheels and
  along the sills and thins upward into specks. MINIMAL bakes the dirt and mud affinities without AO (six passes at 256², once
  per model), so its grime still follows the sills and the wheels. Instead of AO it holds a shelter term: the wheel wells and the
  floor pan, low inside the car's footprint. Otherwise an up-facing trim plate under the car, seen through a wheel arch, took the
  full sky fill and read as a grey quad (blind review 9). The grime is by height in the model, so a box truck, whose cab and box
  start ~1.2 m up (a third of its height), stayed clean but for its bumper, steps and tanks (blind review 17). An upright face just
  above the lower edge of its 10 cm column now takes the grime a car's sill takes: thick at the edge, specks ~0.3 m up, clean by
  ~0.45 m (the skirt). The edge must start over ~0.45 m up and run level (±0.15 m) for 1.2 m or more along the vehicle, so a car's
  arches and mirrors, short rises in its floor, take none; with them it dirtied a fender's top. Over each axle the lowest skin
  is the mudguard, so the box's skirt stopped there: where the columns ahead and behind along the truck both start over 1.05 m
  up, the column's floor is the bottom of the skin that reaches that height, walking down through whatever touches it (glass
  too, so a car's door, glass and roof stay one run and its door keeps its sill). Along a run each column takes the highest edge
  within 0.8 m: the Tolvan's box skin dips 10 cm round each side marker, and the walk over its rear wheel reaches the rail below
  the panel, so its mud stepped (pale stripes on MINIMAL, gate 35); hung from the lowest, it read thin (gate 36). Of the five cars
  only the Tolvan takes a skirt (~15 m² of its box and cab; ~0.03 m² of the Halden). Finding the edges costs ~10 ms at load for
  the truck and nothing per frame.
- **Double-sided panels.** The cars ship every material double-sided, and the Tolvan's box skin is wound inwards. Wear and the AO
  bake treat a double-sided surface as two-sided (the bake keeps the more exposed side), so the box neither reads black nor
  refuses a scrape.
- **Glass.** The laminated windscreen cracks in place with a star, radial cracks and rings (up to 4 hits), drawn on the face that
  was hit. Tempered side and rear glass crazes (spokes from the hit, ~5 cm plates and ~12 mm cubes), hangs for 250–700 ms, then
  drops out as instanced cubes that settle on the road and leaves a few on the sill. The cubes are ~9 mm, a glassy green-grey,
  and land in a heap below the door; 13 mm and pale, thrown wide, they lay as a fan of white dots (blind review 19). MINIMAL has no cubes: the crazed pane still
  drops out, leaving an empty frame (blind review 12 found it hanging crazed for good). A door mirror's glass is bonded to its
  backing plate, so it cracks in place like the windscreen. Acrylic lamp covers craze and break with a
  jagged hole. A cover crushed through is crazed across the crack's reach, whichever way the crush bent its pieces. It also turns
  milky, with 4 mm glints that show once a cell is about a pixel and settle to their mean further off. The crush bent half the
  Vireo's lens more than 70° off its face, and 1–1.6 mm crazing lines fell under a pixel from 3 m. The lens was left as smooth pale
  slivers, against the old side's crazed one (blind review 16). A lamp with no cover (the Aster's opaque LED unit) cracks with sparse dark fractures and a larger dead patch, its
  glow going out there, on whatever faces the crumple turned towards the camera. A cracked lit pod read as a white blob in blind
  review 9. The dead patch shows the housing: its reflector's grey, dark at the torn edge. Black right through, the broken
  round lamp read as one switched off (blind review 15). A crack on a lamp mesh is pulled halfway to the mesh's centre only when the mesh is lamp-sized (under 0.8 m across).
  The Aster's white LEDs are one mesh across the whole nose, so pulling there moved the crack off the lamp that was struck. A pane with nothing in its name that lies over a lamp is that lamp's cover (the Mote's headlamp covers
  are a mesh whose only material is `Glass`), so it cracks as acrylic instead of bursting like a side window. Cracks are
  uniforms, so the first crash never compiles a shader. Crushed frame metal next to a pane breaks it, from the crushed metal's
  nearest point. A tier's vertex cap shrinks the dent, not the crash: glass and lamps the planned crush reaches break on every tier.
  MINIMAL's ~14 cm dent stopped short of the Vireo's headlamp that HIGH crazed (blind review 13).
  A lamp cover in a merged lens mesh is found on the mesh's rest shape (the crushed copy names it): the crush tears a lens off its
  seams, and a crack that snapped onto a torn scrap took the scrap for the cover, a 15 cm crack in the corner that read as a whole
  lamp on LOW and MINIMAL. A lamp cover's crack also faces its island normal, as a laminated pane does: snapped onto the
  lens rim, it faced up and drew a hole with no lines across the lens (gate 26, the Vireo on MINIMAL). The Aster's windscreen stayed whole in blind review 10. A pane modelled as a closed slab cracks facing its largest face. Its island normal sums the triangles'
  area normals, each turned to agree with the largest triangle. The plain sum cancelled to about zero on the Aster's 12-triangle
  slab, so the crack drew nowhere. Crack rings end on their spokes, so they are never dashed.
  A struck cover is stress-whitened round the hit as well: fine crazing in ~2 cm cells out to most of the crack, its edge
  wandering. With spokes and a hole only, the hole showed the chrome reflector behind it, which is what an intact headlamp
  shows, and the crashed Vireo's headlamps read as whole against the old side's crazed ones (M1-E blind review 2).
- **Liveries.** A colour run (`fade`), roof or lower second colour, stripes and decals, painted into UV1 in slices (API only; no
  garage UI yet). Each livery texel averages the decal image over its footprint, so decal edges are smooth, not stepped. A
  double-sided panel (the Tolvan's box) takes a decal from either side. Bevel strips that the generated atlas lays almost edge-on
  paint their own texels, so a wrap has no seam lines along its creases. Stripes are cut in straight spans on the top surface, so
  they end cleanly at the windscreen header and stay off the grille slats (blind review 10).

## Wiring (OpenCity)
- `createCityVehicles` builds `createCarMaterials({ scene, renderer, quality, invalidate })` (`src/game/vehicles/car-materials.js`)
  and passes its `materialHooks` to the vehicle-render kit through `cacheVehicleModels`. `render()` calls `frame()`; `updateLOD()`
  passes the quality tier, including the auto governor's steps, and a tier change only sets uniforms, so it never compiles.
  `main.js` passes the start tier (`quality`); the materials prewarm (`prewarm(renderer)`) runs with the vehicle warm-up behind the
  entry gate, so the paint, glass, burst and bake programs are linked before the first frame of play.
- Environment map: the lighting lane (LOOK-1) owns the sky dome and its PMREM. When `scene.environment` is set, three defines
  `USE_ENVMAP` and the patch's analytic sky compiles out, so paint, chrome and glass mirror the real sky. Set it before the vehicle
  warm-up: three keys a program on the envmap, so setting it later relinks every car program once.
- The city draws on demand. `frame()` asks for another frame only while `materials.busy` holds (a bake, a scratch upload, a livery
  paint or falling glass), so a parked city costs nothing extra.
- There's no environment map in the city, so the paint's sky fill follows the hemisphere light, which also covers day and night.
  The flakes and chrome mirror an open sky. The clear coat mirrors a street (a skyline of buildings in shade up to ~30°) and 0.45
  of the sky above it. The first in-game crash shots showed why: with the clear coat mirroring the whole fill sky, the city's
  near-white hemisphere laid a grey veil over every car (the teal coupe averaged 51,85,80 against 22,60,53 for the stock car, a
  solid red read pink), where the look target asks for a deep base. Variants were rendered on the CPU against the stock lab shots
  before picking this one. The street's roofline is soft: sharp, it traced the uneven normals of a broad panel as patches (a mottled hood,
  a lumpy tailgate: blind review 13), while a sill or shoulder still sweeps it into a crisp line. Its street edges (the skyline
  and the band below it) are soft too, widest on a matte or rough coat: sharp, they still mottled the Mote's hood on LOW and laid
  a faceted slab on the Halden's rear door (blind review 17). The roofline sat at ~25° until blind review 18: a hood seen from a
  chase or three-quarter camera mirrors 10° to 20° up, so it caught the soft roofline's foot as a grey film over the Aster's and
  the Mote's hoods. The reflection also keeps only strong occlusion (with a full AO, under ~0.55 eases in and 0.2 and under is
  dark: a shut line, a wheel well); mild occlusion over an open panel is the bake's noise and a shallow crease's self-shadow, and
  mirrored it drew dashes along the Aster's crease and mottled the Mote's hood (probe 39 switched the map and the sky off in
  turn). The diffuse eases occlusion from 0.3 to 0.8 in and keeps the strong: the channel a few centimetres wide along the Aster's
  hood edge bakes a true 0.5 to 0.85 (probe 51 re-baked it at a third of the normal offset, unchanged), and dimmed between the
  edge's two highlights it read as a dark streak on the pristine hood (blind review 20, probes 46 to 52). MINIMAL's map holds the
  wells' shelter, not an AO, and keeps both at full depth. Patched paint is dithered: a dark gradient banded at 8 bits in the metallic close-up.
- The hemisphere sky is one flat colour, so the metallic flakes mirror only 0.3 of it (`setSkyFromHemisphere(light, { base: 0.3 })`):
  at the kit's full share a pristine metallic body read 5-15 % lighter and milky, a haze with nothing in it (M1-E blind review 1,
  0.3 release). A sharp clear-coat reflection of a real sky needs LOOK-1's env map.
- The raked panes (windscreen, back light) mirror the sky: time-weather's background colour (`setSkyGlass`, vehicle-render; the
  hemisphere light when the background is not a colour). They mirrored a fixed daytime sky before, so at 22:00 a windscreen read
  135/255 over a 15/255 body (blind review 1). Now they go as dark as the night sky, orange at dusk and grey under cloud. The
  hemisphere is no stand-in at night: its 0.42 floor would still light them. `?carMaterials=off` keeps the old fixed sky.
- A car with paint marks keeps its full mesh out to the middle mesh's range (`visualLOD({ marked })`, vehicles/parking.js), then
  goes to the far level. The marks live in the full mesh's generated atlas and the middle mesh has none; on the balanced profile it
  starts at 3.5-7 m, so a crashed car's scrapes went as the player stepped back from it, and the struck Tolvan in the blind
  review's crash shots (on its middle mesh at ~6 m) showed none where the plain scratch system drew them on every level. Parked,
  player and physical traffic cars pass it while the materials are on; a crashed car or two near the player costs a few draws.
- `?carMaterials=off` draws the cars as before M1-E, for A/B runs (the crash smoke takes `--carMaterials=off`; the GPU bench takes
  `--query=carMaterials=off`).
- The test hook `window.__opencityTest.vehicleMaterials()` returns the kit's stats plus `quality` and `busy` (the crash, scratch
  and M1-E shot smokes record it).

## Tiers
| Tier | Wear field | Livery | AO bake | Flake | Peel | Glass cubes | Budget/frame |
|---|---|---|---|---|---|---|---|
| HIGH | 768 | 1024 | 512, 96 dirs | 1 | on | 160 | 2 ms |
| MEDIUM | 512 | 1024 | 512, 64 dirs | 0.8 | on | 90 | 1.5 ms |
| LOW | 512 | 512 | 256, 64 dirs | 0.5 | off | 36 | 1 ms |
| MINIMAL | 384 | 512 | 256, affinities and shelter | 0 | off | crazes only | 0.75 ms |

A scrape's band is 10–18 cm tall and the field's smooth filter spreads a mark over about two texels, so a texel must stay near
2 cm. At 256 on a car of ~12 m per UV a texel was ~5 cm and a scrape's lines spread over the whole door (blind review 6). Unpainted
plastic packs into the generated atlas at a third of the paint's density, which gives the paint 1.1–1.4 times more texels per
metre. A wear field is one RGBA texture per damaged car (768² is 2.4 MB) and uploads in slices. A livery stays
at 512 or more on every tier: below that a 0.55 m decal turns to mush, and a texture's size costs memory (1 MB), not shading time.

Tier changes, finishes, cracks, grime and liveries are all uniforms or textures, so none of them compiles a program. The three
paint programs (coat, pearl, bare), the glass program, the burst cubes and the bake programs are compiled while loading
(`warm`/`prewarm`, compileAsync). The bake programs are warmed against a 1×1 render target, the same kind of target they draw
into. three.js keys a program on its output's colour space and tone mapping, so warming them against the canvas linked every
bake pass again inside the first bake's frame.

Two more fixes from blind review 8:
- LOW bakes 64 AO directions, like MEDIUM; at 32 the hood mottled. It bakes at 256 (`tiers.js`), a quarter of MEDIUM's texels;
  lab blind review 14 found the Tolvan's roller-door slats stepped and dark at that size, so the 0.3 in-game review judged LOW
  on its own pairs (docs/evidence/m1-e/README.md).
- Gouges sit 28 mm apart and are 4–11 mm wide. At 14 mm apart (1.5–5 mm wide) a gash read as a comb of thin tan lines.

The wear painter also fills up to 2 texels past each triangle's edge, into the chart's gutter. Without that, the smooth filter
read the empty gutter, and a chart edge showed as a seam (the Vireo). The pad's phase is extrapolated in its triangle's plane, so:
- A triangle under a twentieth of a texel across in UV1, or one the map stretches over 4 times more one way than the other (a
  face near edge-on to its chart), writes no pad. Its pad extrapolated barycentrics of thousands, and a phase from far off the
  surface bent the Mote's lines into a V by its shut line (blind review 14).
- A texel's own triangle takes back a phase a neighbour's pad wrote there, unless the texel holds a clearly stronger mark. One
  bit per texel records which phases a pad wrote. Across a crease inside one chart (a bevel along a door's shoulder) a pad's
  point sits centimetres off the texel's own.
- A pad texel takes the mark at its extrapolated point too, not at the nearest point on its triangle. Clamped, it took the
  edge's value. Where a scrape band's rim falls off steeply that edge lies further in, and the writes keep the larger value, so
  each small triangle pushed the rim out a texel or two in its own steps. That was the sawtooth along the Vireo's door band (blind
  review 14), still there in gate 28 once the 3D noise had removed the comb. The two guards above keep the extrapolation within
  a texel or two of the surface.

Painting cost: a gash's tails widen its footprint down the slide to 2.55 w, and a scrape's ragged ends take two noises a texel.
In gate 31 a scratch step's stroke time rose 40–70%. The ends' noises now run only within 0.27 m of a band's ends, where they can
move it, and a slid gash's footprint behind it is the lumps' reach plus 2 cm of phase halo. On a 1024 field a scrape paints 15–28%
faster and a slid gash 10–13%, the marks identical. All painting stays inside the per-frame budget, in slices.

### Cold-start compile cost (found by the GPU bench)
The first bench with materials on failed: on d3d11 the activation warm-up ran past the bench's 75 s limit. Chrome on Windows
draws WebGL through ANGLE's D3D11 back end, where FXC compiles each program from HLSL on a cold start, inlining every function
call. The paint patch wrote its wear lines, streaks, dirt breakup and peel noise out once per call, so a paint program took 2–5 s
to compile, where stock physical paint takes 0.1 s. The city compiles 19 patched paint and plastic programs, plus 9 glass ones.

Each costly function now has one call site, and the repeats are loop bodies whose trip count FXC cannot see through
(`ocLoops`). The image is unchanged (CPU previews diff to at most 1/255), and a GameSystems test caps the call sites.

Measured with ANGLE on WARP (CPU only, quality high, 640×400; the program count is the same as on the GPU):

| OpenCity start | Activation done | Patched paint programs (link to ready, summed) |
|---|---:|---:|
| Materials off (`?carMaterials=off`) | 65 s | — |
| M1-E as first committed | 130 s | 19, 122 s (up to 8 s each) |
| With one call site per function | 58 s | 19, 39 s |

A returning player's browser keeps the compiled programs in its shader cache, so this is a first-run cost.

On the real GPU (RTX 3080 Ti, d3d11) the bench's start-up still timed out once more after the fix. A probe that runs the
bench's start-up without the 75 s limit (a fresh Chrome profile each time) showed why. The first run with materials on took 48 s
to warm up, against 35 s for off. All of the extra time was in the M1-E programs: the other programs took the same in both runs.
Run again, materials on took 34.6 s and off 33.7 s. The NVIDIA driver keeps its own compiled-shader cache across Chrome profiles,
and that cache was cold for the new paint shader on the first run. A new build therefore pays about 13 s once per machine, and
a player pays it once, inside the loading screen. Uncapped frames were not the cause (off: 35.4 s uncapped, 33.7 s capped).
Numbers in docs/evidence/m1e/README.md (Perf).

## The A8 UV1 contract
This is in docs/vehicle_materials.md in GameSystems:
- `uv1` covers every paint, plastic and panel mesh of LOD0, with no overlap (under 2 % at 512²), even density (CV under 0.35),
  2-texel gutters at 512, and the wear surfaces covering at least 30 % of the square.
- Mirrored parts get their own charts.
- `metresPerUV` is reported.
- **LOD1 and LOD2 reuse LOD0's atlas.**

Four of today's five cars have no `uv1`. The Mote has one, but it holds the paint in 16 % of the square, so it fails the
contract's coverage minimum (30 %) and its wear field and livery would run at 15 m per UV against ~9 for a generated atlas. Its
authored `uv1` moves to `uv2` (its baked occlusion map follows it there), and `prepare` generates an atlas for all five cars: a
box-projected atlas, 40–135 ms per model,
plus 30–120 ms for the surface index that strokes and liveries are painted through. It runs once per model on the main thread in
the vehicle warm-up behind the entry gate, not in play. An authored `uv1` per the contract removes the larger part.

Parts left out of the atlas (arch trim, calipers, a cargo bay) that share a material with charted parts get a constant `uv1`
(and `uv2`) as well. The vehicle-render kit batches by material and vertex layout, and the GPU bench found the split: on HIGH
drive the build without this drew 351 calls (p50) against 327 with materials off. With one layout per material the five models
keep the batch groups they had before M1-E (18, 31, 23, 38 and 22), and the drive draws 341 against 332.

The GameSystems lab (`webxr-demo/vehicle-materials.html`) loads the raw exports, so it splits the Aster's combined cabin glass into
`Glass_Windshield` and `Glass_Rear` by island, as the game's vehicle rig (`tools/vehicle-rig/models.mjs`) does. Otherwise the
windscreen would class as tempered and burst.

A8's lamp slots were checked against the classifier before their export:
- Lenses class as glass and break as acrylic covers.
- Housings and reflectors class as lamps; a direct hit gives them a dark crack.
- Each cover is one island per side, so a crack stays on the lamp that was struck.
- vehicle-damage's crumple took `Lamp_Brake_L/R` for wheel parts (the wheel pattern matched `brake`), so those lamps never dented
  or broke. A brake disc or drum is still a wheel part; a brake lamp no longer is.

The Tolvan's front box rails sat level with the box skin and z-fought into black triangles (blind review 9). In
`tolvan_box.glb` and its Blender script they now sit 4 mm proud. The Tolvan's LOD files still have the old rails; they belong to
the LOD lane.

## Evidence, perf and gate
See docs/evidence/m1-e/README.md (the 0.3 landing: in-game shots on every tier in both worlds, the blind review, perf and memory).

## What's left
See the open issues in docs/evidence/m1-e/README.md.
