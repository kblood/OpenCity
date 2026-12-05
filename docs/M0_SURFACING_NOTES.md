# M0 surfacing lane notes (carkit, P1 sedan)

Lane: M0 SURFACING (Opus). Plan: `docs/VEHICLE_SYSTEM_DIRECTION_2026-12.md` (§10 carkit). Previous state: `docs/A8_HANDOFF.md`.
This is the coordination note for the M0 specs lane, lane C (kit extraction), lane E / M1-E (materials) and whoever builds the next body.

**Status: spike, waiting for the user's look check.** The code is on GameSystems branch `m0/surfacing`, not on main, so OpenCity does not
vendor it yet. Nothing in OpenCity runs it. Evidence: [`docs/evidence/m0/`](evidence/m0/README.md).

## What was built

One original compact sedan, **P1 sedan**. It is a six-light fastback with a full-width rear light bar. It is designed not to resemble any real model.
It is built by one library, `carkit`, from one design file:

| GameSystems path | What it is |
|---|---|
| `scripts/carkit/` | The library. `design` holds key lines and graphics; `surface` is one analytic body + greenhouse surface; `car` is the cut recipe; `closures`, `interior` and `wheels` are part kits; `look` holds views, clay and zebra; `base` holds the A8 helpers. |
| `scripts/carkit_build.py` | Runner: design file → cut car → view sheet, open views and zebra renders. |
| `vehicles/p1_sedan/seed.py` | The agent-written seed: key lines, graphics, hard points, section and deform props. |
| `vehicles/p1_sedan/design.blend` | The design file a person edits (96 KB, key lines and graphics as NURBS curves). Also on the asset remote as `vehicles/p1_sedan/` with `ASSET.json` (MIT, original). |

Seeded from A8 `a8/wip` (2b039ab): Mote's SDF cut-and-flange method, the explicit-fillet sweep and the wheel kit. The A8 findings are all applied:
- body and greenhouse are one surface;
- graphics are present from the first render;
- key lines are 2D curves;
- one shared library, not a sixth per-car method.

### How to run it (GameSystems worktree on `m0/surfacing`)

```
node <OpenCity>/scripts/with-build-lock.mjs -- blender --factory-startup -b --python scripts/carkit_build.py -- \
     --vehicle p1_sedan --stage full --views front34,side,rear34 --open-views open34,openrear,interior \
     --zebra --zebra-views side,front34,rear34,top --samples 128 --res 1600x1000 --out renders/carkit
```

- `--stage clay|cut|full`: surface only, panels cut, or everything (parts, interior, closures).
- `--clay`: paints the body in clay.
- `--reseed`: rewrites `design.blend` from `seed.py`, which overwrites viewport edits.
- `--save x.blend`: keeps the built scene.
- `--cpu`: renders without the GPU (no lock needed).

The build itself takes about 20 s; the renders need the shared GPU lock.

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
  - Horizontal axis `s` is arc length from the nose centre (s = 0), round the +x flank, to the tail centre (s = L). Vertical axis is z.
  - Use it for lamps and anything that wraps a corner.
  - `PlanPath.s_wrap` gives `s` for body vertices. It is continuous: angles about the points of maximum width at the ends, `y` along the flank.
  - `s_of` is the nearest-point version used to read curves back from the design file.
  - A `GW_` outline may cross the centre line: s < 0 or s > L maps onto the −x half (`at()` / `s_signed`). The tail light bar and the hood shut line use this to run edge to edge with no centre seam.
- `Design` reads everything from the `.blend`; a person can move curves in the viewport and rebuild without `--reseed`.

## P1 platform hard points (in the design file's `Design` props)

| | |
|---|---|
| Length × width × height | 4.64 × 1.81 × 1.45 m (body; mirrors excluded) |
| Wheelbase, track | 2.72 m, 1.57 m front and rear |
| Tyres | 225/45 R18, radius 0.330 m; wheel centre z = 0.330 at design ride height |
| Wheel centres (Blender) | FL (−0.785, −1.36), FR (+0.785, −1.36), RL (−0.785, +1.36), RR (+0.785, +1.36) |
| Cowl, backlight base | y −0.95 / z 0.97; y +0.99 / z 1.39 |
| Driver | **RHD at −X** (`driver_side: -1`), behind `door_fl` |

Blender frame: +Z up, −Y forward. glTF frame = (x, z, −y), so the car's forward is glTF +Z.

**Side labels follow the OpenCity contract: L = −X, R = +X.** This matches `aster_sedan.vehicle.json` (`door_fl` at x −0.895) and B1 ("the driver sits at −X behind `door_fl`").
An earlier carkit draft had them swapped; it is fixed.

## Parts and nodes (stage `full`)

The node contract matches the shipped generator (v2/v3), so a later export can use the existing loader:

- **Body**: `Body_Shell`, `Bumper_F`, `Bumper_R` (all `Paint`); `Underbody`; `Sill_Trim`, `Lip_F`, `Diffuser_R` (satin black).
- **Glass**: `Glass_Windshield` (laminated, per M1-E's rule on the object name); `Glass_Backlight`, `Glass_Quarter_*`, `Glass_Door_*` (tempered).
  - All panes share one material, `Glass_Laminated_Smoke`.
- **Lamps**: `Lamp_Head_<L|R>_{Lens,LED,Housing}`, `Lamp_Tail_<L|R>_*` (body), `Lamp_TailLid_<L|R>_*` (on the boot lid).
  - Lenses use the materials `Lamp_Lens_Clear` / `Lamp_Lens_Red` (acrylic in M1-E's rule).
  - LEDs use `Lamp_LED_White` / `Lamp_LED_Red`.
- **Graphics**: `Grille_Backing`, `Intake_Backing` (slot grille, intake with corner vents), `Plate_F` / `Plate_R`, `Mirror_<L|R>_{Cap,Glass,Arm,Base}`, `Door_<F|R><L|R>_Handle`.
  - Trims use `Trim_GlossBlack` / `Trim_SatinBlack`.
- **Closures**: pivot empties, each with custom properties `vehicle_part`, `hinge_axis_blender`, `open_angle_rad`, `closed_fraction`, and an action `Open_<node>` (frame 1 closed, frame 31 open).
  - `Door_FL`, `Door_FR`, `Door_RL`, `Door_RR`: each holds `_Skin` (paint, 6 cm painted return flange), `_Inner` (trim), `_Handle` and `Glass_Door_*`. The front doors also hold `Mirror_*`.
  - `Hood`: holds `Hood_Skin` and `Hood_Inner`.
  - `Trunk`: holds `Trunk_Skin`, `Trunk_Inner`, the lid lamps and the plate.
  - `FuelFlap`: holds `FuelFlap_Skin`.
  - Pivots are **computed from the cut panels** (door front edge, bonnet rear edge, boot lid front edge), never typed in, so moving a shut line moves its hinge.
- **Interior**: `Dash`, `Dash_*`, `Console`, `Wheel_Steering` (driver side), `Pedals`, `Seat_FL/FR/RL/RR`, `Parcel_Shelf`, sill treads, B-pillar trims.
- **Engine**: `EngineBay_Tub`, `Engine_*`. **Cargo**: `Trunk_Tub` and the `Cargo` anchor.
- **Wheels**: `Steer_<label>` > `Wheel_<label>` > `Tire_<label>`, `Wheel_<label>_Rim/Hub/BrakeDisc`, `Steer_<label>_BrakeCaliper`.

The M1-E materials lane confirmed these names need no material split. Wear goes on `Paint` and `Trim_*`. UV1 (one chart per panel) is the bake stage's job and is not in this spike.

## Gate status

| Gate | State |
|---|---|
| Zebra continuity renders | see `docs/evidence/m0/README.md` |
| Blind review by another agent (class photos; the three failure references: boxy Aster, pillowy Vireo, cab-on-body) | see `docs/evidence/m0/README.md` |
| Human look check | **waiting for the user** |

The user's answer decides the body method. If approved, the next steps are:
1. merge carkit to GameSystems main;
2. add a GLB export with UV1 and LODs by re-evaluation;
3. hand the export to M1-E for `analyseUV1`;
4. lane C extracts the shared kits.

## Asset storage: one open question for the user

The two instructions disagree:
- **Coordinator:** "the exported runtime GLB and this ONE example car's design .blend also stay in the GameSystems repo".
- **M0 specs lane and GameSystems `docs/ASSET_SOURCES.md`:** the Vireo coupe is the only public example `.blend`, and new `.blend` files go to the asset remote only.

For now P1's `design.blend` is in **both** places:
- the `m0/surfacing` branch (not main);
- the asset remote (`vehicles/p1_sedan/`, manifest verified).

When the look is decided, the user picks which car is the public example. If it is not P1, its `.blend` is left off main when the branch merges.

Tool nit for the specs lane: `manifest.mjs --update vehicles/<id>` resolves the path against the working directory, not the cache. From the repo root, the working form is `--update .asset-sources/vehicles/<id>`.
