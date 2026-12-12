import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRealCity } from '../src/game/city/real-city.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { createTrafficSystem } from '../src/systems/traffic/index.js';

// The fixture yard's plaza (real) stands 5.9 m from the eastbound lane of the street south of it and 9.3 m from the westbound one.
// A unit coming south on the avenue east of it can turn right into the westbound lane and pass the player; the eastbound lane starts
// at the street's far (west) end, round the block.
test('a unit drives to the lane by the player it reaches soonest, not the one a few metres nearer', () => {
  const city = generateRealCity();
  const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler: createSimulationScheduler(), random: () => 0.5 });
  const point = { x: 227.7, z: 260.3 };
  const car = traffic.spawn('lane:downtown.v2.0#2:b0', 50, { role: 'police', speed: 6 });
  assert.ok(car);
  assert.equal(traffic.nearestLane(point).id, 'lane:downtown.u2.0#1:f0');
  const lane = traffic.approachLane(car.id, point);
  assert.equal(lane.id, 'lane:downtown.u2.0#1:b0');
  const route = traffic.network.route(car.edge, lane.id);
  const metres = route.slice(0, -1).reduce((sum, id) => sum + traffic.network.byId.get(id).length, -car.s);
  assert.ok(metres < 90, `the route to it is a turn away (${metres.toFixed(0)} m)`);
  // without a car (or one that is gone) it is the nearest lane
  assert.equal(traffic.approachLane('nobody', point).id, 'lane:downtown.u2.0#1:f0');
  traffic.dispose();
});
