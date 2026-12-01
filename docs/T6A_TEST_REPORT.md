# T6A Test Report

Date: 2026-12-01  |  Repo: OpenCity  |  HEAD tested: `0f84d07`

## Summary

| Area | Result | Severity |
|---|---|---|
| `npm run sync` / damageBody vendor | PASS | — |
| `npm test` | PASS, 49/49 | — |
| `npm run build` | PASS; known asset URL, worker externalization, and 1.45 MB chunk warnings | Minor |
| Browser smoke suite | FAIL, 13 checks passed before failure | Major |
| GPU benchmark / perf HUD | NOT RUN | — |
| Extended gameplay and soak matrix | NOT RUN | — |

## Defects

**Major — speed-based chase FOV smoke assertion fails.** Reproduce with `npm run test:browser`. The smoke reached 13 checks through vehicle entry, then failed at `scripts/driving-smoke.mjs:111`: `chase FOV widens under acceleration`. Browser report: `test-results/opencity/report.json`. The report lists no console/page errors; failure is an assertion, not a browser exception. Suspected area: speed-based camera FOV update or the driving smoke timing/measurement around acceleration; not isolated further in this lane.

The `npm run sync` first reported 119 differences, and the next build sync reported zero differences. Confirmed `src/vendor/extensions/vehicle-dynamics/index.js` implements `damageBody` at line 350. All 49 Node tests passed. Production build completed successfully.

The grouped command's exit code 1 came from cleanup attempting to remove `.build-lock` after it was already absent. This is separate from the browser failure; the browser report records the actual test result (`passed: false`).

## Performance

No T6A GPU benchmark measurements were captured. Existing PG baseline in `docs/PG_GPU_RESULTS.md` was not rerun or compared in this test lane.

## Not tested

Camera timing and edge cases beyond the broad browser run, pedestrian tier soak/hit interactions, damage collision path and all-car fire/fuse/save flows, actual GPU HIGH drive and firefight, software-renderer refusal, P toggle/export, broad regression scenarios, and 10-minute leak soak were not tested. The browser suite stopped at the FOV assertion, so later smoke groups did not run.
