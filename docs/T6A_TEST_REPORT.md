# T6A Test Report

Date: 2026-12-01  |  Repo: OpenCity  |  HEAD tested: `39082a4`

## Summary

| Area | Result | Severity |
|---|---|---|
| Sync / unit / build (prior report) | PASS: sync, 49/49 unit tests, production build | — |
| Hardware browser smoke | PASS: 55/55 (`OPENCITY_SMOKE_GPU=1 node scripts/opencity-smoke.mjs`); rerun log and JSON report saved | — |
| Camera edge-case matrix | PARTIAL: smoke reports driver/passenger orbit unobstructed; parked sample 1,006 ms, 60 frames, 122 physics steps, 1,402 suspension rays. Clamp/recentre/look-back/flip-fire-destroy matrix not measured | — |
| Pedestrian soak and hit interactions | NOT RUN | — |
| Damage stages, fire/fuse/save, NPC and carjacked damage | NOT RUN | — |
| GPU perf HUD / benchmarks | NOT RUN; no new baseline comparison | — |
| Regression and 10-minute leak soak | NOT RUN | — |
| Police carjack repeatability (10 runs) | NOT RUN as a repeated reliability test; smoke scenario passed in the 55-check suite | — |

## Defects

No new blocker, major, or minor defects were found by the completed hardware browser smoke. The prior smoke assertion failures were addressed by fixture timing changes documented in [SMOKE_FIXES_T6A.md](SMOKE_FIXES_T6A.md). The extended gameplay, performance, and soak tests remain untested, so this is not a full T6A sign-off.

## Performance

No new GPU benchmark measurements were captured. Existing PG baseline values remain in [PG_GPU_RESULTS.md](PG_GPU_RESULTS.md); no valid comparison was made in this pass.

## Untested items and reasons

This pass completed the long hardware browser smoke only. The dedicated camera, pedestrian, damage, perf/HIGH-drive/firefight, software-renderer refusal, regression/leak, and 10-run police repeatability checks require separate scenario instrumentation and long GPU/runtime runs. They were not executed; no results are inferred from the general smoke pass.

Artifacts: `test-results/t6a/smoke-gpu-rerun.log`, `test-results/opencity/report.json`.
