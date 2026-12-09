import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { generateCity } from '../src/game/city/generate.js';
import { createActivityProgress } from '../src/game/activities/progress.js';
import { createEmergencyDispatch } from '../src/game/emergency/dispatch.js';
import { RESPONSE_CAP } from '../src/game/emergency/config.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { createTrafficSystem } from '../src/systems/traffic/index.js';

test('response traffic routes, stops and departs on every tier', () => {
  const { laneGraph: graph } = generateCity();
  for (const tier of Object.keys(RESPONSE_CAP)) {
    const scheduler = createSimulationScheduler();
    const traffic = createTrafficSystem({ graph, scheduler, parallelSpacing: 2.65 });
    traffic.setQuality(tier);
    scheduler.setQuality(tier);
    const location = { x: 7.2, z: -24 };
    const context = { active: true, ambient: false, observer: location };
    const response = traffic.dispatchResponse(location, 'ambulance');
    assert.ok(response);
    assert.ok(Math.hypot(response.pose.x - location.x, response.pose.z - location.z) >= 14);
    assert.equal(response.edge, response.response.edge, 'Use the clear approach on the scene street');
    for (let frame = 0; frame < 60 * 15; frame++) scheduler.tick(frame / 60, context);
    assert.equal(response.edge, response.response.edge);
    assert.ok(Math.abs(response.s - response.response.s) < .75);
    assert.ok(response.speed < .5);
    const arrived = response.pose;
    traffic.releaseResponse(response.id);
    for (let frame = 60 * 15; frame < 60 * 22; frame++) scheduler.tick(frame / 60, context);
    assert.ok(Math.hypot(response.pose.x - arrived.x, response.pose.z - arrived.z) > 5);
    traffic.dispose();
    scheduler.dispose();
  }
});

test('dispatch sleeps idle, waits for police to clear and enforces the active tier cap', () => {
  const events = new EventEmitter();
  const host = {
    emit: events.emit.bind(events),
    on(name, listener) { events.on(name, listener); return () => events.off(name, listener); },
  };
  const scheduler = createSimulationScheduler();
  const cars = new Map();
  const traffic = {
    dispatchResponse(point, role) {
      const car = { id: 'unit-' + cars.size, role, pose: { x: point.x + 60, z: point.z }, response: { siren: true } };
      cars.set(car.id, car);
      return car;
    },
    get: id => cars.get(id),
    remove: id => cars.delete(id),
  };
  const wanted = { stars: 2 };
  const combat = { firePoint: () => [0, 0, 0], pedestrians: { emergency: {} } };
  const emergency = createEmergencyDispatch({ host, scheduler, traffic, combat, wanted });
  const context = { active: true, observer: { x: 0, z: 0 } };
  assert.equal(scheduler.tick(0, context), 0);
  host.emit('combat:pedestrian-hit', { id: 'ejected-driver', damage: 0, health: 100, reaction: 'downed', cause: 'carjack' });
  assert.equal(emergency.snapshot().calls.length, 0);
  for (let i = 0; i < 6; i++) host.emit('combat:engine-fire', { id: 'fire-' + i, dispatch: true });
  scheduler.tick(.25, context);
  assert.equal(emergency.snapshot().active, 0);
  wanted.stars = 0;
  scheduler.tick(.5, context);
  assert.equal(emergency.snapshot().active, 3);
  emergency.setQuality('MINIMAL');
  assert.equal(emergency.snapshot().active, 1);
  assert.equal(cars.size, 1);
  emergency.dispose();
  assert.equal(cars.size, 0);
  assert.equal(scheduler.tick(1, context), 0);
});

test('pre-emergency activity stats restore with both level counters zero', () => {
  const progress = createActivityProgress({ jumps: [], races: [], finds: [] });
  const previous = progress.capture();
  previous.stats.fares = 9;
  delete previous.stats.medicLevels;
  delete previous.stats.fireLevels;
  progress.prepareRestore(previous).commit();
  assert.equal(progress.capture().stats.fares, 9);
  assert.equal(progress.capture().stats.medicLevels, 0);
  assert.equal(progress.capture().stats.fireLevels, 0);
});
