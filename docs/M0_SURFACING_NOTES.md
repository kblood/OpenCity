# M0 surfacing notes: carkit and the P1 sedan

Lane: M0 SURFACING (A8 hyper-realistic car models, Opus). Plan: `docs/VEHICLE_SYSTEM_DIRECTION_2026-12.md` §5, §10 and §15.
Earlier state: `docs/A8_HANDOFF.md`. This note is for the M0 specs lane, lane C (kit extraction), M1-E (materials) and whoever
builds the next body.

**Status: look approved by the owner on 2026-12-09 (P1 sedan iter16, the 100k / 45k / 8k export of GameSystems e30defa).
The M0 gate is passed and the body method is carkit.** `m0/surfacing` is merged into GameSystems `main` (merge 630e0a5,
then cefdfd6: the LOD0 seat and cargo markers the runtime looks up, see "Parts and nodes"). OpenCity vendors the
export from then on, but nothing in OpenCity spawns the P1 sedan yet: M1 does that (see "Next step"). Evidence:
[`docs/evidence/m0/`](evidence/m0/README.md).

**Engine note (2026-12-09).** OpenCity is moving to a Unity desktop client. carkit's GLB exports therefore stay
engine-neutral: plain glTF 2.0 with the node names, custom properties (extras), `Open_<node>` actions and JSON sidecars
described below, and no three.js-only or Blender-only data that a Unity importer would have to understand. Runtime
behaviour (lamp channels, damage rigs, seats) reads those names and sidecars, so the web build and the Unity client can
consume the same files.

## What exists

One original compact four-door sedan, **P1 sedan**. It is a six-light sedan with a full-width rear light bar, and it is
designed not to resemble any real model. One library, `carkit`, builds it from one design file.

| GameSystems path | What it is |
|---|---|
| `scripts/carkit/design.py` | The design file. Key lines and graphics are cubic NURBS curves in a `.blend`. The seed writes it; the build reads only the `.blend`. |
| `scripts/carkit/surface.py` | One analytic surface family for the whole body and greenhouse (see below). |
| `scripts/carkit/car.py` | Design to surface, then cuts, panels and kits. Graphics cut panels with real gaps and flanges. |
| `scripts/carkit/closures.py` | Doors, bonnet, boot lid and fuel flap on hinge pivots computed from the cut panels. |
| `scripts/carkit/lamps.py` | Lamp units: outer lens, housing tub, projector or blades, light guides, grille mesh. Geometry and named material slots only; M1-E owns the shading. |
| `scripts/carkit/kits.py`, `wheels.py`, `interior.py` | Mirrors and plates; wheels and brakes; cabin, engine bay and boot tub. |
| `scripts/carkit/export.py` | LOD0-2 GLBs, the UV1 layout and the sidecars (`*.vehicle.json`, anchors, seats). |
| `scripts/carkit/look.py` | Fixed review views, and the clay, zebra and curvature materials. |
| `scripts/carkit_build.py` | Runner: design file to cut car, then renders and/or export. |
| `vehicles/p1_sedan/seed.py` | The seed: key lines, graphics, hard points, section, deform and lamp props. |
| `vehicles/p1_sedan/design.blend` | The design file a person edits (about 100 KB). |
| `export/vehicles/p1_sedan*.glb`, `p1_sedan.*.json` | The runtime exports (LOD0, LOD1, LOD2) and sidecars. |

It was seeded from A8 `a8/wip` (2b039ab): Mote's SDF cut-and-flange method, the explicit-fillet sweep and the wheel kit.
The A8 findings are applied:
- body and greenhouse are one surface, so there is no cab-on-body seam;
- glass, lamps, grille and shut lines are present from the first render;
- key lines are curves a person can move;
- one shared library, not another per-car method.

### The surface

A section rule is lofted nose to tail from the key lines (Top, Bottom, Width, Sill, Shoulder, Belt, RoofRail). Each
section has 22 control points: the lower body from the sill to the widest point, the door crown, the shoulder, the belt,
then the greenhouse to the roof centre. The greenhouse grows out of the body sides. Warps shape the ends: front corners,
nose rake and lift, rear corners, tail rake and lift. The deform stage adds the plan bow of the nose and tail, the arch
flares and the ledges.

### Ledges (crisp feature lines)

A ledge stands its proud side out by `depth` at a drawn line, as a `step` wide edge, and blends back over `ramp`.
`car.py` cuts mesh lines along each ledge, so the edge lies in the mesh, not between vertices.

| axis | drawn in | proud side moves | P1 uses it for |
|---|---|---|---|
| `x` | side view (y, z) | outward (+x) | the body-side feature line rising 8 cm from the front door to the rear arch |
| `y` | front or rear view (\|x\|, z) | along y by `dir` | the 6 mm boot lid lip (ducktail edge) |
| `w` | wrap view (z, s): s is plan arc length, so a line can run down a corner the plan turns round | out along the plan normal | the front-corner crease from the bumper's lower edge up towards the headlamp |

### Openings

Every cut edge turns in as a painted hem and 6 mm of painted flange, then goes dark (`make_parts`). A part can take
deeper stages: the bumper's band round the grille opening (part `SURR`, no gap, still in `Bumper_F`) turns in 3.5 cm in
paint, the grille bars sit 4.5 cm back and the backing 8.5 cm back (design prop `grille_surround`).

## How to run it (GameSystems worktree on `m0/surfacing`)

Renders go to the GPU farm, one job at a time (`docs/GPU_FARM.md`):

```
node <OpenCity>/scripts/gpu-run.mjs --lane=<lane> --remote -- blender --factory-startup -b \
     --python <GameSystems>/scripts/carkit_build.py -- --vehicle p1_sedan --reseed --stage full \
     --views front34,rear34,side,front,rear,top,nose,tail,low34,chase,cpillar,apillar,headlamp,taillamp \
     --open-views openrear,open34 --zebra --zebra-views front34,side,rear34,taillamp,cpillar,tail \
     --samples 64 --res 1600x1000 --out <GameSystems>/renders/carkit/<tag>
```

Move the results out of the worktree after each job: gpu-run snapshots untracked files.

The export needs no GPU and runs locally in about 2-3 minutes:

```
blender --factory-startup -b --python scripts/carkit_build.py -- --vehicle p1_sedan --reseed --stage full \
        --views '' --export --lods 0,1,2
```

- `--stage clay|cut|full`: surface only, panels cut, or everything (parts, lamps, interior, closures).
- `--reseed`: rewrites `design.blend` from `seed.py`, which overwrites viewport edits.
- `--export --lods 0,1,2`: writes the GLBs and sidecars to `export/vehicles/` and prints the UV1 check per LOD.

## Design file conventions

- **Key lines** are named `KL_<name>`. Each is a cubic B-spline in 3D with points (x, y, z) for the +x half.
  - `Top`, `Bottom`: the silhouette at x = 0.
  - `Width`: maximum half width and the z where it occurs.
  - `Sill`, `Shoulder`, `Belt`.
  - `RoofRail`: the greenhouse exists where it rises above `Belt`.
- **Graphics** are closed 2D outlines. The third value of each point is its corner radius. The prefix gives the view:
  - `GS_` side (y, z), on both flanks;
  - `GF_` front (x, z);
  - `GR_` rear (x, z);
  - `GT_` top (x, y);
  - `GW_` wrap view.
- **Wrap view (`GW_`)**: the plan outline unrolled.
  - Horizontal axis `s` is arc length from the nose centre (s = 0), round the +x flank, to the tail centre (s = L).
    Vertical axis is z.
  - Use it for lamps and anything that wraps a corner.
  - `PlanPath.s_wrap` gives `s` for body vertices. `s_of` is the nearest-point version used to read curves back.
  - A `GW_` outline may cross the centre line: s < 0 or s > L maps onto the −x half. The tail light bar and the hood shut
    line use this to run edge to edge with no centre seam.
- `Design` reads everything from the `.blend`; a person can move curves in the viewport and rebuild without `--reseed`.

## P1 platform hard points (in the design file's `Design` props)

| | |
|---|---|
| Export bounding box | 4.741 (length) × 2.059 (width with mirrors) × 1.416 (height) m |
| Wheelbase, track | 2.72 m, 1.57 m front and rear |
| Tyres | 225/45 R18, radius 0.330 m |
| Wheel centres (Blender) | FL (−0.785, −1.36), FR (+0.785, −1.36), RL (−0.785, +1.36), RR (+0.785, +1.36) |
| Stance | the body is drawn at design height, then dropped 2.5 cm against the wheels (`body_drop`) |
| Driver | **RHD at −X** (`driver_side: -1`), behind `door_fl` |

Blender frame: +Z up, −Y forward. glTF frame = (x, z, −y), so the car's forward is glTF +Z.

**Side labels follow the OpenCity contract: L = −X, R = +X.** This matches `aster_sedan.vehicle.json` (`door_fl` at
x −0.895) and B1 ("the driver sits at −X behind `door_fl`").

## Parts and nodes (stage `full`)

The node contract matches the shipped generator (v2), so the existing loader can use the export:

- **Body**: `Body_Shell`, `Bumper_F`, `Bumper_R` (all `Paint`); `Underbody`; `Sill_Trim`, `Lip_F`, `Diffuser_R` (satin
  black). The export puts the bumpers on their own nodes, `Bumper_Front` / `Bumper_Rear`, at their mount centres
  (damage-rigs.js).
- **Glass**: `Glass_Windshield`, `Glass_Backlight`, `Glass_Quarter_*`, `Glass_Door_*`.
- **Lamps**: `Lamp_Head_<L|R>_*` (lens, housing, projector, DRL guide, amber blade), `Lamp_Tail_<L|R>_*` (body) and
  `Lamp_TailLid_<L|R>_*` (on the boot lid). Lenses use `Lamp_Lens_Clear` / `Lamp_Lens_Red`; emitters use
  `Lamp_LED_White` / `Lamp_LED_Red`.
- **Graphics**: `Grille_Backing` and the grille mesh, `Intake_Backing` (corner vents), `Plate_F` / `Plate_R`,
  `Mirror_<L|R>_*`, `Door_<F|R><L|R>_Handle`. Trims use `Trim_GlossBlack` / `Trim_SatinBlack`.
- **Closures**: pivot empties, each with custom properties `vehicle_part`, `hinge_axis_blender`, `open_angle_rad`,
  `closed_fraction`, and an action `Open_<node>` (frame 1 closed, frame 31 open).
  - `Door_FL`, `Door_FR`, `Door_RL`, `Door_RR`: each holds `_Skin` (paint, deep painted return), `_Inner` (trim),
    `_Handle` and `Glass_Door_*`.
  - `Hood`: `Hood_Skin` and `Hood_Inner`. `Trunk`: `Trunk_Skin`, `Trunk_Inner`, the lid lamps and the plate.
    `FuelFlap`: `FuelFlap_Skin`.
  - Pivots are **computed from the cut panels** (door front edge, bonnet rear edge, boot lid front edge), never typed in,
    so moving a shut line moves its hinge.
- **Interior**: dash, console, steering wheel (driver side), pedals, four seats, parcel shelf, sill treads, B-pillar trims.
- **Runtime markers (LOD0 only)**: `Seat_<id>` empties under `Body` at the seats.json points (`Seat_driver`,
  `Seat_front-passenger`, `Seat_rear-left`, `Seat_rear-right`) and the hidden `CargoVolume` box (material
  `__cargo_volume`, the sidecar's cargo size) under `Cargo`, as the other cars carry them (`visuals.js`
  `vehicleVisualNodes`). Added by `export.py` `runtime_markers` after decimation and UV1 (GameSystems cefdfd6).
- **Engine**: `EngineBay_Tub`, `Engine_*`. **Cargo**: `Trunk_Tub` and the `Cargo` anchor.
- **Wheels**: `Steer_<label>` > `Wheel_<label>` > `Tire_<label>`, rim, hub, brake disc, and `Steer_<label>_BrakeCaliper`.

### Export and UV1

Each LOD is a fresh build at its own surface density (LOD0 260 stations, LOD1 80, LOD2 40), never a decimated LOD0. LOD2
also drops the cabin, the engine bay and the lamp internals. Every mesh that takes paint or trim wear carries an authored
UV1: one atlas per LOD, charts split at the panel gaps, one texel density, packed with a .002 margin. At GameSystems
6763429 the check gives:

| LOD | coverage | overlap | density CV | triangles (UV1 meshes) |
|---|---|---|---|---|
| 0 | .386 | .0007 | .032 | 63,140 |
| 1 | .380 | .0005 | .027 | 20,986 |
| 2 | .501 | .0 | .029 | 2,756 |

M1-E's contract is overlap under 2 %, density CV at most .35 and coverage at least 30 %. M1-E confirmed an earlier
export (9780d4e) with their own `analyseUV1` and the crash classes unchanged.

### Triangle budget (proposed; to agree with L1)

At iter16 LOD0 came to 240k triangles, against the car class's 160k (GameSystems `extensions/vehicle-spec/data/classes.json`,
`fidelity`). Several such cars at LOD0 within 18 m halved the frame rate on HIGH and MEDIUM. Over half of it was
in two places: the wheels (70k; each rim 8.8k, each tyre 6.7k) and the lamp internals (59k). The painted panels were
52k.

Proposed budget, now in carkit `export.py` (`LOD_BUDGET`, `GROUP_BUDGET`, `LAMP_SHARE`) at GameSystems e30defa.
LOD1 and LOD2 are the class's numbers. LOD0 is 100k rather than the class's 160k, because the same file is both the
near traffic car and the player's car. The P1 sedan's actual counts are in brackets.

| Group | LOD0 | LOD1 | LOD2 |
|---|---|---|---|
| **Total** | **≤ 100,000 (99,074)** | **≤ 45,000 (44,550)** | **≤ 8,000 (7,977)** |
| Painted panels | kept whole (51.8k) | what is left (18.1k) | what is left (2.6k) |
| Glass | kept whole (4.0k) | what is left (1.5k) | what is left (0.4k) |
| Lamps | ≤ 10.5% (10.6k) | ≤ 18% (8.2k) | ≤ 25% (2.2k) |
| Wheels, tyres, brakes (four corners) | ≤ 17k (15.8k) | ≤ 6k (6.0k) | ≤ 1.6k (1.6k) |
| Cabin, inner panels, underbody | ≤ 5.5k (6.7k, at its floors) | ≤ 3k (3.1k) | dropped |
| Trim (grille mesh, sill, mirrors, wipers, plates) | ≤ 10.5k (10.3k) | ≤ 6k (7.6k, at its floors) | ≤ 1.2k (1.2k) |

- LOD0 keeps the silhouette, the panel gaps and the highlights in geometry. The painted panels and glass are never
  decimated and keep their exact custom normals.
- Every other group is decimated to its cap, by weight within the group. Each part keeps a floor of 300 triangles
  (cabin parts 150 at LOD0 and 60 beyond; 60 for everything at LOD2). When the floors leave the LOD over its total,
  the capped groups give a little more.
- The wheels are built at a lower resolution for the runtime LODs, with every revolve even, so the rim lip and the
  tyre stay round. Decimated down to the old 13k cap, they were 16-sided.
- Bar arrays (the grille lattice, the intake crate) are never decimated, because a collapse shattered the lattice into
  shards. They come down by the bar step they are built at.
- The export prints the result per group (`TRIS LOD<n>`). `CARKIT_TRIS=1` also lists the heaviest parts before and
  after the pass.
- Checked with `scripts/carkit_glb_ab.py`, which makes A/B Cycles renders of two GLBs. At 3/4 distance the 99k LOD0
  can't be told from the 240k one. At a 2 m close-up, the rim lip shows slight facets.
- Further savings belong to the shading side (M1-E): the grille lattice as a texture with a normal map, the tyre
  tread and sidewall in a normal map, and the lamp internals' fine detail baked.
- If the player's car needs more detail, a separate hero LOD0 up to the class's 160k is an option. Traffic would keep
  this one.
- **L1 (perf round, 2026-12-07): agreed, 100k / 45k / 8k.** Do not go higher, and lowering them would not bring HIGH or MEDIUM
  back on target. With the shipped `lodDetail` balanced ranges, a car is at LOD0 within 7 m on HIGH and 5 m on MEDIUM, which
  in practice means the player's own car and at most one neighbour. LOD1 runs to 22 / 16 m, the merged LOD2 (≤ 8k, one draw
  per car) to 48 / 36 m, and the impostor beyond that. On the walk bench with typical traffic (≈ 24 live car models on
  MEDIUM), the whole frame is 0.50 M triangles on HIGH and 0.40 M on MEDIUM, with the GPU at 10–14 / 8–10 ms of a
  24–33 / 18–25 ms frame. The frame is CPU-bound: draw submission, the scene-graph walk and the people rigs. With the old
  long ranges (`lodDetail=full`, 2.0 M / 1.1 M triangles) the GPU goes up to 18 / 14 ms. So 100k at LOD0 only costs
  where the long ranges are used, and 240k was what halved the frame with several cars at LOD0 within 18 m. What helps
  the frame more than lower totals: few primitives per material at LOD1 (each primitive is one draw per car), few
  lamp-lens primitives, and opaque LOD2 parts in as few materials as possible, so that the merge yields a single draw.
  M0 bodies are not in the game yet, so these figures are from the current car set (18–80k triangles each).

## Gate status

| Gate | State |
|---|---|
| Zebra continuity renders | every round, on the farm; current set in [`evidence/m0/iter15/`](evidence/m0/README.md) |
| Blind review by a fresh agent (class knowledge; the three failure references: boxy, pillowy, cab-on-body) | 14 rounds, the latest on iter15; see the evidence README for the latest scores and open problems |
| Human look check | **approved by the owner, 2026-12-09** (iter16 look, e30defa export) |

The owner's yes settles the body method: carkit (direction doc §17, "Still open" 1). carkit is merged to GameSystems
`main` and OpenCity vendors the export.

## Next step: M1 (car hero H1 on P1)

M0 delivers specs and the surfacing spike, not a game car. The P1 sedan reaches the game in **M1** (direction doc §15):
- lane C extracts the shared kits (wheels, lamps, mirrors, plates) into `vehicle-render`, with the schema 3 loader and
  validator;
- lanes A, B, E, D, F, G: body and panels, kits, materials (M1-E shading of the named lamp and trim slots), physics,
  build record and the test lane;
- the M1 gate swaps one catalog car for H1 with no change to V2, C9 or R1 code, with real-key chase smokes on every tier.

The open items from blind review 16 (headlamp top-band strokes, front-corner zebra waves, rear bumper corner lumps, the
backlight wave, the rear face's tilt) go to M1 lane A. **M2** then adds the P2 and P3 platforms and two or three bodies
each, each with its own human look check.

## Asset storage

Decided in the direction doc (§10, §17): design sources live in the Pi's git, and the public repos keep the exports plus
at least one complete example car with its design source. P1's `design.blend` is in both places: on the `m0/surfacing`
branch, as the example car, and on the asset remote as `vehicles/p1_sedan/` with `ASSET.json` (original, manifest
verified). Each design change is pushed to both.

Tool note: `manifest.mjs --update vehicles/<id>` resolves the path against the working directory, not the cache. From the
repo root the working form is `--update .asset-sources/vehicles/<id>`.

## Review tools

- **Zebra renders**: stripes from the elevation of the reflection vector. Smooth stripes mean G2, kinks mean G1, and
  jumps mean a crease.
- **Blind reviews**: a fresh reviewer sees only the renders, class knowledge and the three failure references.
- **Local checks without rendering**: height fields and curvature maps from ray casts on the export, and a ray-cast zebra
  of the review build with the same stripe rule. It reproduces a farm zebra crop in about 80 s on the CPU, so one cause
  can be tested at a time.

## Lessons (each cost at least one review round)

- **Edges on the turn-under.** A graphic edge must sit where the surface is steep against the edge's own axis. A z-level
  edge drawn across a bumper turn-under tilted 45-55 degrees down moves centimetres per millimetre of height, and reads
  as a lumpy, cloud-shaped edge.
- **Lines that stop short.** A key line that stops short of the end, or rides level with the centre line where the
  centre drops, makes the section bend sharply there: a lip, and bullseyes in the zebra.
- **Features that run round corners fold them.** The shoulder crease and the rocker edge fade out ahead of and behind
  the wheels.
- **Global envelope clamps switch on and off at the pillars**, which makes rings. Clamp only where the section closes
  onto the end seams.
- **Door top corners.** A door's top front corner must sit under the belt. Above it, the frame leaves a sliver: a black
  notch at the A-pillar foot.
- **Ball corners show a bullseye.** Where three rounded surfaces meet (deck, quarter and tail face at the boot corner),
  the zebra shows closed rings round the corner's zenith. That is the specular point of any soft ball corner, not a
  fault in the patch; key lines, clamps and ledges near it did not remove it. Only a tighter, constant corner radius
  (12-15 mm) makes it small.
- **Steps that face the camera read dark.** A 1 cm ducktail step high on the boot lid's roll faced the dark half of the
  studio and rendered as a black spoiler strip. At 6 mm, lower on the roll, it reads as a highlight.
- **Lamp graphics must not follow the lens edge.** A light guide parallel to the lens outline, even 2.5 cm inside it,
  reads as a cartoon stroke round the lamp. A level blade through the middle reads as a lamp part.
- **The lens is the body surface.** A lamp lens is cut from the body, so a ledge run into it steps the lens: a jagged
  reflection on the lamp corner. Fade body features out before the lamp edge.
- **Openings need a painted return to read deep.** A grille mesh 2 cm back behind a 6 mm hem that goes dark at once
  reads as a flat black decal. A pressed bumper turns in 3-4 cm in paint round its openings.
- **UV1 packing margin.** .002 (one texel at 512) keeps every LOD at 30 % coverage or more; .003 left LOD1 at 29.8 %.
