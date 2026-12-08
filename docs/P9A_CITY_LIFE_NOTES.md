# P9A city life

The civilian population targets are 40 / 24 / 12 / 6 for HIGH / MEDIUM / LOW / MINIMAL, up from 8 / 6 / 4 / 2. They count live simulated civilians around the observer, including people who are off screen, paused at crossings, or doing an activity. Four reserved slots still serve incident actors, police, and ejected occupants. The original eight civilian rigs remain available for the expensive character LOD. The additional actors use distance-driven limbs, jointed arm swings, and colored low-poly bodies in three instanced batches. Lightweight civilians still steer, react, witness crimes, and participate in hits. Their hit presentation uses fleeing or a fallen silhouette.

The initial sidewalk population spreads over distinct sidewalk edges and sometimes seeds a pair with a shared walking speed and destination. Avoidance and separate crossing decisions still apply, so pairs can separate. Civilians pause at destinations to use a phone or occasionally raise a hand to hail at the curb. HIGH and MEDIUM seed a sitter and a gesturing pair at the central plaza when the observer starts nearby. The plaza benches share the existing city geometry batch. The three plaza actors eventually leave for the sidewalk network.

Traffic keeps its 22 / 15 / 9 / 5 civilian limits and existing physical-body limits. Spawn scoring favors nearby drawable corridors with fewer cars. A driver blocked by a slow leader well away from a stop line can honk after a sustained wait. HIGH and MEDIUM can occasionally start an out-of-phase crossing after checking for traffic in or committed to the intersection. Those tiers can also use an available traffic slot to merge a nearby parked car into a clear lane, reusing the parked-car handoff and refill.

The scheduler continues to gate navigation and traffic on the city being active. Instance data uploads only when pedestrian state or presentation changes. The additional civilian slots require no additional character asset loads.

The first density trials exposed stalls at shared corners and crossings. A forward bias lets an actor clear the corner and continue through an occupied crossing while preserving lateral avoidance. A regression test covers avoidance that pushes a walker backward at the start of an edge or after entering a crossing. Watchdog motion begins with the first attempted navigation step, so asset warm-up does not consume an actor's stall window.

## Hardware capture method

The paired capture compares OpenCity `3b24f57` with `c9d6184` using Chrome headless, the RTX 3080 Ti through ANGLE D3D11, seed 1704, and a 1280 × 800 viewport at DPR 1. MINIMAL used its usual 0.8 render scale. The fixture held the camera at eye level while the player alternated forward and backward in a short section of sidewalk. It sampled an intersection, a view across the plaza, and the opposite sidewalk looking down the side street. Each view recorded 4.5 seconds after a four-second settling interval. These are short snapshots and vehicle signals can leave queues stopped for an entire sample.

The p95 frame interval pools rendered frames from the three views. Draw calls are the median. The GPU column measures elapsed GPU time from the instrumented WebGL passes. Active civilians and traffic include off-screen simulation. Screen counts use actor centers inside the horizontal field of view with a building-footprint occlusion check. Trees, cars, and pedestrians can hide an actor that passes that check. Moving cars exceed 0.5 m/s at the sampling instant. Parked cars and drivers inside cars are excluded from the screen counts.

The idle probe ran for 1.5 seconds before pointer lock. It counts rendered frames and physics steps from the game counters. The warmed HIGH follow-up waits for the game's activation warm-up and uses a 12-second settling interval per view.

Both builds used a copy of the same synced vendor sources. [Baseline samples](../test-results/p9a/paired-baseline/report.json) · [Final samples](../test-results/p9a/final/report.json)

| Tier | Frame p95 ms | GPU p95 ms | Median draw calls | Live civilians | Civilian traffic | Idle renders in 1.5 s |
|---|---:|---:|---:|---:|---:|---:|
| HIGH | 16.8 → 16.8 | 8.23 → 9.26 | 318 → 525 | 8 → 40 | 22 → 22 | 7 → 5 |
| MEDIUM (default) | 16.8 → 16.8 | 7.65 → 8.85 | 254 → 350 | 6 → 24 | 15 → 15 | 5 → 6 |
| LOW | 16.8 → 16.8 | 3.62 → 4.85 | 55 → 170 | 4 → 12 | 9 → 9 | 0 → 0 |
| MINIMAL | 16.8 → 16.8 | 3.12 → 6.70 | 56 → 152 | 2 → 6 | 5 → 5 | 0 → 0 |

All before and after idle windows recorded zero physics steps. Every final view recorded 16.8 ms frame p95. The baseline HIGH intersection alone reached 33.4 ms p95. An earlier unpinned HIGH trial of the density changes reached 50.1 ms pooled p95 while vehicle programs were loading, with scene submission dominating that sample. The matched captures confirm the frame budget for this route and show higher rendering cost in every tier.

| Tier and street-level view | Pedestrian centers | Moving car centers | Screenshots |
|---|---:|---:|---|
| MEDIUM intersection | 1 → 6 | 1 → 2 | [Before](../test-results/p9a/paired-baseline/default-intersection.png) · [After](../test-results/p9a/final/default-intersection.png) |
| MEDIUM plaza | 1 → 2 | 0 → 0 | [Before](../test-results/p9a/paired-baseline/default-plaza.png) · [After](../test-results/p9a/final/default-plaza.png) |
| MEDIUM side street | 0 → 8 | 0 → 0 | [Before](../test-results/p9a/paired-baseline/default-side-street.png) · [After](../test-results/p9a/final/default-side-street.png) |
| HIGH intersection | 1 → 11 | 0 → 0 | [Before](../test-results/p9a/paired-baseline/high-intersection.png) · [After](../test-results/p9a/final/high-intersection.png) |
| HIGH plaza | 1 → 6 | 2 → 0 | [Before](../test-results/p9a/paired-baseline/high-plaza.png) · [After](../test-results/p9a/final/high-plaza.png) |
| HIGH side street | 1 → 11 | 0 → 1 | [Before](../test-results/p9a/paired-baseline/high-side-street.png) · [After](../test-results/p9a/final/high-side-street.png) |

The side street changed most visibly. The baseline pavement was almost empty. The new shots show walkers on both sidewalks and a cluster entering or crossing the junction. The plaza has benches and more people around its edges. Its center is still largely open at the sample instant. In the HIGH intersection photo a close, low-poly walker partly blocks the camera. The stopped vehicles in several views are visible in the photos but excluded from the moving counts. The snapshots show mixed traffic movement, and the longer smoke window verifies recurring intersection flow.

The warmed HIGH follow-up also measured **16.8 → 16.8 ms** pooled frame p95. Warmed median draws rose from 211 to 332, while GPU p95 measured 8.27 → 6.54 ms in that run. Each warmed idle sample rendered 18 frames with zero physics steps. [Warmed baseline](../test-results/p9a/baseline-warm/report.json) · [Warmed final](../test-results/p9a/final-warm/report.json)

## Verification

- `npm test` passed 122 tests on the final P9A sources, including the crowded-corner and occupied-crossing regression.
- The full hardware OpenCity smoke passed 55 checks on `dc71491`, the build preceding the final crossing progress change. The LOW traffic sample completed 19 additional intersection movements in 60.1 seconds with zero recoveries. Crime smoke passed on the same build, including parked-car refill and quick-load. [GPU smoke](../test-results/p9a/verification/opencity/report.json) · [Crime smoke](../test-results/p9a/verification/crime/report.json)
- The first MEDIUM city tour exposed 14 soft stalls and no hard anomalies. After the startup and corner fixes, a second tour found two soft stalls at occupied crossings and no hard anomalies. After the crossing fix, `c9d6184` recorded zero stalls and one soft roadway flag for a scripted officer holding position during an arrest. Commit `e3bdd55` marks scripted responder holds as intentional road use in watchdog telemetry. [Crossing follow-up](../test-results/p9a/final-soak/2026-12-03T07-22-36.310Z/summary.json)

- The final 300-second MEDIUM city tour at seed 1704 used the paired gameplay build with the `e3bdd55` telemetry change. It completed with zero hard and soft anomalies, zero dropped telemetry events, 56 completed trips, and 16.8 ms frame interval p95. [Final city-loop report](../test-results/p9a/final-soak/2026-12-03T07-45-14.369Z/summary.json)

## What remains for P9

Plaza activities are seeded at startup. They need destination scheduling and replenishment over a long session. Pairs need persistent group membership across routes and support for groups of three. Hailing currently plays a procedural pose. Boarding, rides, and parking arrivals need vehicle and pedestrian state transitions. The far rig still approximates jointed leg motion and draws a stylized silhouette at close range when no detailed rig is available. Additional authored spots, district schedules, and asset variety would improve coverage outside the central blocks.
