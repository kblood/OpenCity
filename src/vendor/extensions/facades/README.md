# facades

Realistic building exteriors on the instanced box batches a city already draws: textured walls, window grids with
interior-mapped rooms behind the glass, shop fronts, roll-up doors, copings, awnings and roofs, from four per-instance vec4
attributes. One patched `MeshStandardMaterial` program; **0 extra draw calls**; tier changes are uniform writes.

Engine-free tables (`materials.js`, `params.js`, `kit.js`) plus a three.js layer (`shader.js`, `loader.js`, `runtime.js`)
that takes `THREE` as an argument.

## Use

```js
import { createFacades, facadeSpec, FLAGS } from './extensions/facades/index.js';

const facades = createFacades({ THREE, baseUrl: '/facade-assets/', tier: 'HIGH', renderer });
facades.load();                              // async: the fallbacks draw until the atlas arrives
const material = facades.patch(new THREE.MeshStandardMaterial({ roughness: 0.85 }));   // before other cache-key hooks
const mesh = new THREE.InstancedMesh(boxGeometry.clone(), material, count);           // own geometry: it gets attributes
facades.attach(mesh, buildings.map(b => facadeSpec({ layer: 'brick', scheme: 'punched', seed: b.seed,
  flags: FLAGS.retail | FLAGS.streetPZ, room: 'apartment' })));                       // null = plain instance
facades.setQuality('LOW');                   // uniforms only
facades.setLighting({ night: 1, zenith, horizon, ground });   // every frame or on weather change
```

The instance colour tints the wall (a layer's `tint` says how much: brick keeps its own colour). Instances whose spec is
`null` (facadeA.x = 0) shade exactly as the plain material.

## Per-instance layout (`params.js`)

| attribute | x | y | z | w |
|---|---|---|---|---|
| `facadeA` | wall layer + 1 (0 = off) | scheme | seed 0..1 | flags |
| `facadeB` | bay width | storey height | ground storey | parapet (pane: room width, height, sill, depth) |
| `facadeC` | window width | sill | head | lit share at night |
| `facadeD` | room kind + 1 (0 = opaque) | roof layer + 1 | wear | trim tint |

Flags: `streetPX/NX/PZ/NZ` (which box faces are street faces: retail ground floors and doors go there), `retail`, `worldUV`
(map the texture in world space, for wall pieces split round real openings), `frameMetal`, `awningStripes`.

Schemes: `none` (texture only), `punched`, `ribbon`, `curtain`, `industrial` (roll-up doors + clerestory), `pane` (the box's
thin face is glass onto a room), `coping`, `awning`, `roof`. The window grid always fits whole bays and storeys to the face
(`fitGrid` mirrors the shader), so no window is ever cut by a wall edge. Far away the grid fades to its average colour at the
pixel scale, so it never shimmers and never pops.

## Atlas (`export/facades/`)

| file | content |
|---|---|
| `materials-<512/256/128>-albedo.webp` | 9 square layers stacked vertically: sRGB albedo with AO baked in |
| `materials-<size>-normal.webp` | the same layers: RG = OpenGL tangent normal, B = roughness |
| `rooms-<512/256/128>.webp` | 13 room cards (one-point perspective, the frame is the window opening) |
| `manifest.json` | layer table (`metres`, `tint`, `normal`, `metal`, `mean`), room table, files and hashes |
| `licences.json` | source, author, licence and processing of every input |

Layers: stucco, concrete, brick, block, metal-rib, siding, membrane, roof-tile (ambientCG, CC0-1.0) and an original trim sheet
(cornice, sill, frames, roll-up door, awning canvas, brushed metal). Every layer is stored bottom-up, so a strip uploads as a
`DataArrayTexture` with no flip. KTX2 hook: `loadFacadeAtlas({ decode })` takes any decoder that resolves `{ data, width, height }`.

Rebuild: `python tools/facades/build_atlas.py` (downloads into `tools/facades/cache/`, gitignored), render the rooms with
`blender --factory-startup -b --python tools/blender/facade_rooms.py` (Poly Haven models and ambientCG floors, all CC0-1.0,
Cycles), then `python tools/facades/pack_rooms.py`. The Blender script builds every scene from code, so it is the room
cards' source; no .blend is kept. The full-size renders the atlas was packed from are in the asset remote
(docs/ASSET_SOURCES.md) at `textures/facade-rooms/`: `node tools/asset-sources/fetch.mjs --only textures/facade-rooms`, then
`pack_rooms.py --renders .asset-sources/textures/facade-rooms` repacks without rendering.

## Tiers (`FACADE_TIERS`)

| tier | interiors | normal maps | textures |
|---|---|---|---|
| HIGH | parallax rooms | full | 512 materials, 512 rooms |
| MEDIUM | parallax rooms | full | 512 / 256 |
| LOW | flat room picture | 0.7 | 256 / 256 |
| MINIMAL | flat room picture | off | 128 / 128 |

Every tier draws the same walls, windows, colours and night lights; lower tiers drop the parallax and the normal fetches,
not the detail. Texture size is picked at `load()` for the starting tier and kept through tier steps.

## Building kit (`kit.js`)

`kitSite(descriptor)` maps a real-size descriptor of `extensions/buildings` (R7-3): wall pieces (`facade: 'wall'`, or solid
boxes in the spec's wall colour) take the style's layer in world space, the roof slab the roof layer, and panes with a room
card the `pane` scheme, except shop and lobby panes of enterable buildings (real rooms stand behind those). Returns one spec
or null per box and per pane.

## Tests

`webxr-demo/tests/facades.test.js`: packing, the grid fit, shader constants and anchors, cache key chaining, the kit tables
against `extensions/buildings`, `kitSite` on every real archetype, and the exported atlas against the layer table.
