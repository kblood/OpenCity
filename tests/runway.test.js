// R7-8b: the crash smokes' runway search (src/game/runway.js) finds a clear run out of the fixture yard in both worlds.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRealCity } from '../src/game/city/real-city.js';
import { generateLegacyWorld } from '../src/game/city/legacy-world.js';
import { cityCollisionLayout } from '../src/game/city/generate.js';
import { findRunway, firstObstacle, runwayObstacles } from '../src/game/runway.js';

const worlds = Object.fromEntries(Object.entries({ legacy: generateLegacyWorld(), real: generateRealCity() }).map(([name, city]) => {
  const plaza = city.blocks.find(block => block.plaza);
  const yard = plaza ? [plaza.x, plaza.z] : [city.spawns.player.position[0], city.spawns.player.position[2]];
  return [name, { city, yard, layout: cityCollisionLayout(city), ground: city.grid.curb }];
}));
const along = ({ heading: [hx, hz] }, [x, z], ahead, right) => [x + hx * ahead + hz * right, z + hz * ahead - hx * right];

for (const [name, { city, yard, layout, ground }] of Object.entries(worlds)) {
  test(`runway (${name}): a parked-car run and a wall run out of the yard, clear of every obstacle`, () => {
    const obstacles = runwayObstacles(city, layout, { ground });
    const park = findRunway(city, layout, { kind: 'park', yard, ground });
    assert.ok(park, 'a parked-car run');
    assert.equal(firstObstacle(obstacles, along(park, yard, park.back, park.side), park.heading, 16, 1.6), null);
    assert.equal(firstObstacle(obstacles, along(park, yard, park.back + 16, park.side), park.heading, 14, 3.4), null);
    const wall = findRunway(city, layout, { kind: 'wall', yard, ground });
    assert.ok(wall, 'a wall run');
    const hit = firstObstacle(obstacles, along(wall, yard, wall.back, wall.side), wall.heading, 200, 1.3);
    assert.ok(hit && !hit.box.prop && hit.box.size[1] >= 2.5, 'the first thing on the run is a wall');
    assert.ok(Math.abs(wall.back + hit.a0 - wall.wall) < 1e-6 && wall.wall - wall.back >= 56, 'with a 56 m run-up');
    assert.notDeepEqual(findRunway(city, layout, { kind: 'wall', yard, ground, skip: 1 }), wall, 'a retry takes another line');
  });
}

test('runway (real): the yard street is not a parked-car zone, and a street tree stops a wall line', () => {
  const { city, yard, layout, ground } = worlds.real;
  // The real yard is the spawn pavement beside an east-west street: the park run stays on the pavement, north of it.
  const park = findRunway(city, layout, { kind: 'park', yard, ground });
  assert.equal(park.level, true);
  // The line north at +6 m that the point search chose meets a street tree's 0.34 m trunk 11.7 m after the start.
  const obstacles = runwayObstacles(city, layout, { ground });
  const hit = firstObstacle(obstacles, [yard[0] + 6, yard[1] - 26], [0, 1], 70, 1.3);
  assert.ok(hit && hit.box.size[0] < 0.5 && hit.a0 > 10 && hit.a0 < 13, JSON.stringify(hit && { size: hit.box.size, a0: hit.a0 }));
  const wall = findRunway(city, layout, { kind: 'wall', yard, ground });
  assert.ok(!(wall.heading[0] === 0 && wall.heading[1] === 1 && wall.side === 6));
});
