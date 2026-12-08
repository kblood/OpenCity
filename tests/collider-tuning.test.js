import assert from 'node:assert/strict';
import test from 'node:test';
import { createVehicleSystem } from '../src/vendor/extensions/vehicle/index.js';
import { createVehicleDynamicsSystem } from '../src/vendor/extensions/vehicle-dynamics/index.js';
import { generateCity } from '../src/game/city/generate.js';
import { COLLISION, createCityPhysics, FIXED_STEP } from '../src/game/physics.js';
import { vehicleModel } from '../src/game/vehicles/catalog.js';
import { bodyTuning } from '../src/game/vehicles/collider-tuning.js';

const upright = q => 1 - 2 * (q[0] ** 2 + q[2] ** 2);

// The driven car runs at 45 and 60 km/h into the flank of a parked car of each tier: the parked car must stay on its wheels and the driven
// car must stay on the ground (before the clearance tuning the flank was rolled onto its roof and the rammer rode up on top of it).
for (const backend of ['jolt', 'cannon']) {
  for (const [targetModel, tier] of [['vireo_coupe', 'low'], ['mote_hatch', 'low'], ['halden_suv', 'medium']]) for (const kmh of [45, 60]) {
    test(`${backend}: a ${kmh} km/h T-bone into a parked ${targetModel} (${tier} tier) does not roll or ride over it`, async () => {
      const physics = await createCityPhysics(generateCity({ seed: 1704 }), { backend, tier: 'medium' });
      const core = createVehicleSystem({ emit() {} });
      const dynamics = createVehicleDynamicsSystem({ vehicle: core, physics: physics.adapter,
        stepPhysics: dt => physics.adapter.stepFixed(dt), isPedestrian: () => false, emit() {} });
      const add = (id, model, z, yaw, speed, bodyTier) => {
        const { definition } = vehicleModel(model);
        core.add(id, { definition });
        dynamics.add(id, { tier: bodyTier, tuning: bodyTuning(definition), group: COLLISION.vehicle, mask: -1,
          motion: { position: [0, 0.3, z], quaternion: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
            linear: [0, 0, speed], angular: [0, 0, 0] } });
        core.start?.(id);
      };
      add('mine', 'aster_sedan', 0, 0, kmh / 3.6, 'medium');
      add('target', targetModel, 40, Math.PI / 2, 0, tier);
      core.setControls('mine', { throttle: 0.4, gear: 1, handbrake: false });
      core.setControls('target', { throttle: 0, gear: 1, handbrake: true });
      let minUp = 1, maxY = 0, contact = false;
      for (let i = 0; i < 120 * 6; i++) {
        dynamics.step(FIXED_STEP);
        const mine = dynamics.state('mine'), target = dynamics.state('target');
        if (mine.position[2] > 34) contact = true;
        if (contact) {
          minUp = Math.min(minUp, upright(mine.quaternion), upright(target.quaternion));
          maxY = Math.max(maxY, mine.position[1], target.position[1]);
        }
      }
      physics.dispose?.();
      assert.ok(contact, 'the driven car reached the parked car');
      assert.ok(minUp > 0.9, `a car left its wheels (upright ${minUp.toFixed(2)})`);
      assert.ok(maxY < 0.3, `a car was lifted ${maxY.toFixed(2)} m`);
    });
  }
}

test('the clearance override only lowers a model that ships a higher one and keeps explicit tuning', () => {
  const aster = vehicleModel('aster_sedan').definition, tolvan = vehicleModel('tolvan_box').definition;
  assert.ok(bodyTuning(aster).chassisClearance < aster.dynamics.chassisClearance);
  assert.equal(bodyTuning(tolvan)?.chassisClearance, undefined);
  assert.equal(bodyTuning(aster, { chassisClearance: 0.4 }).chassisClearance, 0.4);
});
