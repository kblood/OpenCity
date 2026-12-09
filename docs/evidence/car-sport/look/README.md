# CAR-SPORT look stage: Skarv GT, two directions

**Status: waiting for a direction choice.** Nothing past the look stage is built yet.

- Vehicle id: `skarv_gt` (Skarv GT, an original fleet name).
- Source: GameSystems branch `car/sport`, `vehicles/skarv_gt/seed.py` at `fd7e128`. One seed holds both directions; select one with `CARKIT_VARIANT=A|B` or `carkit_build.py --variant A|B`.
- Built with the shared carkit, the same pipeline as P1.
- Renders: Cycles on the GPU farm (job `jmxfj5ale3be8`, RTX 5090), stage `cut`, 64 samples, 1600x1000, studio paint `--paint .26,.012,.010` (red metallic).
- Stage `cut` is the body surface with every graphic cut in:
  - DLO and glass
  - shut lines
  - lamps with lens grids
  - grille and intake meshes
  - vents and the side intake
  - diffuser, reflectors and plate pockets
  - mirrors and wipers

  Panels are not separated, there is no interior, and closures don't open yet.

| File | View |
|---|---|
| `skarv_gt_A_front34.jpg`, `skarv_gt_A_side.jpg`, `skarv_gt_A_rear34.jpg` | Direction A |
| `skarv_gt_B_front34.jpg`, `skarv_gt_B_side.jpg`, `skarv_gt_B_rear34.jpg` | Direction B |

## Direction A: front-mid-engine GT

A long-bonnet grand tourer: the engine sits behind the front axle and the cabin is set well back.

- **Size:** about 4.46 m long, 1.97 m wide, 1.23 m tall; 2.65 m wheelbase.
- **Wheels:** 255/35 R20.
- **Body:**
  - fastback roof running into a short deck with a small ducktail
  - wide rear haunches over the rear axle (98.6 cm half width) against a 93 cm waist
  - a low side ledge rising towards the rear
- **Face:** slim wrap-around headlamps over a wide trapezoid grille with a diamond mesh, and separate black corner intakes.
- **Tail:** a full-width lamp bar under the ducktail lip, with thicker corner units, and a stepped black diffuser.

## Direction B: mid-engine

A cab-forward mid-engine car.

- **Size:** about 4.46 m long, 2.00 m wide, 1.19 m tall; 2.62 m wheelbase.
- **Wheels:** 265/35 R20.
- **Body:**
  - short front lid crowned between raised wing pods
  - steep 19-degree screen and a short cabin
  - glazed engine cover running back to a high lip
  - large side intakes scooped into the doors ahead of the rear wheels
  - haunches a full metre out over the rear axle
- **Face:** slim lamps, a wide low intake across the nose, and corner ducts.
- **Tail:** full-width lamp bar with a tall stepped black diffuser.

## Review against the A8 failure list

| A8 failure | A | B |
|---|---|---|
| Boxy or toy | **Pass.** One continuous surface with plan bow, tumblehome and a haunch crease. | **Pass.** Same. |
| Pillowy or blob | **Partial.** The shoulder, haunch and DLO are crisp. The nose is a soft dome over the grille, and the rear bumper corners are rounded and plain. | **Partial.** The lid, pods and scoop give it more definition. The tail corners are soft. |
| Cab-on-body | **Pass.** The roof rail starts and ends on the belt. The C-pillar runs into the haunch with no shelf. | **Pass.** The fastback buttresses run into the engine cover. |
| Graphics present from the first render | **Pass.** DLO, door, bonnet, boot and bumper shut lines, lamps, grille mesh, intakes, diffuser, reflectors, plate, mirrors, wipers and fuel flap are all in. | **Pass.** Same, plus the side intake. |
| Stance | **Good.** 20-inch wheels, tight arch gaps, a low roof and a wide rear track. The front overhang (0.86 m) is a little long for a GT. | **Good.** It is low and wide. The rear overhang (0.95 m) is long for a mid-engine car. |

### Known weak points (for the full build of whichever direction is chosen)

- **Far headlamp:**
  - In the 3/4 views the far lamp reads as a dark slit. The lamp internals are dark and unlit.
  - Projector and DRL detail is lamp geometry, so it belongs in the full build. Shading stays with M1-E.
- **Tails:**
  - Both are tall and quiet below the lamp bar.
  - Carkit has no exhaust tips yet. A generic tail-pipe part is planned for the full build.
- **A:**
  - The face is generic: a trapezoid grille between corner intakes.
  - There is a small dome over the nose and a slight reflection wave along the side ledge.
- **B:**
  - The side intake is a plain black opening; it needs fins or mesh.
  - The ledge line leaves a small reflection break at the foot of the door.
- **Trade dress (checked against `docs/research/CAR_SCOUT_2026-12.md`):**
  - Neither car copies a make's grille, lamps or silhouette.
  - B's scoop in the door ahead of the rear wheel is a common mid-engine cue. On its own it is low risk; strakes over it would raise the risk.

### Recommendation

**B (mid-engine)** is the stronger answer to "the car a player wants to steal":

- It reads as an exotic at a glance.
- Its silhouette is unlike the fleet's saloons and unlike the CAR-LUX saloon.

A is a cleaner, more mature GT, but from the chase camera it sits closer to the saloon silhouettes. The choice is the user's.

## Process notes

- **First farm render (`jmxffs44vd96f`):**
  - The intake bars stuck out past the body at the corner vents.
  - The bars also bridged the painted bumper between the openings.
  - Cause: `intake_mesh` had `s_max` 1.2. `SheetMap` takes `s` as `x`, so it is only valid on the nose face. Fixed in the seed (`s_max` .60, GS `fd7e128`).
- **Carkit limitation:** `grille_mesh` lays each bar from the centre line out to the last opening at that height, so it bridges gaps between openings in one part. Keep each mesh part to one opening on the face.
