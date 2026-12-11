# sky

A time-of-day sky for a three.js game at street level: a sky dome, an environment map baked from it, and the lighting
presets that balance the sun against the skylight. Built for OpenCity's LOOK-1 (hyper-real city, `docs/reviews/2026-12-09-fable-review.md`
section 4, items 1-3). No assets: everything is procedural.

- `core.js` (engine-free): `LIGHTING_PRESETS`, `skyLighting()` (this frame's sun, skylight, moon, ambient, exposure and
  environment intensity), `skyIrradiance()`, `SKY_FEATURES` per tier, `envSignature()` / `envChanged()`.
- `clock.js` (engine-free): the day clock (`createDayClock`), `sunDirection` / `moonDirection`, `dayFactors` (daylight,
  twilight, dark, sun colour mix), `lampsOn`, `streetDensity`, `clockLabel` and the clear-sky, sun and ground colours. The
  time-of-day maths of OpenCity's `src/game/time-weather.js`, kept to the last bit (the Unity port in
  `unity/Packages/com.gamesystems.weather` is checked against it; `unity/dotnet/GameSystems.Weather.Tests/Goldens/check-opencity.mjs`
  compares this file with OpenCity's copy).
- `three-dome.js`: `createSkyDome({ THREE, tier })`. One sphere pinned to the far plane, drawn after the opaque scene with
  depth test and no depth write, so only uncovered pixels shade it. Gradient (haze at the horizon, the sky colour 24 degrees
  up, a deeper zenith, the ground below), sun disc with its glow, moon, stars at night, and one cloud layer from `cloudCover`.
- `three-env.js`: `createSkyEnvironment({ THREE, renderer, size })`. `scene.environment` from a second dome (no stars, no
  disc), re-baked a cube face per frame and only when the sky has moved past the `envChanged` thresholds. three's
  WebGLCubeUVMaps re-filters the same render target when the bake completes, so no program relinks and nothing is allocated.

## Use

```js
import { createSkyDome, createSkyEnvironment, skyFeatures, skyIrradiance, skyLighting } from './extensions/sky/index.js';

const dome = createSkyDome({ THREE, tier: 'HIGH' });
scene.add(dome.mesh);
const env = skyFeatures('HIGH').envSize ? createSkyEnvironment({ THREE, renderer, size: skyFeatures('HIGH').envSize }) : null;
scene.environment = env?.texture ?? null;

// every frame, after the time of day and the weather have set the sky and fog colours:
const state = { sunDirection, moonDirection, sunColor: sun.color, zenith, sky: scene.background, horizon: scene.fog.color,
  ground, cloudCover, night, time: now / 1000, sunVisible };
dome.update(state);
const irradiance = env ? skyIrradiance({ zenith, sky: scene.background, horizon }, cloudCover) : 0;
if (env?.update(state)) requestRender();        // true while a bake is in progress

const lit = skyLighting({ sunHeight: sunDirection.y, sunlight, cloudCover, stormLevel, envIrradiance: irradiance }, 'realistic');
sun.intensity = lit.sun; hemisphere.intensity = lit.sky; moon.intensity = lit.moon;
renderer.toneMappingExposure = lit.exposure; scene.environmentIntensity = lit.environment;
```

When a compile pass renders a different scene (a warm-up stage), give it the same `environment`: the environment map is
part of every `MeshStandardMaterial` program.

## Lighting presets

| preset | sun | skylight day / night | moon | exposure day / night | environment share |
|---|---|---|---|---|---|
| `realistic` | 3.8 | 1.0 / 0.2 | 0.45 | 1.06 / 1.0 | 70 % of the skylight |
| `legacy` | 2.5 | 2.15 / 0.42 | 0.53 | 1.12 / 0.92 | none |

The skylight is a budget: with an environment map, `skyLighting` gives the environment the share `envFill` (its intensity
is solved from the sky's measured irradiance, clamped to `envMin..envMax`) and leaves the rest on the hemisphere light, so
the total fill is the preset's either way. A sunlit wall at 45 degrees reads about 3.7 times its shaded neighbour with
`realistic`, 1.8 times with `legacy`.

## Tiers

| tier | dome | environment |
|---|---|---|
| HIGH | sun, moon, stars, clouds (4 octaves) | 128 px, a face a frame |
| MEDIUM | sun, moon, stars, clouds (3) | 128 px, a face a frame |
| LOW | sun, moon, stars, clouds (3) | 64 px, two faces a frame |
| MINIMAL | gradient only | none |

## The far-field sky band

The far-field kit draws an opaque band round the horizon from the haze up to the sky colour. Pass `skyDome: true` to
`farField.update()` and the band stops at the horizon: the dome starts from the same haze colour (pass the fog colour as
`horizon`, after the far field has hazed it), so the far city melts into it without a seam and the low sun, the moon and
the clouds show right down to the skyline.

The band reaches the sky colour lower at night (the city's glow hugs the horizon). Pass the same height to the dome as
`bandTop`, from far-field's `skyBandTop(dark)`, so its gradient keeps that shape.
