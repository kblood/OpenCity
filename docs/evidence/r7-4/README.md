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
- Curtain-tower corner columns carry a slight blue tint (fixed in R7-4b, below).

## R7-4b: focused round

The coordinator kept the R7-4 facades on master and asked for five fixes, in this order. The GameSystems commits are
fe2d52a, 875f037, 9e86ab0 and 3df76b1. OpenCity locked them in 2d6fa28, dc0fa86, 6f4155a and 28d3564; the final lock is
GameSystems 3df76b1. Sheets are in `r4b/`.

1. **Shop-sign lettering.** Signs now carry real shop names. There are 64 of them, made by the buildings kit's business
   namer (`extensions/buildings/names.js`, which has a deny-list of real brands) with a fixed seed. Each is set in one
   of three OFL fonts:
   - Barlow Condensed SemiBold for most shops;
   - Arvo Bold for banks, barbers, pawn and the like;
   - Lobster for cafes, bakeries and bars.

   They are stored in an R8 array atlas, `signs-512.webp` and `signs-256.webp`, with 8:1 cells. A fascia is a deep
   panel with light letters, a lightbox with dark letters, or letters fixed to the wall, and most are lit at night.
   While the atlas is still loading, or if there is none, the fascia is a plain panel: no made-up glyphs on any tier.
2. **Window depth at 30–120 m.**
   - The set-back frame and glass lie in an L of sun shade along the head and one jamb. The sun comes from the
     brightest directional light and acts on direct light only.
   - The head and jambs hide the sky from the glass next to them, and the head soffit is the darkest part of the
     reveal.
   - Blinds and rooms are darker inside the shade.
   - Far away, the shade becomes its mean, so it stays put and doesn't shimmer.
3. **Lit brick windows at night.** Each lit room picks its own lamp: warm lamp, warm white, neutral, the odd cool tube,
   or TV blue. It is brightest round its lamp. More windows have blinds, curtains or sheer nets after dark, and many
   rooms stay dark. Offices run neutral to cool.
4. **Wear and grime.** The foot of each wall gets a ragged splash band of road dirt with a tide line, over grime that
   climbs 2–3 m. Under the sills, dirty tails run from each end into the storey below. How much each sill sheds varies.
   Both were strengthened after the first review.
5. **Tower variety and corner tint.**
   - OpenCity gives each curtain tower its own bay width (1.5–3.0 m) and storey height (3.6–4.2 m).
   - The shader gives each tower its own glass (blue-green, grey, bronze, green, deep blue, or silver reflective) and
     its own mullion colour, plus split lites, deep fins or spandrel bands.
   - The wall round the glass is metal panel in the mullion colour. It is no longer the instance tint, which was the
     source of the blue corner columns.
   - After the first review, two more changes:
     - Seen at a slant, a face averages along its rows before it averages the rows themselves. Tower side faces now
       keep their spandrels instead of turning into a pale, band-less slab, which is what the reviewer called the
       corner tint.
     - Spandrel panels are an even finish that goes dark above the street-lit storeys at night.
   - After the second review, two more:
     - A lit office shows through tinted glass at night.
     - Silver glass reflects less, so its rooms show by day.

### Blind review

**Rubric review** of the first R7-4b set (fe2d52a + 875f037), by a fresh reviewer with `RUBRIC.md` only:

| materials | window | glass day | night | street | wear | distance | tiers | overall |
|---|---|---|---|---|---|---|---|---|
| 3 | 4 | 3 | 3 | 3 | 2 | 3 | 3 | 2 |

The tier score rose from 2 to 3. The reviewer named two problems that the later commits address: there was no visible
base grime, and two towers had pale side faces.

**A/B against the R7-4 baseline.** A fresh reviewer saw same-camera pairs in randomised x/y order and was not told
which build was which. `r4b/ab-pairs.md` lists the pairs and `r4b/ab-key.json` says which side is new. Rounds 2 and 3
add four tower close-ups (pairs 22–25).

| round | build | new wins | old wins | same | signs | depth | night | wear | towers |
|---|---|---|---|---|---|---|---|---|---|
| 1 | fe2d52a + 875f037 | 12 | 0 | 9 | 4 | 3 | 4 | 2 | 3 |
| 2 | 9e86ab0 (GameSystems 802ab88) | 16 | 2 | 7 | 4 | 3 | 3 | 3 | 3 |
| 3 (final) | 3df76b1 | 17 | 1 | 7 | 4 | 3 | 3 | 3 | 3 |

The topic scores (1–5) are for the new build. Every round found its regressions on one building: the banded,
silver-glass office tower by the bank, which the closest downtown cameras frame.

- Round 1 found grey floor bands that glowed at night and looked smudgy by day. 9e86ab0 fixed both.
- Round 2 found pale, flat glass by day and grey, dead offices at night. 3df76b1 won back the day view but not the
  night one.

In round 3, the reviewer matched the builds correctly in all 20 pairs where they could be told apart, and judged the
new build better in 17 of the 25 pairs. The silver tower by day (pair 25) went to the new build. The one pair the old
build kept is that same tower at night (pair 24): the old build's rooms mixed warm and cool, where the new build's are
neutral-cool behind the silver tint, and its drawn blinds read as flat beige panels. The reviewer also called the shed
grime band too even along its length. Pairs 18–21, the R7-3 lab archetypes, look the same in both builds. Their kit
panes and walls were not part of this round.

Other lanes' work that landed on master after R7-4 (L1 LODs and impostors, B9-2 buildings) is in every R7-4b picture and
not in the baseline. The reviewers were told to judge only the building walls.

### Performance

The bench ran on the 5090 (job jmxcg9qd8a87d, OpenCity 6f4155a, GameSystems 802ab88): interleaved on/off/on/off,
uncapped, 20 s per scenario, averaging both runs of each side. 3df76b1 after it changes only shader constants plus one
`mix` per glass fragment.

| tier | scenario | GPU p50 on / off (ms) | GPU p95 on / off (ms) | facade cost p50 / p95 (ms) | frame p50 on / off (ms) | draw calls p50 on / off |
|---|---|---|---|---|---|---|
| high | idle | 2.74 / 2.52 | 3.76 / 3.36 | +0.23 / +0.40 | 6.20 / 5.65 | 703 / 686 |
| high | walk | 3.01 / 3.03 | 4.36 / 4.55 | -0.03 / -0.19 | 8.45 / 8.20 | 604 / 614 |
| medium | idle | 2.02 / 1.94 | 2.63 / 2.57 | +0.08 / +0.06 | 4.20 / 4.20 | 528 / 531 |
| medium | walk | 2.16 / 2.15 | 3.13 / 3.17 | +0.01 / -0.04 | 5.55 / 5.55 | 496 / 492 |
| low | idle | 0.82 / 0.81 | 1.08 / 1.08 | +0.01 / -0.00 | 1.90 / 1.90 | 305 / 311 |
| low | walk | 0.91 / 0.92 | 1.25 / 1.29 | -0.01 / -0.05 | 2.60 / 2.55 | 295 / 306 |
| minimal | idle | 0.42 / 0.44 | 0.59 / 0.62 | -0.02 / -0.03 | 1.20 / 1.20 | 196 / 199 |
| minimal | walk | 0.34 / 0.37 | 0.56 / 0.57 | -0.03 / -0.02 | 1.35 / 1.30 | 160 / 164 |

- **GPU budget:** the 0.5 ms budget holds on every tier.
  - The largest cost is HIGH standing: +0.23 ms p50 and +0.40 ms p95. Both runs agreed, at +0.28 and +0.17 ms; R7-4 had
    +0.02 ms here.
  - Walking on HIGH measured within noise.
  - Everything else is within ±0.08 ms.
  - The absolute numbers are higher than R7-4's because master now draws far more (L1 and B9). The off runs rose by
    the same amount, so the rise is not facade cost.
- **Draw calls:** 0 extra. The on/off differences are traffic in frame, both up and down.
- **Errors:** 0 browser errors in all four runs.

**Texture memory** (GPU bytes from the renderer). The sign atlas adds one R8 array, 64 layers of 512 x 64 (256 x 32 on
LOW and MINIMAL):

| tier | materials | room cards | signs | bytes | MiB | R7-4 MiB |
|---|---|---|---|---|---|---|
| HIGH | 9 x 512 | 13 x 512 | 64 x 512 | 46,137,344 | 44.0 | 41.3 |
| MEDIUM | 9 x 512 | 13 x 256 | 64 x 512 | 32,505,856 | 31.0 | 28.3 |
| LOW | 9 x 256 | 13 x 256 | 64 x 256 | 11,534,336 | 11.0 | 10.3 |
| MINIMAL | 9 x 128 | 13 x 128 | 64 x 256 | 3,407,872 | 3.25 | 2.6 |

### Verify as the player

The final job, jmxch9ttz6122, ran `scripts/r7-4-player.mjs` on the final build. Real key presses (walk, turn, sprint) at 14:00 and 21:30 on every tier moved the player 14.8 to 15.4 m each time, with 0 errors. The city shots of the same job also logged 0 page errors on every tier and hour. Its chase-cam frames are
`r4b/player-day.jpg` and `r4b/player-night.jpg`.

### Files (`r4b/`)

- `fixes-r4-vs-r4b.jpg`: the five fixes zoomed in, R7-4 on the left and R7-4b on the right, including the tower side
  faces and the banded tower at night.
- `city-<camera>.jpg`: each city camera on all four tiers, by day and by night.
- `city-<camera>-r4-vs-r4b.jpg`: HIGH, R7-4 against R7-4b, by day and by night.
- `lab-<street|detail>-<tier>-<time>.jpg`: the ten R7-3 archetypes on each tier.
- `lab-street-high-<time>-r4-vs-r4b.jpg`: the archetypes, R7-4 against R7-4b.
- `player-<day|night>.jpg`: the player run's frames.
- `ab-pairs.md` and `ab-key.json`: the A/B pair list and key.

### Licences

- **Fonts:** all three are SIL Open Font License 1.1, from the Google Fonts repository:
  - Barlow Condensed SemiBold (The Barlow Project Authors);
  - Arvo Bold (Anton Koovit);
  - Lobster (The Lobster Project Authors).

  The fonts are used only at build time (`tools/facades/build_signs.py`), and the font files are not distributed.
- **Lettering atlas:** the rendered atlas is CC0-1.0 (rendered text is not Font Software).
- **Shop names:** original.
- **Record:** sources, sha256 sums and licence texts are in GameSystems `export/facades/licences.json` (`fonts`,
  `signFiles`).

### Vendor note

L1's GameSystems vehicle-render changes went to main before their OpenCity side was ready, and taking them early broke
`tests/vehicles.test.js`. So R7-4b locked from a facades-only GameSystems lineage (875f037, then 3df76b1 on 802ab88),
which is merged into main. Each lock was an ancestor of main, and CI passed on every lock.

### Gaps after R7-4b

- **Rubric gate:** not passed. Overall realism is still about 2–3. What holds it back is mostly outside the walls:
  box and gable volumes, flat lighting, props.
- **Window depth from 30 to 120 m** is visible but subtle (3/5). There is no real geometric reveal.
- **Wear** reads clearly on sheds, but only faintly on downtown brick and stucco.
- **Silver tower at night:** behind the silver tint, the rooms of the silver-glass office tower read neutral-cool, and
  drawn office blinds are flat panels with no lamp pool. Round 3 of the A/B review preferred the old build here (pair
  24).
- **Far signs:** beyond about 60 m, signs blur to unreadable word shapes. That is the 512-wide cell; it is still
  better than glyphs.
- **Farm runner:** once a shots step stayed alive after writing its pictures, and the runner never applied its 15 min
  step cap. I cancelled the job (my own) after 30 min. `scripts/r7-4-shots.mjs` now exits explicitly. The runner side
  belongs to R3.
