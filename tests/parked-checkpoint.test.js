import assert from 'node:assert/strict';
import test from 'node:test';
import { createVehicleSystem } from '../src/vendor/extensions/vehicle/index.js';
import { createVehicleDynamicsSystem } from '../src/vendor/extensions/vehicle-dynamics/index.js';
import { createDrivingCheckpoint } from '../src/game/vehicles/checkpoint.js';
import { vehicleModel } from '../src/game/vehicles/catalog.js';

// The parked set is part of a driving save: cars driven off and fresh kerb cars both come back consistently.
function fixture(ids) {
  const storage = new Map();
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key) ?? null } });
  const core = createVehicleSystem();
  const dynamics = createVehicleDynamicsSystem({ vehicle: core, quality: 'minimal' });
  const cars = [];
  const add = (id, slot) => {
    core.add(id, { definition: vehicleModel('aster_sedan').definition });
    dynamics.add(id);
    cars.push({ id, slot, lane: slot === undefined ? undefined : `lane-${slot}`, paint: '#396c6b', modelId: 'aster_sedan',
      state: { ...dynamics.state(id), engineStage: 'clean' } });
  };
  ids.forEach(([id, slot]) => add(id, slot));
  let restored, owner;
  const checkpoint = createDrivingCheckpoint({
    seed: 1, core, dynamics, cars, provision() {}, kerbSlots: true,
    ownership: { get: () => owner, set: value => { owner = value; } },
    player: { getPose: () => ({ position: [1, 0, 2], velocity: [0, 0, 0], yaw: 0, cameraYaw: 0, pitch: 0 }), restorePose() {}, setSeated() {} },
    interaction: { capture: () => ({ occupied: null, doors: [], protection: null }), restore() {} },
    inventory: () => null, refreshed() {}, restored: (...args) => { restored = args; },
  });
  return { storage, cars, checkpoint, restored: () => restored, get owner() { return owner; }, set owner(value) { owner = value; },
    dispose() {
      checkpoint.dispose();
      dynamics.dispose();
      core.dispose();
      if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage);
      else delete globalThis.localStorage;
    } };
}

test('a driving save lists the parked set and restores it without the original ten slots', () => {
  // aster-2 was driven off and aster-11 is a fresh car: the original set of ten no longer exists.
  const world = fixture([['aster-1', 0], ['aster-3', 2], ['aster-11', 1]]);
  try {
    world.checkpoint.save();
    const saved = JSON.parse([...world.storage.values()][0]).state.driving;
    assert.deepEqual(saved.parked.map(car => [car.id, car.slot, car.lane]), [['aster-1', 0, 'lane-0'], ['aster-3', 2, 'lane-2'], ['aster-11', 1, 'lane-1']]);
    assert.deepEqual(saved.adopted, []);
    assert.equal(world.checkpoint.load(), true);
    const [ids, , slotted] = world.restored();
    assert.deepEqual([...ids].sort(), ['aster-1', 'aster-11', 'aster-3']);
    assert.deepEqual(slotted.get('aster-11'), { lane: 'lane-1', slot: 1 });
    const legacy = world.checkpoint.capture();
    delete legacy.state.driving.parked;
    world.checkpoint.restore(legacy);
    assert.deepEqual(world.restored()[2].get('aster-11'), { lane: 'lane-1', slot: 1 });
  } finally {
    world.dispose();
  }
});

test('checkpoints reject ownership of absent or kerb cars and omit an abandoned lost car', () => {
  const world = fixture([['aster-1', 0], ['aster-12']]);
  try {
    world.owner = 'aster-12';
    const saved = world.checkpoint.capture();
    assert.equal(saved.state.driving.owned, 'aster-12');
    world.owner = undefined;
    world.checkpoint.restore(saved);
    assert.equal(world.owner, 'aster-12');
    for (const id of ['aster-1', 'aster-89']) {
      saved.state.driving.owned = id;
      assert.throws(() => world.checkpoint.restore(saved), /Invalid saved owned vehicle/);
      assert.equal(world.owner, 'aster-12');
    }
    world.owner = undefined;
    world.cars[1].lost = true;
    const lost = world.checkpoint.capture().state.driving;
    assert.equal(lost.owned, undefined);
    assert.equal(lost.core.vehicles.some(car => car.id === 'aster-12'), false);
  } finally {
    world.dispose();
  }
});

test('a damaged car that a thief drove off from the kerb is adopted, and bad parked records are refused', () => {
  const world = fixture([['aster-1', 0], ['aster-4']]);
  try {
    world.cars[1].ambient = true;
    world.cars[1].state = { ...world.cars[1].state, tires: { ...world.cars[1].state.tires, FL: { state: 'flat' } } };
    world.checkpoint.save();
    const key = [...world.storage.keys()][0];
    const saved = JSON.parse(world.storage.get(key));
    assert.deepEqual(saved.state.driving.adopted, [{ id: 'aster-4', paint: '#396c6b' }]);
    assert.deepEqual(saved.state.driving.parked.map(car => car.id), ['aster-1']);
    assert.equal(world.checkpoint.load(), true);
    assert.deepEqual([...world.restored()[0]].sort(), ['aster-1', 'aster-4']);

    saved.state.driving.parked[0].slot = -1;
    world.storage.set(key, JSON.stringify(saved));
    assert.throws(() => world.checkpoint.load(), /Invalid saved parked vehicle/);
    saved.state.driving.parked[0] = { id: 'aster-1', slot: 0, lane: 'lane-0', paint: '#396c6b' };
    saved.state.driving.parked.push({ ...saved.state.driving.parked[0] });
    world.storage.set(key, JSON.stringify(saved));
    assert.throws(() => world.checkpoint.load(), /topology differs/);
  } finally {
    world.dispose();
  }
});
