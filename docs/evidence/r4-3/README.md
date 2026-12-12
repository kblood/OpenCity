# R4-3 Fast first load: evidence

Goal: the first start of the built game (`npx vite build`, served by `vite preview`) reaches "Click to look around" (the entry
button, the game's *playable* point) at least 40 % sooner, with no visible change at spawn, in `?world=legacy` and `?world=real`.

**Result: the target is not met on the merged tree, so R4-3 stays unticked in `docs/milestones/0.4.md`.** On the lane's own
tree (before master's R4-5 landed) the cold start was 41 % (legacy, means) and 31 % (real) faster; after merging master the
same changes measured only 5 % (legacy) and 26 % (real) faster than master itself, on a machine that was noisy for most of the
session. Both sets of numbers are below, with the raw files in `data/`. What shipped is real and safe (gate 16/16 in both worlds,
unit suite 639/639), but it is not the 40 % the brief asked for.

## How it was measured

`scripts/r43-load-bench.mjs` (all runs through `scripts/gpu-run.mjs --lane=r4-3 --local`, one at a time, on this PC's RTX 3080 Ti,
never SwiftShader): a **cold** run uses a fresh Chrome profile (nothing cached), a **warm** run relaunches with the HTTP cache of
the cold run. It records first frame (`OpenCity first frame`), playable (entry button enabled), bytes and requests, long tasks,
and the page's own `OpenCity …` performance measures (boot stages and the activation warm-up). `--hitch-s 60` watches
`requestAnimationFrame` gaps for the first 60 s. `scripts/r43-summary.mjs` makes the tables. `scripts/r43-spawn-shots.mjs` takes the
spawn view on every tier and `scripts/r43-image-diff.py` makes the before | after | difference sheets.

The PC was shared with other lanes' jobs and a game running in the background for hours; the same build moved between 47 s and
107 s cold from one run to the next. Because of that I A/B in one lock slot, interleaved (master, final, master, final …), and show
every run, not only a mean.

## Before / after: the lane's own tree (before master's R4-5 merge)

Baseline = master at the start of the lane (`dist-base`); new = commit 8abd978e (`dist-t9`, gate throttle 1000 ms). Same machine, n = 3
per side, seconds to playable (`data/fin-*`, `data/t9-*-b*`).

| World | | Before (3 runs) | mean | median | After (3 runs) | mean | median | Change (mean / median) |
|---|---|---|---|---|---|---|---|---|
| legacy | cold | 97.6 / 80.3 / 77.2 | 85.0 | 80.3 | 50.9 / 47.4 / 51.7 | 50.0 | 50.9 | **-41 % / -37 %** |
| legacy | warm | 55.5 / 56.2 / 51.4 | 54.4 | 55.5 | 32.3 / 28.6 / 31.2 | 30.7 | 31.2 | -44 % / -44 % |
| real | cold | 72.9 / 73.9 / 101.1* | 82.6 | 73.9 | 51.4 / 52.1 / 50.4 | 51.3 | 51.4 | -38 % / -30 % |
| real | warm | 51.7 / 51.7 / 141.1* | 81.5 | 51.7 | 32.5 / 33.4 / 37.0 | 34.3 | 33.4 | -58 % / -35 % |

\* the third baseline run in each real row ran while the machine was overloaded (141 s warm, 191 hitches). Against the two clean
baseline runs the real change is cold -30 %, warm -34 %. Bytes and requests are unchanged (about 110 MB / 600 requests cold at playable
legacy, 115 MB / 609 real; 0 MB warm). First frame is unchanged (about 25 s cold): the boot is not where this lane gained.

## Before / after: after merging master (R4-5, BUS-2, L1-perf2 …)

Baseline = master `40d6cbac` (the master I merged), new = the lane's final tree (`56ab0c40` + merge), interleaved in one slot,
n = 3 per side (`data/cmp-*`).

| World | | master (3 runs) | mean | median | lane (3 runs) | mean | median | Change (mean / median) |
|---|---|---|---|---|---|---|---|---|
| legacy | cold | 97.2 / 105.6 / 77.2 | 93.3 | 97.2 | 68.9 / 107.5 / 89.1 | 88.5 | 89.1 | -5 % / -8 % |
| legacy | warm | 45.3 / 70.2 / 50.3 | 55.3 | 50.3 | 40.8 / 64.7 / 40.3 | 48.6 | 40.8 | -12 % / -19 % |
| real | cold | 85.0 / 108.0 / 107.4 | 100.2 | 107.4 | 72.6 / 71.6 / 77.8 | 74.0 | 72.6 | -26 % / -32 % |
| real | warm | 54.5 / 52.5 / 49.7 | 52.2 | 52.5 | 47.8 / 43.0 / 48.1 | 46.3 | 47.8 | -11 % / -9 % |

The legacy rows are dominated by one slow run on each side (a 105 and a 107 s run where the GPU process was busy elsewhere: the
`effects compile` wait was 27 s instead of 0.5 s). The best lane run (68.9 s) against the best master run (77.2 s) is -11 %. I do not
claim more than that. Two earlier interleaved sets on the merged tree were taken while a game was running on the PC (base cold
125-138 s, hundreds of hitches); they are kept out of the tables because even the baseline was twice its quiet value.

## Where the time went (from the page's own measures)

Cold start on the baseline, about 85 s on this PC:

1. **Boot to the first frame, about 25 s.** Physics 2.3 s, player/combat/life 4-5 s, weather and water programs 8 to 14 s, city tile
   programs 5 to 15 s (the shader compiles queue in the GPU process, so they do not run faster in parallel).
2. **The activation gate, about 55 s.** The entry button waits for `warmActivation` (compiles and draws every actor and vehicle model
   at every LOD, in batched and merged variants, plus the scratch and cracked-glass variants and an impostor bake). Measured pieces:
   the vehicle compile waits, the actor draws (6 to 11 s), pauses between slices (timers queue behind game frames), and the damage
   variants, about 40 % of the gate.

What changed:

- **Vehicle programs link in parallel.** The vendor generator cleared each staged root when it resumed, so every variant compiled
  one after the other. GameSystems `warmRoots(quality, signal, { retain })` keeps the roots until `release()`, and the warm-up
  queues all `compileAsync` calls first and draws afterwards (-13 %). GameSystems 46b9966.
- **The loading screen draws once a second.** While the entry button waits, the game loop draws one frame per second (`?gateFrameMs`,
  default 1000, `0` = every frame). The warm-up's timers and draws no longer queue behind frames (-13 %). The picture behind the entry
  panel updates once a second until the button opens; the 250 ms setting was about 5 s slower on the legacy warm mean, and 1000 ms was the
  most consistent over 6 runs.
- **Damage variants after entry (the largest part, about -25 %).** The scratch and cracked-glass variants are only needed after a
  crash. `warmRoots(..., { phase: 'base' | 'damage' | 'all' })` (GameSystems 663d19a) lets the gate wait for the base roots and warm the
  damage roots gently once play has started. `?damageWarm=gate` restores the old behaviour.
- **Models are prefetched** while the combat boot stage runs (`vehicles.prefetchModels`), and Jolt physics loads the 2 MB streamed
  wasm (alias `jolt-physics` to `jolt-physics/wasm` in `vite.config.js`) instead of a 3.6 MB base64 string.
- **City tiles and water.** The city-tile warm compiles each bundle before drawing it and the water prewarm runs alongside the city
  tile stage. In the numbers this was a small gain (the shader links share one GPU process).
- **Far city tiles wait for the entry button (R4-5 interaction).** After merging master, R4-5's background tile preparation
  (`prepareRoot`, tiles outside the first frame) shares the main thread and the GPU process with the gate; one run showed 17 s of
  `upload draw` that was mostly tile preparation. `tilesMayPrepare` is now released when the entry button opens (`activationGate` off
  or the 90 s cap releases it as well). The spawn view is unchanged because the near tiles are still prepared at boot.

## Trade-off: first-minute hitches

Moving the damage variants after entry makes them compile during play. Frames over 50 ms in the first 60 s after the page loaded, per run:
before about 0 to 4, none over 100 ms; after about 2 to 9, of which 1 to 3 over 100 ms (longest 217 to 910 ms in single frames,
which look like GPU-process compile stalls; the warm-up's own main-thread stalls measure under 40 ms). On the merged tree: master
0 / 7 / 0, lane 0 / 25 / 0 cold in legacy, and warm 3 / 5 / 4 against 0 / 2 / 0. It is a small, real cost; `?damageWarm=gate` removes it
and costs about a quarter of the gain.

## Spawn shots

`shots/<world>-<tier>.jpg` is `before | after | difference x8` for the 4 tiers (MINIMAL, LOW, MEDIUM, HIGH) in both worlds, before = master
`40d6cbac`, after = the final tree (`shots-lane/` is the same against the lane's starting master). I looked at every one: the only
difference in all of them is where the walking pedestrians are in their stride (they move between the two page loads), plus a small HUD
element (top left). Mean absolute difference per picture is 0.06 to 3.5 (of 255), the larger ones from pedestrians
standing in the middle of the picture. Look at `shots/real-low.jpg` first: it has the largest difference and it is entirely the
three pedestrians' walk phase.

## Tests

- Unit suite `node --test --test-concurrency=3`: 639 / 639.
- `npm run lint`: 0 errors (29 warnings, none in files this lane touched).
- `npm run sync -- --check`: 0 problems against the lock (GameSystems 663d19a).
- `npm run gate`: 16/16, both worlds, on the final tree (boot, walk, drive, shop buy, bus, wanted and chase, swim, no page errors).
- GameSystems `webxr-demo/tests/vehicle-render.test.js`: 19 / 19 with the `retain` and `phase` assertions.

## Gaps

- The 40 % target is met only on the lane's own tree, not on master as it is now. The cold start is about 50 s of which 25 s is the boot
  to the first frame (programs for the water and the city tiles queue in the GPU process) and 20 to 25 s is the gate. The next
  step is the boot: water and city programs are about 20 s of it, and a program cache or fewer variants is the way to cut that.
- The hitch trade-off above.
- Numbers on this PC move by 2x with background load; the farm's 5090 would give steadier ones for a re-check
  (`--same-machine-as` keeps a before/after pair together).
- The lock bump to 663d19a pulled in other lanes' GameSystems changes (far-field aviation lights now sit on the building's top piece).
  `tests/far-field.test.js` follows master's wording.

## 5090 re-check

The earlier tables were taken on a noisy PC, so I re-measured on the farm's RTX 5090 (DESKTOP-N09QOSU), the same bench (`scripts/r43-load-bench.mjs`,
`--world legacy|real --quality HIGH --net none`, one `gpu-run` job per step group, no hitch watch) and the same metric: seconds to playable
(entry button enabled), cold = fresh Chrome profile, warm = relaunch on that profile's HTTP cache.

- **Before** = `9532d822`, the master the lane merged (second parent of the R4-3 merge `b8a81f9e`; its first parent `e073871b` is the lane's own side,
  so `b8a81f9e^1` is not the baseline). **After** = `b8a81f9e`. Detached worktrees, `node tools/fetch-vendor.mjs` in each; each job built the tree itself on the runner.
- Six jobs, interleaved B A B A B A, every one pinned with `--machine=DESKTOP-N09QOSU` and (from the second) `--same-machine-as`: before `jmxgt8bx8fe9c`
  (1 rep), `jmxgxkm5lbc83` (3), `jmxh0uy110e9f` (3); after `jmxgug0yrfcab` (1), `jmxh09xyc2ae7` (3), `jmxh1bjdv5638` (3). Each job is 3 steps
  (build, legacy, real). The queue on the shared 5090 held each job for 30 to 90 minutes, so reps were packed into fewer jobs: n = 7 per side per cell
  (1 + 3 + 3), still interleaved at job level. Raw files: `data/rtx5090-{base,after}-<job number>-<world>.json`, table input `data/rtx5090-summary.json`.

Seconds to playable, n = 7 per cell:

| World | | Before mean | median | After mean | median | Change (mean / median) |
|---|---|---|---|---|---|---|
| legacy | cold | 14.36 | 14.30 | 12.78 | 12.79 | **-11.0 % / -10.5 %** |
| legacy | warm | 9.57 | 9.40 | 8.67 | 8.57 | -9.4 % / -8.8 % |
| real | cold | 16.87 | 16.60 | 15.13 | 14.54 | **-10.3 % / -12.4 %** |
| real | warm | 11.03 | 10.74 | 9.57 | 9.34 | -13.2 % / -13.1 % |

Runs are steady (cold legacy before 13.3 to 15.2 s, after 12.2 to 13.4 s), so the difference is real, but it is small.

**The 40 % cold target is not met on the 5090: about 10 to 12 % in both worlds.** First frame is unchanged (about 7 s legacy, 6.5 s real). Bytes and
requests at playable are the same as before (about 103 MB / 217 requests legacy, 108 MB / 226 real, cold).

Why the gain is so much smaller than on the 3080 Ti PC (41 % / 31 % on the lane tree, 5 to 26 % merged): the whole cold start here is 13 to 17 s against 70 to
100 s there, so the gate's shader-compile queue, which R4-3 shortened, is a small part of it. A fresh Chrome profile also does not clear the NVIDIA driver's
own shader cache, so the "cold" compile cost on this machine is likely lower than on a clean install. I did not clear it, so treat these as
"fresh browser profile on a warm driver cache". The 40 % goal is not reached on either machine on the merged tree; R4-3 stays unticked.
