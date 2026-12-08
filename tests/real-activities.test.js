// The C7 activities and the C1 missions in the real city: every course point stands where its kind needs it (a road for a ramp,
// a grid and the gates; an alley clear of colliders for an atlas tab; the pavement for a hailer and a mission start), and the
// mission grid offsets resolve to real junctions. Both worlds keep the Wren Flat phone clear of the car-sales desk.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRealCity } from '../src/game/city/real-city.js';
import { generateLegacyWorld } from '../src/game/city/legacy-world.js';
import { cityCollisionLayout } from '../src/game/city/generate.js';
import { surfaceAt } from '../src/game/city/anchors.js';
import { activityCourses } from '../src/game/activities/courses.js';
import { nearestFare } from '../src/game/activities/taxi.js';
import { missionPlaces } from '../src/game/missions/places.js';
import { missions } from '../src/game/missions/data.js';

const real = generateRealCity();
const legacy = generateLegacyWorld();
const courses = activityCourses(real);
const boxes = cityCollisionLayout(real).chunks.flatMap(chunk => chunk.buildings);
const blocked = (x, z, radius = .4) => boxes.some(({ center: [cx, cy, cz], size: [w, h, d] }) =>
  cy - h / 2 < 1.8 && cy + h / 2 > 0.05 && Math.abs(x - cx) < w / 2 + radius && Math.abs(z - cz) < d / 2 + radius);
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

test('real courses: the same kinds as legacy, the same race and ramp ids', () => {
  const old = activityCourses(legacy);
  assert.deepEqual(courses.races.map(race => race.id), old.races.map(race => race.id));
  assert.deepEqual(courses.jumps.map(ramp => ramp.id), old.jumps.map(ramp => ramp.id));
  assert.ok(courses.finds.length >= 24, `${courses.finds.length} atlas tabs`);
  assert.ok(courses.fares.length >= 8);
  assert.equal(new Set(courses.finds.map(tab => tab.id)).size, courses.finds.length);
  assert.equal(new Set(courses.fares.map(fare => fare.name)).size, courses.fares.length);
});

test('real courses: grids, gates and ramps are on the road, ramps clear of junctions, tabs in the alleys clear of colliders', () => {
  for (const race of courses.races) {
    for (const point of [race.grid, ...race.gates]) assert.equal(surfaceAt(real, point.x, point.z), 'road', `${race.id} ${point.x},${point.z}`);
    assert.equal(race.gates.length, 4);
  }
  const junctions = real.network.junctions;
  for (const ramp of courses.jumps) {
    // the run-up (31 m back) and the landing (25 m on) stay on the same straight road, clear of every junction
    for (const along of [-31, 0, 25]) assert.equal(surfaceAt(real, ramp.x + ramp.forward.x * along, ramp.z + ramp.forward.z * along), 'road', `${ramp.id} ${along}`);
    const nearest = Math.min(...junctions.map(j => Math.hypot(j.x - ramp.x, j.z - ramp.z)));
    assert.ok(nearest > 40, `${ramp.id} is ${nearest.toFixed(1)} m from a junction`);
  }
  for (const tab of courses.finds) {
    assert.ok(real.alleys.some(({ rect: r }) => tab.x > r[0] && tab.x < r[2] && tab.z > r[1] && tab.z < r[3]), `${tab.id} in an alley`);
    for (const dx of [-3, -1.5, 0, 1]) assert.ok(!blocked(tab.x + dx, tab.z), `${tab.id} walk-in clear at ${dx}`);
  }
  for (const fare of courses.fares) {
    assert.equal(surfaceAt(real, fare.pickup.x, fare.pickup.z), 'road', fare.name);
    assert.equal(surfaceAt(real, fare.drop.x, fare.drop.z), 'road', fare.name);
    assert.notEqual(surfaceAt(real, fare.hailer.x, fare.hailer.z), 'road', `${fare.name} hailer off the road`);
    assert.ok(flat(fare.hailer, fare.pickup) < 8.5, `${fare.name} hailer within reach of the passenger door`);
  }
});

test('real taxi: a cab on the downtown lane anchor is offered a fare ahead, and after the drop the next one ahead', () => {
  for (const name of ['drive-downtown']) {
    const { position: [x, , z], yaw } = real.anchors[name];
    let cab = { x, z }, last;
    for (let fare = 0; fare < 2; fare++) {
      const offer = nearestFare(courses.fares, cab, yaw, last);
      const ahead = (offer.pickup.x - cab.x) * Math.sin(yaw) + (offer.pickup.z - cab.z) * Math.cos(yaw);
      const side = Math.abs((offer.pickup.x - cab.x) * Math.cos(yaw) - (offer.pickup.z - cab.z) * Math.sin(yaw));
      assert.ok(ahead > 2 && side < 1 && Math.cos(offer.yaw - yaw) > .99, `fare ${fare + 1} ${offer.name}: ${ahead.toFixed(1)} m ahead, ${side.toFixed(1)} m aside`);
      const onward = (offer.drop.x - offer.pickup.x) * Math.sin(yaw) + (offer.drop.z - offer.pickup.z) * Math.cos(yaw);
      assert.ok(onward > 25, `${offer.name} rides on ${onward.toFixed(1)} m`);
      cab = offer.drop;
      last = offer;
    }
  }
});

test('missions: every grid offset is a real junction, every pavement spot is walkable and clear', () => {
  const places = missionPlaces(real);
  const offsets = missions.flatMap(mission => [mission.start, mission.vehicle, ...mission.objectives.map(o => o.at)]).filter(Boolean);
  const junctions = real.network.junctions;
  for (const offset of offsets) {
    const road = places.road(offset);
    assert.ok(junctions.some(j => Math.hypot(j.x - road.x, j.z - road.z) < .01), `${offset} -> ${road.x},${road.z} is a junction`);
    const walk = places.sidewalk(offset);
    assert.equal(surfaceAt(real, walk.x, walk.z), 'slab', `${offset} pavement ${walk.x},${walk.z}`);
    assert.ok(!blocked(walk.x, walk.z, .3), `${offset} pavement clear`);
    const car = places.parked(offset);
    assert.equal(surfaceAt(real, car.x, car.z), 'road', `${offset} parked ${car.x},${car.z}`);
  }
});

test('missions: the Wren Flat phone and cot match the anchors, clear of the car-sales desk, in both worlds', () => {
  for (const city of [legacy, real]) {
    const { safehouse, bed } = missionPlaces(city);
    const desk = city.anchors['home-desk'].position;
    assert.deepEqual([safehouse.x, safehouse.z], [city.anchors.safehouse.position[0], city.anchors.safehouse.position[2]]);
    assert.deepEqual([bed.x, bed.z], [city.anchors['safehouse-bed'].position[0], city.anchors['safehouse-bed'].position[2]]);
    assert.ok(Math.hypot(safehouse.x - desk[0], safehouse.z - desk[2]) > 4.5, 'the J prompts do not overlap');
    assert.ok(Math.hypot(safehouse.x - bed.x, safehouse.z - bed.z) > 3, 'phone and cot apart');
  }
  // legacy is where the missions always had it
  const { safehouse } = missionPlaces(legacy);
  const home = legacy.coordinates[Math.floor(legacy.grid.blocks / 2) - 1];
  assert.deepEqual([safehouse.x, safehouse.z], [home + 7.3, home + 20]);
});
