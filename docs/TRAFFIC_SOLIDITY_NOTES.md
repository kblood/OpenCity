# Traffic cars are solid, and every moving car shows its driver

## Pass-through (the player drove straight through most cars)

**Root cause.** The traffic system gives a real physics body to at most 5 (HIGH), 3 (MEDIUM), 2 (LOW) or 0 (MINIMAL) cars within
60 m of the player. Every other traffic car is a *rail car*: a pose along its lane with no collider at all. The player's car drove
through them. Parked cars were never affected (they own minimal/low bodies) and neither were the few bodied traffic cars.

**Fix.** `src/game/vehicles/traffic-proxy.js` gives each rail car within `PROXY_RANGE` (75 m, `src/systems/traffic/model.js`) a
kinematic box collider on the vehicle layer. It costs one box per nearby car, is eased to the car's pose every physics step
(the traffic list only refreshes at the tier rate) and is removed as soon as the car gets a real body (`attach` releases it first),
leaves range (with 14 m hysteresis) or is removed. A rail car the player hits is held for 2.4 s like any collision, so its stand-in
does not keep shoving the player's car down the lane. Works on Jolt and cannon on every tier. `?trafficProxies=off` restores the
old behaviour for before/after runs.

**Proof.** `scripts/passthrough-smoke.mjs` drives with real keys (F to enter, W/A/S/D) into each target at ~30 and ~60 km/h on every
tier and judges the overlap of the two car footprints from the cars' live physics state (the traffic list's pose lags a bodied car).
* before (`--proxies=off`, MEDIUM, Jolt, 60 km/h): 4 of 10 trials passed through a rail car.
* after (`--proxies=on`, all tiers, Jolt): 40 trials, 32 solid (overlap <= 0.41 m), 0 pass-through, 8 inconclusive (run-up off the map or timeout).
* `tests/traffic-proxy.test.js`: oncoming car, stopped car and slow truck at 60 km/h, Jolt and cannon, plus the lifecycle.

Dynamic-vs-dynamic (a bodied traffic car hit by the player) is solid too: a node run of two real vehicle-dynamics cars on Jolt
shows <= 0.46 m transient overlap into a stopped car at 60 km/h. A violent head-on (closing ~90 km/h) rides the noses up and can
overlap in plan for a moment, then separates.

**Late proxies.** The traffic scheduler asks for proxies at its own rate (10 to 20 Hz) and a car can enter reach between two updates, so
the proxy set also runs a physics-rate sweep (every 12 steps) over rail cars within `PROXY_RANGE - 15` (60 m) of the player. A refused body
attach hands the car its proxy back. The proxy box runs from the ground to the roof (a ramp-free face), not from the sills.

## Struck cars flip, the rammer rides over (side impacts)

**Root cause.** The chassis collider is two boxes: a short belly and an upper box that starts at `chassisClearance` = 55 % of the
height. A side impact is a hit by the other car's upper box on the upper box, above the centre of mass, with only the short belly under
it. In a plan-view overlap test the 45 km/h T-bone rolls the struck car onto its roof (upright -1.00, 1.6 m) or lifts the rammer 0.5 m
on every road model and tier (Jolt, vehicle-dynamics directly). Rear-end and oncoming hits barely show it.

**Fix.** `src/game/vehicles/collider-tuning.js` lowers the clearance to 24 % through the per-car `tuning` of `dynamics.add` (the vendor
definitions are untouched; the box truck ships 20 %). Upright >= 0.99 and lift <= 0.06 m on Jolt (`tests/collider-tuning.test.js`).

**Cannon.** The clearance fix is not enough there: a T-bone at 58 km/h or more still rolls a light coupe onto its roof and lifts the
rammer. It is a contact-solver roll spike (the centre of mass, belly length, inertia, friction and solver iterations were tried and do
nothing), so `configureCannon` in `src/game/physics.js` caps the roll and pitch rate of every vehicle body at 2 rad/s after each step.
Yaw and spin about the vertical axis are free. `tests/collider-tuning.test.js` T-bones vireo_coupe, mote_hatch and halden_suv at 45 and
60 km/h on both backends (upright > 0.9, lift < 0.3 m); the 60 km/h cannon coupe fails with the cap removed.

## Head-on ride-over on Jolt (A1b)

**Symptom.** A 60 km/h ram into an oncoming or police car on Jolt went past the pass-through limit in about 2 of 20 browser trials
(HIGH police: depth 1.36 m, rammer lifted 0.64 m; LOW moving: depth 1.70 m, lift 1.57 m, upright 0.62).

**Root cause: the pair of chassis boxes pivots into a wedge.** The traces of both failures show the same thing. The cars meet at
d ~ 0.1 m (no tunnelling), the player's speed drops from 16.7 to about 7 m/s, and then the player keeps full throttle (the smoke holds W,
as a player does) and pushes the struck car down the lane while the plan overlap keeps growing by 1 to 2 m/s for about half a second,
with the rammer rising. The chassis collider is a box whose front face meets the other car's well above both centres of mass (Aster: the
contact centroid is at about 0.98 m, the centre of mass at 0.66 m). The contact pitches both noses up, the two bodies rotate as one rigid
wedge (one nose climbs, the other dives; the node probe shows both at -0.45 rad of world pitch), and the closing speed that the contact
should stop is spent sliding up the wedge. The other suspects were checked and ruled out:
* (a) Body attach/proxy swap: in the 1.70 m trace the target had held its `low` body since before contact and the overlap grew from 0
  (no deep first frame). `life.js` already spawns an attached body at the stand-in's pose. No new trial with a proxy → body switch during
  the approach went past 0.26 m.
* (b) CCD: the step is a fixed 1/120 s, so an 80 km/h closing speed moves 0.19 m per step against a 4.5 m chassis. Contact is caught at
  ~0.1 m every time. LinearCast would not change this.
* (c) Substeps: the step is fixed (1/120 s, at most 8 per frame). A frame spike slows the game; it never enlarges a step.
* (d) Ride-up from chassis shape: yes, this is the cause (above).

**Fix (GameSystems `feature/vehicle-crash-tilt`, `extensions/vehicle-dynamics/index.js`, fast-forwarded into `main`).** While a body
touches another vehicle body (one that vehicle-dynamics owns, or any body whose `userData.vehicleId` is set, such as a traffic proxy) and
for 0.25 s after, its spin about any axis except its own up axis is limited to 1 rad/s (`crashTiltRate`, `crashTiltHoldS`). Yaw (spin-outs)
is untouched. A car in the air, on a ramp, against a wall or rolling on its own is never limited. This works for any vehicle model on both
backends. `crashTiltRate: null` turns it off, and so does `?crashTilt=off` in OpenCity.
* Node probe (two real vehicle-dynamics cars, Jolt, HIGH world, vendor 55 % clearance, 60 km/h head-on): depth 1.23 → 0.13 m, lift
  0.65 → 0.03 m. With the game's 24 % clearance and full throttle: lift 0.32 → 0.03 m. Cannon, T-bones, rear-ends and 30 to 90 km/h
  are unchanged or better.
* GameSystems `webxr-demo/tests/vehicle-dynamics-crash-tilt.test.js` (5 tests, fake physics): vehicle contact limits tilt and keeps yaw,
  a proxy-tagged body counts, ground, wall and no contact never limit, the hold releases, and null or a custom rate work. The 40
  vehicle-dynamics tests still pass.
* OpenCity `tests/head-on-ride-over.test.js`: a full-throttle Aster into an oncoming Vireo and Halden at 60 and 90 km/h, Jolt and
  cannon. Without the guard 3 of the 8 fail (a car rises 0.30, 0.33 and 0.18 m).

**Browser matrix (guard on, Jolt, hardware GPU, real F/W/A/S/D keys, `passthrough-smoke --probe`, vendor checked before and after each run).**
Every trial is a head-on run into moving and police targets. It is a nose-to-tail run into stopped targets.

| tier | moving 30 | moving 60 | police 30 | police 60 | stopped 30 | stopped 60 |
|---|---|---|---|---|---|---|
| LOW (4 per cell) | 4 solid | 2 solid, 2 timeout | 4 solid | 4 solid | 4 solid | 4 solid |
| HIGH (4 per cell, police 8) | 4 solid | 4 solid | 4 solid, 4 timeout | 6 solid, 2 timeout/lost | 4 solid | 3 solid, 1 weak |
| MEDIUM (1) | solid | solid | solid | timeout | solid | solid |
| MINIMAL (1) | solid | no target | solid | timeout | solid | solid |
| from rest, LOW (1) | solid | solid | solid | solid | solid | solid |
| from rest, HIGH (1) | solid | solid | timeout | timeout | solid | solid |

80 trials: 66 solid, **0 pass-through, 0 ride-over, 0 flips**, 14 inconclusive (a chase target out of reach or another car in the
way, one cell with no 60 km/h target, one weak contact). Worst overlap 0.54 m (the 6 t truck at LOW), worst lift 0.03 m, upright 1.00.
`--fromrest` drives from a standstill with W, 34 or 70 m away, and reaches 8.4 and 16.7 m/s before impact. The chase-camera frames
taken 120 ms after each impact (`test-results/a1b/*/impact-*.png`) show the player's car level and nose to nose with, or behind, the car
it hit. Nothing climbs or sinks.

Before/after in the browser: a LOW run that by accident had no guard (another lane's sync had reverted the vendor) was solid as well
(23 of 24), but lifted a car 0.39 m. With the guard the same cells lift it 0.03 m. A HIGH `?crashTilt=off` run (8 trials) did not hit the
1-in-10 failure either. The browser rate of the original failure is too low to show in a few dozen trials. The evidence for the cause is
the two failure traces, the node probe, the lift measured in the browser and the test above.

Harness changes: `--fromrest`, `--crashtilt=off`, an impact frame per trial, and the run takes the pointer lock back first (a lost lock
paused the game and made every HIGH police trial of the first run time out).

A1b verification: `npm test` 583/583, `npm run build` ok, and the 300 s MEDIUM city loop at seed 1704 passes (frame p95 16.8 ms).

## Verification (final tree, hardware GPU RTX 3080 Ti, real keyboard input)

`npm test` 570/570, `npm run build` ok, `vehicle-crash-smoke` (side, head-on, traffic, pursuit, bump) all PASS, `player-crash-smoke` on
Jolt and cannon exit 0 (parked, wall, traffic and truck at 40/70 km/h: no lift, 3.2 to 5.7 m separation; reverse works), the 300 s MEDIUM
city loop at seed 1704 passes every hard and soft rule, and `traffic-occupants-smoke` reports 0 cars without a visible driver over
164 (MEDIUM), 206 (HIGH), 55 (LOW) and 68 (MINIMAL) in-view samples.

`passthrough-smoke` (parked, moving, stopped, police and truck targets at 30 and 60 km/h, all four tiers, one trial per cell, a
cell is retried up to 3 times when it never touched the target or touched it below 60 % of the run speed):

| backend | trials | solid | pass-through / ride-over | inconclusive |
|---|---|---|---|---|
| Jolt | 40 | 34 | 2 (head-on, see limits) | 4 (2 chase timeouts, 2 grazes) |
| cannon | 40 | 30 | 0 | 10 (6 chase timeouts, 4 grazes) |
| cannon, truck only, 2 trials per cell | 16 | 14 | 0 | 2 (grazes) |
| cannon, side impacts (vireo_coupe, mote_hatch at 30 and 60), all tiers | 16 | 16 | 0 | 0 |

`--targets=side` runs the T-bone on the open plaza from a 20 m run-up and reboots the page for every trial (the plaza is small, so the
wrecks and the damaged player car of one trial would skew the next). `--targets=tolvan` does the same for the truck fixture. Two
harness bugs had inflated the earlier results and are fixed: the player's own car could be picked as the "parked" target, and a second
truck fixture spawned inside the first one's wreck.

**Limits, stated plainly.**
* ~~A head-on ram into an oncoming car at 60 km/h went past the limit in 2 of ~20 Jolt trials.~~ Fixed by the A1b tilt guard (see
  "Head-on ride-over on Jolt"): 0 of 80 browser trials since.
* A "chase" target (police, moving traffic) sometimes drives out of reach and the trial times out; these cells are inconclusive, not solid.
* The cannon truck fixture at LOW and MINIMAL reports a first-contact speed of 1.6 to 3.1 m/s although the HUD shows a 44 km/h impact and the
  overlap is -0.07 m; the sampler's contact event fires early there. Counted inconclusive.
* The run-up is a launch at 95 % of the target speed 20 to 62 m away. `--fromrest` (A1b) drives from a standstill instead.
* The coordinator's reports of a sunk parked target on cannon and of a ride-over on LOW and MINIMAL could not be reproduced after the
  fixes (the parked target settles at y = 0 on both backends; LOW and MINIMAL coupes and hatches at 30 and 60 km/h are solid on cannon).
* Screenshots: the proxy drivers of far cars (a skin-coloured head, dark hair cap, grey torso) are in the right seat but read poorly
  against the Aster's tan seats; at 35 m only a few pixels of them show. One MEDIUM chase frame (hop 3) shows an unexplained dark slab
  beside a distant car; not investigated.

## Cars with no visible driver

**Root cause.** The far vehicle LODs bake their windows as opaque dark panes (`Glass_Dark`, or the shared `LOD_Atlas` on `Glass_*`
nodes). The seated driver (a box proxy beyond the pose distance) was drawn, but behind opaque glass. With `?farGlass=off`, 4 of 135
in-view samples had every ray to the seat stopped by far-LOD glass. Seats are otherwise always filled: `life-view` draws a posed
driver or an instanced proxy for every moving car, and `occupancy` records what was shown.

**Fix.** `visuals.js` swaps opaque `Glass_*` meshes of a loaded model for one shared dark see-through pane (`Glass_Far`), and
the proxy heads get a dark hair cap so they read against pale seats. `scripts/traffic-occupants-smoke.mjs` hops the car around the
city, and on every sample checks each moving traffic car in view: seats drawn, a ray to the head not blocked by opaque glass, and
a car whose model is still loading must be loaded by the end of its hop. 0 failures over ~350 samples on all four tiers.
