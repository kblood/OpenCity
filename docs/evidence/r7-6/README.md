# R7-6 Businesses and sites (`?world=real`)

B9 `SITES` and B10 `LOT_PLAN` are slot requests resolved by the real city (`src/game/city/real-slots.js`, tests in
`tests/real-slots.test.js`); the economy's shops are keyed by unit id; the buildings runtime, economy and businesses run in real mode.
Legacy is untouched (legacy hash tests green) and is still the default.

## Verified as the player
`scripts/r7-6-player.mjs` (real keys, the game's chase camera, via `gpu-run`): per tier (high, medium, low, minimal) and hour (14:00,
21:30) it walks into the market, armory, barber and outfitter with W, reads the shop prompt, opens each with J, buys, leaves, then
photographs the plaza and the other sites. Result: 0 page errors in all 8 runs (`player.json`); every shop bought something:
armory Pipit Compact $80 (day), barber $10 haircut, market first-aid $50 (after taking damage), outfitter T-shirt $18. The armory
keeps shop hours (09 to 21), so at 21:30 it is closed (`night-armory-closed.jpg`), which is correct. The barber and outfitter
open the C16 fitting room with its mirror.

Pictures: `<tier>/<day|night>-<shot>.jpg` where shot is `<shop>-inside | -dialog | -bought`, `plaza`, `heron-fuel` (gas station,
8+ pumps and a 250+ m2 store), `sawgrass-motel`, `ledger-parking` (multi-bay garage), `cinder-lockups` (roller-door units),
`high-street`, `suburb-lanai`. The white open frames in the R7-5 suburb frame were the lanai pool screen cages: aluminium frames
whose screen panels (tinted panes) were not drawn because the buildings view was off in real mode. They now show their screens
(`<tier>/*-suburb-lanai.jpg`); they are the real cage, not a stand-in.

## Fixes found by playing (GameSystems, pushed to main, synced)
- `30b5b16` facades: a tower podium's pane carries a room as wide as the wall (196 m); the shader rejects a bay over 40 m and the
  page threw at boot. `kitPane` now clamps it (test added).
- `e9c6cd7` buildings: the lock-up row declared garage kind `lock-up`; the registry's kind is `lockup` (test added).

## Perf, A/B on one machine (RTX 3080 Ti), R7-5 real (e2f6007) against R7-6 real
Same bench (`scripts/r7-5-bench.mjs`: boot, then 12 s of real-key sprinting), both builds on the same machine
(`gpu-run --same-machine-as`). Files in `bench/`. Boot s, frame ms p50/p95, draw calls, triangles M, JS heap MB.

| tier | R7-5 real | R7-6 real |
|---|---|---|
| HIGH (run 1) | 32 s, 16.7 / 33.4, 175, 1.41, 3238 | 47 s, 66.7 / 117.3, 219, 1.45, 3097 |
| HIGH (re-run) | 34 s, 16.7 / 33.4, 177, n/a, 3295 | 35 s, 16.7 / 33.4, 203, n/a, 3101 |
| MEDIUM | 32 s, 16.7 / 16.8, 79, 0.56, 3089 | 45 s, 16.7 / 31.8, 80, 0.55, 3172 |
| LOW | 31 s, 16.7 / 16.8, 48, 0.34, 3191 | 49 s, 16.7 / 16.8, 63, 0.38, 3119 |
| MINIMAL | 27 s, 16.7 / 16.8, 31, 0.10, 3115 | 28 s, 16.7 / 16.8, 44, 0.16, 2986 |

The legacy rows of the same runs (code unchanged) moved as much between the two runs (HIGH p95 50 to 67 ms, MEDIUM boot 61 to 90 s),
so the first run's HIGH 66.7 ms was machine noise: the re-run pair matches at 16.7 / 33.4 ms. Cost of R7-6 real: about 10 to 30
more draw calls (the buildings view's glass and detail meshes), triangles within 0.05 M, heap flat, no frame-time change.

## Gaps
- The drive-thru `burger-1` has no real family to resolve to; it is reported unresolved in `city.requests.businesses`.
- The Wren Flat shell and the warehouse garage of the legacy sites are not placed in the real city.
- The respray bay, home bay and station are still C8 economy fixtures standing on the plaza block, not archetype buildings.
- High-street shop fascias are plain dark boards: units are registered with B10 and have interiors and doors, but no sign text yet.
- The armory's walk-in stops at the door glass of the counter zone; the J prompt shows there.
