# Car physics for arcade-to-semi-sim open-world driving

Scope: OpenCity (three.js 0.170, cannon-es, WebXR, Quest-class CPU). Compared against the GameSystems `vehicle-dynamics` extension (`temp/gs-vehicle-dynamics/docs/vehicle_dynamics.md`, test report alongside it).

## Baseline (from the existing docs)

| Tier | Rays/car/frame | ms/car/frame (desktop Node, 12 cars) |
| --- | ---: | ---: |
| HIGH | 16 | 0.113 |
| MEDIUM | 8 | 0.069 |
| LOW | 2 | 0.048 |
| MINIMAL | 2 | 0.019 |

These numbers are a Ryzen 7 5700G in Node, not Quest. Expect Quest CPU to be several times slower, so treat them as relative costs only. Also note: the test report gives 0.206 ms/frame for 40 MINIMAL cars, but 0.227 ms/frame for 12 MINIMAL cars in the main table. Those cannot both be per-car linear. Re-measure before relying on either.

## Comparison

| Approach | Feel / quality | CPU cost | Complexity | Fit for OpenCity |
| --- | --- | --- | --- | --- |
| Raycast wheels + lookahead (existing) | Good; stable on curbs and ramps per the test report | Low: 2–16 rays/car | Medium | Keep as the core |
| Spherecast / shapecast wheels | Smoother over small lips, fewer tunnelling misses | Several times a ray per wheel (general engine experience, not measured here) | Medium | Only for the 1–2 HIGH cars near the player, if at all |
| Pacejka Magic Formula (full) | Most realistic, but many parameters and a near-zero-speed divergence | Moderate (trig per wheel) | High tuning cost | Too heavy for LOW/MINIMAL |
| Simplified Pacejka (`sin(C·atan(B·s − E(B·s − atan(B·s))))`) | Good, with 4 parameters per axis | Negligible | Low | Best MEDIUM/HIGH tire curve |
| Linear + friction circle / arcade curve | Predictable, easy to tune, can feel "on rails" | Negligible | Low | LOW tier and traffic |
| cannon-es `RaycastVehicle` | Works, but friction-slip model with limited tuning; wheel-sink and rendering-sync issues reported ([docs](https://pmndrs.github.io/cannon-es/docs/classes/RaycastVehicle.html)) | Low | Low | Baseline to beat, not a target |
| Rapier `DynamicRayCastVehicleController` | Raycast wheels; JS docs are thin, usage docs missing ([issue #90](https://github-redirect.dependabot.com/dimforge/rapier.rs/issues/90)) | Likely low (WASM) — not measured | Medium | Only if Rapier replaces Cannon for the whole world |
| Jolt `VehicleConstraint` / `WheeledVehicleController` | Documented: engine, gearbox, differentials, ray or shape casts, customizable tire impulse callback ([docs](https://jrouwe.github.io/JoltPhysics/class_wheeled_vehicle_controller.html)) | Unknown for many cars; needs benchmark | Medium–high; WASM binding required | Strongest full-featured option if the world moves to Jolt |
| PhysX vehicles | Designed for games; NVIDIA reports realism-matched modeling ([blog](https://developer.nvidia.com/blog/using-physx-for-vehicle-simulations-in-games)) | Native C++ | High; no official web build found | Not practical for a browser build |

Space Dust Racing and "Marco Monster" car-physics posts could not be located. The Space Dust Racing search only surfaced secondary references to raycast suspension. The GTA and Just Cause material is mostly press and fan sources; the GDC talk by Avalanche (Just Cause 4) is an official preview but gives few technical numbers ([Game Developer](https://gamedeveloper.com/design/get-under-the-hood-of-i-just-cause-4-i-s-vehicle-physics-at-gdc-2019-), [GDC Vault listing](https://gdcvault.com/play/1026035/Vehicle-Physics-and-Tire-Dynamics)). Its main point: magic formula may not suit arcade and simcade handling, and a semi-empirical model with fewer parameters can feel better.

Tire-curve evidence: a GDSim devlog uses the simplified Pacejka form with B=10, C=1.35 (lateral), D=1, E=0, and notes that peaky curves feel "twitchy" while broad ones feel forgiving ([devlog](https://lupine-vidya.itch.io/gdsim/devlog/677587/workshop-iii-rays-go-round-lateral-force-mirror)). A GameDev.net thread warns that the full formula diverges at low speed and suggests blending or clamping near zero ([thread](https://gamedev.net/forums/topic/462784-simplified-pacejka-magic-formula/)). BeamNG derives friction-circle behavior from its tire simulation rather than a separate formula ([BeamNG](https://beamng.com/game/news/blog/a-look-at-tire-development-in-beamng-part-2)).

## Improvements to the existing extension, ranked by value/cost

1. **Sleep parked cars (high value, low cost).** Parked cars still cast suspension rays. When the chassis is asleep, zero velocity, no throttle, and no nearby contact, skip rays and wake on contact or ignition. This is the largest saving for ambient traffic.
2. **Traffic on rails beyond ~60 m (high value, low cost).** Keep MINIMAL only for cars the player can see. Beyond that, a route follower with no bicycle integration or ray queries. Test on a benchmark, but expect the marginal cost to drop well below 0.01 ms/car.
3. **Shared tire-curve function per tier (high feel value, negligible cost).** Replace the separate MEDIUM "lateral damping" and LOW "arcade grip" with one curve function that takes per-tier parameters: simplified Pacejka for MEDIUM/HIGH, linear-then-clamp for LOW. Clamp the combined force to a friction ellipse, not a separate lateral and longitudinal clamp.
4. **Traction control and stability assist (medium value, low cost).** The state already exposes `driveForceN` and per-wheel slip. Traction control: cut motor force when driven-wheel slip ratio exceeds a threshold. Stability: a small yaw torque proportional to yaw-rate error from the bicycle model, applied only in MEDIUM and LOW. Both are gated by a per-car `assist` flag.
5. **Airborne control and anti-flip (medium value, low cost).** Add a PD controller on pitch and roll toward upright while airborne, with a torque cap so cars do not look like they are on a string. Use the existing anti-roll rate for the grounded case.
6. **Fixed-step catch-up cap (correctness, trivial).** `maxFrameDt` is 0.25 s, which can mean about 30 ticks in one frame. Cap catch-up to about 8 ticks (around 66 ms) and drop the excess. Render interpolated poses between ticks.
7. **Crash deformation via morph targets driven by the existing zone damage (medium value, low cost).** The `vehicle:damaged` event already gives four zones. Map each zone to 2–4 morph targets, or a vertex displacement in the shader, scaled by impulse direction. Swap to a broken-mesh variant at `vehicle:destroyed`. CPU cost is negligible. Avoid per-vertex CPU deformation at runtime on Quest.
8. **Pedestrian hits via analytic test (low value, low cost).** Keep `vehicle:pedestrian-hit` for physics-simulated cars. For MINIMAL/traffic cars, use a capsule-versus-oriented-box test in the game loop.

Deliberately not recommended now: spherecast wheels for all cars, a full Pacejka per wheel, or per-car differentials below HIGH.

## Per-tier recommendations for OpenCity

- **HIGH (player car, 1 car; cutscene or close-up 1–2):** raycast with lookahead, longitudinal wheel inertia, simplified Pacejka with friction ellipse, full assists. Budget about 0.12 ms desktop per car.
- **MEDIUM (cars within ~25–60 m):** four wheel rays at 60 Hz, simplified Pacejka, TC only. About 0.07 ms.
- **LOW (cars within ~60–130 m):** two axle rays at 30 Hz, linear-then-clamp curve, no stability assist. About 0.05 ms.
- **MINIMAL (visible but far):** bicycle model, terrain mask 0 where elevation is supplied by the route, no rays. About 0.02 ms.
- **Abstract traffic (beyond ~130 m or off-screen):** on-rails route progress, zero physics. Estimated well under 0.01 ms.

## Budget for ~50 simulated cars

Target: 1.0 ms of physics per frame on a desktop equivalent, which is roughly 3 ms on Quest after a scaling guess. Verify on device.

| Group | Count | Tier | Estimated desktop ms |
| --- | ---: | --- | ---: |
| Player + 1 nearby | 2 | HIGH | 0.23 |
| Near traffic | 4 | MEDIUM | 0.28 |
| Mid traffic | 8 | LOW | 0.38 |
| Far visible | 10 | MINIMAL | 0.19 |
| Abstract traffic | 26 | on-rails | ~0.1 (estimate) |
| **Total** | **50** | | **~1.2** |

Sleeping parked cars lower this further. The per-car figures are marginal costs from the existing benchmark, and the world step cost is shared across cars, so the real total depends on how many bodies are awake.

## What NOT to do

- Do not use full Pacejka per wheel for traffic. It costs trig per wheel per tick and yields no perceptible gain at distance.
- Do not run every car at 120 Hz. Only HIGH needs it; LOW and MINIMAL can run at 30–60 Hz.
- Do not use spherecast or shapecast for every wheel. Use rays with lookahead, as the extension already does.
- Do not simulate crash deformation on the CPU per vertex. Use morph targets or shader displacement.
- Do not rely on runtime floating-point determinism across browsers for networking. Replicate inputs and server-authoritative state at low tiers, and reserve lockstep for offline replay tests (the existing 1e-8 replay test is single-engine).
- Do not add a second physics engine just for cars. Moving the world to Jolt is a large, separate decision and should be benchmarked first.
- Do not trust the 40-car MINIMAL figure until the 12-car and 40-car numbers agree.

## Sources

- [GDSim Workshop III (tire curve, Pacejka form, lateral force)](https://lupine-vidya.itch.io/gdsim/devlog/677587/workshop-iii-rays-go-round-lateral-force-mirror)
- [GDSim forum (raycast suspension, friction instability)](https://www.gtplanet.net/forum/threads/gdsim-v0-4a-autocross-and-custom-setups.396400/)
- [GameDev.net: simplified Pacejka magic formula](https://gamedev.net/forums/topic/462784-simplified-pacejka-magic-formula/)
- [Just Cause 4 GDC 2019 preview (Game Developer)](https://gamedeveloper.com/design/get-under-the-hood-of-i-just-cause-4-i-s-vehicle-physics-at-gdc-2019-)
- [GDC Vault: Vehicle Physics and Tire Dynamics](https://gdcvault.com/play/1026035/Vehicle-Physics-and-Tire-Dynamics)
- [Jolt WheeledVehicleController](https://jrouwe.github.io/JoltPhysics/class_wheeled_vehicle_controller.html)
- [Jolt samples](https://jrouwe.github.io/JoltPhysics/md__docs_2_samples.html)
- [Rapier DynamicRayCastVehicleController](https://rapier.rs/javascript3d/classes/DynamicRayCastVehicleController.html)
- [Rapier issue #90 (vehicle docs gap)](https://github-redirect.dependabot.com/dimforge/rapier.rs/issues/90)
- [cannon-es RaycastVehicle](https://pmndrs.github.io/cannon-es/docs/classes/RaycastVehicle.html)
- [NVIDIA PhysX vehicles blog](https://developer.nvidia.com/blog/using-physx-for-vehicle-simulations-in-games)
- [BeamNG tire development, part 2](https://beamng.com/game/news/blog/a-look-at-tire-development-in-beamng-part-2)
- [Traxion: GTA IV vehicle physics](https://traxion.gg/how-grand-theft-auto-iv-broke-the-open-world-mould-for-vehicle-physics/)
