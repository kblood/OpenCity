import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { createVehicleSystem } from '../src/vendor/extensions/vehicle/index.js';
import { createVehicleDynamicsSystem } from '../src/vendor/extensions/vehicle-dynamics/index.js';
import { WEAPONS } from '../src/game/combat/profiles.js';
import { centeredBox, damagePlayer, explosionFalloff, nearestHit, resolveShot, routeHit, traceBox } from '../src/game/combat/resolve.js';
import { createWeaponState } from '../src/game/combat/state.js';
import { hitsFuelTank } from '../src/game/combat/vehicle-damage.js';
import { traceVehicle, wheelHub } from '../src/game/vehicles/trace.js';
import { DEFAULT_MODEL, vehicleModel } from '../src/game/vehicles/catalog.js';

test('pistol requires a new press and respects its firing interval', () => {
  const pistol = createWeaponState(WEAPONS[0]);
  assert.equal(pistol.fire(0, true), 'shot');
  assert.equal(pistol.fire(0.1, true), null);
  assert.equal(pistol.fire(0.2, false), null);
  assert.equal(pistol.fire(0.2, true), 'shot');
  assert.equal(pistol.snapshot().rounds, 13);
});

test('Mote shots hit the exposed tire before the body and use the selected weapon tire tuning', () => {
  const car = { id: 'aster', position: [1, 0, 2], quaternion: [0, 0, 0, 1] };
  const hub = new Vector3().fromArray(wheelHub(car, 0));
  const from = hub.clone().add(new Vector3(-3, 0, 0));
  const hit = traceVehicle(from, hub, car);
  assert.equal(hit.surface, 'tire');
  assert.ok(hit.point[0] < hub.x);
  const routeTire = weapon => routeHit(hit, weapon, { vehicle: (target, body, tire) => [target.id, body, tire] });
  assert.deepEqual(routeTire(WEAPONS[0]), ['aster', 0.105, 0.28]);
  assert.deepEqual(routeTire(WEAPONS[1]), ['aster', 0.14, 0.52]);
  from.y = hub.y = 0.74;
  hub.x = car.position[0];
  assert.equal(traceVehicle(from, hub, car).surface, 'metal');
});

test('rifle holds automatic fire and preserves independently selected mode', () => {
  const rifle = createWeaponState(WEAPONS[1]);
  const pistol = createWeaponState(WEAPONS[0]);
  assert.equal(rifle.fire(0, true), 'shot');
  assert.equal(rifle.fire(0.09, false), null);
  assert.equal(rifle.fire(0.10, false), 'shot');
  rifle.toggleMode();
  assert.equal(rifle.snapshot().mode, 'semi');
  assert.equal(rifle.fire(0.2, false), null);
  assert.equal(rifle.fire(0.2, true), 'shot');
  assert.equal(pistol.snapshot().rounds, 15);
});

test('reload transfers only the missing rounds and dry fire never spends reserve', () => {
  const pistol = createWeaponState({ ...WEAPONS[0], capacity: 2 });
  assert.equal(pistol.reload(0), false);
  assert.equal(pistol.fire(0, true), 'shot');
  assert.equal(pistol.fire(0.12, true), 'shot');
  assert.equal(pistol.fire(0.24, true), 'empty');
  assert.equal(pistol.snapshot().reserve, 4);
  assert.equal(pistol.reload(1), true);
  assert.equal(pistol.reload(1.2), false);
  assert.equal(pistol.fire(2.14, true), null);
  assert.equal(pistol.update(2.15), true);
  assert.deepEqual(pistol.snapshot(), { rounds: 2, reserve: 2, mode: 'semi', reloadAt: null, shots: 2 });
  assert.equal(pistol.pickup(90), 8);
  assert.equal(pistol.pickup(1), 0);
});

const origin = new Vector3();
const rotation = new Quaternion();
const box = (center, size, kind) => (from, to) => {
  const result = traceBox(from, to, origin, rotation, centeredBox(center, size));
  return result && { ...result, kind };
};
const aim = { eye: new Vector3(0, 1.6, -2), direction: new Vector3(0, 0, 1),
  grip: new Vector3(0, 1.2, 0), muzzle: new Vector3(0, 1.2, 0.6), range: 20 };
const target = box([0, 1.4, 8], [0.8, 1.0, 0.6], 'pedestrian');

test('a wall blocks the camera ray, and low cover blocks the separate muzzle ray', () => {
  const wall = box([0, 1.5, 4], [2, 2, 0.4], 'world');
  const waistCover = box([0, 0.7, 2], [2, 1.4, 0.5], 'world');
  for (const solid of [wall, waistCover]) {
    const outcome = resolveShot({ ...aim, trace: (a, b) => nearestHit(solid(a, b), target(a, b)), cover: solid });
    assert.equal(outcome.hit.kind, 'world');
    assert.ok(outcome.end.z < 4);
  }
  const clear = resolveShot({ ...aim, trace: target, cover: () => null });
  assert.equal(clear.hit.kind, 'pedestrian');
});

test('a barrel through cover cannot fire past the cover', () => {
  const wall = box([0, 0.7, 0.4], [1, 1.4, 0.12], 'world');
  const outcome = resolveShot({ ...aim, trace: target, cover: wall });
  assert.equal(outcome.blocked, true);
  assert.equal(outcome.hit.kind, 'world');
});

test('shots route to actors or vehicles and use Mote damage zones and fire thresholds', () => {
  const routes = {
    pedestrian: (hit, amount, impulse) => [hit.id, amount, impulse],
    vehicle: (hit, amount) => [hit.id, amount],
    world: hit => hit.kind,
  };
  assert.deepEqual(routeHit({ kind: 'pedestrian', id: 'pedestrian-1' }, WEAPONS[0], routes), ['pedestrian-1', 38, 3.8]);
  assert.deepEqual(routeHit({ kind: 'vehicle', id: 'aster-1' }, WEAPONS[1], routes), ['aster-1', 0.14]);
  assert.equal(routeHit({ kind: 'world' }, WEAPONS[1], routes), 'world');
  const core = createVehicleSystem();
  const events = [];
  const drive = createVehicleDynamicsSystem({ vehicle: core, quality: 'minimal', emit: (...event) => events.push(event) });
  core.add('aster-1');
  drive.add('aster-1');
  const front = { point: [0, 0.8, 2.2], localPoint: [0, 0.8, 2.2], amount: 0.14, cause: 'shot' };
  // The tank volume is laid out on a 2.28 x 1.56 x 4.82 m reference car and scales to the default model.
  const [carWidth, carHeight, carLength] = vehicleModel(DEFAULT_MODEL).definition.dimensionsM;
  const tank = [-0.99 * carWidth / 2.28, 0.65 * carHeight / 1.56, -1.32 * carLength / 4.82];
  assert.equal(hitsFuelTank(tank), true);
  assert.equal(hitsFuelTank(front.localPoint), false);
  assert.equal(hitsFuelTank([-0.8, 1.3, -1.32]), false);
  drive.damageBody('aster-1', { ...front, point: tank, localPoint: tank });
  assert.equal(events[0][1].zone, 'left');
  for (let i = 0; i < 5; i++) drive.damageBody('aster-1', front);
  assert.equal(events.filter(([name]) => name === 'vehicle:engine-fire').length, 1);
  const { zones, health } = drive.state('aster-1');
  assert.ok(zones.front > zones.left);
  assert.ok(health > 0);
  drive.damageBody('aster-1', { ...front, amount: 1, destroy: true });
  assert.equal(events.at(-1)[0], 'vehicle:destroyed');
  assert.equal(drive.state('aster-1').health, 0);
});

test('explosion damage and impulses fall off together, and armor absorbs part of damage', () => {
  assert.equal(explosionFalloff(0, 8), 1);
  assert.equal(explosionFalloff(2, 8), 0.5625);
  assert.equal(explosionFalloff(4, 8), 0.25);
  assert.equal(explosionFalloff(8, 8), 0);
  assert.equal(explosionFalloff(15, 8), 0);
  assert.deepEqual(damagePlayer(100, 40, 20), { health: 93, armor: 27 });
  assert.deepEqual(damagePlayer(70, 5, 80), { health: 0, armor: 0 });
});
