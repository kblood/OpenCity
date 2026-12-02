# City loop

Build the game first. In a shared checkout, use `acquireBuildLock` from `scripts/build-lock.mjs` to hold `.build-lock` across the build and browser run. If that wrapper already owns the lock, set `OPENCITY_LOCK_HELD=1` in the child environment and release the lock in the wrapper's `finally` block. Standalone city-loop acquires the lock itself, retries for up to 20 minutes, and reclaims locks whose recorded owner PID is dead. The owner file records the PID and acquisition time. The city-loop execution deadline starts after acquisition.

```powershell
npm run city-loop -- --tier MEDIUM --seconds 300 --seed 1704
npm run city-loop:soak -- --tier LOW --seed 1704
```

The harness uses Vite preview on port 5431, headless Chrome with the hardware GPU smoke flags, and a 1–300 second real-time simulation window. Set `CHROME_PATH` to override browser discovery. Use `--swiftshader` for a software-rendered run and `--soft-screenshots 0` to skip soft screenshots. The simulation scheduler and physics use different clocks, so the harness keeps them at their normal speeds. The camera tours the central blocks while the city applies its usual tier-specific activation distances. The player has no input, physical body, or damage. Ambient police and incident coverage depends on the city producing events during the window.

For longer soaks, chain independent invocations. Each creates its own city and report, with a different seed providing a different layout. This checks repeated five-minute windows. The city reloads between windows.

```powershell
foreach ($seed in 1704..1709) {
  npm run city-loop:soak -- --tier MEDIUM --seed $seed
  Write-Host "Seed $seed exit status $LASTEXITCODE"
}
```

## Read a run

Open `test-results/city-loop/<timestamp>/report.html`. The top-down map plots sampled tracks against the city layout. Click an anomaly marker or choose an event in the timeline for its details and screenshot. A screenshot shows the live camera focused on the last known anomaly location shortly after detection. `events.jsonl` contains the full stream, `anomalies.json` contains the per-anomaly flight recorder, and `summary.json` contains counts, exposure, rate limits and frame interval percentiles. A trip completes when a civilian car enters the terminal lane of its planned route.

The harness fails on a hard episode, a soft rate above its limit, lost telemetry or an incomplete run. An agent-hour is one hour of combined observed agent time. Recycled pedestrian slots count as new lifetimes. Consecutive samples of the same violation count as one episode until the condition clears. A rule with zero relevant exposure reports no rate. Frame timings are render-loop intervals in milliseconds.

## Add a rule or event

Set the threshold in `CITY_LOOP_RULES` in `src/game/city-loop.js`. For a per-agent rule, call `check(rule, condition, duration, severity)` in the sample loop. Use an authoritative simulation state for exclusions. Traffic exposes its gate and queue decisions for this reason. Add a soft rule's rate limit and exposure scope in the summary logic. When changing a rule, exercise it with a controlled sample sequence and inspect a run's flight recorders.

Events use `{t, type, agentId, kind, state, pos, extra}`. Time is in seconds from the first observed frame and positions are world-space `[x,y,z]` in metres. Nullable fields are useful for city-wide events. Emit `crime:*` and `incident:*` via the game host with the same fields, omitting `t` and `type` from the payload. Use a stable `incidentId` from `crime:committed` through `incident:resolved` or `incident:cancelled`. The watchdog also accepts `incident:opened` and `incident:closed`. Dispatch timers use police unit IDs on `police:dispatched` and `police:arrived`. The telemetry module loads only with `?telemetry=1`. The spectator and drain controls additionally require `?test=1` and are available through `window.__opencityTest.cityLoop`.

## Findings

Both five-minute validation runs use seed `1704` and an NVIDIA GeForce RTX 3080 Ti through ANGLE D3D11. Timing is relative to the first observed frame. The city uses real-time scheduling, so reproduce in the indicated tier and look around the recorded time.

| Tier | Duration | Hard / soft | Trips | Police dispatch / arrival / resolution | Frame ms p50 / p95 | Result |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| MEDIUM, before rule tuning | 301.32 s | 1 / 10 | 59 | 4 / 2 / 2 | 16.7 / 16.8 | Fail |
| LOW, after initial tuning | 301.00 s | 1 / 2 | 35 | 4 / 1 / 2 | 16.7 / 16.8 | Fail |

The dispatch column counts distinct units per incident from the recorded events. The original reports counted one dispatch per incident, so they show three dispatches for each tier. All soft rates stayed within their limits. The hard teleport caused each run to fail.

### Confirmed gameplay glitch

- **Post-mugging pedestrian snap.** MEDIUM, seed `1704`, about **279.30 s**, `pedestrian-9` generation 4, during `incident-3`. The suspect moved from `[7.04, 0.16, 55.50]` to `[-6.30, 0.16, 56.36]` in 0.25 s as it switched from idle to flee. The crime committed at 277.93 s. The flight recorder measured 53.43 m/s. The movement is consistent with re-entering sidewalk steering with the edge used before the scripted approach. See `2026-12-01T23-20-13.379Z/report.html` and `anomaly-11.png` under the same run directory.

- **Same snap on LOW.** Seed `1704`, about **298.75 s**, `pedestrian-9` during `incident-3`. The suspect moved from `[-1.65, 0.16, -7.30]` to `[6.54, 0.16, -7.91]` in 0.25 s as it switched from wander to flee after committing the mugging at 297.16 s. The flight recorder measured 32.83 m/s. See `2026-12-01T23-25-32.518Z/report.html` and `anomaly-3.png` under the same run directory.

### Rule tuning

- The eight MEDIUM stuck hits were signal queues. Each stopped follower was 6.45 m from the car ahead for part of its recorder history, matching the 4.65 m car length plus the 1.8 m IDM minimum gap. The original classification used a braking cap that still allowed motion at that gap. The tuned rule reads the gap and leader speed in the traffic system and stores them alongside permit status and lane ID.
- The two roadway hits at 179.30 s and 276.88 s came from scripted crime movement during pursuit and approach. The tuned rule exempts intentional scripted road use while continuing to watch those actors for stalls and invalid transforms.
- LOW had two remaining queue false positives at 118.58 s and 295.25 s. Both physical followers were stopped behind a same-lane leader waiting at a signal, with recorded bumper gaps of 2.19 m and 2.06 m. The final tuning allows 0.60 m above the IDM minimum for physical followers and retains the 0.25 m allowance for kinematic cars. That covers both measured gaps.
- The first MEDIUM police unit spent roughly 75 s reaching the moving suspect, including two signal waits, then completed the response. The dispatch budget allows 90 s and the watchdog accepts ambient arrival and resolution events.
