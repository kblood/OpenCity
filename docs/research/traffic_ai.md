# Traffic AI and traffic control for OpenCity

Scope: the planned `traffic` extension. It sits on the existing lane graph (`src/game/city/lane-graph.js`) and drives cars through the vehicle core and `vehicle-dynamics` (`temp/gs-vehicle-dynamics/docs/vehicle_dynamics.md`). Cars are kinematic on rails by default and become physics bodies only near the player.

## 1. Current starting point

- `createLaneGraph` makes one directed lane per direction between grid neighbours, with `speedLimit` 13.9 m/s on the arterial and 8.3 m/s elsewhere.
- Connectors are generated per intersection for every incoming/outgoing pair, except U-turns, with `turn` (straight/left/right) and a polyline `path`.
- Missing for traffic: connector conflict sets, signal groups, per-lane arc-length tables, lane neighbours for MOBIL, and parking slots. Add these as a derived `traffic` index, not by changing the generator's output shape.

## 2. Comparison of models

| Topic | Option | Cost per car per tick | Strength | Weakness | Pick |
|---|---|---|---|---|---|
| Car following | IDM (Treiber/Kesting) | O(1) with leader gap | Smooth, collision-free, six interpretable params | Needs leader lookup | **Yes** |
| | Krauss (SUMO default) | O(1) | Collision-free by safe-speed construction | Needs tau > step, tuning pitfalls ([SUMO safety](https://sumo.dlr.de/docs/Simulation/Safety.html)) | Fallback |
| | Gipps | O(1) | Classic safe-speed model | Not web-verified here | No |
| Lane change | MOBIL ([Kesting/Treiber/Helbing](https://ideas.repec.org/h/spr/sprchp/978-3-540-77074-9_19.html)) | ~3 IDM evals per candidate | Safety + incentive + politeness p; general over car-following models | Only as good as the car-following model | **Yes** (HIGH/MEDIUM only) |
| Intersection | Fixed-time signals | O(1) per intersection | Cheap, deterministic | No adaptation | **Yes** |
| | Stop sign, first-come-first-served | O(queue) | Simple; [CS1 uses FCFS](https://gamedeveloper.com/design/how-traffic-works-in-cities-skylines) | Deadlock-prone without tie-break | **Yes** |
| | Reservation (AIM, [Dresner/Stone](https://cs.utexas.edu/~aim/papers/JAIR08-dresner.pdf)) | O(slots) | Very low delay in simulation | Overkill; needs global booking; their gains are simulated | Not for v1 |
| Path tracking (physics) | Pure pursuit | O(1) | Simple, robust, speed-scaled lookahead | Cuts corners at low speed | **Yes** |
| | Stanley ([Hoffmann/Thrun](https://pages.cs.wisc.edu/~dyer/cs540/handouts/thrun.stanley05.pdf)) | O(1) | Corrects cross-track and heading directly | Aggressive at low speed if tuned high | Second choice |
| Path tracking (kinematic) | Arc-length `s` on polyline | O(1) | No controller; exact on rails | No physics response | **Yes** |

Notes from sources:
- Pure pursuit uses only cross-track error, while Stanley also uses heading error ([review, arXiv 2204.07319](https://arxiv.org/pdf/2204.07319)).
- IDM parameters: v0 (desired speed), T (time gap), s0 (minimum gap), a and b (accel and decel), delta = 4 ([IDM review, arXiv 2506.05909](https://arxiv.org/pdf/2506.05909)). Typical values: a = 1 m/s², b = 1.5 m/s², T = 1 s, s0 = 2 m ([arXiv 2607.27371](https://arxiv.org/pdf/2607.27371)).
- SUMO collision check flags gaps below minGap (default 2.5 m) ([SUMO safety](https://sumo.dlr.de/docs/Simulation/Safety.html)). Use the same idea for debug assertions.

GDC and GTA: my search did not find a GDC talk on GTA or Watch Dogs traffic. A Siemens-hosted page claiming GTA uses node pathfinding looked like filler and is not cited. Treat GTA internals as unknown. The best-sourced industry data is Cities: Skylines ([CS1 deep dive](https://gamedeveloper.com/design/how-traffic-works-in-cities-skylines), [CS2 traffic AI](https://paradoxinteractive.com/games/cities-skylines-ii/features/traffic-ai)): CS2 routes by cost and spreads cars over lanes. CityFlow and open-source games were not verified in this pass.

## 3. Data structures (SoA, fixed capacity 320)

```
Lane:       id, length, polyline + cumulative arc table, speedLimit,
            left/right neighbour lane ids (or -1), connectorIds[], parkSlots[]
Connector:  id, fromLane, toLane, length, signalGroup, conflicts: Uint16Array
Intersection: id, mode ('signal'|'stop'), phases: [{groupMask, duration}], phaseIdx, timer
Car (typed arrays): lane Int32, s Float32, v Float32, lateral Float32,
            tier Uint8, bodyHandle Int32 (-1 = abstract), driverIdx,
            route Int32 ring, leaderIdx Int32, stuckTimer Float32
Driver (per car, SoA): v0, T, s0, a, b, politeness, aggression, wantedRole
```

Conflict sets: precompute pairs of connectors whose polylines intersect (segment test on the 2–3 point paths). Store as bitsets per intersection. This is the only O(n²) step and it runs once at load.

## 4. Update loop

- Simulation tick at a tier-dependent rate (below). Between ticks, the abstract car moves by `s += v·dt` and its pose comes from the lane arc table.
- Per tick: (1) build a leader index per lane by sorting by `s`; (2) IDM acceleration for each car from its leader; (3) MOBIL candidates only when a car is near a lane end or blocked; (4) intersection logic (signal phase, stop/yield gates); (5) integrate; (6) resolve handoffs.
- Physics cars: the car's IDM target speed goes to a PI throttle/brake controller, and pure pursuit gives steer. Output goes to `core.setControls(id, {throttle, brake, steer, gear, handbrake})`, and `drive.updateLOD(observer)` runs each frame as the vehicle-dynamics doc says.

## 5. Per-tier LOD and budgets

Budgets are estimates for planning, to be verified by profiling. Physics cost is separate from traffic AI cost.

| Tier | Physics cars (cap) | Traffic AI rate | Lane changes | Traffic AI budget (ms/frame) | Notes |
|---|---|---|---|---|---|
| HIGH | 8 within 60 m, full dynamics | 20 Hz | Yes, MOBIL | ≤ 0.8 | Honk, swerve, road rage active |
| MEDIUM | 4 within 40 m, simplified | 10 Hz | Yes, MOBIL every 2nd tick | ≤ 0.4 | Same events, fewer bodies |
| LOW | 0 | 5 Hz | No | ≤ 0.15 | Abstract only, positions interpolated |
| MINIMAL | 0 | 1–2 Hz, counts only | No | ≤ 0.03 | Off-screen cars are updated in batch; visible ones are pose-only |

Idle cost: when the player is far from traffic, the extension sleeps: no ticks run and no meshes are updated beyond culling. Target idle cost is under 0.01 ms per frame.

Scale check: 300 cars × one IDM eval at 10 Hz is about 3000 evals per second. At a few hundred ns each in JS, that is under 1 ms per second of wall time, well inside budget. The real cost will be leader lookup and MOBIL, so measure before optimizing.

## 6. Handoff with vehicle-dynamics

- Abstract to physics (when a car enters the HIGH/MEDIUM radius, or when it collides with the player): `core.add(id, {position})`, `drive.add(id, {seats, terrainMask})`, then set the chassis pose from the arc-length position and forward speed from `v`. Keep the driver seated. Hysteresis: promote at 60 m, demote at 90 m, and hold any car involved in a collision or carjack.
- Physics to abstract: read `chassis.position` and the speed, project onto the nearest lane to get `(lane, s, lateral)`, then `drive.remove(id)` before `core.remove(id)`. Dynamics owns the chassis, so do not write its pose from the traffic loop while it is attached.
- Capacity: all physics cars share one cannon world, so the cap is strict.

## 7. Intersection control design

- **Signals (default at 4-way):** two phases per intersection (main green, cross green) with a 2-second all-red. Each connector maps to a signal group. Left turns get a protected phase only when the arterial is busy. Timing scales with traffic counts.
- **Unprotected turns and stop signs:** a car at a stop line waits for the gap. Gap acceptance uses time-to-arrival of conflicting connectors' cars. Accept when the gap is at least T_gap (≈ 4 s for left, 3 s for right). Stop signs add a 2-second hold, then FCFS with a tie-break on lane id.
- **Deadlock break:** if ≥ 3 cars in one intersection are stopped for 10 s, force a 4-second all-red on that intersection, then resume.
- **Gridlock recovery:** a car at v < 0.5 m/s for 20 s with a leader inside s0 escalates: (1) allow a MOBIL lane change; (2) if abstract, advance it to the next node; (3) if still stuck, despawn it out of view.

## 8. Reacting to the player

- Honk: probability event when the player is within 15 m and the car is blocked; sound only, no state change.
- Swerve: a temporary MOBIL lateral override away from a player obstacle for 1.5 s.
- Road rage: after a player collision, set the driver's politeness to negative and the aggression timer to 8 s. The car targets the player with a reduced s0.
- Flee: change the route goal to the lane farthest from the player.
- Abandon when shot: the driver exits and becomes a pedestrian (out of scope for traffic); the car stays as a parked-state obstacle (zero speed, no IDM).

## 9. Police pursuit design

- **Wanted level 0–5** drives the number of units (0, 2, 4, 6, roadblocks from level 3, helicopter out of scope).
- **Pursuit routing:** units run shortest paths on the lane graph (A* with cost = length / speedLimit) toward the player's predicted position (current position plus velocity × 2 s). Re-plan every 1 s. Units use IDM with a lower s0 and a raised desired speed.
- **Siren yielding:** traffic within 40 m of a siren drives to the rightmost lane and reduces v0 to 0.5×. Emergency vehicles can pass that lane at the same speed.
- **Roadblocks:** at level 3+, place 2–3 parked police cars across the lanes of the predicted route, 60–120 m ahead of the player's intersection. Park them as static-state cars so they cost nothing when unseen.
- **Losing the police:** the wanted level decays only after the player is out of sight and more than 80 m from every unit for 20 s. Searchlight uncertainty grows with time since last sighting.

## 10. Prioritized implementation list

1. Derived traffic index over the lane graph: lane arc tables, neighbours, connector conflict bitsets. Test: a unit test that conflicts are symmetric.
2. Abstract car SoA with IDM on lanes (no lane change), leader index, and kinematic movement. Test: 300 cars with no collisions over 10 minutes.
3. Signals and stop signs with the deadlock break. Test: no gridlock over a 5-minute run.
4. Density spawning and despawning outside the view cone, plus parked car slots. Test: counts track density targets per time of day.
5. Physics handoff at HIGH/MEDIUM, with pure pursuit and a PI speed controller. Test: a car survives promote/demote with no pose jump above 0.2 m.
6. MOBIL lane changes at HIGH/MEDIUM.
7. Player reactions: honk, swerve, road rage, abandon-when-shot.
8. Police: siren yielding, pursuit routing, roadblocks, wanted decay.
9. Profiling pass to confirm the per-tier budgets in section 5 before adding anything else.

## Sources

- [IDM review, arXiv 2506.05909](https://arxiv.org/pdf/2506.05909)
- [IDM calibration, Kesting/Treiber, arXiv 0803.4063](https://arxiv.org/pdf/0803.4063)
- [IDM example values, arXiv 2607.27371](https://arxiv.org/pdf/2607.27371)
- [MOBIL chapter, Treiber/Kesting](https://ideas.repec.org/h/spr/sprchp/978-3-540-77074-9_19.html)
- [SUMO safety and Krauss notes](https://sumo.dlr.de/docs/Simulation/Safety.html)
- [Stanley, Hoffmann/Thrun](https://pages.cs.wisc.edu/~dyer/cs540/handouts/thrun.stanley05.pdf)
- [Path following review, arXiv 2204.07319](https://arxiv.org/pdf/2204.07319)
- [AIM, Dresner/Stone JAIR 2008](https://cs.utexas.edu/~aim/papers/JAIR08-dresner.pdf)
- [AIM extension, Au/Stone AAAI 2011](https://cs.utexas.edu/~aim/papers/AAAI11-au.pdf)
- [Cities: Skylines traffic deep dive](https://gamedeveloper.com/design/how-traffic-works-in-cities-skylines)
- [Cities: Skylines II traffic AI](https://paradoxinteractive.com/games/cities-skylines-ii/features/traffic-ai)
