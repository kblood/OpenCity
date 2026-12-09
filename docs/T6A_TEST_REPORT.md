# T6a Test Report

Date: 2026-12-02 (local, UTC+1) · Repo: OpenCity · Runner: `docs/t6a/T6A_RUNBOOK.md`
Machine: Windows 10 build 19045, NVIDIA GeForce RTX 3080 Ti (driver 32.0.15.8180), Chrome 158.0.8127.91.
Every run reported the hardware D3D11 renderer (`ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Ti ...)`); no SwiftShader fallback was used for the passing runs.

## Verdict

**68 of 74 check entries passed, 6 failed, and the HIGH GPU benchmark did not run.** The six failures are all in the lane A damage suite. Two of the four validation-run claims are not reproduced, and the damage failures have an unresolved cause (see defects). The main blockers to a clean sign-off are the damage suite and the missing HIGH benchmark.

Code moved during the test window. HEAD went from `be9fae3` to `3b5121c`, with commits landing at 02:02, 02:57, 03:02, 03:14, 03:23, 03:30 and later. `dist/` is rebuilt by other agents, and I did not capture when each served build was produced. The HEAD column below is the checked-out commit at run time. Treat the per-run HEAD as approximate.

## Summary

| Area | Check | Result | Evidence |
|---|---|---|---|
| C · Perf HUD | hardware-webgl, perf-hud-visible, perf-hud-toggle, perf-json-download, page-errors | PASS 5/5 | `test-results/t6a/c/perfhud-2026-12-01T23-02-20.478Z/report.json` |
| C · SwiftShader guard | hardware-webgl, benchmark-rejects-swiftshader, page-errors | PASS 3/3 | `test-results/t6a/c/benchmark-guard-2026-12-01T23-02-46.258Z/report.json` |
| C · Police carjack ×10 | 10 attempts, failure rate, hardware, page-errors | PASS 13/13 (0/10 failures) | `test-results/t6a/c/police-carjack-2026-12-01T23-02-58.060Z/report.json` |
| A · Camera | 12 checks (clamps, recentre onset, look-back, building-side, exit/re-entry, checkpoint, tipped/burning/destroyed finiteness, page-errors) | PASS 12/12 | `test-results/t6a/a/camera/report.json` |
| A · Damage | 4 models × 4 stages, real collision, dark-engine accel, 3 tiers frame times, quick-load, NPC tire, carjack ownership | **FAIL 9/15 (6 fail)** | `test-results/t6a/a/damage/report.json`, `failure-9.png` … `failure-14.png` |
| B · Regression | carjacking, traffic-flow, wanted-escalation, firearms, explosion-chain, checkpoint-save-load, page-errors | PASS 8/8 | `test-results/t6a/b/regression-2026-12-02T01-24-19.209Z/report.json` |
| B · Pedestrians MEDIUM | hit, gore, tier caps, 300 s soak, page-errors | PASS 6/6 | `test-results/t6a/b/pedestrians-medium-2026-12-02T01-32-46.929Z/report.json` |
| B · Pedestrians LOW | hit, gore, tier caps, 300 s soak, page-errors | PASS 6/6 | `test-results/t6a/b/pedestrians-low-2026-12-02T01-43-37.410Z/report.json` |
| B · Memory run 1 | 300 s mixed play, page-errors | PASS 3/3 (growth not gated, see memory) | `test-results/t6a/b/leak-2026-12-02T01-57-30.867Z/report.json` |
| B · Memory run 2 | 300 s mixed play, page-errors | PASS 3/3 (growth not gated, see memory) | `test-results/t6a/b/leak-2026-12-02T02-03-01.880Z/report.json` |
| C · HIGH GPU benchmark | `t6a:c:benchmark` (drive, firefight) | **NOT RUN** (build lock never released, see below) | — |

Totals: 74 check entries, 68 PASS, 6 FAIL. One command (HIGH benchmark) not run.

### Run order and HEAD at run time

| Run (local time) | HEAD checked out | Notes |
|---|---|---|
| Perf HUD, SwiftShader guard, carjack ×10 (00:02–00:03) | `be9fae3` | First commit after it landed at 00:25 |
| Camera (01:08–01:10) | `f0f1baa` | Third lock attempt; first two timed out |
| Damage (01:30–01:34) | `f0f1baa` | Second lock attempt |
| Regression (02:24–02:26) | `d6b653a` | Third lock attempt |
| Pedestrians MEDIUM (02:32–02:38) | `d6b653a` | First attempt aborted, see defects |
| Pedestrians LOW (02:43–02:49) | `d6b653a` | |
| Memory run 1 (02:57–03:03) | `c043b56` | Ambient-crime commit landed 02:57:16 |
| Memory run 2 (03:03–03:08) | `90fe188` | Warm-up commit landed 03:02:34 |
| HIGH benchmark | not run | Lock held by others through 03:08, 03:29, and 04:07 windows |

## Defects (ranked)

No blocker was confirmed. Ranking reflects what I could demonstrate.

### 1. MAJOR (cause unresolved): damage suite fails 6 of 15 checks

- **Repro:** `npm run t6a:a:damage` (exit 1). Results: high-tier smoke/fire frame times PASS (median 17.5 ms, p95 17.6 ms, 52 frames). Medium, low and minimal tier frame-time checks FAIL, followed by quick-load, NPC traffic tire and carjack-ownership, all FAIL with `TimeoutError: Waiting failed: 14000ms exceeded`.
- **What the screenshot shows:** `failure-9.png` shows the page at MEDIUM quality stuck on the **"Loading city…"** button. `#capture` (`src/game/main.js:428-429`) only becomes enabled after the city finishes loading, so the runner's pointer-lock wait can never succeed.
- **Where:** the wait is in `open()` in `scripts/t6a-a-runner.mjs:63-69`, which uses a 14 s budget. The gate is `src/game/main.js:428-429`, set after `createCityLife(...)` (line 422) and `host.load(...)` (line 426) resolve. The city load path is `src/game/city/life.js`.
- **Why unresolved:** the high-tier page in the same run loaded fine, so the stall starts on the second and later fresh pages. This may be a real slow or hung load on a re-opened page, or the 14 s budget may be too tight for a shared machine. The validation run reported damage passing, and the served build changed during this run, so I cannot separate those. Note that `test-results/t6a/a/damage/medium-smoke.png` and `low-*` / `minimal-*` screenshots are from an earlier Dec 1 run, not this one.
- **Next step:** re-run `npm run t6a:a:damage` on a fixed HEAD with a fresh `dist/`, and time the city load on the second page in `main.js`.

### 2. MINOR (harness): memory runner has no growth gate

- `scripts/t6a-b-leak.mjs` reports PASS whenever samples are complete, so the two runs passed even though post-GC heap grew. The runbook says PASS "means complete samples", so the verdict says nothing about leaks. A growth threshold (for example geometries/min and post-GC MiB/min) should be added, with the current runs as the baseline.

### 3. MINOR (harness, unconfirmed game defect): car-hit gore check measures the wrong moment

- The validation claim was zero blood particles and decals after a car hit. My LOW and MEDIUM runs both show peaks of **10 particles and 6 blood decals** within 1.5 s of impact (`car-hit-gore`, collision page at `quality=high`).
- The hit-time snapshot in `collision.hits[].effects` reads 0 and 0. It is captured synchronously in the event handler (`scripts/t6a-b-pedestrians.mjs:22`), before the gore spawns. Anyone triaging from the hit record will see false zeros.
- The assertion at `scripts/t6a-b-pedestrians.mjs:70` uses `peaks.particles > 0 || peaks.bloodDecals > 0`. An OR lets one counter mask the other, so it should require a counted threshold for each.
- Gore source for reference: `src/game/combat/impact-gore.js`, `src/game/combat/pedestrians.js:454`.

### 4. MINOR (environment): pedestrians MEDIUM first attempt did not start

- The first `t6a:b:pedestrians -- --tier MEDIUM` run died with `Cannot find package '@puppeteer/browsers'`. Another agent was rewriting `node_modules/@puppeteer/browsers` at 02:27. The retry at 02:32 passed. Do not run installs or builds inside a test window.

### 5. NOT REPRODUCED: pedestrian LOW walk count

- The validation run recorded one completed walk (expected two). In my LOW run, `destinationsReached` ended at **4** (threshold 2), with 16 crossings, 44 recycles, 0 stalls and 151 samples. The count is still sensitive to observer relocation, so one low run does not clear it. A repeat over several runs would settle it.

### 6. NOT REPRODUCED: memory growth at the validation magnitude

- Both runs showed flat geometry, texture and program counts in run 1, and small growth in run 2. Post-GC heap grew about 0.24 and 0.35 MiB/min, against 0.73 and 0.59 MiB/min in the validation run. Geometry growth was 0 and +1.17/min, against 46 and 60/min. Texture growth was 0 and +0.47/min, against 12 and 18/min. Raw heap slopes were negative in both runs, which means noise dominates.

### Process note: build-lock contention

- Other agents held `.build-lock` for most of the session. Lane A camera needed four attempts (the first three each waited the full 20-minute lock window), damage two, regression three (two timed out), and the HIGH benchmark three windows with no release. Lock holders included a 20-minute `t6a-b-leak-trace.mjs` run. The lock is not fair; agents with shorter sleep intervals re-acquire first.
- Two leak directories from other agents, `leak-2026-12-02T00-34-09.475Z` and `leak-2026-12-02T00-39-37.978Z`, sit in the same folder. They are not part of this report and were excluded.

## Performance vs baseline

Baseline: `docs/PG_GPU_RESULTS.md`, HIGH tier, Dec 1, RTX 3080 Ti, D3D11.

| Case | Baseline frame p95 / GPU p95 / frame p99 (ms) | This run | Status |
|---|---|---|---|
| HIGH drive | 16.80 / 9.91 / 33.40 | not run | NOT RUN |
| HIGH firefight | 16.80 / 6.58 / 16.80 | not run | NOT RUN |
| HIGH smoke + fire, four burning cars (damage suite) | not in baseline | frame p50 17.5, p95 17.6, max 17.6 ms (52 frames); GPU not sampled | indicative only, different fixture |
| Dark engine accel to 15 m/s | not in baseline | clean 451 steps (3.76 s), dark 922 steps (7.68 s) at 120 Hz | matches runbook (3.77 s / 7.68 s) |
| Camera recentre onset | not in baseline | 3.01 s at rest, 1.52 s at road speed | matches runbook (3.03 s / 1.53 s) |

The damage frame-time figure is a single `requestAnimationFrame` interval sample on a different scene, so it does not replace the HIGH benchmark. It sits about 0.8 ms above the baseline p95. The HIGH benchmark needs its own run.

## Memory trend (mixed play, 300 s each)

| Run | Geometries (start→end, /min) | Textures (/min) | Programs (/min) | Post-GC JS heap (Δ, /min) | Raw JS heap slope (/min) | Renderer samples |
|---|---|---|---|---|---|---|
| 1 (`leak-2026-12-02T01-57-30.867Z`) | 1025→1025, 0 | 527→527, 0 | 50→50, 0 | +1.10 MB, +0.24 MiB | −1.27 MB | 11 |
| 2 (`leak-2026-12-02T02-03-01.880Z`) | 1025→1030, +1.17 | 527→529, +0.47 | 50→53, +0.70 | +1.21 MB, +0.35 MiB | −2.81 MB | 11 |
| Validation (author) | +46 / +60 | +12 / +18 | flat | +0.73 / +0.59 MiB | — | — |

Interpretation: no sustained growth at validation magnitude. The two runs disagree, so run it a few more times before calling it stable. The 10-minute aggregate exposure in the runbook is still only two fresh sessions, so a longer single session is still needed to rule out a slow leak.

## Defects summary table

| # | Severity | Area | Status | Suspected file |
|---|---|---|---|---|
| 1 | Major | Damage suite, 6/15 fail | Open, cause not isolated | `src/game/main.js:426-429`, `scripts/t6a-a-runner.mjs:63-69` |
| 2 | Minor | Memory gate | Open (harness) | `scripts/t6a-b-leak.mjs` |
| 3 | Minor | Gore check and hit snapshot | Gore not reproduced; check and snapshot weak | `scripts/t6a-b-pedestrians.mjs:21-22, 70` |
| 4 | Minor | Environment race | Closed on retry | `node_modules/@puppeteer/browsers` |
| 5 | — | LOW walks | Not reproduced in 1 run | — |
| 6 | — | Memory magnitude | Not reproduced | — |

## Not run, and why

- **HIGH GPU benchmark** (`npm run t6a:c:benchmark`, `drive,firefight`). Three attempts each waited the full 20-minute lock window, and `.build-lock` was held by other agents each time (last acquired 04:07). The baseline comparison is therefore missing. Re-run it when the lock is free; it takes about 2 minutes.
- **Carried over from the earlier version of this report:** the sync, 49/49 unit and production-build results for HEAD `39082a4` were not re-run here. They do not apply to the HEAD tested in this report.

## Evidence index

- Perf HUD: `test-results/t6a/c/perfhud-2026-12-01T23-02-20.478Z/` (report, perf JSON, screenshots)
- SwiftShader guard: `test-results/t6a/c/benchmark-guard-2026-12-01T23-02-46.258Z/`
- Police carjack ×10: `test-results/t6a/c/police-carjack-2026-12-01T23-02-58.060Z/` (10 screenshots + report)
- Camera: `test-results/t6a/a/camera/` (report + screenshots)
- Damage: `test-results/t6a/a/damage/` (report + lineup/tier screenshots + `failure-9.png`–`failure-14.png`)
- Regression: `test-results/t6a/b/regression-2026-12-02T01-24-19.209Z/`
- Pedestrians MEDIUM: `test-results/t6a/b/pedestrians-medium-2026-12-02T01-32-46.929Z/`
- Pedestrians LOW: `test-results/t6a/b/pedestrians-low-2026-12-02T01-43-37.410Z/`
- Memory: `test-results/t6a/b/leak-2026-12-02T01-57-30.867Z/`, `test-results/t6a/b/leak-2026-12-02T02-03-01.880Z/`
- Lane logs for this run: scratchpad `t6a-logs` (not in repo)
