import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCity } from '../src/game/city/generate.js';
import { COLLISION, createCityPhysics, FIXED_STEP } from '../src/game/physics.js';
import { createTrafficProxies } from '../src/game/vehicles/traffic-proxy.js';
import { vehicleModel } from '../src/game/vehicles/catalog.js';

const ALL = COLLISION.city | COLLISION.vehicle | COLLISION.player | COLLISION.pedestrian;

// A rail car as the traffic system keeps it: a pose that is refreshed at the simulation band's rate, not every physics step.
function railCar(id, modelId, x, z, yaw, speed) {
  return { id, modelId, role: 'civilian', pose: { x, y: 0, z, yaw }, speed };
}

function setup(backend, tier = 'low') {
  return createCityPhysics(generateCity({ seed: 1704 }), { backend, tier });
}

const footprint = (x, z, yaw, [hw, hl]) => {
  const s = Math.sin(yaw), c = Math.cos(yaw);
  return [[-hw, -hl], [hw, -hl], [hw, hl], [-hw, hl]].map(([a, b]) => [x + a * c + b * s, z - a * s + b * c]);
};
function depth(A, B) {
  let best = Infinity;
  for (const poly of [A, B]) for (let i = 0; i < 4; i++) {
    const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % 4];
    const nx = z2 - z1, nz = x1 - x2, n = Math.hypot(nx, nz);
    const range = P => P.map(([x, z]) => (x * nx + z * nz) / n).reduce(([lo, hi], d) => [Math.min(lo, d), Math.max(hi, d)], [Infinity, -Infinity]);
    const [a0, a1] = range(A), [b0, b1] = range(B);
    best = Math.min(best, Math.min(a1, b1) - Math.max(a0, b0));
  }
  return best;
}

for (const backend of ['jolt', 'cannon']) {
  for (const [label, modelId, speed, hz, closing] of [
    ['an oncoming car at 60 km/h', 'aster_sedan', 8, 10, 17],
    ['a stopped car at 60 km/h', 'mote_hatch', 0, 10, 17],
    ['a slow truck rear-ended at 60 km/h', 'tolvan_box', 4, 7, 17],
  ]) {
    test(`${backend}: a driven car cannot pass through ${label}`, async t => {
      const physics = await setup(backend);
      t.after(() => physics.dispose());
      const { adapter } = physics;
      const proxies = createTrafficProxies({ physics: adapter });
      t.after(() => proxies.dispose());
      const model = vehicleModel(modelId).definition.dynamics;
      const oncoming = label.startsWith('an oncoming');
      const target = railCar('traffic-1', modelId, 0, 0, oncoming ? Math.PI : 0, speed);
      target.pose.z = 40;
      assert.ok(proxies.add(target));
      // The player's car: a dynamic box of an Aster's chassis, driven straight at it.
      const [pw, ph, pl] = vehicleModel('aster_sedan').definition.dynamics.chassisSizeM;
      const car = adapter.addBody({ type: 'box', size: [pw, ph, pl] }, 1500, { position: [0, 0.7, 0] },
        { group: COLLISION.vehicle, mask: ALL & ~COLLISION.player, linearDamping: 0, friction: 0, velocity: [0, 0, closing] });
      // The oncoming car drives toward the player (-z); the others drive away (+z, with the player catching up).
      let worst = -Infinity, touched = false;
      const half = [model.chassisSizeM[0] / 2, model.chassisSizeM[2] / 2];
      for (let step = 0; step < 6 * 120; step++) {
        // The traffic system refreshes the rail pose every 1/hz s, snapping to the new position.
        if (step % Math.round(120 / hz) === 0) {
          const dt = Math.round(120 / hz) * FIXED_STEP;
          target.pose.z += (oncoming ? -1 : 1) * target.speed * dt * (step ? 1 : 0);
        }
        adapter.stepFixed(FIXED_STEP);
        const p = adapter.pose(car).position;
        const d = depth(footprint(p[0], p[2], 0, [pw / 2, pl / 2]),
          footprint(target.pose.x, target.pose.z, target.pose.yaw, half));
        worst = Math.max(worst, d);
        touched ||= d > -0.4;
      }
      assert.ok(touched, `the cars never met (closest approach ${worst.toFixed(2)} m)`);
      assert.ok(worst < 0.7, `${backend}: the cars interpenetrated (limit 0.7 m: a 24 m/s closing speed is 0.2 m per step) by ${worst.toFixed(2)} m`);
    });
  }
}

test('the proxy follows its car, is removed with it and costs nothing when the car stands still', async t => {
  const physics = await setup('jolt');
  t.after(() => physics.dispose());
  const { adapter } = physics;
  const before = adapter.bodyCount;
  const proxies = createTrafficProxies({ physics: adapter });
  const car = railCar('traffic-2', 'aster_sedan', 5, 20, 0, 6);
  proxies.add(car);
  proxies.add(car);
  assert.equal(proxies.count, 1);
  assert.equal(adapter.bodyCount, before + 1);
  for (let i = 0; i < 120; i++) {
    car.pose.z += 6 * FIXED_STEP;
    adapter.stepFixed(FIXED_STEP);
  }
  const body = adapter.pose(proxies.body('traffic-2'));
  assert.ok(Math.abs(body.position[2] - (car.pose.z + vehicleModel('aster_sedan').definition.dynamics.chassisOffsetM[2])) < 0.5,
    'the proxy trails its car by well under a metre');
  proxies.remove('traffic-2');
  assert.equal(proxies.count, 0);
  assert.equal(adapter.bodyCount, before);
});

test('a car that gets a body of its own loses its proxy within a step', async t => {
  const physics = await setup('jolt');
  t.after(() => physics.dispose());
  const { adapter } = physics;
  const before = adapter.bodyCount;
  const proxies = createTrafficProxies({ physics: adapter });
  t.after(() => proxies.dispose());
  const car = railCar('traffic-3', 'halden_suv', -4, 30, 1, 3);
  proxies.add(car);
  adapter.stepFixed(FIXED_STEP);
  assert.equal(proxies.count, 1);
  car.physics = 'low';
  adapter.stepFixed(FIXED_STEP);
  assert.equal(proxies.count, 0);
  assert.equal(car.proxy, false);
  assert.equal(adapter.bodyCount, before);
});

test('a car the traffic system has not asked a proxy for yet gets one from the physics-rate check', async t => {
  const physics = await setup('jolt');
  t.after(() => physics.dispose());
  const { adapter } = physics;
  const car = railCar('traffic-3', 'tolvan_box', 0, 30, 0, 0);
  const proxies = createTrafficProxies({ physics: adapter, nearby: () => proxies.has(car.id) ? [] : [car] });
  t.after(() => proxies.dispose());
  assert.equal(proxies.count, 0);
  for (let i = 0; i < 24; i++) adapter.stepFixed(FIXED_STEP);
  assert.equal(proxies.count, 1);
  assert.equal(car.proxy, true);
});
