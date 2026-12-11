# LOD kit vs carkit: car LODs in game (A/B)

The GameSystems LOD kit (`tools/lod`, `gamesystems-lod-kit@0.4.1`) builds LOD1 / LOD2 of the two carkit cars from their LOD0
(`export/vehicles/lod-kit/` in GameSystems, vendored into `public/vehicle-assets/lod-kit/`). The game still ships carkit's
hand-built LODs; `?carLods=kit` swaps in the kit's for the Linden saloon and the Skarv GT (`src/game/vehicles/visuals.js`). This
note is the in-game evidence for the follow-up lane: a lamp budget, quantization, backers for the door gaps, and a same-machine A/B.

## What changed in the kit (GameSystems a6be525, 419172a)

- **Lamp budget** (`lamps: { maxTriangles: 900 }` at LOD2): the emissive lamp parts are reduced in a pool of their own and every lit
  island survives. Lamps went from about 2,700 triangles to 392 (Linden) and 622 (Skarv) at LOD2.
- **Quantization** (KHR_mesh_quantization): 16-bit normals at LOD1, 8-bit at LOD2, 16-bit UVs. Positions stay float, because the
  vehicle-render batcher bakes node transforms into them.
- **Backers** (`Backer_Cabin`): LOD2 has no cabin lining, so the door shut lines showed the street. The kit finds those holes
  against LOD0 and fills the space behind them with dark boxes inside the shell (132 triangles at Linden LOD2, 264 at Skarv),
  in the darkest mergeable material, so they cost no draw call.
- **Normal repair** (0.4.1, from this A/B): after a collapse, a vertex kept its LOD0 normal while the faces around it now point
  elsewhere. In game this showed as glints and streaks on the LOD2 doors and sills. A normal more than 25 degrees off its
  smoothing group's faces is replaced; counts and bytes are unchanged. Some panel crumple at LOD2 is in the geometry and stays.

## Files: kit vs carkit

From the kit reports (`lod-kit build` / `lod-kit check`); see-through is the largest share of LOD0's body, over the front 3/4,
side and rear 3/4 views, where a level shows the background through a hole in its own outline.

| Car | Level | carkit tris / draws / bytes | kit tris / draws / bytes | see-through carkit / kit |
|---|---|---|---|---|
| Linden saloon | LOD1 | 44,519 / 139 / 2,383,504 | **40,100 / 102 / 1,757,348** | 0.033 / 0.008 % |
| Linden saloon | LOD2 | 7,883 / 96 / 579,620 | **7,754 / 80 / 410,320** | 0.627 / 0.059 % |
| Skarv GT | LOD1 | 44,529 / 115 / 2,342,856 | **35,984 / 86 / 1,470,216** | 0.325 / 0.025 % |
| Skarv GT | LOD2 | 7,913 / 83 / 547,148 | **7,676 / 70 / 346,376** | 1.089 / 0.073 % |

At LOD2 the kit has fewer triangles (-1.6 / -3.0 %), draw calls (-17 / -16 %) and bytes (-29 / -37 %) on both cars. (OpenCity
serves carkit's files split by `tools/sync.mjs`, 4-12 bytes smaller: 2,383,492 / 579,608 / 2,342,852 / 547,136. The kit's files
are copied as they are, because the split's tight repack breaks the 4-byte alignment of the quantized accessors.)

## How the A/B was run

- **Browser build, not Unity.** The kit's LODs feed the web game's vehicle renderer. The Unity client (OpenCityUnity) does not
  draw vehicles yet, so it has nothing to compare.
- `scripts/lodkit-ab.mjs`, one farm job per run through `scripts/gpu-run.mjs`, on DESKTOP-N09QOSU (RTX 5090). Both variants and all
  four tiers ran in the same job on the same machine. Each tier is one step: a fresh page per variant at `?perf=1&ambient=off`
  (no traffic, people, transit or animals), 14:00, the Outer Reach highway (`lod-sweep` scenario).
- Per car and band, the camera sits at the middle of that tier's LOD band (`CAR_LOD` with `withLODDetail('balanced')`). A
  narrow-FOV **zoom** shot shows the hero car at the size of a normal shot. Then a 5 s capture runs, a field of 8-12 copies of
  the car is spawned across four lanes (4-8 on LOW / MINIMAL), the **field** shot is taken, and a second capture runs. The table
  shows the field's additions (draw calls, triangles, GPU ms from the timer query) and the frame time with the field.
- ABBA order: each run flips which variant goes first on every other tier, and the second run reverses the whole order. The
  numbers are the mean of both runs. `scripts/lodkit-ab-sheet.mjs` averages them and composes the sheets.

```
node scripts/gpu-run.mjs --machine=<runner> -- node scripts/lodkit-ab.mjs --label ab4 --tiers high --build '&&' \
  node scripts/lodkit-ab.mjs --label ab4 --tiers medium --first 1 '&&' node scripts/lodkit-ab.mjs --label ab4 --tiers low '&&' \
  node scripts/lodkit-ab.mjs --label ab4 --tiers minimal --first 1 --clean
# ab5: the same with the --first flags swapped
node scripts/gpu-run.mjs --local -- node scripts/lodkit-ab-sheet.mjs --label ab4 --repeats ab5 --sheets
```

## In game: kit vs carkit

RTX 5090, vendored GameSystems 419172a (kit 0.4.1), runs ab4 + ab5 (mean). "Field" is what the spawned cars add: draw calls,
triangles and GPU ms. The band is the middle of the tier's LOD band, and every field car was drawn at that level.

| Tier | Car | Band (m) | field cars | carkit draws / tris | kit draws / tris | tris change | field GPU ms carkit / kit | frame p50 carkit / kit (ms) |
|---|---|---|---|---|---|---|---|---|
| HIGH | Linden | LOD1 (14.5) | 8 | 220 / 386,140 | 220 / 352,258 | -8.8 % | 0.82 / 0.85 | 17.85 / 17.85 |
| HIGH | Linden | LOD2 (35) | 12 | 348 / 105,708 | 348 / 95,496 | -9.7 % | 2.59 / 2.53 | 17.85 / 17.85 |
| HIGH | Skarv | LOD1 (14.5) | 8 | 220 / 380,021 | 220 / 315,012 | -17.1 % | 1.01 / 1.12 | 17.85 / 17.9 |
| HIGH | Skarv | LOD2 (35) | 12 | 348 / 102,708 | 348 / 102,804 | +0.1 % | 2.15 / 2.25 | 17.8 / 17.85 |
| MEDIUM | Linden | LOD1 (10.5) | 8 | 220 / 341,358 | 219 / 311,389 | -8.8 % | 1.10 / 0.87 | 17.9 / 17.9 |
| MEDIUM | Linden | LOD2 (26) | 12 | 348 / 105,708 | 348 / 95,496 | -9.7 % | 2.61 / 2.73 | 17.85 / 17.9 |
| MEDIUM | Skarv | LOD1 (10.5) | 8 | 228 / 340,547 | 230 / 283,717 | -16.7 % | 1.35 / 1.19 | 17.9 / 17.9 |
| MEDIUM | Skarv | LOD2 (26) | 12 | 348 / 102,708 | 348 / 102,804 | +0.1 % | 2.44 / 2.31 | 17.8 / 17.8 |
| LOW | Linden | LOD1 (7.3) | 4 | 98 / 147,130 | 97 / 134,926 | -8.3 % | 1.07 / 1.00 | 17.85 / 17.9 |
| LOW | Linden | LOD2 (17.5) | 8 | 232 / 70,472 | 232 / 63,664 | -9.7 % | 1.48 / 1.78 | 17.8 / 17.9 |
| LOW | Skarv | LOD1 (7.3) | 4 | 88 / 145,716 | 94 / 122,046 | -16.2 % | 1.00 / 0.98 | 17.9 / 17.95 |
| LOW | Skarv | LOD2 (17.5) | 8 | 232 / 68,472 | 232 / 68,536 | +0.1 % | 2.43 / 1.74 | 17.9 / 17.9 |
| MINIMAL | Linden | LOD1 (10) | 4 | 114 / 154,120 | 113 / 141,249 | -8.4 % | 1.01 / 1.01 | 17.9 / 17.9 |
| MINIMAL | Linden | LOD2 (20) | 8 | 232 / 70,472 | 232 / 63,664 | -9.7 % | 3.04 / 1.63 | 17.9 / 17.85 |
| MINIMAL | Skarv | LOD1 (10) | 4 | 114 / 151,559 | 116 / 127,376 | -16.0 % | 1.26 / 0.91 | 17.9 / 17.9 |
| MINIMAL | Skarv | LOD2 (20) | 8 | 232 / 68,472 | 232 / 68,536 | +0.1 % | 0.97 / 1.45 | 17.9 / 17.9 |

Sheets, one per tier (rows: Linden LOD1, Linden LOD2, Skarv LOD1, Skarv LOD2; columns: carkit zoom, kit zoom, carkit field,
kit field): [HIGH](lodkit-ab/high.jpg), [MEDIUM](lodkit-ab/medium.jpg), [LOW](lodkit-ab/low.jpg),
[MINIMAL](lodkit-ab/minimal.jpg). Averages per row: [numbers.json](lodkit-ab/numbers.json).

## Findings

- **Triangles, in game.** At LOD1 the kit draws 8-9 % fewer triangles (Linden) and 16-17 % fewer (Skarv) on every tier. At
  LOD2, Linden is 9.7 % lower and Skarv is level (+0.1 %). The renderer re-merges far cars: with `mergeFar` (LOD2), the opaque
  parts are merged per material and simplified again to `MERGED_TRIANGLES` (8,000). That evens out most of the file-level
  difference: carkit's Skarv LOD2 ends up at the same count as the kit's.
- **Draw calls, in game: equal at LOD2** (29 per car for both) and within 1-6 per field at LOD1. The instanced batches are per model and
  material, so the kit's 13-17 fewer primitives per file do not show. What dominates is the lamp meshes: `batches.js`
  `lampChannel` only knows `Lamp_(Head|Tail|Brake|Reverse)_[LR]` and `Lamp_Indicator_[FR][LR]` ancestors, while the Linden and
  Skarv lamp nodes are named `Lamp_Head_L_Emit` and similar. In a diagnostic run, 31-33 lamp-part meshes per LOD2 car stayed
  out of the batches as loose scene meshes, in both variants, while the batches add only a few shared draws per model. That is a vehicle-render follow-up (GameSystems), not something the LOD kit can fix.
- **Frame time: no measurable difference.** The frame is vsync-bound at 17.8-17.95 ms p50 on every row for both variants. The
  field's GPU time (timer query, p50) averages 1.65 ms carkit and 1.52 ms kit over the 16 rows. The spread between the two runs
  of the same row is up to 1.4 ms, so the gap is within noise. These cars are cheap for a 5090 at these counts; the kit's gains
  are bytes on the wire and in memory (29-37 % at LOD2), and fewer triangles at LOD1.
- **See-through.** carkit's LOD2 Linden shows the road and its own wheel through the grille, and both carkit LOD2s show the
  street through the door shut lines. The kit's LOD2s are closed (backers plus a dark grille), on every tier.
- **Shading.** At LOD2 the kit's door panels shade in facets that carkit's hand-built LOD2 does not have (zoom column, best seen
  on HIGH). 0.4.1 removed the worst of it: inverted glints on the sills, wheel arches and Skarv's door handle. The rest is
  simplified geometry, visible in the zoom shots (the narrow-FOV shot magnifies a car at 17-35 m to near-hero size). At true
  size, in the field shots, the two variants are hard to tell apart. A follow-up for the kit is a curvature-aware LOD2 budget for
  the large body panels (more triangles on doors and fenders, fewer on the underbody).
- LOD1 (zoom, all tiers) is visually equivalent; the kit keeps the LED lamp emitters that carkit decimates.

## Also in this lane

- `src/game/scenarios.js`: the `arterial` declaration was lost in a merge, so every scenario that used `highwayStart` threw
  "arterial is not defined". It is back.
- `tools/sync.mjs` vendors `export/vehicles/lod-kit/*_lod[12].glb` into `public/vehicle-assets/lod-kit/` as they are.
