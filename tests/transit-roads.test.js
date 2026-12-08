import assert from 'node:assert/strict';
import test from 'node:test';
import { compile, createTransit } from '../src/vendor/extensions/transit/index.js';
import { createTrafficGraph } from '../src/systems/traffic/graph.js';
import { generateCity, DEFAULT_SEED } from '../src/game/city/generate.js';
import { createRoadResolver, locate } from '../src/game/transit/roads.js';
import data from '../src/game/transit/data/opencity.transit.json' with { type: 'json' };

const city = generateCity({ seed: DEFAULT_SEED, expanded: true });
const network = createTrafficGraph(city.laneGraph, { parallelSpacing: 2.65 });
const resolver = createRoadResolver(network);

function net() {
  const maps = new Map();
  const compiled = compile(data, {
    resolve(line, def) {
      const byId = new Map(def.stops.map(stop => [stop.id, stop]));
      const legs = line.loop ? [line.stops] : [line.stops, line.return ?? [...line.stops].reverse()];
      const resolved = legs.map(ids => resolver.leg(ids.map(id => byId.get(id)), { closed: Boolean(line.loop) }));
      maps.set(line.id, resolved.map(item => item.map));
      return resolved.map(item => item.points);
    },
  });
  return { compiled, maps };
}

test('every bus stop lands on a lane that runs the way the bus does', () => {
  for (const stop of data.stops.filter(stop => stop.kind === 'bus')) {
    const { lane, distance } = resolver.laneFor(stop);
    assert.ok(distance < 8, `${stop.id} is ${distance.toFixed(1)} m from its lane`);
    assert.ok(lane.direction[0] * stop.dir[0] + lane.direction[1] * stop.dir[1] > 0.9, `${stop.id} direction`);
  }
});

test('B1, B2 and N1 resolve to polylines, stops in route order, loops closed', () => {
  const { compiled } = net();
  for (const id of ['B1', 'B2', 'N1']) {
    const line = compiled.byId.get(id);
    for (const leg of line.legs) {
      assert.ok(leg.path.length > 300, `${id} path ${leg.path.length}`);
      const s = leg.stops.map(stop => stop.s);
      assert.deepEqual([...s].sort((a, b) => a - b), s, `${id} stops are in order`);
      for (const stop of leg.stops) assert.ok(stop.offset < 9, `${id} ${stop.id} is ${stop.offset.toFixed(1)} m off the line`);
    }
  }
  const loop = compiled.byId.get('B1').legs[0];
  assert.ok(Math.abs(loop.stops.at(-1).s - loop.stops[0].s - loop.path.length) < 1, 'the loop closes one lap after its first stop');
  assert.equal(compiled.byId.get('B2').legs.length, 2);
  assert.ok(compiled.byId.get('M1').legs[0].stops[0].s > 20, 'rail extends before the first platform');
});

test('locate maps a path distance back to a lane and a distance on it', () => {
  const { compiled, maps } = net();
  const line = compiled.byId.get('B1');
  const map = maps.get('B1')[0];
  for (const stop of line.legs[0].stops) {
    const at = locate(map, stop.s, line.legs[0].path.length);
    const lane = network.byId.get(at.edge);
    assert.equal(lane.kind, 'lane');
    const pose = line.legs[0].path.at(stop.s);
    const edge = lane.segments ? lane : null;
    assert.ok(edge);
    assert.ok(Math.hypot(pose.x - (lane.a.x + (lane.b.x - lane.a.x) * at.s / lane.length), pose.z - (lane.a.z + (lane.b.z - lane.a.z) * at.s / lane.length)) < 2.5, `${stop.id}`);
  }
});

test('the network runs: buses and a metro appear, day and night differ', () => {
  const { compiled } = net();
  const day = createTransit(compiled, { seed: 2 }), night = createTransit(compiled, { seed: 2 });
  day.update(0.1, { hour: 12 });
  night.update(0.1, { hour: 2 });
  const lines = transit => new Set(transit.runs.map(run => run.line));
  assert.ok(lines(day).has('B1') && lines(day).has('B2') && lines(day).has('M1'));
  assert.ok(!lines(day).has('N1'), 'the night line does not run by day');
  assert.ok(lines(night).has('N1'));
  assert.ok(day.runs.length >= 6, `${day.runs.length} runs by day`);
});
