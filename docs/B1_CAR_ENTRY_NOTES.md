# B1 car entry on the anim-graph

The player now gets in and out of every car on screen instead of popping into the seat. F walks the avatar to the door, opens it with the clip, climbs in and settles into a seated loop with both hands on the wheel grips. F again plays the exit while the door follows the clip's door curve. At an occupied car, F at any occupied door drags that occupant out. The other occupants climb out on their own doors and run. Holding F while the car moves bails out. Police extraction and NPC carjacks near the player use the same paired clips with pooled puppets.

The fleet stays right-hand drive. The driver sits at −X behind `door_fl`, and the clips are authored for a −X door. Seats whose door is on +X play the anim-graph `.mirrored` bake. Rear-left is on the driver's side. The Vireo and Mote rear seats fold the front seat and share the front doors. The Tolvan has only a cab.

## Source

The anim-graph extension and the clip set are vendored from GameSystems `feature/opencity-melee` at `552c91f` (temp/gs-melee). That commit already includes the approved joint limits from `feature/anim-limits` at `d37f851`. `tools/sync.mjs` copies the car-entry anchors (`extensions/vehicle/anchors.js` and `export/vehicles/*.anchors.json`) from the same source as an overlay. The GameSystems export takes precedence once it ships anchors. `src/vendor` stays generated and gitignored. B1 made no GameSystems commits.

## How it fits together

| Module | Role |
|---|---|
| `vehicles/car-actions.js` | Anchor lookup per model and seat, the role clip table, `createCarActor` (a CharacterCreator character driven by an anim-graph skeleton, a locomotion machine and an action runner), `playPair` for paired clips with the `@grab` sync, and the puppet pool. |
| `vehicles/car-entry.js` | The player's controller. Phases: walk → enter → seated → exit, bail, jacked, extract or jack. It drives the avatar through `player.setRider`, drives doors from the clip curves and calls gameplay back at clip markers. |
| `vehicles/car-scenes.js` | Puppet-only scenes: NPC carjacks (`createNpcCarjack`) and the other occupants of a pulled car climbing out (`createOccupantExit`). |
| `vehicles/index.js` | The glue: occupied-door candidates, seat claims, carjack eject and seat, the bail hold, extraction, NPC scenes, hidden seated occupants, and save and load guards. |
| `systems/traffic/carjack.js` | The animated mode. `ready` is true once the car has stopped and the door is open to the pull. `release()` and `seat()` come from the clip markers. `ANIMATED_LIMIT` is 11 s. |

Gameplay stays where it was. Seat claims, ejection and the crime system's carjack are unchanged in meaning. The animation decides only when the markers fire. The car's world transform is the action frame and is read each update, so a rolling car carries the action.

Quality tiers map one-to-one to anim-graph tiers. NPC scenes play within 45, 40 and 28 m of the player at HIGH, MEDIUM and LOW, and fall back to the timed carjack at MINIMAL. The pool holds four civilian puppets and one officer at the CharacterCreator 'low' quality.

### Carjack from any occupied door

- **Driver door:** pulls the driver out, then the player climbs in from the clip's sit point.
- **Front passenger door:** pulls the passenger out, then the player slides over to the wheel. That seat claims the driver seat.
- **Rear door (Aster and Halden rear-left):** pulls the rear occupant out and leaves the player standing outside (`chain: false`). The car is then empty, and F at the driver's door gets in normally.

The other occupants each play their seat's exit clip after a staggered delay (0.15 s + 0.5 s per occupant). They drive their own doors and become fleeing pedestrians where they land (`vehicle:occupant-landed`). An occupant with no free puppet spawns as an instant pedestrian, as before (`flee` in `vehicle:carjacked`). Traffic cars with a front passenger have a 40% chance of also carrying someone behind the driver when that rear seat has its own door (`catalog.trafficRear`, a stable hash of the car's serial). Rear occupants are drawn by life-view, and are handed off on `vehicle:abandoned` and in the crime world's `ejectDriver`. `ejectDriver` also clears the passenger flags. Before this change, a seated passenger stayed visible while the thief drove away.

### Bail

Holding F for 0.4 s above 1.2 m/s raycasts for room on the door side. It then plays the exit clip from the leg swing at 2.6× for 0.42 s, followed by the fall and get-up. A short tap at speed only shows the hint. Combat applies landing damage above 7 m/s, `min(55, (v − 7) × 3.2)`. The car keeps rolling without a driver.

### Interruptions, save and load

- **Hit before seat contact:** sends the entry back out, shuts the door and returns the player to foot. A second F works.
- **Quick-save mid-transfer:** refused with "Finish getting in or out first".
- **Quick-load mid-exit:** restores the saved seated loop.
- **Quick-load on foot:** after a seated save, seats the player again.
- **Teardown:** forgetting a car, respawning or a rider sync cancels its puppets.

## Verification

`scripts/b1-car-entry-smoke.mjs` drives the production build with real keyboard input on its own port (5493) under the shared `.build-lock`. `OPENCITY_SMOKE_BUILD` selects a private build, and `OPENCITY_B1_TIERS` selects tiers. Captures and `report.json` go to `test-results/b1-car-entry/`. `tests/car-actions.test.js` covers the action wiring headlessly.

### Results (2026-12-03)

The hardware runs used Chrome with ANGLE Direct3D 11 on an NVIDIA GeForce RTX 3080 Ti. The production build was the default MEDIUM start, driven by real keys.

The full B1 smoke passed all 84 checks on HIGH, MEDIUM, LOW and MINIMAL, with zero page or console errors. It covered:

- **Every tier:**
  - Driver entry and exit on all five models. The door-open, seat-contact and door-close markers fired every time.
  - Bail at speed on all five models, at 7.8–9.1 m/s.
  - A rolling-driver carjack.
  - A `full` carjack on every model. The Aster and Halden landed two other occupants (front passenger and rear-left) and the Vireo, Mote and Tolvan one each, with no unseen fallback.
  - Front-passenger-door and rear-door pulls.
- **MEDIUM only:**
  - Passenger seats: Aster rear-right, Halden front-passenger and rear-left, Vireo rear-left (folded front seat), and the Tolvan cab passenger.
  - The ambulance Halden and the fire Tolvan.
  - Extraction (also on LOW).
  - The interrupted entry and quick-save and quick-load.
  - An NPC carjack.

A MEDIUM rerun recorded the pulled occupant's door at 0.68 open during the pull: `door_fr` on the Aster, `door_rl` on the Halden. [Report](../test-results/b1-car-entry/report-full.json)

The NPC case needed six staged incidents. The first five targeted cars more than 40 m away, so they correctly fell back to the timed carjack (`npcRefusal: 'far'`, with four puppets free). The sixth played the puppet pair at the red Aster's open driver door.

I inspected captures across tiers:

- **Seated:** the HIGH Aster and the fire Tolvan show the player in the driver seat with both hands on the wheel. The cab window frames the driver's face and hands.
- **Carjacks:** the MEDIUM and MINIMAL pulls show the player dragging a bald puppet out of the open driver door. The front-passenger pull shows the player at the open right front door. The Halden rear-quarter view shows the rear-left door swung open with the rear occupant coming out. After the full Halden carjack, the player sits at the wheel and a released occupant walks off behind the car.
- **Bail:** the player lands crouched beside the still-rolling Aster, and stands in the lane while the empty Tolvan rolls on.
- **Extraction:** shows the navy officer pulling the player from the open door under the BUSTED overlay.
- **Interrupted entry:** shows the player back on foot beside the shut Halden door with "Entry interrupted".

Two captures are weak. The MEDIUM Tolvan driver-side seat camera lands inside the Wren Corner Market kiosk. The MEDIUM Halden full-carjack pull-left frame has a lamp post between the camera and the door.

The 300-second MEDIUM city loop at seed 1704 passed on the same GPU, using the B1 build. It ran 306.8 s with zero hard anomalies and zero dropped events or browser errors. Three stuck and two state-duration soft events stayed under their thresholds. The run completed 43 trips and recorded frame p95 of 17.6 ms. [Summary](../test-results/city-loop/2026-12-03T21-01-21.299Z/summary.json)

`npm test` passed all 564 tests on master `c70441e` with the B1 changes. `tests/car-actions.test.js` passes all 15 tests. They cover the full clip set on every model, seat and tier, the paired carjack, the rear pull, the occupant exits, and the traffic rear-occupant share.

### Known gaps

- When an NPC carjack plays animated, the car's front and rear passengers still get out unseen (instant fleeing pedestrians). Only the player's carjack animates every occupant.
- The front-passenger-door carjack moves the player from the passenger sit point to the driver seat without a dedicated slide clip. The checks confirm the player ends up at the wheel, but no capture covers the moment of the move.
- Replays draw the seated driver and front passenger but not a rear occupant.
- The bail landing is a canned fall and get-up, not a ragdoll, so it ignores the ground slope and nearby obstacles beyond the door-side clearance ray.

### Effective player position audit

While the avatar is in a car (entering, seated, exiting, carjack) the capsule stays suspended at the door and the rider puppet sits in the seat, so "where is the player" has two answers. `vehicles.target` is the effective one: the car while `interaction.id` is set, otherwise the puppet root. I audited every reader of the player position against it.

- **Already correct:** the chase camera, the minimap marker and GPS route, the HUD position, wanted/police tracking (`wanted.lastSeen` follows the car), tile streaming, mission and checkpoint triggers, economy, audio listener and pedestrian awareness all read `vehicles.target`. A live run confirmed each one.
- **Wrong:** `player.getPose()`, which returned the door spot. The save file records it, so a mid-drive save held the door position (z = -87.6 with the car at z about 33, 120 m away). A fresh-session load would stream the wrong tile. The exit/bail/jack prompts, `recover()` and the NPC carjack origin read it too.
- **Fix:** `getPose()` now returns the effective position while seated (`src/game/player-pose.js`): the rider puppet, else the occupied seat (`player.setSeatTracker`), else the door spot, with zero velocity, not grounded and an idle gait. `player.getBodyPose()` is the capsule's own pose; the entry mechanics (`doorPose()` in `vehicles/index.js`: the carjack reach check, `abortEntry`, `takeSeat`, the interrupted-entry stand-up) keep using it. The first version changed `getPose()` for those as well and broke the animated carjack: the range check measured from the walking puppet and aborted the pull, which `--scenarios-only` caught. Keep door mechanics on the body pose.
- **Tests:** `tests/player-pose.test.js` (resolver, mission `go` objective from the car position, mid-drive save/load round trip, on-foot save unchanged). `scripts/effective-position-smoke.mjs` drives it as the player with real keys: enter, drive 200 m, HUD position, save, quick-load, fresh-session load, a wanted chase, a courier checkpoint, exit, and the `?carActions=off` path.
