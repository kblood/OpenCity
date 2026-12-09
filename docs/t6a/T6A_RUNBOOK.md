# OpenCity T6A runbook

## Lanes B and C

Run these commands from the OpenCity repository with the current `dist/` and dependencies already present. The runners use headless Chrome with hardware WebGL. Set `CHROME_PATH` if Chrome or Edge is installed outside the standard paths. Run one command at a time per lane. Lane B uses port 5402 and lane C uses port 5403. Both can run alongside lane A on port 5401, although concurrent runs can affect timing.

| Command | Expected wall time | Outputs |
|---|---:|---|
| `npm run t6a:b:pedestrians -- --tier MEDIUM --seconds 300` | 5–6½ min | Timestamped `pedestrians-medium-*` directory with population samples, collision and tier-cap reports, and screenshots |
| `npm run t6a:b:pedestrians -- --tier LOW --seconds 300` | 5–6½ min | Timestamped `pedestrians-low-*` directory with the same checks and artifacts |
| `npm run t6a:b:regression` | 2–3 min | Timestamped `regression-*` directory with six check results and screenshots |
| `npm run t6a:b:leak -- --seconds 300` | 5–6 min per run | Timestamped `leak-*` directory with memory samples, slopes, and screenshots |
| `npm run t6a:c:perfhud` | 15–35 s | Timestamped `perfhud-*` directory with the downloaded JSON, report, and screenshots |
| `npm run t6a:c:police-carjack -- --runs 10` | 1½–3 min | Timestamped `police-carjack-*` directory with 10 screenshots, failure rate, and per-attempt event traces |
| `npm run t6a:c:benchmark` | 1½–2 min | `gpu-bench-*` JSON and Markdown plus one screenshot for each HIGH scenario |
| `npm run t6a:c:benchmark-guard` | 10–20 s | Timestamped `benchmark-guard-*` directory with the rejected CLI request and synthetic WebGL renderer classification |

All outputs are under `test-results/t6a/b/` or `test-results/t6a/c/`. Each runner exits nonzero when a check fails. For the HIGH benchmark, the direct command is `node scripts/opencity-gpu-bench.mjs --existing-dist --angles default --tiers high --scenarios drive,firefight`. The existing-dist option skips synchronization, rebuild, and build locking.

The pedestrian soak expects at least three completed walks with six MEDIUM slots and at least two with four LOW slots. Both tiers use the same stall, crossing, recycling, and planted-foot limits.

Each 300-second invocation starts a fresh page. The gate excludes the first 120 seconds and fits the remaining samples as a whole and in two overlapping halves. A metric is growing when all three slopes meet its tolerance, expressed as growth over five minutes. The tolerances are 8 geometries, 8 textures, 4 programs, 32 MiB raw heap, and 2 MiB post-GC heap. The raw heap threshold allows for allocator noise between collections. Flat or bounded results pass. Growing or insufficient series fail. The report JSON records the samples, fit windows, slopes, tolerances, and verdicts even when the assertion fails. Shorter runs use a shorter warm-up and sample every 10 seconds below 120 seconds. Use `scripts/t6a-b-leak-trace.mjs` when you need continuous exposure beyond five minutes.

### Observed during validation

- The collision check runs on all four tiers. The runner aligns the car through a checkpoint, enters with F, and accelerates with W toward a fixture pedestrian. After a confirmed hit, it samples particles and blood decals for 1.5 seconds and checks each against its tier limit. MINIMAL expects zero for both.
- The same LOW command recorded two completed walks on the first run and one on the repeat, below the two-walk expectation. The repeat recorded 46 recycles, 17 crossings, zero stalls, and zero planted-foot drift across 515 samples. The walk count is sensitive to the observer-relocation workload.
- The police-carjack timeout did not recur in 10 fresh-page attempts. Each attempt records entry, ejection, damage, and police events with browser timestamps.
- Both fresh-session memory runs showed growth after the first minute. The fitted slopes were 46 and 60 geometries/min, 12 and 18 textures/min, and 0.73 and 0.59 MiB/min of post-GC JS heap. Program counts stayed near flat. Run the leak command twice to reproduce and inspect the `samples` and `trend` fields. The measurements establish growth within each five-minute window. Follow-up in `docs/T6A_MEMORY_NOTES.md`: the growth was lazy GPU upload of pooled assets, bounded by the asset set (about 1,025 geometries and 527 textures). Activation prewarm now uploads them after the first frame, and 20-minute mixed and churn runs show flat geometry, texture and post-GC heap after the first minutes. Use `scripts/t6a-b-leak-trace.mjs` for longer runs and per-call-site attribution.

## Lane A

Run the commands sequentially from OpenCity. Both serve the existing dist on port 5401 and use hardware Chrome. Set `CHROME_PATH` when Chrome or Edge is outside the standard paths. Set `T6A_PORT` to override the preview port.

| Command | Validation runtime | Outputs |
|---|---:|---|
| `npm run t6a:a:camera` | 89.8 s | `test-results/t6a/a/camera/` with `report.json` and camera screenshots |
| `npm run t6a:a:damage` | 154.3 s | `test-results/t6a/a/damage/` with `report.json`, model lineup, quality-tier and gameplay screenshots |

Each command prints PASS or FAIL per check, exits nonzero on failure, and has a six-minute watchdog. The camera check measures recenter onset with a tolerance of 350 ms. The damage check times acceleration with 120 Hz physics ticks and samples rendered frame intervals while all four models burn at each quality tier.

### Observed during validation

Both commands passed on an NVIDIA GeForce RTX 3080 Ti. Recenter began at 3.03 s at rest and 1.53 s at road speed. The clean Aster reached 15 m/s in 3.77 s of simulation time. The dark-stage Aster took 7.68 s.

No Lane A game defects were observed. To reproduce the destruction coverage limit, enter the vehicle fixture and set its engine stage to fire. The explosion kills the driver and clears mouse capture, so the script checks the camera at destruction and verifies orbit after hospital respawn and entry into another car.

### Shared build lock

Use `acquireBuildLock` from `scripts/build-lock.mjs` in a wrapper that spans a build and browser run. Set `OPENCITY_LOCK_HELD=1` only in children of a wrapper that already owns `.build-lock`, and release it in the wrapper's `finally` block. City-loop, the activation benchmark, and the rebuilding GPU benchmark use this helper directly. It waits up to 20 minutes and reclaims a lock whose owner file records a dead PID. The owner file records the PID and acquisition time. Existing-dist GPU runs and Lane B preview commands can be covered by the same wrapper. Set `T6A_PORT` to a free port when sharing the checkout.
