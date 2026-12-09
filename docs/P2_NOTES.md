# OpenCity P2 driving

Ten Aster sedans park beside lanes chosen from the city spawn data. The city seed fixes their positions and paint colors. Each car owns a 52 L tank with 28 L of petrol and a 720 Wh battery with 540 Wh of charge. The core owns ignition, resource use and door animation. Vehicle dynamics owns the chassis, wheels, seats and damage.

The occupied car runs HIGH dynamics on HIGH and MEDIUM dynamics on the other game tiers. Unoccupied cars use LOW within 28 m, with a 35 m demotion threshold. Moving chassis stay rigid until they settle. Distant parked cars use MINIMAL and leave the Cannon world. The Aster uses its high GLB within 13 m of the player in HIGH and the low GLB elsewhere within each tier’s vehicle draw distance. Model instances share geometry and use paint tints. Both meshes use alpha glass in the city.

F approaches the nearest reachable door immediately and claims the driver seat. The door opens and closes through the vehicle core while the car holds the brakes. The start gate reports fuel and battery failures. F exits at up to 0.5 m/s on an upright chassis. The game checks capsule clearance and tries the other side if the driver’s door is blocked. It holds the parking brake and filters the exiting player out of that car’s collisions for 0.65 seconds. Other car impacts push the character and publish `player:knock-down` on the host event bus.

K and L save and restore one browser-local checkpoint per city seed. The GameSystems checkpoint coordinator stages the player pose, vehicle core, dynamics, and seat interaction together. Load clears held controls. Q changes the global quality independently of the checkpoint.

## Verification

Run `npm run sync -- --check`, `node --test`, `npm run build` and `npm run test:browser` from OpenCity. The browser smoke writes its JSON report and walking, entry, driving, impact and exit screenshots to `test-results/opencity/`.

The final sync check found zero differences, all 14 unit tests passed, and the production build passed. The first browser run reached vehicle entry and failed an assertion that expected a specific door. The updated assertion verifies an accepted door animation. The final smoke passed all 19 checks with zero console, page or asset errors.

The smoke completed the plaza lap above 155 m of travel and reached 30.0 km/h. A separate building collision registered a 32.3 km/h normal impact and left 94.1% vehicle health. Looking back toward the wall shortened the chase boom to 3.30 m. The smoke exited, restored the pre-impact car and seat, and restored a separate on-foot pose. A rolling-car scenario registered a 25.7 km/h impact with the on-foot player and emitted the knock-down hook. Unit tests cover blocked exits and the flat-battery message.

### Browser measurements

Chrome 158.0.8127.88 on Windows used ANGLE SwiftShader at 1280 × 800 and DPR 1. Driving samples span about 1.9 seconds per tier from the same saved starting pose. Frame intervals describe this software renderer. Performance on a physical GPU or headset remains unmeasured.

| Game tier | Median frame | P95 frame | Driving calls | Driving triangles | Suspension rays per 120 Hz tick | Parked-view calls | Idle renders / 750 ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| HIGH | 226.4 ms | 229.2 ms | 110 | 245,153 | 4.00 | 60 | 4 |
| MEDIUM | 107.6 ms | 152.8 ms | 104 | 86,833 | 1.99 | 53 | 7 |
| LOW | 90.7 ms | 98.0 ms | 98 | 86,041 | 1.99 | 48 | 0 |
| MINIMAL | 66.3 ms | 69.8 ms | 91 | 83,669 | 1.99 | 41 | 0 |

All four tiers ran zero idle physics ticks and zero suspension rays during the parked-view sample. At the spawn there were 13 Cannon bodies on foot and 12 while driving, including 11 static city bodies. The nine distant cars had no Cannon bodies. The HIGH parked-view shadow refresh reached 74 draw calls and 146,854 triangles. Resource counts held at 49 geometries, 34 textures and 34 materials after 24 tier switches at spawn.

## Known gaps

- The CharacterCreator avatar is hidden while seated. The current clip set has no seated pose.
- Parking and driving use keyboard controls. Traffic, audio, and physical gamepad testing remain open.
- Crash and engine fire thresholds are HUD events. The knock-down event carries the impact data for P3 hit reactions. Destruction leaves the chassis in the world.
- The chase camera sweeps against city obstacles. It has no dynamic obstacle sweep against other cars.
- The build reports the existing vendored asset URL and unused cloth worker warnings. The entry chunk is about 1.08 MB minified.
- The sync uses the normal GameSystems checkout. At verification time it contained the P1 files as local work on top of `b7335a7`. A separate checkout needs those upstream files to build. OpenCity did not change GameSystems source.
