# C2 districts and the Outer Reach

The expanded city keeps the six-by-six core street grid and adds two blocks on each side. The original street IDs, plaza, hospital sites, parked-car slots, safehouse, shops, missions, races, jumps and collectibles retain their world coordinates. Ledger Heights uses the original downtown lots with taller buildings and cooler façades. Alderbank has pitched-roof houses, lawns and driveways. Brindle Quay has stacked containers, a waterfront and gantry cranes. Cinderworks has low industrial sheds and loading yards. Mallowmere Park has connected footpaths, trees, benches and a landscaped pond.

Ledger Needle, Brindle Hoist and the Cinder Twins have distant silhouettes and markers on the pause map. The label above the minimap follows the district after a short boundary debounce. The minimap and pause map include the expanded roads and park paths, and the world-space GPS line follows the ramp grade.

The Outer Reach carries two lanes in each direction and has a 28 m/s limit, about 101 km/h. The north and south interchanges have separate entry and exit ramps for both carriageways. The access roads pass beneath the raised deck. Concrete shoulders and a median barrier follow the mainline. Route searches can use gradual lane changes between the two through lanes, and police and emergency searches distinguish the deck from the street below.

The map uses 96 m tiles. Each tile has batched static instances and a prebuilt collider compound. Boot uploads tile instance data, and play activates or suspends scene groups and physics compounds. The normal per-update budget is one addition and one removal for each stream. Checkpoint restores and test teleports prepare the destination immediately. Mesh lookahead is 18 m beyond the tier's view distance, and collider lookahead is 132, 112, 92 or 80 m from High to Minimal. A 24 m retention band avoids churn near a load boundary. Traffic can plan through the full graph. Its physical bodies and ambient spawns, pedestrians and parked bodies use loaded tiles.

## Verification

The Alderbank slice passed direct tile-load and unload checks on Cannon and Jolt. Its Medium hardware fixture ran at 399 median draws and 391,546 median triangles, with 8.00 ms p50 and 10.70 ms p95 uncapped frame intervals. [Alderbank slice run](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T16-17-48.233Z.md)

The shared unit run passed 375 tests. The C2 checks cover seed determinism, legacy destinations, routes through both highway lanes, raised-deck response traffic, and the streamed ramp geometry and vertical clearance on both physics engines. The production build passed with the repository's existing vendored assets. The read-only vendor check reports the 11 pre-existing differences across host, adapters, vehicle dynamics and damage. Build with `npm --ignore-scripts run build` to skip the sync lifecycle in a shared checkout.

The expanded build passed the three story missions and two Corner Courier runs, both taxi fares and races, all six jumps, atlas tab collection and legacy activity save restore. C3 passed the ambulance and fire dispatch cases at all four tiers, both service jobs and the carjack retaliation check. C8 passed shops, garage ownership and sale, and the slot restore with a parked car. The first B5 run failed at the final **I** key rebinding check because the pinned bundle assigned **I** to Photo Mode. B9 moved that shortcut to **Z** and the full hardware rerun passed, including map placement, arrival, gamepad controls and settings persistence. [Mission log](../test-results/c2-districts/c1-missions.log) · [Activity log](../test-results/c2-districts/c7-activities.log) · [Emergency report](../test-results/c3-emergency/report.json) · [Shop log](../test-results/c2-districts/c8-shops.log) · [Passing B5 report](../test-results/b5/report.json)

The shared 300-second Medium city loop on seed 1704 passed every watchdog rule. The 18:02 production bundle included the revised C2 city, A7c and B9. It recorded 306.98 seconds, 36 completed traffic trips and a 17.6 ms frame p95 on the RTX 3080 Ti. The report lists zero dropped samples, errors or hard anomalies. Three stuck and two state-duration events stayed under their soft thresholds. [City loop summary](../test-results/city-loop/2026-12-03T17-20-07.739Z/summary.json)

The shared GPU legacy smoke passed with zero browser errors. It verified idle suspension on all four tiers, driving, impact and wall camera clearance, quick-load and combat. Earlier runs reached the old ten-car assertion and the fixed look-back angle after impact. The updated driving fixture derives the parking count from the generated city and aims the camera at the wall from the car's resting pose. [Shared GPU smoke report](../test-results/a7c-smoke.json)

### Hardware driving benchmark

All runs used seed 1704, Chrome 158, Jolt, 1280 × 800 at DPR 1 and the RTX 3080 Ti. The two C2 captures used a one-second warm-up and a three-second uncapped sample of the same ambient driving fixture. The shared follow-up used a two-second warm-up and six-second sample after the culling change, with A7c and B9 in the build. Values are median draws, median triangles, and p50 / p95 frame interval.

| Tier | Before draws / tris | First expanded draws / tris | Shared follow-up draws / tris |
|---|---:|---:|---:|
| High | 514 / 529,049 | 539 / 422,705 | 517 / 417,695 |
| Medium | 417 / 440,294 | 453 / 409,546 | 569 / 681,412 |
| Low | 264 / 333,528 | 322 / 299,976 | 297 / 347,601 |
| Minimal | 171 / 253,136 | 261 / 259,706 | 187 / 292,719 |

| Tier | Before frame ms | First expanded frame ms | Shared follow-up frame ms |
|---|---:|---:|---:|
| High | 10.40 / 13.30 | 9.60 / 11.70 | 10.20 / 22.40 |
| Medium | 8.40 / 10.50 | 8.50 / 10.30 | 11.40 / 20.20 |
| Low | 5.70 / 7.00 | 5.90 / 7.00 | 7.20 / 11.00 |
| Minimal | 3.60 / 4.60 | 4.90 / 8.50 | 4.60 / 7.10 |

The first expanded build's long camera far plane kept more objects eligible for drawing in the lower tiers. The landmark shader now draws distant silhouettes with the original tier far plane in place for ordinary scene geometry. The shared follow-up reduced Minimal draws to 187 and recorded higher frame p95s than the pre-C2 baseline on all four tiers. [Pre-C2 baseline](../test-results/gpu/DESKTOP-4CE4B1R-2026-12-03T16-09-18.441Z.md) · [First expanded benchmark](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T16-35-29.907Z.md) · [Shared follow-up benchmark](../test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-03T17-08-05.372Z.md)

### Keyboard driving and screenshots

The first Medium keyboard replay on the RTX 3080 Ti drove 2,481 m from Ledger Heights through Alderbank, Brindle Quay and Mallowmere Park, then entered the south ramp and exited at Cinderworks. Quick-load restored the car at an elevation of 5.31 m. The view and physics streams processed 90 and 67 activations respectively, including initial loads, and their measured work peaked at 0.1 and 1.0 ms. The replay recorded three frame intervals above 50 ms, with a maximum of 420 ms. That run did not pass the hitch gate. [First drive report](../test-results/c2-districts/report.json)

The revised build repeated the 2,481 m trip in about 195 seconds using Chrome keyboard and mouse input at default Medium quality. Across 11,150 animation-frame samples, p95 was 17.6 ms and the maximum was 17.7 ms. Ambient traffic was disabled to keep the route repeatable. View and collider work peaked at 0.1 and 0.7 ms, with 75 and 57 unloads respectively. Saving and loading restored the car on the ramp at 5.30 m. Clicking the Outer Reach in the pause map produced a 138-point GPS route that reached the 5.4 m deck. [Revised drive and GPS report](../test-results/c2-recheck/report.json)

The two Ledger Heights views show the taller façades above the plaza, with the Needle's crown clipped in both. Alderbank's elevated view shows the small gardens and driveways most clearly. The Quay's elevated view separates the colored container stacks from the waterfront and shows the gantry beams. Cinderworks shows loading doors and rooftop equipment, with the tallest part of both stacks outside the frame. The elevated park view shows the whole pond and the loop of paths and benches. The low highway view shows the median and four travel lanes. The second view shows the street passing under the elevated interchange. The first pause map shows the entire layout and crowded landmark text in the center and north. [First capture set](../test-results/c2-districts/)

The revised Ledger and elevated Cinderworks shots show the complete Needle crown and the striped stack tops. The new dock view shows a second gantry behind Brindle Hoist. The lower dock and factory shots have foreground occlusion, so their original street-level counterparts show those blocks more clearly. Flat paths and yards no longer show the fine shadow pattern from the original captures. Distant landmark tops can appear isolated above the fog. The revised pause map gives the landmark text more space and shows the highlighted route climbing through the northern interchange toward the south waypoint. [Revised captures](../test-results/c2-recheck/)

| Area | Inspected captures |
|---|---|
| Ledger Heights | [Plaza](../test-results/c2-recheck/ledger-1.png) · [Skyline](../test-results/c2-recheck/ledger-2.png) |
| Alderbank | [Intersection](../test-results/c2-recheck/alderbank-1.png) · [House lots](../test-results/c2-recheck/alderbank-2.png) |
| Brindle Quay | [Yard entrance](../test-results/c2-districts/brindle-quay-1.png) · [Waterfront](../test-results/c2-recheck/brindle-quay-2.png) |
| Cinderworks | [Loading doors](../test-results/c2-districts/cinderworks-1.png) · [Stacks](../test-results/c2-recheck/cinderworks-2.png) |
| Mallowmere Park | [Path entrance](../test-results/c2-recheck/mallowmere-1.png) · [Pond](../test-results/c2-recheck/mallowmere-2.png) |
| Outer Reach | [Deck](../test-results/c2-recheck/outer-reach-1.png) · [Interchange](../test-results/c2-recheck/outer-reach-2.png) · [Pause map and GPS](../test-results/c2-recheck/pause-gps.png) |

### Reproduction

Run `node scripts/c2-districts-smoke.mjs` after building. Set `OPENCITY_C2_BUILD` to a pinned bundle directory and `OPENCITY_C2_PORT` to an available dedicated port. The script starts at the usual default quality, stages one driverless car in Ledger Heights, uses Chrome keyboard input for the continuous drive, and takes two views of each district and the highway after the driving sample. Add `--ambient` for traffic and pedestrians or `--photos-only` for the capture pass.
