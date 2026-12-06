# R7-4 building facades: render, perf and review evidence

Hyper-realistic building exteriors drawn on the city's existing instanced batches by the GameSystems `facades` extension
(`src/vendor/extensions/facades/`, OpenCity glue in `src/game/city/facades.js`). One patched `MeshStandardMaterial`
program, four per-instance `vec4` attributes, **0 extra draw calls**; tier changes are uniform writes.

What a wall gets: a CC0 trim-sheet atlas (stucco, concrete, brick, block, ribbed metal, siding, membrane, roof tile and an
original trim sheet; albedo, normal + roughness, KTX2 decode hook), whole-bay window grids fitted to each face, hung sashes
with sills and heads, curtain walls cut into open-plan office spans, interior-mapped rooms (13 rendered room cards) behind
the glass on MEDIUM and HIGH, flat room pictures that shift per window on LOW and MINIMAL, shop-window cards and roll-up
doors on street faces, awnings, copings, membrane roofs with seams and rooftop units, sign bands, wear (base grime, splash
line, streaks) and a lit/unlit night pattern per room.

Rendered through `scripts/r7-4-shots.mjs` (city cameras in the script), `scripts/r7-3-shots.mjs`
(R7-3 archetype lab) and `scripts/r7-4-player.mjs` (real keys), all on the RTX 5090 via `scripts/gpu-run.mjs --lane=r7-4`.

## Files

- `RUBRIC.md`: look target and blind-review rubric, written before any renderer change.
- `city-<camera>.jpg`: one city camera on all four tiers, day (top row) and night (bottom row).
- `city-<camera>-before-after.jpg`: HIGH before (left) and after (right), day and night.
- `<camera>-high-<day|night>.jpg`: full-size HIGH shots of the four downtown cameras.
- `lab-<street|detail|overview>-<tier>-<time>.jpg`: the ten R7-3 real archetypes per tier and time.
- `lab-<view>-high-<time>-before-after.jpg`: archetypes before and after on HIGH.
- `player-<day|night>.jpg`: the verify-as-player run (start, walk, turn, sprint per tier).

## Performance (RTX 5090, DESKTOP-N09QOSU, driver 621.47, ANGLE D3D11)

`scripts/opencity-gpu-bench.mjs --uncapped --scenarios idle,walk --duration 20`, facades on against `?facades=off` (same build,
same batches, plain material), run in one farm job on one machine as interleaved on / off / on / off steps; the table
averages the two runs of each side. Capped (60 fps) runs were tried first and discarded: at the cap the GPU clocks down
and the on/off difference drowns in clock noise (one capped HIGH idle pair measured 5.28 ms on against 2.39 ms off at p50).
The drive scenario is left out because its radio stream aborts (`.ogg` ERR_ABORTED) on the farm, a pre-existing bench issue.

| tier | scenario | GPU p50 on / off (ms) | GPU p95 on / off (ms) | facade cost p50 / p95 (ms) | frame p50 on / off (ms) |
|---|---|---|---|---|---|
| high | idle | 1.19 / 1.18 | 1.58 / 1.55 | +0.02 / +0.03 | 2.30 / 2.30 |
| high | walk | 1.30 / 1.11 | 1.86 / 1.68 | +0.19 / +0.17 | 3.20 / 3.00 |
| medium | idle | 0.61 / 0.57 | 0.89 / 0.84 | +0.04 / +0.05 | 1.65 / 1.60 |
| medium | walk | 0.88 / 0.83 | 1.41 / 1.39 | +0.04 / +0.02 | 2.30 / 2.30 |
| low | idle | 0.36 / 0.32 | 0.56 / 0.51 | +0.04 / +0.05 | 1.30 / 1.20 |
| low | walk | 0.25 / 0.22 | 0.51 / 0.46 | +0.03 / +0.05 | 1.35 / 1.35 |
| minimal | idle | 0.23 / 0.21 | 0.36 / 0.31 | +0.02 / +0.05 | 1.10 / 1.10 |
| minimal | walk | 0.18 / 0.18 | 0.43 / 0.43 | +0.01 / +0.00 | 1.10 / 1.10 |

Farm job jmxcavajba6ca, final build (OpenCity 7ce592d, GameSystems 1d51cc2). Outside HIGH walking, every tier and scenario costs +0.05 ms or less
at p50. LOW and MINIMAL skip the parallax and (MINIMAL) the normal fetches, so their facades cost about the same as MEDIUM's on a
much smaller frame.

Budget: interior-mapped windows within 0.5 ms GPU on HIGH. Measured facade cost on HIGH: +0.02 ms p50 standing, +0.19 ms p50 walking (the two walk pairs gave +0.08 and +0.29 ms, the second
against an unusually fast off run; the round-3 build measured +0.04 ms). Every pair stays under the 0.5 ms budget.

**Draw calls.** 0 extra by construction: facades patch the material of the batches the city already draws (a unit test
asserts the batch count is unchanged). Mean calls over the eight city cameras at 14:00, on / off:
HIGH 250 / 252, MEDIUM 167 / 168, LOW 106 / 104, MINIMAL 74 / 75 (the differences are traffic in frame).

**Texture memory** (facade atlas and room cards, GPU bytes from the renderer):

| tier | materials layers | room cards | bytes | MiB |
|---|---|---|---|---|
| HIGH | 9 x 512 | 13 x 512 | 43,341,141 | 41.3 |
| MEDIUM | 9 x 512 | 13 x 256 | 29,709,653 | 28.3 |
| LOW | 9 x 256 | 13 x 256 | 10,835,285 | 10.3 |
| MINIMAL | 9 x 128 | 13 x 128 | 2,708,821 | 2.6 |

Uncompressed RGBA with mips; the KTX2 hook (`loadFacadeAtlas({ decode })`) is in place but no KTX2 files ship yet.

## Verify as the player

`scripts/r7-4-player.mjs` on the farm: the real game page, real key presses (walk, turn, sprint), chase camera, on
HIGH, MEDIUM, LOW and MINIMAL at 14:00 and 21:30. Every run moved the player about 15 m with 0 errors reported (job
jmxcabjjk874a). That job and the shots here ran the final facade code. They came just before the vendor bump to
GameSystems 1d51cc2, which also brought in R7-3's buildings fixes; CI passed on that bump and the perf table was run on it. `player-day.jpg` and `player-night.jpg` are its chase-cam frames.

## Blind review

A fresh background subagent each round, shown only the after pictures and `RUBRIC.md` (no code, no before shots, no
earlier reviews). Pass bar: every item at 4 or higher.

| round | materials | window | glass day | night | street | wear | distance | tiers | overall |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 2 | 3 | 3 | 3 | 3 | 2 | 3 | 2 | 2 |
| 2 | 3 | 3 | 3 | 3 | 3 | 3 | 3 | 2 | 2 |
| 3 | 3 | 3 | 3 | 3 | 3 | 3 | 3 | 2 | 2 |
| 4 (final) | 3 | 4 | 3 | 3 | 3 | 2 | 3 | 2 | 2 |

**The gate is not passed.** Round by round the fixes took what the reviewer named (texture scale, membrane roofs, streaks
and grime, open-plan office floors, taller shop floors, sashes and sills, panel joints, rooftop units, shed variety,
smaller lit office spans), yet the scores plateaued at 3, and the wear score fell from 3 to 2 between rounds 3 and 4
although the wear shading did not change, which shows the spread of a single reviewer. What holds the remaining items down, in the reviewer's words and on our
reading of the same pictures:

- **Outside this lane (geometry, draw distance, other lanes):**
  - Tier consistency (2): LOW and MINIMAL draw distance and fog hide most of the city. A tower drawn without its fogged
    base appears to float. The before shots show exactly the same, since this is the tier's LOD and fog setting, not
    the facades: the same buildings that are drawn keep the same walls, colours and windows on every tier.
  - Overall realism (2): plain box and gable volumes with no gutters, eaves or setbacks, flat-lit scenes, and low-poly
    props and cars.
  - Interiors of the strip centre and supermarket (sparse shelves) belong to the R7-3 archetypes.
- **In scope, still short:**
  - Mid-rise punched windows read as flat pale panes from mid distance by day. The room parallax only shows up close.
  - Lit night windows on brick blocks read as warm squares at distance.
  - Sign lettering is generated glyph strokes, not real words.
  - Wear is subtle (base grime, splash line, streaks) and reads as "clean CG" to the reviewer.
  - Neighbouring glass towers share one curtain-wall look.

## Licences

All textures and models are CC0-1.0 and safe for commercial use. The full record, with source URL, author, download
sha256 and processing, is GameSystems `export/facades/licences.json`, which `tools/sync.mjs` copies into
`public/facade-assets/licences.json` (served with the atlas, pinned by `vendor.lock.json`).

- Wall layers: ambientCG Plaster003 (stucco), Concrete034 (concrete), Bricks085 (brick), Bricks066 (block),
  CorrugatedSteel007A (metal-rib), WoodSiding009 (siding), Concrete036 (membrane) and RoofingTiles006 (roof tile), by
  Lennart Demes. The trim sheet is original (`tools/facades/build_atlas.py`).
- Room cards: rendered in Blender by `tools/blender/facade_rooms.py` (original, CC0-1.0) from 38 Poly Haven models and
  11 ambientCG floor materials. The full-size renders are in the asset remote at `textures/facade-rooms/`, not in the
  public repo.

## Known gaps

- The blind-review gate is not passed (see above).
- R7-3 archetypes are faced in the lab (`lab-*.jpg`), but none are placed in the city yet.
- KTX2: hook only, so the atlas ships as WebP and uploads uncompressed.
- The bench drive scenario fails on the radio `.ogg` abort (pre-existing).
- Farm runner: `rmSync(jobTmp)` in the runner's `finally` can throw while Chrome helpers still hold profile files,
  which orphans the job (heartbeat on, runner moves on). The player script now waits 5 s before exiting as a
  workaround. The runner fix belongs to R3.
- Curtain-tower corner columns carry a slight blue tint.
