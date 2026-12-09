import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCity } from '../src/game/city/generate.js';
import { createPathBudget, createSimulationScheduler, createSpatialHash, simulationBand } from '../src/systems/scheduler/index.js';
import { canSpawnPerson, createSidewalkGraph } from '../src/systems/population/index.js';
import { TRAFFIC_QUALITY, canSpawnTraffic, createCarjack, createTrafficGraph, createTrafficSystem, gapAccepted,
  idmAcceleration, mobilLaneChange, projectArc, pursuitSteering, sampleArc, signalPhase, trafficPhysicsTier } from '../src/systems/traffic/index.js';
import { createWantedSystem } from '../src/systems/wanted/index.js';

const city = generateCity();

test('damaged civilian and police chassis brake until stopped, then leave traffic', () => {
  const scheduler = createSimulationScheduler();
  const controls = new Map(), removed = new Map();
  const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, random: randomSeed(),
    adapter: {
      detach(car, reason) { removed.set(car.id, reason); },
      control(car, input) { controls.set(car.id, input); },
    },
  });
  const lane = traffic.network.lanes[0];
  const cars = ['civilian', 'police'].map(role => traffic.spawn(lane.id, 12, { role, speed: 2 }));
  for (const car of cars) {
    car.physics = 'low';
    assert.equal(traffic.stopDamaged(car.id), true);
    assert.equal(controls.get(car.id).brake, 1);
    assert.equal(controls.get(car.id).throttle, 0);
    assert.equal(controls.get(car.id).handbrake, true);
  }
  const context = { active: true, observer: cars[0].pose };
  scheduler.tick(0, context);
  assert.ok(cars.every(car => traffic.get(car.id) === car));
  for (const car of cars) car.speed = 0.3;
  scheduler.tick(0.3, context);
  for (const car of cars) {
    assert.equal(traffic.get(car.id), undefined);
    assert.equal(removed.get(car.id), 'abandon');
  }
  traffic.dispose();
  scheduler.dispose();
});

function randomSeed(seed = 17) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

test('scheduler bounds work, gives overdue jobs a turn and sleeps with no due tasks', () => {
  let clock = 0;
  let active = true;
  const calls = [];
  const scheduler = createSimulationScheduler({ clock: () => clock, budgets: { MEDIUM: { ms: 1, paths: 2 } } });
  for (const id of ['a', 'b', 'c']) {
    scheduler.register(id, { rate: () => active ? 5 : 0, update(dt) { calls.push([id, dt]); clock += 2; } });
  }
  scheduler.tick(0, {});
  scheduler.tick(0.1, {});
  scheduler.tick(0.15, {});
  scheduler.tick(0.2, {});
  assert.deepEqual(calls, [['a', 0], ['b', 0], ['c', 0], ['a', 0.2]]);
  active = false;
  assert.equal(scheduler.tick(10, {}), 0);
  active = true;
  scheduler.tick(12, {});
  assert.deepEqual(calls.at(-1), ['a', 0]);
  assert.equal(simulationBand(19, false, [20, 45]), 'near');
  assert.equal(simulationBand(40, true, [20, 45]), 'visible');
  assert.equal(simulationBand(40, false, [20, 45]), 'far');
});

test('PathBudget deduplicates, prioritizes and cancels work', () => {
  const paths = createPathBudget();
  const values = [];
  assert.equal(paths.request('ordinary', () => 1, value => values.push(value)), true);
  assert.equal(paths.request('ordinary', () => 2, value => values.push(value)), false);
  paths.request('police', () => 3, value => values.push(value), 2);
  paths.request('cancelled', () => 0, value => values.push(value));
  assert.equal(paths.cancel('cancelled'), true);
  assert.equal(paths.drain(1), 1);
  assert.equal(paths.pending, 1);
  paths.drain(2);
  assert.deepEqual(values, [3, 1]);
});

test('shared hash queries radius across negative cell boundaries and tracks moves and removals', () => {
  const hash = createSpatialHash(10);
  hash.set('car', -1, 0, 'car');
  hash.set('person', 3, -4, 'person');
  hash.set('edge', 4, 4, 'edge');
  assert.deepEqual(hash.query(0, 0, 5).sort(), ['car', 'person']);
  assert.deepEqual(hash.query(0, 0, 5, item => item !== 'car'), ['person']);
  hash.set('car', -40, 4, 'car');
  assert.deepEqual(hash.query(-40, 4, 0), ['car']);
  assert.equal(hash.remove('car'), true);
  assert.equal(hash.size, 2);
  hash.clear();
  assert.equal(hash.size, 0);
});

test('lane graph derives parallel lanes, reusable arc lengths and A* routes that honor closures', () => {
  const graph = createTrafficGraph(city.laneGraph, { parallelSpacing: 2.65 });
  const start = graph.lanes.find(edge => edge.neighbors.length);
  const target = graph.lanes.at(-1);
  const path = graph.route(start.id, target.id);
  assert.equal(path[0], start.id);
  assert.equal(path.at(-1), target.id);
  for (let i = 1; i < path.length; i++) assert.ok(graph.byId.get(path[i - 1]).next.includes(path[i]));
  assert.deepEqual(graph.route(start.id, target.id), path);
  assert.equal(graph.stats().hits, 1);
  const edge = graph.byId.get(path[1]);
  const pose = sampleArc(edge, edge.length * 0.51);
  assert.ok(Math.abs(projectArc(edge, pose).s - edge.length * 0.51) < 1e-8);
  assert.equal(graph.setClosed(edge.id), true);
  assert.ok(!graph.route(start.id, target.id)?.includes(edge.id));
  assert.equal(graph.setClosed(target.id), true);
  assert.equal(graph.route(start.id, target.id), null);
  graph.setClosed(edge.id, false);
  graph.setClosed(target.id, false);
  assert.deepEqual(graph.route(start.id, target.id), path);
});

test('IDM brakes behind a stopped leader, MOBIL protects the follower, pursuit steers toward the target', () => {
  assert.ok(idmAcceleration(3, 9) > 0);
  assert.ok(idmAcceleration(10, 9) < 0);
  assert.ok(idmAcceleration(10, 12, 8, 0) < -3);
  assert.ok(idmAcceleration(0, 8, 6, 0) > 0);
  assert.equal(mobilLaneChange({ before: -2, after: 1, newFollowerAfter: -5 }), false);
  assert.equal(mobilLaneChange({ before: -2, after: 1, newFollowerAfter: -2 }), true);
  assert.equal(pursuitSteering({ x: 0, z: 0, yaw: 0 }, { x: 0, z: 6 }), 0);
  assert.ok(pursuitSteering({ x: 0, z: 0, yaw: 0 }, { x: 3, z: 6 }) > 0);
});

test('signal phases separate perpendicular through roads, protect left approaches and include an all-red walk phase', () => {
  const phases = new Set();
  for (let t = -10; t < 80; t += 0.05) {
    const phase = signalPhase(t);
    phases.add(phase.green);
    assert.ok(phase.remaining >= 0);
    if (phase.pedestrian) assert.equal(phase.green, null);
  }
  assert.deepEqual([...phases].sort(), [null, 'x', 'x:-1', 'x:1', 'z', 'z:-1', 'z:1'].sort());
  assert.equal(gapAccepted({ turn: 'left', occupied: false, approaching: 2 }), false);
  assert.equal(gapAccepted({ turn: 'right', occupied: false, stop: true, stoppedFor: 0.5 }), false);
  assert.equal(gapAccepted({ turn: 'right', occupied: false, stop: true, stoppedFor: 1, approaching: 3 }), true);
  assert.equal(gapAccepted({ turn: 'straight', occupied: true }), false);
});

test('spawn rings require clearance and a hidden position after bootstrap', () => {
  const candidate = { distance: 45, visible: false, gap: 12, inner: 28, outer: 60 };
  assert.equal(canSpawnTraffic(candidate), true);
  assert.equal(canSpawnTraffic({ ...candidate, gap: 5 }), false);
  assert.equal(canSpawnTraffic({ ...candidate, visible: true }), false);
  assert.equal(canSpawnTraffic({ ...candidate, visible: true, bootstrap: true }), true);
  assert.equal(canSpawnPerson(candidate), true);
  assert.equal(canSpawnPerson({ ...candidate, distance: 15 }), false);
  assert.equal(canSpawnPerson({ ...candidate, visible: true }), false);
  assert.equal(trafficPhysicsTier(60, null, 'HIGH'), 'medium');
  assert.equal(trafficPhysicsTier(80, 'low', 'MEDIUM'), 'low');
  assert.equal(trafficPhysicsTier(91, 'low', 'MEDIUM'), null);
  assert.equal(trafficPhysicsTier(100, 'low', 'MINIMAL', true), 'low');
});

test('sidewalk derives separate walk and crossing links from connected road approaches', () => {
  const graph = createSidewalkGraph(city.laneGraph, city.grid);
  assert.equal(graph.nodes.size, city.laneGraph.intersections.length * 4);
  const [x, y, z] = city.spawns.player.position;
  assert.ok(graph.nearest({ x, y, z }).gap < 1e-8);
  for (const edge of graph.edges) {
    assert.ok(edge.from.links.includes(edge));
    assert.ok(edge.to.links.some(link => link.to === edge.from && link.crossing === edge.crossing));
  }
  assert.ok(graph.edges.some(edge => edge.crossing === 'i:3:3'));
});

test('traffic keeps flowing through a populated city for 60 simulated seconds', () => {
  const scheduler = createSimulationScheduler({ clock: () => 0 });
  const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, random: randomSeed(), parallelSpacing: 2.65 });
  scheduler.setQuality('HIGH');
  traffic.setQuality('HIGH');
  const context = { active: true, observer: { x: 0, z: 5 } };
  scheduler.spatial.set('pedestrian', 12, 3, {
    kind: 'pedestrian', agent: { position: { x: 12, z: 3 } }, pose: { joints: {} },
  });
  const last = [];
  for (let i = 0; i <= 3600; i++) {
    scheduler.tick(i / 60, context);
    if (i % 600 === 0) last.push(traffic.stats().completed);
  }
  assert.ok(last.at(-1) >= 28, JSON.stringify(last));
  assert.ok(last.slice(2).every((count, i) => count > last[i + 1]), JSON.stringify(last));
  assert.ok(traffic.stats().active <= TRAFFIC_QUALITY.HIGH.cars);
  for (const car of traffic.cars) {
    assert.ok(Number.isFinite(car.pose.x) && Number.isFinite(car.pose.z));
    assert.ok(car.s >= 0 && car.speed >= 0);
  }
});

test('carjack brakes before opening, ejects once, and aborts when the car leaves reach', () => {
  const calls = [];
  const action = createCarjack(Object.fromEntries(['unlock', 'opened', 'eject', 'takeSeat', 'cancel']
    .map(name => [name, detail => calls.push([name, detail.id])])));
  assert.equal(action.begin({ id: 'moving', occupied: true, speed: 5 }), false);
  assert.equal(action.begin({ id: 'traffic', occupied: true, speed: 2 }), true);
  action.tick(0.25, { speed: 1 });
  assert.equal(action.state.phase, 'stopping');
  action.tick(0.25, { speed: 0.15 });
  assert.equal(action.state.phase, 'opening');
  action.tick(0.5, { speed: 0 });
  assert.deepEqual(calls, [['opened', 'traffic'], ['eject', 'traffic'], ['takeSeat', 'traffic']]);
  assert.equal(action.state, null);
  action.begin({ id: 'locked', locked: true, speed: 0 });
  action.tick(0.71, { speed: 0 });
  assert.equal(calls.length, 3);
  action.tick(0.02, { speed: 0 });
  assert.deepEqual(calls.at(-2), ['unlock', 'locked']);
  action.tick(0.1, { speed: 0, valid: false });
  assert.deepEqual(calls.at(-1), ['cancel', 'locked']);
});

test('B11 moving carjack: animated, unlocked, within the sprint limit; ready at once, no stop wait', () => {
  const calls = [];
  const action = createCarjack(Object.fromEntries(['unlock', 'opened', 'eject', 'takeSeat', 'cancel']
    .map(name => [name, detail => calls.push([name, detail.id])])));
  assert.equal(action.begin({ id: 'still', occupied: true, speed: 4, moving: true, animated: false, limit: 5 }), false, 'needs the animation');
  assert.equal(action.begin({ id: 'locked', locked: true, occupied: true, speed: 4, moving: true, animated: true, limit: 5 }), false, 'no break-in on the run');
  assert.equal(action.begin({ id: 'fast', occupied: true, speed: 6, moving: true, animated: true, limit: 5 }), false, 'too fast');
  assert.equal(action.begin({ id: 'rolling', occupied: true, speed: 4, moving: true, animated: true, limit: 5 }), true);
  assert.equal(action.ready, true);
  assert.equal(action.state.moving, true);
  action.tick(0.5, { speed: 4 });
  assert.equal(action.state.phase, 'opening', 'never waits for the car to stop');
  assert.equal(action.release(), true);
  assert.equal(action.seat(), true);
  assert.deepEqual(calls, [['eject', 'rolling'], ['takeSeat', 'rolling']]);
});

test('wanted requires a delayed valid witness, escalates to five stars and cools after losing sight', () => {
  const events = [];
  const wanted = createWantedSystem({ emit: name => events.push(name), quietSeconds: 4, coolRate: 28 });
  const position = { x: 1, y: 1, z: 3 };
  assert.equal(wanted.crime('gunshot', position), false);
  assert.equal(wanted.crime('gunshot', position, [{ id: 'civilian', delay: 2 }], 1), true);
  assert.equal(wanted.crime('gunshot', position, [{ id: 'duplicate' }], 1), false);
  wanted.tick(2, { position });
  assert.equal(wanted.stars, 0);
  wanted.tick(3, { position, validWitness: () => false });
  assert.equal(wanted.stars, 0);
  for (let i = 0; i < 4; i++) wanted.crime('policeAssault', position, [{ id: i, delay: 1 }], 3);
  wanted.tick(4, { position });
  assert.equal(wanted.stars, 5);
  wanted.tick(11, { position, units: [{ position }], visible: () => true });
  assert.equal(wanted.state, 'pursuit');
  wanted.tick(14, { position });
  assert.equal(wanted.state, 'search');
  for (let t = 15; t < 28; t++) wanted.tick(t, { position: { x: 200, z: 0 } });
  assert.equal(wanted.stars, 0);
  assert.equal(wanted.state, 'clear');
  assert.equal(events.filter(name => name === 'wanted:escaped').length, 1);
});

test('traffic profiles give long, gentle vehicles more room and a slower launch behind a stopped leader', () => {
  const truck = { length: 7.75, wheelbase: 4.2, maxSteer: 0.66, lookahead: 4.6, politeness: 0.6, paceScale: 0.9,
    idm: { timeGap: 1.6, minGap: 2.6, acceleration: 1.05, braking: 2.4, exponent: 4 } };
  function queue(modelId) {
    const scheduler = createSimulationScheduler({ clock: () => 0 });
    const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, random: randomSeed(),
      adapter: { profile: car => car.modelId === 'truck' ? truck : undefined } });
    const lane = traffic.network.lanes.filter(lane => lane.kind === 'lane').sort((a, b) => b.length - a.length)[0];
    const leader = traffic.spawn(lane.id, lane.length - 12, { role: 'roadblock' });
    const follower = traffic.spawn(lane.id, 4, { modelId, speed: 0 });
    const context = { active: true, observer: follower.pose };
    let launch = Infinity;
    for (let i = 0; i <= 1800; i++) {
      scheduler.tick(i / 60, context);
      if (follower.speed >= 2.5 && launch === Infinity) launch = i / 60;
    }
    const result = { gap: leader.s - follower.s, speed: follower.speed, launch, length: follower.length, pace: follower.pace };
    traffic.dispose();
    scheduler.dispose();
    return result;
  }
  const car = queue('car'), lorry = queue('truck');
  assert.equal(car.length, 4.65);
  assert.equal(lorry.length, 7.75);
  assert.ok(car.speed < 0.1 && lorry.speed < 0.1);
  // Centre-to-centre gaps include half of each body; the truck also keeps a larger standstill gap.
  assert.ok(lorry.gap - car.gap > (7.75 - 4.65) / 2 + 0.5, JSON.stringify({ car, lorry }));
  assert.ok(lorry.gap - (7.75 + 4.65) / 2 > 2.2, 'the truck does not nose into the leader');
  assert.ok(lorry.launch > car.launch * 1.6, JSON.stringify({ car: car.launch, truck: lorry.launch }));
  assert.ok(lorry.pace < car.pace);
});
