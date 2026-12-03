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
- The production Vite compile passed against the shared vendor snapshot. The standard build and hardware run use the matching GameSystems source and the shared build lock.
