# B6 time and weather

The clock starts at noon and advances one in-game minute per real second. The pause menu's Settings tab has controls for weather and day length. **Y** cycles clear, overcast, and rain. **K** and **L** include city time and the selected weather in quick-save and quick-load. Older quick-saves continue from the current environment. For a repeatable start, use query parameters such as `?hour=18&weather=clear&daySeconds=1440`.

The solar angle controls the hemisphere light, sky, fog, and exposure. Moonlight comes from the opposite direction. HIGH and MEDIUM refresh the cached sun shadow after a 1.5° change, a change in visible static geometry, or an 8 m shift in the shadow anchor. Sun shadows switch off after dusk. Streetlight poles and lamps are instanced and use a shared additive ground pool. Two nearby point lights are available on HIGH and MEDIUM. Facades with window detail use a patterned emissive mask. Rain reduces visibility, changes asphalt albedo and roughness, strengthens light pools, and uses an instanced streak field with ground splashes on HIGH. The rain loop goes through the ambience bus.

Vehicle emitters use the existing light channels and damage materials. Headlight pools and the budgets of four HIGH or two MEDIUM spotlights use the visible, emissive light meshes. The existing police beacons keep flashing. Ambient traffic and pedestrian caps fall to 62% overnight and return to 100% in daylight.

## Wet grip

GameSystems branch `feature/opencity-wet-grip` at `f35edeb` adds runtime surface grip. OpenCity feeds it a grip multiplier that blends from 1.00 to 0.88 as rain builds. Integration requires the GameSystems change to be merged and synced. The shared OpenCity vendor tree was preserved.

| Dynamics tier | 100 km/h stop dry | 100 km/h stop wet | Hard turn dry lateral travel | Hard turn wet lateral travel |
|---|---:|---:|---:|---:|
| HIGH | 39.54 m | 43.16 m | 2.21 m | 2.00 m |
| MEDIUM | 39.20 m | 43.12 m | 2.48 m | 2.20 m |
| LOW | 39.23 m | 43.12 m | 2.55 m | 2.26 m |
| MINIMAL | 41.54 m | 47.00 m | — | — |

A MEDIUM browser run on Jolt started braking with **S** at 18 m/s and measured 18.71 m dry versus 19.59 m in rain to reach walking pace. [Jolt braking trace](../test-results/b6/jolt-grip.json)

The same hard turn on a controlled MEDIUM Jolt track produced 2.52 m of lateral travel dry and 2.24 m wet. The live street steering probe did not hold a comparable steering input, so the turn comparison uses the track fixture. [Jolt cornering trace](../test-results/b6/jolt-turn-track.json)

The Cannon track fixtures use intact tyres. The turn holds 80% steering from 21 m/s for 0.8 s. MINIMAL uses bicycle motion and applies the multiplier to braking.

## Open follow-ups

Dedicated fog weather, storms, and seasons remain outside B6. Wet-road lighting uses additive pools and roughness changes. Scene reflections and umbrellas remain open.

## Regression runs

- OpenCity `npm test` passed 353 tests. GameSystems passed all 28 vehicle-dynamics tests.
- The hardware GPU smoke on the first shared B6 bundle passed 55 checks with no browser errors. [GPU smoke](../test-results/opencity/report.json)
- Crime smoke passed carjacking, mugging, and pursuit. Its staged PIT assertion found zero dented meshes on both affected traffic cars and stopped the run. A subsequent focused run by the damage lane passed the PIT case with visible dents on both cars. [Focused PIT report](../test-results/crime/report.json)
- MEDIUM at seed 1704 completed the 300-second city loop. It recorded 38 completed trips, four police dispatches, no anomalies, no dropped events, and no browser errors. The frame p95 was 17.6 ms during this capped regression run. [City loop](../test-results/city-loop/2026-12-03T12-29-06.796Z/summary.json)

## Player checks and uncapped cost

The four quality tiers were driven with real accelerator input on Jolt at noon, sunset, clear night, overcast night, and night in rain. The test staged the same Aster on a city street for each pass. Asset and traffic activity varied between the short captures. At noon, the sky was pale blue, the road was matte, and the window lights were off. Sunset put a rust-coloured sky behind lit windows and longer, darker streets. Clear night had a blue sky, warm streetlight patches, red taillights, and visible headlight pools. Overcast night softened the blue sky toward grey. Rain showed slanted streaks and a darker road, with the far blocks disappearing sooner into the fog. HIGH and MEDIUM had stronger local lighting around cars. LOW and MINIMAL kept the emissive lamps and projected pools and showed windows in the closest blocks. The K/L check saved 21:00 with rain selected and restored the HUD to 21:06 after the load completed.

Chrome 158 ran ANGLE D3D11 on an RTX 3080 Ti at 1280 × 800 CSS pixels with GPU vsync and the frame-rate limiter disabled. CPU is game callback duration. GPU is the sum of WebGL2 elapsed timer-query segments. Draw counts include shadow refreshes when submitted. Each capture covers about 1.8 s of driving. The weather build layered the GameSystems grip changes on the shared source at build time and retained the shared vendor files. These captures predate the final correction to the orientation of projected headlight pools in OpenCity commit 62d101b. [Raw timers and renderer details](../test-results/b6/capture.json) · [Chase views](../test-results/b6/chase-sheet.png) · [Front three-quarter views](../test-results/b6/orbit-sheet.png)

| Tier | Condition | Frame p95 ms | CPU p95 ms | GPU p95 ms | Draws p50 | Samples |
|---|---|---:|---:|---:|---:|---:|
| HIGH | noon | 13.00 | 11.90 | 6.90 | 635 | 173 |
| HIGH | sunset | 23.00 | 20.10 | 12.26 | 631 | 110 |
| HIGH | night | 13.20 | 12.00 | 6.67 | 630 | 164 |
| HIGH | overcast | 10.20 | 9.00 | 5.60 | 361 | 225 |
| HIGH | rain | 12.10 | 11.00 | 6.20 | 389 | 187 |
| MEDIUM | noon | 7.30 | 6.40 | 4.07 | 324 | 285 |
| MEDIUM | sunset | 10.80 | 9.90 | 6.73 | 352 | 216 |
| MEDIUM | night | 11.40 | 10.40 | 6.32 | 395 | 208 |
| MEDIUM | overcast | 10.50 | 8.90 | 6.13 | 319 | 233 |
| MEDIUM | rain | 11.60 | 10.50 | 5.14 | 286 | 165 |
| LOW | noon | 7.50 | 6.50 | 3.83 | 257 | 316 |
| LOW | sunset | 10.50 | 9.60 | 5.04 | 351 | 212 |
| LOW | night | 10.50 | 9.60 | 5.28 | 318 | 229 |
| LOW | overcast | 8.50 | 7.60 | 4.24 | 229 | 275 |
| LOW | rain | 10.30 | 9.40 | 5.84 | 251 | 216 |
| MINIMAL | noon | 6.30 | 5.30 | 3.03 | 164 | 403 |
| MINIMAL | sunset | 7.90 | 6.90 | 3.17 | 193 | 308 |
| MINIMAL | night | 10.30 | 9.50 | 5.80 | 311 | 216 |
| MINIMAL | overcast | 6.20 | 5.40 | 3.00 | 123 | 441 |
| MINIMAL | rain | 7.30 | 6.40 | 3.66 | 150 | 315 |



The noon trace recorded two shadow refreshes on HIGH (0.60–0.62 ms each) and two on MEDIUM (0.61–1.33 ms). The clear-night traces had no shadow refreshes. Every sampled frame in the table returned a GPU timer result.

The focused crash check used **F** to enter the Aster and **W** to drive into the impact at night. The game reported 51 km/h on contact and emitted separate break events for both headlamps. Both emitters sampled white before contact and black on two subsequent reads while the car's lights were still requested. [Crash event and material readings](../test-results/b6/crash.json) · [Before the crash](../test-results/b6/crash-before.png) � [After the crash](../test-results/b6/crash-after.png)
