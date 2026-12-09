import assert from 'node:assert/strict';
import test from 'node:test';
import { createVehicleSystem } from '../src/vendor/extensions/vehicle/index.js';
import { createVehicleDynamicsSystem } from '../src/vendor/extensions/vehicle-dynamics/index.js';
import { createDrivingCheckpoint } from '../src/game/vehicles/checkpoint.js';
import { vehicleModel } from '../src/game/vehicles/catalog.js';
import { engineMisfire, engineStage } from '../src/game/vehicles/damage.js';

test('engine smoke stages have separate rising and falling thresholds', () => {
  for (const [damage, previous, expected] of [
    [0.379, 'clean', 'clean'], [0.38, 'clean', 'light'],
    [0.35, 'light', 'light'], [0.339, 'light', 'clean'],
    [0.549, 'light', 'light'], [0.55, 'light', 'dark'],
    [0.50, 'dark', 'dark'], [0.499, 'dark', 'light'],
    [0.719, 'dark', 'dark'], [0.72, 'dark', 'fire'], [0.71, 'fire', 'dark'],
  ]) assert.equal(engineStage(damage, false, previous), expected, `${damage} from ${previous}`);
  assert.equal(engineStage(1, true, 'fire'), 'wreck');
  const cuts = damage => Array.from({ length: 29 }, (_, tick) => engineMisfire(damage, tick, 'traffic-12'))
    .filter(power => power < 1).length;
  assert.equal(cuts(0.49), 0);
  assert.ok(cuts(0.55) > 0 && cuts(0.80) > cuts(0.55));
  assert.equal(engineMisfire(0.6, 32, 'traffic-12'), engineMisfire(0.6, 3, 'traffic-12'));
});

test('driving checkpoints restore zone damage, latched smoke and a burning wreck fuse', () => {
  const storage = new Map();
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (key, value) => storage.set(key, value),
    getItem: key => storage.get(key) ?? null,
  } });
  const core = createVehicleSystem();
  const dynamics = createVehicleDynamicsSystem({ vehicle: core, quality: 'minimal' });
  const definitions = ['aster_sedan', 'vireo_coupe', 'mote_hatch', 'halden_suv'];
  const cars = definitions.map((modelId, i) => {
    const id = `parked-${i}`;
    core.add(id, { definition: vehicleModel(modelId).definition });
    dynamics.add(id);
    return { id };
  });
  function setDamage(index, damage, previous = 'clean') {
    const car = cars[index];
    const state = dynamics.setBodyDamage(car.id, damage);
    car.state = { ...state, engineStage: engineStage(state.engineDamage, state.destroyed, previous) };
  }
  const zones = { front: 0.42, rear: 0.2, left: 0.1, right: 0.3 };
  const damage = [0.36, 0.52, 0.77, 1].map((engine, i) => ({ engine, zones, health: i === 3 ? 0 : 0.64 }));
  const stageNames = ['light', 'dark', 'fire', 'wreck'];
  damage.forEach((value, i) => setDamage(i, value, stageNames[i]));
  const pose = { position: [1, 0, 2], velocity: [0, 0, 0], yaw: 0, cameraYaw: 0, pitch: 0 };
  const state = { occupied: null, doors: [], protection: null };
  let restored;
  const checkpoint = createDrivingCheckpoint({
    seed: 1, core, dynamics, cars, provision() {},
    player: { getPose: () => pose, restorePose() {}, setSeated() {} },
    interaction: { capture: () => state, restore() {} },
    inventory: () => null,
    fireFuses: () => new Map([[cars[2].id, { fuse: 1.4, causedByPlayer: true }], [cars[3].id, { fuse: 0.6, causedByPlayer: false }]]),
    refreshed(stages) {
      for (const car of cars) {
        const fresh = dynamics.state(car.id);
        car.state = { ...fresh, engineStage: engineStage(fresh.engineDamage, fresh.destroyed, stages.get(car.id)?.stage) };
      }
    },
    restored(_, stages) { restored = stages; },
  });
  try {
    checkpoint.save();
    const [key, encoded] = [...storage][0];
    for (let i = 0; i < cars.length; i++) setDamage(i, { health: 1, engine: 0, zones });
    assert.equal(checkpoint.load(), true);
    for (const [i, car] of cars.entries()) {
      assert.equal(car.state.engineDamage, damage[i].engine);
      assert.equal(car.state.engineStage, stageNames[i]);
      assert.equal(car.state.health, damage[i].health);
      assert.deepEqual(car.state.zones, zones);
    }
    assert.deepEqual(restored.get(cars[2].id), { stage: 'fire', fuse: 1.4, causedByPlayer: true });
    assert.deepEqual(restored.get(cars[3].id), { stage: 'wreck', fuse: 0.6, causedByPlayer: false });

    const invalid = JSON.parse(encoded);
    invalid.state.driving.engineEffects[0].stage = 'fire';
    storage.set(key, JSON.stringify(invalid));
    assert.throws(() => checkpoint.load(), /Invalid saved engine effects/);
    assert.deepEqual(cars.map(car => car.state.engineStage), stageNames);

    const legacy = JSON.parse(encoded);
    delete legacy.state.driving.engineEffects;
    storage.set(key, JSON.stringify(legacy));
    assert.equal(checkpoint.load(), true);
    assert.deepEqual(cars.map(car => car.state.engineStage), ['clean', 'light', 'fire', 'wreck']);
    assert.equal(restored.size, 0);
  } finally {
    checkpoint.dispose();
    dynamics.dispose();
    core.dispose();
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage);
    else delete globalThis.localStorage;
  }
});
