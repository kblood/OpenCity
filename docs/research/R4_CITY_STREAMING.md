# R4: City streaming, population and browser feasibility

Lane R4 (research only), 2026-12-05. Sources: public material on the GTA games, the OpenCity code at `169e78d`, the perf docs (PG_GPU_RESULTS, A7_GRAPHICS_NOTES, T6A_MEMORY_NOTES, C2_DISTRICTS_NOTES, PROJECT_REVIEW_2026-12), W0_WORLD_DESIGN, and the GOALS rows. No GPU runs were made. P1 (frame loop) had no notes in the tree when this was written, so §4.1 only points at the loop and does not profile it.

We take ideas only. Nothing here copies GTA content, names or look.

## 0. Executive summary

1. GTA streams a city as a **hierarchy**: placement files per area, each object with its own LOD distance and parent links up a chain of merged LOD and "super-LOD" models, plus far lights drawn as sprites. Only the ring near the camera holds full models, physics and AI. Every budget is a fixed pool.
2. GTA's population is a **budgeted illusion**. Zone and time-of-day tables set how many ambient peds, scenario peds, moving cars and parked cars to keep. Entities spawn out of view in a ring and are culled when out of view and far away. Script ("mission") entities are exempt until released. Far cars drop to cheap path-following.
3. OpenCity already has most of the **near-field** pattern: tier budgets (`TRAFFIC_QUALITY`, `COMBAT_QUALITY`), off-screen spawn rings, despawn when not visible, 3-band simulation rates, 0–5 physical traffic bodies with kinematic proxies, instanced far pedestrians and vehicle LODs.
4. What it lacks is everything **beyond about 200 m**, and **real data streaming**. The view ends in fog at 56–205 m. There is no far field, no far traffic and no far crowd. Every tile is generated, meshed and given a physics compound at boot. "Streaming" only toggles scene and broadphase membership.
5. Loading is the second visible gap. The first visit downloads about 85–100 MB of uncompressed GLBs (no meshopt, Draco or KTX2), the Jolt wasm is inlined as base64, and the warm-up gate holds the player for 11–63 s.
6. The browser is **not** the limit at today's scale. The JS heap is about 50 MiB post-GC, and GPU time is 4–10 ms on a desktop GPU. The binding limit is **one main thread**: WebGL draw submission costs about 18 µs per draw (322 draws ≈ 5.9 ms), and the sim, the 120 Hz physics catch-up loop and the streaming all share that thread.
7. **Verdict:** browser-first is viable for a GTA-*like* city at a deliberately smaller scale: one dense metro (W0 S1, about 6 km² of land), a rich 200 m near field, a cheap far field to 8–12 km, about 50 visible walkers and about 30 simulated cars plus about 100 far "light" cars. The full 138 km² state is feasible as data, but only after lazy tile generation in workers is proven on S1.
8. Keep an Electron wrapper as a cheap escape hatch (threads, memory, disk). A native port is not justified now.
9. The ranked plan: far-field skyline, far traffic, fast first load, far crowds with LOD cross-fades, and lazy worker-generated tiles. See §5.

---

## 1. How GTA streams a city

**Evidence labels.** **[D]** documented: shipped settings, Rockstar's patent, the public script API (native) reference. **[M]** modding community: file formats and pools read from shipped data with tools such as CodeWalker and OpenIV. **[A]** third-party analysis: Digital Foundry, frame studies, press. **[I]** my inference. Rockstar has given almost no public engine talks on streaming. Its SIGGRAPH material (for example the RDR2 atmosphere talk) covers rendering, not world streaming. Most hard facts therefore come from the data formats and the script API.

### 1.1 World and asset streaming

| Topic | Finding | Label |
|---|---|---|
| Placement vs assets | The map is split into many placement files (`.ymap`). Each lists entity instances that refer to archetypes in type files (`.ytyp`). Each placement file stores its own streaming extents and entity extents, so the streamer can test "is this file relevant to the camera?" with a box check before loading anything. | M |
| LOD chain (HLOD) | Each entity has `lodDist`, `childLodDist`, `parentIndex` and a `lodLevel` of HD, LOD, SLOD1, SLOD2, SLOD3 or SLOD4 (plus "orphan HD" with no parent). A block of HD buildings has one merged LOD parent. Groups of LODs have SLOD parents, and so on up to whole-region silhouettes. When the children are loaded and in range they replace the parent; out of range, the parent stands in. This is a classic hierarchical LOD tree. | M |
| Optional detail | Entities carry a priority level (required, or optional high, medium or low). Lower detail settings skip the optional ones. | M |
| Far lights | Placement files can carry "LOD lights" and "distant LOD lights": thousands of street and window lights as packed arrays drawn as sprites, so the night city reads to the horizon with no geometry. | M |
| Parked cars | Placement files contain car generators, spawn points for parked cars that fire when the area streams in. | M |
| Player-facing knobs | The PC version exposes Distance Scaling, Extended Distance Scaling, High Detail Streaming While Flying, Population Density, Population Variety and Extended Shadows Distance. Population Variety sets how many distinct ped and vehicle models stay resident in memory. | D (NVIDIA's guide) |
| Async IO | Archives are read asynchronously by priority. Scripts request models and wait (`REQUEST_MODEL`, `HAS_MODEL_LOADED`, `SET_MODEL_AS_NO_LONGER_NEEDED`). They can move the streaming focus with a position **and velocity** (`SET_FOCUS_POS_AND_VEL`), which implies prefetch ahead of motion. They can preload a view frustum before a cut (`NEW_LOAD_SCENE_START`). | D (native API reference) |
| Rendering transitions | Frame studies of GTA V describe a deferred renderer with strong LOD work: hand-tuned LOD meshes and dithered ("screen-door") fades between levels instead of hard swaps. | A (Courrèges, 2015) |
| Old-console budget | GTA V shipped on PS3 and Xbox 360, which have 512 MB of total memory. A whole city fit because only the near ring is resident at full detail and the rest is LOD and SLOD proxies. | D (hardware), I (mechanism) |

### 1.2 Pedestrian and vehicle population

| Topic | Finding | Label |
|---|---|---|
| Budgets per zone and time | `popcycle.dat` assigns each zone type and each 2-hour slot a maximum of ambient peds, scenario peds, moving cars and parked cars, plus weighted population groups. `popgroups.ymt` lists which models belong to each group. Map zones bind to these schedules. | M |
| Runtime multipliers | Scripts scale density per frame (`SET_PED_DENSITY_MULTIPLIER_THIS_FRAME`, `SET_VEHICLE_DENSITY_MULTIPLIER_THIS_FRAME`, the parked and scenario variants) and set coarse population budgets from 0 to 3 (`SET_PED_POPULATION_BUDGET`, `SET_VEHICLE_POPULATION_BUDGET`). | D |
| Ambient vs persistent | An entity a script creates or claims becomes a "mission entity" (`SET_ENTITY_AS_MISSION_ENTITY`) and population cleanup never touches it. `SET_PED_AS_NO_LONGER_NEEDED` and `SET_VEHICLE_AS_NO_LONGER_NEEDED` hand it back to the ambient pool, where it is culled like any other. | D |
| Scenario peds | Separate scenario points (bench, smoking, phone, guard) spawn "scenario peds" with an activity, distinct from wanderers. | M |
| Spawn and despawn rings | Ambient entities appear out of view, beyond a near radius, and are removed when out of view and past a far radius. This is the famous "turn around and the cars are gone". Rockstar's own patent says conventional systems allow only "a predetermined number" of NPC cars and that vehicles despawn relatively close because of CPU cost. The exact radii are not public. | D (patent), A (widely observed) |
| Model residency | Ambient spawns favour models that are already loaded, which is why the model the player drives suddenly appears everywhere. Population Variety caps that resident set. | A (observed), I (mechanism) |
| Patent direction | "System and method for virtual navigation in a gaming environment" (filed 2020 by Rockstar staff, assigned to Take-Two): traffic density varies by road type, and each NPC driver has traits that set its driving style. This was taken as a sign of GTA VI's traffic. | D (filing), I (use in GTA VI) |

### 1.3 Simulation LOD

| Topic | Finding | Label |
|---|---|---|
| Vehicles | Cars near the player are fully physical. Further out, a car becomes a "dummy" that follows the road nodes with simplified physics, and a "superdummy" that moves on the path with no physics at all. Scripts can stop a car from going superdummy (`SET_DISABLE_SUPERDUMMY`), which confirms the mode exists. | D (native), M (behaviour) |
| Peds and entity LOD | Scripts scale LOD distances per entity (`SET_ENTITY_LOD_DIST`, `SET_PED_LOD_MULTIPLIER`, `SET_VEHICLE_LOD_MULTIPLIER`). Far peds run cheaper animation and AI. | D (knobs), I (cheaper AI) |
| CPU is the limit | Digital Foundry's GTA VI analyses (the August 2026 extended look, and launch coverage in November 2026) find the game CPU-bound at a 30 fps target on PS5, PS5 Pro and Series X. A 40 fps mode would need fewer crowds and less traffic. Even Rockstar's population is bounded by CPU, not GPU. | A |
| Beyond the ring | Nothing is simulated. Far traffic and crowds exist only as lights, LOD models or nothing. | I (from the formats and the patent) |

### 1.4 Traffic networks, interiors and memory

- **Paths [M].** Vehicle path nodes (`.ynd`) are split into a grid of area files with links that carry lane counts, speed class and flags (highway, junction, no GPS). Scripts can switch roads in an area on and off (`SET_ROADS_IN_AREA`). Peds use a separate tiled navmesh (`.ynv`). GPS and AI read the same nodes.
- **Interiors [D/M].** Interiors are MLO archetypes: rooms joined by portals, with optional "entity sets". They stream only when the player is near or inside, and portals cull what cannot be seen. Scripts can pin one in memory (`PIN_INTERIOR_IN_MEMORY`) before a scene.
- **Memory [M].** `gameconfig.xml` defines fixed-size pools per entity type (for example a Building pool of about 28,500 in an early config). Add-on map mods crash or drop content when a pool overflows, so pool sizes are hard budgets. [I] Fixed pools make the cost of the worst case known up front: no allocation during play and no fragmentation.

### 1.5 How GTA hides pop-in

[A/I] It uses dithered LOD fades, spawns only out of view, and culls only out of view (or beyond a draw radius when over budget). Haze and fog scale with weather. Far lights and SLOD silhouettes keep the horizon full. "Load scene" stalls hide behind cuts and phone or menu transitions. Detail drops when flying fast (the "High Detail Streaming While Flying" setting). Pop-in still shows at speed and in the air. Rockstar accepts it there.

### 1.6 GTA VI (released 2026-11-19 on PS5 and Xbox Series)

[A] Coverage of Digital Foundry: about 1440p internal at 30 fps on PS5 and PS5 Pro (Pro upscaled with PSSR), CPU-limited, and the densest crowds of the generation. A developer from another studio called the crowds "years ahead". Some early-footage analysis claimed sparse highway traffic; that is unconfirmed. No Rockstar talk on GTA VI streaming is public yet.
[I] The jump from GTA V is mostly CPU budget spent on more simulated people, and SSD streaming (PS5: about 5.5 GB/s raw) used for denser HD rings and faster recovery at speed. The architecture is the same: HLOD tree, population budgets and simulation LOD.

### 1.7 Lessons that transfer to OpenCity

1. The **far field is cheap and is most of what "big city" means.** A few hundred merged silhouettes and light sprites cost almost nothing per frame.
2. **Population is a budget table by zone and time**, plus spawn and cull rules tied to visibility, not a simulation of everyone.
3. **Simulation LOD has 3–4 states**: physical, path-following, light or sprite, gone.
4. **Script entities are pinned and ambient ones are disposable.** That needs to be explicit.
5. **Pools are fixed and budgets are hard numbers**, so the worst frame is known.
6. **Stream by velocity**: prefetch ahead and lower detail at speed.

---

## 2. OpenCity as found (master `169e78d`)

### 2.1 City generation and chunking

- `generateCity` (`src/game/city/generate.js:24`) builds a 6 × 6 block core on a 48 m pitch (`GRID`, `generate.js:7`). `expandCity` (`src/game/city/expanded.js:9`) adds 2 blocks on each side (`expanded.js:12`) and groups blocks into 2 × 2 tiles of 96 m (`getTile`, `expanded.js:30`). Highway, landmarks, water and transit are placed per tile. The result is **51 tiles, about 0.5 km²**, plus the Outer Reach ring highway.
- Everything is generated synchronously on the main thread at boot. `cityCollisionLayout` (`generate.js:88`) builds one compound per tile.
- W0 (`docs/W0_WORLD_DESIGN.md` §A6–A8, §A11) already designs the next step: pure, seeded tile generators; an L1 LRU and an IndexedDB L2 cache; section manifests; a 768 m macro proxy and a 3,072 m region impostor; a terrain clipmap; a floating origin; and download and memory budgets.

### 2.2 Streaming, LOD, impostors and instancing

- **Tile stream** (`src/game/city/tile-stream.js:35`): it recomputes every 8 m of travel by scanning **all** tiles. It loads at most one tile and unloads one per update, or everything at once after a jump of 45 m or more (`:56`). A 24 m retention band (`:46`) prevents churn. It only calls `enter` and `leave`.
- **Visual tiles** (`src/game/city/view.js:367-371`): `makeChunk` builds the InstancedMesh batches of **every** tile at boot. The stream adds and removes groups from the scene. `updateVisibility` (`view.js:379`) hides tiles beyond the tier distance and drops facades and rooflines by distance (`view.js:400-418`). These are hard switches with no cross-fade.
- **Draw distance** (`src/game/quality.js:3-8`): 56 / 88 / 135 / 205 m from MINIMAL to HIGH. `camera.far` is that distance plus 9 m. Fog starts at 46 % of it and is opaque at the distance itself (`src/game/main.js:221-223`). **There is no far field, no HLOD and no impostor** in the game today; W0 §A8 has them on paper.
- **Instancing and batching**: city masses, roofs and facades are InstancedMesh per tile (`view.js:68`). A7 batched the wheels, lamps, glass, mirrors and shop signs. GameSystems `static-instances` batches the storefronts. Draws after A7f: HIGH 322 and MEDIUM 223 on a drive (GOALS A7 row).
- **Vehicle LOD** (`src/game/vehicles/parking.js:5-9`): view radius 34–68 m, LOD0 within 3–5.5 m (batched), LOD1 within 7–23 m, then LOD2. Each model ships 2–3 GLB LODs.
- **Pedestrian LOD** (`src/game/combat/pedestrians.js:420`, `:1476-1480`): a rigged MakeHuman figure within `rig` (7–18 m), otherwise one InstancedMesh silhouette batch (`pedestrian-batch.js`) with per-instance looks.

### 2.3 Pedestrian spawning and culling

- **Budgets** (`src/game/combat/quality.js:3-6`): people 40 / 24 / 12 / 6, `far` 58 / 44 / 34 / 24 m, `rig` 18 / 13 / 10 / 7 m, sim 24 / 16 / 12 / 8 Hz, ragdolls 3 / 2 / 1 / 0.
- **Spawn ring** (`src/systems/population/index.js:73`, `:178`): a walker spawns between `max(10, 0.45·far)` and `far − 1`, **only where not visible**, with a 2.4 m gap. **Recycle** (`:131`): beyond `far + 0.75` m, or when expired.
- Density is scaled per district (`src/game/city/districts.js:2-7`: downtown 1.0 down to docks 0.42) and by weather and time (`timeWeather.density`, `main.js:413`).
- Slots are fixed: `AMBIENT_SLOTS + RESERVED_SLOTS`, recycled and not reallocated (T6A notes). This matches GTA's fixed pools.

### 2.4 Traffic spawning and simulation LOD

- **Budgets** (`src/systems/traffic/index.js:14-19`): cars 22 / 15 / 9 / 5; physical bodies 5 / 3 / 2 / 0; spawn ring `inner`–`outer` 28–105 m (HIGH) down to 19–53 m (MINIMAL); `draw` 84–39 m; update rates `hz` near / visible / far, for example [20, 12, 4] on HIGH.
- **Spawn** (`canSpawnTraffic`, `src/systems/traffic/model.js:41`): inside the ring, out of view (except at bootstrap), with a gap of at least a car length plus 3 m.
- **Despawn** (`populate`, `traffic/index.js:470-479`): beyond `outer + 30`, or over the cap **and** (out of view or beyond `draw`). This is GTA's "turn around" rule. Cars held by a script are skipped (`adapter.held`).
- **Simulation bands** (`traffic/index.js:586`; `simulationBand` in `src/systems/scheduler/index.js:10`): near ≤ 58 m, visible ≤ draw, otherwise far. The scheduler gives path solving a budget of 0.6–2 ms and 2–6 paths per tick (`scheduler/index.js:3-8`).
- **Physics LOD** (`traffic/index.js:561`; `PROXY_RANGE = 75`, `model.js:31`): at most 5 cars carry full Jolt vehicle bodies. The others ride lane rails as kinematic IDM cars, with a cheap proxy collider within 75 m so that they still feel solid. This is close to GTA's real / dummy / superdummy split.
- **Parked cars**: a kerb slot pool of 24 (`parking.js:55`) with a refill rate per tier.

### 2.5 Physics body counts

- Static: one compound per tile plus a bollard compound per tile (`src/game/physics.js:53-78`). All are **created at boot** and suspended or resumed by a second tile stream with its own radius (`TILE_RADIUS` 132 / 112 / 92 / 80 m, `physics.js:19`, `:87`).
- Dynamic: the player, up to 5 traffic vehicles, kerb cars near the player, up to 3 ragdolls and props. T6A measured 18–20 bodies in a churn run.
- Step: fixed `1/120` s (`physics.js:7`). The frame loop catches up with `while (accumulator >= FIXED_STEP)` and clamps the accumulator at 0.1 s (`main.js:428-433`), so **one slow frame can trigger up to 12 physics steps**. That is a spiral-of-death risk; it belongs to P1.

### 2.6 Asset loading (the "about 100 MB")

- `public/` is 119 MB in the working tree: vehicles 57 MB, avatars 26 MB, animals 18 MB, audio 18 MB. PROJECT_REVIEW measured `dist/` at about 88 MB. The main chunk is 2.4 MB, and Jolt ships as `jolt-physics.wasm-compat` (3.6 MB of base64 JS, which gets no streaming compilation).
- **No geometry or texture compression** anywhere: no `KTX2Loader`, `DRACOLoader` or meshopt in `src/`.
- Vehicle warm-up fetches **every model at every LOD**: 5 models × LOD 0, 1 and 2, or LOD 2 and 1 on MINIMAL (`src/game/vehicles/visuals.js:250-255`).

### 2.7 The warm-up gate

- `warmCityTiles` (`src/game/activation.js:182`) draws **all** city tile roots once and compiles their programs (`main.js:809`). `warmActivation` (`activation.js:148`, called at `main.js:995`) warms actors, vehicles, gore and props in 30 ms slices behind the loading screen (`PACE.gated`, `activation.js:79`).
- A7h: the entry button waits for this, with a 90 s cap. It takes 11–63 s, with a median of about 29 s on the dev machine. This trades early hitches for a long wait. It works because the city is small; with lazy tiles it has to become "warm what is near the spawn point, then warm ahead of the stream".

### 2.8 Measured frame budget (from the existing docs)

| Source | Number |
|---|---|
| PG_GPU_RESULTS (RTX 3080 Ti, Ryzen 7 5700G, before A7) | HIGH drive: GPU p95 9.9 ms, JS p95 17.9 ms, 487 draws. MEDIUM drive: GPU p95 6.9 ms, 240 draws. |
| A7f (GOALS) | HIGH draws 468 → 322, `renderSubmit` p50 7.9 → 5.9 ms, p95 15.2 → 12.7 ms |
| A7e / A7d | HIGH drive still has 33–35 ms frames that are `renderSubmit`-bound |
| T6A | Post-GC JS heap plateau about 49–57 MiB; no leak |

So the GPU has headroom. The **main thread is the bottleneck**: draw submission through ANGLE costs about 18 µs per draw including three.js traversal, and all simulation shares that thread.

---

## 3. Gap table

Rank is player-visible impact per unit of effort (1 is best). "Effort" is in agent-lane days.

| # | Technique | GTA approach | OpenCity today | Gap | Suggested change | Cost | Benefit | Rank |
|---|---|---|---|---|---|---|---|---|
| G1 | Far field (HLOD and impostors) | LOD → SLOD1–4 tree to the horizon; far lights as sprites [M] | Nothing beyond 56–205 m. Fog is opaque at the tier distance and starts at 46 % of it (`main.js:221-223`) | The city reads as small and foggy; no skyline | Build W0 §A8 early on the **legacy** city: a merged macro-proxy ring (1 draw per 768 m cell), a region skyline card, night window and light sprites, and fog pushed out to about 1.5 km on HIGH and MEDIUM | 3–5 days | Very high: the single biggest "this is a real city" cue. About 8–18 draws | **1** |
| G2 | Frame pacing on one thread | Multithreaded engine, fixed budgets per system | Sim, physics catch-up of up to 12 steps (`main.js:428-433`), streaming and draw submission all on the main thread | The playtest's "lag most of the time" | (P1 owns this.) Cap physics catch-up at 2–3 steps and slow the clock instead; step physics at 60 Hz with interpolation for far bodies; set hard per-system ms budgets on the scheduler | P1 | Very high | (P1) |
| G3 | Far traffic | Dummy and superdummy cars on path nodes; distant car lights [M/I] | Cars exist only within 53–105 m (`traffic/index.js:14-19`) | Long avenues look empty past about 100 m | A "light car" band from 100 to 400 m: an instanced car batch moving on lane-graph splines at 2–4 Hz with no physics or AI (IDM-lite), headlights and taillights as sprites at night, and the same model and colour as the real car on hand-off | 2–3 days | High: busy streets to the horizon for 1–3 draws and under 0.3 ms | **2** |
| G4 | Fast first load | Install plus async streaming from disk [D] | About 88–100 MB uncompressed, every vehicle LOD fetched (`visuals.js:250-255`), inline wasm, gate of 11–63 s | A minute or more before play on the first visit | meshopt (or Draco) geometry and KTX2/Basis textures; streamed `.wasm`; LOD2 first and LOD0 on demand; Cache API or OPFS for repeat visits; warm only the spawn radius before entry and the rest behind play | 3–4 days | High: playable in under 20 s cold and under 8 s warm (targets) | **3** |
| G5 | Far crowds and LOD cross-fades | Cheaper far peds; dithered LOD fades [A] | Walkers to 24–58 m (`combat/quality.js:3-6`); hard facade, roof and vehicle LOD switches (`view.js:400-418`) | Empty sidewalks beyond 58 m; visible pops | Extend the existing silhouette batch to 100–120 m at 2–4 Hz with district density; screen-door dither cross-fade (about 0.3 s) on facades, roofs, vehicle LODs and pedestrians | 2–3 days | Medium-high | **4** |
| G6 | Data streaming | Area files with streaming extents; async loads; fixed pools [M] | All tiles, meshes and physics compounds built at boot (`view.js:367`, `physics.js:53-78`); O(N) tile scan (`tile-stream.js:35`) | Fine at 51 tiles; impossible at W0 scale (about 15,000 tiles across the state) | W0 Phase 2: a pure tile generator in a **Worker** returning transferable buffers; L1 LRU; O(1) grid lookup; create and destroy physics compounds on load; velocity-cone prefetch | 6–10 days | Enabler: boot time independent of world size | **5** |
| G7 | Model residency ("variety") | A resident-model budget; spawn from what is loaded [D/I] | All 5 car models and every LOD always resident | None today; a problem at 30+ models | A resident-set budget per tier; ambient spawns choose resident models; load-in requests as GTA does | 1–2 days, when the fleet grows | Memory safety | later |
| G8 | Population schedules | Zone × 2-hour tables for peds, cars and parked cars [M] | District multipliers plus weather and time density | No per-hour mix (commuters, nightlife) | A data table `zone × timeSlot → {peds, cars, parked, groups}` (fits C11) | 1–2 days | Medium: a city that changes over the day | 6 |
| G9 | Ambient vs persistent | Mission entities pinned, then released [D] | `adapter.held`, roles, reserved slots | Mostly equivalent | Make "pinned/ambient" one explicit API across peds, cars and props | 1 day | Low (correctness) | 7 |
| G10 | Threads (SAB) | Native threads | No COOP/COEP on the public build, so no SharedArrayBuffer, single-threaded Jolt, no shared-memory workers | Caps the physics and sim budget | Serve COOP `same-origin` plus COEP `credentialless`; use the multithreaded Jolt build where `crossOriginIsolated`; transferable buffers elsewhere | 1–2 days plus hosting | Medium, rising with world scale | 8 |
| G11 | Interiors | MLO rooms and portals, streamed separately, pinned before scenes [D/M] | Shops and safehouse are separate scenes and lots (C8, B9); not reviewed in depth | Unknown | When B9 shells land: room and portal culling, and load interiors only on approach | — | — | later |

---

## 4. Browser feasibility

### 4.1 Hard limits and what they mean here

| Limit | Status (December 2026) | Impact on OpenCity |
|---|---|---|
| **wasm32 memory** | 4 GiB per module. Memory64 shipped in Chrome 133 and Firefox 134 (lifts the cap to 16 GiB in practice; Unity's web builds use it). **Safari has not shipped it.** SpiderMonkey's analysis shows memory64 runs slower (bounds checks). | Jolt's heap is small (a few hundred bodies). Not a constraint. Do not plan for memory64. |
| **JS heap** | V8 pointer compression caps one heap at about 4 GB. Desktop tabs are practical to about 2 GB of total process memory before risk. Mobile Safari and Quest kill tabs far earlier (roughly 1–1.5 GB; varies) [I]. | Today about 50 MiB. W0's budget (HIGH ≤ 1 GB, MINIMAL ≤ 600 MB) is sound. |
| **GPU memory** | WebGL cannot query it. Over-allocation shows up as context loss or driver paging. | Keep the far-field atlases and car textures within W0's per-tier caps; KTX2 cuts GPU memory 4–8× against RGBA8. |
| **Main thread** | 16.7 ms per frame at 60 fps. The WebGL context lives on one thread (OffscreenCanvas can move it to a Worker in Chrome, Firefox and Safari 17+, but then the *game* must live there too). | The real limit. Today: about 6 ms submission at about 320 draws, 2–10 ms sim and physics, plus GC and browser slack. |
| **Workers and SharedArrayBuffer** | Workers are always available. SAB needs `crossOriginIsolated` (COOP and COEP). The public build sets neither. | Tile generation, path solving, KTX2 transcoding and audio decoding can move to Workers now with transferable buffers. Multithreaded Jolt needs the headers. |
| **WebGL2 vs WebGPU** | WebGL2: no compute and no indirect draws, but `WEBGL_multi_draw` is used by `BatchedMesh`. WebGPU ships in Chrome (desktop since 113, Android since 121), Safari 26 and Firefox 141 on Windows. three.js's `WebGPURenderer` still calls itself experimental, needs TSL, and its WebGL2 fallback has no compute. | OpenCity patches shaders with `onBeforeCompile` in many places (for example the facade window shader, `view.js:25-60`), and none of that ports to TSL for free. WebGPU would cut submission cost and enable GPU culling and crowd animation, but it is a **multi-lane port**. Keep it as the C12 experiment, not a dependency. |
| **Texture and mesh compression** | KTX2/Basis transcodes to BC7, ASTC or ETC2 in a Worker; meshopt decodes in wasm. Both are mature in three.js. | Unused today: G4. |
| **Network and cache** | HTTP/2 or 3 with Brotli; the Cache API and OPFS persist across visits (desktop Chrome allows a large share of free disk; Safari's quota is smaller and evictable). | With pure tile generators, the **network is off the critical path**. Only shared kits and per-section unique assets download (W0: ≤ about 11 MB per section). At 28 m/s a 96 m tile passes every 3.4 s; generation, not bandwidth, is the streaming cost. |
| **Mobile** | Draw submission is 2–4× slower; thermal throttling; tight memory. | MINIMAL only. Not a design target. |
| **Quest / WebXR** | 72–90 Hz stereo gives about 11–13 ms for two views on a mobile GPU. | A GTA-density city on standalone Quest is not realistic. A WebXR mode would be its own reduced profile (MINIMAL-like density, a 60–90 m near field, impostors only). |

### 4.2 Comparable shipped browser worlds

To my knowledge **no shipped browser game simulates a GTA-class city** (traffic, crowds, police and physics at scale). The pieces exist separately:

- **CesiumJS / Google Photorealistic 3D Tiles** stream whole real cities over HTTP as an HLOD tree in WebGL, in a browser tab. This proves that "a horizon full of city" streams fine, but it is render-only.
- Browser shooters and arena games (WebGL or Unity web) run full physics and AI, but in small maps.
- Unity's web builds now reach 16 GB of heap through memory64 in Chrome and Firefox, which shows the ceiling is moving.

OpenCity would be early in combining the two. That is a reason to keep the scale honest, not a reason to stop.

### 4.3 Options

| | (a) Browser-first, scale set to fit | (b) Browser + desktop wrapper | (c) Native port later (e.g. Godot 4) |
|---|---|---|---|
| Reach | A URL, zero install | Download (Steam or itch possible) plus the URL build | Stores and consoles |
| Threads | Workers; SAB only with COOP/COEP | **Electron**: COOP/COEP and SAB always, Node `fs` and threads, no tab eviction, V8 flags (`--max-old-space-size`), GPU blocklist overrides. **Tauri** uses the OS WebView: Chromium on Windows, but WebKit on macOS and WebKitGTK on Linux, so behaviour differs. Electron is the predictable choice. | Real job system, multithreaded rendering |
| Draw cost | WebGL2/ANGLE about 18 µs per draw | **The same** (same Chromium) | 5–10× cheaper (Vulkan, D3D12) |
| Memory | about 2 GB practical | 4 GB+ JS and memory64 available | Native |
| Asset IO | HTTP plus cache | Local disk: no download, instant cache | Native packs |
| Cost | None | Days (an Electron shell) | Months: GameSystems kits, anim-graph, damage, vehicle code and shaders are three.js and JS. NightfallContractsGodot shows the platform but shares no code. |
| What it buys | Reach | Memory, threads and disk. **Not** frame time | Everything, at a rewrite |

**Recommendation: (a), keeping (b) as a cheap escape hatch.** A wrapper changes neither draw submission nor the single game thread, so it does not fix lag. It fixes memory, threads and load times, and gives store distribution. Keep the GameSystems logic data-driven and renderer-agnostic (it mostly is), so (c) stays possible if the game outgrows the web.

### 4.4 Recommended scale for 60 fps on mid-range desktop

Reference machine: a 6–8 core CPU from 2020 or later (the dev machine's Ryzen 7 5700G is about this class), an RTX 3060 or RX 6600 class GPU, 1080p, Chrome with WebGL2.

**Frame budget (main thread, 16.7 ms):**

| Slice | Budget |
|---|---|
| Render submission (incl. shadow refresh) | ≤ 6 ms, about **300–350 draws** in total |
| Physics (Jolt, 60 Hz or 120 Hz with at most 2 catch-up steps) | ≤ 2.5 ms |
| Traffic, pedestrian, police and animal AI | ≤ 2 ms (the scheduler already budgets paths at 0.6–2 ms) |
| Streaming work on the main thread (uploads, adding compounds) | ≤ 1.5 ms per frame, sliced; generation in a Worker |
| HUD, audio, game logic | ≤ 1.5 ms |
| GC, browser and compositor slack | ≥ 3 ms |
| GPU | ≤ 10 ms at 1080p |

**World and density:**

| Item | Recommendation | Today (HIGH) |
|---|---|---|
| Playable dense area for browser v1 | **W0 S1 Metro Core, about 5.7 km² of land** (about 12× today). The full 138 km² state only after S1 passes the W0 memory and streaming gate with lazy Worker tiles | 51 tiles, about 0.5 km² |
| Full-detail near field | **200–250 m** (HIGH), 150 m (MEDIUM), 100 m (LOW), 60 m (MINIMAL) | 205 / 135 / 88 / 56 m |
| Macro proxies (merged massing with night windows) | to **1.5–2.5 km** | none |
| Region impostors and terrain | to **8–12 km** | none |
| Fog | start ≥ 60 % of the far-field distance, not 46 % of the near field | 95–205 m |
| Visible pedestrians | **40–60** within about 100 m; ≤ 18 rigged within about 20 m; the rest instanced at 2–4 Hz beyond 60 m | 40 within 58 m |
| Simulated traffic | **25–35 cars** within about 150 m; ≤ 5–6 full physics bodies; proxies within 75 m | 22 within 105 m, 5 bodies |
| Far "light" cars | **60–120** to about 400 m in 1–3 draws, no physics | none |
| Parked cars | 24–40 kerb slots near the player | 24 pool |
| JS heap after a 20-minute roam | HIGH ≤ 1 GB, MINIMAL ≤ 600 MB (W0) | about 50 MiB |
| First-visit download before play | ≤ 25 MB; the rest streams during play | about 88–100 MB |

### 4.5 What would force a move off the browser

Move off the browser (to (b) first, then (c)) if any of these holds after G2, G4 and G6 are done:

1. A typical downtown view needs **more than about 450 draws after batching** at 60 fps on the reference machine, and the WebGPU experiment (C12) cannot be adopted.
2. Simulation that cannot move to Workers needs **more than about 6 ms per frame**: for example over 10 fully physical cars, many concurrent ragdolls, or a pursuit with dozens of physical police cars.
3. The resident working set must exceed **about 2 GB** (high-resolution unique textures per district, photoreal assets).
4. A store or console release is required. Store release means (b); console release means (c).

Map size alone (km²) does **not** force a move: streaming makes per-frame cost independent of world size.

---

## 5. Recommended roadmap

Each lane has acceptance criteria a player can see, checked by GOALS' player-check rules (real input, every tier, screenshots from several angles). Effort is in parallel agent-lane wall-clock time.

### L1 Skyline: the far field on today's city (G1), about 3–5 days

Build W0 §A8's macro-proxy and region-impostor levels now, for the legacy city and the not-yet-built state around it. Add night window and street-light sprites, and move fog out on HIGH and MEDIUM.
- From the Outer Reach deck and from street level downtown, the player sees building silhouettes at least 1.5 km away on HIGH and MEDIUM, and at least 600 m on LOW. At night, lit windows and street lights read to the horizon.
- In a 60 s highway drive recording, no building pops in or out at the near-field edge (the cross-fade or proxy covers it). Screenshots on all four tiers.
- HIGH draws rise by at most 18 and MINIMAL by at most 3; drive p95 stays within 0.5 ms of control.

### L2 Far traffic (G3), about 2–3 days

Add a light-car band from 100 to 400 m on the lane graph (an instanced batch, spline motion at 2–4 Hz), with headlight and taillight sprites at night. Hand-off to and from real traffic keeps the model, paint and lane.
- Looking down any arterial or the highway on HIGH, moving cars are visible at least 300 m out (at least 150 m on LOW).
- Over a scripted 5-minute pan and turn test, **0 cars vanish while in view** (counted from despawn logs against the frustum).
- Draws rise by at most 3 and the main thread by at most 0.3 ms p95.

### L3 Fast first play (G4), about 3–4 days

Convert assets to meshopt and KTX2; load Jolt as a streamed `.wasm`; load vehicle LOD2 first and higher LODs on demand; add a Cache API or OPFS asset cache; warm only the spawn radius before entry and the rest after.
- With a throttled 50 Mbit/s cold profile, the player is walking with real input **within 20 s** of opening the URL. A repeat visit takes at most 8 s.
- Download before the first input is at most 25 MB (measured from the network log).
- Frames over 50 ms in the first 60 s of play are no more than with the current gate (A7h baseline).

### L4 Living distance (G5, with G8), about 2–3 days

Extend the far-figure band to 100–120 m with 2–4 Hz motion. Add the zone × hour population table. Add a dithered cross-fade on facades, roofs, vehicle LODs and pedestrians.
- In a fixed downtown street screenshot on HIGH and MEDIUM, the visible walkers are at least **2×** today's count, and walkers are visible beyond 60 m.
- A slow 360° pan recording shows no hard LOD pops on buildings or cars.
- 08:00 and 23:00 screenshots of the same street show a visibly different crowd and traffic mix.
- p95 within 0.5 ms of control.

### L5 Lazy world in Workers (G6, with G10), about 6–10 days; W0 Phase 2 owns the generator

A Worker tile generator with transferable buffers, an LRU, O(1) tile lookup, physics compounds created on load, velocity-cone prefetch, and COOP/COEP (`credentialless`) on the host, so multithreaded Jolt can be tried.
- In an S1-sized world (about 600 land tiles), the player drives 5 km at 28 m/s or more on the highway with **no frame over 50 ms caused by streaming** and no visible hole or missing collider. There are screenshots at the stream front.
- Boot-to-input time is the same for the 51-tile city and the S1 world (±10 %).
- JS heap ≤ 1 GB (HIGH) after a 20-minute roam.

### L6 (gate) Wrapper spike, about 1–2 days, only if L3 or L5 hits a browser limit

An Electron shell with SAB on, the multithreaded Jolt build and local asset packs, compared with Chrome on the same machine.
- The same build runs as a desktop app with a report of load time, frame p95 and memory against the browser. The player sees an identical game.

**Order:** L1 and L2 first. They are the largest visible change for the least risk and can run in parallel with P1. L3 can run alongside them. L4 follows L2. L5 joins W0 Phase 2. L6 runs only if a gate trips.

---

## Sources

GTA and Rockstar:
- NVIDIA, *Grand Theft Auto V PC Graphics & Performance Guide* (Population Density and Variety, Distance Scaling, High Detail Streaming While Flying): https://www.nvidia.com/en-us/geforce/news/grand-theft-auto-v-pc-graphics-and-performance-guide/
- A. Courrèges, *GTA V Graphics Study*, Part 2 (LOD, streaming): https://www.adriancourreges.com/blog/2015/11/02/gta-v-graphics-study-part-2/
- Rockstar / Take-Two patent "System and method for virtual navigation in a gaming environment" (filed 2020), as reported by VGC: https://www.videogameschronicle.com/news/gta6-npc-improvements-patent/ and GameSpot: https://www.gamespot.com/articles/rockstar-npc-tech-patent-has-people-talking-about-gta-6/1100-6486479/
- Script API (native) reference, including the population, streaming, LOD and interior natives named in §1: https://docs.fivem.net/natives/
- CodeWalker (ymap, ytyp, ynd and ynv structures, LOD levels, car generators, LOD lights): https://github.com/dexyfex/CodeWalker
- alt:V game-file reference (path nodes, navmeshes): https://docs.altv.mp/gta/articles/references/game-files.html
- popcycle and popgroups guide (Traffic Plus): https://red-ita.gitbook.io/traffic-plus+/learn-more/popcycle.dat
- gameconfig pool sizes per game build: https://github.com/pnwparksfan/gameconfig
- GTA VI launch (2026-11-19): https://www.aljazeera.com/news/2026/11/19/grand-theft-auto-vi-launches-to-rave-reviews-after-13-year-wait
- Digital Foundry's GTA VI analysis, as reported by TweakTown: https://www.tweaktown.com/news/114763/ , PC Gamer: https://www.pcgamer.com/games/grand-theft-auto/gta-6-looks-gorgeous-and-seeing-it-run-at-a-stable-30-fps-on-ageing-ps5-pro-hardware-makes-me-hopeful-for-pc-performance/ and Push Square: https://pushsquare.com/news/2026/11/gta-6-base-ps5-performance-suffers-minor-and-sustained-frame-rate-drops-but-its-unwavering-on-ps5-pro
- GTA VI crowds (developer comment): https://www.gamesradar.com/games/grand-theft-auto/rockstar-is-at-least-10-years-ahead-of-other-games-with-gta-6s-npc-crowd-technology-says-dev-behind-007-first-lights-incredible-crowds/

Browser platform:
- Memory64 status: https://caniuse.com/wf-wasm-memory64 ; Chrome's intent to ship: https://groups.google.com/a/chromium.org/g/blink-dev/c/5vTbd1dttwc ; SpiderMonkey, *Is Memory64 actually worth using?*: https://spidermonkey.dev/blog/2025/01/15/is-memory64-actually-worth-using.html ; Unity's 64-bit web builds: https://docs.unity3d.com/Manual/wasm-64bit-support.html
- three.js WebGPURenderer manual: https://threejs.org/manual/en/webgpurenderer

Caveat: several GTA details come from community reverse engineering of shipped data and from press coverage of analyses, not from Rockstar. They are labelled as such above. Exact spawn radii, pool sizes in current builds and GTA VI internals are not public.
