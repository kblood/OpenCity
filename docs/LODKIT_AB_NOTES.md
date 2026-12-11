# LOD kit vs carkit: car LODs in game (A/B)

The GameSystems LOD kit (`tools/lod`, `gamesystems-lod-kit@0.5.1`) builds LOD1 / LOD2 of the two carkit cars from their LOD0
(`export/vehicles/lod-kit/` in GameSystems, vendored into `public/vehicle-assets/lod-kit/`). The game still ships carkit's
hand-built LODs; `?carLods=kit` swaps in the kit's for the Linden saloon and the Skarv GT (`src/game/vehicles/visuals.js`), so
players are not affected. This note is the in-game evidence: the 0.4.1 A/B found LOD2 visual regressions against carkit,
0.5.0 fixed them, and 0.5.1 fixes what the 0.5.0 A/B still showed at zoom.

## What changed in the kit

### 0.5.1 (GameSystems 6ee08ee): what the 0.5.0 zoom shots still showed

| 0.5.0 LOD2 finding (in game, zoom shots) | 0.5.1 fix (generic, in the kit) | regression test (`tools/lod/test/lod051.test.mjs`) |
|---|---|---|
| Skarv: diagonal wedges on the doors and rear haunches. Off-60 was 0 %, so the report did not see them | A metric that does: `shadingDiff` renders LOD0's and the level's vertex normals from 9 views (384 px) and reports the mean angle, the share over 20 / 35 degrees and `seamPct` (hard steps the level adds where LOD0 is smooth); a level over `checks.shadingSeamWarnPct` (1 %) warns. The fix: `normals: "clamp"` (default) keeps LOD0's normal at every corner within `repairNormalsDeg` (45) of its face and turns the others only as far as needed (0.5.0 replaced them with face normals). The vehicle preset gives `Paint*` `ratioScale: 3` at LOD2 (paid by the wheels), so long triangles no longer cut across the haunch | clamp leaves a round sphere byte-identical and turns a ridge only to the limit; a wedge raises `shadingDiff`; the kit report carries it |
| Linden: wiper arms left as dark triangles on the windscreen base | `rules[].near`: drop islands of given materials lying next to an anchor (`Wiper_*`) below a size; the vehicle preset uses it at LOD2 (Linden 6 islands / 486 triangles, Skarv 4 / 290); cowl strip and sills stay | wiper islands go, the rest stays |
| Linden: a dark slab (the cabin backer) behind the windscreen | A backer cell whose box shows through the level's glass in a review view is left out, unless it sits right behind a see-through gap (`throughGlass: true` turns the rule off) | a van with a glass nose gets no backer behind the glass, and its shut line stays closed |
| Door side glass cut to 3-4 triangles, left and right panes different | `minTriangles: 24` on `Glass_*` at LOD2; **near** mirror pairs (triangle counts within 3 %) take the partner's result, mirrored through the median plane of the matched vertices: Linden's doors and panes, Skarv's doors, panes, lamps and wheels | a near mirror pair with an extra clip comes out an exact mirror |

LOD2 `shadingDiff` from the kit reports (mean degrees / share over 35 degrees / seams):

| Car | carkit LOD2 | kit 0.5.0 LOD2 | kit 0.5.1 LOD2 |
|---|---|---|---|
| Linden saloon | 3.71 / 0.11 / 0.13 % | 4.91 / 0.26 / 1.42 % | **2.48 / 0.09 / 0.52 %** |
| Skarv GT | 5.26 / 0.08 / 0.11 % | 6.18 / 0.34 / 1.80 % | **3.58** / 0.43 / **0.48 %** |

0.5.1's LOD2 normals are closer to LOD0's on average than carkit's, and its seams fell to about a third of 0.5.0's, but carkit
still has fewer hard seams (0.11-0.13 %). Skarv's over-35 share is the cabin backer seen from straight above through the roof
glass (284 pixels), a view the game does not use; from the street views it is 0.04-0.24 %.

### 0.5.0 (GameSystems 6f4d399): the LOD2 regressions from the 0.4.1 A/B

| 0.4.1 LOD2 regression (in game, zoom shots) | 0.5.0 fix (generic, in the kit) | regression test (`tools/lod/test/lod2.test.mjs`) |
|---|---|---|
| Side mirrors gone: `Door_FL_Mesh` lost `Trim_SatinBlack`, the housing (an island in that primitive); `prune: false` not honoured | Primitives of a mesh that touch a protected part are protected too; the islands that touch a shield get a triangle floor of their own (`minTriangles: 48` on `Mirror_*`) | mirror housing >= 24 triangles, `protected` lists `Trim_SatinBlack`, glass >= 48 |
| Wheels folded to one `Chrome_Bright` rhombus of 88-92 triangles, no spokes | `keepMaterials: true` + `minTriangles: 96` on `Wheel_*`: each wheel material stays its own part with a floor; a level that misses a floor is retried at a higher ratio | every wheel material kept, each >= 96 triangles |
| Door / fender panels crumpled: 8.4-8.8 % of LOD2's surface had a vertex normal > 60 degrees off its face (carkit 0.02-0.08 %), 176 / 212 inverted faces (carkit 0) | Normals rebuilt after simplification and split by crease angle (`creaseNormalsDeg: 40`); faces wound against all their corner normals are removed (unless the source is authored that way); the report's `shading` measures both | a folded grid and a V fold shade clean; the pilot cars report off-60 0 % and 0 inverted |
| Skarv: black bar floating at the cowl; Linden: dark lines at the windscreen base | A backer box may not sit in front of LOD0's outer skin seen from above; parts LOD0 shows less than 0.25 % of from outside are dropped at LOD2 (`dropHidden`: the hood cavity shell, the wipers) | top-view skin test: no backer pixel in front; hidden parts reported |
| Linden left / right asymmetry: `Door_RR` 214 chrome triangles, `Door_RL` 8, a light strip on the right sill | Simplification on a one-vertex-per-position copy (`weldPositions: "compact"`), so both sides collapse alike (now 4 / 3 chrome, 129 / 128 paint); exact mirror pairs take one result, mirrored (`symmetry`) | a shuffled mirrored strip gives equal counts and mirror-image corners |
| `Lamp_Tail_L_Unit` partOutline warning (30.69 %) | Error-balanced budget fit (`fit: "error"`): one error scale for all parts under `maxTriangles` | no LOD2 `partOutline` warning on either pilot car |

### 0.4 / 0.4.1 (GameSystems a6be525, 419172a)

- **Lamp budget** (`lamps: { maxTriangles: 900 }` at LOD2): the emissive lamp parts are reduced in a pool of their own and every
  lit island survives.
- **Quantization** (KHR_mesh_quantization): 16-bit normals at LOD1, 8-bit at LOD2, 16-bit UVs. Positions stay float, because the
  vehicle-render batcher bakes node transforms into them.
- **Backers** (`Backer_Cabin`): dark boxes inside the shell behind the door shut lines, in the darkest mergeable material, so
  LOD2 does not show the street through them and they cost no draw call.

## Files: kit vs carkit

From the kit reports (`lod-kit build` / `lod-kit check`). See-through is the largest share of LOD0's body, over the front 3/4,
side and rear 3/4 views, where a level shows the background through a hole in its own outline. Off-60 is the share of LOD2's
surface whose vertex normal is more than 60 degrees off the face it shades.

| Car | Level | carkit tris / draws / bytes | kit 0.5.1 tris / draws / bytes | see-through carkit / kit 0.5.1 | kit 0.5.0 tris / draws / bytes |
|---|---|---|---|---|---|
| Linden saloon | LOD1 | 44,519 / 139 / 2,383,504 | **35,500 / 102 / 1,325,236** | 0.033 / 0.012 % | 35,500 / 102 / 1,392,828 |
| Linden saloon | LOD2 | 7,883 / 96 / 579,620 | **7,666 / 89 / 399,048** | 0.627 / 0.087 % | 7,571 / 89 / 393,944 |
| Skarv GT | LOD1 | 44,529 / 115 / 2,342,856 | **33,089 / 86 / 1,176,260** | 0.325 / 0 % | 33,045 / 86 / 1,240,724 |
| Skarv GT | LOD2 | 7,913 / 83 / 547,148 | **7,406 / 73 / 363,048** | 1.089 / 0.062 % | 7,380 / 73 / 358,932 |

At LOD2 the 0.5.1 kit has fewer triangles (-2.8 / -6.4 %), draw calls (-7 / -12 %) and bytes (-31 / -34 %) than carkit on both
cars. Against 0.5.0 it spends 26-95 more triangles (kept door glass, paint over wheels). Both kit LOD2s have 0 % off-60 and no
inverted faces (0.4.1: 8.4-8.8 % and 176 / 212; 0.4.1 LOD2 files: 7,754 / 80 / 410,320 and 7,676 / 70 / 346,376). Every kit level
passes every check with no warning. (OpenCity serves carkit's files split by `tools/sync.mjs`, 4-12 bytes smaller. The kit's files
are copied as they are, because the split's tight repack breaks the 4-byte alignment of the quantized accessors.)

## How the A/B was run

- **Browser build, not Unity.** The kit's LODs feed the web game's vehicle renderer. The Unity client (OpenCityUnity) does not
  draw vehicles yet, so it has nothing to compare.
- `scripts/lodkit-ab.mjs`, through `scripts/gpu-run.mjs`, on DESKTOP-4CE4B1R (RTX 3080 Ti; 0.4.1's ab4/ab5 ran on the RTX 5090).
  One farm job per tier; both variants ran in the same job on the same machine. Each variant is a fresh page at
  `?perf=1&ambient=off` (no traffic, people, transit or animals), 14:00, the Outer Reach highway (`lod-sweep` scenario).
- Per car and band, the camera sits at the middle of that tier's LOD band (`CAR_LOD` with `withLODDetail('balanced')`). A
  narrow-FOV **zoom** shot shows the hero car at the size of a normal shot. Then a 5 s capture runs, a field of 8-12 copies of
  the car is spawned across four lanes (4-8 on LOW / MINIMAL), the **field** shot is taken, and a second capture runs.
- Order: 0.5.0 ran ABBA (ab6 alternates which variant goes first per tier, ab7 reverses every tier; counts are the mean of both).
  0.5.1 ran once (ab8), the variant order alternating per tier (the sheet headers name it). The counts do not depend on the order:
  carkit's ab8 counts match ab6 / ab7 to the triangle.
- **Faulted pages are retried.** This machine is also a desktop in use, and the farm runs Chrome there at idle priority. Some pages
  came up with a broken WebGL context: shader programs that did not validate (`VALIDATE_STATUS false`, null info logs), and cars
  drawn without their materials (dark paint, black chrome, no environment). In the first runs this hit the kit page 3 times;
  in later runs it hit carkit pages too, so it is the machine, not the kit's files (which are valid: every index is in range
  and nothing is NaN). The harness now throws such a page away and runs the variant again on a fresh one, up to three tries, and
  waits up to 120 s for frames (`c3606116`, `782e951f`). The faulted runs (ab6 MEDIUM, ab7 HIGH) were redone. In ab8 the
  desktop was also running other lanes' Unity test jobs: MEDIUM lost its WebGL context on all three tries and MINIMAL timed out on
  three carkit pages, so both tiers were run again (MINIMAL with carkit first). None of the runs in the sheets or numbers has a
  page error.

```
node scripts/gpu-run.mjs -- node scripts/lodkit-ab.mjs --label ab6 --tiers high   --first 0 --build   # and per tier:
#   ab6: high 0, medium 1, low 0, minimal 1     ab7: high 1, medium 0, low 1, minimal 0   (--first)
node scripts/gpu-run.mjs --local -- node scripts/lodkit-ab-sheet.mjs --label ab6 --repeats ab7 --sheets
# 0.5.1: --label ab8, --local (the farm's other browser runners were off), first: high 0, medium 1, low 0, minimal 0
```

## In game: kit vs carkit

RTX 3080 Ti, vendored GameSystems 6ee08ee (kit 0.5.1), run ab8. "Field" is what the spawned cars add, and every field car was
drawn at the band's level. The 0.5.0 column is ab6 + ab7.

| Tier | Car | Band (m) | field cars | carkit draws / tris | kit 0.5.1 draws / tris | tris change | kit 0.5.0 tris |
|---|---|---|---|---|---|---|---|
| HIGH | Linden | LOD1 (14.5) | 8 | 220 / 386,140 | 220 / 315,438 | -18.3 % | 315,436 |
| HIGH | Linden | LOD2 (35) | 12 | 348 / 105,708 | 348 / 95,952 | -9.2 % | 93,552 |
| HIGH | Skarv | LOD1 (14.5) | 8 | 220 / 380,021 | 220 / 291,926 | -23.2 % | 291,522 |
| HIGH | Skarv | LOD2 (35) | 12 | 348 / 102,708 | 348 / 92,472 | -10.0 % | 91,944 |
| MEDIUM | Linden | LOD1 (10.5) | 8 | 220 / 341,358 | 220 / 279,214 | -18.2 % | 279,010 |
| MEDIUM | Linden | LOD2 (26) | 12 | 348 / 105,708 | 348 / 95,952 | -9.2 % | 93,552 |
| MEDIUM | Skarv | LOD1 (10.5) | 8 | 228 / 340,547 | 230 / 262,655 | -22.9 % | 262,258 |
| MEDIUM | Skarv | LOD2 (26) | 12 | 348 / 102,708 | 348 / 92,472 | -10.0 % | 91,944 |
| LOW | Linden | LOD1 (7.3) | 4 | 98 / 147,130 | 98 / 121,062 | -17.7 % | 120,750 |
| LOW | Linden | LOD2 (17.5) | 8 | 232 / 70,472 | 232 / 63,968 | -9.2 % | 62,368 |
| LOW | Skarv | LOD1 (7.3) | 4 | 88 / 145,716 | 92 / 112,559 | -22.8 % | 112,255 |
| LOW | Skarv | LOD2 (17.5) | 8 | 232 / 68,472 | 232 / 61,648 | -10.0 % | 61,296 |
| MINIMAL | Linden | LOD1 (10) | 4 | 114 / 154,120 | 114 / 127,379 | -17.4 % | 127,069 |
| MINIMAL | Linden | LOD2 (20) | 8 | 232 / 70,472 | 232 / 63,968 | -9.2 % | 62,368 |
| MINIMAL | Skarv | LOD1 (10) | 4 | 114 / 151,559 | 116 / 117,907 | -22.2 % | 117,601 |
| MINIMAL | Skarv | LOD2 (20) | 8 | 232 / 68,472 | 232 / 61,648 | -10.0 % | 61,296 |

Timing is in [numbers.json](lodkit-ab/numbers.json) (field GPU ms, frame p50/p95) but is not a result here: on this shared
desktop, frame p50 ranged from 17.5 ms (vsync) to over 2.9 s when the desktop stalled Chrome (ab7 MEDIUM), and the field's GPU
time swings by several ms between the two runs of the same row. The 0.4.1 timing on the RTX 5090 (vsync-bound, the field's GPU
time within noise between the variants) is the reference; 0.5.0 and 0.5.1 draw fewer triangles than 0.4.1 and the same draw calls.

Sheets, one per tier (rows: Linden LOD1, Linden LOD2, Skarv LOD1, Skarv LOD2; columns: carkit zoom, kit zoom, carkit field,
kit field; shots from ab8, kit 0.5.1): [HIGH](lodkit-ab/high.jpg), [MEDIUM](lodkit-ab/medium.jpg), [LOW](lodkit-ab/low.jpg),
[MINIMAL](lodkit-ab/minimal.jpg).

## Findings

### 0.5.1 (ab8, zoom and field shots on all four tiers)

- **Fixed in game:**
  - **Linden's wiper arms** are gone on every tier. The windscreen base shows the cowl strip only.
  - **Linden's cabin backer** no longer shows as a dark slab through the windscreen or the front side glass. The glass shows the
    far side of the shell, as carkit's does.
  - **Door glass** keeps its outline, and left and right match.
  - **Skarv's doors** have no hard diagonal wedges any more.
  - **Closed shell:** the shut lines and the grille stay closed (backers plus a dark grille). carkit's LOD2 still shows the road
    and a wheel through Linden's grille and the street through Skarv's front intakes.
- **Still visible at zoom (LOD2 only):**
  - **Linden** has dark creases at the front and rear door handles and a crease on the front fender.
  - **Skarv** shows a broad lighter facet on the rear haunch and faint diagonal lines on the door below the window.
  - carkit's LOD2 panels are smoother there. This matches `shadingDiff`: the kit's mean angle is lower than carkit's, but its
    seam share is 0.48-0.52 % against carkit's 0.11-0.13 %.
  - At true size, in the field shots, the two variants cannot be told apart on any tier.
  - The next step for the kit is the seams near small features that cut the panel, the handles and the haunch's long
    triangles. A higher paint ratio would cost triangles the kit no longer has to spare against carkit.
- **Triangles, in game.**
  - **LOD1:** 17-18 % fewer than carkit on Linden and 22-23 % fewer on Skarv, every tier.
  - **LOD2:** 9.2 % fewer on Linden and 10.0 % fewer on Skarv. 0.5.0 was 11.5 / 10.5 %; 0.5.1 spends the difference on door
    glass and paint.
  - **Draw calls:** equal at LOD2, and within 0-4 per field at LOD1, as with 0.5.0.
- LOD1 is visually equivalent to carkit on every tier.

### 0.5.0 (ab6 + ab7)

- **The 0.4.1 LOD2 regressions are gone in game**, on every tier (zoom column):
  - **Mirrors**: both cars keep their mirror housings and glass at LOD2.
  - **Wheels**: the kit's LOD2 wheels have their spokes, with the alloy, gloss black and chrome parts, like carkit's.
  - **Panels**: Linden's doors and fenders no longer crumple. Skarv's door still shows a few faint diagonal facets at zoom: that
    is the geometry of a 7,380-triangle car (the report measures 0 % off-60 and no inverted faces). At true size, in the field
    shots, the two variants are hard to tell apart. carkit's LOD2 has facets of its own on the same panels.
  - **Cowl / windscreen base**: no black bar on Skarv and no dark lines at Linden's windscreen base.
  - **Left / right**: no light strip on Linden's right sill.
- **Triangles, in game.** At LOD1 the kit draws 18 % fewer triangles (Linden) and 22-23 % fewer (Skarv) on every tier (0.4.1:
  8-9 % and 16-17 %). At LOD2, 11.5 % (Linden) and 10.5 % (Skarv) fewer; with 0.4.1 Skarv was level (+0.1 %).
- **Draw calls, in game: equal at LOD2** (29 per car for both) and within 0-4 per field at LOD1. The instanced batches are per
  model and material, so the kit's fewer primitives per file do not show. The lamp meshes still stay out of the batches in both
  variants (`batches.js` `lampChannel` only knows `Lamp_(Head|Tail|Brake|Reverse)_[LR]` and `Lamp_Indicator_[FR][LR]`
  ancestors, the cars' lamp nodes are named `Lamp_Head_L_Emit` and similar). That is a vehicle-render follow-up (GameSystems),
  not something the LOD kit can fix.
- **See-through.** carkit's LOD2 Linden shows the road and its own wheel through the grille, and both carkit LOD2s show the
  street through the door shut lines. The kit's LOD2s are closed (backers plus a dark grille), on every tier.
- LOD1 (zoom, all tiers) is visually equivalent; the kit keeps the LED lamp emitters that carkit decimates.

## Also in this lane

- `src/game/scenarios.js`: the `arterial` declaration was lost in a merge, so every scenario that used `highwayStart` threw
  "arterial is not defined". It is back.
- `tools/sync.mjs` vendors `export/vehicles/lod-kit/*_lod[12].glb` into `public/vehicle-assets/lod-kit/` as they are.
