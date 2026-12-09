# MEM-1: game memory (JS heap, textures) per tier

Lane MEM-1, 2026-12-09. Problem: one game load held 2.8–3.3 GB of JS heap and about 5 GB of Chrome on every tier and in
both worlds (docs/evidence/r7-6/bench/r76-all-tiers.json, Fable review 2026-12-09 section 3).

All numbers are on one machine, DESKTOP-4CE4B1R (RTX 3080 Ti, D3D11), through gpu-run `--local`. "Heap" is
`usedJSHeapSize` **after a forced full GC** (CDP `HeapProfiler.collectGarbage`), i.e. what the game retains.

## Cause (confirmed)

1. **Character rigs (the main cost while playing).** Every rig made its own GLTFLoader and re-parsed `base_body.glb`,
   its hair and each garment, so every NPC carried its own copy of every texture, geometry and all 92 morph targets
   (three.js keeps a float morph texture *and* a CPU copy per geometry). After the crowd arrives the old build holds
   2.66–2.98 GB and 820–900 textures on every tier. An idle load without input (no crowd) does not show it, which is
   why the first probe read only 683 MB.
2. **Vehicle multi-draw pools (always).** 81 BatchedMesh pools, each pre-sized to 64 K vertices (position, normal, uv,
   Uint32 index, some tangent/uv1): about 233 MB of mostly empty CPU arrays plus the same on the GPU.

Heap snapshot of the after-build (MEDIUM, legacy, `--snapshot`, summary by `scripts/lib/heap-summary.mjs`); what is left:

| Owner | MB | Where |
| --- | ---: | --- |
| Jolt wasm heap | 128 | GS `extensions/host/physics-jolt.js:6` (init), `:73-78` (JoltSettings) |
| Real world only: city data as small JS arrays/objects (`site.boxes`, tile `structures`/`buildings`) | ~280 | `src/game/buildings/view.js:209`, `src/game/city/real-city.js`, `real-world.js` |
| three.js morph-texture CPU copy, player body (live morphs) | 46 | `WebGLMorphtargets` |
| Geometries three still binds (VAO cache) but not in the scene (2219 vs 605) | 30–50 | `WebGLBindingStates`; owner not traced yet |
| GLB bodies kept by GLTFLoader parser caches (vehicle plugins, character templates) | ~30 | GS vehicle-materials plugins, character-cc `share.js` |
| Morph attributes on the shared templates (player + clothing) | ~30 | character-cc templates |
| Facade DataTextures (`fcAlbedo`, `fcNormal`, `fcRooms`, signs) | ~23 | `src/game/buildings` facades |
| Vehicle pools after the fix | ~20 | GS `vehicle-render/batches.js` |

Audio: with a click into the game (`--gesture`, so the AudioContext unlocks) the heap has 155 AudioBuffers and grows
by ~14 MB (492 vs 478 MiB); the PCM itself sits in Blink's native audio memory, outside `usedJSHeapSize`. Measured
before V1's real voice pack landed. Renderer process: 93 ImageBitmaps are never `close()`d after upload (~100 MB in the
scene), outside the JS heap.

## Fix (GameSystems 555a8ff, locked in vendor.lock.json)

- **character-cc** (`share.js`, new; `avatar.js`, `clothing.js`, `lifecycle.js`, `index.js`): each avatar/hair/garment
  GLB is parsed once per URL (`loadTemplate`), instanced per character with `SkeletonUtils.clone` and its own bone
  inverses; geometry instances share the template's attributes and index. NPCs (`qualityFor('npc').morphs = 'baked'`)
  bake their slider morphs into their own position/normal and carry no morph targets; the player keeps live morphs
  (wardrobe, sliders). Materials are cloned only for colour; shared textures are ref-counted in the resource owner, so
  disposal still frees them when the last character goes.
- **vehicle-render** (`batches.js`): a multi-draw pool starts at the size its first part needs (power of two, at least
  4 K vertices) and doubles as parts join. Note: once M1-E lands, patched paint and glass skip the pools (their materials
  have their own `onBeforeCompile`), so the pool count drops again.

## Before / after

Crowd walk at the plaza (`scripts/mem1-crowd.mjs`: real input, 14 s settle, then GC; heap MiB / three.js textures):

| Tier | legacy before | legacy after | real before | real after |
| --- | ---: | ---: | ---: | ---: |
| HIGH | 2707 / 900 | **505 / 285** | 2976 / 859 | **778 / 241** |
| MEDIUM | 2688 / 877 | **489 / 259** | 2956 / 859 | **757 / 237** |
| LOW | 2658 / 842 | **459 / 224** | 2936 / 853 | **737 / 235** |
| MINIMAL | 2732 / 818 | **374 / 200** | boot timeout | boot timeout |

Idle load (`scripts/load-memory-probe.mjs`, no input, 40 s): MEDIUM legacy heap 478 MiB, renderer process peak 1388 MB,
GPU process 1805 MB; MEDIUM real 756 MiB, renderer peak 1932 MB; HIGH 497 MiB, renderer 1256 MB; LOW 454 MiB;
MINIMAL 366 MiB, renderer 1051 MB. The old build idle: MINIMAL 2723 MiB, LOW 2650 MiB, renderer peak 4.5–5.0 GB and
the Chrome tree 18.6–19.0 GB private.

Targets: renderer peak ≤ 2 GB on MEDIUM: met (1388 legacy, 1932 real). JS heap ≤ 1 GB on HIGH: met in both worlds.
≤ 600 MB on MINIMAL: met in the legacy world (374); the real world carries ~280 MB of city data on top (see owners).

NPCs, variety, clothing, sliders (mem1-crowd, after): NPC meshes with morph targets 0 (before: 13 on HIGH, 27 on
MINIMAL); drawn rigs / skins / outfits HIGH 14/9/11, MEDIUM 9/6/9, LOW 7/4/6, MINIMAL 2/2/2 (before 12/9/10, 9/6/8,
5/3/4, 2/2/2); the player's `height` slider moves the morph influences and the skeleton and goes back on every tier.
Wardrobe: `scripts/c16-wardrobe-smoke.mjs` passed on HIGH, MEDIUM, LOW, MINIMAL (outfitter, helmet, barber, slot save
and reload, repeat-visit leak check: textures 208 → 208).

Uncapped frame time (`scripts/r7-5-bench.mjs --uncapped --worlds=legacy`, ABBA on DESKTOP-4CE4B1R, RTX 3080 Ti,
A = before, B = after, frame ms p50 / p95):

| Tier | A1 | B1 | B2 | A2 |
|---|---|---|---|---|
| HIGH | 28.5 / 49.4 | 26.9 / 34.4 | 23.5 / 31.9 | 28.0 / 50.3 |
| MEDIUM | 22.9 / 34.5 | 20.0 / 34.4 | 19.9 / 34.2 | 22.0 / 33.9 |
| LOW | 14.2 / 31.8 | 12.9 / 21.0 | 13.2 / 26.6 | 13.8 / 32.1 |
| MINIMAL | 29.0 / 78.5 | 10.4 / 18.9 | 10.1 / 18.1 | 11.4 / 29.4 |

After is equal or faster on every tier (no worse: met). Bench heap after GC: before 2660–2800 MiB, after 414–509 MiB;
textures before 916–971, after 298–353.

## Memory gate

`scripts/lib/memory-budget.mjs` holds the ceilings per tier (heap after GC / textures): HIGH 1000 / 450, MEDIUM 950 /
440, LOW 925 / 430, MINIMAL 850 / 380: the worst after-measurement of both worlds and of the bench (which loads more
textures than the idle walk: 345–353, MINIMAL 298) plus headroom, far under the old
2.7 GB / 900. They are enforced by:

- `npm run gate` (`scripts/gate-smoke.mjs`, part `memory`, both worlds): fails the gate over a ceiling;
- `scripts/r7-5-bench.mjs`: every row carries `heapGcMB`, `textures`, `budget`, `overBudget`; exit 1 over budget;
- `scripts/load-memory-probe.mjs` and `scripts/mem1-crowd.mjs`: fail over budget (`--report-only` for before-runs).

`tests/memory-budget.test.js` checks the old load fails on every tier. Lower a ceiling when a lane makes the game
leaner; never raise one without saying why here.

`npm run gate` on the master merge (a9a21393, `farm-gate.mjs --lane=mem1`, ran on DESKTOP-4CE4B1R because the farm
runners were offline): 18 / 18 PASS in both worlds. Memory part, MEDIUM: legacy heap 512 MiB / 258 textures, real
794 MiB / 289 textures (ceiling 950 / 440).

## Tools added

- `scripts/load-memory-probe.mjs`: `--snapshot` (V8 heap snapshot, summarised in `<name>-heap.json`: bytes by
  constructor and array-buffer owners by retainer path; parses 1 GB+ snapshots from a Buffer), `--gesture`, heap
  breakdown by geometry kind, morph textures, textures and V8 backing stores.
- `scripts/mem1-crowd.mjs`: the crowd check above, with a chase-cam shot and one turned towards the nearest NPCs.

## Known / open

- Unit tests after merging origin/master (with R4-1c's far-field test update): 649 / 649 pass
  (`node --test --test-concurrency=3`).
- Real-world MINIMAL boot times out at 240 s, before and after this lane; seen in AST-0 too, under investigation.
- M1-E (now on master) makes materials with their own onBeforeCompile / customProgramCacheKey unpooled, so the
  vehicle pool count drops again with it; the 233 → 20 MB pool figure was measured before M1-E.
- The real-world anchor `plaza-market` draws no full NPC rigs on any tier (before and after), so NPC variety is checked
  in the legacy world.
- Follow-ups (not in this lane): real-city data as typed arrays or dropped after build (~280 MB); Jolt world sizing
  (128 MB); `ImageBitmap.close()` after upload; bake the player's morphs outside the wardrobe (46 MB); find the ~1600
  geometries three keeps bound but not in the scene.

## Shots

Before / after, HIGH, legacy (`before-legacy-high-crowd.jpg`, `after-legacy-high-crowd.jpg`), real
(`before-real-high-crowd.jpg`, `after-real-high-crowd.jpg`), MINIMAL legacy (`after-legacy-minimal-crowd.jpg`),
wardrobe result HIGH and MINIMAL (`after-wardrobe-high.jpg`, `after-wardrobe-minimal.jpg`).
Turned towards the nearest NPCs, HIGH legacy (`before-legacy-high-npcs.jpg`, `after-legacy-high-npcs.jpg`): the same
people, outfits and hair; the after build bakes their slider morphs (npcMorphMeshes 13 → 0).
