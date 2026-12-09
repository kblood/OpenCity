# T6A Retest Report

Date: 2026-12-02 (local, UTC+1) · Repo: OpenCity · Runner: `docs/t6a/T6A_RUNBOOK.md` plus `npm test`, the GPU smoke, and `npm run city-loop`
Machine: Windows 10 build 19045, NVIDIA GeForce RTX 3080 Ti (driver 32.0.15.8180), Chrome 158.0.8127.91, Direct3D11 ANGLE.
Compared against: `docs/T6A_TEST_REPORT.md` and `docs/PG_GPU_RESULTS.md`.

## Verdict

**Every command ran. Most passed, one failed.** Lane A (camera and damage) passed 27/27. The lane B and C runners pass except one of the two 300 s memory runs, which failed the new growth gate. The HIGH GPU benchmark, which was skipped in the last test, now runs and passes. The three city-loop runs exit 0 with zero hard anomalies. The main open item is memory growth: run 1 was bounded and run 2 was not, so the leak is not settled.

HEAD was `b04c3f1` for every run, and it did not change during the session. I checked it before each run through the lock wrapper, and before `npm test` and the build.

## Pass/fail table

| # | Command | HEAD | Exit | Result | Report path (under `OpenCity/test-results/`) |
|---|---|---|---:|---|---|
| 0 | `npm run build` (under lock) | b04c3f1 | 0 | PASS (194 modules, built in 501 ms; sync 0 differences) | `dist/` |
| 1 | `npm test` | b04c3f1 | 0 | PASS 84/84 | stdout only |
| 2 | `OPENCITY_SMOKE_GPU=1 node scripts/opencity-smoke.mjs` | b04c3f1 | 0 | PASS. 55 check labels recorded, `passed: true`, `errors: []` | `opencity/report.json` |
| A1 | `npm run t6a:a:camera` | b04c3f1 | 0 | PASS 12/12 | `t6a/a/camera/report.json` |
| A2 | `npm run t6a:a:damage` | b04c3f1 | 0 | PASS 15/15 | `t6a/a/damage/report.json` |
| B1 | `npm run t6a:b:pedestrians -- --tier MEDIUM --seconds 300` | b04c3f1 | 0 | PASS (6 tier checks, soak, runtime caps, page errors) | `t6a/b/pedestrians-medium-2026-12-02T04-52-22.917Z/report.json` |
| B2 | `npm run t6a:b:pedestrians -- --tier LOW --seconds 300` | b04c3f1 | 0 | PASS (same checks) | `t6a/b/pedestrians-low-2026-12-02T04-59-19.385Z/report.json` |
| B3 | `npm run t6a:b:regression` | b04c3f1 | 0 | PASS 8/8 | `t6a/b/regression-2026-12-02T05-06-14.369Z/report.json` |
| B4 | `npm run t6a:b:leak -- --seconds 300` (run 1) | b04c3f1 | 0 | PASS 3/3, trends bounded | `t6a/b/leak-2026-12-02T05-08-32.156Z/report.json` |
| B5 | `npm run t6a:b:leak -- --seconds 300` (run 2) | b04c3f1 | 1 | **FAIL** growth gate on `mixed-play-memory` | `t6a/b/leak-2026-12-02T05-14-03.996Z/report.json` |
| C1 | `npm run t6a:c:perfhud` | b04c3f1 | 0 | PASS 5/5 | `t6a/c/perfhud-2026-12-02T05-19-35.870Z/report.json` |
| C2 | `npm run t6a:c:police-carjack -- --runs 10` | b04c3f1 | 0 | PASS 10/10 attempts, page errors none | `t6a/c/police-carjack-2026-12-02T05-20-04.674Z/report.json` |
| C3 | `npm run t6a:c:benchmark` (HIGH, drive + firefight) | b04c3f1 | 0 | PASS, ran (was NOT RUN last time) | `t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-02T05-22-03.720Z.{json,md}` |
| C4 | `npm run t6a:c:benchmark-guard` | b04c3f1 | 0 | PASS 3/3 | `t6a/c/benchmark-guard-2026-12-02T05-23-51.005Z/report.json` |
| 4a | `npm run city-loop -- --tier MEDIUM --seconds 300 --seed 1704` | b04c3f1 | 0 | PASS (second attempt; first attempt failed on lock, see defects) | `city-loop/2026-12-02T05-59-48.981Z/summary.json` |
| 4b | `npm run city-loop -- --tier LOW --seconds 300 --seed 1704` | b04c3f1 | 0 | PASS | `city-loop/2026-12-02T06-11-07.616Z/summary.json` |
| 4c | `npm run city-loop -- --tier HIGH --seconds 300 --seed 42` | b04c3f1 | 0 | PASS | `city-loop/2026-12-02T06-22-15.821Z/summary.json` |

Totals for the runbook (lanes A, B, C, 11 invocations): 10 passed, 1 failed (B5). Totals for the other steps: `npm test` 84/84, smoke passed, build passed, city-loop 3/3 exit 0.

## Failures

### F1. Memory growth gate fails on the second 300 s mixed-play run (B5)

```
FAIL mixed-play-memory (300.1s) AssertionError [ERR_ASSERTION]: Unacceptable memory trends: geometries (growing), textures (growing), heapBytes (growing)
```

Report: `test-results/t6a/b/leak-2026-12-02T05-14-03.996Z/report.json`. The check record has no `evidence` block, so I could not read the fitted slopes from the JSON. The first run, `leak-2026-12-02T05-08-32.156Z`, passed with geometries slope 0 (bounded), textures slope 0 (bounded), programs flat, heap slope 1.29 MB/min (bounded by the gate's rule).

Two readings are possible: the leak is intermittent, or the gate's verdict is noisy at 300 s. I have one passing and one failing run, so I cannot tell which.

### F2. City-loop first attempt on MEDIUM failed on the build lock (harness)

```
node:internal/fs/promises:861
Error: EEXIST: file already exists, mkdir 'C:\Devstuff\GameDev\OpenCity\.build-lock'
    at async file:///C:/Devstuff/GameDev/OpenCity/scripts/city-loop.mjs:36:9
```

No report was written. My wrapper held `.build-lock`, and `scripts/city-loop.mjs` also tries to take `.build-lock` itself. The second run passed after I ran city-loop without the wrapper. See defect D2.

## Defects (ranked)

### D1. Memory growth is not settled (major)

Run 1 was bounded and run 2 was growing on geometries, textures and heap. Commit `ed2caac` (05:15) added the growth gate. Before it, both runs passed with no gate. The gate now flags run 2, so the leak question is open again. Next step: longer single-session runs with `scripts/t6a-b-leak-trace.mjs`, and a log of the fitted slopes in the check evidence (run 2 has none).

### D2. `city-loop.mjs` and the runbook lock wrappers double-lock `.build-lock` (harness, moderate)

`scripts/city-loop.mjs` takes `.build-lock` itself, with a 20 min retry. A wrapper that also holds the lock makes city-loop wait on the wrapper, which waits on the city-loop process. The result is a self-deadlock until city-loop's 20 min deadline, or an immediate EEXIST. I hit both. I stopped my stalled processes, which left a lock directory held by my wrapper, and then removed it. Another agent recreated the directory within the same second. The three final city-loop runs ran without a wrapper. Fix: city-loop should skip the lock when a parent lock token is passed, or the operator docs should say not to wrap it.

### D3. HIGH benchmark frame cadence is 17.5 ms, against 16.8 ms in the baseline (minor, unexplained)

Every HIGH and city-loop frame interval sits at 17.5 / 17.6 ms, where the baseline sits at 16.7 / 16.8 ms. GPU and JS timings are the same or better, so this is more likely display or compositor cadence or machine load than game work. I have not isolated it.

### D4. Smoke child-process kill warning (cosmetic)

The smoke run printed `ERROR: The process with PID 45796 ... could not be terminated.` The run still exited 0 and reported `passed: true`. Cleanup of a Chrome child process; no effect on the verdict.

### D5. City HIGH soft anomalies (informational, within thresholds)

`stuck` 7 (threshold 12) and `roadway` 1 (threshold 5). Both are soft rules and both passed. Hard anomalies were zero in all three runs.

### D6. LOW city-loop incident counts (informational)

LOW reported 3 incidents dispatched and 2 unit arrivals, with police dispatched 5, arrived 2, resolved 3. These sums are not wrong by themselves, since a unit may not reach the scene before the run ends, but they are worth a look.

## Comparison with `docs/T6A_TEST_REPORT.md`

| Item | Previous | This retest | Change |
|---|---|---|---|
| Damage suite (lane A) | FAIL 9/15 (6 timeouts on second-and-later page loads; "Loading city…" stuck) | PASS 15/15 | **Fixed**. The root cause was never isolated, so treat the fix as unexplained until it recurs or is traced. |
| HIGH GPU benchmark | NOT RUN (lock contention) | PASS, drive and firefight measured | **Closed**, see the benchmark section below. |
| Camera (lane A) | PASS 12/12 | PASS 12/12 | Unchanged. |
| Regression (lane B) | PASS 8/8 | PASS 8/8 | Unchanged. |
| Pedestrians MEDIUM | PASS 6/6 | PASS (all checks) | Unchanged. |
| Pedestrians LOW | PASS 6/6, earlier walk count 4 | PASS, walks 3 (threshold 2), crossings 16, recycles 45, stalls 0 | Improved. Prior report's defect 5 (one run at 1 walk) is not reproduced. |
| Gore check (defect 3) | Gore zero at hit snapshot; OR assertion | Commit `ed2caac` reworked the gore check per tier; `car-hit-gore-*` passes for all four tiers in both pedestrian runs | **Changed**. I did not audit the new assertion's thresholds beyond the commit. |
| Memory gate (defect 2) | No growth gate; both runs PASS | Gate added (`ed2caac`); run 1 PASS, run 2 FAIL | **New finding**: F1 / D1. |
| Memory magnitude (defect 6) | Not reproduced; flat-ish | Run 1 bounded, run 2 growing | **Still unresolved**. |
| Build-lock contention (process note) | Multiple waits; benchmark never ran | Waits were short. The only long stall was my own double-lock (D2) | Different cause, same area. |
| Perf HUD (lane C) | PASS 5/5 | PASS 5/5 | Unchanged. |
| SwiftShader guard | PASS 3/3 | PASS 3/3 | Unchanged. |
| Police carjack (lane C) | PASS 13/13 | PASS 10/10 attempts, page errors none | Unchanged. |
| `npm test` | not in prior report | 84/84 | New in this table. |
| Smoke | not in prior report | 55 check labels, passed, no errors | New in this table. |
| City loop | not in prior report | 3 runs, exit 0, zero hard anomalies | New in this table. |

## HIGH GPU benchmark against `docs/PG_GPU_RESULTS.md`

Run: `npm run t6a:c:benchmark` (`--existing-dist --angles default --tiers high --scenarios drive,firefight`), seed 1704, 5 s warm-up, 30 s capture, 1280×800, D3D11. Source: `test-results/t6a/c/gpu-bench-DESKTOP-4CE4B1R-2026-12-02T05-22-03.720Z.md`. The markdown says the build commit is `unavailable`, so I could not tie these numbers to a commit from the report alone; the runner used `dist/` built at HEAD `b04c3f1`.

| Case | Metric | Baseline (Dec 1) | This run (Dec 2) | Change |
|---|---|---:|---:|---|
| HIGH drive | Frame p50 / p95 / p99 ms | 16.70 / 16.80 / 33.40 | 17.50 / 17.60 / 17.60 | p95 +0.8, p99 down (no 33 ms tail) |
| HIGH drive | GPU p50 / p95 / p99 ms | 5.71 / 9.91 / 21.14 | 3.50 / 6.88 / 9.40 | better at every percentile |
| HIGH drive | JS p95 ms | 17.90 | 11.30 | better |
| HIGH drive | Draws / triangles (median) | 487 / 529,312 | 573 / 653,259 | more load than baseline |
| HIGH firefight | Frame p50 / p95 / p99 ms | 16.70 / 16.80 / 16.80 | 17.50 / 17.60 / 17.60 | +0.8 on each |
| HIGH firefight | GPU p50 / p95 / p99 ms | 4.92 / 6.58 / 8.15 | 4.68 / 6.17 / 7.43 | slightly better |
| HIGH firefight | JS p95 ms | 11.90 | 10.50 | better |
| HIGH firefight | Draws / triangles (median) | 411 / 306,531 | 396 / 235,455 | fewer triangles |

Render submit p95 (CPU, from the same summary): drive 9.00 ms and firefight 8.00 ms. The baseline notes report 14.3 ms for HIGH driving and 7.8 ms for the HIGH lineup, which is a different fixture, so treat the drive comparison as indicative. The baseline's proposed 2 ms HIGH submission budget is still exceeded.

Reading: GPU time improved on drive p95 (9.91 → 6.88 ms) even though draws and triangles rose, and the 33 ms drive p99 tail is gone. The frame cadence is 0.8 ms slower on every case (D3). I have not checked these numbers against `docs/PG2_STALL_NOTES.md`.

## Evidence index

- Build and unit tests: terminal output only (not saved to a file).
- Smoke: `test-results/opencity/report.json`
- Lane A: `test-results/t6a/a/camera/`, `test-results/t6a/a/damage/`
- Lane B: `test-results/t6a/b/pedestrians-medium-2026-12-02T04-52-22.917Z/`, `pedestrians-low-2026-12-02T04-59-19.385Z/`, `regression-2026-12-02T05-06-14.369Z/`, `leak-2026-12-02T05-08-32.156Z/` (pass), `leak-2026-12-02T05-14-03.996Z/` (fail)
- Lane C: `test-results/t6a/c/perfhud-2026-12-02T05-19-35.870Z/`, `police-carjack-2026-12-02T05-20-04.674Z/`, `gpu-bench-DESKTOP-4CE4B1R-2026-12-02T05-22-03.720Z.{json,md,-default-high-*.png}`, `benchmark-guard-2026-12-02T05-23-51.005Z/`
- City loop: `test-results/city-loop/2026-12-02T05-59-48.981Z/` (MEDIUM), `2026-12-02T06-11-07.616Z/` (LOW), `2026-12-02T06-22-15.821Z/` (HIGH)
- Lock and batch logs: scratchpad directory `C:\Users\Caldor\AppData\Local\Temp\claude\5766838d86471872\e992b7ca-ebee-4b50-97ce-e2cbe8aeb5f1\scratchpad\`

## Not run

- The leak command was run twice, as the runbook asks. A single longer session (`t6a-b-leak-trace.mjs`) was not run.
- Lane C benchmark-guard and the pedestrian soak were run at their default settings only.
