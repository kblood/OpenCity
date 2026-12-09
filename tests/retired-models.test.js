import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createVehicleSystem } from '../src/vendor/extensions/vehicle/index.js';
import { createVehicleDynamicsSystem } from '../src/vendor/extensions/vehicle-dynamics/index.js';
import { createDrivingCheckpoint } from '../src/game/vehicles/checkpoint.js';
import { canonicalModelId, chooseModel, DEFAULT_MODEL, PARKING_WEIGHTS, trafficModel, vehicleModel } from '../src/game/vehicles/catalog.js';
import { parkedCars } from '../src/game/vehicles/parking.js';
import { generateCity } from '../src/game/city/generate.js';

// The Aster Sedan was removed from the game. Its records come from a capture made while it still existed.
const ASTER = JSON.parse(readFileSync(new URL('./fixtures/retired-aster-sedan.json', import.meta.url), 'utf8'));
const model = vehicleModel(DEFAULT_MODEL);

test('the retired Aster Sedan is gone from every table the player can meet', () => {
  assert.notEqual(DEFAULT_MODEL, 'aster_sedan');
  assert.equal(canonicalModelId('aster_sedan'), DEFAULT_MODEL);
  assert.equal(canonicalModelId('vireo_coupe'), 'vireo_coupe');
  assert.equal(vehicleModel('aster_sedan'), model, 'a stored model id still resolves');
  assert.throws(() => vehicleModel('no_such_car'), RangeError);
  assert.ok(PARKING_WEIGHTS.every(([id]) => id !== 'aster_sedan'));
  const seen = new Set();
  for (let serial = 1; serial <= 4000; serial++) {
    for (const district of [undefined, 'suburbs', 'docks', 'industrial', 'park', 'highway']) {
      seen.add(trafficModel({ id: `traffic-${serial}`, role: 'civilian', district }));
    }
  }
  assert.deepEqual([...seen].sort(), ['halden_suv', 'mote_hatch', 'skarv_gt', 'tolvan_box', 'vireo_coupe']);
  assert.equal(chooseModel(PARKING_WEIGHTS, 0.999) === 'aster_sedan', false);
  for (const seed of [0, 1704, 9331]) assert.ok(parkedCars(generateCity({ seed })).every(car => car.modelId !== 'aster_sedan'));
});

// A driving save as the old build wrote it: aster records for the cars below, the rest of the snapshot as captured now.
function world() {
  const storage = new Map();
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key) ?? null } });
  const core = createVehicleSystem();
  const dynamics = createVehicleDynamicsSystem({ vehicle: core, quality: 'minimal' });
  const cars = [];
  for (const [id, slot, paint] of [['aster-1', undefined, '#2d4664'], ['aster-2', 3, '#a1493d']]) {
    core.add(id, { definition: model.definition });
    dynamics.add(id);
    cars.push({ id, slot, lane: slot === undefined ? undefined : `lane-${slot}`, paint, modelId: DEFAULT_MODEL,
      state: { ...dynamics.state(id), engineStage: 'clean' } });
  }
  const seat = { occupied: null };
  let restoredSeat;
  const checkpoint = createDrivingCheckpoint({
    seed: 1, core, dynamics, cars, provision() {}, kerbSlots: true, ownership: { get: () => undefined, set() {} },
    player: { getPose: () => ({ position: [1, 0, 2], velocity: [0, 0, 0], yaw: 0, cameraYaw: 0, pitch: 0 }), restorePose() {}, setSeated() {} },
    interaction: { capture: () => ({ occupied: seat.occupied, doors: seat.doors ?? [], protection: null }), restore(state) { restoredSeat = state; } },
    inventory: () => null, refreshed() {}, restored() {},
  });
  return { core, dynamics, checkpoint, seat, restoredSeat: () => restoredSeat,
    dispose() {
      checkpoint.dispose();
      dynamics.dispose();
      core.dispose();
      if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage);
      else delete globalThis.localStorage;
    } };
}

const legacyCore = (id, extra) => ({ ...structuredClone(ASTER.core), id, ...extra });
const legacyDynamics = (id, extra) => ({ ...structuredClone(ASTER.dynamics), id, ...extra });

function legacySnapshot(w, { stripDefinition = false } = {}) {
  const snapshot = JSON.parse(JSON.stringify(w.checkpoint.capture()));
  const driving = snapshot.state.driving;
  driving.core.vehicles = [
    legacyCore('aster-1', { position: [10, 0, 5], heading: 1.2, running: true, speed: 4, rpm: 1500, lights: true,
      fuel: { amountL: 13, capacityL: 52, kind: 'petrol' }, resources: { ...ASTER.core.resources, fuel: { ...ASTER.core.resources.fuel, amountL: 13 } },
      parts: { ...ASTER.core.parts, door_fl: { fraction: 0.5, target: 0.5, locked: false }, door_rl: { fraction: 1, target: 1, locked: false },
        trunk: { fraction: 0.3, target: 0.3, locked: false } } }),
    legacyCore('aster-2', { position: [-20, 0, 8], heading: 0.4, parts: { ...ASTER.core.parts, door_fr: { fraction: 0, target: 0, locked: true } } }),
  ];
  const motion = (x, z, yaw = 0) => ({ ...ASTER.dynamics.motion, position: [x, 0.86, z], quaternion: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] });
  driving.dynamics.vehicles = [
    legacyDynamics('aster-1', { motion: motion(10, 5, 1.2), coreMotion: { heading: 1.2, speed: 4, distanceM: 0, wheelAngle: 0 }, damage: { health: 0.6, engine: 0.2, zones: { front: 0.4, rear: 0, left: 0.1, right: 0 } } }),
    legacyDynamics('aster-2', { motion: motion(-20, 8) }),
  ];
  if (stripDefinition) for (const car of [...driving.core.vehicles, ...driving.dynamics.vehicles]) delete car.definitionId;
  return snapshot;
}

for (const stripDefinition of [false, true]) {
  test(`a save holding Aster Sedan cars (${stripDefinition ? 'written before models were named' : 'named'}) loads them as the default model`, () => {
    const w = world();
    try {
      w.checkpoint.restore(legacySnapshot(w, { stripDefinition }));
      const first = w.core.state('aster-1'), second = w.core.state('aster-2');
      assert.equal(first.definitionId, DEFAULT_MODEL);
      assert.equal(second.definitionId, DEFAULT_MODEL);
      assert.ok(Math.abs(first.position[0] - 10) < 1e-9 && Math.abs(first.position[2] - 5) < 1e-9);
      assert.equal(first.heading, 1.2);
      assert.ok(first.running && first.lights);
      assert.equal(first.speed, 4);
      assert.ok(Object.keys(first.parts).sort().join() === Object.keys(model.definition.parts).sort().join(), 'the new body panels');
      assert.equal(first.parts.door_fl.fraction, 0.5);
      assert.equal(first.parts.hatch.fraction, 0.3, 'the boot lid becomes the hatch');
      assert.equal(second.parts.door_fr.locked, true, 'a locked door stays locked');
      // 13 of 52 L is a quarter of the tank, whatever the new tank holds.
      assert.ok(Math.abs(first.fuel.amountL / first.fuel.capacityL - 0.25) < 1e-9);
      assert.equal(first.fuel.capacityL, model.definition.fuel.capacityL);
      const records = new Map(w.dynamics.capture().vehicles.map(car => [car.id, car])), hit = records.get('aster-1');
      assert.equal(hit.definitionId, DEFAULT_MODEL);
      assert.deepEqual(hit.damage, { health: 0.6, engine: 0.2, zones: { front: 0.4, rear: 0, left: 0.1, right: 0 } });
      assert.ok(Math.abs(hit.motion.position[0] - 10) < 1e-9 && Math.abs(hit.motion.position[2] - 5) < 1e-9);
      assert.equal(hit.tuning.massKg, model.definition.dynamics.massKg);
      assert.equal(records.get('aster-2').damage.health, 1);
    } finally {
      w.dispose();
    }
  });
}

test('a player seated in a rear seat of a retired car lands in the default model with a door it has', () => {
  const w = world();
  try {
    const snapshot = legacySnapshot(w);
    const occupied = { id: 'aster-1', door: 'door_rr', seat: 'rear-right', remaining: 0 };
    const doors = [{ id: 'aster-1', door: 'door_rl', remaining: 0.3 }, { id: 'aster-1', door: 'door_fr', remaining: 0.2 }];
    snapshot.state.driving.dynamics.vehicles[0].occupants = [['rear-right', 'player']];
    snapshot.state.driving.interaction = { occupied, doors, protection: null };
    w.checkpoint.restore(snapshot);
    assert.equal(w.restoredSeat().occupied.door, model.seats.find(seat => seat.id === 'rear-right').door);
    assert.ok(model.doors.includes(w.restoredSeat().occupied.door));
    assert.deepEqual(w.restoredSeat().doors.map(door => door.door), ['door_fr'], 'a rear-door animation of the old body is dropped');
    assert.deepEqual(w.dynamics.capture().vehicles.find(car => car.id === 'aster-1').occupants, [['rear-right', 'player']]);
  } finally {
    w.dispose();
  }
});
