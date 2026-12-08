// The world places the test scenarios and smokes share (src/game/city/spots.js) come from the game's own colliders in both worlds:
// 'wall-exit' parks against a wall that exists, and buildingAt finds the buildings the player collides with.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRealCity } from '../src/game/city/real-city.js';
import { generateLegacyWorld } from '../src/game/city/legacy-world.js';
import { surfaceAt } from '../src/game/city/anchors.js';
import { axisAligned, buildingBoxAt, buildingBoxes, colliderBoxes, wallFacingEast } from '../src/game/city/spots.js';

const worlds = { legacy: generateLegacyWorld(), real: generateRealCity() };

for (const [world, city] of Object.entries(worlds)) {
  test(`spots (${world}): the wall-exit wall is a real building with open ground east of it, near the fixture yard`, () => {
    const yard = city.blocks.find(block => block.plaza) ?? { x: city.spawns.player.position[0], z: city.spawns.player.position[2] };
    const boxes = buildingBoxes(city);
    assert.ok(boxes.length > 50 && boxes.some(box => !box.site), `${world} has buildings, some solid`);
    const { box, wall, z } = wallFacingEast(city, { from: [yard.x, 0, yard.z], boxes });
    assert.ok(boxes.includes(box), 'the wall belongs to a building box');
    assert.ok(Math.hypot(box.center[0] - yard.x, box.center[2] - yard.z) < 200, 'near the yard');
    assert.ok(buildingBoxAt(boxes, [wall - 0.3, 1, z]), 'just inside the wall is building');
    assert.equal(buildingBoxAt(boxes, [wall + 1.13, 1, z]), null, 'where the car parks is open');
    assert.ok(['slab', 'road'].includes(surfaceAt(city, wall + 3, z)), 'open ground east of it');
  });

  test(`spots (${world}): buildingBoxes are the solid colliders and the site footprints, not trunks or planters`, () => {
    const all = colliderBoxes(city);
    const boxes = buildingBoxes(city, all);
    const solids = boxes.filter(box => !box.site);
    assert.ok(solids.every(box => all.includes(box) && box.size[0] >= 3 && box.size[2] >= 3 && box.size[1] >= 3));
    assert.ok(solids.length < all.length, 'small solids (tree trunks, posts) are left out');
    assert.equal(boxes.filter(box => box.site).length, (city.buildingSites ?? []).length, 'one footprint per site');
    for (const site of city.buildingSites ?? []) {
      const [x, z] = [(site.bounds.min[0] + site.bounds.max[0]) / 2, (site.bounds.min[1] + site.bounds.max[1]) / 2];
      assert.ok(buildingBoxAt(boxes, [x, city.grid.curb + 1, z]), `inside ${site.id}`);
    }
  });
  test(`spots (${world}): a box on a quarter turn is axis-aligned`, () => {
    const yawed = { center: [1, 2, 3], size: [4, 5, 6], orientation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] };
    assert.deepEqual(axisAligned(yawed), { center: [1, 2, 3], size: [6, 5, 4] });
    assert.deepEqual(axisAligned({ ...yawed, orientation: [0, 1, 0, 0] }), { center: [1, 2, 3], size: [4, 5, 6] });
    const turned = { ...yawed, orientation: [0, Math.sin(0.3), 0, Math.cos(0.3)] };
    assert.equal(axisAligned(turned), turned);
  });
}
