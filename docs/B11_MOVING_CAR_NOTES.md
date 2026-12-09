# B11 getting into and out of moving cars

The player can now board a car that is still rolling, and leave one without stopping it. Sprint after a slow car and F grabs the handle on the run, pulls the door out and swings into the seat while the car rolls on. F at a slow NPC car's driver door pulls the driver out at speed. The driver tumbles off as a ragdoll, and the attacker takes the wheel. Seated, F steps out at walking or jogging pace and the player lands running beside the car, which rolls on driverless. Faster, holding F jumps out: the player swings clear, tumbles and rolls with the car's momentum, takes damage that grows with the speed, and gets up. The car carries on until it slows or hits something. One key, F, picks the right move from the speed.

## Thresholds

Every threshold comes from the player's own on-foot speeds in `src/game/player-speeds.js`: walk 1.95 m/s and sprint 4.55 m/s. Change those and the thresholds move with them (`src/game/vehicles/moving-transfer.js`).

| Name | Derivation | Value | Use |
|---|---|---|---|
| `ENTER_MAX` | sprint × (1 + `MATCH_TOLERANCE` 0.1) | 5.0 m/s, 18.0 km/h | The fastest car the player can board on the run. The prompt reads "… — too fast" above it, and F refuses with "Too fast to get in — match its speed first." The 0.1 covers the last few tenths of a metre per second that the grab and the leap close. |
| `ESCAPE_SPEED` | `ENTER_MAX` × 1.1 | 5.5 m/s, 19.8 km/h | During the run-up, a car that speeds past this has got away ("It got away." / "They floored it."). The seat claim on the move allows up to this, because the door is already in hand. |
| `STOPPED_SPEED` | — | 0.5 m/s | At or below this the car counts as stopped: the ordinary B1 walk-up entry and exit. |
| `STEP_OUT_MAX` | (walk + sprint) / 2 | 3.25 m/s, 11.7 km/h | F steps out up to here. Faster, holding F jumps out. |
| `STEP_AWAY` | walk / 2 | 0.98 m/s | Sideways speed added to the step-out hand-back, so the car rolls on clear of the player's legs. |
| `diveDamage(v)` | 0.35 × (v − sprint)², rounded, capped at 80 | 0 up to 16.4 km/h; 15 at 40, 31 at 50, 51 at 60, 66 at 66, 78 at 70; 80 from about 71 km/h | A jump costs nothing below sprint speed, since the body runs it off. Above that it grows with the square of the excess speed (the energy). Armour soaks it first. |
| `SHAKE_CHANCE` | — | 0.35 | About one carjacked driver in three floors it to shake off a runner. The rest roll on. The choice is a hash of the car id, so a given car always reacts the same way. |

## How it fits together

| Module | Role |
|---|---|
| GameSystems `anim-graph` (1213130, 166e227) | The clips: `vehicle_enter_running` (and `_passenger`), `vehicle_exit_moving` (and `_passenger`) and `vehicle_jack_running`, all authored in `vehicle-actions.js` for this game. The other pieces: world-space foot plants that stay put while the action frame rolls on, a `legs` curve that hands the legs to locomotion during the run (no foot slide), and a world root that is valid from `start()`, so a decimated tier never reads a stale one. |
| GameSystems `hitreact` (1213130, 75c1b35) | `knockdown({ direction, velocity })` starts the ragdoll with the car's velocity. `setRagdollMask(mask)` changes what a live ragdoll collides with, so a body that starts inside a car's door can add cars once it is clear of it. |
| GameSystems `vehicle-dynamics` (5579de8) | `enter(id, occupant, seat, { maxSpeed })` claims a seat on a car still rolling at up to `maxSpeed`. The moving door is not asked to open (the core refuses doors above 0.5 m/s), so the clip swings it, but a locked door still refuses. |
| `vehicles/moving-transfer.js` | The thresholds above and `exitChoice` / `entryChoice`. |
| `vehicles/car-entry.js` | `enterMoving`: a match phase where the runner closes on the door at up to `ENTER_MAX`, then the running entry clip in the rolling car's frame. The run-up looks a body's half-width (0.3 m) past its next step and turns up to 60° either way round a pole, bin or bench; blocked straight ahead for 0.35 s (a wall) it gives up, as it does when the car escapes or after 3.5 s. Also `stepOut`, `bail` (a ragdoll tumble with get-up, or the canned fall at MINIMAL), a running `jack`, `swingDoor`, `movingTransfer` and `holdsCar`: the car waits for the player's input while an action owns the player or a pulled occupant still plays in the car's frame. A driver thrown clear of a moving car tumbles in the world, so the attacker can drive off at once. |
| `vehicles/car-actions.js` | `createPuppetPool({ prepare })`: each carjack puppet links its shaders and uploads its textures and buffers (the game's `prepareRoot`) while it preloads, before it joins the pool. The first carjack used to do that inside one frame (0.6 to 1 s on HIGH, the stopped B1 jack too). |
| `vehicles/index.js` | Glue. A thrown body's ragdoll is in the pedestrian layer and collides with the city only, because it starts inside the car's door. `ragdollClear` adds cars once every segment is 0.3 m outside that car's box, so a car that rolls on, or rebounds off a wall into the body, shoves it instead of passing through it. `nearby()` offers rolling cars: upright, animated, empty (driver's door only, so a runner never boards a driverless car in the back) or with a lone driver. Within reach, the car's speed grows the reach. F picks enter, step out or jump out from the speed. The NPC driver's reaction is to floor it or coast on. A driver who floored it to shake off the runner keeps the foot down for 2 s more while traffic steers, then drives on fleeing (`vehicle:jack-shaken`; life.js calls `traffic.react('flee')`). One who rolled on is traffic's again at once. With ambient life off (a debug run) nothing else steps the car, so it keeps the reaction for 2 s, then pulls up, and the world keeps simulating until it stands. Driverless cars coast. The `cruise` test hook holds a car at a speed. `hud().transferring` is true while getting in or out still plays (the seat is claimed from the first step of an entry), for the hint bar. |
| `vehicles/interaction.js` | A moving claim coasts the car until the player is seated. `bail({ kind })` is shared by the step-out and the jump. A car left rolling with nobody aboard coasts on in gear and parks once it comes to rest, so a crashed car does not creep back over the body it threw. Anyone getting in takes it over again. |
| `systems/traffic/carjack.js` | `begin({ moving, limit })`: a moving carjack skips the stop wait and is ready at once. |
| `player.js` | Teleport with a velocity hands back running: low grip for 0.45 s, so momentum carries. |
| `combat/index.js` | `vehicle:bailed` uses the event's `damage` when it has one. |

Shift is also sprint. Shift+F asks for a passenger seat only where one is offered, at a stopped car. Otherwise it is a plain F, so a sprint after a rolling car gets in at the wheel.

Ragdolls run on HIGH, MEDIUM and LOW (`COMBAT_QUALITY[tier].ragdolls`). MINIMAL plays the canned fall slid along with the car's momentum.

## Verification

- `tests/moving-transfer.test.js` covers the thresholds and their derivation.
- `tests/moving-car-entry.test.js` covers the following, each with no pops (largest root step under 0.12 m):
  - the running entry at 10 km/h on all tiers, all models and seats, with legs striding at the car's speed;
  - the too-fast, timeout and blocked aborts, and a pole on the run-up line run round with the runner still boarding;
  - the step-out on every tier;
  - the 60 km/h dive with a ragdoll;
  - the running carjack at 8 km/h on HIGH (ragdoll) and MINIMAL (canned): the car waits for the jack, then is the attacker's to drive while the thrown driver still tumbles.
- `tests/life.test.js` covers the moving carjack rules; `tests/car-actions.test.js` covers the puppet pool's prepare step; `tests/vehicles.test.js` covers the driverless car coasting, then parking at rest.
- GameSystems tests: `anim-graph` (the runner root right after start), `vehicle-dynamics` (the running seat claim) and `hitreact` (knockdown with velocity).
- `scripts/b11-moving-car-smoke.mjs` plays the built game with real keys on every tier and writes chase-camera strips to `test-results/b11-moving-car/`. The GameSystems bump B11 needs (75c1b35) also brings W1's `weapon-pose` f4c0f0a: the layer stays busy until its stance weights settle. So each tier first draws and fires the pistol (1, three taps) and the carbine (2, held), holsters (3), and checks that the drawn, idle gun settles, with no console errors. `--ambient` runs it with ambient life on, as in play. The farm runs are below.

Farm run 8 (`node scripts/gpu-run.mjs --tier=HIGH -- npx vite build '&&' node scripts/b11-moving-car-smoke.mjs`, RTX 3080 Ti, seed 1704, `ambient=off`, `parking=off`) passed all 22 checks on all four tiers, with no page or console errors:

| Case | HIGH | MEDIUM | LOW | MINIMAL |
|---|---|---|---|---|
| Pistol, carbine, holster (weapon-pose f4c0f0a) | 3 shots, settled in 2.7 s; 6 shots, 1.0 s | 3, 1.6 s; 13, 1.2 s | 3, 1.7 s; 7, 1.8 s | 3, 1.5 s; 7, 1.8 s |
| Board a car rolling at 10 km/h | 9.9 km/h seated, all 9 markers | 9.7 km/h seated | 9.9 km/h seated | 9.9 km/h seated |
| Running carjack (car at 8.6 km/h) | F at 8.2 km/h; driver lands 2.7 m from the pull (ragdoll); drove off 6.6 → 17.0 km/h | F at 8.2; 2.7 m; 6.6 → 20.2 | F at 7.2; 2.7 m; 5.7 → 11.4 | F at 8.2; 1.5 m (canned fall); 6.7 → 19.6 |
| Step out | at 6.0 km/h; handed back at 1.64 m/s; the car rolls on at 5.7 | 5.5; 1.50; 5.2 | 6.0; 1.51; 5.7 | 5.2; 1.57; 4.9 |
| Jump out | at 61.9 km/h; 66 damage; ragdoll | 62.4; 68; ragdoll | 62.2; 68; ragdoll | 62.0; 67; canned fall |
| Too fast at 25 km/h | | prompt "enter — too fast"; F refused | | |
| NPC floors it | | "They floored it." at 26.5 km/h | | |

The weapons case runs first on each tier, because the GameSystems bump brings `weapon-pose` f4c0f0a. It draws the pistol (1) and fires three taps aimed, draws the carbine (2) and holds the trigger for 0.7 s aimed, holsters (3), and checks that the idle, drawn gun settles (`busy` clears). The 0.2 weapon code needs no change for it: OpenCity reads `busy` only to keep animating an idle body and to keep the loop awake while the stance settles.

The blind review of run 6's strips found the floored car frozen on screen while its label read 27 km/h. Two causes, both only with ambient life off (the smoke's debug mode):
- Once the jack aborted, nothing stepped the car: ambient cars do not count in `vehicles.active`, and traffic does not run. Now a car that got away keeps the world simulating until traffic drives it again or it stands. Run 8 measured the body moving.
- Its model still did not move. Life draws ambient cars, and with ambient life off it redrew them only when the observer moved. It now also redraws while vehicles are active.

Farm run 9 (MEDIUM, all seven checks, no errors) has both fixes. The floored car drove off from 16 to 48 km/h and shrank into the distance in the strip. The check now compares the model with the body: both moved 11.3 m in the second after the abort.

Farm run 11 (MEDIUM, last change) passed the floor-it case with ambient life off ("They floored it.", 39 km/h, 7.3 m moved in the next second). With `--ambient` it passed the floor-it and carjack cases as in play (traffic and pedestrians running). Without the 2 s hold, the traffic AI took the car back at the abort and braked to a stop about 10 m on, at the junction (run 10). With the hold, it pulled away from 16 to 42 km/h and moved 9.2 m in the next second. In the ambient carjack case the AI had stopped the NPC car for the junction before the runner arrived (0.2 km/h at F), so the stopped pull-out played, and the attacker sat and drove off.

Farm run 12 (MEDIUM, after rebasing onto `milestone/0.2` 855b981 with R5's build label) passed all seven checks with no errors.

The blind review (another agent, given only the run 6 strips) found no pops, physics explosions, T-poses or black frames, and no driverless car backing over a body. It could not judge foot slide, the hand on the handle or the swing-in from the strips (the car body hides the swing-in). Its other findings are under open items.

In the dive strips the driverless car runs on into the test wall and stops. On HIGH, MEDIUM and LOW the ragdoll comes to rest against or beside the stopped car and does not pass through it (`ragdollClear`). Farm run 5 failed the floor-it case because a street-parked car blocked the scenario's NPC car (see open items); `parking=off` fixed it. Farm run 7 failed twice on the test driver, not the game. The HIGH step-out overshot its target speed with a held key, so the speed setup now taps gas or brake in a closed loop. MINIMAL fired the carbine while the pose layer still held the holstering pistol, so the case now waits for the pose layer to hold the new weapon.

## Open items

- A driverless car has no engine braking. It coasts in gear until it stops or hits something, then parks, so after a step-out on a long straight it rolls a long way.
- A moving carjack pulls lone drivers only. A car with passengers has to stop first (the B1 carjack).
- The first carjack of a session still has a 0.17 to 0.38 s hitch on HIGH. The puppets now prepare their shaders and uploads while they preload, so what is left is dressing the puppet in the victim's look (C12) when the jack takes it.
- MINIMAL's canned fall has no collision. It slides with the car's momentum and can overlap a car that it slides into.
- After a dive, the body can come to rest against the stopped car. The kinematic get-up then plays in place, and a knee or hand can touch the wheel (HIGH dive strip, around 4.3 s).
- After a step-out, the driver's door stays open while the car rolls on, until it parks.
- In the running pull-out the victim puppet is thrown past the attacker, who already leans into the door. Their silhouettes cross briefly at the door (blind review; LOW carjack frame 4 shows it most clearly), and nothing stops the two animated bodies overlapping. The fix is in the jack clip's throw path (`vehicle_jack_running` in GameSystems `vehicle-actions.js`).
- The chase camera turns sharply after the carjack seat-in (about 90°), after the dive get-up (about 180°) (blind review) and after a step-out (from the side view to behind the player).
- The ragdoll get-up's first crouch frames float a little above the body's blob shadow on HIGH, MEDIUM and LOW (blind review).
- MINIMAL's canned dive fall carries little of the car's momentum: about 1.8 m in its first 0.45 s at 18 m/s, against several metres for the ragdoll (blind review).
- After its 2 s of full throttle, a driver who floored it drives as fleeing traffic (`traffic.react('flee')`: a faster pace and a new route). It still stops for a red light ahead, so on a short block it can pull up soon after getting away.
- With ambient life on, a slow NPC car may stop for a junction or a light before the runner reaches it. F then plays the stopped (B1) pull-out (farm run 11).
- The scenario fixture `lifeTest.traffic()` (used by `run('carjack')`) spawns its NPC car without the kerb-lane shift that ambient traffic takes past street-parked cars. A parked car that appears ahead of it stops it dead. The B11 smoke passes `?parking=off`. T2 knows, and the fix is to apply the lane's kerb shift in the fixture.
- Timing under heavy GPU load: below about 20 fps the run-up can run out of sprint stamina before it reaches the door (the stamina and physics clocks drift apart). This was seen once on the shared GPU and reported to P1. Farm runs 5 to 9 did not show it.
