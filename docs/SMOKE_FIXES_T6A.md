# OpenCity T6A browser smoke fixes

| Failure | Classification and evidence | Fix |
| --- | --- | --- |
| The GPU traffic tire retry waited for a shot that never arrived | Fixture timing. The failed report shows a drawn Kestrel with 13 rounds, no reload, and a previous shot that hit a pedestrian. The semi-automatic weapon discards presses during its 120 ms cooldown. The fixture retried as soon as the previous shot count advanced. | Wait for the selected weapon to report readiness before each press. Use mouse down/up at the current pointer position to avoid adding mouse-look input to tracked aim. Keep the shot count and tire damage checks. |
| MINIMAL chase FOV failed to widen under throttle on SwiftShader | Fixture timing. Loading the checkpoint restores the car while the camera's speed filter still carries the preceding drive. A single rendered frame only partially decays that filter because camera delta is capped at 100 ms. | Wait until vehicle speed is below 0.08 m/s and chase FOV is within 0.05 degrees of its stationary 59-degree value before measuring acceleration. |
| The vehicle model driver did not bail before the SwiftShader deadline | Fixture timing hypothesis. Traffic brakes the damaged vehicle and waits for both linear and angular velocity to settle before releasing its driver. At 400 ms per frame, the 100 ms simulation delta cap advances about 3.5 simulated seconds during the former 14-second deadline. | Keep waiting for the driver state change and give SwiftShader state waits up to 45 seconds. |
| Tipped-car righting was sampled before the righting update | Fixture timing. The check sampled one frame after requesting righting. | The baseline commit `311188d` already waits for the orientation predicate. |

The parked occupied car keeps the vehicle step loop active through the interaction state. The running engine consumes fuel and advances its electrical state in that loop. Suspending it requires a way to advance engine state independently of the chassis, so this patch preserves those mechanics and records parked steps and suspension rays in the camera smoke report.
 
The first hardware re-run passed both tire scenarios, then stopped at the police carjack after 41 checks in 6m 30s. The report showed that the player took damage and an officer deployed before the fixture seated the player. The test patrol was excluded from dispatch capacity until the player pressed F, allowing a second unit to dispatch at the same time. The pending test patrol now reserves its dispatch slot before the entry action, then transfers it to the active units list.

The first SwiftShader re-run passed all 55 checks in 10m 33s, including the MINIMAL FOV check and tire-triggered driver bail-out on all four models. Its parked MINIMAL sample took 1,003 ms and recorded 7 renders, 84 physics steps, and 966 suspension rays at effectively zero speed.

The rebuilt hardware run passed all 55 checks in 8m 18s. Its parked MINIMAL sample took 1,006 ms and recorded 60 renders, 120 physics steps, and 1,380 suspension rays at effectively zero speed.

The next SwiftShader run exposed a checkpoint/LOD fixture race after 13 checks. The stationary FOV predicate could already be true when quick-load restored the saved medium dynamics tier. The scheduled LOD update had yet to promote it to high. The fixture now waits for the expected dynamics tier and the settled baseline before sampling, while retaining the tier and FOV assertions.

## Final verification

| Renderer | Result | Elapsed | Parked MINIMAL sample |
| --- | --- | --- | --- |
| Hardware GPU | 55 of 55 checks | 8m 27s | 60 renders, 120 physics steps, 1,380 suspension rays in 1,002 ms |
| SwiftShader | 55 of 55 checks | 10m 29s | 7 renders, 84 physics steps, 966 suspension rays in 1,002 ms |

The preceding hardware attempt still timed out on the police carjack after 41 checks, despite reserving the dispatch slot. The report showed one deployed officer and player damage, but it did not capture the order of entry, deployment, and damage. That remaining intermittent failure is unclassified. The scenario now retains those events and the target state if the wait fails again. The hardware run with those diagnostics passed without triggering them.

All 49 unit tests passed. The build lock was released after each run batch.
