# SIG-1: actuated traffic signals (real world)

Branch `lane/sig-1`. Generic controller: GameSystems `extensions/traffic-signals` (main, commit 80e72e0), vendored through `vendor.lock.json`.

## What changed

- **Kit** (`extensions/traffic-signals`): integer 0.1 s ticks, stages with min green, gap-out, max green counted from the first conflicting call, main-stage recall and rest, clearance intervals, an exclusive pedestrian interval with lockout, optional coordination (green wave), `snapshot` / `restore` as JSON, a history ring for `stateAt` / `sinceGreen`.
- **Game** (`src/systems/traffic/actuated.js`, `index.js`): a controller per signalled junction, stages read off its connectors (movement groups `x`, `x:1`, `z`, ...), detectors read off the approach lanes (call within 70 m, extension zone `min(60, max(32, 3.6 v))`) and off the player's driven car. `signalControl: 'fixed'` keeps the R7-7a time plans (the A/B baseline); the legacy city never leaves them.
- **Consumers** use the one state: traffic AI (stop, dilemma zone, grouped admission), pedestrians (crosswalk and a pedestrian call), signal heads, minimap, red-light flagging (`signalProbe`, `sinceGreen`).
- **Stop and yield junctions** (the suburb / downtown stop-sign queue hold): cars whose paths do not cross may be inside together (`unsignalledGroups`), `clearAhead` clears the whole stopped queue ahead of a new driver (chain 14 m, reach 110 m) and `keepClear` keeps fresh spawns off the road ahead.
- **Bugs found on the way**: an all-way stop waited for a car queued *behind* the head of its lane and jammed for minutes (fixed, with a test; the fixed-time baseline had it too). A bus on a side street past the player's detector range (the transit layer keeps buses out to 260 m, the signals ran to `outer + 60` = 190 m on HIGH) never got a call and sat at red for 60 s or more; a junction beyond the range now runs while a car waits at it (`379252e2`, test included). That bug was what failed the HIGH-day bus step ("no bus came to d1-2"). Offline, buses stopped at a red for 20 s or more fell from 41 to 2 (fixed-time: 4).
- **Determinism / save and load**: same seed and inputs give the same phases at every junction; `traffic.signalState()` / `restoreSignals()` and the life layer carry it, replay keeps working. Restoring starts each controller at rest on the arterial (the history ring is not saved).

## Tests

`tests/signal-actuated.test.js` (14): stages per junction, min green, max green, gap-out and extension, recall and rest, pedestrian call and lockout, determinism, save and load, same seed same phases, no red-light runs and no stuck cars in any district, `sinceGreen` probes, the driven car as detector, queue clearing, the stop-junction jam, far junctions with a waiting car. Kit tests: `GameSystems/tests/traffic-signals.test.js`.
Full unit suite `node --test --test-concurrency=3`: **728 / 728**. `npm run gate`: 16 / 16 in both worlds (run before the last merge and bug fix; re-run recorded in the final report).

## Downtown hold, offline (150 s, HIGH, `tools/signal-hold-sim.mjs`)

| signals | hold |
|---|---|
| R7-7a fixed time | 0.33 |
| actuated | **0.18** |
| actuated + green wave | 0.22 |

The target (about 20 %) is met offline. The green wave is available (`coordination`) but not enabled by default: it did not beat plain actuation here.

## In-browser soak (`scripts/r7-7a-player.mjs --modes drive,bus,soak`, 3080 Ti, merged code, final run y1-y4)

Held = fraction of 0.2 s samples below 1 m/s in a 45 s bot drive. Red = red-light flags in a 300 s soak. Stuck = stuck cars in the soak (police units posted stationary on purpose are not counted). Bus = a bus came, the player boarded and rode.

| tier / time | downtown | midrise | suburb | red | stuck | bus |
|---|---|---|---|---|---|---|
| HIGH 14:00 | 0.46 | 0.05 | 0.15 | 0 | 0 | yes |
| HIGH 21:30 | **0.24** | 0.07 | 0.07 | 0 | 0 | yes |
| MEDIUM 14:00 | 0.37 | 0.07 | 0.33 | 0 | 0 | yes |
| MEDIUM 21:30 | 0.38 | 0.07 | 0.44 | 0 | 0 | yes |
| LOW 14:00 (w5) | 0.46 | 0.07 | 0.07 | 0 | 0* | yes |
| LOW 21:30 (w6) | 0.39 | 0.07 | 0.08 | 0 | 0* | yes |
| MINIMAL 14:00 (w7) | 0.33 | 0.08 | 0.29 | 0 | 0 | yes |
| MINIMAL 21:30 (w8) | 0.32 | 0.08 | 0.08 | 0 | 0 | yes |

R7-7a-2 baseline (same bot), downtown: HIGH 0.71 / 0.49, MEDIUM 0.07 / 0.62, LOW 0.45 / 0.46, MINIMAL 0.63 / 0.63.
\* w5 and w6 were counted before the soak learned to skip stationary police; their one "stuck" entry is a police unit (`role: police`, `stationary: true`).
LOW and MINIMAL rows come from the run before the far-junction fix (w5-w8); that fix only adds signal updates for junctions with a waiting car beyond the range, which do not exist on those tiers (outer + 60 is 140 / 116 m, buses at 260 m are the only cars beyond). They were not re-run.

### The in-browser downtown gate (<= 25 %) is NOT met

Only HIGH night (0.24) is under it. Where the bot is held downtown, the trace shows the held samples are at a stop-sign junction (a right-turn wedge at z about 505.7) and the start-up roll, not at a signal: signal-attributable hold is about zero. The offline measure, which has no bot, is 0.18. Bot artefacts that drive the spread: the heading estimate can deadlock, a spawned car can be pinned in the MEDIUM night midrise, spawn race. Recovery rules and a creep were added to the bot, but the metric stays bimodal (suburb 0.07-0.08 or 0.26-0.45 in the MEDIUM and MINIMAL cells, the LOW/MINIMAL queue longer than 15 m ahead).

## Perf (gap: no browser A/B)

Only a simulation CPU A/B exists, `traffic.update` per tick, 90 s, 3 repetitions in both run orders, same process (ms per tick, baseline fixed signals / actuated):

| tier | downtown | suburb |
|---|---|---|
| HIGH | 0.081 / 0.117 | 0.081 / 0.093 |
| MEDIUM | 0.031 / 0.048 | 0.034 / 0.045 |
| LOW | 0.020 / 0.028 | 0.022 / 0.026 |
| MINIMAL | 0.004 / 0.006 | 0.004 / 0.005 |

The actuated tick costs 0.002 to 0.036 ms more than the fixed one (at most 0.2 % of a 16.7 ms frame). That is a measurable but small increase, not "no regression above noise" in the strict sense. A browser frame-time A/B on one machine in both orders was not done.

## Shots

Look at **`shots/cycle-00.png` then `shots/cycle-01.png`** first: junction (303.2, 252.7) on its arterial green, then the same junction in the pedestrian interval with every vehicle head red. `cycle-03` and `cycle-08` are later stages. `cycle.json` holds the controller state at each shot. Bus, drive and soak shots of the final run are in the local `test-results` (not committed).

## Gaps

- Downtown in-browser hold gate not met (above); the offline gate is.
- Browser perf A/B not done; simulation A/B shows a small increase.
- One red-light flag, in an earlier MEDIUM-day soak (`aster-85`, a vehicle-layer car), not reproduced in 3805 offline entries or in any later browser run (0 flags in all).
- One page error "Invalid spatial position/query" in a LOW run on the 3080 Ti (job I), and one NaN pose crash there; not reproducible.
- Save and load restarts signals at rest on the arterial.
- Green wave is not wired by default.
- Branch `pin/sig-1` on GameSystems was a temporary pin and is obsolete.
