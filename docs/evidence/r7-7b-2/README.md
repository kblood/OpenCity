# R7-7b-2 evidence: street trees, night lamps, camera clearance

Shots: `shots/<tier>-<day|night>-<spot>.jpg`, 112 shots (HIGH, MEDIUM, LOW, MINIMAL; 14:00 and 22:00), real keys, chase camera.
`player.json` holds per-shot fps, draw calls, position and notes (`mapOpen`). `bench-night.json` is the A/B bench at 22:00.

## What changed
- Street trees: EZ-Tree oak and conifer (MIT, `public/tree-assets/LICENSE-EZ-TREE-MIT.txt`), pruned to a 3 m+ crown base, 20-35 cm trunk,
  8-12 m spacing, ~16 % conifers on local streets, tint variety. Near trees are instanced per 40 m cell (full detail within 64 / 44 / 28 / 14 m on
  HIGH / MEDIUM / LOW / MINIMAL); beyond that octahedral impostors (impostors kit) with a night glow so crowns are not black.
- Lamps every 28-33 m, both kerbs on arterials and downtown (staggered), one kerb elsewhere; sidewalk pools 9 x 26 m.
- The camera hides the rig of a pedestrian it stands inside (`pedestrians.keepCameraClear`).
- Full map: Escape, Map tab (M is mute by design). `mapOpen` is true in every tier's `player.json`.

## Bench, 22:00, RTX 3080 Ti, 15 s per variant (old = `realWorld=off`, blocks = `trees=blocks`, new = this branch)
| Tier | triangles old / blocks / new | draw calls old / blocks / new | p50 / p95 new (ms) |
|---|---|---|---|
| MINIMAL | 175k / 199k / 184k | 45 / 48 / 47 | 16.7 / 16.8 |
| LOW | 395k / 432k / 404k | 55 / 60 / 59 | 16.7 / 16.8 |
| MEDIUM | 607k / 650k / 606k | 99 / 104 / 102 | 16.7 / 33.3 |
| HIGH | 1.44M / 1.52M / 1.50M | 194 / 206 / 204 | 16.7 / 33.9 |
HIGH p95 is 33 ms for all three variants, so trees and lights are not the cause. The 23 fps HIGH downtown shot is the first shot of a run
(shader warm-up: 8.7 fps start, 44 fps walk at night). An earlier untiered build cost 2.6x triangles on MINIMAL; tiering brought it below blocks.

## Gaps
- Storefront spill and lit windows are not done.
- Tree pits are dark quads only; no grate meshes.
- Impostors are one size per species; at MEDIUM and LOW the 45-80 m hand-off band can look sparse (fewer leaves than the near mesh).
- Oak and conifer only; porting the tree system into the GameSystems vegetation kit is a follow-up.
- `keepCameraClear` has no unit test. Canopies are not swept by the camera (crowns start above 3 m).
- Not every one of the 112 shots was inspected one by one: about 15 spanning all four tiers were viewed; fps for all is in `player.json`.
- The farm runner hangs after its report, so jobs ran with `--local`.

## Far-tree impostor fix (follow-up)
The first build drew 30-120 m trees as bare twigs: a single orthographic bake of a leafy crown has sub-texel leaf coverage, which fell under the
impostor alpha clamp. Fix: the bake geometry gets denser leaf cards (`fattenFoliage`, each leaf quad scaled 1.8x on HIGH/MEDIUM, 2.0x LOW, 2.3x MINIMAL),
the clamp is 0.25, and LOW/MINIMAL bake at 56 px per sprite. Near meshes are untouched. `sweep/` holds 96 shots (4 tiers, day and night,
suburb and midrise, looking along and across the street from 0 and 60 m away). MINIMAL far crowns are slightly blocky, by design of the 56 px atlas.
The earlier "impostor hand-off can look sparse" gap is closed.
