# B3 melee

OpenCity starts with fists selected. Left-click to jab, then press again during recovery to chain a cross and hook. Hold right mouse to block and face a nearby opponent. Press period while blocking to cycle targets. N kicks, comma sidesteps, I strikes with the selected firearm, and C attempts a takedown within reach of a downed opponent. The sidestep takes A/D direction when held. The player's physical capsule moves through the existing character controller. Slots 1 and 2 hold firearms and slot 3 selects fists. The weapon wheel cycles through owned slots.

GameSystems `feature/opencity-melee` started at anim-graph `e0baa39` and merges the approved joint limits from `feature/anim-limits` at `d37f851`. The branch adds original wrist, ankle and body keys. It uses anim-graph's public keyed baking, masked blend and joint-limit APIs. BladeArena contributed the timing and AI design patterns of telegraph, contact, recovery, spacing, delayed reads and attack turns. The animation and intent code in this branch are original.

The timeline opens and closes contact at 180 Hz. The combat controller clamps an outer frame to 100 ms and accepts one resolved contact per swing. The host checks a reach and facing volume with a line-of-sight ray to the body, or tests the swing against the nearest surface. The same guard cone, stamina costs and dodge window apply to NPCs and players. Close-range targets survive slot reuse checks by actor generation. Stamina regenerates after 420 ms. Selecting another weapon clears the swing and cancels the old magazine reload without dispensing ammunition. Reloading suppresses firearm strikes until the magazine is seated.

| Tier | Simultaneous NPC fighters | Pose sampling cap |
|---|---:|---:|
| HIGH | 4 | 90 Hz |
| MEDIUM | 3 | 60 Hz |
| LOW | 2 | 45 Hz |
| MINIMAL | 1 | 30 Hz |

The controller sleeps with an empty fighter set and zero active player actions or stamina debt. Nearby actors use a side-step or back-step, guard, strike and recovery intents. Regulars fight, shoppers cower, and the other civilians flee. Hitreact supplies short reactions and recoverable knockdowns, including a kinematic fall on every tier. The assault report uses the existing witness and wanted system, with a ten-second repeat-contact debounce per victim. Officers responding at one star after a melee assault can strike a resisting player or arrest a player who yields. The B2 mixer routes body, guard and surface contacts. Recent punch victims get priority when the player presses U to demand a wallet.

## Verification

Run the GameSystems tests with `node --test tests/melee.test.js` from the melee worktree. Run `node scripts/b3-melee-smoke.mjs` from OpenCity after a production build. It takes the shared build lock, defaults to port 5597, and drives the real game with pointer-captured keyboard and mouse input. `OPENCITY_SMOKE_BUILD` selects a build other than `dist`. The saved report records the renderer, checks and browser errors.

The browser starts from the default MEDIUM tier on seed 1704, stages target positions and archetypes, then drives the game through its ordinary controls. Captures and the report go to `test-results/b3-melee/`.

The joint-limited production build passed. The GameSystems suite passed all five tests for hit windows, one contact per swing, frame clamping, 30/60/90 Hz parity, stamina, guard break, dodge timing, target cycling and reaction recovery. Sampling all seven timed moves on the CharacterCreator rig at each tier produced 28 finite poses. The OpenCity unit run passed.

The hardware run used Chrome with ANGLE Direct3D 11 on an NVIDIA GeForce RTX 3080 Ti. It landed a jab and captured the guard on all four tiers. The civilian boxing check recorded a blocked strike and a sidestep that avoided a telegraphed attack, then a knockdown, takedown and get-up. After punching a shopper the player used U, got the hands-up response and collected a $61 wallet. The Kestrel switch cancelled a punch, the firearm strike did not consume a round, and the reload transferred one round from reserve.

In the ambient-on arrest check the victim report added 22 heat, the dispatched patrol deployed an officer on foot, and the player paid $150 bail at one star. A separate check placed an officer nearby after the same witness-driven heat transition. The officer landed a melee hit on the resisting player before the arrest.

I inspected rear and side captures across the tiers, the fight and recovery sequence, the surrender, the firearm wind-up and both arrests. The side view shows the player's fists held up with the elbows closer to the torso. The knocked-down civilian settles on one knee and pushes back up. The arrest overlay darkens the scene with the officer beside the player. The first joint-limited captures exposed the duplicate performance shortcut and an elevated cower pose during flinch. The control change reserves P for the existing overlay and grounds the cower pose while hitreact is active.

The hardware combat smoke passed seven checks with zero console, page or asset errors. It verified firearm hit reactions, reload and ammunition pickup, the Tern fire selector on each tier, a fuel leak, an engine explosion and hospital recovery, and a vehicle-induced ragdoll. The detailed output is in `test-results/b3-melee/combat/report.json`.

The hardware crime smoke passed carjacking, mugging, pursuit, physical PIT contact on retry, parked theft, the tyre-stop foot chase, and both suspect-killed cases. The final parked-car refill case received a replacement-car event and then timed out waiting for nine eligible kerb targets. The quick-load half of that refill case remained untested in the combined run. The report recorded zero browser errors and zero initial player heat. The parking failure is in `test-results/b3-melee/crime/report.json`.

The refill code selects from all free kerb slots. The target query has counted only cars in loaded tiles since the C2 streaming change in `158f082`. A refill outside the loaded set could explain the replacement event with a low eligible count. The smoke report leaves the replacement tile's residency unverified.

The 300-second MEDIUM city loop at seed 1704 passed on the hardware GPU. It recorded 306.6 seconds of simulation, 17.6 ms p95, zero hard anomalies and zero dropped telemetry events or browser errors. Four stuck episodes and two prolonged wander states stayed below the soft thresholds. The run logged one parked refill. See [the city-loop summary](../test-results/city-loop/2026-12-03T18-48-18.564Z/summary.json).

The final control run verified period target switching with two civilians and comma sidestep without opening the performance overlay. It checked the takedown's damage and the civilian's return to standing. Its natural arrest variation deployed an officer about 20 m away, exposing the 16 m civilian engagement cutoff applied to police. The follow-up gives responding officers a 38 m approach range and a choice of headings around short obstructions.

The arrest rerun passed all three checks with zero browser errors. The dispatched officer arrested the player after a witness report, a close officer hit the resisting player before arrest, and an officer staged 18 m away closed to arrest distance. The follow-up production build passed. See [the arrest rerun](../test-results/b3-melee/arrests/report.json).

The [MEDIUM side guard](../test-results/b3-melee/guard-side-medium.png) shows the fists covering the face and the shopper crouching with their feet on the pavement. The [takedown contact](../test-results/b3-melee/takedown.png) shows the attacker crouching over the downed civilian, with some overlap between their models at contact. The [recovery capture](../test-results/b3-melee/get-up.png) shows the civilian partway back up. The [long-approach arrest](../test-results/b3-melee/arrests/police-approach-arrest.png) shows the officer beside the player under the bail overlay.

## Implementation commits

- OpenCity `c6b367f`, `b546d5f`, `8c02ac8`, `b42060b`, `90b3bea`, `c173c79`, `62b9825`, `8947a18`, `d377092`.
- GameSystems `feature/opencity-melee` worktree `../temp/gs-melee` with `542f573`, `7ace148`, `760569d`, `5334c2d`, `f910d34`, `05748b7`, joint-limit merge `f6f2906`, and `552c91f`.

## B3b melee polish

The original side guard capture shows the player in orange with both fists raised. The teal shopper is cowering after the punch. The shopper now bends their knees and shields their face. The civilian boxing fixture uses a regular who fights back, so it can show the opponent's stance between attacks. [Original MEDIUM guard](../test-results/b3-melee/guard-side-medium.png) · [B3b MEDIUM guard](../test-results/b3b-melee/fight/guard-side-medium.png)

The ready and block poses use slightly bent knees, staggered feet, a slight forward lean and hands near the chin. A stationary fighter uses the authored leg stance, and a moving fighter blends it into locomotion. The player holds a ready stance briefly after unarmed attacks and after releasing block. The punches use different shoulder turns and retain the other hand as cover. The kick and sidestep keep a support leg, and the pistol-whip uses a close, bent-arm swing. Melee knockdowns and get-ups share the keyed pose layer between the player and pedestrians. Each tier retains its pose sampling rate. Every sampled combat pose applies the full joint-limit profile and checks boot clearance after blending.

A takedown uses a downed opponent as its anchor. The player's physical capsule eases toward a point 1.11 m from the victim, and the player turns toward the victim during wind-up. The path checks the city and vehicle surfaces, requires walkable ground at the anchor, and checks planar body clearance before contact. The striking arm extends through that clearance. The contact window, damage and stamina cost are unchanged.

The parked-car failure came from counting the currently loaded theft targets against a citywide refill cap. The refill now counts eligible cars in the original kerb pool across loaded and unloaded tiles. The nearby theft query still checks tile residency. District cars have their own slots. The smoke checks the population and then saves the kerb set, steals and refills again, and quick-loads to compare the original IDs.

The OpenCity test suite passed 558 tests. The GameSystems melee timeline suite passed five tests. The two character shapes were sampled across every move and tier, including both sidestep directions. The tests found zero joint-limit or sole-clearance violations. The slow-frame check verifies that the ready pose starts when recovery completes, even when the swing consumes several long frames.

The hardware capture run recorded four successful takedowns on an NVIDIA GeForce RTX 3080 Ti using ANGLE Direct3D 11. The actors began 0.78 m apart and were 1.109 to 1.110 m apart at the captured contact pose. The attack removes 16 health. I inspected the side and three-quarter views for body clearance. The attacker keeps the front boot down and reaches toward the kneeling opponent while their trunks and legs have visible space between them. The get-up transfers weight to the front boot before the rear knee rises. The front pair view has normal camera occlusion. The isolated front views of the opponent and get-up temporarily hide the foreground player model. The same live animation sample supplies the three views.

The guard side view makes the stagger and knee bend clearest. The free hand stays up through the jab, cross and hook. The cross turns farther through the torso, and the hook keeps a visibly bent elbow from the front and three-quarter views. The kick keeps its supporting boot down with a modest backward lean. The sidestep lifts one boot and keeps the fists up. The pistol is visible in the striking hand through the whip. The side block capture shows the regular's strike arriving in front of the player's raised forearms.

I reviewed 144 before and 144 after screenshots across the four tiers. The comparison sheets include front, side and three-quarter views for each pose. The MEDIUM and MINIMAL baseline retakes cap long animation frame intervals at 50 ms so a slow frame cannot skip the combo input window. The after captures and gameplay smoke use the normal clock. [MEDIUM](../test-results/b3b-melee/medium-review.png) · [HIGH](../test-results/b3b-melee/high-review.png) · [LOW](../test-results/b3b-melee/low-review.png) · [MINIMAL](../test-results/b3b-melee/minimal-review.png)

## B3b verification

The coordinator's three problems, in order: the guard is now a boxing stance (side view above), the takedown keeps the two bodies about 1.11 m apart with visible space between them, and the parked-car refill had a real counting bug rather than a wrong fixture, fixed in `51fc0f8`.

Final hardware verification, on the RTX 3080 Ti with ANGLE Direct3D 11, after the last source change:

- `npm test`: 563 tests passed.
- `npm run build`: passed (the sync step reported zero differences across 20 extensions).
- Crime smoke: passed fully. The refill case stole `aster-3`, `aster-17` brought the pool back to nine, and the second theft and quick-load restored the saved kerb set of 14 cars (the restored car and the removed replacement differ per run, for example `aster-5` and `aster-18`). In that run the PIT contact was only 7.7 km/h and left no dents, which the check accepts; an earlier run of the same smoke showed dents on both cars. [Crime smoke report](../test-results/b3b-melee/crime/report.json)
- Combat smoke: passed seven checks. [Combat smoke report](../test-results/b3b-melee/combat/report.json)
- Melee player check (`scripts/b3-melee-smoke.mjs`): passed all nine checks with real mouse and keyboard input. [Fight report](../test-results/b3b-melee/fight/report.json)
- 300 s MEDIUM city loop at seed 1704: passed. It ran 307.5 s, p95 16.8 ms, zero hard anomalies, eight stuck episodes and two long states under the soft limits, one flipped car, and one parked-car refill. [City loop summary](../test-results/city-loop/2026-12-03T21-54-31.932Z/summary.json)

### Flaky smoke fixtures found on the way

Two smoke checks failed intermittently while the machine was shared with other lanes. Neither was a game regression, and both fixtures are now deterministic:

- **Combat smoke pistol shot.** The staged target was a person from `meleeTargets`, whose archetype depends on how often the slot was recycled. When it came out as a regular, the regular walked up and punched the player for aiming a gun at them, and the shot never landed on the target (or hit another pedestrian). The smoke now stages a student with `moneyFixture.person` and waits for a clear line before firing.
- **Sidestep in the civilian boxing check.** The regular's jab opens contact 145 ms after its swing event and the sidestep evades from 35 ms. A key press from the test process takes longer than that on a loaded GPU host, so the punch landed and the player was stunned again by the next one. The key is now dispatched inside the page on the swing event, the test waits until the player is standing, and it hits the regular again if the 13 s fight window ran out.

One existing behaviour is left alone: a regular that jabs every 0.8 to 1.2 s can keep a player who has already taken two hits destabilised, so a missed first sidestep tends to cascade. A grace period after a hit is a balance decision, not a polish one.

The smokes need the shared build lock like every other lane. During this pass another lane's long batch held it for more than an hour, so the runs queued behind it.

### B3b commits

- OpenCity `51fc0f8` (kerb refill count), `979a799` (takedown anchor, grounded poses), `a00974e`, `14920d6`, `40fa1b9`, `c38f9df`, `b4e54f3`, `f111e90` (capture and ready-stance fixtures), `c0216af`, `4636e47` (deterministic player checks).
- GameSystems `feature/opencity-melee` worktree `../temp/gs-melee` with `ac7f82a` (grounded stances and reactions), `994b986` (takedown contact height) and `ecf7d1d` (face-shielding civilian reactions).
