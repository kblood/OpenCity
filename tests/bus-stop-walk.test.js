// SMOKE-FIX (pedestrian-smoke, both worlds): BUS-2's kit shelter (1.45 m deep, solid back wall, end wall and panel housing) stood
// centred on the stop point, the pavement's middle, where the walk line runs, and ambient walkers stopped dead at its end walls
// (legacy stallEvents 9, real 1). A shelter now stands on the verge or at the back of a pavement wide enough to keep a clear
// footway, else the stop is its pole (transit/structures.js stopLayout). No solid stop part may come within a body's half-width
// of a walk line.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateLegacyWorld } from '../src/game/city/legacy-world.js';
import { CLEAR_FOOTWAY, WALK_CLEARANCE, stopLayout, transitStructures } from '../src/game/transit/structures.js';
import { createSidewalkGraph } from '../src/systems/population/index.js';
import legacyData from '../src/game/transit/data/opencity.transit.json' with { type: 'json' };

const stop = extra => ({ id: 't', at: [0, 0], dir: [1, 0], kind: 'bus', ...extra });

test('stopLayout: a shelter on the verge, at the back of a wide pavement, or none on a narrow one', () => {
  assert.equal(stopLayout(stop(), 2.45).shelter, false, 'the legacy 2.45 m pavement leaves no 1.5 m footway beside a shelter');
  const verge = stopLayout(stop({ pavement: 3, verge: 1.5 }));
  assert.ok(verge.shelter && verge.spec.offset.out + verge.spec.depth / 2 <= -1.5, 'on the verge, kerb side of the pavement');
  const back = stopLayout(stop({ pavement: 3.7, verge: 0 }));
  assert.ok(back.shelter);
  assert.ok(back.spec.offset.out - back.spec.depth / 2 >= WALK_CLEARANCE - 1e-9, 'its front clear of the walk line');
  assert.ok(3.7 / 2 + back.spec.offset.out - back.spec.depth / 2 >= CLEAR_FOOTWAY, 'a clear footway in front');
  assert.equal(stopLayout(stop({ pavement: 3, verge: 0 })).shelter, false);
  assert.throws(() => stopLayout(stop()), /no pavement width/);
});

function solidNearWalk(city, data) {
  const knee = city.grid.curb + 0.65;
  const busOnly = { ...data, lines: data.lines.filter(line => line.mode === 'bus' || !line.path) };
  const solid = transitStructures(busOnly, { curb: city.grid.curb, pavement: city.grid.sidewalk })
    .filter(s => s.solid && s.y - s.height / 2 <= knee && s.y + s.height / 2 >= knee);
  const graph = createSidewalkGraph(city.laneGraph, city.grid, city.parkPaths);
  const close = [];
  for (const s of solid) {
    const c = Math.cos(s.yaw ?? 0), n = Math.sin(s.yaw ?? 0);
    for (let a = -0.5; a <= 0.5; a += 0.1) for (let b = -0.5; b <= 0.5; b += 0.1) {
      const x = s.x + a * s.width * c + b * s.depth * n, z = s.z - a * s.width * n + b * s.depth * c;
      const hit = graph.nearest({ x, z });
      if (!hit.edge.crossing && hit.gap < WALK_CLEARANCE - 0.01) close.push(`${s.color} @ ${s.x.toFixed(2)},${s.z.toFixed(2)}: ${hit.gap.toFixed(2)} m from ${hit.edge.id}`);
    }
  }
  return { solid, close: [...new Set(close)] };
}

test('legacy: no solid bus stop part stands within a body half-width of a walk line', () => {
  const { close } = solidNearWalk(generateLegacyWorld(), legacyData);
  assert.deepEqual(close, []);
});

test('real city: no solid bus stop part stands within a body half-width of a walk line, and the stops keep shelters', async () => {
  const { generateRealCity } = await import('../src/game/city/real-city.js');
  const city = generateRealCity();
  const { solid, close } = solidNearWalk(city, city.transitData);
  assert.ok(solid.length >= 3 * city.transitData.stops.filter(s => s.kind === 'bus').length, 'every real stop has its shelter colliders');
  assert.deepEqual(close, []);
});
