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

## GameSystems dependency

OpenCity needs the dynamics API from GameSystems worktree commit `9c133de` on `feature/vehicle-dynamics`. Sync must include its two runtime files.

- `extensions/vehicle-dynamics/damage.js`
- `extensions/vehicle-dynamics/index.js`
- `docs/vehicle_dynamics.md`
- `webxr-demo/tests/vehicle-dynamics.test.js`

## Verification

- OpenCity built with the two updated dynamics files and passed all 49 Node tests. The checkpoint tests cover the four models, both smoke hysteresis bands, a burning wreck, invalid stage rejection and saves without the new effect field.
- GameSystems passed all 42 targeted dynamics, stress and vehicle checkpoint tests. The direct-write test checked chassis identity, unchanged tires, threshold events and stopping a destroyed engine. An initial assertion failed on floating-point rounding in the front-zone sum and passed after the test used a tolerance.
- Chrome 158.0.8127.91 with ANGLE SwiftShader at 1280 × 800 showed all four cars in the clean, light smoke, dark smoke and fire stages. The test covered all four tier caps, restored dark smoke and the remaining fire fuses, propagated a fire through a mixed-model chain, and loaded the settled wrecks with no reignition. The first run timed out while waiting for LOD0 outside its switch distance. The corrected test waited for the cars' loaded LODs.
- The shared scenario regression reported 18 passing checks, including civilian and police tire damage and restore, entry refusal for burning cars and wrecks, and four separate blast frames. The browser reports had zero page, console or asset errors.

The [scenario API](TEST_SCENARIOS.md) includes `setDamageStage(id, stage)`. The dedicated [smoke script](../scripts/vehicle-damage-smoke.mjs) writes `clean.png`, `light.png`, `dark.png`, `fire.png`, `restored-dark.png`, `driver-hud.png` and `report.json` under `test-results/opencity-damage/`.
