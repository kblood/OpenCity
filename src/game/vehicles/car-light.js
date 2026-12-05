// Feeds the car reflections (GameSystems vehicle/reflections.js) from the scene's own light: the sky colour the player sees, the
// hemisphere, the sun, the city's lit windows and the fog. The surround is redrawn only when one of them has moved enough to show
// (dawn, dusk, a weather front), at most four times a second; a redraw is one small cube and its prefiltered levels on the GPU.
// `?carReflections=off` draws the cars without, for before/after comparisons.
import * as THREE from 'three';
import { createCarReflections, specularOnlyEnvironment } from '../../vendor/extensions/vehicle/reflections.js';

const MIN_INTERVAL_MS = 250;
const CHANGE = 0.012; // largest change in any input (linear radiance or 0..1 level) that is not worth a redraw

export function createCarLight({ renderer, scene, hemisphere, sun, enabled = true }) {
  if (!enabled) return { reflections: null, tick() {}, dispose() {} };
  // The hemisphere is the game's diffuse sky: environment maps add reflections only.
  specularOnlyEnvironment(THREE);
  const reflections = createCarReflections({ THREE, renderer });
  const skyLight = new THREE.Color(), groundLight = new THREE.Color(), sunLight = new THREE.Color(), sky = new THREE.Color();
  const direction = new THREE.Vector3();
  const inputs = new Float32Array(17), last = new Float32Array(17).fill(NaN);
  let lastAt = -Infinity;
  return {
    reflections,
    get stats() { return reflections.stats; },
    tick(now, { dark = 0, fog = 0 } = {}) {
      if (now - lastAt < MIN_INTERVAL_MS) return false;
      sky.copy(scene.background?.isColor ? scene.background : scene.fog?.color ?? sky);
      skyLight.copy(hemisphere.color).multiplyScalar(hemisphere.intensity);
      groundLight.copy(hemisphere.groundColor).multiplyScalar(hemisphere.intensity);
      sunLight.copy(sun.color).multiplyScalar(sun.intensity);
      direction.subVectors(sun.position, sun.target.position).normalize();
      sky.toArray(inputs, 0); skyLight.toArray(inputs, 3); groundLight.toArray(inputs, 6); sunLight.toArray(inputs, 9);
      direction.toArray(inputs, 12); inputs[15] = dark; inputs[16] = fog;
      let change = 0;
      for (let i = 0; i < inputs.length; i++) change = Math.max(change, Number.isNaN(last[i]) ? Infinity : Math.abs(inputs[i] - last[i]));
      if (change < CHANGE) return false;
      last.set(inputs);
      lastAt = now;
      reflections.update({ sky, skyLight, groundLight, sun: sunLight, sunDirection: direction, windows: dark, haze: fog });
      return true;
    },
    dispose() { reflections.dispose(); },
  };
}
