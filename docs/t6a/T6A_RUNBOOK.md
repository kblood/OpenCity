# OpenCity T6A runbook

## Lane A

Run the commands sequentially from OpenCity. Both serve the existing dist on port 5401 and use hardware Chrome. Set CHROME_PATH when Chrome or Edge is outside the standard paths.

| Command | Validation runtime | Outputs |
|---|---:|---|
| `npm run t6a:a:camera` | 89.8 s | `test-results/t6a/a/camera/` with `report.json` and camera screenshots |
| `npm run t6a:a:damage` | 154.3 s | `test-results/t6a/a/damage/` with `report.json`, model lineup, quality-tier and gameplay screenshots |

Each command prints PASS or FAIL per check, exits nonzero on failure, and has a six-minute watchdog. The camera check measures recenter onset with a tolerance of 350 ms. The damage check times acceleration with 120 Hz physics ticks and samples rendered frame intervals while all four models burn at each quality tier.

### Observed during validation

Both commands passed on an NVIDIA GeForce RTX 3080 Ti. Recenter began at 3.03 s at rest and 1.53 s at road speed. The clean Aster reached 15 m/s in 3.77 s of simulation time. The dark-stage Aster took 7.68 s.

No Lane A game defects were observed. To reproduce the destruction coverage limit, enter the vehicle fixture and set its engine stage to fire. The explosion kills the driver and clears mouse capture, so the script checks the camera at destruction and verifies orbit after hospital respawn and entry into another car.
