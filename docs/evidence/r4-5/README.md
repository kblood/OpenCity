# R4-5 The city builds in the background: evidence

Before R4-5 the city view built every tile of the city on the main thread during boot (`makeChunk`). That covered instance
matrices, colours, facade attributes and bounding spheres for 50 to 54 tiles and up to 240,000 instances. The first draw
of tiles that were not in the scene yet then linked the facade program synchronously. Now:

- **Worker build.** A module Worker (`src/game/city/tile-worker.js`) regenerates the city from the page's own settings
  (`citySettings` / `cityFromSettings` in `src/game/city/tile-builder.js`: seed, world, buildings, tree mode) and builds
  each tile's batches as plain typed arrays (`src/game/city/tile-build.js`). The buffers come back as transferables, so
  nothing is copied. The pool is the new GameSystems `stream-jobs` kit (`createJobPool`, `serveJobs`), vendored at
  GameSystems 9dfc7e2.
- **Budgeted mount.** The main thread only wraps the buffers in `InstancedMesh`es (`mountTile` in `view.js`). It mounts
  them through the kit's `createApplyQueue`, nearest tile first, under a per-tier budget per frame
  (`TILE_MOUNT_BUDGET`: HIGH and MEDIUM 1.5 ms, LOW 1.25 ms, MINIMAL 1 ms).
- **No pop-in.** A mounted tile is only added to the scene once its programs are compiled (`prepareRoot`: `compileAsync`,
  then sliced staged draws). Until then the city view keeps showing what it showed before. Tiles near the spawn
  (`prepareNear`, the start tier's draw distance plus 18 m) are built, mounted and prepared before the first frame.
- **No synchronous facade link.** While the facade program links in the background (`deferFacadePrograms`, 9 to 16 s on
  D3D11), tiles that are not in the scene draw a stand-in material (`standInFacades` in `src/game/activation.js`). This
  is the main boot win: master's 19 s "city tiles" stage on HIGH was that link.
- **Clean-up.** The worker is terminated once every tile is built, which frees its copy of the city.
- **Fallback.** `?tileWorker=off`, a browser without Workers, and the legacy core-only test city keep the old synchronous
  build. It runs the same `buildTileData` code.

## Determinism

`tests/tile-build.test.js` pins a SHA-256 over every tile group, mesh, instance matrix, colour, facade attribute and
bounding sphere of the city view to the pre-R4-5 build (`tools/tile-view-hash.mjs --root <master checkout>`, which runs master's own `view.js`). The pins are from master
`b81df3f4`, after BUS-2's station changes. Before BUS-2 landed they were `a09abf71…` (legacy) and `8445487a…` (real), and
the branch matched those too:

| world | groups | meshes | instances | hash |
|---|---|---|---|---|
| legacy (seed default) | 54 | 92 | 15,379 | `b35ce5eadc1831bff4b3f82ac1ec92a5cee77b29a10f3ac12ed8fc6bcbec3646` |
| real | 50 | 96 | 239,135 | `904bb3710e380dec9cc23623f04095e9583a30ad7b6984dedfcee556f13f5404` |

The synchronous path and the worker path (real `worker_threads` running `tile-worker.js`, two workers) both match the
pins bit for bit. R4-5 leaves the `?world=legacy` fixture hashes in `tests/legacy-fixture.test.js` as master has them.

## Hitch: a long drive across the real city

`scripts/r4-5-hitch.mjs` boots `?world=real` with ambient traffic and pedestrians off. It then makes three straight
edge-to-edge drives on the arterials as the player: west to east, north to south, then south to north, 3.5 km in all.
Each drive starts in a fresh car the player walks up to and enters with F, and is driven with real W/A/S/D presses at up
to 24 m/s. A rAF recorder (paused between drives) logs every frame interval and which frames had tile-stream work in
them: the city view's and physics' tile streams and the R4-5 mount queue. Long animation frames come with script
attribution. `?tileWorker=off` is the baseline, which is the pre-R4-5 synchronous build (the same code path as master).

Both jobs ran on one machine (RTX 5090, D3D11, 1920x1080), one after the other: `jmxfc81qz7ee1` in the order off then
on, and `jmxff66di6b2f` in the order on then off (`--same-machine-as`). Every run finished the route (99% of the points,
0 stuck recoveries, no page errors). Frame times are vsync-quantised (16.7 ms, or 17.9 ms in the second job). "cold" is
the first page of a browser and "warm" is the second, which reuses the GPU program cache of the first.

| tier | order | variant | first frame s | city tiles stage s | p50 | p99 | worst | >33 ms | >50 ms | >50 ms with tile work |
|---|---|---|---|---|---|---|---|---|---|---|
| HIGH | off, on | off (cold) | 7.6 | 1.8 | 16.7 | 16.8 | 66.7 | 5 | 1 | 0 |
| HIGH | off, on | **on** (warm) | 5.1 | 0.3 | 16.7 | 16.8 | 133.3 | 5 | 2 | 0 |
| HIGH | on, off | **on** (cold) | 6.3 | 0.4 | 17.9 | 18.5 | 142 | 7 | 2 | 0 |
| HIGH | on, off | off (warm) | 5.0 | 0.4 | 17.9 | 18.5 | 70.6 | 10 | 3 | 1 (53.4 ms) |
| MEDIUM | off, on | off (cold) | 7.6 | 1.7 | 16.7 | 16.8 | 116.7 | 4 | 3 | 0 |
| MEDIUM | off, on | **on** (warm) | 5.0 | 0.3 | 16.7 | 18 | 120.4 | 5 | 2 | 0 |
| MEDIUM | on, off | **on** (cold) | 5.9 | 0.3 | 17.9 | 18.5 | 89.7 | 8 | 3 | 0 |
| MEDIUM | on, off | off (warm) | 5.0 | 0.4 | 17.9 | 18.5 | 54 | 5 | 3 | 0 |
| LOW | off, on | off (cold) | 8.8 | 1.6 | 17.9 | 18.5 | 71.6 | 7 | 2 | 0 |
| LOW | off, on | **on** (warm) | 5.0 | 0.3 | 17.9 | 18.5 | 53.2 | 6 | 2 | 0 |
| LOW | on, off | **on** (cold) | 7.6 | 0.3 | 17.9 | 18.5 | 53.1 | 8 | 2 | 0 |
| LOW | on, off | off (warm) | 6.4 | 1.6 | 17.9 | 18.5 | 53.6 | 5 | 3 | 0 |
| MINIMAL | off, on | off (cold) | 8.8 | 1.5 | 17.9 | 18.5 | 247.7 | 9 | 6 | 0 |
| MINIMAL | off, on | **on** (warm) | 5.1 | 0.3 | 17.9 | 18.5 | 53.2 | 4 | 1 | 0 |
| MINIMAL | on, off | **on** (cold) | 7.7 | 0.3 | 17.9 | 18.5 | 265 | 9 | 5 | 0 |
| MINIMAL | on, off | off (warm) | 6.7 | 1.5 | 17.9 | 18.5 | 53.5 | 5 | 1 | 0 |

The bench output behind the table is in `hitch/ab5-<tier>.json` (order off, on) and `hitch/ab5r-<tier>.json` (order on,
off). The slow frames are listed with their LoAF entries.

### Against the targets

- **No frame over 50 ms caused by tile builds on HIGH and MEDIUM: met.** On every tier and in both orders, the `on`
  runs had no slow frame with tile work in it or just before it. Tile builds finish during boot (the queue drains in 1 to
  2 frames after the first frame), so no tile is built while driving.
- **p99 improved by at least 30%: not met.** p99 is the same in every pair: 16.8 ms or 18.5 ms, the vsync floor. The
  master baseline does not build tiles while driving either. It builds them all at boot, so the drive has no tile
  hitch for R4-5 to remove. The slow frames that are left are render-phase stalls in both variants. LoAF shows them in
  the game's own rAF callback with render time of about 40 to 250 ms. They come at the start of a drive, when the view
  turns towards a new part of the city, and they are not tile builds. One `off` run had one tile-attributed frame
  (53.4 ms on HIGH).
- **Boot must not get slower: met, and faster cold.** Cold against cold, the first frame comes at HIGH 7.6 s -> 6.3 s,
  MEDIUM 7.6 -> 5.9, LOW 8.8 -> 7.6 and MINIMAL 8.8 -> 7.7. Warm against warm, it is HIGH 5.0 -> 5.1, MEDIUM 5.0 -> 5.0,
  LOW 6.4 -> 5.0 and MINIMAL 6.7 -> 5.1. The "city tiles" stage is 1.5 to 1.8 s cold on master and 0.3 to 0.4 s with
  R4-5. The cold part of that stage is the synchronous facade program link, which `standInFacades` now keeps off the boot
  path. It grows with a slow or busy GPU. An earlier A/B on this PC's shared RTX 3080 Ti, in the order off then on only
  (so off was cold and on warm, which flatters `on`), had the first frame on HIGH at 44.5 s -> 16.2 s and the city tiles
  stage at 19.2 s -> 1.3 s.

So R4-5 is not ticked in `docs/milestones/0.4.md`: the p99 part of the target cannot be met against a baseline whose
drive has no tile hitch. What landed is the worker build, the budgeted, no-pop mount and the boot win. Together they are
the base for streaming the city in and out (gaps below).

## Files

- `drive-high-east-end.jpg`: **look at this first.** HIGH at 87 km/h near the east edge of the west-to-east drive. The
  near tiles (the apartment block, kerbside parking, crossing), the mid-distance street and the far-field skyline meet
  with no gap.
- `drive-minimal-north.jpg`: MINIMAL on the north-south arterial at 87 km/h. Tiles reach the vanishing point with nothing
  missing.
- `drive-<tier>.jpg`: one chase-camera shot every 6 s over the whole 3.5 km route (all three drives) on each tier, from
  the `on` variant (lane commit `374f1a44`, shown in the HUD as its farm snapshot `9303a8d`; job `jmxfpqufi76bc`, RTX 5090). Across all four tiers I saw no missing tile,
  no hole in the ground and no tile appearing in view. The car briefly runs onto a pavement in two frames (LOW 11,
  MEDIUM 17). That is the bench's pure-pursuit steering, not the city.
- `hitch/ab5-<tier>.json`, `hitch/ab5r-<tier>.json`: the A/B bench output in both run orders (table above).
- `gate/report.json`: `gate-smoke.mjs --world=both` on the same build and job: all 16 checks pass in
  both worlds (boot, walk, drive, shop, bus, wanted, swim, no page errors).

Tests: `node --test --test-concurrency=3 tests/*.test.js` on the final merge with master (`b81df3f4`): 612 of 612 pass,
including the legacy fixture and anchor tests and the new `tests/tile-build.test.js` (sync and worker parity pins,
lazy-view lifecycle). On an earlier merge, one farm-client timing test (`gpu-farm.test.js`) failed once under
concurrency and passed on its own.

## Gaps

- **The p99 target is not met** (see above). The baseline drive has no tile hitch to remove, and p99 sits at vsync on
  both variants.
- **Physics colliders are still built at boot on the main thread.** The tile-streamed physics (`physics.updateTiles`)
  is unchanged, so its static shapes are not part of the worker build. Moving them is the next piece of work.
- **No unloading.** Every tile is still built once at boot (now in the worker), and nothing is evicted. The worker ends
  when the last tile is built. A larger city would need an LRU and a rebuild on approach. The pool and the queue
  (`prioritise`, `cancel`) are ready for that, but no velocity-cone prefetch exists yet: priority is distance only.
- **Boot coordination with R4-3.** R4-5 adds one boot stage, `near tiles` (before `host`), which waits for the tiles
  within the start tier's draw distance. It also adds the `standInFacades` step before `warmCityTiles`. Both are small
  and sit beside R4-3's boot-path work. They should merge cleanly, but R4-3 should keep the `tilePrepareGate` /
  `tilesMayPrepare` order when it reorders stages.
- **Render-phase stalls on drive starts, not from R4-5.** Both variants show 50 to 140 ms frames when a drive starts and
  the view turns to a new street. MINIMAL also shows a run of three 230 to 265 ms frames about 100 s in (at the north
  edge). LoAF puts these in the render phase of the game's rAF callback, likely a first draw of new programs. Worth a
  look by a perf lane.
- **Shots are from the 5090 only.** They come from the `on` variant, which is the one that changed.
