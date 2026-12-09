# C3 Emergency services

Quay Medical uses a cream Halden with teal markings and a cyan-green light bar. Slate Fire & Rescue uses the Tolvan, with a red body, reflective lettering, a roof ladder and a separate siren pattern. Both reuse the existing vehicle LODs, chassis, driver and passenger seats, headlights and traffic controls.

## City response

Civilian knockdowns and serious injuries open medical calls through the existing combat events. A patient keeps their pedestrian slot until the call resolves or times out. The crew leaves through a vehicle door, walks to the patient and performs a brief treatment pose before the patient gets up. The responder returns to the vehicle and drives away. Player death still takes the existing hospital respawn path.

New ordinary vehicle fires have a 28-second response window on the existing thermal fuse. The fire crew deploys beside the road and sprays a capped water effect. Suppression removes the active engine flame and fuse, stops that car’s leak and cools nearby burning pools. The remaining engine is heavily damaged. Blast-chain ignition and the existing explicit fire fixtures keep their short fuse. Quick-load restores the time remaining on a burning vehicle.

The shared traffic graph finds an available start and a reachable curb lane. Units respect intersection occupancy and collisions. Nearby traffic slows and uses the existing safe lane-change check where parallel lanes are available. At two or more wanted stars, new calls near the player wait while police are pursuing. Existing emergency crews keep their assignments.

| Quality | Active units | Water particle capacity per effect |
|---|---:|---:|
| HIGH | 4 | 56 |
| MEDIUM | 3 | 32 |
| LOW | 2 | 18 |
| MINIMAL | 1 | 9 |

Dispatch runs only while calls are pending and the ambient simulation is running. The response crew and spray graphics are allocated on first use.

## Player shifts

On foot, press **J** at the Quay Medical or Slate Fire & Rescue map marker to request a vehicle. From its driver seat, press **Shift+J** to start a shift. A paramedic stops near the patient, waits for loading into the passenger seat, then stops at the marked hospital. A firefighter approaches the reported vehicle, stops in hose range and holds position while the spray works.

Both shifts use the mission runner. Each level pays more within a cap and automatically chains to another address. **Shift+J** ends the shift. Completing levels increments their separate counters in pause-menu **Stats**, and the existing save slots store the totals.

## Verification

The focused Node tests exercise routing, stopping and departure on all tiers, the idle scheduler, police priority, the cap when switching tiers and migration of pre-C3 activity stats.

- `npm test` passed all 364 tests in the shared checkout.
- `npm run sync -- --check` reported zero differences with `GAMESYSTEMS_DIR=../temp/gs-visible-dents`, the source of the shared vendor snapshot. The default `../temp/gs-main` comparison reported 11 pre-existing differences.
- `npm run build` passed with the matching GameSystems source. Its prebuild sync reported zero differences. Vite emitted the existing asset URL, externalized dependency and chunk size warnings.

The hardware replay ran in Chrome on an NVIDIA GeForce RTX 3080 Ti through ANGLE Direct3D 11. The first run exposed an ambulance waiting at a congested junction. The next build preferred a clear approach on the casualty’s street and retained safe lane changes en route. The default MEDIUM view showed the teal paramedic leaning over the casualty and the cream Halden stopped with its door open. The opposite angle showed the casualty back on their feet and the Quay Medical lettering along the Halden. [Player view](../test-results/c3-emergency/medium-ambulance-player.png) · [Opposite angle](../test-results/c3-emergency/medium-ambulance-opposite.png)

The MEDIUM street views showed the fire truck’s red cab, open door and seated driver. From the opposite side the gold roof ladder, Slate Fire & Rescue lettering and arc of square water particles were visible. On MINIMAL, the surrounding blocks simplified while the open ambulance door and the treatment pose remained readable. [Fire hose](../test-results/c3-emergency/medium-fire-street.png) · [Fire engine and ladder](../test-results/c3-emergency/medium-fire-opposite.png) · [MINIMAL medical response](../test-results/c3-emergency/minimal-ambulance-street.png)

The replay verified both dispatch outcomes and departure on all four tiers, with caps of 4, 3, 2 and 1 from HIGH to MINIMAL. It also verified the fighting driver’s retaliation after a scripted ejection. The firefighter shift paid $115, chained to another address and restored its completion in Stats. The chase camera showed the rear lettering and roof ladder. It hid the burning car during the water phase, and the approach recorded an impact. [Hardware replay report](../test-results/c3-emergency/report.json) · [Firefighter payout](../test-results/c3-emergency/fire-level-paid.png) · [Firefighter Stats](../test-results/c3-emergency/fire-stats.png)

The replay’s paramedic case initially started Corner Courier because the two prompts shared a sidewalk position. After moving the depot eight metres along the sidewalk, the targeted retry verified loading, hospital delivery, the $135 payout, a chained call and the restored Stats counter. The rear headrests obscure the seated patient in the chase view. The hospital capture shows the patient on foot beside the ambulance. The browser fixtures positioned the scenes and aligned the driving legs, then used real keyboard and mouse input for the shots, driving, stops and interactions. [Paramedic replay report](../test-results/c3-emergency/report-paramedic.json) · [Hospital drop-off](../test-results/c3-emergency/ambulance-level-paid.png) · [Paramedic Stats](../test-results/c3-emergency/ambulance-stats.png)

The shared browser runs also passed the vehicle-model smoke and the Jolt crash suite. The separate Cannon run initially timed out in the side-impact case. Its retry passed all five cases. The earlier broad smoke timed out waiting for retaliation after a scripted ejection. The C3 replay and the later scenario smoke both verified retaliation after the dispatch filter fix. The later scenario smoke passed 16 checks before timing out on the parked Aster LOD switch in the rendering lane. [Vehicle models](../test-results/c8-shops/vehicle-model-smoke.json) · [Jolt crash suite](../test-results/c8-shops/crash-jolt.json) · [Cannon crash suite](../test-results/c8-shops/crash-cannon.json) · [Scenario smoke](../test-results/c8-shops/scenario-final.json)

The separate 300-second MEDIUM city loop at seed 1704 passed on the RTX 3080 Ti. It collected 306.4 seconds of simulation, 50 traffic trips, four police unit arrivals and three resolved incidents. The watchdog reported zero hard anomalies, dropped events or browser errors. Six soft flags came from wandering pedestrians, with three stuck flags and three state-duration flags. Each rule measured 0.72 flags per agent-hour against a threshold of 12. [City loop summary](../test-results/city-loop/2026-12-03T16-01-17.562Z/summary.json) · [City loop report](../test-results/city-loop/2026-12-03T16-01-17.562Z/report.html)

The crew uses procedural walking and treatment poses. The verification covered visible beacons and water spray. Audible siren output was unmeasured.
