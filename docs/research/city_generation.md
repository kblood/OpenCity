# Procedural city generation and rendering at scale

Status: research note, no code changes. Current baseline: `src/game/city/generate.js` builds a seeded 6 x 6 grid (48 m pitch, 12 m roads, 140 box buildings, one plaza), emits `laneGraph` (49 intersections, 336 endpoints, 168 directed lane edges, 428 connectors) and `spawns`, and renders instanced chunks in `view.js`. P0 steady draw calls are 25 to 44 and triangles are about 40k to 44k per tier, dominated by the player mesh.

## 1. Methods compared

| Method | Visual quality | Generation cost | Runtime cost | Complexity | Fit (browser / Quest) |
|---|---|---|---|---|---|
| Grid / template blocks (current) | Low realism, very predictable | Trivial | Trivial | Low | Good, but cannot grow into a city |
| L-system road growth (Parish and Müller 2001) | Plausible hierarchies | Low | Build-time only | Medium | Good if baked at load |
| Tensor-field streets (Chen et al. 2008) | High, controllable, with districts from the field | Low to medium | Build-time only | Medium-high | Good; the field also gives zoning and lot directions |
| Agent-based growth (turtle/particle) | Organic, sometimes messy | Medium | Build-time only | Medium | Fine, but tuning is slow |
| Wave Function Collapse (WFC) | Strong for modular detail (facades, pieces) | Medium, can fail and retry | Build-time only | Medium | Good for buildings and tiles, poor as a road planner |
| Shape grammar / CGA (Müller et al. 2006) | High for buildings | Medium | Mostly merged geometry | High | Good as an offline or lazy-per-lot step |
| Modular kits + facade shaders | Good with trim sheets | Low | Low, few materials | Medium | Best for Quest-class detail |

Notes on sources. Parish and Müller's paper is widely cited for L-system road generation driven by population and terrain maps; critics note it ignores building usage ([history.siggraph.org/?p=116923](https://history.siggraph.org/?p=116923)). Chen et al. (ACM TOG 27(3), 2008) define the tensor-field street workflow with interactive editing ([sci.utah.edu/~chengu/street_sig08/street_project.htm](https://www.sci.utah.edu/~chengu/street_sig08/street_project.htm)). Müller et al. (ACM TOG 25(3), 2006) introduce CGA shape rules for building facades ([course.khoury.northeastern.edu muller_buildings.pdf](https://course.khoury.northeastern.edu/cs5150f14/readings/muller_buildings.pdf)). WFC is analysed as constraint solving by Karth and Smith (FDG 2017) ([escholarship.org/uc/item/1f29235t](https://escholarship.org/uc/item/1f29235t)); Stålberg's use of WFC for Bad North dioramas and Townscaper's hand-built tile pieces are described in [gamedeveloper.com](https://www.gamedeveloper.com/game-platforms/how-townscaper-works-a-story-four-games-in-the-making). I did not find a GDC talk by Stålberg on Townscaper, and I did not find a GDC talk on Cities: Skylines road generation, so no claims rest on those.

**Recommendation for OpenCity:** tensor-field or L-system roads (offline, deterministic) for the network; block subdivision and zoning from the tensor field; lots filled by a small shape grammar or modular kit; facades in shaders; WFC only for modular interior detail if ever needed.

## 2. Recommended pipeline

Each stage is a pure function of `(seed, tile coordinates, quality config)`.

1. **Terrain and elevation.** Height from a seeded noise field, flattened under roads. Stored per tile as a small heightfield (for example 33 x 33 samples per 128 m tile).
2. **Road network.** Tensor field with 2 to 4 major axes plus user or seed-driven anchors. Streamlines produce major roads, then minor streets. Output a planar graph: nodes, edges (width, class, speed limit).
3. **Intersections and lane graph.** Derive intersections by merging nodes within a radius. Each road edge becomes lanes; connectors are straight or quadratic Bezier, matching the current schema.
4. **Blocks and zoning.** Faces of the planar graph become blocks. Zoning from distance-to-centre and noise. Park and plaza faces are reserved.
5. **Lots.** Split blocks into lots with recursive subdivision (oriented to the nearest road). Each lot gets frontage, depth, and a height budget from its zone.
6. **Buildings.** Per lot: pick a kit or grammar rule set from zone and seed. Output an instance (kit id, transform, height) plus a collision proxy. Facades use a shader driven by window grid parameters, so windows are not geometry.
7. **Props.** Trees, lamps and planters placed along frontage, instanced.
8. **Collision.** Per tile: one box or convex hull per building footprint (extruded), road as a single heightfield or box set. Never triangle-mesh the city.

Determinism: derive a sub-seed per tile with a hash of `(seed, tileX, tileZ, stage)`, never a shared sequential RNG. The current `randomSequence` is fine per stage. Results are then independent of load order, which matters for the 30/60/90 FPS determinism review.

## 3. Streaming design

- Tiles of 128 m (about 2.7 x 2.7 blocks at the current pitch). Each tile holds stage outputs as typed arrays and a list of instance records.
- Generation runs in a Web Worker, one tile per message, budget 4 ms per frame on the main thread for uploads only. Cache by tile key in IndexedDB or memory with an LRU limit.
- Load radius by tier: HIGH 3 tiles, MEDIUM 2, LOW 2 (coarser LOD), MINIMAL 1. Unload beyond radius plus one.
- Idle cost: once all tiles in radius are built and the camera is still, do no work (this matches the existing suspend logic).

## 4. Rendering per tier (proposed budgets)

These budgets are engineering targets, not measurements. Validate on Quest hardware before committing. Triangle counts exclude the player.

| Tier | Draw calls (steady) | Triangles (scene) | Buildings | Techniques |
|---|---|---|---|---|
| HIGH | up to 120 | up to 300k | full kit instances, shader windows, local shadow map (existing) | BatchedMesh per tile per material; LOD0 meshes within 80 m |
| MEDIUM | up to 80 | up to 150k | kit instances, shader windows, no shadow | BatchedMesh; LOD1 beyond 80 m |
| LOW | up to 40 | up to 60k | extruded boxes plus roof detail | one InstancedMesh per tile per class; impostors beyond 150 m |
| MINIMAL | up to 20 | up to 20k | boxes only | merged geometry per tile; flat-colour impostor ring |

Mechanisms:
- **BatchedMesh** (three.js r159+) packs many geometries sharing one material into one draw call; it falls back to a slower path without multi-draw support ([threejs.org BatchedMesh docs](https://threejs.org/docs/api/en/objects/BatchedMesh.html)). Benchmark it on the target device; forum reports show mixed gains ([discourse thread](https://discourse.threejs.org/t/why-did-the-performance-worsen-significantly-when-i-used-multidrawinstances-in-batchedmesh/78581)).
- **Texture atlases and trim sheets:** one atlas per zone family, 2048 px or 1024 px on LOW. Facade and window detail from tiling UVs.
- **Occlusion:** tile-level frustum culling is enough at these densities. Add a coarse distance-based hide before any occlusion queries; occlusion queries are not worth the cost on Quest.
- **LOD:** switch at fixed distances with hysteresis. Impostors for distant tiles are baked once from a lower-tier render.

## 5. Evolving from the current grid generator

The current `generateCity()` returns `laneGraph` and `spawns`. Consumers (vehicles, AI nav, checkpoints) depend on lane IDs, coordinates, direction and speed limit.

Plan:
1. Keep the public contract. Add a `version` field and `generateCity({ seed, mode: 'grid' | 'tensor' })`. The grid mode stays as the test fixture and the default until the new mode passes the existing graph checks (intersection counts, lane edge pairing, spawn-on-lane).
2. Refactor internals so lane derivation takes a generic planar road graph. The grid becomes one producer of that graph.
3. Lane IDs must be stable per road edge, not per array index, so saved references and AI routes survive a regeneration with the same seed.
4. Chunking: replace the fixed `chunkSize: 2` with tile keys. Existing `view.js` batching maps onto tiles with little change.
5. Keep spawn sampling as lane midpoints; the new graph only needs the same fields.

## 6. Prioritised implementation list

1. Define the planar road graph type and derive the existing lane graph from it (no visual change; regression test on the 49 / 336 / 168 / 428 counts). Low risk, unblocks everything.
2. Per-tile hash seeding and tile keys; move the current 6 x 6 grid to a single tile to prove the path.
3. BatchedMesh per tile and per-tier draw budget assertions in the smoke test.
4. Building kits with facade shader windows (removes window geometry; biggest triangle saver on Quest).
5. Tensor-field road producer behind `mode: 'tensor'`.
6. Lot subdivision and zoning from the field.
7. Worker-based tile generation with LRU cache and radius per tier.
8. Terrain heightfield with road flattening.
9. Impostors for LOW and MINIMAL distant tiles.
10. Collision proxies per building footprint, generated with the lot.

Open items: the 300k-triangle HIGH budget and 120-call target are unmeasured; Quest timing needs a device run. The player mesh currently dominates triangles and is out of scope here.
