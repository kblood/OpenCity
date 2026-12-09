import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCity } from '../src/game/city/generate.js';
import { activityCourses } from '../src/game/activities/courses.js';
import { createActivityProgress, EMPTY_PROGRESS, fareQuote, nearbyIndex } from '../src/game/activities/progress.js';
import { createWallet } from '../src/game/economy/model.js';
import { createDrivingCheckpoint } from '../src/game/vehicles/checkpoint.js';
import { createVehicleSystem } from '../src/vendor/extensions/vehicle/index.js';
import { createVehicleDynamicsSystem } from '../src/vendor/extensions/vehicle-dynamics/index.js';

test('atlas tabs sit in walkable cross alleys across city seeds', () => {
  for (const seed of [1704, -1234, 8675309]) {
    const city = generateCity({ seed });
    const { finds } = activityCourses(city);
    assert.equal(finds.length, 24);
    const buildings = city.blocks.flatMap(block => block.buildings);
    for (const token of finds) {
      // Test a metre of walking clearance along the alley as well as the pickup centre.
      for (const dx of [-1, 0, 1]) {
        assert.ok(!buildings.some(building => Math.abs(token.x + dx - building.x) < building.width / 2 + .3 &&
          Math.abs(token.z - building.z) < building.depth / 2 + .3), token.id);
      }
    }
    const first = finds[0], found = [];
    nearbyIndex(finds)(first.x, first.z, 2, tab => found.push(tab.id));
    assert.deepEqual(found, [first.id]);
  }
});

test('activity progress restores completions and distance, and legacy defaults clear both', () => {
  const courses = activityCourses(generateCity());
  const progress = createActivityProgress(courses);
  const { id } = courses.finds[0];
  progress.add('driven', 182.3);
  progress.complete('finds', id);
  const saved = progress.capture();
  progress.prepareRestore(EMPTY_PROGRESS).commit();
  assert.deepEqual(progress.capture(), EMPTY_PROGRESS);
  progress.prepareRestore(saved).commit();
  assert.equal(progress.capture().stats.driven, 182.3);
  assert.ok(progress.has('finds', id));
  assert.throws(() => progress.prepareRestore({ ...saved, finds: [id, id] }), /Invalid saved activity completion/);
  assert.deepEqual(progress.capture(), saved);
});

test('fast undamaged trips earn tips and chained trips earn a capped streak bonus', () => {
  const first = fareQuote(50, 8, true, 1);
  assert.equal(first.bonus, 0);
  assert.ok(first.tip > 0);
  assert.equal(fareQuote(50, 8, false, 2).tip, 0);
  assert.equal(fareQuote(50, 20, true, 2).tip, 0);
  assert.equal(fareQuote(50, 8, true, 2).total, first.total + 12);
  assert.equal(fareQuote(50, 8, true, 15).bonus, 60);
});

test('driving-only and pre-C7 wallet checkpoints migrate with empty activity progress', t => {
  const city = generateCity();
  const core = createVehicleSystem();
  const dynamics = createVehicleDynamicsSystem({ vehicle: core, quality: 'minimal' });
  const economy = createWallet();
  const activities = createActivityProgress(activityCourses(city));
  const checkpoint = createDrivingCheckpoint({
    seed: city.seed, core, dynamics, economy, activities, cars: [],
    player: {
      getPose: () => ({ position: [0, 0, 0], velocity: [0, 0, 0], yaw: 0, cameraYaw: 0, pitch: 0 }),
      setSeated() {}, restorePose() {},
    },
    interaction: { capture: () => ({ occupied: null, doors: [], protection: null }), restore() {} },
    inventory: () => null, refreshed() {}, restored() {},
  });
  t.after(() => { checkpoint.dispose(); dynamics.dispose(); core.dispose(); });
  economy.credit(100);
  const old = checkpoint.capture();
  delete old.state.activities;
  activities.add('fares');
  checkpoint.restore(old);
  assert.equal(economy.cash, 450);
  assert.deepEqual(activities.capture(), EMPTY_PROGRESS);

  delete old.state.economy;
  activities.add('jumps');
  checkpoint.restore(old);
  assert.equal(economy.cash, 350);
  assert.deepEqual(activities.capture(), EMPTY_PROGRESS);
});
