import assert from 'node:assert/strict';
import test from 'node:test';
import { createVehicleSystem } from '../src/vendor/extensions/vehicle/index.js';
import { createVehicleDynamicsSystem } from '../src/vendor/extensions/vehicle-dynamics/index.js';
import { generateCity } from '../src/game/city/generate.js';
import { COLLISION, createCityPhysics, FIXED_STEP } from '../src/game/physics.js';
import { vehicleModel } from '../src/game/vehicles/catalog.js';
import { bodyTuning } from '../src/game/vehicles/collider-tuning.js';

// A head-on ram at full throttle: the two chassis boxes meet above both centres of mass and, without the vehicle-dynamics tilt guard,
// pivot into a wedge on Jolt (the rammer's nose climbs, the other dives; 0.3 m lift here, a ride-over with 1.4-1.7 m of overlap in the
// browser). Both cars must stay level and must not overlap in plan by more than a crumple.
const upright = q => 1 - 2 * (q[0] ** 2 + q[2] ** 2);
const yawOf = ([qx, qy, qz, qw]) => Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qx ** 2 + qy ** 2));
const HALF = { aster_sedan: [0.99, 2.28], vireo_coupe: [0.94, 2.25], halden_suv: [0.97, 2.35] };
const corners = (x, z, yaw, [hw, hl]) => {
  const s = Math.sin(yaw), c = Math.cos(yaw);
  return [[-hw, -hl], [hw, -hl], [hw, hl], [-hw, hl]].map(([a, b]) => [x + a * c + b * s, z - a * s + b * c]);
};
function depth(A, B) {
  let best = Infinity;
  for (const poly of [A, B]) for (let i = 0; i < 4; i++) {
    const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % 4];
    const nx = z2 - z1, nz = x1 - x2, n = Math.hypot(nx, nz);
    const range = P => P.reduce(([lo, hi], [x, z]) => { const d = (x * nx + z * nz) / n; return [Math.min(lo, d), Math.max(hi, d)]; }, [Infinity, -Infinity]);
    const [a0, a1] = range(A), [b0, b1] = range(B);
    best = Math.min(best, Math.min(a1, b1) - Math.max(a0, b0));
  }
  return best;
}

for (const backend of ['jolt', 'cannon']) {
  for (const targetModel of ['vireo_coupe', 'halden_suv']) for (const kmh of [60, 90]) {
    test(`${backend}: a ${kmh} km/h full-throttle head-on into an oncoming ${targetModel} does not ride over it`, async () => {
      const physics = await createCityPhysics(generateCity({ seed: 1704 }), { backend, tier: 'high' });
      const core = createVehicleSystem({ emit() {} });
      const dynamics = createVehicleDynamicsSystem({ vehicle: core, physics: physics.adapter,
        stepPhysics: dt => physics.adapter.stepFixed(dt), isPedestrian: () => false, emit() {} });
      const add = (id, model, z, yaw, speed, tier) => {
        const { definition } = vehicleModel(model);
        core.add(id, { definition });
        dynamics.add(id, { tier, tuning: bodyTuning(definition), group: COLLISION.vehicle, mask: -1,
          motion: { position: [0, 0.3, z], quaternion: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
            linear: [Math.sin(yaw) * speed, 0, Math.cos(yaw) * speed], angular: [0, 0, 0] } });
        core.start?.(id);
      };
      add('mine', 'aster_sedan', 0, 0, kmh / 3.6, 'high');
      add('target', targetModel, 40, Math.PI, 8, 'medium');
      core.setControls('mine', { throttle: 1, gear: 1, handbrake: false });
      core.setControls('target', { throttle: 0.2, gear: 1, handbrake: false });
      let worst = -Infinity, minUp = 1, maxY = 0;
      for (let i = 0; i < 120 * 6; i++) {
        dynamics.step(FIXED_STEP);
        const mine = dynamics.state('mine'), target = dynamics.state('target');
        const d = depth(corners(mine.position[0], mine.position[2], yawOf(mine.quaternion), HALF.aster_sedan),
          corners(target.position[0], target.position[2], yawOf(target.quaternion), HALF[targetModel]));
        worst = Math.max(worst, d);
        if (d > -0.5) {
          minUp = Math.min(minUp, upright(mine.quaternion), upright(target.quaternion));
          maxY = Math.max(maxY, mine.position[1], target.position[1]);
        }
      }
      physics.dispose?.();
      assert.ok(worst > -0.2, `the cars never met (closest ${worst.toFixed(2)} m)`);
      assert.ok(worst < 0.6, `the footprints overlapped by ${worst.toFixed(2)} m`);
      assert.ok(maxY < 0.12, `a car rose ${maxY.toFixed(2)} m`);
      assert.ok(minUp > 0.98, `a car pitched (upright ${minUp.toFixed(3)})`);
    });
  }
}
