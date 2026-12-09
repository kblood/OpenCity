// GameSystems weather extension. Reference: docs/weather_system.md.
//
//   core.js               createWeatherSystem: engine-free simulation (states, blending, wind, wetness, lightning, schedule)
//   presets.js            presets, schedule, climate, grip table, per-tier budgets (pure data)
//   rng.js                seeded streams
//   three-precip.js       createPrecipitation({ THREE, ... }): GPU-driven rain, snow and splashes around the camera
//   three-wet.js          createWetSurfaces({ THREE, ... }): wet / puddle / snow material hook, uniform-only after the first compile
//   three-environment.js  sky tint, fog range, light scaling and the lightning flash on existing lights (pure maths + THREE.Color)
//   audio.js              createWeatherAudio({ context, ... }): optional rain, wind and thunder bed on a Web Audio graph
//   three-layer.js        createWeatherVisuals({ THREE, scene, camera, weather, ... }): all of the above in one object
import { SYSTEM_TIERS } from '../host/system.js';
import { createWeatherSystem } from './core.js';

export { createWeatherSystem, WEATHER_SCHEMA } from './core.js';
export { WEATHER_KINDS, WEATHER_PRESETS, WEATHER_SCHEDULE, WEATHER_CLIMATE, WEATHER_BUDGETS, SURFACE_GRIP, WEATHER_TIERS, CHANNELS } from './presets.js';
export { createRng, subSeed } from './rng.js';
export { createPrecipitation, PRECIP_VERTEX, PRECIP_FRAGMENT } from './three-precip.js';
export { createWetSurfaces } from './three-wet.js';
export { createWeatherEnvironment, tintSky, fogRange } from './three-environment.js';
export { createWeatherAudio } from './audio.js';
export { createWeatherVisuals } from './three-layer.js';

/**
 * Host extension. Options go to createWeatherSystem; `system` adopts a system the game already created (its emitter is
 * pointed at the host and its tier follows the host); `visuals` (object or true) also builds createWeatherVisuals from the
 * host context's THREE, scene and camera and updates it each frame.
 */
export default function weatherExtension(options = {}) {
  let api, visuals = null, owned = true;
  const { visuals: visualOptions = null, system = null, ...systemOptions } = options;
  return {
    id: 'weather',
    quality: SYSTEM_TIERS,
    async init(ctx) {
      if (system) {
        api = system;
        owned = false;
        api.setEmitter(ctx.emit);
        api.setQuality(ctx.quality);
      } else api = createWeatherSystem({ ...systemOptions, emit: ctx.emit, quality: ctx.quality });
      if (visualOptions) {
        const { createWeatherVisuals } = await import('./three-layer.js');
        visuals = createWeatherVisuals({ THREE: ctx.THREE, scene: ctx.scene, camera: ctx.camera, renderer: ctx.renderer,
          ...(visualOptions === true ? {} : visualOptions), weather: api, quality: ctx.quality });
        api.visuals = visuals;
      }
      return api;
    },
    update(dt) { api.step(dt); visuals?.update(dt); },
    setQuality(tier) { api.setQuality(tier); visuals?.setQuality(tier); },
    dispose() { visuals?.dispose(); visuals = null; if (owned) api?.dispose(); },
  };
}
