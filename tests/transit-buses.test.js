// Buses as traffic cars, headless: the real lane graph, the real traffic system and scheduler, the transit core, and the bus layer
// that joins them. A bus near the observer is a traffic car that halts at its stops, dwells, and drives on.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTransit } from '../src/vendor/extensions/transit/index.js';
import { createTrafficSystem } from '../src/systems/traffic/index.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { generateCity, DEFAULT_SEED } from '../src/game/city/generate.js';
import { compileOnRoads } from '../src/game/transit/roads.js';
import { createBusLayer } from '../src/game/transit/buses.js';
import data from '../src/game/transit/data/opencity.transit.json' with { type: 'json' };

const city = generateCity({ seed: DEFAULT_SEED, expanded: true });
const seeded = seed => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;

function world({ observer = { x: 0, z: 0 }, hour = 13, near = 330, options = {} } = {}) {
  const scheduler = createSimulationScheduler();
  const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, parallelSpacing: 2.65, random: seeded(5) });
  const { net, maps } = compileOnRoads(traffic.network, data);
  const layer = createBusLayer({ traffic, maps });
  const core = createTransit(net, { seed: 3, near, maxNear: 8, hooks: layer.hooks, ...options });
  layer.bind(core);
  const events = [];
  core.on('arrive', ({ run, stop, event }) => {
    const car = layer.buses.get(run.id)?.car;
    events.push({ type: 'arrive', run: run.id, stop: stop.id, t: core.time, level: run.level, global: event.global,
      speed: car?.speed, away: car && Math.hypot(car.pose.x - stop.at[0], car.pose.z - stop.at[1]) });
  });
  core.on('depart', ({ run, stop }) => events.push({ type: 'depart', run: run.id, stop: stop.id, t: core.time }));
  let frame = 0;
  const step = (seconds, dt = 1 / 30) => {
    for (let t = 0; t < seconds; t += dt) {
      scheduler.tick(frame++ * dt, { active: true, ambient: false, observer });
      layer.sync();
      core.update(dt, { hour, observers: [observer] });
    }
  };
  return { scheduler, traffic, net, maps, layer, core, events, step, dispose() { layer.dispose(); traffic.dispose(); scheduler.dispose(); } };
}

test('a bus near the observer becomes a traffic car of role bus, on its lane, and is removed when the player leaves', () => {
  const w = world();
  w.step(2);
  const cars = [...w.traffic.cars].filter(car => car.role === 'bus');
  assert.ok(cars.length >= 1, 'a bus car exists');
  for (const car of cars) assert.ok(['lane', 'connector'].includes(w.traffic.network.byId.get(car.edge).kind));
  assert.equal(w.layer.buses.size, cars.length);
  w.dispose();
});

test('a bus is removed from the traffic when the player is far away, and the line carries on as a timetable', () => {
  const observer = { x: 0, z: -90 };
  const w = world({ observer });
  w.step(2);
  assert.ok(w.layer.buses.size >= 1);
  observer.x = 4000; observer.z = 4000;
  w.step(5);
  assert.equal(w.layer.buses.size, 0);
  assert.equal([...w.traffic.cars].filter(car => car.role === 'bus').length, 0);
  assert.ok(w.core.runs.length >= 4, 'the runs still exist on the timetable');
  w.dispose();
});

test('a bus halts at its stop, dwells with doors open, then drives to the next stop', { timeout: 120_000 }, () => {
  const w = world({ observer: { x: -72, z: -88 } });
  // L1: traffic lives out to the car impostor distance, so a bus stays a traffic car (signals, queues) a little longer
  // before it becomes a timetable run; eight minutes gives one run its three stops.
  w.step(480);
  const arrives = w.events.filter(event => event.type === 'arrive' && event.level === 'external');
  assert.ok(arrives.length >= 4, `external arrivals ${arrives.length}`);
  // consecutive stops of one run are visited in order
  const byRun = new Map();
  for (const event of arrives) byRun.set(event.run, [...(byRun.get(event.run) ?? []), event.global]);
  const longest = [...byRun.values()].sort((a, b) => b.length - a.length)[0];
  assert.ok(longest.length >= 3, `one bus served ${longest.length} stops`);
  // Consecutive arrivals of one run are never the same stop, unless the timetable carried the bus round its loop in
  // between (minutes later; timetable stops raise no arrivals).
  const every = new Map();
  for (const event of arrives) every.set(event.run, [...(every.get(event.run) ?? []), event]);
  for (const stops of every.values()) {
    for (let i = 1; i < stops.length; i++) {
      assert.ok(stops[i].global !== stops[i - 1].global || stops[i].t - stops[i - 1].t > 180,
        `a stop is not served twice in a row ${stops.map(stop => `${stop.global}@${Math.round(stop.t)}`)}`);
    }
  }
  assert.ok(w.events.some(event => event.type === 'depart'));
  for (const event of arrives) {
    assert.ok(event.speed < 0.9, `stopped at ${event.stop} (${event.speed} m/s)`);
    assert.ok(event.away < 12, `at ${event.stop}: ${event.away?.toFixed(1)} m from the post`);
  }
  w.dispose();
});

test('a bus is only where the road lets it: it keeps to the lane graph for ten minutes', { timeout: 120_000 }, () => {
  const w = world({ observer: { x: 0, z: -90 } });
  for (let i = 0; i < 20; i++) {
    w.step(30);
    for (const car of w.traffic.cars) if (car.role === 'bus') assert.ok(w.traffic.network.byId.get(car.edge), 'on an edge');
  }
  assert.ok(w.core.stats.byLevel.external >= 1);
  w.dispose();
});

test('a closed road reroutes a bus (it still reaches its stops)', { timeout: 180_000 }, () => {
  const w = world({ observer: { x: 0, z: -90 } });
  w.step(60);
  // close the lane the first bus is about to use
  const bus = [...w.layer.buses.values()][0];
  assert.ok(bus, 'a bus is running');
  const edge = w.traffic.network.byId.get(bus.car.edge);
  const next = edge.next.map(id => w.traffic.network.byId.get(id)).find(item => item.kind === 'connector');
  const lane = next && w.traffic.network.byId.get(next.next[0]);
  if (lane) w.traffic.network.setClosed(lane.id);
  const before = w.events.filter(event => event.type === 'arrive' && event.level === 'external').length;
  w.step(360);
  const after = w.events.filter(event => event.type === 'arrive' && event.level === 'external').length;
  assert.ok(after > before, `arrivals continue after a closure (${before} -> ${after})`);
  w.dispose();
});

test('a bus wedged between stops for a minute is given up on: the car goes, the run carries on by the timetable', { timeout: 120_000 }, () => {
  const w = world({ observer: { x: -72, z: -88 } });
  w.step(60);
  const bus = [...w.layer.buses.values()].find(item => item.run.phase === 'move');
  assert.ok(bus, 'a bus is on the road, between stops');
  const id = bus.run.id;
  const heldCar = bus.car.id;
  // a gridlock: the car is held where it is
  w.traffic.halt(`bus:${id}`, 400);
  w.step(30);
  assert.ok(w.layer.buses.has(id), 'held for 30 s: still a car (a red light is not a gridlock)');
  w.step(90);
  assert.ok(w.layer.stuck >= 1, 'held for over a minute: given up on');
  const again = w.layer.buses.get(id);
  assert.ok(!again || again.car.id !== heldCar || again.car.speed > 0.2 || again.stuckSince === null, 'the wedged car is gone (the run may come back on the road at its timetable place)');
  assert.ok(w.core.runs.some(run => run.id === id && !run.retired), 'its run is still on the timetable');
  w.dispose();
});

test('a shift bus is placed clear of the car already standing at the stop: behind it, never inside it', () => {
  const w = world();
  w.step(2);
  const cars = [...w.traffic.cars];
  // a car with a bus length and more of empty lane behind it, as a bus dwelling at a stop (legacy lanes are 36 m long)
  const standing = cars.filter(car => car.s > 21 && !cars.some(other => other !== car && other.edge === car.edge && other.s < car.s))
    .sort((a, b) => b.s - a.s)[0];
  assert.ok(standing, 'a car with room behind it');
  const place = { edge: standing.edge, s: standing.s };
  const clear = w.layer.clearPlace(place);
  assert.ok(clear, 'a clear place');
  assert.equal(clear.edge, place.edge);
  assert.ok(clear.s <= place.s - 13.5 && clear.s >= 6, 'a bus length behind the standing car, off the junction');
  for (const car of cars) if (car.edge === clear.edge) assert.ok(Math.abs(car.s - clear.s) >= 13.5, `clear of ${car.id}`);
  // an empty stretch is used as it is
  const empty = [...w.traffic.network.byId.values()].find(edge => edge.kind === 'lane' && !cars.some(car => car.edge === edge.id));
  assert.deepEqual(w.layer.clearPlace({ edge: empty.id, s: 18 }), { edge: empty.id, s: 18 });
  // no room: the car stands too near the start of its edge for a bus behind it
  assert.equal(w.layer.clearPlace({ edge: standing.edge, s: standing.s }, { gap: standing.s }), null);
  w.dispose();
});
