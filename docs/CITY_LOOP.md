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

Open `test-results/city-loop/<timestamp>/report.html`. The top-down map plots sampled tracks against the city layout. Click an anomaly marker or choose an event in the timeline for its details and screenshot. A screenshot shows the live camera focused on the last known anomaly location shortly after detection. `events.jsonl` contains the full stream, `anomalies.json` contains the per-anomaly flight recorder, and `summary.json` contains counts, exposure, rate limits and frame interval percentiles. Its `incidentBreakdown` splits the incident outcomes by type and variant (`carjack/traffic`, `carjack/parked`, `mugging`): committed, `arrested / escaped / suspect-killed / abandoned`, how suspect cars were stopped (`box` / `pit`), how foot chases began (`bailed` / `disabled`), how many incidents reached a pursuit, how many `abandoned` ones followed a pursuit or a dispatch (with the abandon reasons) and how many parked cars were refilled. `report.html` shows the same as the "Incident outcomes" table. A trip completes when a civilian car enters the terminal lane of its planned route.

The harness fails on a hard episode, a soft rate above its limit, lost telemetry or an incomplete run. An agent-hour is one hour of combined observed agent time. Recycled pedestrian slots count as new lifetimes. Consecutive samples of the same violation count as one episode until the condition clears. A rule with zero relevant exposure reports no rate. Frame timings are render-loop intervals in milliseconds.

## Add a rule or event

Set the threshold in `CITY_LOOP_RULES` in `src/game/city-loop.js`. For a per-agent rule, call `check(rule, condition, duration, severity)` in the sample loop. Use an authoritative simulation state for exclusions. Traffic exposes its gate and queue decisions for this reason. Add a soft rule's rate limit and exposure scope in the summary logic. `abandoned-after-pursuit` is such a rule: an incident that reached `incident:pursuit` and then resolved `abandoned` is one episode (the payload's `reason` and `variant` are in `extra`), rated per incident-hour with a limit of 8, so a single occurrence in a five-minute window stays inside the limit and a recurrence fails the run. When changing a rule, exercise it with a controlled sample sequence and inspect a run's flight recorders.

Events use `{t, type, agentId, kind, state, pos, extra}`. Time is in seconds from the first observed frame and positions are world-space `[x,y,z]` in metres. Nullable fields are useful for city-wide events. Emit `crime:*` and `incident:*` via the game host with the same fields, omitting `t` and `type` from the payload. Incident events also carry `variant` (`traffic`, `parked` or none), `incident:suspect-stopped` a `method` (`box`, `pit`) and `incident:foot-chase` a `reason` (`bailed`, `disabled`); the watchdog copies them into `extra`. `city:parked-refilled` records a fresh parked car replacing a stolen one. Use a stable `incidentId` from `crime:committed` through `incident:resolved` or `incident:cancelled`. The watchdog also accepts `incident:opened` and `incident:closed`. Dispatch timers use police unit IDs on `police:dispatched` and `police:arrived`. The telemetry module loads only with `?telemetry=1`. The spectator and drain controls additionally require `?test=1` and are available through `window.__opencityTest.cityLoop`.

## Findings

Both five-minute validation runs use seed `1704` and an NVIDIA GeForce RTX 3080 Ti through ANGLE D3D11. Timing is relative to the first observed frame. The city uses real-time scheduling, so reproduce in the indicated tier and look around the recorded time.

| Tier | Duration | Hard / soft | Trips | Police dispatch / arrival / resolution | Frame ms p50 / p95 | Result |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| MEDIUM, before rule tuning | 301.32 s | 1 / 10 | 59 | 4 / 2 / 2 | 16.7 / 16.8 | Fail |
| LOW, after initial tuning | 301.00 s | 1 / 2 | 35 | 4 / 1 / 2 | 16.7 / 16.8 | Fail |

The dispatch column counts distinct units per incident from the recorded events. The original reports counted one dispatch per incident, so they show three dispatches for each tier. All soft rates stayed within their limits. The hard teleport caused each run to fail.

### Three-seed MEDIUM soak (ambient-crime follow-up)

Seeds `1704`, `1705` and `1706`, MEDIUM, 300 s each (about 305 s observed per run), chained with `npm run city-loop:soak` on the RTX 3080 Ti through ANGLE D3D11. Run directories `2026-12-02T08-44-11.085Z`, `2026-12-02T08-49-20.852Z` and `2026-12-02T08-54-30.447Z` under `test-results/city-loop`; `node scripts/city-loop-aggregate.mjs <dir> …` combines their summaries.

| Seed | Trips | Incidents (outcomes) | Hard / soft | Police dispatch / arrival / resolution | Frame ms p50 / p95 | Result |
| --- | ---: | --- | ---: | ---: | ---: | --- |
| 1704 | 63 | mugging ×2 arrested, parked carjack arrested | 0 / 0 | 4 / 4 / 3 | 17.5 / 17.6 | Pass |
| 1705 | 53 | parked carjack escaped, mugging escaped, mugging arrested | 0 / 1 | 4 / 3 / 3 | 17.5 / 17.6 | Pass |
| 1706 | 41 | mugging ×2 arrested, traffic carjack arrested | 0 / 0 | 5 / 5 / 3 | 17.5 / 17.6 | Pass |

**Outcome mix (9 incidents, 15 min).** Each seed produced 3 incidents, and all 9 reached a pursuit.

| Type / variant | Committed | Arrested | Escaped | Suspect killed | Abandoned | Stopped box / PIT | Foot chase bailed / disabled |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| mugging | 6 | 5 | 1 | 0 | 0 | | |
| carjack / parked | 2 | 1 | 1 | 0 | 0 | 0 / 1 | 1 / 0 |
| carjack / traffic | 1 | 1 | 0 | 0 | 0 | 1 / 0 | 0 / 0 |

- **No hard episodes, no errors, no abandoned incidents.** `abandoned-after-pursuit` stayed at 0 episodes, and none of the 9 incidents ended `abandoned` after a dispatch either. The rare case seen earlier did not recur in 9 incidents. The rule is in place and was exercised only in a controlled test sequence.
- **One soft anomaly.** Seed 1705 at 193.1 s: `pedestrian-10` (role `police`, state `flee`) stood still for 10 s, `stuck`, during the foot chase of `incident-2`. Rate 0.37 per agent-hour against a limit of 12. An officer rig sitting in the pedestrian `flee` state is the thing to look at if it recurs.
- **Parked refills happened.** Seed 1704 took a parked car at 168 s and parked `aster-11` at 249 s; seed 1705 took one at 68 s and parked `aster-11` at 149 s (81 s each, inside the 52–98 s window of the MEDIUM refill delay). Seed 1706 had no parked carjack. The kerb count returned to nine each time. The browser smoke `node scripts/crime-smoke.mjs --types=refill` also confirmed that a quick-load restores the saved parked set (stolen car back at its slot, the refilled car gone).
- **Debris** stayed at 0 (cap 10) and all runs passed the harness's frame and growth limits.
- **Coverage is thin.** At MEDIUM there is one incident at a time, about one every 100 s, so 15 minutes gives 9 incidents. The mix is dominated by muggings (6 of 9). The 35 % parked-carjack share and traffic carjacks need several more seeds, or a HIGH soak, before a rate for `abandoned-after-pursuit` means anything.
- **Refill with a stolen car left near its slot.** The first browser run of the refill smoke never refilled because the arrested thief's car stayed within 8.5 m of its own slot and the other nine kerbs were occupied. Refills now draw from a pool of 24 kerb spots (the first ten unchanged), which fixed it.

### Confirmed gameplay glitch

- **Post-mugging pedestrian snap.** MEDIUM, seed `1704`, about **279.30 s**, `pedestrian-9` generation 4, during `incident-3`. The suspect moved from `[7.04, 0.16, 55.50]` to `[-6.30, 0.16, 56.36]` in 0.25 s as it switched from idle to flee. The crime committed at 277.93 s. The flight recorder measured 53.43 m/s. The movement is consistent with re-entering sidewalk steering with the edge used before the scripted approach. See `2026-12-01T23-20-13.379Z/report.html` and `anomaly-11.png` under the same run directory.

- **Same snap on LOW.** Seed `1704`, about **298.75 s**, `pedestrian-9` during `incident-3`. The suspect moved from `[-1.65, 0.16, -7.30]` to `[6.54, 0.16, -7.91]` in 0.25 s as it switched from wander to flee after committing the mugging at 297.16 s. The flight recorder measured 32.83 m/s. See `2026-12-01T23-25-32.518Z/report.html` and `anomaly-3.png` under the same run directory.

### Rule tuning

- The eight MEDIUM stuck hits were signal queues. Each stopped follower was 6.45 m from the car ahead for part of its recorder history, matching the 4.65 m car length plus the 1.8 m IDM minimum gap. The original classification used a braking cap that still allowed motion at that gap. The tuned rule reads the gap and leader speed in the traffic system and stores them alongside permit status and lane ID.
- The two roadway hits at 179.30 s and 276.88 s came from scripted crime movement during pursuit and approach. The tuned rule exempts intentional scripted road use while continuing to watch those actors for stalls and invalid transforms.
- LOW had two remaining queue false positives at 118.58 s and 295.25 s. Both physical followers were stopped behind a same-lane leader waiting at a signal, with recorded bumper gaps of 2.19 m and 2.06 m. The final tuning allows 0.60 m above the IDM minimum for physical followers and retains the 0.25 m allowance for kinematic cars. That covers both measured gaps.
- The first MEDIUM police unit spent roughly 75 s reaching the moving suspect, including two signal waits, then completed the response. The dispatch budget allows 90 s and the watchdog accepts ambient arrival and resolution events.
