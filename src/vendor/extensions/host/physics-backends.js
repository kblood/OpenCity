import { preloadJolt, createJoltWorld } from './physics-jolt.js';

export function preloadPhysics(backend = 'cannon') {
  if (backend === 'jolt') return preloadJolt();
  if (backend === 'cannon') return import('../adapters/physics-cannon.js');
  return Promise.reject(new TypeError('Unknown physics backend: ' + backend));
}

export async function createPhysics({ backend = 'cannon', world, ...options } = {}) {
  const engine = await preloadPhysics(backend);
  return backend === 'jolt' ? createJoltWorld(engine, options) : engine.createCannonPhysics(world, options);
}
