import assert from 'node:assert/strict';
import test from 'node:test';
import { createVehicleSystem } from '../src/vendor/extensions/vehicle/index.js';
import { createVehicleDynamicsSystem } from '../src/vendor/extensions/vehicle-dynamics/index.js';
import { createDrivingCheckpoint } from '../src/game/vehicles/checkpoint.js';
import { vehicleModel } from '../src/game/vehicles/catalog.js';
import { evaluateObjective } from '../src/game/missions/runner.js';
import { resolvePlayerPose } from '../src/game/player-pose.js';

// The capsule stays suspended at the door while a vehicle owns the avatar. `getPose()` is the one place every system reads the player
// from, so it must report where the avatar is: the rider puppet while an action draws it, the car seat otherwise.
const body = () => ({ position: [10, 0, 20], velocity: [3, 0, 4], yaw: 1, cameraYaw: 2, pitch: 0.1, grounded: true, gait: 'run' });

test('on foot, the pose is the capsule and is returned untouched', () => {
  const pose = body();
  assert.equal(resolvePlayerPose(pose, { seated: false, rider: [1, 1, 1], seat: [2, 2, 2] }), pose);
  assert.deepEqual(resolvePlayerPose(pose).position, [10, 0, 20]);
});

test('seated, the pose follows the rider puppet, then the car seat, and falls back to the door spot', () => {
  assert.deepEqual(resolvePlayerPose(body(), { seated: true, rider: [150, 0.2, -40], seat: [149, 0.4, -41] }).position, [150, 0.2, -40]);
  assert.deepEqual(resolvePlayerPose(body(), { seated: true, rider: null, seat: [149, 0.4, -41] }).position, [149, 0.4, -41]);
  assert.deepEqual(resolvePlayerPose(body(), { seated: true }).position, [10, 0, 20]);
});

test('a seated player is not walking: no run velocity, no stride, not grounded; facing and view are kept', () => {
  const pose = resolvePlayerPose(body(), { seated: true, seat: [149, 0.4, -41] });
  assert.deepEqual(pose.velocity, [0, 0, 0]);
  assert.equal(pose.grounded, false);
  assert.equal(pose.gait, 'idle');
  assert.deepEqual([pose.yaw, pose.cameraYaw, pose.pitch], [1, 2, 0.1]);
});

test('the pose is a copy: callers cannot move the rider or the seat through it', () => {
  const rider = [5, 0, 5];
  const pose = resolvePlayerPose(body(), { seated: true, rider });
  pose.position[0] = 99;
  pose.velocity[0] = 99;
  assert.deepEqual(rider, [5, 0, 5]);
  assert.deepEqual(resolvePlayerPose(body(), { seated: true, rider }).velocity, [0, 0, 0]);
});

test('a mission checkpoint triggers from the car while the capsule is still at the door', () => {
  const objective = { type: 'go', at: [0, 0], inVehicle: true };
  const car = { id: 'car-1' };
  const door = { x: 10, z: 20 }, driving = { x: 160, z: 22 };
  const world = position => ({ position, point: { x: 163, z: 20 }, target: car, driving: car });
  assert.equal(evaluateObjective(objective, world(door), 0), false);
  assert.equal(evaluateObjective(objective, world(driving), 0), true);
});

function savedGame({ seated }) {
  const storage = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key) ?? null } });
  const model = vehicleModel('aster_sedan');
  const core = createVehicleSystem();
  const dynamics = createVehicleDynamicsSystem({ vehicle: core, quality: 'minimal' });
  core.add('aster-1', { definition: model.definition, position: [0, 0.4, 0] });
  dynamics.add('aster-1');
  if (seated) dynamics.enter('aster-1', 'player', model.driver.id);
  const car = { id: 'aster-1', slot: 0, lane: 'lane-0', paint: '#396c6b', modelId: 'aster_sedan', state: { ...dynamics.state('aster-1'), engineStage: 'clean' } };
  // The capsule is parked at the door the entry started from; the car has since moved on.
  const capsule = { position: [-2, 0, -88], velocity: [0, 0, 0], yaw: 0, cameraYaw: 0, pitch: 0, grounded: true, gait: 'idle' };
  const restored = [];
  const checkpoint = createDrivingCheckpoint({
    seed: 2, core, dynamics, cars: [car], provision() {}, kerbSlots: true,
    player: {
      getPose: () => resolvePlayerPose({ ...capsule }, { seated, seat: dynamics.seatPose('aster-1', model.driver.id).position }),
      restorePose: pose => restored.push(pose), setSeated() {},
    },
    interaction: { capture: () => ({ occupied: seated ? { id: 'aster-1', seat: model.driver.id, door: model.driver.door, remaining: 0 } : null, doors: [], protection: null }),
      restore() {}, get id() { return seated ? 'aster-1' : null; } },
    inventory: () => null, refreshed() {}, restored() {},
  });
  return { storage, checkpoint, restored, seat: dynamics.seatPose('aster-1', model.driver.id).position,
    dispose() {
      checkpoint.dispose();
      dynamics.dispose();
      core.dispose();
      if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
      else delete globalThis.localStorage;
    } };
}

test('a mid-drive save records the player in the car, not at the door it entered by, and loads back there', () => {
  const game = savedGame({ seated: true });
  try {
    game.checkpoint.save();
    const saved = JSON.parse([...game.storage.values()][0]).state.driving;
    assert.deepEqual(saved.pose.position, game.seat);
    assert.notDeepEqual(saved.pose.position, [-2, 0, -88]);
    assert.deepEqual(saved.pose.velocity, [0, 0, 0]);
    assert.equal(game.checkpoint.load(), true);
    assert.deepEqual(game.restored.at(-1).position, game.seat);
  } finally {
    game.dispose();
  }
});

test('an on-foot save still records the capsule', () => {
  const game = savedGame({ seated: false });
  try {
    const saved = game.checkpoint.capture().state.driving;
    assert.deepEqual(saved.pose.position, [-2, 0, -88]);
  } finally {
    game.dispose();
  }
});
