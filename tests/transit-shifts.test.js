// The player's driver shifts, headless: the real lane graph, traffic, bus layer and transit core; stubs for what the game supplies
// (the vehicle system, the wallet, the HUD). A bus shift takes the next bus due at a stop, puts a vehicle at the stop, and is scored.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTransit } from '../src/vendor/extensions/transit/index.js';
import { createTrafficSystem } from '../src/systems/traffic/index.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { generateCity, DEFAULT_SEED } from '../src/game/city/generate.js';
import { compileOnRoads } from '../src/game/transit/roads.js';
import { createBusLayer } from '../src/game/transit/buses.js';
import { createShifts } from '../src/game/transit/shifts.js';
import data from '../src/game/transit/data/opencity.transit.json' with { type: 'json' };

const city = generateCity({ seed: DEFAULT_SEED, expanded: true });
const seeded = seed => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;

function world({ carDelay = 0 } = {}) {
  const scheduler = createSimulationScheduler();
  const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, parallelSpacing: 2.65, random: seeded(5) });
  const { net, maps } = compileOnRoads(traffic.network, data);
  const layer = createBusLayer({ traffic, maps });
  const core = createTransit(net, { seed: 3, near: 330, maxNear: 8, hooks: layer.hooks });
  layer.bind(core);
  const observer = { x: -72, z: -88 };
  const messages = [], paid = [], emitted = [];
  let car = null, createdAt = null, frameTime = 0;
  const vehicles = {
    spawnMissionVehicle: (position, options) => { car = { position, yaw: options.yaw, speed: 0 }; createdAt = frameTime + carDelay; return 'bus-test'; },
    combatCar: () => (car && frameTime >= createdAt ? { position: car.position, quaternion: [0, Math.sin(car.yaw / 2), 0, Math.cos(car.yaw / 2)], speed: car.speed, destroyed: false } : null),
    releaseMissionVehicle() {}, current: { id: 'bus-test' }, driver: true,
  };
  const shifts = createShifts({ core, layer, network: traffic.network, vehicles, wallet: { credit: amount => paid.push(amount) }, navigation: { set() {} },
    life: { wanted: { stars: 0 } }, host: { on: () => () => {}, emit: (type, payload) => emitted.push({ type, payload }) }, input: { forward: 0 },
    player: { setSeated() {}, setRider() {} }, message: text => messages.push(text), stations: new Map() });
  let frame = 0;
  const step = seconds => {
    for (let t = 0; t < seconds; t += 1 / 30) {
      frameTime = frame / 30;
      scheduler.tick(frame++ / 30, { active: true, ambient: false, observer });
      layer.sync();
      core.update(1 / 30, { hour: 13, observers: [observer] });
      shifts.tick(core.time);
    }
  };
  return { core, layer, shifts, messages, paid, emitted, step, setCar: next => { car = next; }, get car() { return car; },
    dispose() { shifts.dispose(); layer.dispose(); traffic.dispose(); scheduler.dispose(); } };
}

test('J at a stop starts a bus shift: the next bus due is taken, a vehicle waits at the stop, and the shift survives the frames the car takes to appear', () => {
  const w = world({ carDelay: 1.5 });
  w.step(20);
  const stop = w.core.stop('b1-nw');
  assert.equal(w.shifts.startBus(stop), true);
  assert.ok(w.shifts.active, 'a shift is running: ' + w.messages.join(' | '));
  assert.ok(w.car, 'the bus vehicle was placed');
  w.step(1.2); // the vehicle system has not built the car yet
  assert.ok(w.shifts.active, 'the shift waits for the car instead of ending as wrecked');
  w.step(2);
  assert.ok(w.shifts.active);
  assert.equal(w.shifts.shift.run.driver, 'player');
  assert.ok(w.shifts.text(), 'the HUD has shift text');
  w.dispose();
});

test('a bus shift ends and pays when its stops are served; cancelling pays nothing', () => {
  const w = world();
  w.step(20);
  w.shifts.startBus(w.core.stop('b1-nw'));
  assert.ok(w.shifts.active);
  w.shifts.cancel();
  assert.ok(!w.shifts.active);
  assert.equal(w.paid.length, 0);
  w.dispose();
});

test('a driver who parks at every stop serves the shift, is scored and paid through the wallet', { timeout: 120_000 }, () => {
  const w = world();
  w.step(20);
  w.shifts.startBus(w.core.stop('b1-nw'));
  assert.ok(w.shifts.active);
  for (let i = 0; i < 400 && w.shifts.active; i++) {
    const { target, run } = w.shifts.shift;
    if (run.phase === 'dwell') { w.car.speed = 4; w.step(1); } // doors shut, the driver pulls away: the dwell is over
    w.car.speed = 0;
    if (target) w.car.position = [target.x, target.y ?? 0, target.z]; // a perfect driver: straight to the next stop
    w.step(1);
  }
  assert.ok(!w.shifts.active, 'the shift finished: ' + w.messages.slice(-3).join(' | '));
  assert.equal(w.paid.length, 1, 'paid once');
  assert.ok(w.paid[0] > 0);
  const done = w.emitted.find(event => event.type === 'transit:shift');
  assert.ok(done && done.payload.stops >= 1, 'the host heard about the shift: ' + JSON.stringify(done));
  w.dispose();
});
