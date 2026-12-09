# P6a vehicle orbit camera

With the mouse captured, move it to orbit around the occupied car from any seat. Keyboard steering still follows the chassis. Hold `C` to look back from the car's heading. Releasing it blends back to the previous orbit and resumes its recenter countdown. Exiting, loading a checkpoint, recovering the occupied car, losing capture or focus, and dying clear the seated camera state.

The chase rig reuses its padded building and border sweep. It shortens the boom immediately when blocked and eases back out when the ray clears. Speed widens the vertical FOV from 59° to 72° and extends the nominal boom from 6.7 m to 9.9 m through the existing speed filter. While seated, the audio listener uses chassis position and heading for attenuation and panning. On foot, the listener and shoulder aim take their pose from the camera.

The camera schedules a single wake-up deadline when the frame loop would otherwise idle, and it stops requesting frames once the orbit and collision recovery settle. Occupied vehicles still keep the existing simulation loop active. Gamepad input is scheduled for P12.

## Tuning

The constants are in [`VEHICLE_ORBIT`](../src/game/camera.js).

| Setting | Default |
| --- | --- |
| Mouse sensitivity | 0.0025 rad per pixel |
| Offset yaw | Full orbit, wrapped to ±π |
| Neutral pitch | 0.19 rad |
| Pitch limits | −0.15 to 0.65 rad |
| Time before recenter | 3.0 s at rest, decreasing to 1.5 s at 12 m/s in either direction |
| Recenter damping | 4–7 s⁻¹, increasing with speed over the same range |
| Look-back release damping | 10 s⁻¹ |
| Settle threshold | 0.002 rad per axis |

## Verification

- `node --test tests/camera.test.js` passed all four cases for limits, reset, speed-dependent recenter, look-back and building collision.
- `npm test` passed all 41 tests in an isolated snapshot of the camera commit.
- `npm run build` passed with the existing vendored asset URL, cloth worker and bundle size warnings.
- `npm run test:browser -- --camera-only` passed in Chrome 158 with ANGLE SwiftShader on MINIMAL. It covered driver orbit under throttle, speed FOV and boom growth, recentering, passenger orbit and look-back. Chrome reported zero console, page or asset errors.
- `npm run test:browser -- --combat-only` passed all seven checks with zero browser errors in the isolated snapshot, including on-foot aiming and a pistol shot hitting a pedestrian.
- In the shared checkout during concurrent work, `npm test` first passed 33 tests and failed to load the combat suite because `vehicleDamageEvents` was missing. A later run passed 41 of 43 tests and failed on calls to `damageBody` and `setBodyDamage`. The shared `--combat-only` browser run fired at the world while checking for `pedestrian-1`.
