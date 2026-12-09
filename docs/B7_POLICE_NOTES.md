# B7 police escalation

Witnesses report the model and paint they saw at the scene, including the car a victim saw the player take. The HUD shows the description and the minimap centers the search circle on the last report or confirmed sighting. Police can follow a vehicle transfer they see. An unseen switch to a different model or finish, or a respray at Slant Motor Works, shortens the search from 56 m and 12 s to 22.4 m and 3.6 s. Heat starts falling once the player is outside the circle and has stayed unseen for the required time. A car that matches the original model and finish still matches the report.

| Stars | Response |
| --- | --- |
| 1–2 | Halden patrols respond and can deploy officers. |
| 3 | A strip covers one wheel track on the predicted route. A swept wheel contact bursts the tyre through the GameSystems flat-tyre state. Two Haldens can block the road ahead, one across the player's lane and one in the neighbouring lane that runs the same way. |
| 4 | A moving Tolvan heavy unit joins the patrols, and a separate parked Tolvan backs the two-car roadblock. |
| 5 | A kinematic helicopter tracks confirmed sightings with a spotlight. A city-geometry ray clips the beam at cover and blocks aerial contact beneath a deck. |

The scanner uses original English lines baked with Windows SAPI. The first call loads a single PCM bank. The B2 mixer decodes and caches the clips it needs, plays them on the voice bus and supplies the radio opening cue. The generator is [b7-scanner-voice.ps1](../scripts/b7-scanner-voice.ps1). HIGH refreshes a 256-pixel spotlight shadow map about four times a second. The other tiers keep the cone and light. The player pursuit scheduler sleeps at zero stars once pending witness reports are resolved, and the strip, roadblock and helicopter are released on stand-down. Ambient incidents retain their existing shared police pool.

The placement, search, description and tyre burst logic lives in GameSystems at `741a861` and `f47e43d`. The game supplies its road graph, current vehicle identity, geometry rays, and traffic occupancy.

## Player checks

The focused smoke boots the production game with Jolt on the hardware GPU. It stages the starting cars and star levels, then uses ordinary keyboard and mouse input. The separate carjacking check waits for a civilian report from the actual entry sequence. The strip and roadblock runs disable ambient traffic to isolate the equipment. [Smoke script](../scripts/b7-police-smoke.mjs)

I opened the HIGH captures and saw the two flat-tyre labels, the blue Aster stopped against the sideways Halden, and the parked Tolvan beyond it. At night the helicopter's visible cone ran down toward the highway, and the cover ray clipped it at the bridge deck. The garage captures show the mulberry finish, the $120 charge, and the star clearing after the car drove out. [Tyres](../test-results/b7-police/final/HIGH-3-tyre-burst.png) · [Roadblock](../test-results/b7-police/final/HIGH-4-roadblock-hit.png) · [Spotlight](../test-results/b7-police/retake-high-medium/HIGH-5-spotlight.png) · [Respray](../test-results/b7-police/final/HIGH-respray-escaped.png)

LOW and MINIMAL first failed the roadblock. The captures showed why: the second blocking car took the nearest lane in either direction, which on the highway is the oncoming lane across the median, so the outer lane of the player's carriageway stayed open and the flat-tyred Aster drove round the block (MINIMAL reached z −98 past the cars at z −116, LOW ended about 190 m beyond them). GameSystems `916e897` now prefers a same-direction neighbour lane and falls back to the oncoming lane only when none is free, with a unit test for both cases. The block is now a sideways Halden in the player's lane, an angled Halden in the outer lane, and the Tolvan behind, and it closes the carriageway. [LOW roadblock approach](../test-results/b7-police/r2-low-min/LOW-4-roadblock-approach.png) · [LOW impact](../test-results/b7-police/r2-low-min/LOW-4-roadblock-hit.png) · [MEDIUM impact](../test-results/b7-police/r2-high-med/MEDIUM-4-roadblock-hit.png)

Final hardware retake (Jolt, RTX 3080 Ti, real keys, `OPENCITY_SMOKE_GPU=1`): all eight cases passed on each of HIGH, MEDIUM, LOW and MINIMAL with zero failures and zero browser errors. [HIGH and MEDIUM](../test-results/b7-police/r2-high-med/report.json) · [LOW and MINIMAL](../test-results/b7-police/final-low-min/report.json)

- Roadblock: on every tier the Aster hit the sideways Halden at 12.2 m/s (44 km/h) and stopped against it with the front 45% damaged, the angled Halden beside it and the Tolvan behind.
- LOW 2★: the drive passes in the standard case order, two Haldens, scanner lines and a 35 km/h patrol on the road. Sol's earlier LOW failure showed the avatar on foot at the default spawn with 0 fps and no heat, after the `witness` to `2` restart. It did not recur in two further LOW runs, one with only cases 2 and 4 and one in the standard order, so I treat it as a stalled page rather than a B7 fault; no code change.
- MEDIUM helicopter spotlight: at night the aircraft hangs ahead and to the side of the car, about 38 m away and 19 m up, the cone is bright and runs down to the road around the car (the aircraft's target point is within 1 m of the car), and the cover ray reports blocked under the bridge. MEDIUM has no spotlight shadow, as designed, and HIGH has one. [HIGH](../test-results/b7-police/r2-high-med/HIGH-5-spotlight.png) · [MEDIUM](../test-results/b7-police/r2-high-med/MEDIUM-5-spotlight.png)
- Car switch on HIGH and MEDIUM: the player left the Aster on foot, walked to the red Vireo, sat in it and the HUD read "Description broken" with a 22.4 m search circle. Driving off cleared the star. Both tiers took about 13.5 s from the exit. [HIGH switch](../test-results/b7-police/r2-high-med/HIGH-swap-new-description.png) · [HIGH escaped](../test-results/b7-police/r2-high-med/HIGH-swap-escaped.png) · [MEDIUM escaped](../test-results/b7-police/r2-high-med/MEDIUM-swap-escaped.png)


## Regression checks

- `npm test` passed 1,062 tests (final run after the roadblock fix). `npm run build` passed with the existing Vite asset and chunk warnings. The six GameSystems pursuit and tyre-burst tests passed.
- The hardware combat and scenario smokes passed 7 and 18 checks, respectively, with zero browser errors. [Combat report](../test-results/b7-police/regression-combat/report.json) · [Scenario report](../test-results/b7-police/regression-scenarios/report.json)
- The hardware crime smoke covered all nine scenarios across three runs. The first run passed carjacking, mugging and pursuit, then stalled when a staged PIT retry remained focused on the previous car. Resetting that observation before retries let the focused Jolt run record physical contact and two dented meshes on each car. The remaining cases passed, including repeated parked-car refills and quick-load. [First run](../test-results/b7-police/regression-crime/report.json) · [Physical PIT](../test-results/b7-police/regression-crime-pit/report.json) · [Remaining crime cases](../test-results/b7-police/regression-crime-rest/report.json)
- The 300-second MEDIUM city loop at seed 1704 passed with 307.9 s of sampled game time, 37 trips, and 17.6 ms frame p95. It recorded zero hard anomalies, dropped events or browser errors. Five stuck flags and three state-duration flags stayed below the watchdog limits. [City-loop summary](../test-results/city-loop/2026-12-04T14-31-49.507Z/summary.json)

## Uncapped driving benchmark

The RTX 3080 Ti ran Jolt through ANGLE D3D11 with Chrome's frame limit and GPU vsync disabled. Each cell has one real-key drive from the same starting point, with 465–608 frame samples and the specified heat throughout the capture. Times are milliseconds. [Benchmark report](../test-results/b7-police/bench-final/bench.json)

| Tier | 0★ p95 / p99 | 4★ p95 / p99 | 5★ p95 / p99 |
| --- | ---: | ---: | ---: |
| HIGH | 31.5 / 297.4 | 31.2 / 47.5 | 27.5 / 237.0 |
| MEDIUM | 32.4 / 494.4 | 29.0 / 34.3 | 31.0 / 220.1 |

Scheduled police work measured 0 ms p95 with no heat and 0.2–0.3 ms p95 at 4–5★. The sampled frame p95 held at or below the no-heat baseline. The short runs still had large frame-time spikes at 0★ and 5★: p99 297 ms HIGH and 494 ms MEDIUM with no heat, and 237 ms HIGH and 220 ms MEDIUM at 5★. They are not from B7: the 0★ runs, with no police work scheduled, spike the most, and the 4★ runs with the same equipment stay at 34–48 ms. The cause was not identified (the windows are short, 465–608 samples), so they were not chased.

## Final regression (after `916e897`)

- `npm test` 1,062 pass; `npm run build` passed with the existing chunk warnings.
- Crime smoke, hardware Jolt: all nine scenarios passed in one run (carjack, mugging, pursuit, physical PIT with dents on both cars, parked, tyre, killed-foot, killed-car, refill with quick-load). [Report](../test-results/b7-police/final-crime/report.json)
- Scenario smoke (`opencity-smoke --scenarios-only`), hardware Jolt: 18 checks, zero errors. [Report](../test-results/b7-police/final-scenarios/report.json)
