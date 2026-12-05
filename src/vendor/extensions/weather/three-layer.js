// One-object convenience: precipitation + wet-surface hook + environment hooks, wired to a weather system.
//
//   const visuals = createWeatherVisuals({ THREE, scene, camera, weather, renderer });
//   await visuals.prewarm();                 // during loading: compiles the precipitation program
//   visuals.wet.apply(roadMaterial);         // before the first render of each material that should get wet
//   each frame: visuals.update(dt)           // precipitation uniforms + wet uniforms; no allocation, no uploads
//               visuals.env.tintSky(...) etc. // after the game's own time-of-day sky/lights
import { createPrecipitation } from './three-precip.js';
import { createWetSurfaces } from './three-wet.js';
import { createWeatherEnvironment } from './three-environment.js';

export function createWeatherVisuals({ THREE, scene = null, camera, renderer = null, weather, precipitation = {}, ...unused } = {}) {
  void unused;
  const precip = createPrecipitation({ THREE, scene, camera, weather, ...precipitation });
  const wet = createWetSurfaces({ THREE, weather });
  const env = createWeatherEnvironment({ THREE, weather });
  return {
    precip, wet, env,
    prewarm: (target = renderer, cam = camera) => precip.prewarm(target, cam),
    setQuality() { wet.setQuality(); },
    /** Call after the weather system has stepped. */
    update(dt) {
      precip.update(dt);
      wet.update(dt);
    },
    dispose() { precip.dispose(); wet.dispose(); },
  };
}
