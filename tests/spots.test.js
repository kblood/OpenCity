// The world places the test scenarios and smokes share (src/game/city/spots.js) come from the game's own colliders in both worlds:
// 'wall-exit' parks against a wall that exists, and buildingAt finds the buildings the player collides with.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRealCity } from '../src/game/city/real-city.js';
import { generateLegacyWorld } from '../src/game/city/legacy-world.js';
import { surfaceAt } from '../src/game/city/anchors.js';
import { axisAligned, buildingAhead, buildingBoxAt, buildingBoxes, colliderBoxes, laneLap, openRun, segmentHitsBox, wallFacingEast } from '../src/game/city/spots.js';
import { districtParking, parkedCars } from '../src/game/vehicles/parking.js';
import { kerbSlots, lotSlots } from '../src/game/parking/city-slots.js';
import { vehicleModel } from '../src/game/vehicles/catalog.js';
import { shopCollisionLayout } from '../src/game/economy/locations.js';
import { insideAny } from '../src/game/city/anchors.js';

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

  test(`spots (${world}): a right-turn lap from the car the driving smoke enters stays on road and closes on its first lane`, () => {
    const [sx, , sz] = city.spawns.player.position;
    const car = parkedCars(city).sort((a, b) => Math.hypot(a.position[0] - sx, a.position[2] - sz) - Math.hypot(b.position[0] - sx, b.position[2] - sz))[0];
    const lap = laneLap(city, car.position, car.yaw);
    assert.equal(lap.points.length, 5, 'four corners and back');
    assert.ok(lap.metres > 100 && lap.metres < 900, `${lap.metres} m`);
    const points = [[car.position[0], car.position[2]], ...lap.points];
    for (let i = 1; i < points.length; i++) {
      for (let t = 0; t <= 1; t += 0.01) {
        const x = points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t, z = points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t;
        assert.equal(surfaceAt(city, x, z), 'road', `leg ${i} at ${x.toFixed(1)},${z.toFixed(1)}`);
      }
    }
    if (world === 'legacy') assert.deepEqual(lap.points, [[3, 3], [45, 3], [45, 45], [3, 45], [3, 24]], 'round the plaza block');
    const end = lap.points.at(-1);
    const target = buildingAhead(city, [end[0], 0, end[1]]);
    assert.ok(target.height > 3, 'a building to drive into after the lap');
    // with the car's heading (the lap's last leg) only a building ahead of it counts: never one the run reaches by a U-turn
    const prev = lap.points.at(-2), yaw = Math.atan2(end[0] - prev[0], end[1] - prev[1]);
    const ahead = buildingAhead(city, [end[0], 0, end[1]], { yaw, max: 200 });
    const off = Math.atan2(ahead.x - end[0], ahead.z - end[1]) - yaw;
    assert.ok(Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) <= Math.PI / 3 + 1e-9, `${ahead.x},${ahead.z} is ahead of heading ${yaw}`);
    assert.throws(() => buildingAhead(city, [end[0], 0, end[1]], { yaw, cone: 0, min: 1e6 }), /heading/);
    // with every parking slot taken (the run's parked and planned cars) the line to the wall passes them all, the cars standing
    // inside a site's parcel (its lot, drive or garage forecourt) too, and meets one of the building's own colliders
    const cars = [...kerbSlots(city), ...lotSlots(city)].map(({ position: [x, , z], yaw: slotYaw }) =>
      ({ center: [x, 0.75, z], size: [2, 1.5, 4.6], orientation: [0, Math.sin(slotYaw / 2), 0, Math.cos(slotYaw / 2)] }));
    // (the driving smoke's search: from the lap's end on along its first lane, the first spot with a building ahead)
    const corner = lap.points[0], leg = Math.hypot(corner[0] - end[0], corner[1] - end[1]), legYaw = Math.atan2(corner[0] - end[0], corner[1] - end[1]);
    let parkedRun = null, runFrom = null;
    for (let ahead = 0; ahead < leg - 6 && !parkedRun; ahead += 4) {
      runFrom = [end[0] + (corner[0] - end[0]) * ahead / leg, end[1] + (corner[1] - end[1]) * ahead / leg];
      try { parkedRun = buildingAhead(city, [runFrom[0], 0, runFrom[1]], { yaw: legYaw, movers: cars }); } catch { parkedRun = null; }
    }
    assert.ok(parkedRun, 'a building past every parked car from the first lane of the lap');
    // (from 3 m on: where the run starts is the caller's, beside the lane's own kerb cars)
    const run = Math.hypot(parkedRun.wall[0] - runFrom[0], parkedRun.wall[1] - runFrom[1]);
    const start = [runFrom[0] + (parkedRun.wall[0] - runFrom[0]) * 3 / run, runFrom[1] + (parkedRun.wall[1] - runFrom[1]) * 3 / run];
    for (const car of cars) assert.ok(!segmentHitsBox(start, parkedRun.wall, car, 1), `the run to ${parkedRun.wall} passes the car at ${car.center}`);
    assert.ok(colliderBoxes(city).some(box => Math.abs(parkedRun.wall[0] - box.center[0]) < box.size[0] / 2 + 1.3 &&
      Math.abs(parkedRun.wall[1] - box.center[2]) < box.size[2] / 2 + 1.3 && box.center[1] + box.size[1] / 2 > 0.3), 'the run ends at a collider');
  });

  test(`spots (${world}): the lap on the traffic line pulls out from the kerb and passes clear of every street-parking slot`, () => {
    const [sx, , sz] = city.spawns.player.position;
    const pool = parkedCars(city);
    const car = [...pool].sort((a, b) => Math.hypot(a.position[0] - sx, a.position[2] - sz) - Math.hypot(b.position[0] - sx, b.position[2] - sz))[0];
    const slots = [...kerbSlots(city), ...lotSlots(city)];
    const curb = new Set([...pool, ...districtParking(city, pool.length + 1), ...slots].map(entry => entry.lane).filter(Boolean));
    const lap = laneLap(city, car.position, car.yaw, { offset: lane => curb.has(lane.id) ? -1.25 : 0, pullOut: 3 });
    assert.equal(lap.points.length, 6, 'the pull-out, four corners and back');
    // Each slot holds a car of up to the widest model's half width; the lap's car (the Aster) passes it with room to spare, from the
    // pull-out on (the leg from the kerb to the pull-out starts beside the car's own slot).
    const half = vehicleModel().definition.dimensionsM[0] / 2;
    const points = lap.points;
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1], [bx, bz] = points[i];
      const length = Math.hypot(bx - ax, bz - az);
      for (const slot of slots) {
        const [px, , pz] = slot.position;
        const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (pz - az) * (bz - az)) / (length * length)));
        const gap = Math.hypot(ax + (bx - ax) * t - px, az + (bz - az) * t - pz);
        // a slot beside the lap's line (not one it passes end-on at a corner) keeps a car's width plus a margin from it
        if (t > 0 && t < 1) assert.ok(gap > half * 2 + 0.2, `${world}: leg ${i} passes ${slot.id} ${gap.toFixed(2)} m from its centre`);
      }
    }
  });

  test(`spots (${world}): the vehicle fixture parks where a car has 20 m of open ground ahead, near the fixture yard`, () => {
    const boxes = [...colliderBoxes(city), ...(city.real && !city.economy ? [] : shopCollisionLayout(city).flatMap(shop => shop.boxes))];
    const yard = city.anchors['fixture-yard'].position;
    const [x, z] = openRun(city, yard, 0, { boxes });
    assert.ok(Math.hypot(x - yard[0], z - yard[2]) <= 24);
    for (let d = -3; d <= 20; d += 0.5) assert.equal(insideAny(boxes, x, 0.3, z + d, 1.4, 1.2), false, `open ${d} m ahead`);
    if (world === 'real') assert.deepEqual([x, z], [yard[0], yard[2]], 'the real yard already has the room');
    else assert.ok(insideAny(boxes, yard[0], 0.3, yard[2] + 2, 1.4, 1.2), 'the legacy yard centre faces the plaza shop row');
  });
}

test('spots: segmentHitsBox crosses axis-aligned and yawed boxes, with a margin', () => {
  const box = { center: [0, 0, 0], size: [2, 1, 4] };
  assert.equal(segmentHitsBox([-5, 0], [5, 0], box), true);
  assert.equal(segmentHitsBox([-5, 3], [5, 3], box), false);
  assert.equal(segmentHitsBox([-5, 2.1], [5, 2.1], box, 0.2), true, 'the margin grows the box');
  assert.equal(segmentHitsBox([3, 3], [5, 5], box), false, 'a segment that stops short');
  assert.equal(segmentHitsBox([0.5, 0.5], [0.6, 0.6], box), true, 'a segment inside');
  // a car-sized box turned a quarter: 4 m along x, 2 m along z
  const turned = { ...box, orientation: [0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)] };
  assert.equal(segmentHitsBox([-5, 1.5], [5, 1.5], turned), false);
  assert.equal(segmentHitsBox([1.5, -5], [1.5, 5], turned), true);
  for (const [x, z] of [[1.9, 0.9], [-1.9, -0.9], [0, 0]]) assert.equal(insideAny([turned], x, 0, z, 0, 0), true, 'the same frame as insideAny');
});
