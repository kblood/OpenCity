# C7 side activities

| Activity | How to play |
| --- | --- |
| Taxi | Press **Shift+J** in the driver's seat with a free front passenger seat. Follow the taxi marker and stop beside the hailer. Wait for boarding, then follow GPS to the drop-off and stop with room for the passenger to exit. Press **Shift+J** again to end the shift. |
| Survey Mile and Foundry Dash | Stop in the blue grid facing its arrow and press **J**. The grid charges the entry fee and starts a three-second countdown. Drive through four checkpoint coronas in order. **J** leaves the race, and the same grid starts another attempt. Survey Mile costs $35 and pays $185 for first. Foundry Dash costs $55 and pays $260. |
| Stunt jumps | Take one of six orange ramps at about 40 km/h or more. Leave the ramp, keep the car upright and land clear of the lip for $95. The map changes the ramp icon after completion. |
| Atlas tabs | Search the cross alleys on foot. A nearby tab appears on the map. Walk over one to collect it. The 6th, 12th, 18th and 24th tabs pay $40, $70, $110 and $180. |

Taxi distance uses the trip between the posted pickup and destination. Fare time starts after boarding and contributes up to a capped amount to the base fare. Fast, damage-free trips earn a 30% tip. The second consecutive trip adds $12, increasing to a maximum $60 streak bonus per fare. The waiting NPC uses the pedestrian hail pose, walks around the car and takes the front passenger seat through the existing occupant system. The same NPC is visible inside the car and walks back toward a sidewalk after leaving.

The pause menu's **Stats** tab shows distances walked and driven, cars taken by break-in or carjack, jump completions, race wins, fares, gross wallet credits and collected tabs. It also distinguishes repeat wins from unique courses. Quick-saves and Wren Flat slots share the same activity checkpoint. Older saves start with empty activity progress. The checkpoint stores earnings and completions, while a load closes any taxi shift or race in progress.

Taxi and race objectives use the C1 mission runner. Corner Courier remains on Pax Reed's phone contact. Race opponents use the city's traffic drivers, route planner and collision tiers. Stunt detection uses the driven car's wheel contact, height and upright landing. High and Medium widen the chase camera briefly in the air with reduced motion disabled. All tiers keep the same scoring rules. Collectible queries use cells and run only on a position, mode or tier change at the movement sampling cadence. Static ramps have no per-frame updates.

## Verification

`npm test` passed 360 tests, including progression validation, fare pricing and migration from both older checkpoint layouts. `npm --ignore-scripts run build` passed under the shared lock. Skipping package lifecycle scripts preserved the checked-out vendor package during the build.

The read-only `npm run sync -- --check` reported the 11 vendor differences already recorded by B4 across host, adapters, vehicle dynamics and vehicle damage. The build used the shared vendor tree. C7 made no vendor or GameSystems changes.

A direct physics run accelerated the Aster from rest 31 m before every ramp. All six registered clean landings on Jolt and Cannon at each of the four world quality settings, using the usual player vehicle dynamics tiers. Peak vehicle root height ranged from 1.42 m to 1.47 m. A direct traffic run reached both finish lines with two AI opponents per course using the regular path queue and traffic steering.

The first hardware replays reached a passenger seat claim and paid the first $53 fare, including the $12 tip. I corrected the replay's braking point and fixed the passenger-door timer to read the door ID from the vehicle's seat definition. A direct Jolt check then boarded and dropped the passenger and observed the front-right door target return to closed.

The focused replay booted the normal city at default Medium on an RTX 3080 Ti. It then staged the Aster and the walking approaches with ambient traffic disabled and used Chromium keyboard and mouse input for play. Both linked taxi fares used the real front passenger seat, set a GPS waypoint and paid tips. The second fare also paid the $12 streak bonus. Survey Mile and Foundry Dash each started with two AI opponents and completed all four checkpoints in first place. Returning to each grid started another countdown. The Aster landed all six ramps with the camera cue asserted on High and Medium and absent on Low and Minimal. Six tabs were collected on foot for the $40 milestone.

I inspected the taxi from behind and through the windshield. The headrests hide much of the rider in the chase view. The windshield view shows the seated rider beside the open passenger door. The race chase views show the cyan checkpoint across the road and the live position above it. The airborne captures show the orange ramp edges at each tier, with the wider framing and more detailed surroundings on High and Medium. The alley approach shows the violet tab from behind the player. The pause captures show the race and ramp icons, the map key and the restored counters.

Quick-load and the Wren Flat slot both restored the same progress after a page reload. The restored Stats screen showed six jumps, two race wins, two fares, six atlas tabs and $1,173 earned. The legacy fixture initially reloaded directly onto a tab and immediately collected it. After I staged the legacy save away from pickups, reload restored empty activity progress. The focused replay passed all 12 checks with no page or asset errors.

The shared vehicle scenarios passed six checks before stopping at the civilian tyre-shot fixture. The reported concrete impact at approximately (25.10, 1.45, 8.80) lies on the west wall of C8's Latch & Lead armory. That storefront now blocks the older shooting line.

The hardware Corner Courier regression passed both deliveries and paid $115 and $150. It also checked the six-hour rest, wrote slots 2 and 3 and restored slot 2 after reload.

Run the focused replay with `node scripts/c7-activities-smoke.mjs`. Its report and captures are under `test-results/c7-activities/`.
