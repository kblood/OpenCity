# B4 money and robbery

The player starts with $350. The cash counter sits below the wanted stars. The quick-save checkpoint stores the wallet with its own version. Older driving-only checkpoints start with $350. Live pickups and active confrontations clear on quick-load.

| Interaction | Control and result |
| --- | --- |
| Pedestrian mugging | Aim with the right mouse button or tap **U** within reach. Civilians raise their hands before paying, running, fighting, or reporting. Their archetype and your weapon determine the response. |
| Cash pickup | Walk over it. Uncollected cash disappears after 35 active seconds. HIGH, MEDIUM, LOW, and MINIMAL keep 20, 14, 9, and 5 pickups respectively. |
| Wren Corner Market | Hold the clerk at gunpoint to trigger the alarm. Five seconds fills a $240 bag. Press **U** while aiming to rush for a smaller bag. The store cools down for 65 active seconds. |
| Ammo counter | Press **U** near the market counter with your weapon lowered. A box for the selected weapon costs $45. |
| Hospital | Respawning after death deducts up to $75. |
| Busted | An officer within reach can arrest a wanted player on foot or in a stopped car. Bail deducts up to $150, and the player respawns at the station. |
| Respray | Stop in the marked zone and press **U**. For $120 the car changes color and the stars clear when police have no line of sight. |

Wren Corner Market sits in the central plaza. The respray zone and station are along the road west of the plaza. Store, respray, and cash markers use the B5 HUD's existing `map:marker` event. An accepted mugging makes one report attempt through the player's wanted system. NPC-on-NPC incidents retain their existing dispatch path.

ATMs, shops' inventories, and vehicle ownership are follow-up work.

## Regression runs

- `npm test` passed 350 tests, including the wallet, mugging, holdup, and arrest tests.
- The 45-second MEDIUM city loop on seed 1704 and the shared 60-second rerun both passed with zero anomalies on an RTX 3080 Ti.
- The first hardware GPU smoke hit a minimap error during police response. The shared rerun after the B5 fix passed the full smoke, including all tiers, driving, combat, and police search and escape.
- Crime smoke passed in the shared hardware rerun, including the assertions that ambient NPC crime leaves the player at zero stars. The first run stopped on the PIT deformation assertion.

The latest read-only vendor sync check found 11 differences from the default GameSystems source across host, adapters, vehicle-dynamics, and vehicle-damage. The build used the checkout's existing vendor files.

Reports are under `test-results/b4-money/`.

## Player verification

I inspected the four hardware tier captures at the plaza and the later capture after the sign and wallet HUD fixes. The first captures showed mirrored sign backs and a cash counter overlapping the stars. The later capture showed legible sign backs, the garage bay, and the amount below the stars. The focused run on the RTX 3080 Ti also captured and I inspected the market from the front and from an oblique angle at every tier. The name, counter, and clerk stayed visible as the background simplified. The first input run showed the bag filling, the red alarm beacon, and a $96 rushed payout. After collecting it with **W**, the $75 hospital fee reduced $446 to $371. **K** and **L** restored $446. The hospital releases the pointer, and the smoke harness now recaptures it before testing arrest.

The arrest retry showed the BUSTED screen beside an officer, charged $150, and respawned at the station. A patrol was in sight of the first respray attempt and the cash and star stayed unchanged.

The successful respray then reduced $296 to $176 and cleared the active star. I inspected the capture of the repainted car in the bay and the empty star display.

The final focused run passed with real pointer capture, mouse aiming, and key presses. The three isolated civilians faced the player with raised arms. I inspected each hands-up capture and verified the intended actor's result in the game. One civilian dropped a $45 wallet that I collected with **W**, one fled, and one switched to fighting. The market alarm produced two stars, and the final respray cleared its staged star. The input run used fixtures to place the actors and set up arrest and respray conditions.

The focused run log is in `test-results/b4-money/input-run.log`. The same folder has eight market views, the holdup and hospital frames, the arrest and respray captures, and the three mugging captures.
