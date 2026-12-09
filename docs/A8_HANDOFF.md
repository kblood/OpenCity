# A8 hand-off: hyper-realistic car models (paused 2026-12-05)

The lane was paused by the coordinator at the user's request, before the Aster look target was approved.
This file is input for the A3e research lane's car-system direction plan.

**State in one line:** nothing shipped. No GLB, no OpenCity code and no GameSystems `main` change came from A8.
The work in progress is parked on GameSystems branch **`a8/wip`** (commit `2b039ab`, pushed).
The shared `temp/gs-main` worktree was restored to `main`'s `scripts/car_aster.py`.
No GPU smokes or frame-time runs were taken, and no `.build-lock` was held.

Evidence: [`docs/evidence/a8/`](evidence/a8/README.md).

## 1. What I built

| Piece | Where | State |
|---|---|---|
| `carkit.py`: shared bpy toolkit for procedural car surfacing (1,137 lines) | GameSystems `a8/wip:scripts/carkit.py` | Works for the body/greenhouse sweep, wheels and studio renders. Cutters and `flange()` were written but **never exercised**. |
| `car_aster.py` rewrite: look stage only (525 lines) | GameSystems `a8/wip:scripts/car_aster.py` | Builds the body shell, greenhouse, arch cuts and liners, and the wheels. It renders three concept views. No export. |
| Consumer/contract map for the Aster | this file, §5 | Researched from the code. Reusable whatever the plan is. |
| Concept renders v1–v3 | v3 in `docs/evidence/a8/` | **Rejected by me.** They are not a look target (§2). |

### carkit.py: what is in it

- **Plan-view outline `PlanCurve`.** The half-outline runs bowed front face → Hermite corner → side → corner → bowed rear face. It is arc-length sampled into columns, each carrying a position, tangent, inward normal and segment tag.
- **Section profiles.** Each column has 2D (inward offset d, z) or 3D control points, with explicit `fillet()` corners and crease breaks. They are sampled by centripetal Catmull-Rom with fixed per-span counts, so rows line up across columns. The result is a clean quad grid with no subdivision step.
- **`sweep_half`.** It sweeps the profiles along the plan. The top is closed with a Coons patch whose z comes from a height field, residual-corrected to meet the swept boundary exactly with shared vertices. An optional displacement field handles wheel-arch flares, and a per-face `fmeta` lets later steps assign materials by row.
- **Mirror-merge at x = 0.** Density is a single `DENS` scalar, so LODs come from re-evaluating at lower density rather than from decimation.
- **Cut and part helpers:**
  - exact booleans (hole tolerant), `cutter`, `cutter_and` (intersection of two prisms, for lamp graphics)
  - `cut_panel` with ±gap/2 offsets, `cut_hole`, `split_by_cutter`
  - `flange` (rolled edge and return), `transfer_normals` from an uncut reference
  - `islands`, `solidify`, `offset_surface`
- **Primitives:** `revolve` (with UV), `loft_rings`, `tube`, `box`, `cyl`, `prism`, `rounded_rect`, `smooth_poly`.
- **Render helpers:** a Cycles studio (OPTIX, AgX, gradient world, strip lights, floor) and `view()`/`render()`.

### car_aster.py (WIP): what it builds

- **Body.** 173 plan columns per half × 36 profile rows (14 profile spans). Keyframed sections (FRONT / SIDE_F / SIDE / SIDE_R / REAR) carry a shoulder line, a lower "dynamic" crease, black lower cladding rows, wheel-arch flares (front 22 mm, rear 34 mm) and a crowned hood/deck height field.
- **Greenhouse.** A second sweep from a base ring at the beltline to a roof ring, with filleted roof edges and a crowned roof.
- **Arches.** Cut holes plus liners.
- **Wheels.** Original 19×8.5 seven-split-spoke cast rim, a 245-section tyre with four grooves and a shaped sidewall, brake disc and caliper. Tyres are inset 58 mm under the arches while the wheel pivots stay at ±0.917 m.
- **Contract kept.** Wheelbase 2.82 m (Blender y −1.43 / +1.39) and the schema-1 hinge pivots and seat points are inputs (§5).
- **Not built:** panel cuts and gaps, `Bumper_*`, hinged panels, doors, glass/DLO, lamps, grille, mirrors, wipers, interior, underbody, the TEXCOORD_1 bake, LOD export, vehicle.json/seats writing, and `Open_*` actions.

Re-run (from a GameSystems checkout of `a8/wip`):

```
C:/Tools/Blender/blender.exe --factory-startup -b --python scripts/car_aster.py -- --stage look --quick --views front34,side,rear34 --out <dir>
```

At `--quick` (48 samples) each view took under a minute on the RTX 3080 Ti. Geometry builds in seconds.

## 2. Look targets and reference renders

**No look target was approved.** The brief asked for 2–3 concept renders before building, so the user could redirect early. I produced three iterations and did not publish any of them as a target, because none passed my own read.

| Image | What it shows |
|---|---|
| `evidence/a8/ref_current_aster_closed.jpg` | The shipped Aster (schema 1, 237k tris LOD0 / 80k low, 17 materials, no textures). A boxy 1980s-style three-box sedan built from bevelled boxes. This is the "toy" look the lane was meant to replace. |
| `evidence/a8/ref_current_vireo_coupe_closed.jpg` | The current best generator output in the fleet (Vireo, subdivision cage). Proportions are decent, but the surfaces read pillowy/blobby with soft, undefined feature lines. |
| `evidence/a8/aster_concept_v3_rejected_{front34,side,rear34}.jpg` | My third Aster iteration, a clay body plus wheels. **Rejected.** It reads as a pickup or cab-on-body: the greenhouse sits as a separate block on a wide flat shoulder shelf, the rear deck is long and flat, the nose and tail are rounded "soap-bar" pillows, and with no glass, lamps, grille or shut lines there is nothing to give scale. The wheels and tyres are the one part that already reads real. |

v1 (inverted greenhouse walls, a bug in 3D profile handling) and v2 (a slab-sided "soap bar") were overwritten and are not kept.

## 3. What worked and what did not

**Worked**
- **Direct-evaluation surfacing.** The plan curve × filleted section profile × Coons top gives a clean, deterministic, quad-aligned, smooth-shading surface in seconds. Explicit fillet radii make crisp, controllable feature lines, which is the thing the Vireo's subdivision cage lacks.
- **LOD by re-evaluation.** Lowering `DENS` keeps silhouette and crease placement exactly, with none of the decimation artefacts of the current low files.
- **The flare displacement field** is a cheap way to get wheel-arch volume without extra topology.
- **Wheels.** A real tyre section with grooves, sidewall shoulder and bead, plus a revolved barrel and face with prism-cut spoke windows, reads convincingly in Cycles and is cheap to instance four times.
- **Mapping the consumers first (§5).** This made it clear what must not move and what can.

**Did not work**
1. **Two separate surfaces (body + greenhouse) cannot make a modern car.** The A-pillar cannot flow into the fender, nor the C-pillar "sail" into the deck, when the greenhouse is a second sweep sitting on a ledge. This is the main cause of the "cab-on-body" read. The body side and the greenhouse need to be one surface family, with the DLO cut out of it.
2. **The schema-1 contract dictates the old car's proportions.** The fixed hood hinge sets the cowl (y −0.948, z 1.04). The fixed trunk hinge sets the backlight base (y 1.274, z 1.045). The seat points then force a windshield header near y −0.20 and a rear header near 0.74. Together these lock in a long, flat, high deck and upright glass, which is the 1980s sedan the old model already is. A good-looking new Aster needs the pivots and seats to *follow* the design.
3. **Designing by tuning scalars blind is slow and converges badly.** Each section keyframe has about 20 numbers. Each iteration costs a 2–4 minute render plus review, and aesthetic judgement from a numeric script lags a human with a viewport. Three iterations got topology right but not character.
4. **A bare clay body reads as a toy whatever the surface quality.** The graphics carry a lot of the realism read: dark DLO glass, lamp units, grille, shut lines, tyre/arch gap and ride height. They should come early in the look gate, not after the body is "done".
5. **I duplicated existing work.** `car_mote_hatch.py` already implements the same core idea: one analytic lofted surface, panels, glazing, lamps and grilles cut along SDF iso-contours with 4 mm shut lines, a rolled 45° edge, a return flange and an inner skin. I should have extended Mote's method instead of writing a fifth body method.

## 4. The architecture I was heading toward

```
design data (curves, not scalars)
   │  plan outline, side silhouette, beltline/shoulder/DLO/crease curves, section keyframes
   ▼
SURFACE   one analytic surface for body side + greenhouse (sweep/loft + Coons tops), mirrored
   ▼
CUT       2D SDF graphics (panels, DLO, lamps, grille, fuel flap) projected onto the surface;
          gap = ±2 mm offsets → real 3–5 mm recesses ≥ 8 mm deep (A3e contract)
   ▼
PARTS     per-panel meshes (Door_*, Hood, Trunk, Fender_*, Quarter_*, Bumper_*),
          rolled edge + return flange + inner skin, normals transferred from the uncut surface
   ▼
KITS      shared detail kits: wheel/tyre/brake, lamp unit (housing, reflector, LED, lens),
          grille mesh, mirror, wiper, handle, plate, interior set (seats, dash, wheel, console)
   ▼
CONTRACT  node names, hinge empties + Open_* actions, vehicle_part props, vehicle.json,
          seats.json, derive_anchors → anchors.json; pivots/seats are OUTPUTS of the design
   ▼
BAKE      TEXCOORD_1 layout per LOD + RGBA8 (AO / curvature / substrate) as occlusionTexture
   ▼
LOD       re-evaluate the surface at lower density + drop kits per tier (LOD0/1/2)
   ▼
EXPORT + VALIDATE  GLB per LOD; validator for names, budgets, gap geometry, edge length,
          closed outer skin, UV1 overlap; fixed-camera turntable renders
```

Planned budgets (spec v2):

| LOD | Triangles | Materials | Bake |
|---|---|---|---|
| LOD0 | 120–150k (cap 160k) | ≤24 | 2k |
| LOD1 | 20–25k (cap 45k) | ≤12 | 1k |
| LOD2 | ≤8k | ≤4 | 512 |

Runtime LOD distances are unchanged (HIGH 5.5 / 23 / 68 m, MEDIUM 4.5 / 17 / 56, LOW 3.25 / 11 / 44, MINIMAL 0 / 7 / 34).

## 5. Aster consumer contract (what any rebuild must keep or migrate)

Frames: Blender +Z up, −Y forward; glTF +Y up, +Z forward; glTF (x, y, z) = Blender (x, z, −y). The fleet is RHD, so the driver and the "L" parts are at −X.

**Root and hinges.** Root `Aster_Sedan` carries `asset_id`, `license` and `vehicle_schema: 1`. Hinge empties carry `vehicle_part` props and an `Open_<name>` action keyed at frames 1 and 31.

| Hinge | Pivot (Blender) | Axis | Open angle (rad) |
|---|---|---|---|
| Door_FL | (−0.895, −0.974, 0.89) | Z | 1.18 |
| Door_FR | (+0.895, −0.974, 0.89) | Z | −1.18 |
| Door_RL | (−0.895, 0.164, 0.89) | Z | 1.18 |
| Door_RR | (+0.895, 0.164, 0.89) | Z | −1.18 |
| Hood | (0, −0.948, 1.04) | X | −1.10 |
| Trunk | (0, 1.274, 1.045) | X | 1.18 |
| FuelFlap | (0.919, 1.78, 0.904) | Z | −1.40 |

**Wheels.** `Steer_XX` / `Wheel_XX` empties sit at (±0.917, −1.43 / 1.39, 0.35), with tyre radius 0.34. The tyre mesh must be named `Wheel_XX__Rubber_Tire`, with its origin on the axle and local Z along world X, because the runtime squashes its x and z for flats.

**Seats** (glTF): driver [−0.43, 0.66, 0.15], rear [±0.43, 0.66, −0.76]. The steering wheel is at Blender (−0.43, −0.58, 0.99), r 0.185, tilt 0.42.

**Files.** `aster_sedan.glb` (LOD0) and `aster_sedan_low.glb` (LOD1 and LOD2), plus `.vehicle.json`, `.seats.json` and `.anchors.json`. The other four cars use schema 2 with `_lod1` / `_lod2` files.

**Consumers:**
- **Anchors.** GameSystems `extensions/vehicle/tools/derive_anchors.mjs` derives the door handle, belt, roof edge and seat anchors from the door glass and pivots. Aster `TUNING`: `wheel [0.33, 0.43, 0.185, 0.42], hip 0.07, floorDrop 0.24`. Re-run it after any export; `--check` verifies.
- **Paint.** GameSystems `extensions/vehicle/visuals.js:102` only accepts `Paint_DeepPetrol_MetallicClearcoat` for the legacy Aster. It must also accept `Paint` (A3e contract) before an Aster with `Paint` ships. OpenCity `src/game/vehicles/visuals.js` and `vehicle-batches.js` already accept both.
- **Lamps.** The legacy lamp binding drives every `Lamp_LED*` material, and lamp channels come from the `Lamp_Head_L/R` and `Lamp_Tail_L/R` parent names.
- **Damage panes and lamps.** OpenCity `src/game/vehicles/damage-rigs.js:35-39` uses `Glass_Windshield`, `Glass_Rear`, `Aster_Sedan__Glass_Laminated_Smoke` (quarter glass), `Door_XX__Glass_Laminated_Smoke`, `Bumper_Front/Rear`, `Hood`, `Trunk` and `Wheel_XX`.
- **Split rules.** OpenCity `tools/vehicle-rig/models.mjs` splits the old Aster's merged glass, lamp and bumper islands into those nodes after export. A generator that authors the nodes directly should set the Aster rules to `[]`, as TOLVAN already does.
- **Batching.** OpenCity `vehicle-batches.js:150-195` skips meshes with children, shadows or groups, skips clear lenses under `Lamp_`, and drops `Wheel_XX__Cavity_Black` when far wheels are simplified (Aster LOD2).
- **Mesh requirements** (A3e, `docs/P6A_DAMAGE_NOTES.md` § "Mesh requirements for A8"):
  - one `Paint` material
  - substrate-named trim materials
  - `Bumper_*` as their own nodes
  - real 3–5 mm gaps ≥ 8 mm deep
  - edges ≤ 4 cm on LOD0 panels
  - TEXCOORD_1 bake layout per LOD, with an RGBA8 AO/curvature/substrate bake as `occlusionTexture` (`texCoord: 1`)
  - no coplanar overlaps
- **Crumple deformer.** Vertex caps per hit by tier: 14k / 9k / 5k / 3k. Dent jobs run per mesh, so moderate separate panel meshes are better than one shell.

## 6. My view: should the car pipeline be rebuilt, and how

**Yes, the car pipeline should be rebuilt, by consolidating what exists rather than starting from zero.** Today there are five monolithic generators (about 10.6k lines) with **no shared module** and **five different body methods**:

| Car | Body method |
|---|---|
| Aster | bevelled boxes, schema 1, rigged after the fact by OpenCity split rules |
| Halden | numpy SDF meshed with OpenVDB, then decimated and re-projected |
| Mote | analytic loft with SDF iso-contour cuts, flanges and inner skins |
| Vireo | subdivision cage with creases |
| Tolvan | bevelled prisms and booleans (fine for a cab-over truck) |

Every improvement (bakes, UV1, gaps, lamp units, LODs, the A3e contract) has to be re-done five times, and quality varies car to car.

My recommendation:

1. **One shared car library in GameSystems** (`scripts/carkit/` package): surface, cut, part, kits, contract, bake, LOD, export, validate. Each car becomes a design file of curves and car-specific parts, a few hundred lines instead of 2–3k.
2. **Base the library on Mote's method**, which is closest to the A3e mesh contract and shades continuously across gaps. Add `a8/wip`'s explicit-fillet sweep and Coons tops as the surface layer, and **make body side and greenhouse one surface** with the DLO cut from it.
3. **Make pivots, seat points and anchors outputs of the design**, written to vehicle.json/seats.json/anchors.json, instead of inputs inherited from the old models. Most consumers already read these files. The hard-coded name lists (damage-rigs, split rules, `TUNING`) are the parts to keep or migrate deliberately.
4. **Move the Aster to schema 2** like the rest. Retire its split rules and the legacy paint and lamp paths once nothing else depends on them.
5. **Change the design loop.** Key lines should be authored as 2D curves (side silhouette, plan, beltline, DLO, lamp and grille graphics), possibly from a user-approved sketch or blueprint, not as dictionaries of scalars. Hold an early **graphics-on** look gate with DLO glass, lamps, grille, shut lines and wheels, at fixed cameras, and get a human yes/no before any detailing. An agent tuning numbers blind was the slowest part of A8.
6. **Automate the gates.** A contract validator (names, pivots, budgets, gap width and depth, edge length, closed skin, UV1 overlap and padding) plus a fixed-camera render sheet per build, so every car is held to the same rubric.
7. **Bake + TEXCOORD_1, LOD-by-re-evaluation and the wheel/lamp/interior kits** belong in the library once, shared by all cars.

## 7. Open items left by A8

- The uncapped frame-time baseline (all four tiers, traffic-heavy, `scripts/opencity-gpu-bench.mjs --uncapped` under `.build-lock`) was **not captured**.
- The `docs/GOALS` row for A8 and `docs/A8_CAR_MODELS_NOTES.md` were not written. This hand-off replaces the notes until the plan is approved.
- The scratch `.blend` and full-size PNGs are in `C:\Tools\BlenderWorkTemp\render\a8\`. That folder is not durable, but both can be regenerated from `a8/wip`.
