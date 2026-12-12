import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRealCity } from '../src/game/city/real-city.js';
import { besideSuspect, SUSPECT_LANE_METRES } from '../src/game/city/police-response.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { projectArc, sampleArc } from '../src/systems/traffic/graph.js';
import { createTrafficSystem } from '../src/systems/traffic/index.js';
import { interceptionSite, roadblockFormation } from '../src/vendor/extensions/police-response/index.js';

// The scenario smoke's wanted spot (real): mid-block on a 136 m street, 5.9 and 9.3 m from its two lanes. A roadblock 43-66 m ahead
// on that street closed both, and the nearest open lane was an avenue 62 m off: no unit ever came within 22 m.
test('a roadblock stands past the suspect\'s street, so the units can still drive up to them', () => {
  const city = generateRealCity();
  const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler: createSimulationScheduler(), random: () => 0.5 });
  const { lanes } = traffic.network;
  const point = { x: 227.7, y: 0.17, z: 260.3 };
  const own = traffic.nearestLane(point);
  assert.ok(besideSuspect(own, point));
  const available = lane => !besideSuspect(lane, point);
  const site = interceptionSite({ origin: point, heading: own.segments[0].yaw, distance: 66, minAhead: 43, endMargin: 10, lanes,
    project: projectArc, sample: sampleArc, available });
  assert.ok(site, 'a site past the next junction');
  const plans = roadblockFormation(site, { lanes, project: projectArc, sample: sampleArc, truck: false, available });
  assert.ok(plans.length >= 2, 'a full formation there');
  for (const plan of plans) {
    assert.ok(projectArc(plan.lane, point).distance >= SUSPECT_LANE_METRES, `${plan.lane.id} does not pass the suspect`);
    traffic.spawn(plan.lane.id, plan.s, { role: 'roadblock', speed: 0, closeLane: true });
  }
  assert.equal(traffic.network.isClosed(own.id), false, 'their street stays open');
  // a unit coming down the avenue east of the block finds a lane by the suspect and a route to it
  const unit = traffic.spawn('lane:downtown.v2.0#2:b0', 5, { role: 'police', speed: 6 });
  const goal = traffic.approachLane(unit.id, point);
  assert.ok(projectArc(goal, point).distance < 22, `${goal.id} passes within 22 m`);
  assert.ok(traffic.network.route(unit.edge, goal.id), 'and is reachable');
  traffic.dispose();
});
