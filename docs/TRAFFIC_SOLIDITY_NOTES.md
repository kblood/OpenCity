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

**Fix.** `src/game/vehicles/collider-tuning.js` lowers the clearance to 27 % through the per-car `tuning` of `dynamics.add` (the vendor
definitions are untouched; the box truck ships 20 %). Upright >= 0.97 and lift <= 0.11 m in every case (`tests/collider-tuning.test.js`).
Cannon still rolls a T-boned car (its contact solver differs); that backend is the fallback.

## Cars with no visible driver

**Root cause.** The far vehicle LODs bake their windows as opaque dark panes (`Glass_Dark`, or the shared `LOD_Atlas` on `Glass_*`
nodes). The seated driver (a box proxy beyond the pose distance) was drawn, but behind opaque glass. With `?farGlass=off`, 4 of 135
in-view samples had every ray to the seat stopped by far-LOD glass. Seats are otherwise always filled: `life-view` draws a posed
driver or an instanced proxy for every moving car, and `occupancy` records what was shown.

**Fix.** `visuals.js` swaps opaque `Glass_*` meshes of a loaded model for one shared dark see-through pane (`Glass_Far`), and
the proxy heads get a dark hair cap so they read against pale seats. `scripts/traffic-occupants-smoke.mjs` hops the car around the
city, and on every sample checks each moving traffic car in view: seats drawn, a ray to the head not blocked by opaque glass, and
a car whose model is still loading must be loaded by the end of its hop. 0 failures over ~350 samples on all four tiers.
