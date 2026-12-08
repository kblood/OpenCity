# Vehicle system direction (2026-12)

**This is the plan; nothing in it is implemented yet.** The user approved it on 2026-12-05: M0 and lanes C and E have started,
A3e is parked, and the asset storage is decided (§17). The other decisions in §17 are still open.

Written by the A3e lane after the car lanes were paused, at the user's request. It replaces the draft named
`CAR_SYSTEM_DIRECTION_2026-12.md`, because the scope now covers every vehicle class.

It includes the user's direction relayed by the coordinator on 2026-12-05:
- engineered cars;
- destruction from day one;
- a city full of vehicles;
- customisation;
- **damage that changes handling, as a hard requirement**;
- **boats, aircraft, motorcycles and bicycles in scope**, overriding the project review's suggestion to freeze them.

It also folds in two handoffs:
- A8: `docs/A8_HANDOFF.md`, GameSystems branch `a8/wip` at `2b039ab`;
- A3: `docs/A3_CRASH_VIEWS_HANDOFF.md`, `docs/P6A_DAMAGE_NOTES.md`, GameSystems `f5ec628`.

## 1. Summary

- **One class-generic vehicle kit** in GameSystems, with a thin OpenCity adapter. Every class shares:
  - parts with pivots and joints;
  - per-component health;
  - one tunable parameter set that damage and upgrades both act on;
  - customisation slots and a build record;
  - LODs and a four-level fidelity ladder;
  - seats with entry points and rider poses.

  Each class plugs in **its own dynamics model** behind one interface: car, two-wheeler, marine, air (§11).
- **Design vehicles the way manufacturers do.**
  - A shared **platform** carries the hard points, structure and systems.
  - A body design on top is cut into real parts: closures on hinges, an engine bay, glass panes, lamp assemblies, wheels with brakes.
  - Every part is a named node with a joint, mass, attachment strength, material, slot and health.
- **Consolidate the asset pipeline; don't start from zero.** I agree with A8.
  - The five per-car generators (about 10.6k lines, five body methods, no shared code) become **one `carkit` library**.
  - It is based on the Mote's method (one analytic surface, panels cut along curves with real gaps and flanges) plus A8's
    explicit-fillet sweep.
  - Each vehicle is a **design `.blend` holding its key lines as curves**, editable by hand in Blender or by an agent. Pivots and
    seats are outputs of the design.
- **Evolve the runtime.** The core, the car dynamics, the tyre model, the damage state and the event names keep their APIs (§13).
  Generic rendering moves out of OpenCity into a kit `vehicle-render` module.
- **Damage changes handling, gradually.** A modifier evaluator maps component health and upgrades onto the same physics parameters
  (§6).
  - Dents run per panel inside a safety cell, with fold lines. That answers the limits A3 found.
  - Scratches, dirt and mud live in a UV1 wear field, so they follow dents.
- **The player owns many vehicles, of any class.** The **build record** is the unit that gets saved. B9's garages and ownership
  registry store any number of them and spawn them cheaply (§9a). The hero vehicles are pipeline prototypes, not the player's car.
- **Order, as the user set it:**
  1. **car hero (M1)**, after a surfacing spike (M0);
  2. **motorcycle and bicycle heroes (K1)**;
  3. **boat hero (K2)**, built on C15's water extension;
  4. **helicopter, then plane heroes (K3)**.

  Car scale-out lanes run alongside K1–K3. Every milestone has a visual gate **and** a test-drive gate (§15).

## 2. Requirements (as relayed)

1. **Engineered vehicles.** Hard points and crash structure; closures on real hinges; an engine bay; glass panes; an interior;
   lamp assemblies; bumpers, wings and mirrors; wheels with brakes. Every part can open, deform, detach, shatter, be repaired or
   be swapped. Platforms are shared.
2. **Destruction from day one.**
   - Per-panel deformation and crumple zones.
   - Parts detach.
   - Per-pane glass cracks and shatters.
   - Tyres deflate and the vehicle runs on rims.
   - Fuel-tank and engine damage affect the simulation.
   - Scratches, dirt and mud are material layers.
3. **Hyper-real graphics and physics in an open city:** LODs, impostors, a fidelity ladder, quality tiers.
4. **Customisation:**
   - decals and liveries;
   - paint finishes (metallic, matte, pearl, chrome) and wraps;
   - body kits, wheels and tyres, tint, lights;
   - performance tuning that changes the physics;
   - a garage flow, with saves through the SaveService.
5. **Damage changes handling (required).**
   - Engine damage lowers power and top speed, then brings misfire, hesitation, overheating, smoke and a stall.
   - Flat tyres pull and cut grip. Rims give very low grip and sparks.
   - Bent suspension changes alignment (pull, wobble). Damaged steering is slow.
   - Dragging parts add drag and noise.
   - All of it is gradual. Per-component health feeds a tunable mapping shared with tuning.
   - A test-drive gate per milestone.
6. **All vehicle classes.**
   - Classes: cars; motorcycles (sport, cruiser, dirt); bicycles (including BMX); boats; helicopters; small planes (jets later).
   - Per class: its own dynamics, rider animation (mount and dismount, sitting, lean, pedalling, pilot pose), its own hero vehicle
     and its own test-drive gate.
   - Boats build on C15's water extension.

### Ideas from public coverage of a recent open-world game (ideas only; no names, UI or presentation copied)

| Idea | Where it lands |
|---|---|
| Open the bonnet and boot; the boot stores weapons and clothes | Closures with joints (§5); cargo already exists |
| A while-driving menu for windows, hazards, indicators, lights | A window slide joint; `setIndicators` and `setLights` exist; OpenCity owns the menu |
| Windows shatter, tanks rupture, more panels deform, dirt builds up | §6, §8 |
| Physics tuned per vehicle type | One dynamics model per class (§11), with a base per platform |
| Shot tyres put the car on its rims | The existing tyre stages + sparks + the mapping (§6) |
| Repair, respray and mod shops | §9 |
| Mud; mirrors and bumpers detaching; component failure affecting handling | Required (§6, §8) |

## 3. How others do it (research)

- **Cars.**
  - AAA studios start from CAD and scans and hand-finish the hero mesh (about 270 days per GT7 car); LODs are generated.
  - BeamNG and modders use blueprint-driven mid-poly modelling, and BeamNG has a Template Car Generator.
  - Cargen draws 14 body types from one parametric body.
  - Real designers work in order: hard points, then 2D key lines, then one A-surface, then panels cut along split lines with
    3–5 mm gaps and flanges. Platform sharing gives variety cheaply.
  - AI image-to-3D can't yet do smooth surfaces with sharp edges.
- **Paint.** Base + flakes (own normal) + clear coat (own normal), at roughness 0.02–0.04. three.js `MeshPhysicalMaterial` has clear
  coat, clear-coat normal and iridescence; glTF carries them.
- **Deformation.** BeamNG uses a soft-body node-beam structure, too expensive for a city in a browser. Wreckfest uses bolt-on parts
  as constrained rigid bodies. Wear is masks over detail textures everywhere.
- **Damage and handling.** BeamNG gets it from the soft body. Open-world games use parameter modifiers per component, which is our
  class.
- **Two-wheelers.**
  - Steady lean follows `tan φ = v² / (g r)`. Counter-steer emerges when a controller steers to reach a target lean.
  - Jolt's C++ library has a `MotorcycleController` with a lean spring, per the Jolt-JNI docs. Whether JoltPhysics.js exposes it
    has to be checked in `JoltJS.idl`.
- **Helicopters.** Games run a spectrum.
  - Arcade: one lift force from the collective, about 5 % of the maths of a full model.
  - Sim: rotor, swashplate, torque, translational lift, vortex ring state.
  - An assist slider between the two is the usual design. A Naval Postgraduate School thesis built a game-ready helicopter model.
- **Boats.** Multi-point buoyancy against a sampled water surface, linear and quadratic drag, a planing lift term, propeller thrust
  and rudder force that need flow. One buoyancy plane per body is too coarse for a planing hull.
- **City scale.** `BatchedMesh` per-instance LOD (a three.js example runs 500k instances with five LODs); octahedral impostors (a
  three.js library exists); physics fidelity by distance; rail traffic with kinematic proxies, which OpenCity already has.

## 4. Honest assessment: reuse, consolidate or rebuild

### What the handoffs showed

- **A8 (models).**
  - Five generators, five methods, no shared code: every improvement has to be made five times.
  - The failure references on file:
    - the Aster is bevelled boxes;
    - the Vireo's subdivision cage is "pillowy, with undefined feature lines";
    - A8's rejected v3 is a "cab on body": two separate surfaces, soap-bar ends, no graphics.
  - Fixed schema-1 hinge and seat points force 1980s proportions, and tuning about 20 scalars per section blind converges badly.
  - **What worked:** explicit fillets (crisp lines); LOD by re-evaluating the surface; the wheels and tyres; Mote's cut method.
- **A3 (crashes).**
  - Single-plane crush gives every dent a dish shape, with no folds and no per-part behaviour.
  - Contacts are box contacts 5–10 cm outside the skin, saved by an on-surface snap.
  - Per-tier vertex caps (14k, 9k, 5k, 3k) shape the look, which is why the dense Halden dents only modestly.
  - Scratch strokes stay at the pristine position and still read as blotchy white patches.
  - Reusable: corner crumple (`f5ec628`), `followCar`, and the six views per car in `scripts/player-crash-smoke.mjs`.
  - From P6A: smoke at 38 % and 55 %, fire at 72 %; power is cut by 0.85 × engine damage; OpenCity adds misfire bursts from 50 %.
- **`src/game/city/police-air.js` (147 lines).**
  - A helicopter made of spheres and boxes, with **no physics body and no flight model**.
  - It station-keeps 32 m behind, 15 m to the side and 19 m above the suspect, with an exponential lerp, and spins its rotor.
  - `sees()` is a line-of-sight raycast.
  - Its searchlight is a SpotLight kept in the scene at intensity 0, so lit programs never relink (the A7g lesson), with an
    additive beam shader and a spot shadow throttled to 0.23 s on HIGH only.
  - Verdict in §11.
- **C15 water.** There is no `extensions/water` on GameSystems `main` yet. §11 names the interface boats need from it.

### Verdict per piece

| Piece | Verdict |
|---|---|
| Five car generators | **Consolidate into `carkit`** (§10): Mote's method + A8's fillet sweep, body and greenhouse as one surface family, A8's wheels. Retire the per-car generators as cars migrate. |
| Subdivision cages | **Fallback only**, as the way in for hand-modelled or commissioned bodies. |
| Model contract (`vehicle_model_spec.md` v2) | **Extend to schema 3**, a class-generic superset (§5). Move the Aster from schema 1. |
| Vehicle core (`extensions/vehicle`): resources, fuel, lights, parts, locks, cargo, checkpoint | **Reuse.** It is already mostly class-agnostic. Add the `class` field, class-specific control fields, build records and slots. |
| Car dynamics (`vehicle-dynamics`: four tiers, 120 Hz, tyres with wet grip, seats, entry and exit) | **Reuse as the car model.** Its wheel names are FL, FR, RL and RR, which is fine for cars. Add components and the evaluator; move OpenCity's misfire bursts into it. |
| Tyre damage (intact → punctured → flat → rim, pull, MINIMAL approximation) | **Reuse** for every wheeled class. |
| Zone damage and engine stages | **Reuse.** Zones become a roll-up of component health; the zone list is defined per platform. |
| Crumple (`crumple.js`) | **Reuse the core; change how it is applied:** per panel, per-part stiffness, fold lines, a safety-cell clamp, an ms-per-frame budget; part contacts on F0 (§6–7). |
| Part reactions (`rig.parts`, `damage-rigs.js`) | **Reuse the thresholds** in the part schema. Retire the hard-coded name lists. |
| Glass | **Rebuild the look** (laminated versus tempered, holes, shatter). Keep the thresholds and `damage:glass`. |
| Scratches | **Keep the event model and save format; rebuild the look** in the UV1 wear field. |
| Fuel port and spill | **Reuse** for every class with a tank. |
| Ragdoll (`hitreact/ragdoll-driver.js`) | **Reuse** for riders falling off bikes and occupants thrown out. |
| A3e lighting (parked on branch `a3e/rendering-wip`) | **Parked** by the user's decision. A3e-R decides keep, redo or drop after M1 (§16). |
| OpenCity rendering (`visuals.js`, batches, pivots, lamp batches, dent queue) | **Move** into `vehicle-render`. |
| Rail traffic + `traffic-proxy.js` | **Reuse** as F2 for every road class. |
| `police-air.js` | **Reuse** the searchlight and the station-keeping. **Replace** the model and the kinematic flight at F0 and F1 (§11). |
| Jolt host joints | **Reuse; extend** with a joint-load readout and break. |
| Impostors, two-wheel, marine and air dynamics, rider poses | **New.** |
| Save | **Depend on** the SaveService, through the `checkpoint` contract. |

## 5. Vehicle design spec (class-generic)

### Platform: `platforms/<id>.platform.json`

Every class has these blocks. The class-specific `package` block is described after the list.

- **`class`**: `car | motorcycle | bicycle | boat | helicopter | plane`.
- **Hard points**, named.
- **Structure.**
  - Safety cell or crumple zones.
  - Mount points and hinge ranges for every closure and **slot**.
- **Systems.**
  - Engine or motor, or pedals.
  - Fuel tank, electrics, cooling.
  - Exhaust, drive layout.
- **Seats.** H-points and pose types (§12).
- **Dynamics base.** The keys of that class's dynamics model.

| Class | `package` (hard points beyond the shared ones) | Example platforms |
|---|---|---|
| Car | Wheelbase and track ranges, wheel envelopes, firewall, A, B and C pillars, roof rail, sill, safety cell, crash rails | P1 compact, P2 midsize, P3 body-on-frame, P4 truck (Tolvan) |
| Motorcycle | Wheelbase, rake and trail, swingarm pivot, seat height, peg and grip points, centre of mass, frame | Sport, cruiser, dirt |
| Bicycle | Frame geometry (stack, reach, head and seat angles), crank and bottom bracket, wheel size, gearing | City, road, BMX |
| Boat | Length, beam, deadrise, displacement, **hull sample sections**, prop and rudder positions, helm | Planing runabout, displacement launch |
| Helicopter | Mast position, rotor diameter, tail boom and tail-rotor position, skids or wheels, cabin | Light utility |
| Plane | Wing area and span, aspect ratio, centre of lift versus centre of mass, control surfaces, gear, engine | Light single-prop; jet later |

### Body design: `vehicles/<id>/design.blend`

The design file holds:
- the platform link;
- **key lines as Blender curve objects**: side silhouette, plan, beltline and shoulder, feature lines, window outline, split lines,
  lamp and grille graphics (and for other classes: fairing lines, hull chines, fuselage stations);
- section keyframes with fillets;
- slot choices;
- vehicle-specific parts.

A person can edit it in Blender's viewport; an agent edits it through bpy. Hinge pivots, seats and anchors are **outputs**, inside
the platform's ranges.

### Part schema: `vehicle.json` schema 3, a strict superset of v2

Every v2 node name stays: `Body`, `Steer_/Wheel_/Tire_<label>`, `Door_FL`, `Hood`, `Trunk`, `FuelFlap`, `Lamp_*`, `Seat_*`,
`Cargo`, `Glass_*`. Assemblies hang under each part's pivot as `<Part>_<Piece>`:

```
Car:   Door_FL → Door_FL_Skin, _Inner, _Card, _Handle, _Latch; Glass_Door_FL (slide); Mirror_L
       Hood → Hood_Skin, _Inner, _Strut, _Latch; Bumper_F/R, Wing_FL/FR, Grille, Spoiler, Skirt_L/R
       Engine → Engine_Block, _Intake, _Radiator, _Battery; FuelTank; Exhaust; Interior → Dash, seats, Wheel_Steering, Pedals
Bike:  Fork → Steer_F → Wheel_F; Swingarm → Wheel_R; Handlebar → Grip_L/R, Lever_Brake, Lever_Clutch; Peg_L/R or Pedal_L/R + Crank;
       Chain; Fairing_*, Tank, Seat_Rider, Kickstand
Boat:  Hull → Hull_Sec_0..N (sections for breach); Outboard or Prop + Rudder; Helm → Wheel_Helm, Throttle; Windscreen, Seat_*
Heli:  Rotor_Main (spin pivot) → Blade_0..N; Rotor_Tail; Door_*; Skid_L/R or Gear_*; Cyclic, Collective, Pedals; Searchlight slot
Plane: Wing_L/R → Aileron_L/R, Flap_L/R; Elevator; Rudder; Prop; Gear_Nose/L/R → Wheel_*; Canopy or Door_*; Stick or Yoke, Pedals
Wheels: N wheels with labels from the platform (cars FL/FR/RL/RR; bikes F/R; planes N/L/R); Tire mesh origin on the axle
Lamps: Lamp_<function>_<side> assemblies (housing, reflector, projector, lens), as in v2
```

New keys per part (the v2 keys `node`, `kind`, `side`, `pivot`, `axis`, `openAngleRad`, `openSeconds`, `lockable`, `slide` are
unchanged):

| Key | Meaning |
|---|---|
| `kind` | The v2 kinds plus class kinds: `canopy`, `fork`, `swingarm`, `chain`, `handlebar`, `hull_section`, `propeller`, `rudder`, `rotor_main`, `rotor_tail`, `aileron`, `elevator`, `flap`, `gear`, `kickstand` |
| `slot` | Swap slot; variants fit the platform's mounts |
| `joint` | `{ type: hinge \| slide \| spin \| fixed \| bolted, axis, limits, latch: { strength } }` |
| `massKg` | Debris mass and mass roll-up |
| `attach` | `{ breakImpulseNs, crushOpenM, crushDetachM, hingeBendNs }`: the current `rig.parts` thresholds |
| `zone` | Roll-up zone (zones are listed per platform) |
| `deform` | `{ stiffness, maxCrushM, foldLines }` |
| `glass` | `laminated \| tempered \| acrylic` (canopies and windscreens) |
| `component` | The simulated component the part belongs to |
| `material` | Library id, with `paintable` and `livery` flags |
| `repair` | Cost and time class |
| `collider` | A baked convex hull |

The values are Blender custom properties on the nodes. The exporter writes `vehicle.json`, `seats.json` and `anchors.json`.

## 6. Damage: components, one parameter set, destruction

### Components (health 0–1; it only builds up, and repair resets it)

| Class | Components |
|---|---|
| Every class | engine or motor, fuel tank, fuel line, electrics; per panel: attach and dent; per pane: glass; per lamp: lamp |
| Wheeled classes | per wheel: tyre (today's four stages), rim, suspension, alignment (signed toe and camber); steering, brakes |
| Car | cooling, transmission, clutch |
| Motorcycle | fork, frame, chain, clutch, cooling |
| Bicycle | fork, frame, chain (off means no drive), gears, brakes |
| Boat | hull sections (breach → water ingress), propeller, rudder or outboard steering, bilge pump |
| Helicopter | main rotor, tail rotor, gearbox, engine, controls, skids or gear |
| Plane | each wing, aileron, elevator, rudder, flaps, prop, gear legs |

How damage arrives:
- **Impacts** use the existing impulse → Δv → zone path, then split over the components behind the part that was hit.
- **Bullets** go to the part a ray hits.
- **Wear** comes from state: overheating, running on a rim, a slipped chain.

### One parameter set for damage and upgrades

```
effective = evaluate(platform base + body deltas, [...upgrades, ...damageModifiers(components), environment])
```

- A modifier is `{ param, op: mul | add | set, curve }`. The curve is piecewise-linear data in `vehicle-modifiers.json`, per class
  and platform, and can be overridden per vehicle.
- Upgrades are modifiers on the **same** parameters.
- `environment` is road surface grip (R1's wet-grip merge), water state (C15) or air density and wind.
- The evaluator is pure and deterministic, knows nothing of physics, and reruns only when inputs change.

| Damage | Params (tunable curves) | Feel |
|---|---|---|
| Engine | Torque scale (today 0.85 × damage), rev limit and top speed, throttle lag, seeded misfire dropouts (OpenCity's bursts move here), hesitation | Gradual loss, then stutter, then smoke at 38 % and 55 %, then fire at 72 % (as today) |
| Cooling | Coolant temperature; overheating cuts torque and raises misfire; **stall** with a restart chance | Overheats when pushed, then stalls |
| Fuel | Leak into the existing fuel port (pools, fire); empty stops the engine | A trail; a fire risk |
| Transmission or chain | Shift delay, lost gears, slip; a bicycle chain off means no drive | Sluggish; dead pedals |
| Tyre | Today's profiles (radius, grip, stiffness, rolling resistance) + sparks on a rim; on two wheels a flat also caps lean and raises the fall risk | Strong pull; a rim skates; a bike wobbles |
| Rim (bent) | Radial runout oscillating with wheel angle | Wobble that grows with speed |
| Suspension or fork | Spring and damper scale; ride drop; fork offset | Leans, bounces; a bike tracks off-line |
| Alignment | Toe and camber → lateral force and tyre wear; shown on the `Steer_` pivot | Pulls; unstable at speed |
| Steering | Ratio up, dead zone, lag, less lock | Slow and vague |
| Dragging part | Drag force, sparks, noise; it detaches over a speed | Draggy and loud |
| Hull section (boat) | Water ingress rate → added mass at that section → list, trim, sinking; drag up | Heavy and listing, then sinking |
| Prop or rudder (boat) | Thrust scale, cavitation onset; rudder authority | Slow, wide turns |
| Main rotor | Lift scale, vibration, control lag | Struggles to hold altitude |
| Tail rotor | Anti-torque scale; at 0 the helicopter **spins** | Yaw creep, then a spin |
| Wing or control surface | Lift asymmetry → roll; authority scale per surface; drag | Pulls into a roll; stiff controls |
| Gear leg | Collapse → belly or skid contact | A hard landing |
| Body | Drag and downforce deltas; mass lost with detached parts | Small but measurable |

Curves are continuous and stages are thresholds on the same values, so damage is **gradual by construction**. Warnings and engine
audio read the same values.

### Physical destruction (all classes, at class-appropriate depth)

- **Per-panel crumple** (answers A3's limits).
  - The analytic crush runs per part with that part's stiffness.
  - It is **clamped by the safety cell**: a car's nose crushes to the firewall and its doors to sill depth.
  - Panels fold along authored **fold lines**: design feature lines and crash-rail initiators.
  - The work is budgeted in **ms per frame** through the dent queue. Library meshes have a predictable density (edges ≤ 4 cm on
    LOD0), so dense vehicles no longer shrink their own dents the way the Halden does.
  - Replay stays deterministic.
- **Contacts.** On F0, a compound of part hulls gives real part contacts and routes damage to the right component. Below F0, the
  box collider and A3's on-surface snap stay.
- **Closures and detachment.**
  - A latch pops; a hinge bends (a door sags); past `breakImpulseNs` the part detaches.
  - On F0, open doors are Jolt hinges that swing, slam and rip off.
  - Detached parts are debris bodies (a pool per tier: 24, 10, 3, 0). A part can **hang** and drag first.
  - Bikes shed fairings and mirrors; aircraft can lose rotor blades, gear doors or a tail section.
- **Glass.** A laminated windscreen goes from star to spider web and stays. Tempered glass shatters into instanced cubes. Acrylic
  canopies craze. Bullet holes are decals. Each pane's state is saved.
- **Tyres.** Today's stages, plus a bulge and flap, and sparks and grooves on a rim.
- **Riders and occupants.**
  - Bike riders fall off as a ragdoll (`hitreact/ragdoll-driver.js`) on a lowside, a highside or an impact over threshold.
  - Car occupants keep today's `vehicle:occupant-eject`.
  - Boat occupants can be thrown into the water.
- **Honest limit.** No soft-body physics for city traffic. If per-panel crumple fails the car hero's crash gate, an optional R&D lane
  tries a coarse node-beam lattice for F0 only.

## 7. Fidelity ladder (every class)

| Level | Which vehicles | Car | Two-wheeler | Boat | Aircraft |
|---|---|---|---|---|---|
| **F0 hero** | Player's vehicle; any vehicle in an incident with it within ~15 m | Dynamics HIGH 120 Hz, part hulls, Jolt joints, debris, full evaluator; LOD0 | Full lean model, rider IK, ragdoll falls; LOD0 | Multi-point buoyancy, planing, wake into C15; LOD0 | Full flight model at the chosen assist level; LOD0 |
| **F1 near** | ≤ ~60 m (aircraft ≤ ~300 m), or chased | MEDIUM or LOW, box + snap, animated closures; LOD1 | Kinematic lean from path curvature; ragdoll only on a hit; LOD1 | Four-point buoyancy, decal wake; LOD1 | Same model under an AI autopilot (one body, cheap); LOD1 |
| **F2 traffic** | Rail or route vehicles | Rail + kinematic proxy (today's `traffic-proxy.js`) | Rail + proxy | Spline route at C15's surface height | Spline or station-keeping (today's `police-air.js`) |
| **F3 far** | Beyond ~150 m | Octahedral impostor with a paint-tint mask | Impostor | Impostor | Impostor, or a light point at night |

- **Promotion.** A hit, a gunshot, the player's proximity or a mission flag promotes a vehicle in the same frame. Dents and
  component state replay deterministically, so nothing visibly changes.
- **Demotion** happens only out of view and settled.
- **Caps** on F0 and F1 counts are set per tier; the current dynamic-body cap is 0–5. M1 measures the real numbers.
- **Visual LOD distances** stay as today (A8): HIGH 5.5/23/68 m, MEDIUM 4.5/17/56 m, LOW 3.25/11/44 m, MINIMAL 0/7/34 m.
  Aircraft get their own, longer bands.
- **Jolt work.** The host has hinge (with limits), fixed, point and swing-twist joints. It gains `jointLoad(joint)` (the
  accumulated lambda) and a break threshold; Cannon gets the same API. Jolt has no built-in breakable joint.

## 8. Materials and rendering

- **Lighting.** Car reflections (a procedural city cube map with PMREM, specular only) and contact shadows. Then baked AO as an
  `occlusionTexture` on UV1. Vehicles on master reflect nothing. A3e built the reflections and contact shadows; that work is parked
  on `a3e/rendering-wip`, and A3e-R decides after M1 whether lane E keeps it, redoes it or drops it (§16).
- **Paint finishes** (one material model):

  | Finish | How it's made |
  |---|---|
  | Solid | Base + clear coat at roughness 0.02–0.04 |
  | Metallic | Solid + base flakes (A3e paint detail) + orange peel |
  | Pearl | Metallic + iridescence |
  | Matte or satin | No clear coat, high roughness |
  | Chrome | Metalness 1, roughness ~0.05 |
  | Wrap | Texture in UV1 |

  A secondary colour sits on a mask. Boats add gelcoat and antifouling; aircraft add a painted fuselage and bare-metal finishes.
- **One UV1 atlas does three jobs.** Every LOD has a non-overlapping UV1 that carries:
  - the AO, curvature and substrate bake (A8's plan);
  - the **livery**: decals are box-projected into it when the garage closes, then baked, so they cost one lookup at runtime;
  - the **wear field**: scratches (clear coat → base → primer → metal, with paint transfer, drawn from CC0 detail textures, not
    lines), dirt and dust, mud, wet, and salt stain and waterline for boats.

  Wear in UV1 **follows dents**, which fixes A3's finding. Bullet holes use projected decals.
- **Glass**: tint, laminated, tempered and acrylic states, rain, dirt and crack layers.
- **Lamps**: assemblies with light-colour options. **Accessories**: searchlight (from `police-air.js`), light bars, navigation and
  strobe lights for aircraft and boats.
- **Water interaction** (boats): wake, spray and foam come from `water.disturb` and the C15 renderer, plus a waterline wetness band.
- **Tiers.** LOD0, LOD1, LOD2 and an impostor.
  - LODs come from **re-evaluating the surface** (A8), not decimation.
  - Paint detail and wear switch per tier with no recompile.
  - Car budgets: LOD0 120–150k triangles (cap 160k), LOD1 20–25k (cap 45k), LOD2 ≤ 8k. Bikes get about half; aircraft and boats
    are set at their hero milestone.

## 9. Customisation and tuning data model (every class)

```jsonc
{
  "schema": "gamesystems.vehicle-build.v1",
  "class": "car", "model": "hero_sedan", "platform": "p1",
  "paint": { "primary": { "color": "#2b4a5c", "finish": "metallic", "flake": 0.6 },
             "secondary": { "color": "#111", "finish": "solid", "mask": "roof" }, "wrap": null },
  "livery": [ { "decal": "stripe_01", "projection": { "position": [], "size": [], "normal": [] }, "color": "#fff" } ],
  "parts":  { "bumper_f": "bumper_f_sport", "spoiler": "spoiler_lip" },
  "wheels": { "rim": "rim_5spoke", "diameterIn": 17, "tyre": "tyre_sport", "widthMm": 225, "offsetM": 0.01 },
  "glassTint": 0.35, "lights": { "head": "led_cool" }, "accessories": { "searchlight": null },
  "upgrades": { "engine": 2, "turbo": 1, "exhaust": 1, "transmission": "close_ratio",
                "suspension": { "heightM": -0.03, "stiffness": 1.2, "damping": 1.15 }, "brakes": 2, "tyres": "sport" },
  "condition": { "damage": "<captureDamage v2>", "components": {}, "wear": { "dirt": 0.3, "mud": 0.1 }, "scratches": [] }
}
```

- **Slots** come from the part schema, per class:
  - cars: bumpers, spoilers, skirts;
  - bikes: exhaust, fairing, bars, seat;
  - BMX: pegs, bars;
  - boats: outboard, tower;
  - aircraft: livery, prop, avionics.
- **Upgrade tables** per class are modifiers on that class's parameters:
  - car: engine, turbo, exhaust, gearing, suspension, brakes, tyres;
  - bike: engine, exhaust, gearing, suspension, tyres;
  - bicycle: gearing, tyres, weight;
  - boat: engine, prop pitch, trim tabs;
  - aircraft: engine, prop.

  Each carries a price, a mass delta and a visual part.
- **Garage.** The kit provides a headless `garage` API and a lab page. OpenCity provides shops (car and bike garages, marina,
  hangar), prices and UI.
  - Steps: enter, orbit camera, categories, live preview, pay, save.
  - Performance categories show predicted deltas from the class's test track (§15).
- **Repair** resets health and visuals (`vehicle:repaired` exists). **Respray** is an OpenCity game rule.
- **Save.** The build record is versioned, with a migration chain, through the `checkpoint` contract. OpenCity's SaveService (P0 in
  `PROJECT_REVIEW_2026-12.md`) stores owned vehicles. Traffic stores only a seed and condition.
- **Helmets** are a character clothing slot, not a vehicle slot (§12).

## 9a. Owned vehicles and garages (with B9)

1. **The hero vehicles are prototypes.** H1 (and the K1–K3 heroes) exist to prove the pipeline end to end: one vehicle through
   design, parts, damage, customisation, the fidelity ladder and save. None of them is "the player's car". The player owns many
   vehicles of every class, and the catalog grows through M2, M7 and the later class work.
2. **The build record is the unit that gets saved.**
   - What it holds:
     - `class`, `model` (body design) and `platform`;
     - slot parts, paint, livery, wheels, tint, lights, accessories;
     - upgrades;
     - `condition`: the damage capture with its dent hit list, component health, per-pane glass, detached parts, wear and scratch
       strokes, fuel.
   - It is plain JSON, versioned (`gamesystems.vehicle-build.v<N>`) with a migration chain and golden fixtures, and it holds no
     runtime handles.
   - A garage can therefore store and restore any number of owned vehicles of any class. Restore rebuilds dents, glass and
     missing parts deterministically from `condition`.
   - B9's registry owns identity (`ownedId`), ownership, location (garage and bay, or a parked spot) and storage through the
     SaveService. The kit owns the record's schema.
3. **Garage display is cheap.**
   - Stored vehicles stay as records until a bay can be seen.
   - A visible bay spawns its vehicle **parked at F2**: no dynamics body, a sleeping proxy collider, LOD1 or LOD2, batched, with
     dents replayed once and then frozen.
   - Inside the garage, the vehicles near the player go to **F1**: a box collider so the player can walk round them, animated
     closures for inspection, LOD0 or LOD1 by distance.
   - **Getting in promotes to F0** in the same frame, through the normal promotion path: the dynamics body, joints and the
     evaluator over the stored components.
   - Leaving the vehicle in a bay or parking it demotes it and captures the record.
   - A per-tier cap limits how many owned vehicles are spawned at once. The rest stay records.
4. **The interface B9's registry calls** (all additive, in the kit's `extensions/vehicle`, exposed through the OpenCity adapter):

   ```
   builds.create({ class, model, platform, ...choices }) → build             // a new purchase, filled with defaults
   builds.validate(build) → { ok, errors, version }                          // schema, slots fit the platform, known parts
   builds.migrate(build) → build                                             // to the current version; pure
   vehicles.spawn(build, { pose, fidelity: 'F2' | 'F1', parked: true, userData: { ownedId } }) → vehicleId
   vehicles.capture(vehicleId) → build                                       // current customisation + condition
   vehicles.despawn(vehicleId, { capture: true }) → build                    // unload a bay; returns the record to store
   vehicles.setFidelity(vehicleId, 'F0' | 'F1' | 'F2')                       // garage control; entry promotes automatically
   builds.preview(build) → { stats, ... }                                    // test-track predictions for the garage UI
   event vehicle:build-changed { vehicleId, ownedId, build, reason }         // garage edit, repair, settled damage, refuel → registry saves
   ```

   - Traffic and stolen vehicles become owned when the game calls `vehicles.capture` and the registry stores the result.
   - The kit never decides ownership.

## 10. Authoring pipeline: one `carkit` library (all classes)

This answers the user's point that changing cars meant editing Python: the vehicle lives in its Blender design file, and the library
is the machinery.

```
platform.json ──► platform template .blend (hard points, safety cell, envelopes, seated or riding mannequin, systems blocks)
design.blend  ──► SURFACE   one analytic surface family (A8 fillet sweep + Coons tops, Mote loft); window outline cut from it.
                            The same machinery makes fairings, hulls (chines, deadrise) and fuselages; bicycle frames use a tube kit.
              ──► CUT       2D graphics projected on the surface; 3–5 mm gaps ≥ 8 mm deep
              ──► PARTS     per-panel meshes with rolled edge, flange and inner skin; fold lines; pivots in platform ranges
              ──► KITS      wheels, tyres and brakes (from a8/wip), lamps, mirrors, grilles, engine bay, interiors, slot variants;
                            bike forks, bars, chains and cranks; outboards and props; rotors, blades, control surfaces, gear
              ──► CONTRACT  nodes, joints, part metadata, Open_* actions, vehicle.json v3, seats.json (poses, IK targets), anchors.json
              ──► BAKE      UV1 per LOD (AO, curvature, substrate, dirt affinity; also livery and wear), part hulls, impostor atlas
              ──► LOD       re-evaluate the surface at a lower density, drop kits per tier
              ──► EXPORT + VALIDATE (CI) and a fixed-camera render sheet
```

- **The design loop** follows A8's lessons.
  1. Draw the key lines in 2D, optionally from a sketch the user approves.
  2. Hold an early **graphics-on look gate** (glass, lamps, grille, shut lines, wheels) with a **human yes or no** before any
     detailing.
  3. Run zebra and curvature renders on every surface change.
- **The validator** checks:
  - names, joints and pivots;
  - that closures open without intersecting;
  - gap width and depth, edge length, a closed outer skin;
  - UV1 overlap and padding;
  - budgets;
  - that slots fit;
  - that seats have IK targets;
  - the licence ledger.
- **A hand-modelled or commissioned body** enters at SURFACE; everything after it is the same.
- **Contracts to keep or migrate deliberately** (A8 §5):
  - the tyre mesh origin on the axle;
  - `visuals.js` accepting `Paint` as well as the legacy Aster paint name;
  - the `Lamp_LED*` binding;
  - `damage-rigs.js` name lists;
  - the Aster split rules in `tools/vehicle-rig/models.mjs` (set to `[]` once authored);
  - the batching rules in `vehicle-batches.js`;
  - the RHD driver at −X;
  - `derive_anchors` TUNING.
- **Repo note (decided, §17).** Design sources (`.blend` design files and other working files) live in the Pi's git or file share,
  not in the public repos. The repos keep the exports, plus at least one complete example car with its design source. The M0 specs
  lane sets this up.

## 11. Dynamics per class

Every class model implements one interface, as the car model does today:

```
create<Class>Dynamics({ vehicle: core, physics, water?, emit }) →
  { add(id, opts), remove(id), step(dt /* fixed 120 Hz */), state(id), setTier(id, tier), updateLOD(observer),
    applyComponents(id, effectiveParams), capture(id), restore(id, snapshot) }
```

- Controls go through the core's `setControls`, with class fields (additive):
  - car: `throttle`, `brake`, `steer`, `gear`, `handbrake`;
  - two-wheeler: + `brakeFront`, `brakeRear`, `lean` (rider weight), `pedal` (cadence);
  - boat: `throttle`, `rudder`, `trim`;
  - helicopter: `collective`, `cyclic: [x, y]`, `pedals`;
  - plane: `throttle`, `pitch`, `roll`, `yaw`, `flaps`, `gear`, `brakes`.
- Every class has a single **assist slider** from 0 (arcade) to 1 (sim), saved in settings.

| Class | Module | Model |
|---|---|---|
| Car | `vehicle-dynamics` (exists) | Unchanged, plus components and the evaluator |
| Motorcycle and bicycle | `vehicle-twowheel` (new) | A Jolt rigid body with two wheel contacts and the existing tyre model per wheel. Lean is driven by a **balance controller** that steers towards the target lean `atan(v²/gr)`, so **counter-steer** emerges; a low-speed assist sits on the slider. **Wheelie and stoppie** come from longitudinal load transfer about the contact patches, with rider weight shift. **Falls**: lowside when lean demand exceeds grip, highside on grip recovery under slip, or an impact over threshold; the rider goes to ragdoll and the bike becomes a free body. **Bicycle**: pedal torque = cadence × gear ratio; bunny hop and manual for BMX. Spike: check whether JoltPhysics.js exposes Jolt's `MotorcycleController`; our own model is the plan either way. |
| Boat | `vehicle-marine` (new, needs C15) | Hull sample points per section, buoyancy per point from C15's batched surface sample, linear and quadratic drag, **planing lift** from speed and trim, **prop thrust** (lost when the prop leaves the water; cavitation at high slip), **rudder or outboard** force from the flow over it, wave response from C15's moving surface, **wake** written to `water.disturb`. Hull breach is per-section ingress, giving list, trim and sinking. Beaching and grounding use `getDepth`. |
| Helicopter | `vehicle-air` (new) | Rotor thrust along the disc axis from collective × rotor RPM, with ground effect. Cyclic tilts the disc, pedals drive tail-rotor yaw, and torque couples into yaw. Engine and rotor RPM state, with **autorotation** on engine failure. The slider runs from attitude-hold, altitude-hold and auto-trim at 0 to rate control with torque coupling, translational lift and no auto-level at 1. A tail-rotor loss gives a yaw spin. |
| Plane | `vehicle-air` (new) | Lift `½ρv²S·Cl(α)` with a **stall** break, drag polar, thrust from the prop, control-surface moments, ground effect. Gear uses wheel contacts with brakes and nose-wheel steering on **runways**. The slider adds auto-coordination and stall protection. Jets later use the same model. |

### C15 water: the interface boats need

There is no `extensions/water` on `main` yet. Boats need the following from C15, and K2 starts only after it lands.

```
water.sampleSurface(pointsXZ: Float32Array, t, out: Float32Array)  // batched: height + normal per point; the SAME function the renderer draws
water.getSurfaceHeight(x, z, t?), water.getSurfaceNormal(x, z, t?)
water.getDepth(x, z)                       // to the bed: shallows, grounding, beaching
water.getFlow(x, z)                        // current velocity
water.bodyAt(x, z) → { id, kind: 'sea' | 'river' | 'lake' | 'pool', density, level }
water.isUnderwater(point)                  // engine intake flooding, sinking, occupant breath
water.disturb({ x, z, radius, strength, velocity })   // wake, spray, impact rings
water.buoyancy.applyPoints(body, points, { volumePerPoint, linearDrag, angularDrag, dt })  // Jolt helper; many points, not one plane
water.setQuality(tier)                     // physics and rendering agree on wave detail per tier
```

Requirements on it:
- deterministic given time (needed for checkpoint and replay);
- safe at a fixed 120 Hz step;
- batched and bounded in cost;
- runs in Node, for the headless test track;
- shares its wave model with rendering, so a boat sits on the waves the player sees.

Jolt's C++ `Body` has a buoyancy-impulse helper against a single surface plane. I couldn't confirm it in the JS binding, and one
plane per body is too coarse for a planing hull anyway, hence `applyPoints`.

### `police-air.js`: what carries over

- **Keep:**
  - the searchlight (`createAirLight`, the persistent SpotLight, the beam shader, the throttled shadow), as a kit **searchlight
    accessory** for helicopters, boats and police cars;
  - the station-keeping, as the **F2 behaviour** for aircraft and as the target generator for the F0/F1 autopilot;
  - `sees()`, which stays in OpenCity's police response as a game rule.
- **Replace:**
  - the primitive model, with the helicopter hero model;
  - the kinematic flight at F0 and F1, with `vehicle-air` plus an autopilot.
- **Stable:** the adapter keeps `police-air`'s interface (`sees`, `update`, `render`, `info`, `dispose`), so `police-response.js`
  doesn't change.

## 12. Seats, riders and character animation (every class)

`seats.json` grows a pose and IK targets per seat. It stays additive to `gamesystems.vehicle-seats.v1`:

```
{ id, pose: 'sit' | 'straddle' | 'pedal' | 'stand_helm' | 'pilot_heli' | 'pilot_plane',
  hPoint, entry, exit, door?, mountSide?, ik: { handL, handR, footL, footR, hips? }, helmet?: 'recommended' | 'required',
  ejectable: true, carjack?: 'door' | 'knock_off' | null }
```

| Need | Car | Motorcycle | Bicycle | Boat | Helicopter | Plane |
|---|---|---|---|---|---|---|
| Mount and dismount | Door entry (exists) | Swing leg, kickstand | Step over | Step aboard from a dock; climb from the water | Door, step on skid | Door or canopy, wing step |
| Seated pose | Sit (exists) | Straddle, hands on grips, feet on pegs | Pedal pose | Sit or stand at the helm | Pilot: collective in the left hand, cyclic in the right, feet on pedals | Pilot: stick or yoke, throttle, pedals |
| In motion | Steer IK | **Lean** (hips follow the bike, head stays level) | Lean + **pedalling** (feet on pedals by crank angle; cadence from dynamics) | Brace in waves | Control IK follows the inputs | Control IK |
| Falls and exits | Eject (exists), bail | **Ragdoll fall**, knock-off carjack | Ragdoll fall | Thrown overboard, swim | Bail on the ground | Bail on the ground (parachute later) |

- The animation runs through GameSystems `anim-graph`. Falls use `hitreact`'s ragdoll driver.
- Helmets are a clothing slot in the character system; OpenCity decides auto-equip.
- This needs the character lanes (see `docs/C12_CHARACTER_NOTES.md`), so each K milestone has a rider-animation lane running Opus
  at high effort.

## 13. Interfaces that stay stable (lanes still running: R1, V2, C9, C15)

Every change here only adds; nothing is renamed or removed.

1. **Model contract.** Every v2 node name and sidecar; schema 3 is a superset and the validator still accepts v2, so B1's and R1's
   car entry is unchanged. Pivots and seats move only through the sidecar files; the hard-coded lists in §10 are migrated
   deliberately.
2. **GameSystems vehicle API.**
   - `createVehicleSystem`: `add`, `state`, `start`, `stop`, `setControls`, `setLights`, `setPart`, `setLocked`, `refuel`,
     `charge`, `setAdapters`, `setModes`, `step`, `remove`, `setQuality`, `dispose`.
   - Events: `vehicle:started`, `stopped`, `part`, `refueled`.
   - Plus `loadVehicleDefinition`.
   - New (additive): `class` on definitions and state; class control fields; `setBuild`, `build`, `components`.
3. **Physics.**
   - Car dynamics keys; Jolt backend (R1's jolt-truck merge); tyre surface grip (R1's wet-grip merge, which becomes the evaluator's
     `environment` input with the same numbers).
   - `damageTire`, `wheelAt`, `damageBody`, `setBodyDamage`, `enginePowerMultiplier`.
   - Host joints only gain `jointLoad` and break.
4. **Entry, exit and NPC hooks** (B1 via R1; V2).
   - Getters and calls: `vehicles.current`, `.driving`, `.driver`, `.target`, `.carjack`, `npcCarjack`, `cancelNpcCarjack`,
     `passengerEntry`, `boardPassenger`, `passengerPose`, `dropPassenger`, `interruptEntry`.
   - Events: `vehicle:entry-started`, `entered`, `carjacked`, `carjack-landed`, `bailed`, `occupant-landed`.
   - `vehicles.current` can become a bike, boat or aircraft and gains `class`. **V2** should check `class` (or the seat's `carjack`
     mode) before car-only carjack scenes.
   - A ripped-off door never blocks entry.
5. **Radio (C9).** Drive state, camera distance and pose, all unchanged. A platform declares whether it has a radio. Engine damage
   may add an audio input.
6. **Damage.**
   - Headless: `newDamage`, `accumulateDamage`, `impactAmount`, `damageZone`, `engineStage`, `reportDamage`, `captureDamage` and
     `restoreDamage`.
   - Their events: `damage:zone`, `damage:stage`, `damage:wrecked`.
   - Visual events: `damage:glass` (gains `state`), `damage:lamp`, `damage:part-detached`.
   - Game events: `vehicle:impact`, `crumple`, `scrape`, `scratch`, `damaged`, `destroyed`, `engine-smoke`, `engine-fire`,
     `tire-*`.
   - New events: `vehicle:component`, `vehicle:misfire`, `vehicle:stall`, `vehicle:rider-fall`, `vehicle:sinking`.
   - The capture is versioned; v1 restores with full component health.
   - Dent replay order, the scratch stroke format and the dent-queue job API are unchanged.
7. **Water (C15).** §11 is our request to that lane. Nothing on the vehicle side depends on it until K2.
8. **Garages and ownership (B9).** The calls in §9a are new and additive. The build record schema is versioned, and every version
   change ships a migration. B9 stores records and never reads vehicle internals.

## 14. Asset sourcing (commercial-safe; the repos are public)

- **Our own Blender work first**, published CC0.
- **Allowed inputs.**
  - CC0: ambientCG and Poly Haven textures and HDRIs.
  - CC-BY: only with an attribution entry.
  - Every input goes in R2's licence ledger.
- **Not allowed.**
  - NC or editorial licences.
  - Royalty-free marketplace models (no redistribution of source).
  - Real makes, badges, grilles, plate formats, or aircraft and boat brand liveries.
  - AI-generated bodies. AI is fine for small props.
- **Optional.** A commissioned artist under a CC0 work-for-hire agreement, entering at SURFACE.

## 15. Milestones, lanes and gates

### Gates every milestone uses

- **Visual gate.**
  - Fixed cameras: side, 3/4 front and rear, chase, top, plus close-ups chosen per class (wheel, lamp, cockpit, prop, hull).
  - Run on 4 tiers, A/B'd against the last version and scored blind by a different agent against a rubric. Any fail means not done.
  - Frame time and budgets are measured in the same run.
- **Test-drive gate** (per the user; one per class). A deterministic track runs headless (Node + Jolt, plus C15 for boats) and in
  the browser, with a scripted driver.
  - Every class is run in these states: intact; each component at 0.25, 0.5 and 0.75; the class's failure cases; each upgrade.
  - It asserts the **direction and size** of each change against tuned bands.
  - Metrics get **monotonically worse** as damage rises, and upgrades move them the other way.
  - Plus a recorded drive with real keys, so the handling is felt.

  | Class | Metrics | Damage cases |
  |---|---|---|
  | Car | 0–100 km/h, top speed, 100–0 braking, skidpad g, slalom, lane-change yaw rate, **straight-line pull** per 100 m, steering yaw gain, lap time | Flat, rim, bent corner, steering 50 %, dragging bumper, engine misfire, overheat, stall |
  | Motorcycle | Lean versus `atan(v²/gr)`; counter-steer sign at turn-in; low-speed stability with assist; wheelie and stoppie onset; slalom; braking; lap time | Bent fork (wobble grows with speed); flat front (lean cap, fall risk); engine; chain; lowside and highside thresholds |
  | Bicycle | Cadence × gear → speed; lean; balance at walking pace; bunny hop height (BMX); crank angle and foot IK in sync | Chain off (no drive), bent wheel, flat |
  | Boat | Static draft and trim versus design; time to plane; top speed; turning circle; stopping; pitch and heave against wave height; wake visible | Hull breach (time to sink, list side), prop out of the water, rudder loss, grounding |
  | Helicopter | Hover drift per 10 s at assist 0 and 1; climb rate; top speed; turn | Tail-rotor loss (yaw rate), engine failure (autorotation descent band, landable with a flare at assist 1), rotor strike |
  | Plane | Takeoff roll, rotation speed, stall speed and break, climb, turn rate, engine-off glide ratio, landing roll | Aileron loss (roll authority), wing damage (roll pull), gear collapse (belly landing) |

- **Crash gate** (classes with dents).
  - A3's `followCar` and six views (`scripts/player-crash-smoke.mjs`): T-bone, frontal, wall, corner, pole, tail.
  - Checks: dents crease rather than dish; the cabin holds; parts detach; glass behaves by type; LOD replay is identical; every
    model dents comparably (the Halden case).
  - Build in an isolated worktree (A3's lesson).

### Milestones

| # | Milestone | Lanes (model) | Gates |
|---|---|---|---|
| **M0** | **Specs and surfacing spike.** Class-generic platform, part schema 3, components, modifier tables, build record, seats with poses, and the dynamics interface, all written as specs **for every class now**. Seed `carkit` (Mote + A8 sweep + A8 wheels). One P1 sedan as one surface family with key lines as curves and graphics on early. | 2: surfacing (Opus xhigh), specs (Sonnet high) | Zebra continuity; blind review against class photos and the three failure references; **a human yes or no on the look** (decides the body method); every §2 requirement maps to a field for every class |
| **M1** | **Car hero H1, end to end** on P1 (a pipeline prototype, not the player's car; §9a). Lanes: **A** body and panels; **B** kits; **C** kit extraction to `vehicle-render` + schema 3 loader and validator; **D** physics (part hulls, joints, break, debris, components, evaluator, misfire, overheat, stall); **E** materials (finishes, UV1 livery and wear, glass v2, scratches v2, car lighting, AO bake); **F** build record, upgrades, garage lab; **G** test lane. | 7 (A, B, E: Opus high or xhigh; C, D, F: Sonnet high; G: Haiku) | **All gates.** Destruction checklist: closures, a door ripped off, a bumper hangs then drops, mirrors snap, the windscreen webs, side glass shatters, a tyre goes to the rim with sparks, a tank leak catches fire, the engine stutters, overheats and stalls, scratches follow dents. Customisation: 6 finishes, a livery, a wrap, 2 wheels, a kit part, tint, lights. A save and load round-trip. OpenCity swaps a catalog car for H1 with **no change to V2, C9 or R1 code**. Real-key smokes on all tiers. |
| **K1** | **Two-wheelers: a sport motorcycle hero and a city-bicycle hero** (BMX next, in the same lanes). Lanes: models (Opus high), `vehicle-twowheel` (Opus high), **rider animation**: mount, lean, pedal, ragdoll falls, knock-off (Opus high), garage and slots (Sonnet), test (Haiku). | 5 | Visual gate; motorcycle and bicycle test-drive gates; fall and ragdoll checks; F2 rail bikes in traffic; V2 and C9 hooks behave by `class` |
| **K2** | **Boat hero: a planing runabout.** Needs C15's interface (§11). Lanes: hull model (Opus high), `vehicle-marine` (Sonnet high), helm and overboard animation (Opus high), wake and spray with C15 (Opus high), test (Haiku). | 5 | Visual gate (including the waterline and wake); boat test-drive gate on calm water and waves; breach and sinking; occupants overboard |
| **K3** | **Aircraft: a light helicopter hero, then a light-plane hero.** The helicopter replaces `police-air.js`'s model. Lanes: models (Opus high), `vehicle-air` (Opus high), pilot animation (Opus high), autopilot and police-air adapter (Sonnet), helipads and a runway in OpenCity (Sonnet), test (Haiku). | 6 | Visual gate; helicopter and plane test-drive gates at assist 0 and 1; the police helicopter still passes the police-response tests with the new model |
| M2 | Car platforms and bodies (P2, P3; 2–3 bodies each) | 2–3 (Opus xhigh) | Visual + zebra + human look check per body; test-drive per platform |
| M3 | Kits growth (every class) | 1–2 (Opus high) | Close-ups against class photos; every variant validates |
| M4 | City scale: impostors, `BatchedMesh` LOD, ladder caps, promotion replay | 1 (Sonnet high) + G | Perf per tier with N vehicles; no pop on promotion; metrics equal before and after |
| M5 | Garages and shops in OpenCity (car and bike garage, marina, hangar) on B9's garages and registry + SaveService | 1 (Sonnet) + G | Player-view smokes; save, quit, load with many owned vehicles of mixed classes; restored dents, glass and parts match the capture; bays spawn at F2 and F1 within budget; entry promotes to F0 with no pop; UI deltas match the tracks |
| M6 | Destruction depth: curves per platform; optional node-beam R&D | 1 (Opus high) | Crash and test-drive gates per platform |
| M7 | Migration: Aster (to schema 3), Mote, Vireo, Halden as design files; Tolvan keeps its truck keys; retire the per-car generators and legacy paths | 1–2 + G | All gates per car; old saves load |
| Later | Cruiser and dirt bikes, BMX tricks, displacement boats, jets | — | Their class gates |

Order:
- **M0 → M1 → K1 → K2 (after C15) → K3**, as the user set it.
- Lanes C and E started with M0 on 2026-12-05, because neither depends on the body method.
- M2–M7 (car scale-out) run alongside K1–K3.

## 16. A3e state (parked)

The user parked the A3e rendering work on 2026-12-05 rather than keeping it. It is on branch `a3e/rendering-wip` in both repos and
is not on GameSystems main or OpenCity master. The shared checkouts and the vendor copy no longer contain it.

- **GameSystems `a3e/rendering-wip`** (`cadcc91`, on `main` `8a9088f`):
  - `extensions/vehicle/reflections.js`, `contact-shadows.js`, `paint.js` (new);
  - a one-line define in `vehicle-damage/scratch-gpu.js`;
  - `docs/vehicle_scratches.md`.
- **OpenCity `a3e/rendering-wip`** (`662216b`, on `master` `6fcc023`):
  - `src/game/vehicles/car-light.js` (new);
  - hunks in `main.js`, `vehicles/index.js`, `vehicles/visuals.js` and `vehicles/vehicle-pivots.js`;
  - `tools/scratch-lab/`, `scripts/scratch-reference.mjs`, `tests/car-surface.test.js`, `tests/car-reflections.test.js`;
  - reference shots in `docs/evidence/a3e/`.
  - Running it needs the GameSystems branch synced into `src/vendor`.
- **State when parked.** Unit tests passed (vehicle set 49/49, the two A3e tests 6/6). The work was never GPU-smoked in the game.
  Each part switches off with `?carReflections=off`, `?contactShadows=off` or `?carPaint=off`.
- **Revisit: GOALS row A3e-R.** After the new vehicle system's M1, review each part (reflections, contact shadows, paint detail)
  against what lane E has built, and decide whether to keep, redo or drop it.

## 17. Decisions for the user

### Decided (2026-12-05, relayed by the coordinator)

- **Start.** M0 has started, together with lanes C (kit extraction, schema 3 loader and validator) and E (materials). This settles
  item 3.
- **A3e is parked, not kept** (item 8). The work is on branch `a3e/rendering-wip` in GameSystems and OpenCity (§16). The GOALS row
  **A3e-R** revisits it after the new system's M1 and decides keep, redo or drop.
- **Asset storage** (item 2, replacing "Git LFS or a plain commit"). Design sources go to the Pi's git or file share. At least one
  example car stays in the repo. The M0 specs lane sets this up (§10).

### Still open

1. **Body method.** M0 tries the consolidated `carkit`. The fallbacks are hand-modelled bodies or a commissioned artist, entering at
   the same step. The human look check at the M0 gate decides it.
2. ~~`.blend` design files: Git LFS or a plain commit.~~ Decided above.
3. ~~Whether lanes C and E start now, alongside M0.~~ Decided above.
4. **First-release scope** per class: car platforms and bodies; which bikes, boats and aircraft.
5. **Performance targets** per tier: frame time, and F0 and F1 counts per class.
6. Whether to fund the **node-beam R&D** lane.
7. **The default assist** (arcade versus sim) per class.
8. ~~A3e's uncommitted work: commit it as the start of lane E, or park it.~~ Decided above.
9. **A8's `a8/wip`**: keep it as `carkit`'s seed (recommended), or drop it.

## Sources

- **Asset pipelines:**
  - [GTPlanet: how Gran Turismo is made](https://www.gtplanet.net/how-gran-turismo-is-made/)
  - [80.lv: one GT7 car takes 270 days](https://80.lv/articles/one-gran-turismo-7-car-takes-270-days-to-make)
  - [Microsoft: vehicle LODs with Simplygon](https://developer.microsoft.com/en-us/games/articles/2025/12/level-of-detail-vehicle-models-simplygon/)
  - [Polycount: mid-poly](https://polycount.com/discussion/238054/weighted-normals-mid-poly-workflow-clarification)
  - [BeamNG vehicle workflow](https://beamng.com/game/news/blog/a-look-at-vehicle-workflow-part-2)
  - [BeamNG modelling guidelines](https://documentation.beamng.com/modding/vehicle/vehicle_modeling/)
  - [BeamNG Template Car Generator](https://documentation.beamng.com/beamng_tech/tools/template_car/)
  - [Cargen](https://superhivemarket.com/products/cargen-car-generator-for-blender)
  - [Car Primitives](https://blendermarket.com/products/car-primitives)
- **Paint:**
  - [Unreal clear coat](https://www.unrealengine.com/en-US/tech-blog/improved-shading-models-in-unreal-engine-4-25-and-beyond)
  - [VRED metallic paint](https://help.autodesk.com/cloudhelp/2015/ENU/VRED/files/GUID-E7583594-A43C-4462-A70E-058CEF9E56C0.htm)
  - [Chalmers GPU car paint](https://www.cse.chalmers.se/~uffe/xjobb/rapport.johan.nilsson.pdf)
  - [Günther et al.](https://www.sci.utah.edu/~wald/Publications/2005/CarPaint/carpaint.pdf)
  - [three.js MeshPhysicalMaterial](https://threejs.org/docs/pages/MeshPhysicalMaterial.html.md)
- **Damage and handling:**
  - [BeamNG physics](https://beamng.com/game/about/physics)
  - [JBeam](https://documentation.beamng.com/modding/vehicle/intro_jbeam/)
  - [BeamNG damage sensor](https://documentation.beamng.com/beamng_tech/sensors/damage/)
  - [BeamNG wheel and tyre model](https://www.beamng.com/game/news/blog/the-new-wheel-and-tire-model)
  - [BeamNG forum: damage and handling](https://www.beamng.com/threads/vehicle-damage-in-beamng.58736/)
  - [BeamNG forum: damaged steering](https://www.beamng.com/threads/damaged-steering-and-fighting-ffb.16433/)
  - [Kenwright 2023](https://arxiv.org/abs/2304.05045v1)
  - [GTPlanet: Wreckfest](https://www.gtplanet.net/forum/threads/274780)
- **Jolt:**
  - [constraint part `GetTotalLambda`](https://jrouwe.github.io/JoltPhysics/class_dual_axis_constraint_part.html)
  - [point constraint part](https://jrouwe.github.io/JoltPhysics/class_point_constraint_part.html)
  - [Godot's Jolt joint reading the lambda](https://remotebranch.eu/Stowage/godot/blame/commit/cb1569345a6f17da08241e645ab03cb2e1b78d2f/modules/jolt_physics/joints/jolt_pin_joint_3d.cpp)
  - [Jolt-JNI constraints](https://stephengold.github.io/jolt-jni-docs/jolt-jni-en/English/constraint.html)
  - [Jolt-JNI vehicles (MotorcycleController)](https://stephengold.github.io/jolt-jni-docs/jolt-jni-en/English/vehicle.html)
  - [JoltPhysics.js](https://jrouwe.github.io/JoltPhysics.js)
  - [Jolt release notes](https://jrouwe.github.io/JoltPhysics/md__docs_2_release_notes.html)
  - [Babylon forum: motorcycle lean](https://forum.babylonjs.com/t/how-to-prevent-motorcycle-from-falling-over/58124)
  - Unverified: the breakable-joint approach, `MotorcycleController` in the JS binding, and the buoyancy helper in the JS binding.
- **Helicopters:**
  - [Faking realism (arcade helicopter)](https://immaculate-lift-studio.github.io/studio-site/posts/faking-realism)
  - [War Thunder helicopter flight models](https://warthunder.com/en/news/5742-development-flight-models-and-physics-of-war-thunder-helicopters-en)
  - [MSFS helicopter physics](https://flyawaysimulation.com/ask/answers/msfs-2024-helicopter-flight-physics/)
  - [NPS thesis: realistic helicopter physics in games](https://calhoun.nps.edu/handle/10945/4658?show=full)
  - [Arma 3 helicopter model](https://www.pcgamer.com/changing-arma-3s-helicopters-is-bohemias-first-step-toward-a-deeper-simulation)
- **City scale:**
  - [Octahedral impostors for three.js](https://discourse.threejs.org/t/octahedral-impostors-for-three-js/80318)
  - [A forest of octahedral impostors](https://discourse.threejs.org/t/a-forest-of-octahedral-impostors/85735)
  - [BatchedMesh LOD example](https://threejs.org/examples/webgl_batch_lod_bvh.html)
  - [LOD + instancing](https://discourse.threejs.org/t/lod-instancing/20524)
  - [Impostor culling pitfall](https://app.cinevva.com/blog/2026-05-04-open-world-browser-part-19-imposters)
- **AI 3D:**
  - [Hunyuan3D 2.0](https://arxiv.org/html/2501.12202v3)
  - [Hunyuan3D 2.1](https://arxiv.org/html/2506.15442v1)
- **Open assets:**
  - [Sketchfab CC0 vehicle topology kit](https://sketchfab.com/3d-models/vehicle-topology-kit-cc0-c13e54a5c560400cb343f2284e9961e4) (confirm the licence)
- **Handoffs and code:**
  - `docs/A8_HANDOFF.md`, `docs/evidence/a8/`, GameSystems `a8/wip` (`2b039ab`)
  - `docs/A3_CRASH_VIEWS_HANDOFF.md`, `docs/P6A_DAMAGE_NOTES.md`, GameSystems `f5ec628`
  - `src/game/city/police-air.js`
- **Public game coverage**, relayed by the coordinator. Used for ideas only; I didn't verify these:
  - jalopnik.com/2321357
  - motor1.com/news/816125
  - Sportskeeda's first look at deformation
  - freedom251.com's car-damage analysis
  - KeenGamer's car-damage guide
  - iGeeksBlog's vehicle customisation piece
