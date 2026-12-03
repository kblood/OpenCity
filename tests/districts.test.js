import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCity } from '../src/game/city/generate.js';
import { districtAt } from '../src/game/city/districts.js';
import { createCityPhysics } from '../src/game/physics.js';
import { createTrafficGraph, projectArc, sampleArc } from '../src/systems/traffic/graph.js';
import { createTrafficSystem } from '../src/systems/traffic/index.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { createSidewalkGraph } from '../src/systems/population/index.js';
import { activityCourses } from '../src/game/activities/courses.js';

const city = generateCity({ seed: 1704, expanded: true });

test('expanded district plans repeat without moving the old city destinations', () => {
  const legacy = generateCity({ seed: 1704 });
  assert.deepEqual(city, generateCity({ seed: 1704, expanded: true }));
  assert.notDeepEqual(city.districtBlocks, generateCity({ seed: 1705, expanded: true }).districtBlocks);
  assert.equal(new Set(city.districtBlocks.map(block => block.district)).size, 4);
  assert.equal(city.landmarks.length, 3);
  assert.deepEqual(city.spawns.vehicles, legacy.spawns.vehicles);
  assert.deepEqual(activityCourses(city), activityCourses(legacy));
  assert.ok(city.parkPaths.length);
  const graph = createSidewalkGraph(city.laneGraph, city.grid, city.parkPaths);
  assert.ok([...graph.nodes].some(([id, node]) => id.startsWith('path:') && node.links.length > 1));
});

test('both freeway lanes can route through ramps to and from every street', () => {
  const graph = createTrafficGraph(city.laneGraph, { parallelSpacing: 2.65 });
  const outer = graph.lanes.find(l => l.type === 'mainline' && l.index === 1);
  const inner = graph.byId.get(outer.neighbors[0]);
  const street = graph.lanes.find(l => l.district === 'downtown');
  for (const lane of [inner, outer]) {
    assert.ok(lane.speedLimit > 25);
    for (const route of [graph.route(street.id, lane.id), graph.route(lane.id, street.id)]) {
      assert.ok(route.some(id => graph.byId.get(id).type === 'ramp'));
    }
  }
  const ramp = graph.byId.get(city.rampEnds.find(r => r.on).id);
  const at = sampleArc(ramp, ramp.length * 0.6);
  assert.ok(at.y > 2 && at.y < city.highway.height);
  assert.ok(Math.abs(at.pitch) < 0.12);
  assert.ok(projectArc(ramp, at).distance < 1e-8);
  const seam = sampleArc(graph.byId.get(ramp.next[0]), 0);
  const end = sampleArc(ramp, ramp.length);
  assert.ok(Math.hypot(end.x - seam.x, end.y - seam.y, end.z - seam.z) < 1e-8);
});

test('police and response traffic target the deck above the access road', () => {
  const scheduler = createSimulationScheduler();
  const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, parallelSpacing: 2.65, random: () => 0.55 });
  const target = { x: 13, y: city.highway.height, z: -city.highway.edge + 6.45 };
  const destination = traffic.nearestLane(target);
  assert.equal(destination.type, 'mainline');
  const responder = traffic.dispatchResponse(target, 'ambulance');
  const police = traffic.dispatch(target, target);
  assert.ok(responder && police);
  assert.equal(traffic.network.byId.get(responder.response.edge).type, 'mainline');
  assert.ok(traffic.network.route(police.edge, destination.id));
  const context = { active: true, ambient: false, observer: target };
  for (let frame = 0; frame < 60 * 17; frame++) scheduler.tick(frame / 60, context);
  assert.equal(responder.edge, responder.response.edge);
  assert.ok(Math.abs(responder.pose.y - target.y) < 0.04);
  assert.ok(responder.speed < 0.7);
  traffic.dispose();
  scheduler.dispose();
});

for (const backend of ['cannon', 'jolt']) {
  test(`${backend} streams the ramp, road deck and barriers with ground clearance below`, async t => {
    const world = generateCity({ seed: 1704, expanded: true });
    const physics = await createCityPhysics(world, { backend, tier: 'minimal' });
    t.after(() => physics.dispose());
    const graph = createTrafficGraph(world.laneGraph);
    const ramp = graph.byId.get(world.rampEnds.find(r => r.on).id);
    const at = sampleArc(ramp, ramp.length * 0.52);
    assert.equal(world.isLoaded(at), false);
    assert.equal(districtAt(world, at), 'highway');
    const floor = (x, z, from, to) => physics.adapter.raycast([x, from, z], [x, to, z])?.point[1];
    assert.ok(Math.abs(floor(at.x, at.z, 7, -1)) < 0.002);
    physics.updateTiles(at);
    assert.equal(world.isLoaded(at), true);
    assert.ok(Math.abs(floor(at.x, at.z, 7, -1) - at.y) < 0.09);
    assert.ok(Math.abs(floor(3, -world.highway.edge + 3, 8, 3) - world.highway.height) < 0.03);
    assert.ok(Math.abs(floor(3, -world.highway.edge, 2, -1)) < 0.002);
    assert.ok(floor(0, -world.highway.edge, 8, 3) > world.highway.height + 0.8);
    assert.ok(physics.streaming.unloaded > 0);
    assert.equal(physics.updateTiles(at), false);
  });
}
