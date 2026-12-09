# OpenCity pathfinding: research and recommendation

Scope: pedestrians, traffic, police, player GPS/minimap routes. Target: a few hundred to a few thousand agents in browser and Quest-class WebXR. Existing code: `src/game/city/lane-graph.js` (directed lanes between grid intersections, turn connectors with speed limits), `GameSystems/extensions/ai/nav.js` (8-neighbour A* on a baked grid, string pulling, `version` for repath), `steering.js` (`moveTo`, separation, simple sidestep avoidance).

Budget figures below are estimates for planning, not measurements. Measure with the perf HUD before locking them.

## Sources

- Geisberger et al., Contraction Hierarchies (WEA 2008): https://www.doi.org/10.1007/978-3-540-68552-4_24 ; journal version (Transportation Science 2012): https://econpapers.repec.org/RePEc:inm:ortrsc:v:46:y:2012:i:3:p:388-404
- Botea, Muller, Schaeffer, Near Optimal Hierarchical Path-Finding (HPA*, 2004): https://webdocs.cs.ualberta.ca/%7emmueller/ps/hpastar.pdf
- Harabor and Grastien, Jump Point Search: https://en.wikipedia.org/wiki/Jump_point_search
- van den Berg et al., RVO (ICRA 2008) and ORCA: https://www.cs.unc.edu/~geom/RVO/icra2008.pdf ; https://gamma.cs.unc.edu/RVO2/
- Flow fields for tower defense (Red Blob Games): https://redblobgames.com/pathfinding/tower-defense
- Emerson, "Crowd pathfinding and steering using flow field tiles", Game AI Pro 360 (CRC, 2019). Known only from secondary citations; not verified against the text.
- recast-navigation-js (Recast/Detour WASM, crowd and temp obstacles): https://www.npmjs.com/package/recast-navigation
- three-pathfinding (Don McCurdy, navmesh queries for three.js): https://github.com/donmccurdy/three-pathfinding

## 1. Option comparison

| Option | Quality | CPU / memory | Complexity | Fit (browser / Quest) |
|---|---|---|---|---|
| A* on lane graph (time cost) | Optimal for the graph; respects one-way and turns | ~0.05-0.3 ms per query at 1k nodes (est.); tiny memory | Low; graph already exists | Excellent |
| Bidirectional A* | Same result, fewer expansions on long routes | Small gain at this size | Low-medium | Good, not needed yet |
| Weighted A* (w=1.2-1.5) | Near-optimal, faster | Faster; fine for traffic and pedestrians | Low | Good for crowds |
| Jump Point Search | Exact on uniform grids only | Big win on open grids | Medium | Plazas/open floors only, not roads |
| Contraction hierarchies | Exact, very fast queries | Preprocessing; overkill below ~5k nodes | High | Only if the graph grows past that |
| HPA* (cluster abstraction) | Near-optimal | Per-chunk precompute; repairs locally on edits | High | Useful for streamed huge maps; later |
| All-pairs table (Dijkstra per intersection) | Exact, O(1) lookup | 1k nodes ~4 MB as Float32 | Low | Good for traffic and GPS lookups |
| Navmesh (Recast WASM) | Best for free-form floors and interiors | WASM 1-3 MB; bake at load; crowd module heavy | High | Overkill for flat sidewalk strips |
| Grid (nav.js, 1 m cells per chunk) | Simple; fine for plazas | 16k cells per 128 m chunk; A* 0.5-1 ms on long paths | Low | OK for MEDIUM/HIGH plazas |
| Sidewalk waypoint graph | Good for city blocks | Smallest; ~4x lane-graph nodes | Low-medium | Best for pedestrians |
| Flow field (integration field per chunk) | Every cell knows its way to one target | O(cells) per rebuild (~16k cells, ~1-2 ms once) | Medium | Best for many agents to one target |
| Web Worker for batched queries | Keeps main thread free | postMessage copies; SharedArrayBuffer needs cross-origin isolation | Medium | Plain postMessage; WASM not needed |
| ORCA | No oscillation; multi-agent safe | O(k) LP per agent, k neighbours ~5-10 | Medium | Fine for <=200 close agents |
| Simple steering (separation + sidestep) | Jittery in dense crowds | Trivial | Low (exists) | Fine for far/low tiers |

## 2. Recommendation per agent type

**Traffic cars (hundreds).** Route on the lane graph with A* using time cost (length / speedLimit, plus a turn penalty). Cache routes per (origin intersection, destination district) and share them across cars. Cars follow lane centre lines with the existing `moveTo`; no per-car navmesh. Re-plan only when the closure version changes.

**Police (tens).** Pursuit uses the same lane graph. Re-plan toward the player's nearest lane every 1-2 s, staggered by agent id, with weighted A* (w=1.3). Roadblocks are edge closures that bump the graph version.

**Pedestrians (up to ~2000 total, ~200 in simulation range).** Route on a sidewalk waypoint graph (corners and midblock nodes derived from the lane graph), not on a grid. Local motion uses existing separation and `moveTo`. Crowds fleeing to a shared target (gunfire, police, a stadium) share one flow field per chunk, rebuilt on target change, instead of per-agent A*.

**Player GPS and minimap.** Vehicle route: A* on the lane graph, computed once per destination and drawn as a polyline. Walking route: sidewalk graph. Re-plan on deviation (about 25 m off route) or closure version change. The minimap reads the cached polyline; it never queries per frame.

**Grid (nav.js) role.** Keep it for plazas, parks and interiors: one grid per streamed chunk at 0.5-1 m cells. Do not use 0.2 m cells city-wide: 1 km^2 at 0.2 m is 25 M cells.

**Navmesh.** Do not adopt recast-navigation-js for streets. Revisit only if buildings need walkable interiors or ramps at HIGH.

## 3. Per-tier design

| Tier | Pedestrians | Traffic | Police | GPS/minimap | Avoidance | Repath interval |
|---|---|---|---|---|---|---|
| HIGH | Sidewalk graph; flow fields for crowds; ORCA-lite for neighbours within 5 m | Lane A*, cached; all-pairs table | Weighted A* on lanes | Full polyline + ETA | ORCA-lite | 2 s, staggered |
| MEDIUM | Sidewalk graph; flow fields; separation only | Lane A*, cached | Lane A* | Polyline | Separation + sidestep | 4 s |
| LOW | Pre-authored loop routes; no per-agent planning | Precomputed route per origin/destination pair | Lane route, 3 s | Polyline, 1 Hz | Separation only | 8 s |
| MINIMAL | No planning; abstract walkers on sidewalk edges, spawned/despawned at range | Cars move along lane edges, no steering, no per-car planning | Distance-over-graph pursuit | Cached route only | None | None |

Idle cost on every tier: zero queries when no agent needs a path, and no timers running.

## 4. Budgets (estimates)

Assumptions: 1k-node lane graph, 200 simulated pedestrians, 40 cars in range, 10 police, 128 m chunk grids.

- Time slice: a `PathBudget` queue with a per-frame ms cap. HIGH 2.0 ms, MEDIUM 1.0 ms, LOW 0.5 ms, MINIMAL 0.2 ms. Queries over budget are deferred, never dropped.
- Pedestrians: 200 agents / 2 s staggered repath = ~100 queries/s = ~2 per frame at 60 fps; at waypoint-graph cost (~0.05 ms) that is ~0.1 ms/frame.
- Traffic: cached; ~0-2 queries/s in steady state; spawn bursts capped at ~5 per frame.
- Police: 10 agents / 2 s = 5 queries/s.
- Grid queries (plazas only): one per agent per 4 s at 0.5-1 ms each, capped by budget.
- Flow field rebuild: ~1-2 ms once per target change, time-sliced across 4 frames.
- Workers: optional. Batch queries and post once per frame; worth it only if the budget above is exceeded on Quest.
- Memory: lane graph and all-pairs table under 10 MB; per-chunk grids ~64 KB each.

## 5. Fit with existing code

- `lane-graph.js` already yields nodes (lane start/end), edges (lanes) and connectors (turns with speed). Add a `buildRouteGraph(graph)` adapter producing an adjacency list with time costs. No change to the generator.
- `nav.js` stays the grid backend. Its `navmesh` contract (`findPath`, `version`, `closest`, `segmentClear`) can be implemented by a chunk-grid class and by a sidewalk-graph class, so `steering.js` needs no change.
- Add `ai/path-budget.js` (time-sliced queue, staggered per-agent timers) and `ai/flow-field.js`.
- Add `ai/orca.js` only if HIGH ORCA-lite is wanted; it is a self-contained pure module.
- Tier switching: each system reads one `quality` value and sets its budget and repath interval. No separate code paths.

## 6. Prioritized implementation list

1. Route adapter over `lane-graph.js` with time-cost A* and a route cache keyed by graph version (traffic, GPS, police).
2. `PathBudget` queue with per-frame ms cap and staggered repath timers (shared by all).
3. Closure/roadblock edges that bump graph version (dynamic obstacles).
4. Sidewalk waypoint graph and pedestrian routing, using existing `steering.js` for motion.
5. Abstract LOD simulation: off-screen or distant agents move on graph edges with no steering (MINIMAL, LOW).
6. Chunk grids for plazas via `nav.js`; flow fields for shared-target crowds.
7. ORCA-lite for HIGH pedestrians near the player.
8. Profile on Quest; only then consider a worker for queries, and CH or HPA* if the graph grows past ~5k nodes.
