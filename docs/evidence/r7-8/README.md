# R7-8: anchors and fixtures

`city.anchors` is a frozen map of named points that resolves in both worlds (`?world=legacy`, the frozen fixture, and `?world=real`).
Each anchor has a kind, a position, a heading and sometimes a `ref` (a business slot id, a transit stop id or a lane id).
Built by `src/game/city/anchors.js`, attached to the city by `generateLegacyWorld` (legacy) and `generateRealCity` (real).

Kinds: `walk` (on foot, on a slab or road), `drive` (a car's lane spot), `shore` (dry ground by water), `swim` (inside the water), `view` (a camera spot).

Test hooks: `__opencityTest.world`, `.anchors()`, `.anchor(name, {dx, dz})`, `.goto(name, {dx, dz, yaw})`, `.carAt(name, options)`.

## Guarantees (unit tests)

- `tests/anchors.test.js`: every shared name resolves in both worlds with the same kind; every walk or drive anchor is on a slab or road
  and no anchor's standing volume is inside a collider; shore anchors are on dry ground, swim anchors in water, refs are real slot or lane ids; deterministic.
- `tests/legacy-fixture.test.js`: the legacy world (blocks, tiles, districts, collision layout, spawns, economy, sites, business lots, plaza units,
  landmarks, water and the anchors) is hash-pinned. `node tools/legacy-fixture-hash.mjs` prints the hashes. The non-anchor hashes equal master before R7-8.

## Anchor table

| anchor | kind | legacy x, y, z | real x, y, z |
|---|---|---|---|
| spawn | walk | 7.2, 0.16, 20.0 | 227.7, 0.16, 260.3 |
| fixture-yard | walk | 24.0, 0.16, 24.0 | 227.7, 0.16, 260.3 |
| hospital-1 | walk | 7.2, 0.16, 20.0 | 25.0, 0.16, 13.7 |
| plaza-centre | walk | 24.0, 0.16, 24.0 | 73.0, 0.16, 90.8 |
| plaza-market | walk | 21.0, 0.16, 18.7 | 73.0, 0.16, 93.8 |
| shop-market-door | walk | 21.0, 0.16, 23.2 | 73.0, 0.16, 98.3 |
| shop-market-counter | walk | 21.0, 0.16, 28.3 | 73.0, 0.16, 103.3 |
| shop-armory-door | walk | 35.3, 0.16, 23.2 | 103.0, 0.16, 98.3 |
| shop-armory-counter | walk | 35.3, 0.16, 29.1 | 103.0, 0.16, 104.2 |
| shop-barber-door | walk | 29.0, 0.16, 23.2 | 89.0, 0.16, 98.3 |
| shop-barber-counter | walk | 29.0, 0.16, 28.8 | 89.0, 0.16, 103.9 |
| shop-outfitter-door | walk | 13.5, 0.16, 23.2 | 53.5, 0.16, 99.8 |
| shop-outfitter-counter | walk | 16.3, 0.16, 27.9 | 60.9, 0.16, 104.3 |
| shop-gas-1-door | walk | 82.7, 0.16, 13.4 | -89.1, 0.16, -118.6 |
| shop-gas-1-counter | walk | 82.7, 0.16, 19.2 | -92.6, 0.16, -113.3 |
| shop-burger-1-door | walk | 61.6, 0.16, 35.6 | 112.0, 0.16, 138.5 |
| shop-burger-1-counter | walk | 61.6, 0.16, 30.6 | 112.0, 0.16, 153.6 |
| shop-diner-1-door | walk | 79.8, 0.16, 34.6 | 101.0, 0.16, 138.5 |
| shop-diner-1-counter | walk | 79.8, 0.16, 28.8 | 101.0, 0.16, 153.6 |
| shop-bank-1-door | walk | 16.2, 0.16, -13.4 | 90.0, 0.16, 138.5 |
| shop-bank-1-counter | walk | 14.0, 0.16, -19.2 | 90.0, 0.16, 153.6 |
| shop-pharmacy-1-door | walk | 31.8, 0.16, -13.4 | -214.9, 0.16, -551.3 |
| shop-pharmacy-1-counter | walk | 31.8, 0.16, -19.2 | -214.5, 0.16, -543.5 |
| shop-liquor-1-door | walk | 16.2, 0.16, -34.6 | 79.0, 0.16, 138.5 |
| shop-liquor-1-counter | walk | 16.2, 0.16, -28.8 | 79.0, 0.16, 153.6 |
| shop-pawn-1-door | walk | 31.8, 0.16, -34.6 | 68.0, 0.16, 138.5 |
| shop-pawn-1-counter | walk | 31.8, 0.16, -28.8 | 68.0, 0.16, 153.6 |
| shop-corner-1-door | walk | 16.2, 0.16, 61.4 | -89.1, 0.16, -118.6 |
| shop-corner-1-counter | walk | 16.2, 0.16, 67.2 | -92.6, 0.16, -113.3 |
| shop-grocer-1-door | walk | 31.8, 0.16, 61.4 | -360.9, 0.16, -543.4 |
| shop-grocer-1-counter | walk | 31.8, 0.16, 67.2 | -339.7, 0.16, -537.0 |
| shop-volt-1-door | walk | 16.2, 0.16, 82.6 | 57.0, 0.16, 138.5 |
| shop-volt-1-counter | walk | 16.2, 0.16, 76.8 | 57.0, 0.16, 153.6 |
| shop-pizza-1-door | walk | 31.8, 0.16, 82.6 | 46.0, 0.16, 138.5 |
| shop-pizza-1-counter | walk | 31.8, 0.16, 76.8 | 46.0, 0.16, 153.6 |
| atm-1 | walk | 18.0, 0.16, 6.3 | 53.0, 0.16, 91.5 |
| atm-2 | walk | 39.8, 0.16, 35.8 | 105.0, 0.16, 91.5 |
| respray | walk | -16.2, 0.16, 13.2 | 220.7, 0.16, 119.4 |
| police-station | walk | 7.2, 0.16, 11.0 | 234.7, 0.16, 119.4 |
| home-bay | drive | -41.6, 0.16, -36.0 | 231.1, 0.16, 13.1 |
| home-desk | walk | -40.7, 0.16, -40.5 | 234.4, 0.16, 13.8 |
| gas-1-pump-1 | drive | 69.4, 0.16, 10.5 | -96.9, 0.16, -126.7 |
| gas-1-pump-2 | drive | 67.4, 0.16, 10.5 | -106.3, 0.16, -124.7 |
| gas-1-pump-3 | drive | 63.4, 0.16, 10.5 | -96.9, 0.16, -132.1 |
| gas-1-pump-4 | drive | 61.4, 0.16, 10.5 | -106.3, 0.16, -130.1 |
| gas-heron-pump-1 | drive | -160.7, 0.16, -66.3 | -96.9, 0.16, -126.7 |
| gas-heron-pump-2 | drive | -160.7, 0.16, -70.7 | -106.3, 0.16, -124.7 |
| gas-heron-pump-3 | drive | -160.7, 0.16, -75.3 | -96.9, 0.16, -132.1 |
| gas-heron-pump-4 | drive | -160.7, 0.16, -79.7 | -106.3, 0.16, -130.1 |
| garage-wren | walk | -41.3, 0.16, -36.0 | 231.1, 0.16, 12.7 |
| garage-lockups | walk | -133.6, 0.16, -149.8 | -314.1, 0.16, -214.9 |
| garage-warehouse | walk | -112.5, 0.16, -149.3 | -410.7, 0.16, -79.1 |
| garage-ledger | walk | 84.1, 0.16, -53.5 | 245.7, 0.16, 437.6 |
| motel-sawgrass | walk | -213.5, 0.16, -12.0 | -106.8, 0.16, -189.2 |
| bus-stop-1 | walk | 40.8, 0.16, -29.0 | 295.6, 0.16, 293.7 |
| bus-stop-2 | walk | 40.8, 0.16, 67.0 | 227.9, 0.16, 372.0 |
| bus-stop-3 | walk | 55.2, 0.16, -19.0 | 295.6, 0.16, 470.9 |
| bus-stop-4 | walk | 55.2, 0.16, 77.0 | 13.7, 0.16, 187.4 |
| downtown-street | walk | 7.2, 0.16, 20.0 | 295.6, 0.16, 277.7 |
| drive-downtown | drive | -3.0, 0.00, -24.0 | 301.5, 0.00, 316.1 |
| midrise-street | walk | -88.8, 0.16, 116.0 | -304.2, 0.16, 308.4 |
| drive-midrise | drive | -120.0, 0.00, 99.0 | -302.5, 0.00, 314.3 |
| corridor-street | walk | 55.2, 0.16, -172.0 | -275.8, 0.16, -308.8 |
| drive-corridor | drive | 72.0, 0.00, -147.0 | -297.6, 0.00, -372.0 |
| suburb-street | walk | -184.8, 0.16, -76.0 | 265.9, 0.16, -277.2 |
| drive-suburb | drive | -147.0, 0.00, -72.0 | 272.1, 0.00, -351.2 |
| quay | shore | 243.5, 0.00, 40.0 | 608.0, 0.00, 40.0 |
| beach | shore | 243.5, 0.00, -232.0 | 608.0, 0.00, -210.0 |
| swim-bay | swim | 255.5, -2.00, 40.0 | 620.0, -2.00, 40.0 |
| lake | shore | 8.0, 0.00, 168.0 | -321.5, 0.00, 600.0 |
| swim-lake | swim | 24.0, -0.09, 168.0 | -190.0, -0.25, 600.0 |
| viewpoint-high | view | 20.5, 91.70, -56.4 | 509.8, 112.90, 37.7 |

Notes: legacy `midrise-*` is an alias of a downtown spot (the legacy city has no mid-rise district); legacy `corridor` is the industrial
district; in the real world `gas-1` and `corner-1` share a building; `fixture-yard` is the origin scenario fixtures offset from.

## Farm gate

`npm run gate` (or `node scripts/farm-gate.mjs`) builds and runs `scripts/gate-smoke.mjs --world=both` on the GPU farm: one browser, a fresh page per world,
tier MEDIUM, hour 14, real input, and only anchor names for places. `--parts=boot,walk,drive,shop,bus,wanted,swim` selects; exit 1 on any failure.
Last full run: `docs/evidence/r7-8/gate/report.json` (RTX 5090, 16 checks, 0 failures).

## Smoke matrix

| smoke | legacy | real | note |
|---|---|---|---|
| gate boot | pass | pass | hardware GPU, anchors present, no errors |
| gate walk | pass | pass | spawn anchor, sprint 1.8 s |
| gate drive | pass | pass | `carAt('drive-midrise')`, F, W, F |
| gate shop buy | pass | pass | `shop-market-door`, W to the prompt, J, buy, cash falls |
| gate bus | pass | pass | soonest stop, its `bus-stop-N` anchor, F board, ride, F alight |
| gate wanted/chase | pass | pass | 2 stars, units arrive, cleared |
| gate swim | pass | pass | legacy: beach wade and swim; real: wade off the beach (the shelf is long), swim on `swim-bay` |
| b10-business-smoke | pump, ATM, store, drive-thru, pump shot pass; robbery fails | not run to completion | see gaps |
| c14 animals | minimal: feed and dog-bolt fail; low, medium pass; high boot timed out at 40 s (now 90 s) | legacy only | reads `fixture-yard`; `?world=legacy` |
| c16 animals | pigeon `no program linked` check fails on minimal, low, medium (programs +3); everything else passes | legacy only | reads `fixture-yard` |
| city-loop | `--world=legacy` default | `--world=real` starts from `spawn` | the HTML report map is still legacy-only |

## Fixes in this lane

- b10 pump: the smoke waited for the prompt text `Fuelling`, but the prompt is `Stop fuelling`; matched case-insensitively. The J key order in `main.js` was already business before the bus-stop job handler.
- b10 corner store at night: the stick-up earlier in the run can leave it `robbed`; the check is on the 24 hour hours plus open or robbed.
- w2-store-smoke wrote into the committed `docs/evidence/w2`; it now writes under `test-results/w2-store/evidence` unless `OPENCITY_W2_EVIDENCE` names a folder.
- c14/c16 read the plaza from the `fixture-yard` anchor instead of `[24, 0.16, 24]`.

## Gaps

- Smokes still carrying legacy plaza-relative offsets (b9, combat, opencity-smoke, t2-parked, v2-social, crash, passthrough and others) run on `?world=legacy` by default, which is frozen, so they stay valid; they are not yet world-switchable.
- The r7-4/5/6/7a/7b player scripts already derive their spots from the real city data; they were not rewritten to anchor names.
- b10 robbery (the stick-up does not enter `filling` although the aim is on the clerk) and the real-world b10 run (prompt `Corner` never appears at the door) are open.
- Animals: c14 minimal feeding and dog flight, and the c16 shader-program growth (+3 programs when birds first draw) are product behaviour, not positions; not fixed here.
- The collider test covers the generated layout, not runtime props.
