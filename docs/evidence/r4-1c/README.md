# R4-1c Water and haze for the skyline review: evidence

R4-1b left the skyline review at a mean of 2.85, with these problems:

- artefacts on the near water;
- a pale band on MINIMAL;
- heavy street haze;
- a purple night sky;
- a stripe at the waterfront where the near sea meets the far sea.

R4-1c works on the water shader, the far sea colour and the night sky band. The method, rubric and shot spots are R4-1's
(`../r4-1/README.md`, `../r4-1/RUBRIC.md`).

## Status: landed with one follow-up

**Open item: night diagonal water crack, pre-existing on master, more visible with the new night water; follow-up.**

The coordinator stopped iterating toward 3.8 after round 2 and set three landing checks. Check 1 failed on the night
crack. The coordinator accepted it as a follow-up and landed the lane, for three reasons:

- master's night artefact, a brighter horizontal band across the bay, is worse than the lane's faint dashed diagonal;
- by day the lane removes master's white fog band;
- checks 2 and 3 pass.

The 3.8 bar is not met, so R4-1 stays open in `docs/milestones/0.4.md`.

| Check | Result |
|---|---|
| 1. No dashed water seams on any tier | **Fails at night.** Accepted as a follow-up; see below. |
| 2. One blind A/B against `origin/master`: lane mean at least master's, no item more than 0.25 worse | Passes: 3.34 against 3.22, and no item is worse. |
| 3. Perf ABBA on one machine, with no meaningful regression | Passes. See the perf section. |

**The seam.** Night views of the bay on HIGH, MEDIUM and LOW show a dashed diagonal line on the water: bright dots along
one line of the water grid. `seam-night-real-high-waterfront.jpg` shows it at 2x zoom with no brightening, for master,
the c4 candidate and the final candidate.

Master already has the same diagonal, but much fainter; master's own night artefact is a bright horizontal band across
the bay. So the crack itself is older than this lane, and R4-1c's night water and sky make it stand out. The round-3
reviewer flagged it on 9 of the lane's night pairs.

An earlier note from this lane said the c4 shots had no seams. That was wrong: the dashes are dim at full frame and were
missed.

## What changed

All of it is in GameSystems (the lane's commits are in GameSystems main, locked at `663d19a`), plus one OpenCity zone
value.

- **`water/three-surface.js`.**
  - Fresnel keeps the wave slope far out (`farTilt`), which removes the pale band at the far edge.
  - Silt greys the transmittance only in the shallows. Greying it over deep water had made the seam dashes.
  - Skirts hang straight down, take no detail normals, and are never treated as seen from below.
- **`far-field/runtime.js`.**
  - The far sea ramps its wave slope in over 80 to 400 m, so it meets the near water without a stripe.
  - The night horizon band is halved, which removes the purple sky.
- **`facades/shader.js`.** Far windows at night are a little brighter.
- **Street haze** is lighter, and the low tiers get a longer haze range.
- **OpenCity `src/game/water/layout.js`.** The legacy beach shelter zone has `murk: 0.9`.

## Blind review (rubric `../r4-1/RUBRIC.md`, 36 pairs, fresh reviewer each round)

| Round | Baseline | Candidate mean | Baseline mean | DEPTH | SKYLINE | ATMOSPHERE | HORIZON | NIGHT | SEAMS |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | `farField=off` | 3.32 | 1.87 | 3.86 | 2.97 | 3.39 | 2.94 | 3.00 | 3.56 |
| 2 | `farField=off` | 3.26 | 1.35 | 3.75 | 3.06 | 3.33 | 2.94 | 3.00 | 3.33 |
| 3 | master `3a021b83` | **3.34** | **3.22** | 3.50 / 3.39 | 2.89 / 2.86 | 3.53 / 3.19 | 3.28 / 3.22 | 2.75 / 2.75 | 3.78 / 3.64 |

Round 3 cells read lane / master. The scores and the keys (which side was the candidate) are in `review/`.

What decided round 3:

- **Real waterfront by day.** This is the lane's clearest win. Master puts the skyline on a hard white fog band with a
  pale stripe across the water. The lane shows a clean horizon and a smooth water gradient.
- **Night.** Even: 2.75 on both sides. The lane has the dashed seam. Master has a purple cast, a bright horizontal seam
  band, and floating red dots over the left tower cluster.
- **Legacy far shore.** Both sides show a flat strip of grey boxes: SKYLINE 2 on legacy waterfront views for both.

## Performance (RTX 5090, ANGLE D3D11, uncapped, 20 s capture)

Four farm jobs ran on the same machine, in order: lane, master, master, lane. Each job ran the walk and drive scenarios
on HIGH and MINIMAL, once in the legacy world and once in the real world. The table averages the two runs per side
(`perf/abba-table.md`; the raw reports are `perf/<L1|M1|M2|L2>-<world>.md`).

| world | tier | scenario | frame p95 lane / master (Δ ms) | GPU p95 lane / master (Δ ms) | draws p50 | geometries | textures | programs |
|---|---|---|---|---|---|---|---|---|
| legacy | high | drive | 12.2 / 12.8 (-0.6) | 4.61 / 4.80 (-0.20) | 468 / 424 | 2494 / 2490 | 976 / 974 | 164 / 164 |
| legacy | high | walk | 13.2 / 13.1 (+0.2) | 4.46 / 4.38 (+0.07) | 350 / 348 | 2427 / 2420 | 902 / 902 | 164 / 164 |
| legacy | minimal | drive | 5.0 / 6.1 (-1.1) | 2.28 / 2.41 (-0.13) | 218 / 251 | 2135 / 2145 | 926 / 926 | 203 / 204 |
| legacy | minimal | walk | 3.1 / 3.2 (-0.1) | 0.86 / 0.89 (-0.03) | 129 / 129 | 1681 / 1674 | 816 / 816 | 204 / 204 |
| real | high | drive | 7.4 / 7.0 (+0.4) | 1.97 / 1.88 (+0.09) | 138 / 147 | 3968 / 3952 | 856 / 859 | 163 / 162 |
| real | high | walk | 9.2 / 8.5 (+0.8) | 3.54 / 3.24 (+0.30) | 228 / 218 | 3977 / 3970 | 970 / 970 | 163 / 162 |
| real | minimal | drive | 4.1 / 4.0 (+0.1) | 0.82 / 0.79 (+0.03) | 77 / 77 | 3348 / 3342 | 795 / 795 | 190 / 190 |
| real | minimal | walk | 6.4 / 6.8 (-0.4) | 2.06 / 2.12 (-0.06) | 165 / 166 | 3708 / 3702 | 925 / 925 | 189 / 188 |

- **The worst row is real HIGH walk:** GPU p95 is 0.30 ms higher, inside the +0.5 ms budget. The frame p95 runs were
  9.4 and 9.0 ms for the lane against 8.1 and 8.8 ms for master. Every other row is within noise or faster.
- **Draws in drive** follow the traffic, so they move both ways.
- **Renderer memory** (geometries, textures, programs) is flat.
- **Far-field draw caps** are unchanged: 18 / 14 / 8 / 3, checked in `tests/far-field.test.js`.

## Files

- `before-after-<world>-<tier>-<high|waterfront>.jpg`: master on top and R4-1c below; day on the left, night on the
  right.
- `tiers-<world>-<spot>.jpg`: the R4-1c shots per spot. Rows are HIGH, MEDIUM, LOW and MINIMAL; columns are day and
  night.
- `r4-1b-vs-r4-1c-<world>-high-<spot>-<day|night>.jpg`: R4-1b's HIGH finals against R4-1c's.
- `seam-night-real-high-waterfront.jpg`: the night seam, master against the lane.

Look at `before-after-real-high-waterfront.jpg` first, then `seam-night-real-high-waterfront.jpg`.

## Follow-ups (from the reviewers; not blockers for this lane)

- Night diagonal water crack, pre-existing on master, more visible with the new night water; follow-up. It is a crack
  in the near water's tile grid (check 1 above, `seam-night-real-high-waterfront.jpg`).
- Night sea colour and stripes, with no reflections.
- The near/far slab hand-off on the real rooftop.
- Plain box massing.
- No shoreline under the real waterfront towers.
- The bridge-deck tower tops.
- Uniform tan night windows.
- Hills missing on LOW and MINIMAL.
