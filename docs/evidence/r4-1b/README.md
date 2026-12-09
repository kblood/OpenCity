# R4-1b Skyline that passes blind review: render, perf and review evidence

R4-1 put a far field behind the playable city, but its blind review stopped at a mean of 2.85: far masses read as boxes,
the far night windows as noise, and the waterfront had a pale band and a hard horizon line. R4-1b reworks the skyline
forms, the night city, the haze and the far sea. The method, rubric and shot spots are the same as R4-1
(`../r4-1/README.md`, `../r4-1/RUBRIC.md`).

The code is the GameSystems `far-field` and `facades` kits (`src/vendor/extensions/far-field/`, README there) and the
OpenCity glue in `src/game/city/far-field.js`.

## What changed

- **Skyline forms** (`far-field/forms.js`, `region.js`).
  - Towers get forms: setbacks, stepped tops, slabs, crowns and spires, with roof plant as detail.
  - Density nodes: downtown middles, stations and malls pull towers in by district kind (`NODE_PEAKS`). Heights are long
    tailed and capped by the node's peak, so downtown reads as a cluster and the rest steps down.
  - Beachfront lots take condo slabs, in stucco or glass, with a taller spread along the shore. Mid-rise districts mix
    walk-ups, apartments, offices and occasional 32 to 58 m towers.
  - Landmarks from the macro map's points of interest: a customs tower, a cathedral, a radio mast, lighthouses, water
    towers and pylons. The upper parts of a building never stand over blocked ground.
  - Tree clumps fill block interiors with their own budget and tier reach (HIGH 4.2 km, MEDIUM 3 km, LOW 2.2 km, MINIMAL
    2 km). 70% of the canopies carry a narrower crown. The game keeps them 500 m clear of the playable rectangle, so
    they never close a street view.
- **Night.**
  - Far windows take their floor run's and building's mean (lit share, level, lamp colour) instead of per-window noise,
    until a storey is a pixel. Each building has its own lit factor, so the lit share varies across the skyline.
  - Street lamps vary by neighbourhood: sodium, warm LED and neutral LED, with soft saturation.
  - Red aviation lights flash on tops over 90 m, on the real city's 107 m towers and on the landmark masts.
  - The night city glow is milder.
- **Atmosphere and horizon.**
  - `farHaze` has per-channel extinction and desaturation and thins with height. It is shared by the near fog and the
    far field, so the near city and the far masses fade alike.
  - The haze is coloured paler than the sky by day and takes the city glow at night (`applyFarFog`).
  - A horizon sky band in the land mesh meets the sky colour, so the land does not end in a hard line.
- **Far sea.**
  - The far sea mesh uses the full mean wave slope. The land mesh's painted sea, and MINIMAL's, ramp the slope in from
    the near water.
  - A two-octave swell texture in distance-scaled cells breaks up the far water.
  - The body colour starts at the bay's own shelf colour (`shelfShareOf`, from the near water's depth model) and deepens
    over 1.5 km. This removes the turquoise-to-grey jump where the near water ends.
- **Hygiene.** `r4-1-skyline-shots.mjs --mask` hides the build label and the FPS counter in review shots.

## Tiers

The far-field draw caps are unchanged: 18 on HIGH, 14 on MEDIUM, 8 on LOW and 3 on MINIMAL, checked in
`tests/far-field.test.js`. Tree clumps go into the existing mass batches.

## Files

- `before-after-<world>-<tier>-<high|waterfront>.jpg`: left is `?farField=off`, right is R4-1b; top is 14:00, bottom is
  22:00.
- `tiers-<world>-<tier>.jpg`: the final shot set per tier. The rows are downtown street, mid-rise street, waterfront and
  roof; the columns are day and night.
- `<world>-high-<high|waterfront>-<day|night>.jpg`: full-size HIGH finals.
- `perf/d-first0.json`, `perf/d-first1.json`: the raw perf A/B rows.

Look at `before-after-real-high-waterfront.jpg` first: the bay, the far shore's towers and the far sea, by day and night.

## Performance (RTX 5090, ANGLE D3D11, uncapped)

`scripts/r4-1-perf-ab.mjs --uncapped` was run on the final build, comparing the far field on against `?farField=off`
on the same build and the same RTX 5090 farm runner (`--same-machine-as`). The two orders ran as separate farm jobs, on
first and off first, and the table averages them (n = 2 per side).

- **high** is the roof view over the city, the far field's worst case.
- **drive** is in a car with W held, under the chase camera. Drive call counts move with the traffic.

"far batches" counts the far field's mass batches; the land, sea and lights add up to three more draws. The raw rows are
in `perf/`.

| world | tier | view | GPU p50 on / off (Δ ms) | GPU p95 on / off (Δ ms) | frame p95 on / off (Δ ms) | calls on / off | far batches |
|---|---|---|---|---|---|---|---|
| real | HIGH | high | 0.81 / 0.48 (+0.33) | 1.04 / 0.54 (+0.51) | 2.7 / 2.5 (+0.25) | 188 / 124 | 15 |
| real | HIGH | drive | 0.88 / 0.71 (+0.17) | 1.71 / 1.42 (+0.29) | 4.2 / 3.8 (+0.35) | 147 / 132 | 15 |
| real | MEDIUM | high | 0.57 / 0.36 (+0.21) | 0.61 / 0.41 (+0.21) | 2.0 / 1.9 (+0.20) | 97 / 68 | 11 |
| real | MEDIUM | drive | 0.70 / 0.58 (+0.11) | 1.28 / 1.09 (+0.19) | 3.1 / 3.1 (+0.05) | 132 / 108 | 11 |
| real | LOW | high | 0.37 / 0.33 (+0.04) | 0.54 / 0.51 (+0.03) | 85.1 / 92.0 (-6.90) | 56 / 46 | 5 |
| real | LOW | drive | 0.49 / 0.45 (+0.04) | 0.74 / 0.58 (+0.16) | 2.5 / 2.2 (+0.20) | 98 / 75 | 5 |
| real | MINIMAL | high | 0.45 / 0.27 (+0.18) | 0.97 / 0.62 (+0.35) | 124.5 / 123.5 (+1.00) | 37 / 33 | 1 |
| real | MINIMAL | drive | 0.24 / 0.21 (+0.03) | 0.46 / 0.39 (+0.07) | 2.0 / 2.0 (+0.05) | 79 / 61 | 1 |
| legacy | HIGH | high | 2.02 / 1.60 (+0.42) | 2.67 / 2.25 (+0.42) | 5.5 / 5.4 (+0.15) | 354 / 326 | 15 |
| legacy | HIGH | drive | 2.71 / 2.68 (+0.04) | 4.42 / 4.71 (-0.29) | 9.4 / 9.9 (-0.55) | 518 / 454 | 15 |
| legacy | MEDIUM | high | 1.12 / 0.81 (+0.31) | 1.58 / 1.24 (+0.34) | 4.0 / 3.9 (+0.15) | 248 / 179 | 11 |
| legacy | MEDIUM | drive | 2.39 / 2.03 (+0.36) | 4.43 / 3.81 (+0.62) | 10.1 / 8.2 (+1.90) | 414 / 357 | 11 |
| legacy | LOW | high | 0.45 / 0.35 (+0.09) | 0.69 / 0.59 (+0.09) | 2.6 / 2.6 (-0.05) | 143 / 114 | 5 |
| legacy | LOW | drive | 1.25 / 1.08 (+0.17) | 2.32 / 2.20 (+0.12) | 5.2 / 4.5 (+0.65) | 276 / 234 | 5 |
| legacy | MINIMAL | high | 0.26 / 0.22 (+0.04) | 0.30 / 0.29 (+0.01) | 1.4 / 1.4 (+0.00) | 75 / 75 | 1 |
| legacy | MINIMAL | drive | 0.75 / 0.72 (+0.03) | 1.96 / 1.71 (+0.26) | 3.8 / 3.5 (+0.20) | 182 / 181 | 1 |

Notes on the table:

- On real LOW and MINIMAL the roof view renders at the idle rate, so its frame p95 is not a frame cost.
- In the off-first job, the legacy MEDIUM drive run with the far field on stalled: 57 frames, 47 ms GPU p50. The whole
  runner was slow at that moment. That row uses the on-first job only (n = 1).
- A re-run the next day was discarded: the runner was shared, and even the `?farField=off` rows ran at 20 to 60 fps.

**Against the budget:**

- **HIGH GPU (+0.5 ms at most):** met on p50 and at the limit on p95.
  - The real roof view is +0.33 ms p50 and +0.51 ms p95. R4-1 was +0.15 and +0.18 ms.
  - The legacy roof view is +0.42 ms on both.
  - The run-to-run noise on p95 is about 0.3 ms.
  - Most of the extra cost is the far trees: about 48,000 tree boxes, which hits the `maxTrees` cap and is 63% of the
    far masses on the real city. On the real HIGH roof view, about 30,000 far instances are drawn in all.
  - If the budget is tightened, the cheapest lever is a lower `maxTrees` or `treeReach` on HIGH.
- **Far-field draws:** unchanged at 18 on HIGH, 14 on MEDIUM, 8 on LOW and 3 on MINIMAL, checked in
  `tests/far-field.test.js`. The trees share the existing mass batches. LOW now uses all 8 of its draws (5 mass batches,
  land, sea and lights).

## Blind A/B review

Each round used a fresh background subagent with `../r4-1/RUBRIC.md`. It scored 36 pairs:

- both worlds and all four tiers;
- the waterfront and roof views by day and night;
- the HIGH downtown and mid-rise street views by day.

Each pair is the same view with `?farField=off` and the candidate, in random A/B order. The HUD was masked. Every
round used a new random order. The pass bar is every item at 3 or more and a mean of 3.8 or more.

| round | build | candidate mean | baseline mean | DEPTH | SKYLINE | ATMOSPHERE | HORIZON | NIGHT | SEAMS |
|---|---|---|---|---|---|---|---|---|---|
| R4-1 round 2 | for reference | 2.85 | 1.71 | 3.67 | 2.31 | 2.72 | 2.72 | 2.62 | 3.03 |
| 1 | forms, nodes, landmarks, run-lit windows, lamp mix, aviation lights, coloured haze | 3.33 | 1.57 | 4.00 | 3.22 | 3.25 | 3.00 | 3.44 | 3.06 |
| 2 | far trees, condos, sea slope from the near water, MINIMAL painted sea | 3.50 | 1.47 | 4.00 | 3.64 | 3.50 | 3.03 | 3.75 | 3.08 |
| 3 | sea swell and shelf colour, tree crowns, trees clear of the playable city, mid-rise towers | 3.49 | 1.63 | 3.94 | 3.47 | 3.22 | 3.22 | 3.38 | 3.72 |

The candidate's mean by tier in round 3 was 3.50 on HIGH, 3.55 on MEDIUM, 3.50 on LOW and 3.48 on MINIMAL.

**Every item is now at 3 or above, but the mean is not at 3.8, so the bar is not met.** SKYLINE, NIGHT, ATMOSPHERE and
HORIZON all moved from below 3 to above 3. Rounds 2 and 3 settled at a mean of 3.5.

The reviewer gave no 5 in any round. A mean of 3.8 needs almost every item at 4, and the items still at 3 are mostly the
following:

- **HORIZON (3.2).**
  - A bright stripe runs across the mid sea about 60 to 70 m out on the real waterfront. It comes from the near water and
    harbour content, and it is there with `?farField=off` too.
  - A cyan shallow-water patch sits at the legacy shoreline in the roof views, also from the near water.
  - On real MINIMAL the waterfront has a pale band over the far water with a step to the near water. This comes from
    MINIMAL's short haze.

  The MINIMAL band is the only item the candidate scored at 2 in round 3.
- **ATMOSPHERE (3.2).** The bay towers seen from the quay are near enough to keep full contrast. The street views show
  little haze, and the real mid-rise street view scored 2. On MINIMAL the short haze reads as a fog bank over the sea.
- **SKYLINE (3.5).** The legacy far shore across the bay reads as a row of similar pale boxes. The real city's own
  archetypes repeat heights in the roof view's middle distance.
- **NIGHT (3.4).** Legacy far-shore windows read as a dense, even pattern, and aviation lights over unlit towers read as
  floating red dots.

## Gaps and follow-ups

- **The blind review bar is not met** (3.49 against 3.8). R4-1 stays unticked in `docs/milestones/0.4.md`.
- **Near-water stripe and shoreline patch.** These are in the water kit or the harbour shelter, outside this lane, and
  they also appear with the far field off. They belong to the water lane.
- **MINIMAL haze.** It is 1.8 km long, which reads as a fog bank over open sea. A longer haze on MINIMAL alone would
  cost little (the far field is three draws), but it needs its own perf check.
- **The legacy far shore** needs more height spread and form variety than the shore spread gives.
- **The real city's roof view** shows the near city's pale ground and repeated archetype heights. These are game
  content, not far field.
- **Far trees** are boxes with crowns. They read as canopy at range, but not up close from a roof.
- **Street views.** The street-tree canopy still hides most of the distance from street spots.
- **GameSystems `extension-boundaries`.** It fails on main because of `vehicle-render`'s `lod` import (from the L1-perf
  lane, not this one).
