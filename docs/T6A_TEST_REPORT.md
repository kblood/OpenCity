# T6A Test Report

Date: 2026-12-01  |  Repo: OpenCity  |  HEAD tested: `0f84d07`

## Summary

| Area | Result | Severity |
|---|---|---|
| `npm run sync` / damageBody vendor | PASS | — |
| `npm test` | PASS, 49/49 | — |
| `npm run build` | PASS; known asset URL, worker externalization, and 1.45 MB chunk warnings | Minor |
| Browser smoke suite | INCOMPLETE | Major |
| GPU benchmark / perf HUD | NOT RUN | — |
| Extended gameplay and soak matrix | NOT RUN | — |

## Evidence and defects

`npm run sync` completed with 119 differences, then the subsequent build sync reported zero differences. Confirmed `src/vendor/extensions/vehicle-dynamics/index.js` exports/implements `damageBody` at line 350. The test suite passed all 49 cases. Production build completed successfully.

The `npm run test:browser` command started but did not return a completion report within the 30-second command window; no browser output or artifacts were captured in that invocation. This is an incomplete run, not a pass. Reproduce with `npm run test:browser` from OpenCity; inspect the emitted `test-results/opencity` report and Chrome availability. No defect ranking is supportable from the evidence collected.

## Performance

No T6A GPU benchmark measurements were captured. Existing PG baseline in `docs/PG_GPU_RESULTS.md` was not rerun or compared in this test lane.

## Not tested

Camera timing and edge cases, pedestrian tier soak/hit interactions, damage collision path and all-car fire/fuse/save flows, actual GPU HIGH drive and firefight, software-renderer refusal, P toggle/export, broad regression scenarios, and 10-minute leak soak were not tested. The browser smoke command did not finish in the allotted invocation; the time-intensive matrix was consequently not claimed.
