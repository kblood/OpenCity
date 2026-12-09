# OpenCity P4b vehicle and combat follow-up

## Gameplay

OpenCity syncs per-wheel tire dynamics and Aster visual binding from GameSystems. Weapon traces include the exposed tire cylinders and resolve through the existing sight, muzzle and cover checks. A tire hit asks dynamics for the wheel at the impact point and applies 0.28 damage for the Kestrel or 0.52 for the Tern. One hit starts deflation. The wheel shrinks as pressure falls, and a puncture plays a positional hiss. The shot gets crosshair feedback, and the vehicle HUD reports damaged wheels and their pressure or stage.

Civilian and police drivers brake and abandon their vehicle once it settles. A disabled police vehicle leaves pursuit, and wanted dispatch can send another unit. The driverless vehicle stays in the city. Quick-save uses the dynamics snapshot for tire damage, pressure and wear timers. A saved tire-disabled traffic car restores as a driverless vehicle even if it was braking when saved. Older saves without tire data restore intact tires. Mouse capture now stays active when the player enters a car, allowing traffic and pursuit to continue.

F chooses a clear exit after the chassis stops and can use alternate escape positions after a rollover. Burning engines and wrecks refuse entry with a HUD message. Incoming damage interrupts a timed break-in or carjack. G rights a stopped vehicle when the space is clear, and AI drivers attempt the same recovery after three settled seconds. Seated death uses the normal hospital flow and clears the driver seat on respawn.

## Test interface

The [scenario API](TEST_SCENARIOS.md) loads only with `?test=1` or `VITE_OPENCITY_TEST=1`. Its frame sampler records rendered-frame intervals. The fixtures use normal vehicle, player damage, thermal fuse, hit reaction and wanted paths. The browser suite uses the fixtures to exercise cases that the T2 and T2B passes could not reach.

## Verification

`npm run sync` copied eight changed upstream files on the first run. `npm run sync -- --check` then found zero differences across 17 extensions and the synced assets. `node --test` passed 37 tests. The production build passed with the existing default asset URL, externalized cloth worker dependency and main chunk size warnings.

The focused runs exposed a door timer referencing a removed fixture, a ragdoll assertion that ran before the first physics render, and shots that missed moving tires when aiming at a previous frame's position. Fixture removal now clears pending interaction state. The smoke reads active ragdolls after the render and tracks live wheel hubs for its regular mouse shots.

The first full run passed 27 checks before the traffic-flow page exceeded its 14-second startup wait. It recorded zero browser, console and asset errors. The smoke now allows up to 36 seconds for the life and scenario pages to initialize.

The full retry passed all 37 checks with zero console, page or asset errors in Chrome 158.0.8127.88 using ANGLE SwiftShader at 1280 × 800. The LOW traffic sample completed 18 junction traversals in 60.29 seconds, with activity in every 20-second window and zero gridlock recoveries.

| Tire shot | Damage | Starting speed | Speed after deflation | Radius drop | Rendered rubber scale | Restored stage |
|---|---:|---:|---:|---:|---:|---|
| Kestrel on civilian traffic | 0.28 | 2.00 m/s | 0.0022 m/s | 7.48 cm | 78% | Punctured |
| Tern on a police pursuit car | 0.52 | 5.08 m/s | 0.0020 m/s | 7.48 cm | 78% | Punctured |

Both cars braked and lost their drivers. The checkpoint restored each puncture with pressure remaining after the live tire had deflated. The MINIMAL four-car chain recorded 40 frame intervals with a 279.1 ms median, 344.5 ms P95 and 497.0 ms maximum. The HIGH 12-hit fixture reached three active ragdolls and 96 blood particles, then settled at 15 blood decals out of a cap of 24. Frame timings describe this software-rendered run.
