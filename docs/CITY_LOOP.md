# City loop

Build the game first. In a shared checkout, acquire the repository's `.build-lock` directory before building and remove it in a finally block. The harness acquires the same lock for its preview and Chrome session. It waits up to 20 minutes for the lock and starts its execution deadline once the lock is acquired.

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

Hardware validation in progress.
