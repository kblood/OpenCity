// The 'wall-exit' scenario finds a building wall with open ground east of it in both worlds (the legacy block it used to read lost its
// buildings to a B9 site; the real city keeps its buildings in sites).
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateLegacyWorld } from '../src/game/city/legacy-world.js';
import { generateRealCity } from '../src/game/city/real-city.js';
import { cityCollisionLayout } from '../src/game/city/generate.js';
import { surfaceAt } from '../src/game/city/anchors.js';
import { wallExitSpot } from '../src/game/scenarios.js';

for (const [world, city] of [['legacy', generateLegacyWorld()], ['real', generateRealCity()]]) {
  test(`wall-exit (${world}): a solid building face with a car's width of open, walkable ground east of it, near the fixture yard`, () => {
    const [ax, , az] = city.anchors['fixture-yard'].position;
    const spot = wallExitSpot(city, [ax, az]);
    assert.ok(Math.hypot(spot.wall - ax, spot.z - az) < 200, 'near the fixture origin');
    const boxes = cityCollisionLayout(city).chunks.flatMap(chunk => chunk.buildings);
    // a building ends exactly at the wall and covers the car's length
    assert.ok(boxes.some(({ center: [cx, cy, cz], size: [w, h, d], orientation }) => !orientation && Math.abs(cx + w / 2 - spot.wall) < 1e-6
      && Math.abs(cz - spot.z) + 3 < d / 2 && h >= 3 && cy - h / 2 < 0.5), 'a building face at the wall');
    for (const dx of [1, 3.5, 6.5]) for (const dz of [-3, 0, 3]) assert.ok(['slab', 'road'].includes(surfaceAt(city, spot.wall + dx, spot.z + dz)));
    assert.ok([0.02, city.grid.curb].includes(spot.y));
    assert.deepEqual(wallExitSpot(city, [ax, az]), spot, 'deterministic');
  });
}
