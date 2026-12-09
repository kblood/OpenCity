# B2 sound pass

Use **Sound** on the entry panel to adjust the seven levels. Press **M** to mute and **H** for the horn while seated. Settings are stored per browser origin.

OpenCity runs every cue through one GameSystems voice pool after the first input gesture. The mixer retains the weapon envelopes as procedurally generated buffers. Vehicle, pedestrian and traffic events carry presentation data to the mixer. The city bed uses separate traffic and wind layers and fades as activity drops. Gunfire and explosions briefly lower the vehicles and ambience buses.

| OpenCity tier | Voice cap | Nearby traffic engines |
| --- | ---: | ---: |
| HIGH | 48 | 4 |
| MEDIUM | 32 | 2 |
| LOW | 16 | 1 |
| MINIMAL | 8 | 0 |

All tiers retain player sounds. The capped pool lends slots across buses and steals lower-priority slots under load. A positioned loop caches its obstruction ray for 220 ms. A blocked source loses 20 dB and receives low-pass filtering. The active loop expiry timer stops when its last loop expires. Before unlock, OpenCity creates no Web Audio context.

The full mixer, lower-tier filters and 8-voice MINIMAL cap depend on GameSystems branch `feature/sound-pass`. From this workspace, run `$env:GAMESYSTEMS_DIR='../temp/gs-sound'; npm run sync` before building until the coordinator merges the extension. The parent revision of the imported procedural OGGs and their hashes are recorded in [the asset manifest](../public/audio/manifest.json).

## Hardware capture

The verified production run used Chrome with ANGLE Direct3D 11 on an NVIDIA GeForce RTX 3080 Ti. Jolt and the default MEDIUM tier handled the drive and both crashes. The walking check used MINIMAL and the pursuit check used HIGH. The test staged stationary cars and sent ordinary keyboard and mouse events through the game. It captured the Chrome audio graph, source gain and destination RMS for each scenario. It also checked the Sound slider and mute storage using real keys. [Web Audio trace](../test-results/b2-audio-verified/report.json)

| Run | Audio observed in the trace | Peak destination RMS |
| --- | --- | ---: |
| Walk | Three concrete strikes and two asphalt strikes. Wind and traffic-bed buffers ran underneath. | 0.029 |
| Drive | Hinge and latch, engine, two-tone horn and tyre squeal. RPM reached 4,118 during this pass. | 0.124 |
| Parked-car impact | The hard metal cue fired at 0.516 source gain. | 0.081 |
| Wall impact | The car shifted from first to second before impact, reaching 5,558 RPM. The hard concrete cue fired at 0.747 source gain and a large pane shatter fired at 0.377. | 0.082 |
| Pursuit | The shot, civilian scream and spatial siren all reached the mix. The wanted system entered pursuit and the siren started at 0.715 source gain. | 0.177 |

Source gains are measured after the bus level and before sample trim, distance, occlusion and master gain. RMS measures the combined signal presented to the destination and includes any overlapping cues.

| Tier | Idle mix CPU over 800 ms | Chrome audio render capacity | Idle active voices and extra occlusion rays |
| --- | ---: | ---: | --- |
| HIGH | 0.10 ms | 0.0011% | 0 / 0 |
| MEDIUM | Below timer resolution | 0.0015% | 0 / 0 |
| LOW | 0.20 ms | 0.0019% | 0 / 0 |
| MINIMAL | 0.10 ms | 0.0007% | 0 / 0 |

The screenshots show the car crossing the plaza, the wall contact with a damaged and burning engine, and the player at a one-star intersection after the shot. A separate 40 km/h car-impact run included side and rear orbit views. The orbit screenshot shows the overturned player car and the other car beside it. That supplementary script timed out setting up its wall run. The dedicated sound smoke captured the wall impact after opening a fresh page.

The first capture exposed loop restarts during delayed frames. The verified run recorded one engine start per drive and one siren start during the pursuit. An intermediate parked-car fixture sent the entry key before the prompt appeared and timed out. The verified fixture waits for the prompt.

The synth uses a deeper truck pulse and introduces sputter as engine damage increases. Sustained tangential contact drives the scrape loop. The siren cycles wail, yelp and hi-lo with a radial-speed pitch adjustment. The captured pursuit verified the spatial siren in the mix. It did not cover each siren pattern or isolate the scrape loop.

## Regression checks

- OpenCity `npm test` passed 346 tests after sync with the sound branch.
- GameSystems passed all 28 audio tests. The saturation fixture filled each tier to its configured cap, rejected an extra lower-priority source, then stole a slot for a higher-priority source while keeping the active count capped.
- The production build and the full hardware browser smoke passed. The browser report recorded 55 checks, all four quality tiers and zero browser errors. [GPU smoke report](../test-results/opencity/report.json)
- The hardware crime smoke passed carjacking, mugging, pursuit, PIT, parked theft, tyre stop, both suspect-killed cases and repeated refills with quick-load. [Crime smoke report](../test-results/crime/report.json)
- The 300-second MEDIUM city loop at seed 1704 passed on the repeat at 16.8 ms p95 with zero anomalies, dropped telemetry events or browser errors. The first run recorded one soft dispatch timeout. Both runs had zero hard anomalies. [Passing city loop](../test-results/city-loop/2026-12-03T08-33-56.741Z/summary.json) · [First city loop](../test-results/city-loop/2026-12-03T08-26-46.803Z/summary.json)

Voiced barks, police radio and car radio are follow-up work.
