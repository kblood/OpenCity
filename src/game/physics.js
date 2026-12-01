import { createCannonPhysics } from '../vendor/extensions/adapters/physics-cannon.js';
import { cityCollisionLayout } from './city/generate.js';

export const FIXED_STEP = 1 / 120;
export const COLLISION = { city: 1, player: 2, pedestrian: 4, vehicle: 8 };

export function createCityPhysics(city) {
  const adapter = createCannonPhysics(undefined, {
    fixedStep: FIXED_STEP, allowSleep: true, friction: 0.65, restitution: 0,
  });
  const { world, CANNON } = adapter;
  world.broadphase = new CANNON.SAPBroadphase(world);
  world.broadphase.useBoundingBoxes = true;
  world.solver.iterations = 8;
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

  return {
    adapter,
    layout,
    staticBodies: handles.length,
    dispose() { for (const handle of handles) adapter.remove(handle); },
  };
}
