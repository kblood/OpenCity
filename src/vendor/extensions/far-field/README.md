# far-field

The city past the near field, out to the horizon, for a few draw calls: every building of the playable city as a massing
box (plus its pitched roof) with the [facades](../facades/README.md) shader on it, a region of procedural districts round
it, a ring of land and sea to 16 km, night street lights as point sprites, and an aerial-perspective haze. Built for
OpenCity's R4-1 skyline (OpenCity `docs/research/R4_CITY_STREAMING.md`, L1).

Engine-free data builders (`massing.js`, `region.js`, `terrain.js`) plus a three.js layer (`runtime.js`) that takes `THREE`
as an argument.

## Use

```js
import { createFarField, descriptorVolumes, fillRegion, ringGrid, shadeRing, hillField } from './extensions/far-field/index.js';

const far = createFarField({ THREE, parent: scene, facades, tier: 'HIGH', seaLevel: -2 });   // facades: createFacades() or null
far.setContent({
  masses: [...descriptorVolumes(site, { inset: 0.3 }).map(m => ({ ...m, tile: tileId })), ...fillRegion(zones, { blocked, ground }).masses],
  lights: new Float32Array([x, y, z, ...]),
  terrain: shadeRing(ringGrid({ inner: cityEdge + 30 }), { height, cover }),
});
far.setTier('LOW');                                  // rebuilds the batches from the held data (a few ms)
far.setNearTiles(shownTileIds);                      // when the near city's drawn tiles change
far.setFocus(player.x, player.z, nearDistance);      // fades the near street lights (and hides tile-less city masses)
far.update({ camera, height: canvas.height, fog: scene.fog, clearFar, dark });   // every frame, before render
```

Set `camera.far` to `far.settings.far` and the scene fog to `near = 0, far = far.settings.aerial` on a clear day: linear fog
to L stays within a few per cent of the far field's `1 - exp(-d / L)` over the first kilometre, where the hand-off happens.

A long far plane also draws near-only content that used to rely on the short one to vanish (shop signs, pickups, markers:
about 50 draws on OpenCity's real city from a roof). Cull those yourself at the old distance (OpenCity's `createNearCull`
takes them off layer 0 past it). Bigger things that the clear haze now shows, such as trains and the near water's own tiles,
stay drawn, and their draws count against the frame, not against the far field's budget.

## Masses

`{ x, z, y0, y1, width, depth, yaw, color, facade, kind: 'box' | 'gable', group: 'city' | 'region', type, tile }`. Width
runs along the box's local x after `yaw`; a gable is a prism with its ridge along local x. `facade` is a facades-kit
`facadeSpec` (or null for a plain box).

- `descriptorVolumes(site)` turns a GameSystems buildings descriptor into one oriented box per volume (podium, shaft, crown,
  wings: the facade face ids name them) with the facade numbers of its dominant bays, plus a gable for pitched roofs. A site
  without a facade spec falls back to `boxVolumes` (the bounding box of its building-sized solid boxes).
- `fillRegion(zones, { seed, blocked, ground })` fills polygons with blocks, lots and buildings by profile (`cbd`, `midrise`,
  `resort`, `suburb`, `industrial`, `village`, `rural`), with street lights down the block streets. `lightsAlong(line)` puts
  lights along a road polyline.

## Hand-off with the near city

A city mass with a `tile` key is drawn exactly when that tile is not (`setNearTiles`), so a building is always drawn once:
no gap, no overlap, no pop-in of the building itself (only near-only detail, such as trees and props, ends at the tile).
The flag is a per-instance attribute (`farGroup`: 0 drawn, 1 hidden within the focus radius, 2 hidden), so a change uploads
a few kB and links nothing. Masses without a tile fall back to the focus radius.

## Tiers (`FAR_TIERS`)

| tier | city cells | region cells | reach (city / region / houses) | gables | lights | sea mesh | haze L | far plane | draws at most |
|---|---|---|---|---|---|---|---|---|---|
| HIGH | 768 m | 3072 m | 4 / 9.8 / 4.2 km | yes | yes | yes | 5200 m | 16 km | 18 |
| MEDIUM | 768 m | 3072 m | 3 / 6.5 / 2.8 km, region >= 9 m | yes | yes | yes | 3800 m | 12 km | 14 |
| LOW | one batch | 6144 m | 2 / 3.6 / 1.5 km, region >= 14 m | no | yes | yes | 2400 m | 7 km | 8 |
| MINIMAL | one batch (city + region) | - | 1.5 / 1.8 km, region >= 18 m | no | no | painted into the land | 1500 m | 4.5 km | 2 |

Region cells with fewer masses than `mergeBelow` share one batch. The far facades run at `fcTier = (0, 0, 0.8)`: no parallax
rooms and no normal fetches (a pixel there is a storey), the rest (window grids, night lighting, wear) as near.

## Sea and shore

- `createFarField({ seaLevel, nearSea })`: `seaLevel` is the near water's level. `nearSea: { rect: [x0, z0, x1, z1], band }`
  names the rectangle that the game's own water covers. Inside it, the far sea is not drawn. Over its last `band` metres
  the far sea fades in, drawn after the near water with no depth writes, so the two meet without a line. It stays off the
  water within 0.12 `band` of the camera (full from 0.4 `band`), where the near water's waves and foam are the detail. On MINIMAL (the
  sea painted into the land), the painted sea under that rectangle stays at the floor, so it cannot z-fight the near water.
- The game should keep the ring floor deep under its own water (OpenCity: -40 m). A water shader that reads the depth
  behind it then sees open sea, not a floor 0.5 m down.
- `shoreline(wet, height, { level })` turns a wet/dry test into straight, clean coasts. It bisects the coast along eight
  directions and ramps the height through `level` over a short beach.
- `deckAlong(line, { y0, y1, width, keep })` puts a low concrete deck under a causeway's over-water stretch, so its lights
  stand on something.

## Terrain

`ringGrid({ inner, outer })` is a ring from a square (the playable ground plane) to a circle, spaced geometrically, so the
vertices are dense near the city and sparse at the horizon. `shadeRing(grid, { height, cover })` lifts and paints it: land
eases down to `edgeHeight` over `blend` metres at the inner edge, the sea floor keeps its depth (the sea mesh covers it).
`hillField(hills)` gives domes with ridged flanks; `fbm` and `valueNoise` the gentle relief. The land shader adds a field
and lot patchwork and a tree/roof speckle that fade out once they are under a pixel; the sea turns to the sky colour at
grazing angles.

## Licence

Code only (MIT, like the rest of GameSystems): no textures or models of its own. The walls use the facades kit's atlas (its `licences.json` lists every input: CC0 materials, SIL OFL fonts).
