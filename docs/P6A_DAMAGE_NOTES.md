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

## Verification

- OpenCity built with the two updated dynamics files and passed all 49 Node tests. The checkpoint tests cover the four models, both smoke hysteresis bands, a burning wreck, invalid stage rejection and saves without the new effect field.
- GameSystems passed all 42 targeted dynamics, stress and vehicle checkpoint tests. The direct-write test checked chassis identity, unchanged tires, threshold events and stopping a destroyed engine. An initial assertion failed on floating-point rounding in the front-zone sum and passed after the test used a tolerance.
- Chrome 158.0.8127.91 with ANGLE SwiftShader at 1280 × 800 showed all four cars in the clean, light smoke, dark smoke and fire stages. The test covered all four tier caps, restored dark smoke and the remaining fire fuses, propagated a fire through a mixed-model chain, and loaded the settled wrecks with no reignition. The first run timed out while waiting for LOD0 outside its switch distance. The corrected test waited for the cars' loaded LODs.
- The shared scenario regression reported 18 passing checks, including civilian and police tire damage and restore, entry refusal for burning cars and wrecks, and four separate blast frames. The browser reports had zero page, console or asset errors.

The [scenario API](TEST_SCENARIOS.md) includes `setDamageStage(id, stage)`. The dedicated [smoke script](../scripts/vehicle-damage-smoke.mjs) writes `clean.png`, `light.png`, `dark.png`, `fire.png`, `restored-dark.png`, `driver-hud.png` and `report.json` under `test-results/opencity-damage/`.
