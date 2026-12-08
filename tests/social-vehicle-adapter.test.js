// V2: the social layer's only contact with the car system. Class rules gate carjack, yelling and near misses
// (docs/VEHICLE_SYSTEM_DIRECTION_2026-12.md section 13), and the adapter defaults a missing class to 'car'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVehicleAdapter, vehicleRules, VEHICLE_CLASS_RULES } from '../src/game/social/vehicle-adapter.js';

function fakeHost() {
  const handlers = new Map();
  return {
    on(name, fn) { handlers.set(name, fn); return () => handlers.delete(name); },
    emit(name, detail) { handlers.get(name)?.(detail); },
  };
}

test('every planned vehicle class has rules, and an unknown class acts as a car', () => {
  for (const cls of ['car', 'motorcycle', 'bicycle', 'boat', 'heli', 'plane']) assert.ok(VEHICLE_CLASS_RULES[cls], cls);
  assert.equal(vehicleRules('hovercraft'), VEHICLE_CLASS_RULES.car);
  assert.equal(vehicleRules('car').carjack, 'door');
  assert.equal(vehicleRules('bicycle').carjack, 'knock_off');
  assert.equal(vehicleRules('heli').yell, false);
  assert.equal(vehicleRules('boat').nearMiss, false);
});

test('playerCar reports class (default car) and its rules', () => {
  const vehicles = { driving: true, current: { id: 'v1', linear: [3, 0, 4] }, target: { x: 1, y: 0, z: 2 }, heading: 0.5 };
  const cars = createVehicleAdapter({ vehicles, host: fakeHost(), life: {}, scheduler: { spatial: { query() {} } } });
  let car = cars.playerCar();
  assert.equal(car.class, 'car');
  assert.equal(car.speed, 5);
  assert.equal(car.rules.carjack, 'door');
  vehicles.current.class = 'bicycle';
  car = cars.playerCar();
  assert.equal(car.class, 'bicycle');
  assert.equal(car.rules.nearMissSpeed, VEHICLE_CLASS_RULES.bicycle.nearMissSpeed);
  vehicles.driving = false;
  assert.equal(cars.playerCar(), null);
});

test('carjack events carry the seat mode or the class rule, and classes without a street carjack are skipped', () => {
  const host = fakeHost();
  const vehicles = { driving: true, current: { id: 'bike', class: 'bicycle', linear: [0, 0, 0] }, target: { x: 0, y: 0, z: 0 }, heading: 0 };
  const cars = createVehicleAdapter({ vehicles, host, life: {}, scheduler: { spatial: { query() {} } } });
  const seen = [];
  cars.on({ carjacked: d => seen.push(d) });
  host.emit('vehicle:carjacked', { id: 'bike', position: [0, 0, 0] });                   // class rule: knock_off
  host.emit('vehicle:carjacked', { id: 'other', position: [0, 0, 0] });                  // unknown class: car door
  host.emit('vehicle:carjacked', { id: 'x', position: [0, 0, 0], carjack: null });       // the seat says no carjack
  host.emit('vehicle:carjacked', { id: 'y', class: 'heli', position: [0, 0, 0] });       // no street carjack for a heli
  host.emit('vehicle:carjacked', { id: 'z', position: [0, 0, 0], animated: true });      // waits for carjack-landed
  host.emit('vehicle:carjack-landed', { id: 'z', position: [0, 0, 0], carjack: 'door' });
  assert.deepEqual(seen.map(d => [d.carId, d.mode]), [['bike', 'knock_off'], ['other', 'door'], ['z', 'door']]);
});

test('trafficNear returns civilian traffic with a class', () => {
  const items = [
    { kind: 'traffic', role: 'civilian', id: 1, pose: { x: 1, z: 2, yaw: 0.3 }, speed: -4 },
    { kind: 'traffic', role: 'police', id: 2, pose: { x: 0, z: 0 } },
    { kind: 'traffic', role: 'civilian', id: 3, class: 'motorcycle', pose: { x: 3, z: 3 }, speed: 9 },
  ];
  const scheduler = { spatial: { query(x, z, r, accept, out) { for (const item of items) if (accept(item)) out.push(item); return out; } } };
  const cars = createVehicleAdapter({ vehicles: {}, host: fakeHost(), life: {}, scheduler });
  assert.deepEqual(cars.trafficNear(0, 0, 10).map(c => [c.id, c.class, c.speed]), [[1, 'car', 4], [3, 'motorcycle', 9]]);
});
