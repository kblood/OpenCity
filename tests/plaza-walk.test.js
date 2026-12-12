// SMOKE-FIX: ambient walkers keep to their sidewalk strip (systems/population, stepSidewalk) and stop dead at a solid box on it
// (pedestrians.js `blocked`, a ray at knee height). The plaza's ATM booths (B10) once stood across the plaza block's sidewalk,
// and walkers stalled inside them for minutes (pedestrian-smoke: stallEvents 6). No solid structure round the plaza may cross a strip.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateLegacyWorld } from '../src/game/city/legacy-world.js';
import { economyLocations } from '../src/game/economy/locations.js';
import { createSidewalkGraph } from '../src/systems/population/index.js';

test('legacy plaza: no solid structure (ATM booths, the plaza row) stands on a sidewalk walk strip', () => {
  const city = generateLegacyWorld();
  const plaza = city.blocks.find(block => block.plaza);
  const reach = (city.grid.pitch + 4) / 2;
  const near = (x, z) => Math.abs(x - plaza.x) < reach && Math.abs(z - plaza.z) < reach;
  const knee = city.grid.curb + 0.65;
  const solid = city.tiles.flatMap(tile => tile.structures ?? []).filter(s => s.solid && !s.pitch && near(s.x, s.z) &&
    s.y - s.height / 2 <= knee && s.y + s.height / 2 >= knee);
  assert.ok(solid.length > 10, 'the plaza has solid structures to check');
  const inside = (s, x, z) => {
    const dx = x - s.x, dz = z - s.z, c = Math.cos(s.yaw ?? 0), n = Math.sin(s.yaw ?? 0);
    return Math.abs(dx * c - dz * n) < s.width / 2 && Math.abs(dx * n + dz * c) < s.depth / 2;
  };
  const graph = createSidewalkGraph(city.laneGraph, city.grid, city.parkPaths);
  const hits = [];
  for (const edge of graph.edges) {
    if (edge.crossing) continue;
    const ux = (edge.to.x - edge.from.x) / edge.length, uz = (edge.to.z - edge.from.z) / edge.length;
    for (let d = 0; d <= edge.length; d += 0.2) for (const side of [-1, 0, 1]) {
      const lateral = side * edge.width, x = edge.from.x + ux * d - uz * lateral, z = edge.from.z + uz * d + ux * lateral;
      if (!near(x, z)) continue;
      for (const s of solid) if (inside(s, x, z)) hits.push(`${edge.id} at ${x.toFixed(2)},${z.toFixed(2)}: ${s.color} ${s.width}x${s.depth} @ ${s.x.toFixed(2)},${s.z.toFixed(2)}`);
    }
  }
  assert.deepEqual([...new Set(hits.map(hit => hit.split(': ')[1]))], [], hits.slice(0, 5).join('\n'));
  // The machines still face the street (the player stands on the pavement in front, -z) and stay inside the plaza block.
  for (const [x, , z] of economyLocations(city).atms) {
    assert.ok(Math.abs(x - plaza.x) < (city.grid.pitch - city.grid.roadWidth) / 2 && Math.abs(z - plaza.z) < (city.grid.pitch - city.grid.roadWidth) / 2);
  }
});

// SMOKE-FIX: on the real streets a downtown bench stood at kerb + 1.6 m, 0.25 m from the walk line (the 3.7 m sidewalk's centre),
// and walkers stalled against it (pedestrian-smoke ?world=real: stallEvents 4 at one bench). Every street prop keeps a metre clear.
test('real city: no street prop (lamp, hydrant, bin, bench) stands within 1 m of a sidewalk walk line', async () => {
  const { generateRealCity } = await import('../src/game/city/real-city.js');
  const { realStreetProps } = await import('../src/game/city/real-props.js');
  const city = generateRealCity();
  const graph = createSidewalkGraph(city.laneGraph, city.grid, city.parkPaths);
  const { props } = realStreetProps(city);
  assert.ok(props.some(prop => prop.kind === 'bench'), 'the real city has benches to check');
  const close = props.map(prop => ({ id: prop.id, gap: +graph.nearest({ x: prop.x, z: prop.z }).gap.toFixed(2) })).filter(({ gap }) => gap < 1);
  assert.deepEqual(close, []);
});
