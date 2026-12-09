# C15 water: scores and blind reviews

The rubric and look target are in [LOOK_TARGET.md](LOOK_TARGET.md): each item is scored 1–5 per place. A pass needs 4
or more everywhere, and any 2 or less blocks. The pictures are the sheets in this folder (`after-*`, `storm-*`,
`player-*`, `key-*`), taken on the RTX 5090 through the R3 GPU farm.

Seven blind reviews ran, each by a new, separate agent. Each one saw only LOOK_TARGET.md and the images, never the code
or the notes. After each review the findings were fixed, the sheets were taken again, and a new reviewer scored the new
sheets.

| Round | Sheets from | Verdict | 2s | 3s |
|---|---|---|---|---|
| 1 | first full run | **BLOCK** | 1 (fen shoreline) | 11 |
| 2 | after round-1 fixes | **PASS WITH NOTES** | 0 | 11 |
| 3 | after round-2 polish | **BLOCK** | 3 (pond depth, storm puddles, climb-out) | 17 |
| 4 | after round-3 fixes | **BLOCK** | 3 (pond sky, fen sky, storm horizon) | 7 |
| 5 | after round-4 fixes | **BLOCK** | 1 (pond sky) | 9 |
| 6 | after round-5 fixes | **BLOCK** | 2 (pond depth, fen depth) | 11 |
| 7 | after round-6 fixes (the sheets in this folder) | **PASS WITH NOTES** | 0 | 12 |

## Author scores (the sheets in this folder)

The lane's author scored the final sheets on the RTX 5090: `after-*` and `storm-*` from job `jmxbatwa94272`, and
`player-*` from job `jmxbadm1064dd`.

| Place | 1 Depth | 2 Shore | 3 Waves/calm | 4 Sky/Fresnel/fog | 5 Integration | 6 Weather | 7 Under | 8 Interaction | 9 Tiers |
|---|---|---|---|---|---|---|---|---|---|
| Sea | 4 | n/a | 3 | 4 | 4 | 4 | 4 | 4 | 4 |
| Beach | 5 | 4 | 4 | 4 | 4 | 4 | n/a | 4 | 3 |
| Harbour (+ quay) | 4 | n/a | 3 | 4 | 3 | 4 | 4 | 4 | 4 |
| Canal / bridge | 3 | 4 | 4 | 4 | 4 | 4 | n/a | n/a | 4 |
| Pond | 4 | 3 | 4 | 4 | n/a | 4 | n/a | n/a | 4 |
| Lido | 4 | n/a | 4 | 4 | 4 | 4 | n/a | 4 | 4 |
| Fen | 4 | 3 | 4 | 4 | 4 | 4 | n/a | n/a | 4 |
| Under water | n/a | n/a | n/a | 4 | n/a | 4 | 4 | n/a | 4 |
| Rain / storm | n/a | n/a | n/a | 4 | 3 | 4 | n/a | n/a | 4 |
| Interaction | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 4 | 4 |

The 3s:

- **Sea, waves (3).** From the fixed cameras the short chop carries most of the shading. The long swell is there (it
  moves the beach's swash and floats the car), but it barely reads in a still frame from 20 m up.
- **Beach, tiers (3).** Minimal and low have no refraction, so the shallows are grey-beige rather than turquoise over
  sand, and the game's own fog (the same in the baseline) washes the far sea out from this camera.
- **Harbour, waves (3).** It is darker and greener than the sea, and its shelter cuts the wave height. From its camera,
  though, the short chop looks much like the open sea's.
- **Harbour, integration (3).** The quay faces have their wet band, foam lip and ladders (`key-high-quay`, and from the
  water in the climb-out tiles). The harbour camera looks over the road edge and cannot see them. There is no
  breakwater on the east side (see C15_WATER_NOTES, Left).
- **Canal, depth (3).** The canal is one depth across. It darkens toward the bridge, but not toward its middle.
- **Pond and fen, shore (3).** The lawn fades into the water, with no visible wet margin or bank.
- **Storm, integration (3).** The weather system's road puddles still draw as a dark camouflage pattern on the causeway
  deck (`key-storm-high-sea`). They belong to the weather lane, not to C15.

## First blind review: BLOCK

| # | Item | sea | beach | harbour | canal | bridge | pond | lido | fen | under water | interaction |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Depth read | 4 | 5 | 3 | 3 | 4 | 4 | 4 | 3 | - | - |
| 2 | Shoreline | - | 4 | - | - | - | 3 | - | **2** | - | - |
| 3 | Wave scale and calm | 3 | 4 | 3 | 4 | 4 | 4 | 5 | 4 | - | - |
| 4 | Sky, Fresnel, glint, fog | 4 | 4 | 4 | 3 | 4 | 3 | 4 | 3 | - | - |
| 5 | Integration | 3 | 4 | 3 | 4 | 4 | 4 | 5 | 3 | - | - |
| 6 | Weather response | 4 | 4 | 4 | 3 | 3 | 3 | n/a | 3 | - | - |
| 7 | Under water | - | - | - | - | - | - | - | - | 3 | - |
| 8 | Interaction | - | - | - | - | - | - | - | - | - | 4 |
| 9 | Tier ladder (once) | 3 | | | | | | | | | |

It blocked on the fen: "a rectangle cut into the lawn with straight edges and a visible dark vertical side wall". Its
top three were the fen's edge and colour, the quay and pillar waterlines (with the harbour no calmer or greener than the
sea), and a bright stripe across the under-water view.

What changed after it:

| Finding | Fix | Where to see it |
|---|---|---|
| Fen is a rectangular pit with straight edges and a dark side wall; the water reads as grey-white mud (items 1, 2, 5) | The fen bed is a rounded box SDF with a noisy rim, so the waterline wanders and the corners are dry. The cut-out's edge is at lawn height all round (no wall). The bank shades to lawn above the waterline. The fen is olive-brown (`#4f5034`) with no shore foam and no crest foam. | `key-high-fen`, `after-*` fen |
| Pond has a white foam ring (item 2) | Foam is per style now (`shoreFoam`, `edgeFoam` in `WATER_LOOK`): pond 0 / 0.1, pool and swamp 0. The bank goes to lawn above the waterline. The bed's wet band and swash follow the body's own exposure, not the sea's swell. | `key-high-pond` |
| No foam lip or wet line at quay walls and pillars (item 5) | The layout lists quay walls, canal walls, the mole and every highway support in the water as obstacles. The shader draws a foam lip along the 12 nearest (a pulse with the waves, at least a few pixels wide at grazing angles). Quays and supports get a dark wet-stone band from 0.6 m below to 0.5 m above the waterline. | `key-high-quay`, `key-high-harbour` |
| Harbour no calmer, darker or greener than the sea (items 1, 3) | The harbour shelter factor went from 0.35 to 0.22 and carries `murk 0.55`: murk shortens the light path and pulls the scatter colour to silt green. Crest foam needs wave energy (`smoothstep(0.35, 0.8, …)`), so the harbour has none. | `key-high-harbour`, `key-high-sea` |
| Under water: a bright stripe across the view; no Snell's window (item 7) | Three causes, three fixes. (1) The sky showed between the far bed and the fog: a full-screen backdrop in the under-water fog colour now draws first. (2) The diving chase camera sat a few centimetres under the moving surface and its near plane cut it (sky above a dark seam): GameSystems `keepCameraClear` keeps the camera 0.3 m clear, on the diver's side. (3) The backdrop wrote its colour linear while three's fog is encoded, so a dark band stayed at the horizon: it is now encoded for its target. The surface from below shows a sky window inside the critical angle and is dark outside it. | `key-high-under`, `key-high-diving`, `player-*` diving |
| Rain rings not visible on canal and pond; storm water only greyer (item 6) | Rain ring cells are 2.4 m in a far band as well as the near 0.6 m ones, so they read at camera distance; rain greys the reflection. | `key-storm-high-canal`, `storm-high` |
| Storm fen shows white foam on still water (item 6) | Same per-style foam: the swamp has none. | `storm-high` fen |
| Canal and pond look matte (item 4) | Water light now scales with sun strength and sky brightness, so storm water no longer glows and calm water keeps its Fresnel range. | `after-high` canal, pond |
| Sea shows uniform small ripples, no swell (item 3) | Chop scales with wave energy (`0.1 + 0.9 × exposure`), so sheltered water is smoother and the sea's long swell carries the shading. | `key-high-sea` |
| Minimal: water washes out in fog (item 9) | Not changed. The fog on MINIMAL is the game's own and is the same in the baseline; MINIMAL draws the same water under it. | `after-minimal` vs `baseline-minimal` |
| Lido hidden by a tree in storm shots (item 6, n/a) | The lido camera moved up and in front of the pool (eye x −92 → −72, height 5.5 → 8.5 m), so the tree no longer hides it in any sheet, storm included. The baseline lido tile keeps the old camera. | `storm-*` lido |

## Second blind review: PASS WITH NOTES, and what changed

A new reviewer (a separate agent, the same brief: only LOOK_TARGET.md and the 27 images, no code or notes) scored the
sheets after the first round of fixes. No score was 2 or less; eleven cells scored 3.

| Place | 1 Depth | 2 Shore | 3 Waves/calm | 4 Sky/Fresnel/fog | 5 Integration | 6 Weather | 7 Under | 8 Interaction | 9 Tiers |
|---|---|---|---|---|---|---|---|---|---|
| Sea | 4 | n/a | **3** | 4 | 4 | 4 | n/a | n/a | 4 |
| Beach | 4 | 4 | 4 | 4 | 4 | 4 | n/a | n/a | **3** |
| Harbour (+ quay) | 4 | n/a | **3** | 4 | **3** | 4 | n/a | n/a | 4 |
| Canal / bridge | 4 | n/a | 4 | 4 | 4 | 4 | n/a | n/a | 4 |
| Pond | **3** | **3** | 4 | 4 | n/a | 4 | n/a | n/a | **3** |
| Lido | 5 | n/a | 4 | 4 | 4 | 4 | n/a | n/a | **3** |
| Fen | 4 | 4 | 4 | **3** | 4 | 4 | n/a | n/a | 4 |
| Under water | n/a | n/a | n/a | n/a | n/a | 4 | 4 | n/a | 4 |
| Rain / storm | n/a | n/a | 4 | 4 | 4 | 4 | n/a | n/a | 4 |
| Interaction | n/a | n/a | n/a | n/a | n/a | n/a | n/a | **3** | 4 |
| Tier ladder | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | **3** |

Its top three, and what was done:

| Finding | Change | Where to see it |
|---|---|---|
| 1. Climb-out shows an arms-out pose with no grip on the edge; one medium dive frame looks like a walk on the bed (item 8) | The climb-out plays a new GameSystems `climb` clip: both hands planted on the edge, the chest over it, one knee coming up. The medium dive frame is the dive clip pitched head-down mid-descent (the feet are well above the bed); not changed. | `player-*` 9, 10, 11 pull tiles, `key-high-climb-quay` |
| 2. Colours drift between tiers: the lido is pale on minimal and low, the pond mint on medium and high, olive below (item 9) | Minimal and low have no refraction, and blending can scale the bed behind only by one number, so the bed went through untinted. The bed now passes at the weakest channel and the rest of its tint comes from the body's bed colour, so the lido is cyan on every tier. The pond look is olive (blue absorbed first) with olive-tinted banks under water, on every tier. | `after-*` lido and pond |
| 3. The harbour looks like the sea; no long swell; no foam lip at the quay (items 3, 5) | The harbour's murk went from 0.55 to 0.85 (greener and cloudier), and chop now follows the square of the local wave energy, so sheltered water is much flatter than the open sea. The quay's waterline is hidden under the road edge from the harbour camera (the lip shows in `key-high-quay` and from the water in the player tiles). No breakwater along the east side: the harbour is open to the east by layout, with the mole on the south (see C15_WATER_NOTES). | `key-high-harbour`, `key-high-sea` |

Also changed: the pond's saw-tooth dark rim (item 2). The lawn bank was blended in the bed's vertex colours, so on the
1 m grid the change from bed to lawn snapped to triangle edges. The bed material now turns to the lawn per pixel just
above the waterline (GameSystems `beds.apply({ bank })`), so the edge follows the contour (`key-high-pond`, `after-*` pond
and fen). The pull frames of the climb-outs are now taken once the climb clip has blended in (0.3 s into the climb, game
time), not at the first frame of the climb.

Other things it saw, not changed in this lane:

- Rain-ring marks on lawns and the pool deck in the storm (`storm-high` pond, fen, lido): the weather system's wet-ground
  ripples, not the water.
- Black blotches on the highway deck in `storm-high` sea and a dashed far deck in `key-storm-high-harbour`: the weather
  system's puddles on the deck (the water lies 2 m below it).
- A pale column under the near pillar in `key-high-sea`: the pillar's footing seen through shallow water near it.
- No sun glint in any frame: at 14:00 the sun is high behind the fixed cameras, so the glint falls outside their view.
- Splash droplets read as round blobs: they are billboards; a spray texture is left for later.

## Third blind review: BLOCK, and what changed

A third reviewer scored the sheets after the round-2 changes. Its scores held **three 2s and seventeen 3s**:

| Place | 1 Depth | 2 Shore | 3 Waves/calm | 4 Sky/Fresnel/fog | 5 Integration | 6 Weather | 7 Under | 8 Interaction | 9 Tiers |
|---|---|---|---|---|---|---|---|---|---|
| Sea | 4 | n/a | **3** | 4 | 4 | 4 | n/a | n/a | 4 |
| Beach | 4 | 4 | 4 | 4 | **3** | 4 | n/a | n/a | **3** |
| Harbour (+ quay) | 4 | n/a | 4 | 4 | **3** | 4 | n/a | n/a | 4 |
| Canal / bridge | **3** | n/a | 4 | 4 | **3** | 4 | n/a | n/a | 4 |
| Pond | **2** | **3** | 4 | **3** | n/a | **3** | n/a | n/a | 4 |
| Lido | **3** | n/a | 4 | 4 | 4 | **3** | n/a | n/a | 4 |
| Fen | 4 | 4 | 5 | **3** | 4 | **3** | n/a | n/a | 4 |
| Under water | n/a | n/a | n/a | **3** | n/a | **3** | **3** | n/a | 4 |
| Rain / storm | n/a | n/a | n/a | 4 | **2** | 4 | n/a | n/a | 4 |
| Interaction | n/a | n/a | n/a | n/a | n/a | n/a | n/a | **2** | n/a |
| Tier ladder | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | **3** |

It blocked on three things:

- **The pond** read as a sunken lawn: grass-coloured and brightest in the middle, with a dark outline ring and no sky.
- **Storm puddles** drew as black blotches on the roads.
- **The climb-out**: the character stood on the water in a run pose, with no hands on the edge.

Every finding, and what was done:

| Finding | Change | Where to see it |
|---|---|---|
| Pond: grass-coloured, bright in the middle, dark outline ring, no sky (items 1, 2, 4) | Murky water fades to its deep colour within a metre or two (the depth rate scales with clarity and murk). The GameSystems `pond` look is dark and clear only in the first hand's depth (clarity 1.8 → 3.4), so the sky's sheen shows on it. The pond bed takes its tint over 1.1 m and draws caustics at 0.3. The lawn bank runs 0.14 m under the waterline, so the margin is wet grass, not a ring of bare bed. | `key-high-pond`, `after-*` pond |
| Pond, fen and lido show no rain rings (item 6) | Where a rain ring is drawn, the surface leans toward the sky reflection, so the rings show on dark and bright water as well as the glossy harbour. | `key-storm-high-pond`, `key-storm-high-lido`, `storm-high` |
| Storm puddles render as black blotches; the causeway deck a camouflage pattern (item 5, the 2) | Not water: these are the weather system's road puddles (GameSystems `extensions/weather`, another lane). That lane's own tuning ("puddles cover less and reflect less", b9056f8) is in this build's vendor lock. C15 did not change the weather system. | `key-storm-high-harbour`, `key-storm-high-sea` |
| Climb-out: standing on the water in a run pose, no hands on the edge (item 8, the 2) | The haul-out is a one-shot clip on a fixed timeline (`CLIMB_PHASES`: reach, press, knee, stand). The game moves the body between the clip's `CLIMB_EDGE` heights on that timeline: the reach draws the swimmer in against the wall, then the body rises steadily. The clip reaches the hands to the edge with a two-bone solve on the avatar's rig, so they stay on it while the shoulders come forward over them (elbows back, then locked out). A GameSystems test checks with forward kinematics that the wrists stay within 4 cm of the edge through the press. The climb turns the body square to the wall, whatever angle the swimmer came at it; before, the wall's nudge turned a shallow-end climber to face the water. Walls taller than arm's reach (the quays, canal walls and mole) have ladders every 30 m (22 in all). The swimmer climbs them hand over hand with a `ladder` clip and then hauls out over the top. The pull frames are taken mid-press, the ladder frames on the ladder. The lido swims come at the wall at an angle, so the chase camera sees the climb from three-quarters, hands on the edge. | `key-high-climb-ladder`, `key-high-climb-quay`, `key-high-climb-lido`, `key-high-climb-lido-shallow`, `player-*` 9, 10, 11 |
| Swimmer leaves no wake; only the head above water when treading, arms stiff in a T (item 8) | Every stroke (0.31 s) leaves a `wake` ring of froth at the feet. Treading sits lower in the hips (waterline 1.55 → 1.42 hip heights), so the shoulders clear the water, and the arms scull forward and out, elbows soft. | `key-high-swimming`, `key-high-surfaced`, `player-*` 3, 5 |
| Under water: a hard seam where the grey underside meets the teal fog; no Snell's window from below in some frames (items 4, 7) | Outside Snell's window (total internal reflection) the underside is drawn in the underwater fog colour, so it meets the fog without a seam. The window's rim is sharper (smoothstep 0.645–0.685). | `key-high-under`, `key-high-diving`, `player-*` 4, 8 |
| Rain streaks drawn under water (item 6) | The weather's precipitation is hidden while the camera is under water. | `storm-high` under |
| Beach pillars end in a black skirt over the swash (item 5) | Highway supports standing in the beach and the bay get two graded concrete wet bands instead of a black one. | `key-high-beach`, `player-*` 1, 2 |
| Low tier throws splash droplets, which the target keeps for mid (item 9) | Low draws the rings of a splash or a wake, not its droplets (`WATER_BUDGETS.low.splashes` 48 → 0). | `player-low` 6 |
| Sea: no long swell in fair weather (item 3) | Not changed. The swell is there (it moves the swash and floats the car) but is long and low in fair weather; the storm shows it. | `key-high-sea`, `storm-high` sea |
| Minimal beach water fades into fog (item 9) | Not changed. The game's MINIMAL fog is the same as the baseline's. | `after-minimal` |
| Canal one depth across; lido floor without tiles; fen with little sky; harbour quay lip faint; no breakwater (items 1, 4, 5) | Not changed (see C15_WATER_NOTES, Left). A channel bed profile would no longer match the canal's box colliders. | |

## Fourth blind review: BLOCK, and what changed

A fourth reviewer scored the sheets after the round-3 changes. Its scores held **three 2s and seven 3s**:

| Place | 1 Depth | 2 Shore | 3 Waves/calm | 4 Sky/Fresnel/fog | 5 Integration | 6 Weather | 7 Under | 8 Interaction | 9 Tiers |
|---|---|---|---|---|---|---|---|---|---|
| Sea | 4 | n/a | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| Beach | 5 | 4 | 4 | 4 | 4 | 4 | n/a | 4 | **3** |
| Harbour (+ quay) | 4 | n/a | **3** | 4 | 4 | 4 | 4 | 4 | 4 |
| Canal / bridge | 4 | 4 | 4 | 4 | 4 | 4 | n/a | n/a | 4 |
| Pond | 4 | **3** | 4 | **2** | n/a | 4 | n/a | n/a | 4 |
| Lido | 4 | n/a | 4 | 4 | **3** | 4 | n/a | 4 | 4 |
| Fen | **3** | **3** | 4 | **2** | **3** | 4 | n/a | n/a | 4 |
| Under water | n/a | n/a | n/a | 4 | n/a | 4 | 4 | n/a | 4 |
| Rain / storm | n/a | n/a | n/a | **2** | n/a | 4 | n/a | n/a | 4 |
| Interaction | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 4 | 4 |
| Tier ladder | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 4 |

The round-3 blockers were cleared:
- the climb-out reads correctly at the quay ladder and at both ends of the lido;
- the storm puddles no longer stood out;
- the pond no longer read as a sunken lawn.

It blocked on three new things:

- **The pond and the fen** read as matte dark holes in the lawn, with no sky in them.
- **The storm horizon:** the far sea and the fogged bridge were lighter than the storm sky, so they showed as a hard bright band.
- **The lido:** a green strip showed inside the pool wall.

Every finding, and what was done:

| Finding | Change | Where to see it |
|---|---|---|
| Pond and fen: matte, no sky, charcoal centre (item 4, the 2s) | Each GameSystems look has a `sheen`, which mirrors more sky than Fresnel gives, most at grazing angles. The pond has 0.16 and the fen 0.14. The sea, harbour, canal and pool keep 0. | `key-high-pond`, `key-high-fen`, `after-*` pond and fen |
| Fen as dark as the pond's middle; the two look alike (fen item 1) | The `pond` look is a dark olive green (`#56613a` → `#33432a`). The `swamp` look is a lighter brown-green (`#6f6c43` → `#55553c`), with more murk and less clarity, so the hand-deep fen reads shallow and turbid. | `key-high-pond`, `key-high-fen` |
| Storm horizon: far sea and bridge fogged lighter than the sky, with a hard band (storm item 4, the 2) | The weather system's `tintFog` takes the same cloud shade as its `tintSky`, so storm fog matches the storm sky (GameSystems c38fbfb, `extensions/weather`). This is the one change C15 made to another lane's code; it is noted in C15_WATER_NOTES, Coordination. | `key-storm-high-sea`, `storm-*` sea |
| Lido: green hatched strip inside the pool wall (item 5) | The cut edge of the lawn slab z-fought with the wall faces. The walls now stand 3 cm inside the cut. | `key-high-lido`, `key-high-climb-lido`, `key-high-climb-lido-shallow` |
| Straight-edged pale patch round the fen in rain (fen item 5) | The lawn bank on the bed kept its dry colour while the lawn round it darkened in the rain. The bank now darkens with it: the game passes the weather's wet level to `beds.setRainWetness`. | `storm-*` fen |
| Harbour not visibly calmer than the sea; no breakwater (item 3) | Not changed. The harbour's shelter (0.22) cuts the wave height. From the harbour camera, the short chop still sets the look. There is no breakwater on the east side (see C15_WATER_NOTES, Left). | `key-high-harbour` |
| Minimal and low beach: grey shallows, white diagonal seam (item 9) | Not changed. Minimal and low have no refraction. The surface blends over the bed, and the game's fog at those tiers (the same as the baseline's) greys the far side. | `after-minimal`, `after-low` beach |
| Pond and fen shore: a soft fade, no visible wet margin (item 2) | Not changed beyond the colour and sheen above. | `key-high-pond`, `key-high-fen` |
| Unscored: bubble-like splash droplets; an odd swim pose on two tiers; a white wedge under the ladder at minimal; the canal does not reflect the bridge; no sun glint | Not changed (see C15_WATER_NOTES, Left). The surface reflects the sky only, with no planar reflection. The glint is drawn but small at these sun angles. | |

## Fifth blind review: BLOCK, and what changed

A fifth reviewer scored the sheets after the round-4 changes (job `jmxb86brp6391`). Its scores held **one 2 and nine 3s**:

| Place | 1 Depth | 2 Shore | 3 Waves/calm | 4 Sky/Fresnel/fog | 5 Integration | 6 Weather | 7 Under | 8 Interaction | 9 Tiers |
|---|---|---|---|---|---|---|---|---|---|
| Sea | 4 | n/a | 4 | 4 | 4 | 4 | n/a | n/a | 4 |
| Beach | 4 | **3** | 4 | 4 | 4 | 5 | n/a | n/a | 4 |
| Harbour (+ quay) | 4 | n/a | 4 | 4 | **3** | 4 | n/a | n/a | 4 |
| Canal / bridge | 4 | n/a | 4 | 4 | **3** | 4 | n/a | n/a | 4 |
| Pond | **3** | 4 | 4 | **2** | n/a | 4 | n/a | n/a | 4 |
| Lido | **3** | n/a | 4 | 4 | 4 | **3** | n/a | n/a | 4 |
| Fen | 4 | 4 | 4 | **3** | 4 | **3** | n/a | n/a | 4 |
| Under water | n/a | n/a | n/a | n/a | n/a | 4 | 4 | n/a | 4 |
| Rain / storm | n/a | n/a | 4 | 4 | n/a | **3** | n/a | n/a | 4 |
| Interaction | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 4 | 4 |
| Tier ladder | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 4 |

Three of round 4's blockers were cleared:
- the storm horizon now melts into the sky;
- the lido's green strip is gone;
- the patch round the fen in rain is gone.

The harbour now reads calmer than the sea (3 → 4), and the beach's tier ladder went from 3 to 4.

It blocked on one thing: **the pond** still read as a grey hollow, with no sky colour even at its far rim.

Every finding, and what was done:

| Finding | Change | Where to see it |
|---|---|---|
| Pond: grey-olive disc, no sky even at the far rim (item 4, the 2) | Sheen raised from 0.16 to 0.7, and shaped to grow toward grazing (0.15 + 0.85 × (1 − cos θ)). The far half of the pond takes the sky's blue; the near half keeps the olive body. A first try at 0.42 (job `jmxb972nec385`) only greyed the olive under the game's pale sky. Round 6 replaced this shape with a steeper one (see below). | `key-high-pond`, `after-*` pond |
| Fen: dull grey-brown, no sky colour (item 4) | Sheen raised from 0.14 to 0.5, with the same shape. | `key-high-fen`, `after-*` fen |
| Quay wall meets the water with no foam lip up close (harbour item 5) | The lip was drawn but faint up close: its noise and pulse left it light grey-teal. A solid line of foam now runs in the last 0.2 m against every wall and pillar face. It is computed in the same edge loop, so it costs no extra iterations. | `key-high-climb-ladder`, `key-high-quay` |
| No rain rings on the pool or fen (lido and fen item 6) | Rain rings lightened toward the overcast reflection, which barely shows on the bright pool. They now lighten toward a pale grey between the sky and the foam, at half strength. | `key-storm-high-lido`, `storm-high` fen |
| Canal bridge reads as a low block on the water (canal item 5) | The bridge decks are 0.45 m thick, not 0.8 m, and the beams under them are shallower. A span shows more daylight over the water. | `after-*` bridge, `key-storm-high-canal` |
| Lido: deep end looks like the shallow end (item 1) | The pool absorbs a little more (absorb 0.42, 0.08, 0.05 at clarity 0.7), so the deep end is a bluer cyan. | `key-high-lido` |
| Rain rings land on a tree crown, the grass and the paving (storm item 6) | Not water. These are the weather lane's ring splashes, which its wet-surface hook draws on every patched material (GameSystems `extensions/weather`). They are noted in C15_WATER_NOTES, Left, for that lane. | `key-storm-high-pond`, `key-storm-high-lido` |
| Beach: no wet-sand band; a hard diagonal edge under the second deck (item 2) | Not changed. The wet band follows the swash, so it is narrow at the moment of a still frame. The fourth review saw it in the same camera. | `key-high-beach` |
| Pond: no bed detail through the edge (item 1) | Not changed. The pond is murky by design: olive and clear only in the first hand's depth. | `key-high-pond` |

## Sixth blind review: BLOCK, and what changed

A sixth reviewer scored the sheets after the round-5 changes (job `jmxb9nwt93360`). Its scores held **two 2s and eleven 3s**:

| Place | 1 Depth | 2 Shore | 3 Waves/calm | 4 Sky/Fresnel/fog | 5 Integration | 6 Weather | 7 Under | 8 Interaction | 9 Tiers |
|---|---|---|---|---|---|---|---|---|---|
| Sea | 4 | n/a | 4 | 4 | 4 | **3** | 4 | **3** | 4 |
| Beach | 4 | 4 | 4 | 4 | 4 | 4 | n/a | 4 | **3** |
| Harbour (+ quay) | 4 | n/a | **3** | 4 | 4 | 4 | 4 | 4 | 4 |
| Canal / bridge | 4 | 4 | 4 | 4 | 4 | 4 | n/a | n/a | 4 |
| Pond | **2** | 4 | 4 | **3** | 4 | 4 | n/a | n/a | 4 |
| Lido | 4 | 4 | 5 | 4 | 4 | 4 | n/a | **3** | 4 |
| Fen | **2** | 4 | 4 | **3** | 4 | **3** | n/a | n/a | 4 |
| Under water | n/a | n/a | n/a | n/a | n/a | 4 | 4 | n/a | 4 |
| Rain / storm | n/a | n/a | n/a | n/a | n/a | **3** | n/a | n/a | 4 |
| Interaction | n/a | n/a | n/a | n/a | n/a | n/a | n/a | **3** | 4 |
| Tier ladder | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | **3** |

Round 5's other findings were cleared:
- the quay wall now has its foam line and the pillars their rings;
- the canal bridge has clear space and an underside;
- the pool shows rain rings;
- the lido scored 4 on depth and 5 on calm.

It blocked on **the pond and the fen**. At sheen 0.7 and 0.5 the sky reflection washed them out into pale grey slabs, with no olive body and no darker middle.

The pond has swung over the last three rounds:
- round 4 (sheen 0.16): a charcoal hole;
- round 5 (0.16): a grey hollow;
- round 6 (0.7): a pale slab.

What it needs is the body near and the sky far, not more or less sheen everywhere.

| Finding | Change | Where to see it |
|---|---|---|
| Pond and fen: pale grey slabs, no olive or brown-green body, no darker middle (item 1, the 2s; item 4) | The sheen falls off steeply: `F += sheen × (1 − F) × (1 − cos θ)²`. The pond is at 0.75 and the fen at 0.25. From the park camera that is about 0.18 at the near side, 0.34 in the middle and 0.6 at the far rim (before: 0.39, 0.51, 0.68). The near side and middle show the body's colour and depth; the far rim takes the sky. The pond's olive is also more saturated and its deep colour darker (`#5f6b2f` to `#2f441c`), so under the sheen it stays olive rather than going grey. | `key-high-pond`, `key-high-fen`, `after-*` pond and fen |
| Swimmer's legs milky white at medium and high (sea item 8) | It was the stroke wake: eight overlapping froth rings (strength 0.75, 2.4 s each) piled into a white patch over the legs. Each stroke now leaves a lighter, shorter ring (strength 0.4, 0.55 sprinting, 1.8 s), so the rings trail behind the swimmer. | `key-high-swimming`, `player-*` 3 |
| Lido pull frames: hands at the chest, not on the coping (item 8) | Not changed. The frame is mid-press: the hands are on the coping, under the shoulders, as the body rises over them. Round 4's reviewer read the same frames as correct. | `key-high-climb-lido`, `player-*` 9, 11 |
| Storm sea: no whitecaps or bigger swell; minimal beach lost to fog (sea item 6; beach and tier ladder item 9) | Not changed. The storm camera looks at the far sea through the storm's fog. The minimal fog is the game's own, the same as the baseline's. | `key-storm-high-sea`, `after-minimal` |
| Harbour not calmer than the sea; no breakwater; no sun glint; no trailing wake behind a car; splash droplets read as bubbles (items 3, 4, 8) | Not changed (see C15_WATER_NOTES, Left). | |
| Rain rings on a tree crown and the grass (storm item 6) | The weather lane's (see round 5). | |

## Seventh blind review: PASS WITH NOTES

A seventh reviewer scored the sheets in this folder (shots and storm from job `jmxbatwa94272`, the player from job
`jmxbadm1064dd`). No score was 2 or less; **twelve cells scored 3**:

| Place | 1 Depth | 2 Shore | 3 Waves/calm | 4 Sky/Fresnel/fog | 5 Integration | 6 Weather | 7 Under | 8 Interaction | 9 Tiers |
|---|---|---|---|---|---|---|---|---|---|
| Sea | 4 | n/a | **3** | 4 | 4 | 4 | 4 | 4 | 4 |
| Beach | 5 | 4 | 4 | 4 | 4 | 5 | n/a | 4 | **3** |
| Harbour (+ quay) | 4 | n/a | **3** | 4 | 4 | 4 | 4 | **3** | 4 |
| Canal / bridge | 4 | n/a | 4 | 4 | **3** | 4 | n/a | n/a | 4 |
| Pond | **3** | **3** | 5 | **3** | 4 | 4 | n/a | n/a | 4 |
| Lido | 4 | n/a | 5 | 4 | 4 | 4 | n/a | 4 | 4 |
| Fen | **3** | 4 | 5 | **3** | 4 | 4 | n/a | n/a | 4 |
| Under water | n/a | n/a | n/a | 4 | n/a | 4 | 4 | n/a | 4 |
| Rain / storm | n/a | n/a | n/a | 4 | **3** | 4 | n/a | n/a | 4 |
| Interaction | n/a | n/a | n/a | n/a | n/a | n/a | n/a | **3** | 4 |
| Tier ladder | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 4 |

Round 6's two blockers cleared: the pond's and the fen's depth went from 2 to 3. Other findings also cleared:
- the swimmer's legs show tinted through the water (sea interaction 3 → 4);
- the lido climb-out scored 4;
- the storm sea scored 4 on weather;
- the tier ladder scored 4: minimal still reads as water.

It praised:
- the beach ("the best place");
- the horizon melting into the fog;
- the foam rings and wet bands where pillars and quays meet the water;
- the Snell's window and the murk under water;
- the swim pose;
- the lido's tier split.

Its twelve 3s are left as they are and listed in C15_WATER_NOTES, Left:

| Finding | Why it stays |
|---|---|
| Pond: an even grey-green lid, not a bowl, with a bevelled-looking rim; nearly white in the storm (items 1, 2, 4) | The pond reflects the sky colour only, with no planar reflection of the trees and buildings. In the storm the overcast sky and the rain rings lighten it. Six rounds have moved it between a dark hole and a pale slab; this is the first round with no 2. |
| Fen: reads as a mud patch in calm weather (items 1, 4) | It is a hand deep and murky by design. The storm's rain rings show it is water. |
| Sea and harbour share one ripple scale; no sun glint (item 3) | The swell is there (it floats cars and moves the swash) but is long and low from these cameras. The harbour's calm comes from its shelter zone, with no breakwater wall. The glint is drawn but small at a 14:00 sun behind the cameras. |
| Car splash droplets read as round balls; no ripple where a climber breaks the water; no trailing wake in a still (harbour and interaction item 8) | The droplets are billboards, and a spray texture is left for later. Climb-outs do not disturb the surface yet. The wake is a trail of rings, which a still shows as rings. |
| Canal bridge: the headroom reads as a thin slot (item 5) | The decks are already thinned to 0.45 m. The canal's water is 2 m below the road, so the beams leave about 1.3 m of headroom; more would need a lower canal or a raised road. |
| Rain rings on a tree crown, diving boards and the pool deck (storm item 5) | The weather lane's wet-surface hook (GameSystems `extensions/weather`). |
| Minimal and low beach: a thin bright seam in the shallows (item 9) | Minimal and low have no refraction, so the surface blends over the bed. The game's fog on those tiers is the same as the baseline's. |
