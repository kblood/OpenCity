# M1-C: vehicle rendering and loading as a GameSystems kit

Lane C of `docs/VEHICLE_SYSTEM_DIRECTION_2026-12.md`. OpenCity's vehicle rendering and loading moved into the GameSystems extension
`vehicle-render`; `src/game/vehicles/*` are thin adapters. This was a refactor: the game looks and performs the same.

## What moved

| OpenCity (before) | GameSystems `extensions/vehicle-render/` | OpenCity now |
|---|---|---|
| `visuals.js` (`cacheVehicleModels`) | `renderer.js` `createVehicleRenderer` | adapter: injects the catalog, rigs, service kit, flags |
| `vehicle-batches.js` | `batches.js` | re-export |
| `vehicle-pivots.js` | `pivots.js` | re-export |
| `vehicle-lamp-batches.js` | `lamp-batches.js` | re-export |
| `dent-queue.js` | `dent-queue.js` | re-export |
| `damage-rigs.js` | `rig.js` `partRig` | the model rigs only (the Aster, Vireo, Mote, Halden, truck part names) |
| URL switches (`?vehicleBatch=off` ...) | `flags.js` `renderFlagsFromSearch` | `render-flags.js` calls it with the page query |

The kit also holds `glass.js` (far pane, tinted sky glass, metalness cap), `warm.js` (scratch and cracked-glass shader stages),
`dents.js`, `primitive-car.js` and `wheel-nodes.js`. API and hooks: GameSystems `docs/vehicle_render.md`.

Unchanged on purpose (plan section 13): R1's dynamics and Jolt keys, the B1 and V2 entry / carjack / bail hooks, C9's radio inputs, the damage API
(`visual.impact`, `setDamageStage`, `visualStats`), the dent replay and the scratch format. The renderer returns the same per-car visual object.

## Schema 3 loader (GameSystems `extensions/vehicle`)
`loadVehicleDefinition(json, seats, { validateSchema3 })` accepts `schema: 3`, a strict superset of 2: `class` (`car`, `motorcycle`, `bicycle`,
`boat`, `helicopter`, `plane`, `bus`, `rail`), `platform`, per-part metadata and seat `pose` / `ik` / `role` and friends. The built-in structural check
(`schema3.js`) always runs; pass `validateVehicleDefinition` from `extensions/vehicle-spec` (M0 specs lane) as `validateSchema3` for the full JSON
Schema. Every example of `vehicle-spec` loads (test `vehicle-schema3.test.js`). v1 and v2 definitions load as before and report `class: 'car'`.

## Evidence (all under `test-results/m1c/`, not committed: regenerate with the scripts below)
* `ab/ctl`, `ab/ctl2`: the old code (the pre-extraction tree, built once, captured twice to measure run-to-run noise). `ab/kit`: the extraction.
  56 screenshots each: 4 tiers x (lineup far / mid / near / side, damage-all, 4 cars x front and rear damage, real-key drive and brake).
  Fixed cameras, seed 1704, hour 14. `node scripts/m1c-ab.mjs <tag> <dist>` then `python scripts/m1c-compare.py ctl kit --noise=ctl2`.
* Result: no car, dent, crack, scratch, lamp or paint difference anywhere. Every pixel difference is a moving pedestrian or the fire and smoke
  particles (time driven); the kit differs from the control no more than the control differs from itself on 53 of 56 images, and the other
  three (`high-damage-front-1`, `low-damage-front-0`, `low-lineup-mid`) are fire and pedestrian pixels on inspection
  (`trio-low-damage-front-0.png`, `trio-medium-damage-front-3.png`). Programs and texture counts are identical in all 56 scenes; draw calls,
  triangles and materials vary only as much as control against control (traffic and pedestrian LOD).
* Perf (`scripts/opencity-gpu-bench.mjs --existing-dist`, drive and lineup, 15 s capture, 2 repeats, RTX 3080 Ti, ANGLE d3d11, other lanes also on the GPU).
  Lineup draws and triangles are bit-identical on every tier; drive varies with traffic. Frame p95 sits at the 16.8 ms vsync on both.

| Tier | Scenario | Frame p95 ms (old / kit) | JS p95 ms | GPU p95 ms | Draws / triangles p50 |
|---|---|---|---|---|---|
| high | drive / 1 | 16.80 / 16.80 | 19.20 / 17.90 | 11.70 / 11.94 | 350 / 660543 -> 333 / 645980 |
| high | drive / 2 | 33.40 / 16.80 | 25.30 / 14.60 | 15.60 / 12.52 | 225 / 634109 -> 221 / 637333 |
| high | lineup / 1 | 16.80 / 16.80 | 13.10 / 11.30 | 12.66 / 11.28 | 239 / 996284 -> 239 / 996284 |
| high | lineup / 2 | 16.80 / 16.80 | 11.40 / 12.70 | 11.10 / 11.50 | 239 / 996284 -> 239 / 996284 |
| medium | drive / 1 | 16.80 / 16.80 | 12.60 / 18.30 | 11.52 / 11.51 | 195 / 534903 -> 177 / 490620 |
| medium | drive / 2 | 16.80 / 16.80 | 11.40 / 13.30 | 11.98 / 12.12 | 223 / 582623 -> 217 / 553107 |
| medium | lineup / 1 | 16.80 / 16.80 | 8.60 / 16.10 | 10.32 / 13.08 | 214 / 678970 -> 214 / 678970 |
| medium | lineup / 2 | 16.80 / 16.80 | 8.70 / 10.50 | 10.13 / 9.34 | 214 / 678970 -> 214 / 678970 |
| low | drive / 1 | 16.80 / 16.80 | 12.00 / 10.50 | 8.98 / 11.84 | 157 / 519809 -> 152 / 489037 |
| low | drive / 2 | 16.80 / 16.80 | 16.50 / 12.90 | 10.79 / 9.68 | 254 / 537780 -> 241 / 529229 |
| low | lineup / 1 | 16.80 / 16.80 | 8.30 / 8.70 | 7.78 / 7.89 | 183 / 593783 -> 183 / 593783 |
| low | lineup / 2 | 16.80 / 16.80 | 7.60 / 8.20 | 8.05 / 7.16 | 183 / 593783 -> 183 / 593783 |
| minimal | drive / 1 | 16.80 / 16.80 | 7.30 / 9.20 | 8.20 / 6.97 | 90 / 360901 -> 93 / 363606 |
| minimal | drive / 2 | 16.80 / 16.80 | 7.30 / 7.90 | 8.30 / 7.48 | 90 / 360901 -> 90 / 361762 |
| minimal | lineup / 1 | 16.80 / 16.80 | 5.40 / 5.80 | 6.84 / 6.87 | 138 / 311669 -> 138 / 311669 |
| minimal | lineup / 2 | 16.80 / 16.80 | 5.00 / 6.20 | 6.85 / 6.91 | 138 / 311669 -> 138 / 311669 |

## Scripts added
`scripts/m1c-ab.mjs` (fixed-camera A/B), `scripts/m1c-compare.py` (pixel and stats diff with a noise run), `scripts/m1c-locked.mjs`
(runs a command under the shared GPU lock and sets `OPENCITY_LOCK_HELD`, so a smoke that takes the lock itself does not wait on its parent).

## What is left for schema 3 consumers
* `createVehicleSystem.add` (GameSystems core) is still car-only: it needs the class dynamics model and non-car seats and entry (M1-A and later).
* Schema 3 parts may omit `pivot`: a consumer must resolve it from the platform's hard points (M0 `vehicle-spec`).
* The part schema's `attach` block is where `partRig`'s open and detach thresholds go; the rigs are still code, not data.
* M1-E (materials) plugs in through `materialHooks` (`onSourceLoaded`, `onVisualCreated`, `onVisualDisposed`, `warm`, `scratches`, `paint`).
* The OpenCity adapter still resolves models through `catalog.js`; a schema 3 catalog entry needs the loader's `validateSchema3` wired there.

## Verification and known issues
* `npm test` 440/440, `npm run lint` 0 errors, `npm run build`, `node tools/sync.mjs --check` clean on the merged tree.
* Real-key smokes on the kit build (before the master merge): `player-crash-smoke` (parked, wall, traffic), `vehicle-damage-smoke`, `vehicle-crash-smoke`, `scratch-smoke` and `r1-player-smoke` pass. `b1-car-entry-smoke` passes 54 checks on HIGH, MEDIUM and LOW; its MINIMAL run passes 29 checks and the NPC carjack case, which waits on ambient crime timing, failed once in the long chain and passed in isolation three times on the kit (and once on the control).
* `vehicle-damage-smoke` fails at the `explosion-chain` stage (cars not destroyed within 36 s, `scripts/vehicle-damage-smoke.mjs:233`) on current OpenCity master **with and without** M1-C (a build of plain master fails the same way): a regression from another lane after 2026-12-05, not from this refactor. It passed on the kit build before the master merge.
* After the merge, `player-crash-smoke` (parked, wall) passes on the merged build.
* P1 added `material.forceSinglePass = true` to the transmission-to-alpha code in `visuals.js` while this lane was open; it was ported into the kit (`glass.js`) and a kit test covers it.
* Sync now also needs `CREATURE_KIT_DIR` (default `../creature-kit` next to the checkout) once master includes the animals lane; a worktree under `wt/` must set it.
