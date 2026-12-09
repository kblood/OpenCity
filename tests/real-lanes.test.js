import assert from 'node:assert/strict';
import test from 'node:test';
import { createRealLaneGraph } from '../src/game/city/real-graph.js';
import { REAL_SCALE, kerbToKerb, rightOfWay } from '../src/game/city/scale.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { createTrafficSystem } from '../src/systems/traffic/index.js';
import { createTrafficGraph } from '../src/systems/traffic/graph.js';
import { createSidewalkGraph } from '../src/systems/population/index.js';
import { kerbSlots, CAR_SIZE } from '../src/game/parking/city-slots.js';
import { STREET_PROFILES, analyseSection } from '../src/vendor/extensions/world-layout/index.js';
import { runRealTraffic } from '../tools/real-traffic-sim.mjs';

const city = createRealLaneGraph();
const { edges, intersections } = city.laneGraph;
const lanes = edges.filter(e => e.kind === 'lane');
const connectors = edges.filter(e => e.kind === 'connector');

test('R7-2: REAL_SCALE and the kit agree on every cross-section', () => {
  for (const [name, section] of Object.entries(REAL_SCALE.streets)) {
    assert.deepEqual(section.strips.map(s => [s.kind, s.width]), STREET_PROFILES[name].strips.map(s => [s.kind, s.width]), name);
    assert.equal(section.speed, STREET_PROFILES[name].speed, name);
    assert.equal(rightOfWay(section), analyseSection(name).row);
    assert.equal(kerbToKerb(section), analyseSection(name).kerbToKerb);
  }
});

test('R7-2: lanes per direction come from the cross-section, not a fixed one each way', () => {
  const perClass = new Map();
  for (const lane of lanes) {
    const key = `${lane.class}:${lane.link}:${lane.direction.join(',')}`;
    perClass.set(key, (perClass.get(key) ?? 0) + 1);
    assert.equal(lane.lanes, REAL_SCALE.streets[lane.class].lanesPerDirection, `${lane.id} lane count`);
    assert.equal(lane.speedLimit, REAL_SCALE.streets[lane.class].speed, `${lane.id} speed`);
  }
  const arterial = [...perClass].filter(([key]) => key.startsWith('arterial'));
  assert.ok(arterial.length && arterial.every(([, n]) => n === 2), 'two lanes each way on an arterial');
  const local = [...perClass].filter(([key]) => key.startsWith('local'));
  assert.ok(local.length && local.every(([, n]) => n === 1));
  const speeds = new Set(lanes.map(l => l.speedLimit));
  assert.deepEqual([...speeds].sort((a, b) => a - b), [11.2, 13.4, 17.9], 'speeds follow the class: downtown and local 11.2, collector 13.4, arterial 17.9');
  // lane centre lines sit where the strips put them, not at roadWidth / 4
  const eb = lanes.filter(l => l.class === 'arterial' && l.link === 'arterial.ew#0' && l.direction[0] > 0).sort((a, b) => a.laneIndex - b.laneIndex);
  assert.ok(Math.abs(eb[0].path[0].z - (4.9 / 2 + 3.35 / 2)) < 0.01 && Math.abs(eb[1].path[0].z - (4.9 / 2 + 3.35 * 1.5)) < 0.01);
});

test('R7-2: every junction has a control kind chosen by the classes that meet', () => {
  const kinds = { signal: 0, stop: 0, yield: 0 };
  for (const i of intersections) {
    assert.ok(i.mode in kinds, i.id);
    kinds[i.mode]++;
    const ranks = i.classes;
    if (i.arms >= 4 && ranks.includes('arterial') && ranks.filter(c => c !== 'local').length >= 2) assert.equal(i.mode, 'signal', `${i.id} ${ranks}`);
    if (i.arms === 1 || ranks.every(c => c === 'local')) assert.equal(i.mode, 'yield', i.id);
  }
  assert.ok(kinds.signal > 3 && kinds.stop > 3 && kinds.yield > 3, JSON.stringify(kinds));
  const traffic = createTrafficGraph(city.laneGraph, {});
  for (const i of intersections) assert.equal(traffic.intersections.get(i.id).mode, i.mode, 'the traffic graph keeps the kit mode, not the arm-count default');
});

test('R7-2: turn lanes: left from the inner lane, right from the outer, and lane choice happens in the junction', () => {
  assert.ok(connectors.length > 200);
  for (const c of connectors) {
    const from = lanes.find(l => l.to === c.from);
    if (c.turn === 'left' && !c.uTurn && from.lanes > 1) assert.equal(c.fromLane, 0, c.id);
    if (c.turn === 'right' && from.lanes > 1 && intersections.find(i => i.id === c.intersection).arms >= 4) assert.equal(c.fromLane, from.lanes - 1, c.id);
  }
  assert.ok(connectors.some(c => c.turn === 'straight' && c.laneShift === 1), 'through traffic may change one lane inside the junction');
  assert.ok(connectors.every(c => c.turn === 'straight' || c.path.length === 3));
});

test('R7-2: a route that must turn left is planned into the inner lane before the junction', () => {
  const traffic = createTrafficGraph(city.laneGraph, {});
  const byFrom = new Map(), byTo = new Map();
  for (const l of lanes) { byFrom.set(l.from, l); byTo.set(l.to, l); }
  let planned = 0;
  // For every left turn on a two-lane approach: start in the outer lane of the link before it and ask for the lane after the turn.
  for (const left of connectors.filter(c => c.turn === 'left' && !c.uTurn)) {
    const inner = byTo.get(left.from);
    if (inner.lanes < 2) continue;
    const outerBefore = lanes.find(l => l.lanes === inner.lanes && l.laneIndex === 1 && l.street === inner.street && l.direction[0] === inner.direction[0] &&
      l.direction[1] === inner.direction[1] && connectors.some(c => c.from === l.to && c.to === inner.from && c.turn === 'straight'));
    if (!outerBefore) continue;
    const goal = byFrom.get(left.to);
    const route = traffic.route(outerBefore.id, goal.id);
    assert.ok(route, `${outerBefore.id} reaches ${goal.id}`);
    const edges = route.map(id => traffic.byId.get(id));
    const turnAt = edges.findIndex(e => e.kind === 'connector' && e.turn === 'left' && e.intersection === left.intersection);
    assert.ok(turnAt > 0, 'the route takes the left turn');
    assert.equal(edges[turnAt].fromLane, 0, 'it leaves the inner lane');
    // the lane change happened in the junction before: the lane just before the turn is lane 0, and the connector into it shifts from lane 1
    assert.equal(edges[turnAt - 1].laneIndex, 0);
    assert.equal(edges[turnAt - 2].laneShift, 1, 'the shift is made inside the previous junction, not mid-block');
    planned++;
  }
  assert.ok(planned >= 2, `planned ${planned} left turns`);
});

test('R7-2: kerb parking runs come from the parking strips only', () => {
  const runs = city.parkingRuns;
  assert.ok(runs.length > 30);
  assert.ok(runs.every(r => r.class !== 'arterial' && r.class !== 'alley'), 'no kerb parking on arterials');
  const local = runs.filter(r => r.class === 'local'), downtown = runs.filter(r => r.class === 'downtown');
  assert.ok(local.length && downtown.length);
  const links = new Map();
  for (const r of local) links.set(r.link, (links.get(r.link) ?? 0) + 1);
  assert.ok([...links.values()].every(n => n === 1), 'one side of a local street');
  const dl = new Map();
  for (const r of downtown) dl.set(r.link, (dl.get(r.link) ?? 0) + 1);
  assert.ok([...dl.values()].every(n => n === 2), 'both sides of a downtown street');
  const slots = kerbSlots(city);
  assert.ok(slots.length > 100, `slots ${slots.length}`);
  assert.ok(new Set(slots.map(s => s.id)).size === slots.length);
  // every slot lies inside its parking strip, clear of the lane ends
  const nodes = new Map(city.laneGraph.nodes.map(n => [n.id, n]));
  for (const slot of slots.slice(0, 400)) {
    const lane = lanes.find(l => l.id === slot.lane);
    assert.ok(lane, slot.lane);
    const [x, , z] = slot.position;
    const a = nodes.get(lane.from), b = nodes.get(lane.to);
    const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
    const t = ((x - a.x) * dx + (z - a.z) * dz) / l2;
    assert.ok(t > -0.4 && t < 1.4, `${slot.id} sits along its lane`);
    const lateral = Math.abs((x - a.x) * dz - (z - a.z) * dx) / Math.sqrt(l2);
    const section = analyseSection(lane.class);
    const side = runs.find(r => slot.id.startsWith(`${r.id}#`)).side;
    const strip = section.strips.find(s => s.kind === 'parking' && s.side === side);
    const laneStrip = section.strips.find(s => s.kind === 'lane' && s.lane === lane.laneIndex && s.side === side);
    assert.ok(Math.abs(lateral - Math.abs(strip.mid - laneStrip.mid)) < 0.5, `${slot.id} lateral ${lateral}`);
    assert.deepEqual(slot.size, [...CAR_SIZE]);
  }
});

test('R7-2: the walker graph offset comes from the cross-section, with crossings at junctions and mid-block', () => {
  const graph = createSidewalkGraph(city.laneGraph, {});
  assert.ok(graph.nodes.size > 100 && graph.walks.length > 50);
  const mid = graph.edges.filter(e => e.crossing?.startsWith('mid:'));
  const junction = graph.edges.filter(e => e.crossing && !e.crossing.startsWith('mid:'));
  assert.ok(mid.length > 0 && junction.length > 20);
  // an arterial sidewalk centre sits 3.0 / 2 + 1.5 + 1.5 + 4.9... off the axis, a local one nearer: they differ by class
  const along = (street, side) => city.laneGraph.walk.edges.find(e => e.kind === 'sidewalk' && e.link.startsWith(street) && e.side === side);
  const arterial = along('arterial.ns#1', 'right'), local = along('suburb.u', 'right');
  assert.ok(arterial && local);
  const nodeOf = new Map(city.laneGraph.walk.nodes.map(n => [n.id, n]));
  const offsetOf = e => Math.abs(nodeOf.get(e.a).x);
  assert.ok(Math.abs(offsetOf(arterial) - (analyseSection('arterial').row / 2 - 1.5)) < 0.02, 'arterial sidewalk centre from its strips');
  // the nearest-sidewalk query and itineraries work as for the legacy graph
  const near = graph.nearest({ x: 5, z: 40 });
  assert.ok(near.gap < 20);
  for (const node of graph.nodes.values()) assert.ok(node.links.length >= 1, node.id);
});

test('R7-2: traffic on the real graph obeys the junction controls and holds the turn lane', () => {
  const report = runRealTraffic({ seconds: 240, seed: 23, city });
  assert.ok(report.entries.signal > 20 && report.entries.stop > 2, JSON.stringify(report.entries));
  assert.equal(report.redLight, 0, 'no car runs a red light');
  assert.equal(report.rolledStop, 0, 'every car stops at an all-way stop');
  assert.equal(report.turnLane.bad, 0, 'left turns leave the inner lane');
  assert.ok(report.lanesUsed['arterial:0/2'] > 0 && report.lanesUsed['arterial:1/2'] > 0, 'both arterial lanes carry traffic');
  assert.equal(report.stats.laneChanges, 0, 'no mid-block lane changes');
  assert.ok(report.stats.completed > 40);
});

test('R7-2: the spawn ring finds the long real-profile links on every tier', () => {
  for (const [tier, cars] of [['MINIMAL', 5], ['LOW', 9], ['MEDIUM', 15], ['HIGH', 22]]) {
    const scheduler = createSimulationScheduler();
    let seed = 5;
    const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, random: () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 });
    traffic.setQuality(tier);
    for (let t = 0; t < 12; t += 0.25) scheduler.tick(t, { active: true, observer: { x: -220, z: 4, y: 0 }, ambient: true, density: 1 });
    assert.ok(traffic.stats().active >= Math.ceil(cars / 2), `${tier}: ${traffic.stats().active} of ${cars} cars`);
    traffic.dispose();
  }
});

// R7-2 follow-up: a car held by an obstacle at the stop line must re-check its signal when the obstacle goes away. The player stood in
// the box (or in front of the line) during red; on release the cars behind crept in on red because the "committed on green" exemption
// refreshed itself while the car kept moving.
import { signalOffset, signalPhase } from '../src/systems/traffic/index.js';
test('R7-2: cars held by an obstacle at a signal re-check the light on release (no non-green entry)', () => {
  const origin = city.laneGraph.intersections.find(i => i.id === 'j:0:0');
  const offset = signalOffset(origin);
  const entries = [];
  for (const [holdAt, releaseAfter, seed] of Array.from({ length: 16 }, (_, i) => [i * 5.5, 3 + (i % 5), 3 + i * 8])) {
    const scheduler = createSimulationScheduler();
    let state = seed;
    const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, random: () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32 });
    traffic.setQuality('HIGH');
    const lanes = traffic.network.lanes.filter(l => l.to === 'j:0:0' || city.laneGraph.nodes.find(n => n.id === l.to)?.intersection === 'j:0:0');
    for (const lane of lanes) for (let k = 0; k < 3; k++) traffic.spawn(lane.id, Math.max(2, lane.length - 6 - 9 * k), { speed: 6 });
    const seen = new Map();
    const player = { kind: 'player', obstacle: true, pose: { x: 0, z: 0, yaw: 0 } };
    let held = false;
    for (let t = 0; t < 70; t += 0.1) {
      const time = holdAt + t;
      // the obstacle stands in the box from the start and leaves `releaseAfter` seconds after the signal turned red for the first time
      const hold = t < releaseAfter + 8;
      if (hold && !held) { scheduler.spatial.set('player', 0, 0, player); held = true; }
      if (!hold && held) { scheduler.spatial.remove('player'); held = false; }
      scheduler.tick(time, { active: true, observer: { x: -30, z: 4, y: 0 }, ambient: false, density: 1 });
      for (const car of traffic.cars) {
        const edge = traffic.network.byId.get(car.edge), before = seen.get(car.id);
        if (before === car.edge) continue;
        seen.set(car.id, car.edge);
        if (edge.kind !== 'connector' || edge.intersection !== 'j:0:0' || before === undefined) continue;
        const green = (at) => signalPhase(at, offset).green === edge.group;
        if (!green(time) && !green(time - 1)) entries.push({ seed, time: +time.toFixed(1), group: edge.group, green: signalPhase(time, offset).green, speed: +car.speed.toFixed(1) });
      }
    }
    traffic.dispose();
  }
  assert.deepEqual(entries, [], 'every junction entry is on green, or within a second of it ending');
});
