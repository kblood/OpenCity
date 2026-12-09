# C13 weather

Briefed as "C13"; the GOALS row is **C17** because C13 (accessibility), C14, C15 (water) and C16 (characters) were taken.

OpenCity's weather is the GameSystems `extensions/weather` extension (engine-free core plus three.js adapters, documented in
[GameSystems docs/weather_system.md](https://github.com/kblood/GameSystems/blob/main/docs/weather_system.md)). OpenCity keeps one thin
file, `src/game/time-weather.js`, which owns the day clock, the sun, moon and sky colours and wires the extension in. The old
clear / overcast / rain `timeWeather` is gone.

## What it does in the game

| Kind | Look | Roads | Other |
|---|---|---|---|
| clear, cloudy, overcast | sky and hemisphere light darken with cloud cover | dry | |
| rain | GPU rain streaks and splash rings around the camera, fog 0.08 | wet sheen, puddles that grow and dry | pedestrians walk 18 % faster, up to a third fewer on the street |
| storm | heavier rain, wind-slanted, fog 0.14, lightning flash and delayed thunder | puddles | |
| fog | full fog pulls the far plane to 16 % and the near plane to 3 % of the clear-day range; sky and distant buildings fade into the fog colour | damp | |
| snow | GPU snow flakes, cold sky | snow cover builds on roofs, pavement and road | |

- **Automatic** is the default: a seeded schedule (`?weatherSeed=`, default 1704) moves between kinds with 8 s eased blends.
  `?weather=<kind>` pins a kind, `?weatherAuto=1` returns to the schedule. The navigation menu has an "Automatic" entry and every kind.
- **Y** cycles the kinds (Shift+Y backwards) and says which one in the vehicle message line.
- **Grip**: `timeWeather.grip()` is `system.gripScale('asphalt')` and goes to `dynamics.setSurfaceGrip(...)` in `vehicles/index.js`.
  A soaked road with puddles is 0.83, a snowed-over one about 0.55–0.6. It scales the tyre limit and the brake force, so stopping
  distance grows with it. Kept small on purpose ("subtle").
- **Fire, shelter**: `system.fireSuppression()` is available to the fire lane; pedestrian density uses `shelterUrgency()` (`timeWeather.density`).
- **Saves**: checkpoint stores the kind (`auto` or a kind) and restores it with `{ immediate: true }`, so a loaded game has settled surfaces.

## What was wired where

| File | Change |
|---|---|
| `src/game/time-weather.js` | New. `createTimeWeather(...)` builds the weather system, environment tint, wet-surface hook and precipitation, and keeps the day clock. It adds the moon and ambient light once and flashes only existing lights (hemisphere, ambient, moon; never the sun, whose shadow cache keys on its intensity). |
| `src/game/main.js` | Creates it with the camera and tier, passes `wet` to the city view, applies fog through `applyFog`, adopts it into the host (`attachHost`), prewarms the precipitation programs before the city warm-up, `Y` cycle, `setEnvironment({weather})` for tests, `window.__opencity.weather`. |
| `src/game/city/view.js` | `createCityView(scene, city, { wet })`: the wet hook is applied once, before the first render, to the city, markings, asphalt, landmark and facade materials. Landmarks use a `uWeatherFog` uniform so far buildings fade in fog. The old asphalt roughness hack is used only without a wet hook. |
| `src/game/vehicles/index.js` | Per-frame `setSurfaceGrip(timeWeather.grip())`. |
| `src/game/vehicles/checkpoint.js`, `navigation/menu.js` | The kinds list. |
| `tools/sync.mjs` | Adds `weather` to the synced extensions. |
| `scripts/c13-weather-smoke.mjs` | Player-view shots, uncapped A/B, brake test, program-count checks. |

## A7g: nothing compiles or lights up at runtime

- The wet-surface patch is `onBeforeCompile` applied once before the first render, with all weather code always present and gated by
  shared uniforms (`uWxWet`, `uWxPuddle`, `uWxSnow`, `uWxMode`, `uWxTime`, `uWxSky`). A weather change only moves uniforms.
- Rain, snow and splash draw as three instanced meshes with shader-computed motion; `prewarm()` compiles them (visible for one
  compile only) during activation.
- The light count never changes. Lightning scales the hemisphere, ambient and moon lights that already exist.
- Programs, measured on the hardware GPU through the weather kinds: HIGH 161 and MEDIUM 161 stay at 161 across clear, rain, storm,
  fog and snow (`test-results/c13/final`, `all3`). LOW and MINIMAL grow by 2–3 programs at the first dusk **or** the first rain or fog,
  the same amount as an ordinary dusk with clear weather (`test-results/c13/lamps`: MINIMAL 172→175, LOW 204→207 at 23:00, clear). So the weather
  adds nothing; it is the lamps and beams path (`lampsOn`, which rain, snow, fog and storm turn on as the old rain did) compiling
  its lit variants on first use at those tiers. Open item for the lighting lane: prewarm that path on LOW and MINIMAL.

## Quality tiers

| Tier | Rain | Snow | Splash rings | Wet surfaces | Notes |
|---|---|---|---|---|---|
| HIGH | 2000 streaks | 1300 | 140 | level 3: sheen, puddle noise, snow cover | |
| MEDIUM | 1100 | 760 | 56 | level 2 | |
| LOW | 520 | 420 | none | level 1 (darkening and snow tint) | |
| MINIMAL | none | none | none | none | sky tint and fog only, so rain on MINIMAL is a grey dim and fog |

## Evidence

All shots are chase-cam screenshots from the real game, real keys, hardware GPU (`OPENCITY_SMOKE_GPU=1`), the car parked in the plaza
at 14:00 so the weather, not a crash, is in frame.

- `test-results/c13/final3-high/high-<kind>.png` (clear, cloudy, overcast, rain, storm, fog, snow) and `final3-medium/medium-<kind>.png`
  (clear, rain, storm, fog, snow): after the last shader tuning. `final2/{low,medium,minimal}-<kind>.png` (clear, rain, storm, fog, snow)
  covers LOW and MINIMAL, which the puddle tuning does not touch. Each folder has a `report.json` (programs, draw calls, triangles,
  particles per shot).
- `docs/evidence/c13/` keeps nine of them in the repository (HIGH clear, rain, storm, fog, snow; MEDIUM storm and snow; LOW rain; MINIMAL storm).
- `test-results/c13/night-minimal`: MINIMAL at 23:00 in clear, rain, fog and snow.
- Earlier iterations: `test-results/c13/all`, `all2`, `all3`, `final`, `final2-high` (before the rain streak, splash and puddle tuning).

What the screenshots showed and was changed because of it:

- Rain streaks were too faint: longer (1.1 m), wider, brighter. Splash rings were as big as manhole covers: radius 0.34→0.11 m.
- Fog: the sky, distance and the near road fade together; the landmark shader needed its own fog uniform because it ignored scene fog.
- Puddles first covered half of the road in big soft white patches that read as snow. They are now smaller, cover about a fifth of a soaked
  road at most, reflect a third as much sky, and the ripple rings are half as bright (GameSystems b9056f8).

## Frame time

Uncapped Chrome on the hardware GPU (`--disable-frame-rate-limit --disable-gpu-vsync`), the car shuffling back and forth on the plaza street
so the render is continuous. The machine is shared with other lanes, and the same build measured 7.9 ms in one run and 18.2 ms in the next,
so the only comparisons that mean anything are the ones whose two arms share a session or a job (mean ms per frame, clear → weather):

| Run | Tier | Clear → weather | Delta |
|---|---|---|---|
| RTX 5090, one session, 4 alternating rounds of 6 s, storm | HIGH | 3.16 → 3.13 | −0.03 |
| same | MEDIUM | 2.71 → 2.64 | −0.07 |
| RTX 3080 Ti, one session, 4 rounds, rain (`ab-3080-new-rain`) | HIGH | 15.8 → 16.5 | +0.7 |
| same | MEDIUM | 15.1 → 15.5 | +0.4 |
| RTX 3080 Ti, old rain, same method (`ab-3080-legacy-rain`, the build before C13) | HIGH | 9.3 → 9.9 | +0.6 |
| same | MEDIUM | 10.0 → 12.0 | +2.0 |
| 3 more old-rain runs (`abH-legacy-*`, `ab3080-legacy-*`) | HIGH / MEDIUM | +1.7, +3.1, +1.7 / +5.9, +5.7, +2.3 | |
| new rain, the same, on the C13 commit only (`abH-after-*`) | HIGH / MEDIUM | +3.7, +0.4 / +1.5, +1.6 | |

- The new weather costs about what the old rain did (a fraction of a millisecond to a few on a loaded machine) and nothing measurable
  on the 5090. A storm on the 3080 Ti showed +8 ms once (`ab-3080-new-storm`), but its clear phases ranged 15–23 ms in that same run, so it
  is load, not the storm.
- Clear weather before vs after (`build-ab-high`, `build-ab-high2`: the two builds alternated in one job, HIGH, mean ms, only the runs that
  were not drowned by other lanes' load): before 8.6, 5.7 and 7.9–8.1 (`abH-legacy-*`); after 7.6, 7.7 and 10.7. Both builds also had
  runs at 15–27 ms. That is the same spread and no regression I can separate from it. Taking the wet hook out of the after build gave
  7.4 ms against 7.7 ms (`abI-*`, quiet pair), so the always-present wet code costs about 0.3 ms on HIGH. Rain minus clear in the same
  runs: old rain +2.3 ms (`build-ab-high2`), new rain +0.3 ms in the two runs of that job.
- Draw calls and triangles (hardware, `final*/report.json`, HIGH): clear 360–419 calls, 706–718 k triangles; rain 302 calls, 760 k;
  storm 378 calls, 715 k; snow 374 calls, 776 k. Precipitation adds up to three draws; the call count moves with the camera's view, not the weather.
- Programs: HIGH and MEDIUM 161 in every kind (no relink during any weather change).

## Stopping distance

`node scripts/c13-weather-smoke.mjs --brake`: a fresh boot per kind, the sedan launched at 13.5 m/s on the Outer Reach's straight, S held,
speed sampled every animation frame in the page, distance integrated from 11.5 m/s down to the stop (`test-results/c13/brake/report.json`):

| Kind | Grip | Metres to stop from 11.5 m/s (41 km/h) | vs clear |
|---|---|---|---|
| clear | 1.00 | 6.11 | |
| rain | 0.83 | 7.50 | +23 % |
| storm | 0.83 | 7.56 | +24 % |
| snow | 0.64 | 9.06 | +48 % |

Grip is 0.83 on soaked, puddled asphalt and about 0.52–0.64 on a snowed-over road (the road is not fully covered at once). The check
passes: rain longer than clear, snow longer than rain. Subtle on purpose: 17 % less grip in rain, about 7 m for 11.5 m/s.

## Open

- A shared machine makes uncapped frame times noisy (other lanes run on the same GPU). The numbers above are medians over alternating
  clear and weather phases in one session.
- A7g gap on LOW and MINIMAL: the dusk / lamp path links 3 programs at first use (not caused by weather).
- `Water(canal)` and `WaterSplash` shader errors from another lane's water materials show up in the console of some runs; the smoke
  script filters them and reports them as `foreignErrors`.
- `tests/scratches.test.js` fails (3) on another lane's scratch-shader work in progress; every weather test passes.
- The brake test uses the Outer Reach straight and the scratch hook to launch at 13.5 m/s.
- Wind is queryable (`system.wind`) but only the precipitation uses it; flags, trees and smoke could follow it.
