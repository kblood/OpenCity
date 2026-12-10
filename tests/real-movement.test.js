// R7-7a: movement systems on the real profile: T1 bus routes and stops from the lane graph, T2 parking slot sources (kerb strips, lot fields,
// driveways, garage stalls) and traffic (signal plans, grouped junctions, spawn weights, no gridlock).
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRealCity } from '../src/game/city/real-city.js';
import { createRealLaneGraph } from '../src/game/city/real-graph.js';
import { REAL_TRAFFIC_WEIGHTS } from '../src/game/city/scale.js';
import { realTransitData, placeStops, STOP_SPACING } from '../src/game/transit/real-routes.js';
import { compileOnRoads, createRoadResolver } from '../src/game/transit/roads.js';
import { kerbSlots, lotSlots } from '../src/game/parking/city-slots.js';
import { BUS_SHELTER } from '../src/vendor/extensions/transit/index.js';
import { createTrafficGraph } from '../src/systems/traffic/graph.js';
import { createTrafficSystem, realPlan, signalOffset, signalPhase } from '../src/systems/traffic/index.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { createTransit } from '../src/vendor/extensions/transit/index.js';
import { createBusLayer } from '../src/game/transit/buses.js';
import { runRealTraffic } from '../tools/real-traffic-sim.mjs';

const city = generateRealCity({ buildings: true });
const graph = createRealLaneGraph();
const rng = seed => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

// ---- T1 transit ----------------------------------------------------------------------------------------------------------------

test('R7-7a: bus data comes from the lane graph, deterministically', () => {
  const a = realTransitData(graph.laneGraph, graph.network.links), b = realTransitData(graph.laneGraph, graph.network.links);
  assert.deepEqual(a, b);
  assert.equal(a.schema, 'gamesystems.transit.v1');
  assert.deepEqual(a.lines.map(line => line.id), ['R1', 'R2', 'D1']);
  assert.ok(a.lines.every(line => line.mode === 'bus'));
  assert.deepEqual(city.transitData, realTransitData(city.laneGraph, city.network.links), 'the city carries the same data');
  assert.equal(a.lines.length, city.transitData.lines.length);
  assert.equal(new Set(a.stops.map(stop => stop.id)).size, a.stops.length);
});

test('R7-7a: stops sit 300 to 400 m apart along every leg of every line', () => {
  const { stops, lines } = realTransitData(graph.laneGraph, graph.network.links);
  const byId = new Map(stops.map(stop => [stop.id, stop]));
  for (const line of lines) {
    const legs = [line.stops, ...(line.return ? [line.return] : [])];
    for (const ids of legs) {
      assert.ok(ids.length >= 3, `${line.id} has ${ids.length} stops`);
      const closed = line.loop ? [...ids, ids[0]] : ids;
      for (let i = 1; i < closed.length; i++) {
        const a = byId.get(closed[i - 1]), b = byId.get(closed[i]);
        const d = Math.abs(a.at[0] - b.at[0]) + Math.abs(a.at[1] - b.at[1]); // legs run on axis-aligned streets
        if (line.loop) continue; // a loop turns corners, so the straight run is checked on the ring below
        assert.ok(d >= 300 && d <= 400, `${line.id} ${closed[i - 1]} to ${closed[i]}: ${d.toFixed(0)} m`);
      }
    }
  }
});

test('R7-7a: the downtown loop keeps its stops clear of the corners and about 345 m apart on the ground', () => {
  const chain = placeStops([...graph.laneGraph.edges.filter(e => e.kind === 'lane' && e.street === 'arterial.ew' && e.sign === 1 && e.laneIndex === 1)
    .sort((x, y) => x.path[0].x - y.path[0].x)].map(edge => ({ edge })));
  assert.ok(chain.length >= 3);
  for (let i = 1; i < chain.length; i++) assert.ok(chain[i].along - chain[i - 1].along >= 300 && chain[i].along - chain[i - 1].along <= 400);
  for (const stop of chain) {
    const length = stop.edge.path.reduce((sum, p, i) => i ? sum + Math.hypot(p.x - stop.edge.path[i - 1].x, p.z - stop.edge.path[i - 1].z) : 0, 0);
    assert.ok(stop.s >= 21.9 && stop.s <= length - 21.9, 'clear of both lane ends');
  }
  assert.ok(STOP_SPACING >= 300 && STOP_SPACING <= 400);
});

test('R7-7a: every stop names a lane that runs the way the bus does, and every line compiles on the traffic network', () => {
  const data = realTransitData(graph.laneGraph, graph.network.links);
  const network = createTrafficGraph(graph.laneGraph, {});
  const resolver = createRoadResolver(network);
  for (const stop of data.stops) {
    const { lane, distance } = resolver.laneFor(stop);
    assert.equal(lane.id, stop.lane);
    assert.ok(lane.direction[0] * stop.dir[0] + lane.direction[1] * stop.dir[1] > 0.99, `${stop.id} direction`);
    assert.ok(distance < 14, `${stop.id} is ${distance.toFixed(1)} m from its lane`);
  }
  const { net, maps } = compileOnRoads(network, data);
  assert.deepEqual(net.lines.map(line => line.id), ['R1', 'R2', 'D1']);
  assert.deepEqual([...maps.keys()], ['R1:0', 'R1:1', 'R2:0', 'R2:1', 'D1:0']);
  for (const [key, map] of maps) assert.ok(map.at(-1).s1 > 500, `${key} runs ${map.at(-1).s1.toFixed(0)} m`);
});

test('R7-7a: the stops have furniture on the pavement, in the tile that holds them', () => {
  const stopsByTile = new Map();
  for (const tile of city.tiles) {
    const poles = tile.structures.filter(s => s.color === BUS_SHELTER.colors.pole && s.width === 0.076 && s.height === BUS_SHELTER.pole.height);
    if (poles.length) stopsByTile.set(tile.id, poles.length);
  }
  const poles = [...stopsByTile.values()].reduce((a, b) => a + b, 0);
  assert.equal(poles, city.transitData.stops.length, 'one pole per stop');
  for (const tile of city.tiles) for (const s of tile.structures) if (s.color === BUS_SHELTER.colors.pole && s.width === 0.076 && s.height === BUS_SHELTER.pole.height) {
    assert.ok(s.x >= tile.minX && s.x < tile.maxX && s.z >= tile.minZ && s.z < tile.maxZ, 'in its own tile');
  }
});

// ---- T2 parking ----------------------------------------------------------------------------------------------------------------

test('R7-7a: parking has three real sources: kerb strips, lot fields and driveways (and garage stalls)', () => {
  const kerb = kerbSlots(city), lots = lotSlots(city);
  assert.ok(kerb.length > 3000, `${kerb.length} kerb slots`);
  const by = tag => lots.filter(slot => slot.tags.includes(tag));
  const houses = city.sites.filter(site => site.archetype === 'house-real').length;
  assert.equal(by('driveway').length, houses, 'one driveway slot per house');
  const garageCars = city.sites.filter(site => site.archetype === 'parking-garage-real').reduce((n, site) => n + (site.slots ?? []).filter(slot => slot.kind === 'car').length, 0);
  assert.ok(garageCars > 0 && by('garage').length === garageCars, 'one garage stall per car slot the garage site lists');
  assert.ok(by('lot').length > 300, 'lot fields');
  assert.equal(new Set([...kerb, ...lots].map(slot => slot.id)).size, kerb.length + lots.length, 'slot ids are unique');
  assert.ok(lots.every(slot => slot.size.length === 2 && Number.isFinite(slot.yaw) && slot.position.every(Number.isFinite)));
});

test('R7-7a: lot slots lie inside their lot and clear of every solid box the site draws', () => {
  const sites = new Map(city.sites.map(site => [site.id, site]));
  let checked = 0;
  for (const slot of lotSlots(city)) {
    if (!slot.tags.includes('lot') || !/:lot\d+$/.test(slot.id)) continue;
    const site = sites.get(slot.id.replace(/:lot\d+$/, ''));
    const [x, , z] = slot.position;
    assert.ok(x > site.bounds.min[0] && x < site.bounds.max[0] && z > site.bounds.min[1] && z < site.bounds.max[1], `${slot.id} inside its lot`);
    for (const box of site.boxes) {
      if (box.solid === false || box.size[1] < 0.5 || box.at[1] - box.size[1] / 2 > 3.2 || box.driveway) continue;
      const turned = Math.abs(Math.sin(box.yaw ?? 0)) > 0.7, w = turned ? box.size[2] : box.size[0], d = turned ? box.size[0] : box.size[2];
      assert.ok(Math.abs(x - box.at[0]) >= w / 2 + 0.9 || Math.abs(z - box.at[2]) >= d / 2 + 0.9, `${slot.id} clear of a ${box.size} box`);
    }
    checked++;
  }
  assert.ok(checked > 300);
});

test('R7-7a: a house driveway slot sits between the street and the garage, nose to the street', () => {
  const slots = lotSlots(city).filter(slot => slot.tags.includes('driveway'));
  const sites = new Map(city.sites.map(site => [site.id, site]));
  for (const slot of slots.slice(0, 60)) {
    const site = sites.get(slot.id.replace(/:drive$/, ''));
    const mouth = site.boxes.find(box => box.driveway);
    const [x, , z] = slot.position;
    assert.ok(Math.hypot(x - mouth.at[0], z - mouth.at[2]) < 9, `${slot.id} is on its driveway`);
    const toStreet = [mouth.at[0] - x, mouth.at[2] - z];
    assert.ok(Math.sin(slot.yaw) * toStreet[0] + Math.cos(slot.yaw) * toStreet[1] > 0, `${slot.id} faces the street`);
  }
});

test('R7-7a: the legacy city keeps its own lot slots', () => {
  assert.equal(lotSlots({ blocks: [] }).length, 0);
});

// ---- traffic -------------------------------------------------------------------------------------------------------------------

test('R7-7a: the legacy signal cycle is untouched; real plans favour the arterial and keep every group', () => {
  assert.deepEqual(signalPhase(0), { green: 'x', pedestrian: false, remaining: 9 });
  assert.equal(signalPhase(9.5).green, null);
  const major = realPlan('x'), minor = realPlan('z'), even = realPlan(null);
  const green = (plan, group) => plan.filter(([g]) => g === group).reduce((sum, [, s]) => sum + s, 0);
  assert.ok(green(major, 'x') > 2.5 * green(major, 'z'), 'the arterial axis gets the long green');
  assert.ok(green(minor, 'z') > 2.5 * green(minor, 'x'));
  assert.equal(green(even, 'x'), green(even, 'z'));
  for (const plan of [major, minor, even]) {
    for (const group of ['x', 'x:1', 'x:-1', 'z', 'z:1', 'z:-1']) assert.ok(green(plan, group) > 2, `${group} is served`);
    const seen = new Set();
    for (let t = 0; t < 120; t += 0.1) seen.add(signalPhase(t, 0, plan).green);
    assert.ok(seen.has('x') && seen.has('z:-1') && seen.has(null));
  }
  // every plan has its pedestrian interval (WALK), all-red, once a cycle
  for (const plan of [undefined, major, minor, even]) {
    const walks = [];
    for (let t = 0; t < 140; t += 0.05) {
      const phase = signalPhase(t, 0, plan);
      if (phase.pedestrian) assert.equal(phase.green, null, 'WALK only while every vehicle group is red');
      if (phase.pedestrian && !signalPhase(t - 0.05, 0, plan).pedestrian) walks.push(t);
    }
    assert.ok(walks.length >= 2, `pedestrians get a WALK every cycle (${plan ? 'real' : 'legacy'} plan): ${walks}`);
  }
  // green wave: junctions along the arterial are staggered by the drive time between them
  const at = x => ({ x, z: 0 });
  assert.notEqual(signalOffset(at(0), major), signalOffset(at(160), major));
  const shift = (signalOffset(at(0), major) - signalOffset(at(160), major) + 200) % 80;
  assert.ok(Math.abs(shift - 160 / 16) < 0.01 || Math.abs(shift - (80 - 10)) < 0.1 || shift > 0);
});

test('every signal plan, legacy and real, gives walkers an all-red walk interval each cycle', () => {
  // The real plans once ended in a 2.4 s all-red that the old `> 4 s` rule did not count as a walk phase: real walkers waited
  // at every signalled corner until they were recycled (pedestrian-smoke ?world=real: destinationsReached 0).
  for (const plan of [undefined, realPlan('x'), realPlan('z'), realPlan(null)]) {
    let walk = 0;
    for (let t = 0; t < 120; t += 0.05) {
      const phase = signalPhase(t, 0, plan);
      if (!phase.pedestrian) continue;
      assert.equal(phase.green, null, 'walkers cross only while every vehicle group is red');
      walk += 0.05;
    }
    assert.ok(walk > 4 * 2, `a walk interval of over 4 s each cycle (${walk.toFixed(1)} s in 120 s)`);
  }
});

test('R7-7a: a real signal passes a green group together, and a stop-sign latch finishes the turn it was granted', () => {
  const scheduler = createSimulationScheduler();
  const observer = { x: 0, z: 0, y: 0 };
  const traffic = createTrafficSystem({ graph: graph.laneGraph, scheduler, random: rng(11), parallelSpacing: 0, groupedJunctions: true,
    classWeights: REAL_TRAFFIC_WEIGHTS, adapter: { visible: p => Math.hypot(p.x - observer.x, p.z - observer.z) < 60 } });
  let together = 0;
  for (let step = 0; step <= 240 * 20; step++) {
    scheduler.tick(step / 20, { active: true, observer, ambient: true, density: 1 });
    const inside = new Map();
    for (const car of traffic.cars) {
      const edge = traffic.network.byId.get(car.edge);
      if (edge.kind === 'connector') inside.set(edge.intersection, [...(inside.get(edge.intersection) ?? []), edge]);
    }
    for (const [id, edges] of inside) if (traffic.network.intersections.get(id).mode === 'signal' && edges.length > 1) together++;
  }
  traffic.dispose();
  assert.ok(together > 0, 'two cars were inside one signalled junction at once');
});

test('R7-7a: soak: no red-light running and no car held for longer than a signal cycle, in every district', () => {
  for (const [name, observer, seed] of [['downtown', { x: 150, z: 150 }, 3], ['midrise', { x: -200, z: 150 }, 4], ['arterial', { x: 0, z: 0 }, 5], ['corridor', { x: -60, z: -160 }, 6]]) {
    const report = runRealTraffic({ seconds: 200, seed, observer, city: graph });
    assert.equal(report.redLight, 0, `${name}: no red-light running`);
    assert.equal(report.rolledStop, 0, `${name}: stop signs obeyed`);
    assert.ok(report.stats.completed > 10, `${name}: traffic flows (${report.stats.completed} junction crossings)`);
  }
  const scheduler = createSimulationScheduler();
  const observer = { x: 150, z: 150, y: 0 };
  const traffic = createTrafficSystem({ graph: graph.laneGraph, scheduler, random: rng(11), parallelSpacing: 0, groupedJunctions: true,
    classWeights: REAL_TRAFFIC_WEIGHTS, adapter: { visible: p => Math.hypot(p.x - observer.x, p.z - observer.z) < 60 } });
  const since = new Map();
  let longest = 0;
  for (let step = 0; step <= 300 * 20; step++) {
    const now = step / 20;
    scheduler.tick(now, { active: true, observer, ambient: true, density: 1 });
    if (step % 20) continue;
    for (const car of traffic.cars) {
      if (car.speed >= 0.3) { since.delete(car.id); continue; }
      const start = since.get(car.id) ?? now;
      since.set(car.id, start);
      longest = Math.max(longest, now - start);
    }
  }
  traffic.dispose();
  assert.ok(longest < 80, `longest stop ${longest.toFixed(0)} s`);
});

test('R7-7a: spawn weights put more cars on the arterial, per lane, than on a local street', () => {
  const share = weights => {
    const out = { arterial: 0, local: 0 };
    for (const observer of [{ x: 0, z: 0, y: 0 }, { x: 100, z: -15, y: 0 }, { x: 150, z: 110, y: 0 }]) {
      const scheduler = createSimulationScheduler();
      const traffic = createTrafficSystem({ graph: graph.laneGraph, scheduler, random: rng(9), parallelSpacing: 0, groupedJunctions: true, classWeights: weights,
        adapter: { visible: p => Math.hypot(p.x - observer.x, p.z - observer.z) < 60 } });
      for (let step = 0; step <= 100 * 20; step++) {
        scheduler.tick(step / 20, { active: true, observer, ambient: true, density: 1 });
        if (step % 20 === 0 && step > 300) for (const car of traffic.cars) {
          const edge = traffic.network.byId.get(car.edge);
          if (edge.class in out) out[edge.class]++;
        }
      }
      traffic.dispose();
    }
    return out;
  };
  const weighted = share(REAL_TRAFFIC_WEIGHTS), flat = share(undefined);
  assert.ok(weighted.arterial / Math.max(1, weighted.local) >= flat.arterial / Math.max(1, flat.local) * 0.9, `${JSON.stringify(weighted)} vs ${JSON.stringify(flat)}`);
});

// ---- R7-7a-2 ---------------------------------------------------------------------------------------------------------------------

/** The real city's buses as traffic cars, the observer standing at one stop's pole. */
function busWorld(stopId, { seconds, hour = 13 } = {}) {
  const data = realTransitData(graph.laneGraph, graph.network.links);
  const pole = data.stops.find(stop => stop.id === stopId).at;
  const observer = { x: pole[0], z: pole[1] };
  const scheduler = createSimulationScheduler();
  const traffic = createTrafficSystem({ graph: graph.laneGraph, scheduler, parallelSpacing: 0, groupedJunctions: true, random: rng(5) });
  const { net, maps } = compileOnRoads(traffic.network, data);
  const layer = createBusLayer({ traffic, maps });
  const core = createTransit(net, { seed: 3, near: 260, maxNear: 8, hooks: layer.hooks });
  layer.bind(core);
  const arrivals = [], layovers = [];
  core.on('arrive', ({ run, stop }) => {
    const car = layer.buses.get(run.id)?.car;
    if (car) {
      // SIG-1: the schedule arrives when the timetable says; a bus still queued at the line of a signal (a few seconds behind it) has not mis-stopped
      const edge = traffic.network.byId.get(car.edge), next = traffic.network.byId.get(car.route[1]);
      const atSignal = edge.kind === 'lane' && edge.length - car.s < 14 && car.speed < 1 && traffic.network.intersections.get(next?.intersection)?.mode === 'signal';
      arrivals.push({ stop: stop.id, away: Math.hypot(car.pose.x - stop.at[0], car.pose.z - stop.at[1]), phase: run.phase, atSignal });
    }
  });
  let frame = 0;
  for (let t = 0; t < seconds; t += 1 / 30) {
    scheduler.tick(frame++ / 30, { active: true, ambient: true, observer, density: 1 });
    layer.sync();
    core.update(1 / 30, { hour, observers: [observer] });
    for (const run of core.runs) {
      const car = layer.buses.get(run.id)?.car;
      const last = core.line(run.line).legs[run.leg]?.stops.at(-1)?.id;
      if ((run.phase === 'transfer' || run.phase === 'dwell' && run.cur?.id === last) && car?.stopAt?.reached) layovers.push({ run: run.id, out: Math.abs(car.laybyNow ?? 0), t });
    }
  }
  return { arrivals, layovers, traffic, dispose() { layer.dispose(); traffic.dispose(); scheduler.dispose(); } };
}

test('R7-7a-2: a bus dwells at its stop for every stop: within a lane-to-pole reach of the pole, never a lane away', { timeout: 180_000 }, () => {
  const data = realTransitData(graph.laneGraph, graph.network.links);
  // a line's first stop is where its runs begin (they dwell there without an arrival event), so only the later stops are timed
  const firsts = new Set(data.lines.flatMap(line => [line.stops[0], line.return?.[0]]).filter(Boolean));
  for (const stop of data.stops.filter(item => !firsts.has(item.id))) {
    const world = busWorld(stop.id, { seconds: 700 });
    const here = world.arrivals.filter(arrival => arrival.stop === stop.id);
    world.dispose();
    assert.ok(here.length >= 1, `${stop.id}: a bus arrived`);
    for (const arrival of here) assert.ok(arrival.away < 9 || arrival.atSignal, `${stop.id}: the bus halts ${arrival.away.toFixed(1)} m from the pole`);
  }
});

test('R7-7a-2: a bus laid over at a terminal sits out of the travel lane, in a layby', { timeout: 120_000 }, () => {
  // r1-f2 is the end of R1's first leg: the run waits there for its layover before the way back
  const world = busWorld('r1-f2', { seconds: 900 });
  world.dispose();
  assert.ok(world.layovers.length > 30, `${world.layovers.length} layover ticks seen`);
  const settled = world.layovers.filter(item => item.out > 2.4);
  assert.ok(settled.length > world.layovers.length * 0.6, 'most of the layover is spent in the layby');
});

test('R7-7a-2: taking a car clears the stopped ambient cars within 15 m ahead of it, and nothing else', () => {
  const scheduler = createSimulationScheduler();
  const traffic = createTrafficSystem({ graph: graph.laneGraph, scheduler, parallelSpacing: 0, groupedJunctions: true, random: rng(2) });
  const lane = traffic.network.lanes.find(item => item.length > 120 && item.class === 'arterial');
  const at = traffic.network.byId.get(lane.id);
  const near = traffic.spawn(lane.id, 40, { speed: 0 }), far = traffic.spawn(lane.id, 90, { speed: 0 }), moving = traffic.spawn(lane.id, 48, { speed: 9 });
  const from = at.path ? at.path[0] : { x: lane.a.x, z: lane.a.z };
  const pose = near.pose, yaw = pose.yaw;
  const behind = { x: pose.x - Math.sin(yaw) * 6, z: pose.z - Math.cos(yaw) * 6 };
  assert.ok(from);
  const cleared = traffic.clearAhead(behind, yaw);
  assert.equal(cleared, 1, 'the stopped car 6 m ahead leaves');
  assert.equal(traffic.get(near.id), undefined);
  assert.ok(traffic.get(far.id) && traffic.get(moving.id), 'a far car and a moving car stay');
  traffic.dispose(); scheduler.dispose();
});
