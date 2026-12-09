import assert from 'node:assert/strict';
import test from 'node:test';
import { createTrafficGraph } from '../src/systems/traffic/graph.js';
import { generateCity, DEFAULT_SEED } from '../src/game/city/generate.js';
import { compileOnRoads } from '../src/game/transit/roads.js';
import { createStations } from '../src/game/transit/stations.js';
import data from '../src/game/transit/data/opencity.transit.json' with { type: 'json' };

const city = generateCity({ seed: DEFAULT_SEED, expanded: true });
const { net } = compileOnRoads(createTrafficGraph(city.laneGraph, { parallelSpacing: 2.65 }), data);
const stations = createStations(net);

test('every metro station has a gate on the street, a platform beside each track and a way back down', () => {
  assert.equal(stations.size, 5);
  const line = net.byId.get('M1');
  for (const station of stations.values()) {
    assert.equal(station.gate.x === undefined, false);
    assert.equal(station.street.y, 0);
    assert.ok(station.platform[0].y > 7 && station.platform[1].y > 7, 'platforms are up on the deck');
    // each platform spot is within a body's width of a track of its leg
    for (const leg of [0, 1]) {
      const spot = station.platform[leg];
      const hit = line.legs[leg].path.project(spot.x, spot.z);
      assert.ok(hit.distance > 1.5 && hit.distance < 4.5, `platform ${leg} of ${station.stop.id} is ${hit.distance.toFixed(2)} m from its track`);
    }
    // the street spot is beside the gate, away from the line
    const gateToStreet = Math.hypot(station.street.x - station.gate.x, station.street.z - station.gate.z);
    assert.ok(gateToStreet > 2 && gateToStreet < 5, `street spot ${gateToStreet.toFixed(1)} m from the gate`);
  }
});

test('the two platforms are on opposite sides of the line, each facing its own track', () => {
  for (const station of stations.values()) {
    const [a, b] = station.platform;
    const apart = Math.hypot(a.x - b.x, a.z - b.z);
    assert.ok(apart > 6 && apart < 12, `platforms ${apart.toFixed(1)} m apart`);
    // facing: a steps towards the track, that is, towards b
    const toB = [b.x - a.x, b.z - a.z];
    assert.ok(Math.sin(a.yaw) * toB[0] + Math.cos(a.yaw) * toB[1] > 0);
  }
});
