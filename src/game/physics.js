import { armoryParts, atmParts, economyLocations, repairBayParts, storeParts } from './economy/locations.js';
import { createPhysics, preloadPhysics } from '../vendor/extensions/host/physics-backends.js';
import { cityCollisionLayout } from './city/generate.js';

export const FIXED_STEP = 1 / 120;
export const COLLISION = { city: 1, player: 2, pedestrian: 4, vehicle: 8 };

export { preloadPhysics };
export const DEFAULT_PHYSICS = 'jolt';
export const isPhysicsBackend = value => value === 'cannon' || value === 'jolt';
const PHYSICS_QUALITY = {
  high: { iterations: 16, ccdSpeedThreshold: 16, sleepSpeedLimit: 0.08 },
  medium: { iterations: 10, ccdSpeedThreshold: 22, sleepSpeedLimit: 0.1 },
  low: { iterations: 6, sleepSpeedLimit: 0.12 },
  minimal: { iterations: 6, sleepSpeedLimit: 0.15 },
};

export async function createCityPhysics(city, { backend, tier }) {
  const quality = backend === 'jolt' ? joltQuality(tier) : {};
  const adapter = await createPhysics({
    backend, ...quality,
    fixedStep: FIXED_STEP, allowSleep: true, friction: 0.65, restitution: 0,
  });
  if (backend === 'cannon') configureCannon(adapter);
  const layout = cityCollisionLayout(city);
  const handles = [];

  function addCompound(boxes, surface, origin = [0, 0, 0]) {
    const shapes = boxes.map(({ center, size }) => ({
      type: 'box', size, offset: center.map((value, i) => value - origin[i]),
    }));
    handles.push(adapter.addBody(shapes, 0, { position: origin }, {
      userData: { surface }, contacts: false, group: COLLISION.city,
    }));
  }

  addCompound([layout.ground], 'asphalt', layout.ground.center);
  addCompound(layout.borders, 'perimeter');
  for (const { surfaces, buildings } of layout.chunks) {
    addCompound([...surfaces, ...buildings], 'concrete', surfaces[0].center);
  }

  const { store, armory, atms, respray } = economyLocations(city);
  const places = [[store, storeParts], [armory, armoryParts], [respray, repairBayParts]];
  for (const atm of atms) places.push([atm, atmParts.slice(0, 1)]);
  const shopBoxes = places.flatMap(([origin, parts]) => parts.map(({ at, size }) => ({
    center: at.map((coordinate, i) => coordinate + origin[i]), size,
  })));
  addCompound(shopBoxes, 'concrete', store);
  layout.chunks.push({ surfaces: [], buildings: shopBoxes });

  return {
    adapter,
    layout,
    staticBodies: handles.length,
    setTier(name) {
      const tier = name.toLowerCase();
      if (backend === 'jolt') adapter.setWorldQuality(joltQuality(tier));
    },
    dispose() { adapter.dispose(); },
  };
}

function joltQuality(tier) {
  return { ...PHYSICS_QUALITY[tier], tier: tier === 'minimal' ? 'low' : tier, sleepTimeLimit: 0.5 };
}

function configureCannon(adapter) {
  const { world, CANNON } = adapter;
  world.broadphase = new CANNON.SAPBroadphase(world);
  world.broadphase.useBoundingBoxes = true;
  world.solver.iterations = 8;
  const addBody = adapter.addBody.bind(adapter);
  adapter.addBody = (shape, mass, pose, options) => {
    const handle = addBody(shape, mass, pose, options);
    if (options?.fixedRotation) {
      handle.body.fixedRotation = true;
      handle.body.updateMassProperties();
    }
    return handle;
  };
  adapter.setCollisionMask = (handle, mask) => { handle.body.collisionFilterMask = mask; };
  adapter.setVelocity = (handle, linear, angular) => {
    handle.body.velocity.set(...linear);
    handle.body.angularVelocity.set(...angular);
  };
}
