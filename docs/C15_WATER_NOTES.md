# C15 water

C15 adds water you can walk into, swim, dive and drive into, in a coast, a harbour, a canal and the park. The engine-free
system and its three.js layer are GameSystems `extensions/water` ([docs/water_system.md](https://github.com/kblood/GameSystems/blob/main/docs/water_system.md) in
GameSystems). OpenCity keeps a thin layer in `src/game/water/`.

| File | What |
|---|---|
| `src/game/water/layout.js` | Where the water is (pure). It produces the bodies, shelter zones, cut-outs, beds with colliders, and structures (quays, the mole, bridges, ladders, the lido, reeds). |
| `src/game/water/index.js` | `createCityWater` builds the runtime. It holds the world bound to the weather and physics, bed meshes, the surface and effects, and the car buoyancy, flooding and stalls. It also provides the debug API. |
| `src/game/water/swim-player.js` | The player's swim controller: it moves the capsule, picks the clip and handles climbing out. |
| `city/expanded.js`, `city/generate.js`, `city/view.js`, `physics.js` | Apply the layout. They remove what stands in the water, cut the ground, island and road planes, and add the bed colliders. |
| `main.js`, `player.js`, `input.js`, `vehicles/index.js`, `vehicles/interaction.js`, `combat/index.js` | Small hooks, described below. |
| `scripts/c15-water-smoke.mjs` | Runs fixed-camera shots, the uncapped bench and the as-the-player test (real keys). |
| `docs/evidence/c15/` | Holds the look target and rubric, the baseline and after shots, the bench, and the review. |

## The places

The water lives in the expanded city (`?expanded`, the default); the 6-block city has none.

| Place | Body | Where (x, z) | Still level | Depth | Notes |
|---|---|---|---|---|---|
| **Harbour** | `bay` (sea) | east of the docks' outer road: quay x = 247.5, from the mole (z = −150) to the north headland (z = 247.5) | −2 | 7 m dredged | The quay is a stone wall with a coping. A **mole** at z −153 to −147 runs from x 247.5 to 330 and has a light at its end. Shelter is 0.22, so the water is calm at the quays (its chop follows the square of the wave energy), and its murk (0.85) makes it greener and cloudier than the sea. The quay faces, the headland walls and the mole have a wet band and a foam lip, and a ladder every 30 m. |
| **Beach** | `bay` | south of the mole: x 247.5 → 344, z −344 → −150 | −2 | 0 → 9 m | Dry sand falls 1:20 from the road, the waterline is at x 287.5, and the bed drops 1:5 past 0.6 m of water (a step beach). The wet-sand band follows the swell. |
| **Open sea** | `bay` | east of the city edge x = 344 to x = 1100, z ±516 | −2 | 9 → 30 m | Full wind waves. The **physics border stays at x = 344.5**, so the far sea is drawn but not reachable (see Limits). |
| **Canal** | `canal` (river) | x 153 → 247.5, z 164 → 174 (the docks' south row) | −2 | 3 m | It has stone walls and a 0.35 m/s current to the harbour. It passes under **two road bridges** at x = 192 and x = 240 (decks, sidewalks, parapets and beams), and opens into the harbour through a gap in the quay. The decks are 0.45 m thick, so from the canal a span shows daylight over the water. |
| **Pond** | `pond` (lake) | Mallowmere Park, ellipse at (24, 168) | curb − 0.25 | 1.6 m bowl | It has a heightfield bed (0.5 m cells) with a lawn bank that rises a quarter metre clear of the water, and you can walk out. The water is dark olive, clear only at the edge, so the sky's sheen shows on it, and the lawn runs a hand's depth under the water (a wet-grass margin). |
| **Lido** | `lido` (pool) | park south row, (−72, 216) ±10 × ±4.5 | 0 | 1.2 → 2.2 m | It has tiled walls, a deck, 6 loungers and 2 umbrellas. The deep end is a bluer cyan than the shallow end. Climb out with Space at the edge. The walls stand 3 cm inside the lawn's cut, so the cut's edge never shows through them (the fourth blind review saw a green strip there). |
| **Fen** | `fen` (lake, style swamp) | park, (−216, 216) ±14 | 0.05 | 0.15–0.7 m | It has a noise heightfield with hummocks and reed clumps, and a rounded, irregular waterline inside a lawn-coloured bank. Its water is murky and nearly still, with no foam. |

Roads keep their colliders, and no lane, ramp or highway support moved: the highway supports in the bay reach down to the
bed. Tile streaming is unchanged. The ground slab became 14 pieces around the cut-outs, and the beds are separate static
bodies (box compounds, plus Jolt heightfields for the pond and fen).

## Runtime hooks

- **`stepWorld`** (every fixed 1/120 step): `water.beforeStep(dt)` runs before `player.beforeStep()`.
  - It advances the water clock.
  - Every 12 steps it scans for cars that reached a body.
  - It applies buoyancy and drag to cars in the water.
  - The world clock only moves in fixed steps while the game simulates, so wave state is deterministic for replay and
    checkpoints. `capture()`/`restore()` are on `water.world`.
- **`frame`**: `water.tick(now)` advances the clock by real time when nothing simulates. It returns true when the water
  wants a redraw.
  - Idle redraw rates: 30 Hz on HIGH, 24 on MEDIUM, 15 on LOW, and none on MINIMAL.
  - It only asks for a redraw while a body is within the tier's view range: 210, 140, 95 and 60 m.
  - Away from the water the idle cost is one bounds check per frame.
- **`simulate` and `active`** also include `water.active`, which is true while the player swims or a car is still moving
  in the water.
  - A car that comes to rest on the bed (flooded, or standing in the shallows) for 3 s stops taking forces, so Jolt can
    sleep it.
- **`render`**: `water.render(dt, now)` runs after the game's lighting and fog. It updates the sun direction and colour,
  sky and horizon, the surface LODs, and the underwater fog and tint.
- **`setTier`** calls `water.setTier(name)`. **Load** compiles every water program through `water.prewarm()` next to the
  weather prewarm.
- `?water=off` turns it off at runtime. The layout stays, so the holes remain.

## Player

The player uses the GameSystems swimmer (`createSwimmer`); `swim-player.js` moves the capsule for it.

| Mode | When | Movement | Clip |
|---|---|---|---|
| dry | feet dry | normal | walk set |
| wading | water at the feet | walk speed × (1 − 0.6 × depth / 1.3 m) | walk set |
| swimming | water column > 1.3 m | 1.25 m/s, 2.05 with Shift; floats on a damped spring at the waterline (rides the waves) | `swim` moving, `tread` still |
| diving | **C held**, or the head goes under | 1.15 m/s; C sinks, **Space** rises, otherwise a slow drift up | `dive` |
| drowning | breath ran out (about 32 s under) | sinks slowly | `dive` |

- **Breath**: one full breath lasts 32 s under water and comes back in 6 s in the air. `swim:breath-low` fires at 25 %.
  - Each second of drowning emits `swim:drowning`, and combat takes 9 health per tick (`cause: 'drowning'`).
- **Climbing out**: W towards a quay wall, pool edge or canal side, then Space, pulls the swimmer out. This also works
  while wading (the lido's shallow end). The edge needs a walkable top and head room.
  - **Hauling out** works over an edge at most 0.75 m above the water (the lido, the pond and fen banks). It follows the
    GameSystems `climb` clip's timeline, `CLIMB_PHASES`. The game moves the body between the clip's `CLIMB_EDGE`
    heights, steadily within each phase:
    - reach (0.25 s): the hands go up onto the edge while the body settles with the edge 1.5 m over the feet. It also
      draws the body in until its axis is 0.36 m from the wall face, because a climb can start up to 0.9 m out;
    - press (0.45 s): the body rises until the edge is 0.85 m over the feet;
    - knee (0.25 s): a knee comes onto the edge and the body rises clear of it;
    - stand (0.3 s): the body steps forward.
    
    The climb turns the body to face the wall square on, whatever angle the swimmer came at it, so the hands land
    side by side on the edge. The clip solves the arms (two bones, on the avatar's rig) to put the hands on the edge,
    0.45 m in front of the body.
    The hands stay there from the end of the reach to the end of the press, and a GameSystems test checks it with forward
    kinematics: within 4 cm.
  - **Ladders** climb anything taller, up to 2.5 m. That covers the quays, the headland, the canal walls and the mole.
    - There are 22 ladders, every 30 m along those faces, kept clear of the bridges. Each is two rails, rungs and a
      hoop over the edge, drawn as batched structure boxes (no extra draw calls).
    - Space within 1.1 m of a ladder snaps the swimmer onto it. The body climbs at 1.05 m/s, playing the `ladder` clip
      (hand over hand), until the edge is at the shoulders, and then hauls out over the top as above.
    - Elsewhere a wall that high says "no ladder", and the swimmer swims along to one. The first blind reviews saw
      a swimmer rise up a 2 m quay face standing on nothing.
  - A Space press keeps reaching for 0.3 s, so pressing just before touching the wall still climbs.
  - `swim:climb { ladder }` fires when a climb starts. `inspect().climbTry` records why the last press did or did not
    climb, and `inspect().climbPhase` shows the current phase.
- **Soaking** (the wet-clothing hook): `water:soaked { regions: { feet, legs, torso, arms, head } }` fires when any region
  changes by 0.1. Regions under water soak in about 0.6 s, dry in 180 s, and rain soaks the upper body slowly.
  - C16's wardrobe already listens (`people/player-look.js`, `soakToWetness`): a swim darkens the player's clothes up
    to the waterline, and they dry over time.
- **Splashes and wake**: entering the water calls `world.disturb`. So does every stroke (each 0.31 s), as a light `wake`
  ring at the feet (strength 0.4, 1.8 s). Stronger and longer-lived rings piled into a white patch over the legs. This drives the rings on the surface, the wake trail behind a swimmer, and the pooled droplets.
- The clips are the procedural `SWIM_CLIPS` fallback. The avatar is lifted so the clip's waterline sits on the moving
  surface where it is drawn.
- **Input change**: C was already "takedown / look back". On foot it is now also held, so it dives in the water. The
  takedown still fires on the press.

## Cars

- **Buoyancy**: 16 points fill the chassis box (2 × 2 × 4). Each point is a cube of `volume / 16`, with linear and
  quadratic drag relative to the current, plus angular drag.
  - `volume` comes from `createFlooding`: a solid 0.35 m³ plus the cabin air, which is 40 % of the chassis box. For the
    Aster that is 3.7 m³ of air, about 4 m³ in all, so it floats at about 40 % submerged.
- **Flooding**: water comes in while the door-seal line (the chassis floor + 0.3 m) is under. The rate is √head over 16 s
  with a 1 m head.
  - The car floats about 20 s, settles, sinks nose-first and lands on the harbour bed in about 25 s (Node sim of the
    Aster dropped off the quay).
- **Stall and damage**: when the intake goes under (behind the grille, 0.7 m above the car root), the engine stops with
  `core.stop(id, 'water')` ("Water got into the engine.").
  - The engine stays stopped while the intake is under.
  - Body damage of 0.18 hits the engine zone, `cause: 'water'`, once per soaking.
- **Events** (host bus, `id` = car id): `water:enter` / `water:exit` (plus a splash `disturb`), `water:flooding`,
  `water:intake` (the vehicle-damage hook), `water:flooded`, `water:drained`.
- **Wake**: a floating car moving over 0.8 m/s writes `wake` disturbances.
- **Hooks added to `vehicles/index.js`**:
  - `forEachBody(visit)` gives each car with a physics body as `(id, handle, model dynamics)`.
  - `stall(id, reason)` is the other one.
  - Damage goes through the existing `damageBodies`.

## Rendering and tiers

Each tier sets render budgets only. The waves, queries, buoyancy and swimming are identical on every tier, so tiers never
change outcomes. Minimal and low have no refraction, so the surface blends over the bed; it tints the bed with each
style's bed colour (`looks`, taken from the layout's beds), so the lido stays cyan and the pond olive on every tier.

| | MINIMAL | LOW | MEDIUM | HIGH |
|---|---|---|---|---|
| Surface vertex spacing (near LOD) | 2 m | 1.5 m | 1 m | 0.8 m |
| Detail normals | 0 | 1 | 2 | 3 |
| Shoreline and object foam, sun glint | — | yes | yes | yes |
| Rain ripples | — | — | yes | yes |
| Reflection (sky, Fresnel) / refraction (screen copy) | sky only | sky only | yes | yes |
| Caustics on the bed | — | — | — | yes |
| Splash droplets (pool) | 0 | 0 (rings only) | 128 | 256 |
| Idle redraw near water | none | 15 Hz | 24 Hz | 30 Hz |

- The surface is **one program for every body**. Styles are uniforms: sea, harbour, canal, pond, pool and swamp.
- **Foam follows the place.** Each style has its own shore swash and wall-lip strength (none on the pond, pool and fen;
  a little on the canal), and whitecaps follow the local wave energy, so the sheltered harbour has far fewer than the sea.
- **Foam lips.** The quay faces, headland walls, canal walls, the mole and every highway support standing in the bay are
  obstacles (`city.water.obstacles`); the 12 edges nearest the camera get a foam lip, and the walls and supports have a
  wet band at the waterline. A solid line of foam runs in the last 0.2 m against each face, so a quay wall seen up close
  (from a ladder) has a white join rather than a hard seam (the fifth blind review).
- **Lawn banks.** The pond and fen beds turn to the lawn colour just above the waterline per pixel (the bed material's
  `bank`), so the edge of the lawn follows the bed's contour. Blending it in the vertex colours drew a saw-tooth dark rim
  along the 1 m grid (the second blind review).
  - In the rain a bank darkens with the lawn round it: the game passes the weather's wet-surface level to
    `beds.setRainWetness` each frame. Before, the bank kept its dry colour and showed as a pale patch round the fen in a
    storm (the fourth blind review).
- **Light.** The colour scattered out of the water follows the sun's strength, so under storm cloud or at night the water
  dims with the scene instead of glowing; rain also greys the reflection.
- **Sheen on small still water.** Each look has a `sheen`: the pond (0.75) and the fen (0.25) mirror more sky than the
  Fresnel term gives, falling off steeply toward straight down (`sheen × (1 − cos θ)²`). From the park camera that is
  about 0.18 at the pond's near side, 0.34 in the middle and 0.6 at the far rim. The near side and middle show the olive
  body and its depth, and the far rim takes the sky. Sea, harbour, canal and pool keep pure Fresnel (sheen 0).
  - With no sheen or a weak one (0.16), the fourth and fifth blind reviews read the pond as a dark hole or a grey hollow.
  - With an even one (0.7 everywhere), the sixth read the pond and the fen as pale grey slabs.
- **Murky water darkens with depth.**
  - Murky water (the pond, the fen and the harbour) fades to its deep colour within a metre or two, so the middle of
    the pond reads darker than its rim.
  - The pond and fen beds take the depth tint over 1.1 m, not 3 m, and draw caustics at 0.3 and 0.1 strength. The
    third blind review read the pond as a sunlit lawn, bright in the middle.
  - The GameSystems `pond` look is an olive green (shallow `#5f6b2f`, deep `#2f441c`), saturated enough that the sky's
    sheen leaves it olive rather than grey. It is clear only in the first hand's depth (clarity 3.4).
  - The `swamp` look (the fen) is a lighter brown-green (`#6f6c43` to `#55553c`), so the hand-deep fen does not read as
    deep as the pond's middle.
  - Bank colours run 0.14 m under the waterline, so the pond's edge is wet grass, not a ring of bare bed.
- **Rain rings on any water.** Where a rain ring is drawn, the surface also lightens toward a pale grey between the
  sky's reflection and the foam colour. This makes the rings show on the dark pond, the fen and the bright pool, not
  only in the glossy harbour. Rain streaks are
  hidden while the camera is under water.
- **Highway supports** standing in the beach and the bay get two graded concrete wet bands, not a black skirt.
- **Seen from below**, the surface outside Snell's window (total internal reflection) is the underwater fog colour. Before,
  it was a grey slab that met the fog wall in a hard seam.
- **Under water** a fog-coloured backdrop is drawn first, so a ray that misses every mesh shows the water's fog, not the
  sky. three applies fog after tone mapping and encoding, so the backdrop encodes its colour for the target it draws
  into (GameSystems 9ddaf17); written linear it was darker than the fogged surface and bed around it and showed as a
  dark band at the horizon while diving.
- **The camera never straddles the surface.** Diving under the beach, the chase camera sat a few centimetres under the
  moving surface, and its near plane cut the surface: the top of the view showed the sky above a dark seam while the
  underwater fog was on (the first blind review's "stripe"). The render hook calls GameSystems `keepCameraClear`, which
  keeps the camera 0.3 m on the side of the surface it came from and lets it cross once the chase rig takes it past
  that band. The player smoke asserts it on every tier.
- Tiles are 96 m with 3 distance LODs, built within a 2.5 ms budget per frame. Each tile is one draw call when it is in
  the frustum.
- **Far water is filtered in the drawing only.** Each wave fades from the drawn surface once the mesh spacing or the
  pixel footprint along it is too coarse to carry it (`waveWeight` in GameSystems `waves.js`); detail normals, rain
  ripples, foam lace and glitter fade by the screen footprint. Without it the open sea and the beach shallows showed
  stripe and ring moiré on every tier. Near the camera every weight is 1 on low, mid and high, so there the drawing is
  the query; minimal's 2 m mesh draws the shortest (6 m) wave at about 0.8.
- The underwater overlay is a raw shader, so the program prewarm compiles is the one it uses after any light, shadow or
  tone-mapping change (it linked mid-dive on minimal and low before).
- The beds use one `MeshStandardMaterial` per still level (4) with the bed patch: the wet band, depth tint and caustics.
  There are 6 bed meshes.
- The water fog and tint under water come from the scene fog and an overlay. `water:camera { underwater, depth, body }`
  fires when the camera crosses the surface; this is **the muffled-audio hook**.
- Counts and frame times are in [Evidence](#evidence).

## API for the boats lane (VEHICLE_SYSTEM_DIRECTION_2026-12.md §11)

In OpenCity, `createCityWater` returns `{ world, buoyancy, swim, … }`; `world` is the GameSystems water world. Pass
`water.world` (or the adapter itself; the queries are forwarded) to `createBoatDynamics({ …, water })` in `main.js`. The
world is already bound to Jolt (`world.attachPhysics(adapter)`), so `world.buoyancy` is ready.

| §11 | GameSystems water | Notes and deviations |
|---|---|---|
| `sampleSurface(pointsXZ, t, out)` | `world.sampleSurface(xz, t = world.time, out)` | **Stride 4**: `out[4i] = height`, then the normal x, y, z. A dry point gives **NaN** height and an up normal. Returns the count of wet points. It is the function the shader draws, with Newton inversion, so a hull sits on the drawn waves (far from the camera the drawing drops waves too short for its mesh and pixels; the physics keeps them). |
| `getSurfaceHeight(x, z, t?)`, `getSurfaceNormal(x, z, t?)` | same | NaN height on dry land. |
| `getDepth(x, z)` | same | **Still-water depth**: level − bed, 0 on land. Add the wave height from `getSurfaceHeight` when needed. `getBedHeight(x, z)` gives the bed height. |
| `getFlow(x, z)` | `getFlow(x, z, out = [0, 0])` | Returns `[vx, vz]`. The canal flows 0.35 m/s east (channel profile); the bay has none. |
| `bodyAt(x, z)` | same | Also returns `style` and `exposure`. |
| `isUnderwater(point)` | `isUnderwater([x, y, z], t?)` | Also `immersion(point)` gives metres under (negative above; NaN off the water or inside the bed). |
| `disturb({ x, z, radius, strength, velocity })` | same, plus `kind` (`ring`, `wake`, `splash`) and `life` | **Visual only** (rings and droplets); it never moves bodies. At most 256 live, and the oldest drop first. |
| `buoyancy.applyPoints(body, points, opts)` | `world.buoyancy.applyPoints(handle, points, { volumePerPoint \| volumes, linearDrag, quadraticDrag, angularDrag, dt, mass, id, density, apply })` | Points are body-local, `[[x, y, z]]` or flat. Returns `{ submerged, volume, buoyancy, center, wet, depth, surface, force, torque }`. Call it before each fixed step; the forces last one step. `id` gives enter / exit events and splashes. `createFlooding` models per-section ingress (one per hull section). |
| `setQuality(tier)` | `world.setQuality(tier)` | **Render budgets only.** Physics and rendering use the same waves on every tier, which is stronger than "agree per tier". |

- **Deterministic**: no `Math.random`, `Date.now` or `performance.now` in the core; waves and bodies are seeded. The state
  is the clock, the eased sea state and disturbances (`capture` / `restore`).
- **120 Hz safe**: queries are pure, and `step(dt)` accepts any dt.
- **Batched**: one `sampleSurface` per hull.
- **Node**: the core and buoyancy run headless. GameSystems tests: `water-core.test.js` (14) and `water-adapters.test.js`
  (5).
- **Grounding and beaching**: the beach is a step beach. The bed is 1:20 to 0.6 m deep, then 1:5 to the 9 m floor.
- **Limit for boats**: the physics border wall is at x = 344.5, and the open sea beyond it is drawn only. To sail out,
  move the east border in `cityCollisionLayout` (`generate.js`, `borders`) and extend the bay bed collider in `layout.js`.
  That is one constant; it is left alone here to keep C15 from changing the city's play area.

## Coordination

- **Buildings lane, "B9" in its brief (piers, marina, port)**. It files its rows as `B9-n`, because GOALS B9 is replay.
  Its waterfront work is **B9-7**: a pier, marina berths, a boathouse, a port warehouse, lifeguard towers and beach kiosks.
  The coastline it waits for (B9_BUILDINGS_PLAN.md §10) is now real:
  - **Harbour**: `bay` north of the mole, quay wall at x = 247.5 from z −150 to 247.5, bed −9 m.
    - Docks lots on the east column face it on `+x`, so `waterfrontSites` can opt them in.
    - Keep clear of the canal mouth (z 164 → 174) and the mole (z −153 → −147).
  - **Beach**: south of the mole (x 247.5 → 344, z −344 → −150). Dry sand runs to x ≈ 287 and the waterline is at 287.5.
    Lifeguard towers and kiosks go on the dry sand.
  - **Piers or pontoons** are structures over the water. Add them through `add()` after `applyWater` (`expanded.js`),
    with their own colliders. Piles should reach `city.water.bedAt(x, z)`.
  - A **marina basin** can be a calmer shelter zone: append `{ shape, factor, murk }` to `city.water.shelter` before
    `createCityWater` runs. The harbour is 0.22 (murk 0.85) today.
  - **Piles and pontoon edges** get a foam lip when listed in `city.water.obstacles` (`{ type: 'circle', center,
    radius }`, `segment` or `rect`) before `createCityWater` runs.
  - `city.water.inHole(x, z, margin)` and `city.water.bedAt(x, z)` say where the water is. Both are non-enumerable.
  - The old "Brindle Basin" plane east of the docks is gone. It is drawn only in a city without water.
- **Weather lane (GameSystems `extensions/weather`)**: C15 changed one thing outside `extensions/water` (GameSystems
  c38fbfb). This is a deviation from "no edits to other lanes' code".
  - **What changed:** `tintFog` now takes the same cloud shade as `tintSky` (a shared `cloudShade(weather)`). Before,
    a storm darkened the sky but left the fog at its fair-weather grey.
  - **What that fixes:** far water and the far bridge were fogged to a grey lighter than the storm sky above them, which
    drew a hard bright band at the horizon (the fourth blind review's 2).
  - **What stays the same:** fair weather and night are unchanged. A GameSystems test holds a storm's fog within 0.05 of
    its sky per channel.
- **C14 animals**: `terrain.ground` is not water-aware. Animals can path into the cut-outs and stand on the beds. Use
  `city.water.inHole(x, z, 1)` to reject targets, or `water.world.getDepth` at runtime.
- **T1 transit**: `applyWater` runs just before the T1 transit structures in `expanded.js`. The two do not overlap.
- **Props and ragdolls**: the buoyancy helper takes any body. Props knocked into the water and ragdolls are not wired yet
  (see Left).

## Evidence

Everything is in [evidence/c15/](evidence/c15/):

- **Look target and rubric**: [LOOK_TARGET.md](evidence/c15/LOOK_TARGET.md).
- **Fixed-camera shots**: `baseline-{tier}.jpg` (a clean build before the water) and `after-{tier}.jpg`. The baseline has
  eight sites: sea, beach, harbour, canal, bridge, pond, lido and fen. The after sheets add two more: `under`, a camera
  4.5 m under the harbour looking up at Snell's window, and `quay`, the quay wall and a highway support meeting the
  harbour (wet bands and foam lips).
  - The baseline canal camera is inside a container block that the canal later replaced, so that tile shows the block.
- **Storm**: `storm-low.jpg` and `storm-high.jpg` (`?weather=storm`).
- **Player, real keys**: `player-{tier}.jpg`. It shows the beach, wading, swimming, diving and surfacing, the three
  climb-outs (lido deep end, lido shallow end, quay wall, each mid-pull and out), and a car off the quay (splash,
  floating, sunk).
- **Key frames** at 960 px: `key-*.jpg`.
- **Scores and blind reviews**: [REVIEW.md](evidence/c15/REVIEW.md). Seven separate reviewers scored the sheets in turn; the
  seventh, on these sheets, passed them with notes (no 2s, twelve 3s).
- **Frame times**: [bench.md](evidence/c15/bench.md).

Runs (R3 GPU farm, all on the RTX 5090; the full PNGs stay under `test-results/c15/`):

| Run | Job | Result |
|---|---|---|
| `--player`, all tiers | `jmxbadm1064dd` | 32 of 32 checks pass: wade then swim, dive (the camera clear of the surface, under water), surface, three climb-outs, the car, and no program linked during any of it. The game holds still for the climb frames: the ladder frame 0.7 s up the ladder, the pull frames 0.22 s into the press |
| `--shots`, all tiers, ten sites | `jmxbatwa94272` | pass: no program linked while the camera visits every site |
| `--shots --weather=storm`, LOW and HIGH | `jmxbatwa94272` | pass |
| `--bench` A/B, all tiers | `jmxb7dzje50cd` / `jmxb7eiwe75f2`, back to back on the merged tip (master 20e90de, GameSystems 2238387) | at most +0.1 ms at p50; at most +0.1 ms at p95, except MEDIUM drive +0.3 and HIGH drive +0.2; the mean rises 0.04 to 0.14 ms; 4 to 12 more draw calls. The same after job ran `--player` and `--shots` on every tier: all pass |

Unit tests: 19 in GameSystems (`water-core`, `water-adapters`) and 8 in OpenCity (`water-layout`), all in `npm run ci`.

The car part of `--player` needs a GPU. Under SwiftShader the game runs at about 3 fps and the car never builds speed
off the quay.

## Left

- **Sea beyond the physics border**: drawn, not reachable (see the boats note).
- **Props and ragdolls in water**: not wired. `world.buoyancy.applyPoints` with `boxPoints` / `capsulePoints` is ready.
  The props system needs a list of its live bodies.
- **Muffled audio**: `water:camera` fires, but nothing drives a low-pass on the mixer yet. The radio
  already has one (`sound/radio.js`); the master bus does not.
- **NPCs**: pedestrians never path into water. A pedestrian thrown into the harbour falls to the bed (no swim).
- **Authored swim clips**: the procedural fallback is used. Authored clips can replace `SWIM_CLIPS` by name.
- **Burning cars** that sink are not put out by the water.
- **Steps**: the lido has no steps or ladder. Its edge is low enough to haul out over, which is what Space does.
- **Look items the third blind review scored 3 and C15 did not change**:
  - At minimal, the beach water fades into fog.
  - The canal is one depth across: a channel bed profile would no longer match its box colliders.
  - The lido's floor and walls are plain cyan with no tile pattern.
  - In fair weather the open sea has no long swell.
- **Look items the fourth blind review raised and C15 did not change**:
  - **Harbour:** it is darker and greener than the sea but not visibly calmer from its camera. The short chop sets the look.
  - **Minimal and low beach:**
    - the shallows are grey-beige, not turquoise, because there is no refraction on those tiers;
    - a thin white diagonal line crosses the water at the frame's right edge.
  - **Pond and fen shores:** a soft fade into the lawn, with no visible wet margin.
  - **Splash droplets** at mid and high are round soft discs, with no spray sheet.
  - **Swim frames:** the swim clip catches an awkward arm on two tiers.
  - **Quay ladder at minimal:** a pale wedge shows under the climber.
  - **Canal:** there is no planar reflection, so the bridge is not mirrored in it and the water under the deck is as
    bright as open water.
  - **Sun glint:** no frame catches one.
- **Look items the seventh (final) blind review scored 3** (it passed with notes: no 2s, twelve 3s):
  - **Pond:** in calm weather it reads as an even grey-green lid rather than a bowl: no darker middle, and the rim
    reads as a bevelled lip, not a wet bank. In the storm the overcast reflection and the rain rings turn it pale,
    nearly white. There is no planar reflection; the sheen mirrors the sky colour only.
  - **Fen:** in calm weather it reads as a mud patch; only the storm's rain rings show it is water.
  - **Climb-outs** leave the surface undisturbed where the body breaks the water (lido and quay ladder).
  - **Wake:** no still shows a wake trailing a moving swimmer or car; the stroke and hull rings read as rings.
  - **Canal bridge:** from the canal camera the headroom under the deck is a thin dark slot.
  - **Sea and harbour** still share one ripple scale in the stills, and no frame shows sun glint.
  - **Rain rings** also land on the lido's diving boards and deck (the weather lane's, see below).
- **Rain rings on the ground**: the weather lane's wet-surface hook draws its ring splashes on every patched material,
  so they also land on tree crowns, the lawn and the paving (the fifth blind review). That is GameSystems
  `extensions/weather`; C15 did not change it.
- **Storm puddles** on the roads are the weather lane's (GameSystems `extensions/weather`). Its own tuning (b9056f8,
  "puddles cover less and reflect less") is in the vendor lock; C15 did not change the puddles.
- **Breakwater**: the look target asks for one between the harbour and the swell. Only the mole on the south side is
  built; the harbour is open to the sea on the east, and its calm comes from its shelter zone (0.22), not from a wall.
  The second blind review noted that no breakwater shows from the harbour camera.
