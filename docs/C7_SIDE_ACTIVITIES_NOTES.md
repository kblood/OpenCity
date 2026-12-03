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

`npm test` passed 359 tests, including progression validation, fare pricing and migration from both older checkpoint layouts. `npm --ignore-scripts run build` passed under the shared lock. Skipping package lifecycle scripts preserved the checked-out vendor package during the build.

The read-only `npm run sync -- --check` reported the 11 vendor differences already recorded by B4 across host, adapters, vehicle dynamics and vehicle damage. The build used the shared vendor tree. C7 made no vendor or GameSystems changes.

A direct physics run accelerated the Aster from rest 31 m before every ramp. All six registered clean landings on Jolt and Cannon at each of the four world quality settings, using the usual player vehicle dynamics tiers. Peak vehicle root height ranged from 1.42 m to 1.47 m. A direct traffic run reached both finish lines with two AI opponents per course using the regular path queue and traffic steering.

The first hardware replays reached a passenger seat claim and paid the first $53 fare, including the $12 tip. I corrected the replay's braking point and fixed the passenger-door timer to read the door ID from the vehicle's seat definition. A direct Jolt check then boarded and dropped the passenger and observed the front-right door target return to closed.
