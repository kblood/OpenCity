import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCity, GRID } from '../src/game/city/generate.js';
import { CITY_SCALE, LEGACY_SCALE, REAL_SCALE, kerbToKerb, rightOfWay } from '../src/game/city/scale.js';

test('R7 step 0: the legacy profile holds the values the generators always used', () => {
  assert.equal(GRID, LEGACY_SCALE.grid);
  assert.deepEqual({ ...GRID }, { blocks: 6, pitch: 48, roadWidth: 12, sidewalk: 2.45, curb: 0.16, chunkSize: 2 });
  assert.deepEqual({ ...LEGACY_SCALE.expansion }, { west: 2, east: 2, north: 2, south: 2 });
  assert.deepEqual({ ...LEGACY_SCALE.lanes.speed }, { arterial: 13.9, local: 8.3, feeder: 11.1, turn: 5 });
  assert.ok(Object.isFrozen(LEGACY_SCALE.downtown.height) && Object.isFrozen(REAL_SCALE.streets.local.strips[0]));
  assert.equal(CITY_SCALE.legacy, LEGACY_SCALE);
  assert.equal(CITY_SCALE.real, REAL_SCALE);
});

test('R7 step 0: the generated city keeps its lanes, speeds and districts', () => {
  const city = generateCity({ expanded: true });
  const { nodes, edges } = city.laneGraph;
  const byId = new Map(nodes.map(node => [node.id, node]));
  // A lane's centre line sits a quarter of the 12 m road off its axis: 3 m.
  const lane = edges.find(edge => edge.kind === 'lane' && edge.direction[0] === 1 && !edge.type);
  const start = byId.get(lane.from);
  assert.ok(city.roadCoordinates.z.some(z => Math.abs(Math.abs(start.z - z) - 3) < 1e-9));
  const speeds = new Set(edges.filter(edge => edge.kind === 'lane').map(edge => edge.speedLimit));
  assert.ok(speeds.has(13.9) && speeds.has(8.3) && speeds.has(11.1));
  assert.ok(edges.some(edge => edge.kind === 'connector' && edge.turn !== 'straight' && edge.speedLimit === 5));
  assert.deepEqual([city.roadCoordinates.x.length, city.roadCoordinates.z.length], [11, 11]);
  assert.equal(city.blocks.length + city.districtBlocks.length, 100);
});

test('R7: the real profile stays inside the sourced ranges', () => {
  const { lane, streets, storey, districts, footprint, doors } = REAL_SCALE;
  for (const width of [lane.highway, lane.arterial, lane.collector, lane.local, lane.turn]) assert.ok(width >= 3.0 && width <= 3.7, `lane ${width}`);
  for (const [name, street] of Object.entries(streets)) {
    for (const { kind, width } of street.strips) {
      if (kind === 'lane' && name !== 'alley') assert.ok(width >= 3.0 && width <= 3.7, `${name} lane ${width}`);
      if (kind === 'sidewalk') assert.ok(width >= 1.5 && width <= 3.7, `${name} sidewalk ${width}`);
    }
  }
  assert.ok(rightOfWay(streets.arterial) >= 28 && rightOfWay(streets.arterial) <= 40.0);
  assert.ok(rightOfWay(streets.collector) >= 20 && rightOfWay(streets.collector) <= 24.4);
  assert.ok(rightOfWay(streets.downtown) >= 18 && rightOfWay(streets.downtown) <= 20);
  assert.ok(rightOfWay(streets.local) >= 14 && rightOfWay(streets.local) <= 18.3);
  assert.ok(kerbToKerb(streets.local) >= 8 && kerbToKerb(streets.local) <= 11);
  for (const { block } of Object.values(districts)) assert.ok(block[0] >= 60 && block[1] <= 320, `block ${block}`);
  assert.ok(storey.residential >= 3 && storey.office <= 4.5 && storey.retailGround >= 4.5 && storey.retailGround <= 6.1);
  assert.ok(footprint.convenience >= 230 && footprint.convenience <= 420);
  assert.ok(footprint.supermarket >= 3000 && footprint.supermarket <= 5000);
  assert.ok(doors.personal[0] >= 0.81 && doors.personal[1] >= 2.03);
  assert.equal(REAL_SCALE.tile * 4, 768);
});
