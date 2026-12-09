# P6a vehicle damage

The Aster Sedan, Vireo Coupé, Mote Hatch and Halden SUV track chassis condition, four damage zones and engine health. Cannon contacts and direct shot and blast damage use the same zone and condition rules. The four zone values accumulate independently. A front hit adds more engine wear than a hit of the same strength elsewhere. Blast splash selects the side facing the blast in the car's local coordinates. The driver HUD shows chassis condition, engine health and stage, and the zones that have taken damage. Tire condition keeps its separate readout.

| Engine stage | Damage to enter | Damage to clear |
|---|---:|---:|
| Light grey smoke | 38% | Below 34% |
| Dark smoke | 55% | Below 50% |
| Fire | 72% | Fire runs the existing 3.2-second thermal fuse |

Dynamics drops available power by 0.85 times normalized engine damage. Starting at 50% damage, OpenCity cuts the remaining power to 30% for short bursts on the fixed tick. The bursts last longer as wear rises and stagger across car IDs. A wreck has zero drive power. Ignition and detonation still use the thermal, smoke and fire-fx extensions.

For pre-fire smoke, each plume starts at an anchor derived from the model's hood pivot and length, transformed by the full chassis pose. Earlier puffs drift in world space with a fraction of the car's velocity. OpenCity admits the nearest visible engine bays within 38 m. The two smoke shades share a single instanced draw with a recycled 32-puff pool. The mesh is allocated on the first visible puff. It hides when the pool empties. A pristine fleet adds no plume draw, upload or per-car effect scan.

| Quality | Active engine emitters | Pre-fire puffs |
|---|---:|---:|
| HIGH | 4 | 32 |
| MEDIUM | 3 | 20 |
| LOW | 2 | 10 |
| MINIMAL | 1 | 4 |

K saves zone damage and engine wear in the existing dynamics snapshot. The sparse `engineEffects` field preserves smoke hysteresis and remaining fire fuses, including a wreck that was still burning at save time. L clears transient particles and reconstructs the saved effects. Saves without the optional field derive their stages from engine wear. Active traffic with chassis damage is eligible for checkpoint adoption, and up to 16 recently detached damaged cars retain their identity and chassis state for promotion or checkpoint adoption.

## Visible crumple

All four quality tiers use the model-agnostic deformer in GameSystems `extensions/vehicle-damage/crumple.js`, described in its `docs/vehicle_damage.md`.

- The deformer discovers the meshes of the loaded LOD, skipping wheels, tires, brakes and fixed cabin furnishings. A discovered door or hatch liner moves behind its outer skin so coarse trim triangles do not cover the crumple. Glass cracks and lamps go dark when crushed.
- Dynamics emits `vehicle:crumple` from a crash delta-v of 1.2 m/s, before many impacts are strong enough to take chassis health. Each impact's deformation depends on delta-v, contact position, model geometry and tier.
- OpenCity records each crush by its crash id and 0.5 m cell, keeping 32 per car. It replays them when the visual is rebuilt for an LOD or quality change. The deformer is deterministic, so the replay rebuilds the same shape.
- Hits without a contact normal, such as the crime world's PIT and box contacts, are guessed outward from the car's centre. They are then moved onto the outermost panel near the point, so a 1–2 cm scrape on a curved door or quarter still dents.
- The rigs in `src/game/vehicles/damage-rigs.js` are optional extras: doors and trunk lids that pop or jam, and named panes and lamps.

| Quality | Vertices one hit may move | Folds | Buckle |
|---|---:|---:|---:|
| HIGH | 14 000 | 0.32 | 0.50 |
| MEDIUM | 9 000 | 0.30 | 0.45 |
| LOW | 5 000 | 0.22 | 0.38 |
| MINIMAL | 3 000 | none | 0.30 |

Test switches:

- `?damageRig=off` drops the rigs. Every car then deforms through the generic path alone.
- `?carVisual=box` draws every car as a primitive box-car.
- `?carVisual=raw` loads `raw-vehicles/<id>.glb`: the unsplit export, never prepared for damage. This file is not part of the build. Copy it in for the test.

[`scripts/player-crash-smoke.mjs`](../scripts/player-crash-smoke.mjs) drives the real game with key input. It takes a car with F, steers with A/D, and uses W for door, corner, wall, moving traffic rear and box truck impacts. The reverse case holds S to brake and back up, then W to brake and move forward again. It writes chase, orbit and paired close-up screenshots under `test-results/player-crash/<tag>/`, with the renderer, impact frames and screenshot frame numbers in `report.json`. Captures precede the probes that flush any queued dents. The `roof` case photographs the player's Aster on foot and seated from four sides, records its body mesh and material, and adds a body-only shot. Its options are `--cases`, `--speeds`, `--quality`, `--physics`, `--damageRig`, `--carVisual`, `--farGlass`, `--ambient` and `--tag`, with per-model cases `model-<id>`. Set `OPENCITY_SMOKE_GPU=1` for the hardware GPU and `OPENCITY_CRASH_PORT` for the port, which defaults to 5471.

## GameSystems dependency

The first A3 integration shipped without visible dents because the GameSystems branch containing `crumple.js` had never reached `main`. OpenCity synced the older radial deformer from `temp/gs-main`. GameSystems `main` now includes the merge `5ba223e`, the tier-fit correction `58ab02c`, the queue fix `a3e5b9d` and the liner changes `d8b1b1c` and `c6a9e8f`. Sync rejects a vehicle-damage source without `crumple.js`. OpenCity's vendor test checks that a plain box dents through per-mesh jobs and that part effects can run independently.

OpenCity applies health and tire effects immediately and gives live mesh deformation a 3 ms queue budget per frame. Health and crush updates for the same crash and contact cell share a queued entry. The optional rig updates again after the deformation jobs so delayed changes such as a trunk opening can follow the crumple.

The dynamics integration uses the following GameSystems files.

- `extensions/vehicle-dynamics/damage.js`
- `extensions/vehicle-dynamics/index.js`
- `docs/vehicle_dynamics.md`
- `webxr-demo/tests/vehicle-dynamics.test.js`

## A3 and A4 recheck on hardware

OpenCity `61176bd` was built against GameSystems `d8b1b1c`. Sync copied the same `crumple.js` as GameSystems `main`. The shared checkout passed 585 tests and Vite built successfully. The isolated A3 snapshot passed 207 tests, and GameSystems passed 52 targeted damage, crash-zone and dynamics tests.

The uncapped MEDIUM drive benchmark used Jolt and ANGLE D3D11 on an NVIDIA GeForce RTX 3080 Ti. Each of three passes recorded 30 seconds after a 5-second warm-up. Frame numbers are sample indices from the benchmark JSON.

| Pass | Frame p95 | Frame p99 | Worst frame | Worst outside scripted resets |
|---|---:|---:|---:|---:|
| 1 | 13.9 ms | 20.5 ms | 34.7 ms at 1962 | 34.7 ms |
| 2 | 14.2 ms | 19.5 ms | 36.1 ms at 2440 | 36.1 ms |
| 3 | 12.9 ms | 16.4 ms | 59.0 ms at 2241 | 34.9 ms |

No frame reached 85 ms. The 59.0 ms interval followed a benchmark reset. Its preceding callback spent 32.0 ms submitting draws and 6.4 ms in vehicles. Outside the reset windows, the worst intervals within 250 ms of an impact were 31.8, 34.8 and 33.2 ms. The unfiltered 45 ms ceiling was exceeded once.

Default MEDIUM, Jolt and the same GPU ran the S-to-reverse check with held keys. From 30 km/h, the S trace showed full braking above 1 m/s, reverse gear at 0.69 m/s and a minimum of −3.12 m/s. The screenshot at frame 1511 shows gear R at 12 km/h. W braked during reverse and reached positive speed again. The controls are documented in the README.

With `damageRig=off`, the MEDIUM close-ups showed the Aster's front door pressed inward, the Vireo's recessed door and bent nose, the Mote's deforming flank and fascia, a strong diagonal crease on the Halden's door, and the Tolvan's bent side step and underbody. The Tolvan's rammer bumper barely moved by eye at the recorded 33 km/h impact. The peak numbers are changes in rendered vertices, measured after the screenshots.

| Model | Impact frame | Rammer peak | Target peak |
|---|---:|---:|---:|
| Aster Sedan | 531 | 13.5 cm | 28.2 cm |
| Vireo Coupé | 1371 | 23.8 cm | 16.4 cm |
| Mote Hatch | 2209 | 12.1 cm | 25.9 cm |
| Halden SUV | 2974 | 15.8 cm | 55.6 cm |
| Tolvan Box | 3810 | 4.3 cm | 46.2 cm |

For the parked-door impact, the table lists the captured frame interval from the first chase image through the last close-up. I inspected both side orbits, the front orbit and both close-up quarters on each tier. The nose and grille are clearest in front orbit or close-up. The rammer and target frequently obscure each other's hit areas from normal chase and the lower side views. MINIMAL and HIGH used the coarse-liner fix for the frames listed here.

| Tier | Impact frame | After-impact captures | Visible change |
|---|---:|---:|---|
| MINIMAL | 1237 | 1407–1525 | Shallow door recess and lowered hood leading edge |
| LOW | 1443 | 1610–1737 | Recess around the door seam and raised edge above the compressed grille |
| MEDIUM | 1469 | 1641–1779 | Dent below the side glass and creased hood above the pushed-in bumper |
| HIGH | 2267 | 2439–2577 | Broad door concavity in both quarter views, with the grille and hood bent inward |

The HIGH wall approach hit traffic before reaching the wall, so it remains in the log as a miss. The regular rear-impact runs mostly caught the target after it had slowed to a crawl. A shorter-gap run is queued to check a moving target. The inherited 300-second MEDIUM loop at seed 1704 passed with zero hard anomalies, four soft pedestrian warnings and a 16.8 ms frame p95. A repeat on `c6a9e8f` is queued with the final variant and performance runs.

## A3 final verification on hardware (2026-12-04)

Everything below ran on the isolated A3 build (`test-results/a3-build-complete` in `temp/opencity-a3-verify`: OpenCity `435ac09` plus GameSystems `c6a9e8f`), on the RTX 3080 Ti under ANGLE D3D11, with Jolt and real keyboard input. Each run held `.build-lock` alone. Report JSON and screenshots are under `test-results/player-crash/<tag>/`.

### Separated views

The chase, orbit and low side views let the two cars hide each other's damaged panels. After each hit `player-crash-smoke.mjs` now backs the rammer off with the real S key until the centres are 8.5 m apart (10.5 m for the truck), then taps W to brake. It photographs from the free space between the cars. Each file is `<case>-sep-<view>.png`:

- `mine-face` and `target-face`: head-on, 2 m up, 6 m from the damaged face.
- `mine-high` and `target-high`: 5.6 m up, looking down onto the panel.
- `mine-diag-left/right` and `target-diag-left/right`: 1.7 m up, 3.2 m to either side of the face, for raking light.
- `overview-a` and `overview-b`: both cars from 8.5 m up on each side.

For a wall hit only the rammer's views are taken. `--separate=off` skips them, and `--apartM` sets the gap. The wall case retries on the next line when traffic gets in the way. The traffic case takes `--trafficGap`, `--trafficSpeed` and `--movingTarget=<km/h>`.

### What the four tiers show

| Case (40 km/h) | Rammer's front | Rammed door |
|---|---|---|
| Wall, MINIMAL / LOW / MEDIUM / HIGH | Hood popped, grille crushed, corner folded, front-left wing flared. Clear on every tier. | – |
| Parked Vireo, MINIMAL | Bumper lip bent, grille line kinked. Subtle. | Recess and kinked seam. Visible but shallow. |
| Parked Vireo, LOW | Bumper folded, grille bent. Modest. | Dished panel, ajar door liner. Modest. |
| Parked Vireo, MEDIUM | Raised bumper, creased hood, bent grille. Clear in the face view. | Dark concave patch and a bent seam. Clear from above and from the gap. |
| Parked Vireo, HIGH | Folded bumper, bent grille line. Modest. | Dished panel with the liner showing in the seam. The weakest read of the four tiers from the diagonals. |

At 40 km/h the car-to-car dents are visible from every separated view, but they are modest, not a caved-in door. Wall hits, the box car and the raw GLB are unambiguous. The parked plaza cannot reach 70 km/h; 70 km/h runs impacted at 38–42 km/h.

| Tier | Case | Impact | Rammer | Target |
|---|---|---:|---:|---:|
| MINIMAL | wall / parked / corner / truck | 40 / 40 / 41 / 40 km/h | 0.41 / 0.28 / 0.20 / 0.46 m | – / 0.12 / 0.27 / 0.09 m |
| LOW | wall / parked / corner / truck | 41 / 41 / 40 / 41 km/h | 0.54 / 0.30 / 0.20 / 0.42 m | – / 0.15 / 0.29 / 0.07 m |
| MEDIUM | wall / parked / corner / truck | 41 / 40 / 41 / 41 km/h | 0.56 / 0.34 / 0.21 / 0.47 m | – / 0.20 / 0.31 / 0.05 m |
| HIGH (a3-v2) | parked / corner / truck | 40 / 41 / 41 km/h | 0.32 / 0.21 / 0.55 m | 0.17 / 0.32 / 0.07 m |

### Open checks

- **HIGH wall retry.** The first HIGH wall run hit crossing traffic and failed to reach the wall. With the retry logic and ambient traffic on, the wall impact came at 29 km/h with a 1.3 m dent. With `--ambient=off` it came at 40 km/h (0.56 m) and 70 km/h (0.94 m, hood gone and engine on fire).
- **Rear impact on moving traffic.** In six attempts the lead car always slowed to a crawl at the junction ahead before contact. The fastest pre-contact sample was 17.9 km/h at a 40 m gap, and contact came at 5.4 km/h. The best hit was MEDIUM at 66 km/h into a lead car at about 5 km/h (trunk lid and tail lamps detached, rear dent 0.46 m, rammer's hood and bumper detached, front dent 0.44 m). After the hit the lead car rolled off at 37 km/h and was out of reach for the separated views. A rear impact on traffic that is still at speed at contact remains open, because the lane's traffic logic stops it first.
- **Raw and box.** With `?carVisual=box` and `?carVisual=raw` (rigs off, MEDIUM, ambient off), the box car's door and nose dish in deeply and the unsplit raw Aster and Vireo dent through generic per-mesh jobs. Both wall hits crumple the front.
- **Final uncapped MEDIUM bench** (3 passes of 30 s after 5 s warm-up, ANGLE D3D11): frame p95 12.0 / 13.3 / 11.6 ms, p99 15.6 / 17.1 / 16.3 ms, worst frame 34.4 / 34.4 / 35.6 ms. No frame reached 85 ms.
- **300 s MEDIUM city loop**, seed 1704, hardware renderer: all hard rules 0, soft rules within thresholds, frame p95 16.8 ms.
- **Roof.** The Aster's roof panel is present but short. The chase camera sees the seats and headrests through the windscreen, glass and rear window, so the car reads as open-topped from above. This is a model and glass look, not a missing mesh (`roof` case: 266 roof vertices, mesh shown).

## A3 deep dents (2026-12-04, Opus)

GameSystems `a5af32f` (`extensions/vehicle-damage/crumple.js`). The verification above is the "before" state.

### Root cause

Two causes made car-to-car dents shallow.

- **The contact is not on the skin.** A physics host reports a car-to-car contact on the face of the collision box, 5 to 10 cm outside the door skin (tumblehome, mirrors, wheel arches). The crusher pushed vertices onto a plane `depth` behind that point, so the air gap was subtracted from the dent. At 40 km/h the planned door depth was about 21 cm, so 6 to 10 cm of that disappeared.
- **The curve was small and broad.** The depth was 21 cm over a 0.70 m radius, a dish rather than a cave, and the shading could not read it from chase height.

"HIGH weaker than MEDIUM" was variance between hits, not a tier bug. On the same contact, the probe crushes HIGH at least as deep as MEDIUM.

### Fix (model-agnostic)

- **Energy mapping.** The crush energy per kilogram is `e = ½(Δv − 0.8 m/s)²` and the crush is `x = √(2e/k)`, the deformation of a crush zone of constant stiffness. The result is linear in Δv above the threshold, at 5.2 cm per m/s. The flank is 1.5× softer than the nose, blended by `n.x²` so a corner falls in between. The cap is 0.7 m. The functions `crumpleEnergy`, `crumpleSoftness` and `crumpleDepth` are exported.
- **Onto the skin.** Every hit, guessed or reported, first moves P along −n onto the pristine source mesh, then crushes from there. Because it reads the pristine mesh, a soft second knock on a crushed spot does not re-deepen it.
- **Footprint.** The dent is an ellipse 1.5× wider along the ground than it is tall, the way a bumper or wall band meets a car. The radius is 0.4 m plus 0.9 × depth.
- **Frame budget.** Hit jobs gained one yield slot for the surface snap. The per-tier vertex caps and A7e time slicing are unchanged.

There are 10 new unit tests in `webxr-demo/tests/vehicle-crumple-curve.test.js`:

- energy and √energy depth;
- side and corner softness;
- the 40 km/h T-bone: door at least 0.3 m, nose at least 0.2 m, door deeper than nose, wall at least 2× nose;
- the depth-to-radius ratio;
- a contact 6 cm outside the skin crushing the full depth on all four tiers;
- the soft re-knock;
- the footprint shape.

### Before and after

Probe on the real GLBs, peak door crush on HIGH at Δv 5.5 m/s:

| Model | Before | After |
|---|---:|---:|
| Vireo | 0.15 m | 0.41 m |
| Halden | 0.22 m | 0.40 m |
| Mote | 0.26 m | 0.46 m |
| Aster | 0.26 m | 0.43 m |

The area crushed by more than 10 cm grew 3 to 6 times.

Hardware runs used Jolt, real keys, 40 km/h and the default rigs. Each cell is rammer / target peak in metres.

| Tier | Parked T-bone | Head-on | Rear | Corner |
|---|---|---|---|---|
| MINIMAL | 0.32 / 0.40 | 0.42 / 0.19 | 0.30 / 0.32 | 0.23 / 0.41 |
| LOW | 0.34 / 0.41 | 0.39 / 0.28 | 0.34 / 0.32 | 0.25 / 0.47 |
| MEDIUM | 0.32 / 0.40 | 0.40 / 0.30 | 0.35 / 0.34 | 0.25 / 0.48 |
| HIGH | 0.34 / 0.41 | 0.37 / 0.30 | 0.45 / 0.35 | 0.23 / 0.42 |
| MEDIUM, `damageRig=off` | 0.34 / 0.41 | 0.49 / 0.30 | 0.35 / 0.34 | 0.25 / 0.48 |
| MEDIUM, `carVisual=box` | 0.39 / 0.55 | – | – | 0.36 / 0.50 |
| MEDIUM, `carVisual=raw` | 0.43 / 0.39 | – | – | 0.24 / 0.47 |

The MINIMAL rear hit was at 36 km/h. Before the fix the target T-bone peaks were 0.12 m on MINIMAL, 0.15 m on LOW, 0.20 m on MEDIUM and 0.17 m on HIGH.

### What the separated views show

The views are in `test-results/player-crash/a3e-<tier>`, `a3e-rigoff`, `a3e-box`, `a3e-raw` and `a3e-highway2`.

- **T-bone door, all tiers.** The door is caved into a dark recess, with the liner and glass shards showing. It reads from the face, both diagonals and from above.
- **Head-on target nose.** The grille and bumper are pushed in and the lamps are dished, on every tier.
- **Rear.** The tail is caved and the trunk lid sprung. From above, the bumper line is folded in.
- **Rammer's nose.** The grille is pushed in, the hood lip is bent and the hood is sprung on LOW and MEDIUM. It is clear in the face and diagonal views, but less dramatic than the door.
- **Corner.** The depth is there (0.41 to 0.48 m on the target's front corner), but a straight-on face view shows it only as a folded wing and wheel arch. The diagonals read it better.
- **Box and raw.** The box car's door and nose cave deeply and visibly. The unsplit raw GLBs dent through the generic per-mesh jobs.

### Rear hit on traffic at speed

The traffic case now takes `--trafficAt=highway`. It spawns the lead car on the inner lane of the east ring-highway straight, and the player drives up the straight with real keys.

On the highway, the smoke accepts any traffic car the player runs into, and it logs the closing speed and the speed of the struck car. Run `a3e-highway2` was MEDIUM with `--trafficGap=26 --trafficSpeed=0`. The player peaked at 98 km/h and struck `traffic-16` while it was moving at 71.8 km/h, a closing speed of 41.2 km/h. The crush was 0.45 m on the rammer and 0.46 m on the target.

The rammer's hood is sprung and its engine bay is exposed, which reads clearly. The struck car's tail is less obvious in its face view, because it drove on and the camera caught it from a distance.

### Aster roof

The Aster has a short roof and a long, flat rear window. Through 0.28- to 0.55-opacity glass, the tan seats read as an open top. `skyGlass` in `src/game/vehicles/visuals.js` blends each glass pixel toward a pale sky tint at 0.84 opacity as its normal turns upward, while side windows stay see-through. One shared program key covers every pane.

Two of my own bugs hid this in the first hardware pass:

- **Clones lost the patch.** The scratch and damage layers clone each pane, and `Material.copy` drops `onBeforeCompile`, so the patch was lost on the clone. The patched material now re-applies the patch on `clone()`.
- **Mid-distance LODs were skipped.** The Aster's `_low` LOD is classed as distant, so it never got the patch. The patch now applies to every transparent glass material.

`roof-all` shoots all five models from chase height, from above and from the front. Run it with `--cases=roof-all`, and find the shots in `a3g-roof` and `a3g-roof-high`. After the fix the Aster reads closed from chase height and from above: the rear window and windscreen are pale sheets, and only the headrests show through. The Vireo, Mote and Halden already read closed and are unchanged, and the Tolvan is a box truck. The parked Aster’s hood and roof highlights were flagged for the A3d paint comparison below.

### Performance and tests

- **Uncapped MEDIUM drive bench.** Three passes of 30 s after a 5 s warm-up, on ANGLE D3D11. Frame p95 was 13.6 / 12.7 / 12.5 ms and p99 was 17.8 / 15.4 / 14.7 ms. The worst frames were 34.4 / 31.7 / 34.2 ms; none reached 85 ms. The report is `test-results/a3-bench/`.
- **300 s MEDIUM city loop, seed 1704** (hardware D3D11, the final A3 build): passed. All six hard rules were 0, the soft rules stayed within thresholds (two counts of 2), there were no errors and frame p95 was 16.8 ms.
- **Tests.** OpenCity `npm test` passed 609 of 609. The GameSystems vehicle and smashables tests passed 184 of 184 (other lanes' uncommitted scratch tests are included in the working tree).

## Verification

- OpenCity built with the two updated dynamics files and passed all 49 Node tests. The checkpoint tests cover the four models, both smoke hysteresis bands, a burning wreck, invalid stage rejection and saves without the new effect field.
- GameSystems passed all 42 targeted dynamics, stress and vehicle checkpoint tests. The direct-write test checked chassis identity, unchanged tires, threshold events and stopping a destroyed engine. An initial assertion failed on floating-point rounding in the front-zone sum and passed after the test used a tolerance.
- Chrome 158.0.8127.91 with ANGLE SwiftShader at 1280 × 800 showed all four cars in the clean, light smoke, dark smoke and fire stages. The test covered all four tier caps, restored dark smoke and the remaining fire fuses, propagated a fire through a mixed-model chain, and loaded the settled wrecks with no reignition. The first run timed out while waiting for LOD0 outside its switch distance. The corrected test waited for the cars' loaded LODs.
- The shared scenario regression reported 18 passing checks, including civilian and police tire damage and restore, entry refusal for burning cars and wrecks, and four separate blast frames. The browser reports had zero page, console or asset errors.

The [scenario API](TEST_SCENARIOS.md) includes `setDamageStage(id, stage)`. The dedicated [smoke script](../scripts/vehicle-damage-smoke.mjs) writes `clean.png`, `light.png`, `dark.png`, `fire.png`, `restored-dark.png`, `driver-hud.png` and `report.json` under `test-results/opencity-damage/`.

## A3f · Corner hits and the struck highway tail

A contact reports one box face's normal. A hit near a corner of the box therefore slid along the other face and read as a folded wing, and only from a straight-on view. GameSystems `f5ec628` (`crumple.js`) turns the contact normal towards the diagonal when the point lies within 22% of the car's size from both faces, and adds up to 60% depth at the corner itself. Mid-face, lengthwise-flank and from-above contacts are unchanged, and the per-tier vertex caps still hold (a MINIMAL test checks the 3 000 cap). The crush now takes the wing, the bumper corner and the lamp together, so the chase camera and the 3/4 views see it. Nothing new is compiled and no whole-car upload is added, so the A7g rules hold.

The crash smoke gained `quarterViews`: six views per car (four 3/4 quarters at about 5.6 m, nose and tail at 6.5 m) through a new `followCar(id, eye, at)` test camera that rides in the car's own frame, so the struck highway car stays in shot while it drives on. `--quarters=off` skips them. A rolling target is photographed first (500 ms after the hit), the rest after the cars separate.

| Case (real keys, hardware GPU) | Mine (vertices / m) | Target (vertices / m) | Captures |
| --- | --- | --- | --- |
| Corner MEDIUM Jolt, 41 km/h | 2355 / 0.342 | 1397 / 0.495 | `a3f-medium/` |
| Corner HIGH Jolt, 35 km/h | 2497 / 0.386 | 1091 / 0.432 | `a3f-high/` |
| Corner LOW Jolt, 41 km/h | 2334 / 0.336 | 1513 / 0.476 | `a3f-low/` |
| Corner MINIMAL Jolt, 41 km/h | 2435 / 0.385 | 702 / 0.464 | `a3f-minimal/` |
| Corner MEDIUM Cannon, 41 km/h | 2449 / 0.411 | 1905 / 0.575 | `a3f-medium-cannon/` |
| Highway tail MEDIUM Jolt, 41 km/h closing, struck car at 79 km/h | 4039 / 0.407 | 1243 / 0.342 | `a3f-hw-medium/` |
| Highway tail LOW Jolt, 33 km/h closing | 3567 / 0.333 | 1115 / 0.255 | `a3f-hw-low/` |
| Highway tail MINIMAL Jolt, 42 km/h closing | 4447 / 0.718 | 1394 / 0.366 | `a3f-hw-minimal/` |
| Highway tail MEDIUM Cannon, 40 km/h closing | 4134 / 0.416 | 1385 / 0.364 | `a3f-hw-cannon/` |

Captures are under `test-results/player-crash/<tag>/`. The corner shows the crushed wing and wheel arch of the struck Vireo and the rammer's crushed front corner from the chase camera, the 3/4 quarters and the close-ups. The highway tail, taken at about 5 m (`traffic-100-quarter-target-rear-left.png` and `-rear-right.png`), shows the tail lamp bar gone, the deck folded and the cabin exposed on every tier; the earlier shots were 12 m or more away. The highway case on HIGH could not be set up (the player's car ran into other traffic before the lead car, a smoke setup limit and not damage), so HIGH's tail is covered by the city rear hit below. Scratches still draw on the dents; they look blotchy and white against the crushed paint, which is the A3e look rework and was left alone.

## A3d · Contact scratches and paint verification

Contact strokes live in the vehicle damage record. The renderer projects them onto a pooled object-space mask only when the car has strokes. The test suite checks that a pristine car retains its original materials, a scratch material calls the source compile hook first, and its cache key includes the source key.

GameSystems `05ff3cb` evaluates the source cache key on the source material, so Three.js can still see the source hook. OpenCity `f29b5a5` prewarms both the scratched-then-cracked and cracked-then-scratched glass paths. The smoke and benchmark run under the shared build lock, and the smoke waits for activation warm-up before driving.

The production build, 47 related OpenCity tests and 23 GameSystems damage and scratch tests passed. The GameSystems worktree resolved Three.js 0.170.0 from OpenCity’s installation. A MEDIUM respray cleared three strokes from the rendered skin and from the damage record.

The sampled Aster hood and roof paint regions match exactly on all four tiers with scratches enabled and disabled. Full-frame differences include moving pedestrians and the FPS overlay. The revised Tolvan fixture clears the market stall, and the largest share of full-frame pixels differing by more than 8/255 was 0.302% on HIGH, 0.595% on MEDIUM, 0.160% on LOW and 0.097% on MINIMAL.

### Player captures

The RTX 3080 Ti ran ANGLE D3D11 and Jolt. Each tier used the F key to enter and W/A/D to scrape the concrete wall and hit a parked Vireo. The wall mark runs along the Aster’s doors. The parked-car contact marks both cars at the strike. The chase camera can hide the rubbed face from directly behind, and the wall can block one orbit angle. The marks read when the contact face is exposed. The MINIMAL mask gives the mark a softer edge.

| Quality | Wall and parked-car captures and report |
| --- | --- |
| HIGH | `test-results/scratch/verify-high-on/` plus the warmed wall retake in `final-high-wall/` and the 36 km/h parked-car retake in `final-high-on/` |
| MEDIUM | `test-results/scratch/verify-medium-on/` plus the warmed wall retake in `final-medium-wall/` and the respray in `final-medium-on/` |
| LOW | `test-results/scratch/verify-low-on/` |
| MINIMAL | `test-results/scratch/verify-minimal-on/` |

Each folder contains the chase views, the player-camera orbits, the contact close-ups and a JSON report. LOW and MINIMAL held at 178 and 147 shader programs across both contacts. The warmed HIGH and MEDIUM wall retakes held at 143 programs. The HIGH parked-car retake also held at 143 and linked zero WebGL programs during the drive and hit. The early smoke batches recorded program growth while activation was still running. The harness now waits for activation before taking the keys.

### Uncapped frame time

The two 10-second drive sweeps ran the same bundle hashes and seed 1704, with one run per tier and mode and 2 seconds of warm-up. Chrome’s frame limiter and GPU vsync were disabled. The baseline uses `?scratches=off` on the same build. Reports and captures are in `test-results/scratch/final-bench-off/` and `final-bench-on/`.

| Quality | Frame p95 off / on (ms) | GPU p95 off / on (ms) |
| --- | ---: | ---: |
| HIGH | 13.3 / 14.4 | 8.82 / 9.44 |
| MEDIUM | 16.6 / 10.2 | 8.99 / 7.63 |
| LOW | 13.4 / 9.1 | 7.31 / 5.04 |
| MINIMAL | 6.7 / 6.4 | 3.94 / 3.97 |

In the MINIMAL first-stroke probe, frame p95 rose from 3.7 ms with the scratch renderer disabled to 5.3 ms with it enabled. Both 1.5-second samples stayed below 25 ms and held the shader program count. The short traffic-drive comparison measures the ordinary drive workload.

A second HIGH pair used the same bundle hashes, 20-second captures and suspended ambient traffic. Frame p95 was 6.5 ms off and 6.3 ms on. GPU p95 was 5.12 ms off and 4.64 ms on. The 1.1 ms HIGH increase in the short traffic run did not recur in the controlled pair. Reports are in `test-results/scratch/high-control-off/` and `high-control-on/`.

## Mesh requirements for A8

A8 rebuilds the five car generators (GameSystems `scripts/car_*.py`). The car paint, reflections, ambient occlusion and scratch systems are built in A3e to the contract below. The scratch design is in GameSystems `docs/vehicle_scratches.md` (`extensions/vehicle-damage/`). Every LOD follows the same rules unless a rule names a LOD.

### Frame, scale and nodes

- **Frame and scale.** Metres, +y up, the nose at +z, the model origin as today. Scratches use the five faces of the body's bounding box: ±x flanks, +y top, +z nose and −z tail. A flank must face ±x.
- **Moving parts.** Keep the existing nodes with their pivots. Doors, hood and trunk or tailgate keep the names the rigs use (`damage-rigs.js`, `tools/vehicle-rig/models.mjs`). Emit `Bumper_Front` and `Bumper_Rear` as their own nodes, so the sync splitter has nothing to cut. Panels that dent carry `door`, `quarter`, `fender`, `wing`, `hood`, `bonnet`, `trunk`, `boot` or `tailgate` in the node name.
- **Name classes.** The damage and scratch systems classify meshes with these case-insensitive patterns, checked on the node, its parents and its materials (`crumple.js` `classifyMesh`):

  | Class | Pattern | Effect |
  | --- | --- | --- |
  | wheel (excluded) | `wheel`, `tire`, `tyre`, `rim`, `hub`, `brake`, `caliper`, `^steer_`, plus `Wheel_FL/FR/RL/RR`, `Steer_*`, `Tire_*` | no dents or scratches |
  | interior | `interior`, `seat`, `dash`, `steering`, `pedal`, `gauge`, `cabin_in` | no scratches |
  | glass | `glass`, `window`, `windshield`, `windscreen`, or any transmission or transparency | frosts instead of scratching |
  | lamp | `lamp`, `light`, `led`, `indicator`, `beacon` | lamp damage |
  | body | anything else | paint scratches |

  Avoid names that match a class by accident. For example, a body trim called `Highlight_Strip` would be classed as a lamp. Name helper volumes `__*`, as `__cargo_volume` is, and keep them out of rendering.

### Materials

- **`Paint`**, exactly, is one material for every body-colour surface on steel and on plastic. The game tints it through the base colour, so no colour may be baked into its textures. Use metallic clear-coat PBR: metallic 0 for solid colours and up to 0.5 for metallic ones (the game clamps at 0.52), base roughness 0.35–0.45, `KHR_materials_clearcoat` 1.0 with clear-coat roughness 0.03–0.06. Don't bake flake or orange peel into maps: the runtime paint draws both procedurally.
- **Exterior trim** names its substrate: `Trim_*` or `Plastic_*` for unpainted plastic, `Metal_*` or `Chrome*` for bright metal, and `Rubber_*` for rubber. These receive the car reflection map.
- Glass, lamps and interior keep today's names. Glass may use transmission, which the game converts.

### UVs, bake and tangents

- **TEXCOORD_0** holds material UVs at A8's discretion, for example tyre lettering, plates and seat stitching.
- **TEXCOORD_1** (three.js `uv1`) is the **bake layout** for the whole exterior: paint, bumpers, trim, lamp lenses, glass and mirrors. It must be non-overlapping with no mirrored halves, so left and right get separate occlusion and wear. Texel density on paint must be even to within ±30%, with seams on panel gaps and hard edges. Padding must be at least 4 px at 2048, and 2 px at 1k and 512. Each LOD has its own layout and maps at the spec size: 2k for LOD0, 1k for LOD1, 512 for LOD2.
- **Bake texture.** One RGBA8 PNG per LOD on TEXCOORD_1, stored linear:

  | Channel | Content | Range |
  | --- | --- | --- |
  | R | Ambient occlusion of the car on itself, with no ground plane | 1 = open |
  | G | Curvature | 0.5 flat, above 0.5 convex (edges, creases: paint chips first), below 0.5 concave (dirt collects). A 2 mm bevel on a panel edge should reach about 0.85. |
  | B | Substrate | 0 painted steel or aluminium, 0.5 painted plastic (bumper covers, mirror caps, spoilers), 1 unpainted plastic or rubber |
  | A | Reserved | 1 |

  Reference the texture as the glTF `occlusionTexture` with `texCoord: 1` from `Paint` and from the exterior trim and bumper materials. Three.js then applies the AO with no game code, and the paint shader reads G and B from the same texture.
- **Tangents.** Export TANGENT (MikkTSpace) for any mesh that carries a normal map, for example bevel or panel-gap detail. Nothing else needs tangents: flake, orange peel and scratch grooves use model axes and screen derivatives.
- **No panel-ID channel.** Panels are identified by their node names and the substrate channel.

### Geometry

- **Shading.** Paint is smooth shaded, with weighted or custom normals. There is no faceting on curved LOD0 panels.
- **Panel gaps** are real recesses, 3–5 mm wide and at least 8 mm deep, with dark gap faces, not lines painted on. Scratch placement (relief maps, below) then keeps marks out of the gaps automatically.
- **The outer skin is closed and outermost.** Normals face out. There are no holes that show the interior at grazing angles, no coplanar overlapping faces (they z-fight when dented) and no hidden geometry outside the skin.
- **Vertex density.** The crumple deformer bends vertices. On LOD0 doors, fenders, hood and bumpers, aim for edge lengths of 4 cm or less, and 8 cm or less on LOD1. A small dense part (under 0.3 m and with at least 400 vertices) moves rigidly as one piece, which suits badges, lamps and handles.

### Derived at runtime (no authoring needed)

The game derives these itself:
- relief maps, the outermost surface depth per bounding-box face, used to place scratches on the parts that stick out;
- the car reflection environment;
- flake, orange peel and scratch lines;
- contact shadows under the car.

A checker test for the exported GLBs (names, `uv1`, bake texture and channels, `Paint` parameters) will land with the paint shader. Until then, check against this list.
