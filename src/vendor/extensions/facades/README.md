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
(map the texture in world space, for wall pieces split round real openings), `frameMetal`, `awningStripes`, `blankStreet`,
and for panes `openPlan` (a run of panes looks into one row of wide rooms laid out along the wall in world space: an
open-plan office floor, not a room per mullion) and `tinted` (solar-tinted commercial glass). `kitPane` sets both for
office cards, with a 6 m room and one seed per building.

Schemes: `none` (texture only), `punched`, `ribbon`, `curtain`, `industrial` (roll-up doors + clerestory), `pane` (the box's
thin face is glass onto a room), `coping`, `awning`, `roof`. The window grid always fits whole bays and storeys to the face
(`fitGrid` mirrors the shader), so no window is ever cut by a wall edge. Far away the grid fades to its average colour at the
pixel scale, so it never shimmers and never pops. It fades across the wall first: a face seen at a slant (a tower's side,
a street wall looking along it) keeps its rows of windows, spandrels and sills until the storeys merge too.

Details the shader adds on its own:

- **Windows.** Punched windows are hung sashes (a meeting rail, a mullion on wide openings) with a sill, a drip shadow and
  a head (a darker soldier course on brick, a painted surround on stucco). They sit 0.15–0.2 m deep. The head and jambs
  hide the sky from the frame and glass next to them, and the head soffit is the darkest part of the reveal. In sun, the
  frame and glass lie in an L of shade along the head and one jamb, as wide as the sun angle makes it (from the
  brightest directional light, direct light only); blinds and rooms behind the glass are darker there too. That shade is
  what reads as depth from 30 to 120 m. Each pane is a little off true, so a wall of windows reflects a mosaic of sky and
  street.
- **Rooms.** Rooms differ in daylight brightness. Homes hang blinds, curtains or sheer nets. After dark every lit room has
  its own light: warm lamps, warm-white and neutral bulbs, the odd cool tube or television blue. Offices run neutral to
  cool, and shops warm white. A room is brightest round its lamp, so a lit window is never a flat square, and more
  windows are covered at night. The flat room pictures of LOW and MINIMAL shift a little with the view and per window, so
  a tower never shows one picture repeated. Tinted office glass darkens the rooms by day; after dark a lit office shows
  through it in nearly its own light.
- **Curtain walls.** Floors are cut into open-plan spans of 2 to 4 bays, so one room spans several panes. Each tower
  picks its glass (blue-green, grey, bronze, green, deep blue or silver reflective) and its mullion colour from its seed,
  with split lites, deep fins or opaque spandrel bands. The wall round the glass is metal panel in the mullion colour,
  never the instance tint: an even factory finish, each panel its own shade. After dark only the lowest storeys keep the
  street's light; higher up the panels go dark round the lit offices.
- **Shop signs.** Each shop front carries a fascia with a real shop name from the sign atlas: a deep-coloured panel with
  light letters, a lightbox with dark letters, or letters fixed to the wall. Most are lit at night. Without the atlas, the
  fascia is a plain panel, never made-up lettering.
- **Walls and roofs.** Concrete shows panel joints on its bays and storeys (every few metres on a plain wall) and
  form-tie holes up close. Block walls read as painted CMU (the tint dominates, the texture keeps the joints). Flat
  membrane roofs get seams and the odd painted rooftop unit.
- **Wear.** A ragged band of road dirt at the foot of each wall with a tide line on top, over a grime gradient that climbs
  two or three metres. Dirty tails run down from each sill's ends into the storey below, more from some sills than others, and soft streaks run down from
  the parapet. All of it scales with the instance's wear.

## Atlas (`export/facades/`)

| file | content |
|---|---|
| `materials-<512/256/128>-albedo.webp` | 9 square layers stacked vertically: sRGB albedo with AO baked in |
| `materials-<size>-normal.webp` | the same layers: RG = OpenGL tangent normal, B = roughness |
| `rooms-<512/256/128>.webp` | 13 room cards (one-point perspective, the frame is the window opening) |
| `signs-<512/256>.webp` | 64 shop names, white on black, one 8:1 layer each (the shader reads red as a lettering mask) |
| `manifest.json` | layer table (`metres`, `tint`, `normal`, `metal`, `mean`), room table, files and hashes |
| `licences.json` | source, author, licence and processing of every input |

Layers: stucco, concrete, brick, block, metal-rib, siding, membrane, roof-tile (ambientCG, CC0-1.0) and an original trim sheet
(cornice, sill, frames, roll-up door, awning canvas, brushed metal). Every layer is stored bottom-up, so a strip uploads as a
`DataArrayTexture` with no flip. KTX2 hook: `loadFacadeAtlas({ decode })` takes any decoder that resolves `{ data, width, height }`.

Signs: `python tools/facades/build_signs.py` takes 64 names from the business namer of `extensions/buildings` (original
fictional names with its real-brand deny-list). It sets them in three SIL Open Font License fonts from the Google Fonts
repository: Barlow Condensed SemiBold, Arvo Bold, and Lobster for cafes and the like. The fonts are cached, not shipped,
and `licences.json` records their URLs and hashes. The atlas loads as a one-byte `R8` texture array (2.8 MB at 512).

Rebuild: `python tools/facades/build_atlas.py` (downloads into `tools/facades/cache/`, gitignored), render the rooms with
`blender --factory-startup -b --python tools/blender/facade_rooms.py` (Poly Haven models and ambientCG floors, all CC0-1.0,
Cycles), then `python tools/facades/pack_rooms.py`. The Blender script builds every scene from code, so it is the room
cards' source; no .blend is kept. The full-size renders the atlas was packed from are in the asset remote
(docs/ASSET_SOURCES.md) at `textures/facade-rooms/`: `node tools/asset-sources/fetch.mjs --only textures/facade-rooms`, then
`pack_rooms.py --renders .asset-sources/textures/facade-rooms` repacks without rendering.

## Tiers (`FACADE_TIERS`)

| tier | interiors | normal maps | textures (materials / rooms / signs) |
|---|---|---|---|
| HIGH | parallax rooms | full | 512 / 512 / 512 |
| MEDIUM | parallax rooms | full | 512 / 256 / 512 |
| LOW | flat room picture | 0.7 | 256 / 256 / 256 |
| MINIMAL | flat room picture | off | 128 / 128 / 256 |

Every tier draws the same walls, windows, colours and night lights; lower tiers drop the parallax and the normal fetches,
not the detail. Texture size is picked at `load()` for the starting tier and kept through tier steps.

## Building kit (`kit.js`)

`kitSite(descriptor)` maps a real-size descriptor of `extensions/buildings` (R7-3): wall pieces (`facade: 'wall'`, or solid
boxes in the spec's wall colour) take the style's layer in world space, the roof slab the roof layer, and panes with a room
card the `pane` scheme, except shop and lobby panes of enterable buildings (real rooms stand behind those). Returns one spec
or null per box and per pane.

## Tests

`webxr-demo/tests/facades.test.js`: packing, the grid fit, shader constants and anchors, cache key chaining, the kit tables
against `extensions/buildings`, `kitSite` on every real archetype, the exported atlas against the layer table, and the
sign atlas (allowed names, OFL fonts, read by the shader).
