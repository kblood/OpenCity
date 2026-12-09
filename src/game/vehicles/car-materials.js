import * as THREE from 'three';
import { createVehicleMaterials } from '../../vendor/extensions/vehicle-materials/index.js';

// M1-E: car paint finishes, UV1 wear lines, the grime and AO bake, glass v2 (laminated windscreens crack in place, tempered
// panes burst, lamp covers break) and crash marks are the GameSystems vehicle-materials extension (docs/M1E_MATERIALS_NOTES.md).
// The vehicle renderer calls its hooks while it loads models; this ticks it once per drawn frame. The city draws on demand, so
// while a bake, a scratch upload or a glass burst still needs frames it asks for one; at rest it costs a few comparisons.
//
// Reflections: when the scene has an environment map (scene.environment, the look lane's sky PMREM) the paint, chrome and glass
// reflect it and the kit's analytic sky compiles out. Without one, the analytic sky follows the day/night hemisphere light.
//
// `?carMaterials=off` draws the cars as before M1-E (the A/B side of the visual and frame-time gates); it returns null then.
export function createCarMaterials({ scene, renderer, quality = 'MEDIUM', invalidate,
  search = typeof location === 'undefined' ? '' : location.search }) {
  const params = new URLSearchParams(search);
  if (params.get('carMaterials') === 'off') return null;
  // `?carMaterialsBake=off` skips the grime and AO bake (flat AO): the bake's share of a frame-time A/B.
  const materials = createVehicleMaterials({ THREE, scene, quality, bake: params.get('carMaterialsBake') !== 'off' });
  let hemisphere = null;
  let sky = '';
  let last = performance.now();
  // The bake programs compile off the frame, during the loading screen (compileAsync against a 1x1 target).
  materials.prewarm(renderer).catch(error => console.warn('vehicle-materials prewarm', error));
  return {
    hooks: materials.hooks,
    materials,
    frame() {
      const time = performance.now();
      const dt = Math.min(0.1, (time - last) / 1000);
      last = time;
      hemisphere ??= scene.children.find(child => child.isHemisphereLight) ?? null;
      if (hemisphere) {
        const key = `${hemisphere.color.getHex()}|${hemisphere.groundColor.getHex()}|${hemisphere.intensity.toFixed(3)}`;
        if (key !== sky) { sky = key; materials.setSkyFromHemisphere(hemisphere); }
      }
      materials.update(renderer, dt);
      if (materials.busy) invalidate?.();
    },
    setQuality(next) {
      if (next !== materials.quality) materials.setQuality(next);
    },
    dispose: () => materials.dispose(),
  };
}
