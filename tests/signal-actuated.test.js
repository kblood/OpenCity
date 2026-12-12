// SIG-1: actuated traffic signals in the real city: the game's side of the traffic-signals kit (stages per junction, detectors from the
// approach lanes), the traffic system's use of it (cars stop for it, pedestrians call it), determinism, save and load, the hold measure.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRealLaneGraph } from '../src/game/city/real-graph.js';
import { REAL_TRAFFIC_WEIGHTS } from '../src/game/city/scale.js';
import { createTrafficSystem, signalPhase, signalOffset, ACTUATED_TIMING, actuatedPlan } from '../src/systems/traffic/index.js';
import { createActuatedSignals } from '../src/systems/traffic/actuated.js';
import { createTrafficGraph, sampleArc } from '../src/systems/traffic/graph.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { runRealTraffic } from '../tools/real-traffic-sim.mjs';
import { holdTable, realGraph } from '../tools/signal-hold-sim.mjs';

const graph = createRealLaneGraph();
const rng = seed => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const network = createTrafficGraph(graph.laneGraph, { parallelSpacing: 0 });
const majorOf = intersection => {
  const axes = new Set(intersection.incoming.map(id => network.byId.get(id)).filter(edge => edge?.class === 'arterial').map(edge => edge.axis));
  return axes.size === 1 ? [...axes][0] : null;
};

/** A signalled junction with a through arterial and a side street, and the lanes that approach it. */
function mainAndSide() {
  const signals = createActuatedSignals({ network, majorOf });
  for (const intersection of signals.signalled) {
    const major = majorOf(intersection);
    if (!major) continue;
    const groups = signals.info.get(intersection.id).groups;
    if (!groups.has('x') || !groups.has('z')) continue;
    const lanes = [...signals.info.get(intersection.id).lanes];
    const through = group => lanes.find(lane => lane.next.some(id => network.byId.get(id)?.group === group));
    const side = through(major === 'x' ? 'z' : 'x'), main = through(major);
    if (side && main) return { signals, intersection, major, side, main };
  }
  throw new Error('no junction with a main street and a side street');
}

const carOn = (lane, toEnd, speed = 0, group = lane.group) => {
  const turn = lane.next.find(id => network.byId.get(id).group === group) ?? lane.next[0];
  return { id: `t${lane.id}${toEnd}`, kind: 'traffic', edge: lane.id, s: lane.length - toEnd, speed, route: [lane.id, turn], role: 'civilian' };
};
const approach = (...cars) => new Map(cars.map(car => [car.edge, [car]]));

test('SIG-1: a real junction gets a stage per movement group, the arterial on recall and the plan resting on it', () => {
  const { signals, intersection, major } = mainAndSide();
  const plan = signals.controllerOf(intersection).plan;
  const stage = id => plan.stages.find(item => item.id === id);
  assert.equal(plan.rest, major);
  assert.equal(stage(major).recall, true);
  assert.equal(stage(major === 'x' ? 'z' : 'x').recall, false);
  assert.equal(stage(major).min, ACTUATED_TIMING.main.min);
  assert.ok(plan.stages.filter(item => item.id.includes(':')).every(item => !item.recall && item.gap === ACTUATED_TIMING.left.gap), 'lefts are on call');
  assert.ok(plan.pedestrian, 'a pedestrian interval exists');
  const even = actuatedPlan(new Set(['x', 'z']), null);
  assert.equal(even.rest, 'last');
  assert.ok(even.stages.every(item => !item.recall));
});

test('SIG-1: the arterial rests green with nobody waiting; a car on the side street is served within a few seconds, never longer than its maximum', () => {
  const { signals, intersection, major, side, main } = mainAndSide();
  const sideGroup = major === 'x' ? 'z' : 'x';
  const log = [];
  for (let step = 0; step <= 200 * 10; step++) {
    const now = step / 10;
    // a car queues on the side street from 30 s to 62 s; a stream of arterial cars from 100 s on
    const cars = now >= 30 && now < 62 ? approach(carOn(side, 5, 0, sideGroup)) : now >= 100 ? approach(carOn(main, 20, 10, major)) : new Map();
    signals.update(now, intersection, 1e9, cars);
    const { green } = signals.phase(intersection, now);
    if (!log.length || log.at(-1)[1] !== green) log.push([now, green]);
  }
  assert.equal(log[0][1], major, 'starts on the arterial');
  const served = log.find(([time, green]) => time > 30 && green === sideGroup);
  assert.ok(served && served[0] - 30 < 8, `side street served ${served && served[0] - 30} s after the call`);
  const end = log.find(([time, green]) => time > served[0] && green !== sideGroup);
  assert.ok(end[0] - served[0] >= ACTUATED_TIMING.side.min - 0.11, 'minimum green');
  assert.ok(end[0] - served[0] <= ACTUATED_TIMING.side.max + 0.11, 'maximum green');
  const back = log.find(([time, green]) => time > end[0] && green === major);
  assert.ok(back[0] - end[0] < 3, 'recall: the arterial comes straight back');
  const grounded = log.filter(([time]) => time > 62 && time < 100);
  assert.ok(grounded.at(-1)[1] === major, 'and rests there');
  assert.ok(log.filter(([time]) => time >= 100).length <= 1 || log.filter(([time, green]) => time >= 100 && green === sideGroup).length === 0, 'an arterial stream with no side call is never interrupted');
});

test('SIG-1: an arterial car in the extension zone holds the green against a waiting side street until the maximum', () => {
  const { signals, intersection, major, side, main } = mainAndSide();
  const sideGroup = major === 'x' ? 'z' : 'x';
  let firstSide = null;
  for (let step = 0; step <= 120 * 10; step++) {
    const now = step / 10;
    const cars = approach(carOn(side, 4, 0, sideGroup), carOn(main, 25, 11, major));
    signals.update(now, intersection, 1e9, cars);
    const { green } = signals.phase(intersection, now);
    if (green === sideGroup && firstSide === null) firstSide = now;
  }
  assert.ok(firstSide !== null, 'the side street is served in the end');
  assert.ok(firstSide >= ACTUATED_TIMING.main.max - 1, `the arterial held ${firstSide} s against a minimum of ${ACTUATED_TIMING.main.max} after the call`);
  assert.ok(firstSide <= ACTUATED_TIMING.main.max + 6, `and no longer than its maximum plus clearance (${firstSide})`);
});

test('SIG-1: a pedestrian call is served with an exclusive interval, rate-limited, and does not need a vehicle call', () => {
  const { signals, intersection } = mainAndSide();
  const walks = [];
  let was = false;
  for (let step = 0; step <= 200 * 10; step++) {
    const now = step / 10;
    if (now >= 5) signals.callPedestrian(intersection.id);
    signals.update(now, intersection, 1e9, new Map());
    const { pedestrian, green } = signals.phase(intersection, now);
    if (pedestrian && !was) walks.push(now);
    was = pedestrian;
    if (pedestrian) assert.equal(green, null, 'cars are red during the pedestrian interval');
  }
  assert.ok(walks.length >= 4 && walks.length <= 8, `${walks.length} pedestrian intervals in 200 s of constant calls`);
  for (let i = 1; i < walks.length; i++) assert.ok(walks[i] - walks[i - 1] >= 26 - 0.11, 'no more often than the lockout');
});

test('SIG-1: deterministic, and save and load continue exactly', () => {
  const play = (from, to, signals, intersection, side, main) => {
    const mg = majorOf(intersection), sg = mg === 'x' ? 'z' : 'x';
    const out = [];
    for (let step = from * 10; step <= to * 10; step++) {
      const now = step / 10;
      const cars = Math.floor(now / 23) % 2 ? approach(carOn(side, 6, 0, sg), carOn(main, 15, 8, mg)) : approach(carOn(main, 12, 9, mg));
      signals.update(now, intersection, 1e9, cars);
      if (now > 60 && now % 17 < 0.1) signals.callPedestrian(intersection.id);
      const phase = signals.phase(intersection, now);
      out.push(`${phase.green}|${phase.pedestrian}|${phase.interval}`);
    }
    return out;
  };
  const a = mainAndSide(), b = mainAndSide();
  const runA = play(0, 300, a.signals, a.intersection, a.side, a.main), runB = play(0, 300, b.signals, b.intersection, b.side, b.main);
  assert.deepEqual(runA, runB, 'same inputs, same phases');
  assert.ok(new Set(runA).size > 4, 'the run is not trivial');
  // save at 120 s, load into a fresh set of controllers, play on
  const c = mainAndSide(), d = mainAndSide();
  play(0, 120, c.signals, c.intersection, c.side, c.main);
  const saved = JSON.parse(JSON.stringify(c.signals.snapshot()));
  d.signals.restore(saved);
  assert.deepEqual(d.signals.snapshot(), c.signals.snapshot());
  assert.deepEqual(play(120.1, 300, d.signals, d.intersection, d.side, d.main), play(120.1, 300, c.signals, c.intersection, c.side, c.main));
});

function trafficRun({ control = 'actuated', seconds = 120, seed = 3, observer = { x: 150, z: 150, y: 0 }, quality = 'HIGH', hook } = {}) {
  const scheduler = createSimulationScheduler({ clock: () => 0 });
  const traffic = createTrafficSystem({ graph: graph.laneGraph, scheduler, random: rng(seed), parallelSpacing: 0, groupedJunctions: true, classWeights: REAL_TRAFFIC_WEIGHTS,
    signalControl: control, adapter: { visible: pose => Math.hypot(pose.x - observer.x, pose.z - observer.z) < 60 } });
  traffic.setQuality(quality);
  const ids = [...traffic.network.intersections.values()].filter(item => item.mode === 'signal' && Math.hypot(item.x - observer.x, item.z - observer.z) < 150).map(item => item.id);
  const rows = [];
  for (let step = 0; step <= seconds * 20; step++) {
    const now = step / 20;
    scheduler.tick(now, { active: true, observer, ambient: true, density: 1 });
    hook?.(traffic, now);
    if (step % 10 === 0) rows.push(ids.map(id => traffic.phase(id).green).join(','));
  }
  return { traffic, scheduler, ids, rows };
}

test('SIG-1: in a running city the same seed gives the same phases at every junction, and signals follow demand rather than a clock', () => {
  const a = trafficRun(), b = trafficRun();
  assert.deepEqual(a.rows, b.rows);
  const c = trafficRun({ seed: 4 });
  assert.notDeepEqual(a.rows, c.rows, 'another seed, other demand, other phases');
  const fixed = trafficRun({ control: 'fixed' });
  assert.notDeepEqual(a.rows, fixed.rows);
  const changes = ids => ids.map((_, i) => { let n = 0; for (let r = 1; r < a.rows.length; r++) if (a.rows[r].split(',')[i] !== a.rows[r - 1].split(',')[i]) n++; return n; });
  assert.ok(changes(a.ids).some(n => n > 3), 'junctions cycle');
  for (const run of [a, b, c, fixed]) { run.traffic.dispose(); run.scheduler.dispose(); }
});

test('SIG-1: the traffic system saves and loads its signals as JSON, and the legacy world keeps its fixed plan', () => {
  const run = trafficRun({ seconds: 90 });
  const { traffic, ids } = run;
  const saved = JSON.parse(JSON.stringify(traffic.signalState()));
  assert.equal(saved.v, 1);
  assert.ok(Object.keys(saved.controllers).length >= ids.length);
  const before = ids.map(id => traffic.phase(id));
  traffic.restoreSignals(saved);
  assert.deepEqual(ids.map(id => traffic.phase(id)), before);
  assert.deepEqual(JSON.parse(JSON.stringify(traffic.signalState())), saved);
  run.traffic.dispose(); run.scheduler.dispose();

  const legacy = createSimulationScheduler({ clock: () => 0 });
  const lane = createTrafficSystem({ graph: graph.laneGraph, scheduler: legacy, parallelSpacing: 0, random: rng(1) });
  assert.equal(lane.actuated, false);
  assert.equal(lane.signalState(), null);
  const signalled = [...lane.network.intersections.values()].find(item => item.mode === 'signal');
  assert.deepEqual(lane.phase(signalled.id), signalPhase(0, signalOffset(signalled)));
  lane.dispose(); legacy.dispose();
});

test('SIG-1: nobody runs a red against an actuated signal, in any district, and no car is stuck', () => {
  for (const [name, observer, seed] of [['downtown', { x: 150, z: 150 }, 3], ['arterial', { x: 0, z: 0 }, 5], ['corridor', { x: -60, z: -160 }, 6], ['midrise', { x: -200, z: 150 }, 8]]) {
    const report = runRealTraffic({ seconds: 300, seed, observer, city: graph });
    assert.equal(report.redLight, 0, `${name}: red-light entries`);
    assert.equal(report.rolledStop, 0, `${name}: rolled stops`);
    assert.ok(report.stats.completed > 20, `${name}: ${report.stats.completed} crossings`);
  }
});

test('SIG-1: probes agree with the signal: sinceGreen is 0 while a group has green and counts up after it ends', () => {
  const seen = { zero: 0, positive: 0 };
  const run = trafficRun({ seconds: 80, hook(traffic, now) {
    if (Math.round(now * 20) % 20) return;
    for (const intersection of traffic.network.intersections.values()) {
      if (intersection.mode !== 'signal') continue;
      const { green } = traffic.phase(intersection.id);
      if (!green) continue;
      assert.equal(traffic.sinceGreen(intersection.id, green), 0);
      seen.zero++;
      const other = green[0] === 'x' ? 'z' : 'x';
      const since = traffic.sinceGreen(intersection.id, other);
      if (since !== null) { assert.ok(since > 0); seen.positive++; }
    }
  } });
  assert.ok(seen.zero > 50 && seen.positive > 10, JSON.stringify(seen));
  run.traffic.dispose(); run.scheduler.dispose();
});

test('SIG-1: the downtown hold measure falls with actuated signals and grouped stop junctions', () => {
  const city = realGraph();
  const table = control => holdTable({ control, district: 'downtown', seconds: 45, seeds: 8, lanes: 1, warm: 10, quality: 'HIGH', graph: city });
  const fixed = table('fixed'), actuated = table('actuated');
  assert.ok(fixed.mean > 0.2, `fixed-time baseline ${fixed.mean}`);
  assert.ok(actuated.mean <= 0.2, `actuated hold ${actuated.mean}`);
  assert.ok(actuated.mean < fixed.mean * 0.8, `${actuated.mean} against ${fixed.mean}`);
});

test('SIG-1: taking a car clears the whole stopped queue ahead of it, not only the first 15 m, and keeps fresh spawns off the road ahead', () => {
  const scheduler = createSimulationScheduler({ clock: () => 0 });
  const traffic = createTrafficSystem({ graph: graph.laneGraph, scheduler, parallelSpacing: 0, groupedJunctions: true, random: rng(2) });
  const lane = traffic.network.lanes.find(item => item.length > 150 && item.class === 'arterial');
  const queue = [30, 38, 46, 54, 62].map(s => traffic.spawn(lane.id, s, { speed: 0 }));
  const apart = traffic.spawn(lane.id, 140, { speed: 0 }), moving = traffic.spawn(lane.id, 100, { speed: 9 });
  const yaw = queue[0].pose.yaw;
  const behind = { x: queue[0].pose.x - Math.sin(yaw) * 8, z: queue[0].pose.z - Math.cos(yaw) * 8 };
  const cleared = traffic.clearAhead(behind, yaw);
  assert.equal(cleared, 5, 'the queue, 8 m apart car to car, goes (the first is 8 m ahead, the last 40 m)');
  assert.ok(queue.every(car => !traffic.get(car.id)));
  assert.ok(traffic.get(apart.id) && traffic.get(moving.id), 'a car beyond the queue and a moving car stay');
  traffic.dispose(); scheduler.dispose();

  // fresh spawns: with the road ahead kept clear, none appear on a lane running the player's way within 150 m for 20 s
  const ahead = (clear, seed) => {
    const sched = createSimulationScheduler({ clock: () => 0 });
    const observer = { x: 0, z: -120, y: 0 };
    const system = createTrafficSystem({ graph: graph.laneGraph, scheduler: sched, parallelSpacing: 0, groupedJunctions: true, classWeights: REAL_TRAFFIC_WEIGHTS, random: rng(seed),
      adapter: { visible: pose => Math.hypot(pose.x - observer.x, pose.z - observer.z) < 60 } });
    system.setQuality('HIGH');
    let found = 0;
    const seen = new Set();
    for (let step = 0; step <= 60 * 20; step++) {
      const now = step / 20;
      if (step === 5 * 20) {
        for (const car of [...system.cars]) system.remove(car.id);
        if (clear) system.clearAhead(observer, 0);
      }
      sched.tick(now, { active: true, observer, ambient: true, density: 1 });
      if (now < 5) { for (const car of system.cars) seen.add(car.id); continue; }
      if (now > 30) break;
      for (const car of system.cars) {
        if (seen.has(car.id)) continue;
        seen.add(car.id);
        const dx = car.pose.x - observer.x, dz = car.pose.z - observer.z;
        const heading = Math.cos(car.pose.yaw);
        if (dz > -6 && dz < 150 && Math.abs(dx) < 30 && heading > 0.6) found++;
      }
    }
    system.dispose(); sched.dispose();
    return found;
  };
  let free = 0, kept = 0;
  for (const seed of [9, 10, 11, 12, 13, 14]) { free += ahead(false, seed); kept += ahead(true, seed); }
  assert.ok(free > 0, `without it cars do appear ahead (${free})`);
  assert.equal(kept, 0, `none appear ahead after clearAhead (${kept})`);
});

test('SIG-1: the car the player drives is read by the detector from its pose: a call on the side street, an extension on the arterial', () => {
  const { signals, intersection, major, side, main } = mainAndSide();
  const sideGroup = major === 'x' ? 'z' : 'x';
  const at = (lane, toEnd) => { const point = sampleArc(lane, lane.length - toEnd); return { x: point.x, z: point.z }; };
  const heading = lane => { const point = sampleArc(lane, lane.length - 5); return { x: Math.sin(point.yaw), z: Math.cos(point.yaw) }; };
  // stopped on the side street 6 m from the line, from 20 s: served, though no ambient car is there
  const served = [];
  for (let step = 0; step <= 40 * 10; step++) {
    const now = step / 10;
    const driver = now >= 20 ? { ...at(side, 6), speed: 0, heading: null } : null;
    signals.update(now, intersection, 1e9, new Map(), driver);
    served.push([now, signals.phase(intersection, now).green]);
  }
  const first = served.find(([time, green]) => time > 20 && green === sideGroup);
  assert.ok(first && first[0] - 20 < 8, `a stopped player on the side street is served ${first && first[0] - 20} s after arriving`);
  // a moving player on the arterial holds the green against a waiting side street (until the maximum)
  const other = mainAndSide().signals;
  const log = [];
  for (let step = 0; step <= 60 * 10; step++) {
    const now = step / 10;
    const cars = now >= 5 ? approach(carOn(side, 5, 0, sideGroup)) : new Map();
    const driver = { ...at(main, 25), speed: 10, heading: heading(main) };
    other.update(now, intersection, 1e9, cars, driver);
    log.push([now, other.phase(intersection, now).green]);
  }
  const sideGreen = log.find(([time, green]) => time > 5 && green === sideGroup);
  assert.ok(!sideGreen || sideGreen[0] >= 5 + ACTUATED_TIMING.main.min, 'the driver in the extension zone holds the arterial green at least to its minimum');
  // a player driving the other way on the lane is not a call
  const wrong = mainAndSide().signals;
  let called = false;
  for (let step = 0; step <= 30 * 10; step++) {
    const now = step / 10;
    const back = heading(side);
    wrong.update(now, intersection, 1e9, new Map(), { ...at(side, 6), speed: 8, heading: { x: -back.x, z: -back.z } });
    if (now > 3 && wrong.phase(intersection, now).green === sideGroup) called = true;
  }
  assert.ok(!called, 'a driver heading away from the line is no call');
});

test('an all-way stop does not wait for a car queued behind the head of its lane (the jam that held a downtown stop junction for minutes)', () => {
  // HIGH, seed 1, observer 85 m from the stop junction j:303.198:505.7: a car queued behind another had stamped its wait first, was named the
  // first waiting and could not move, so no car of that junction was ever let go.
  const city = realGraph();
  const scheduler = createSimulationScheduler({ clock: () => 0 });
  const observer = { x: 301, z: 420, y: 0 };
  const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, random: rng(1), parallelSpacing: 0, groupedJunctions: true, classWeights: REAL_TRAFFIC_WEIGHTS,
    adapter: { visible: pose => Math.hypot(pose.x - observer.x, pose.z - observer.z) < 60 } });
  traffic.setQuality('HIGH');
  const still = new Map();
  let longest = 0;
  for (let step = 0; step <= 200 * 20; step++) {
    const now = step / 20;
    scheduler.tick(now, { active: true, observer, ambient: true, density: 1 });
    if (step % 20) continue;
    for (const car of traffic.cars) {
      if (car.speed >= 0.3) { still.delete(car.id); continue; }
      const since = still.get(car.id) ?? now;
      still.set(car.id, since);
      longest = Math.max(longest, now - since);
    }
  }
  traffic.dispose(); scheduler.dispose();
  assert.ok(longest < 60, `no car stands still for a minute at a stop junction (longest ${longest.toFixed(0)} s)`);
});

test('a junction beyond the observer range still runs while a car waits at it (a bus the transit layer keeps 260 m out must get its green)', () => {
  const { signals, intersection, major, side } = mainAndSide();
  const sideGroup = major === 'x' ? 'z' : 'x', far = { x: intersection.x + 5000, z: intersection.z };
  const served = (waiting) => {
    const fresh = createActuatedSignals({ network, majorOf });
    let green = null;
    for (let step = 0; step <= 60 * 10; step++) {
      fresh.update(step / 10, far, 190, waiting ? approach(carOn(side, 5, 0, sideGroup)) : new Map());
      green = fresh.phase(intersection, step / 10).green;
      if (green === sideGroup) return true;
    }
    return false;
  };
  assert.equal(served(true), true, 'the waiting car is served although the observer is far away');
  assert.equal(served(false), false, 'an empty far junction just rests on the arterial');
  assert.ok(signals);
});
