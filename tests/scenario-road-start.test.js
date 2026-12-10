// The 'vehicle' scenario's road start ({ road: true }, perf-drive, rolling-car) stands on a street in the real world too.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRealCity } from '../src/game/city/real-city.js';
import { surfaceAt } from '../src/game/city/anchors.js';
import { realDrivingStart } from '../src/game/scenarios.js';

test('real drive start: a +z lane with 260 m of street ahead, near the spawn, deterministic', () => {
  const city = generateRealCity();
  const [x, y, z] = realDrivingStart(city);
  assert.equal(y, 0.02);
  for (let d = 0; d <= 260; d += 2) assert.equal(surfaceAt(city, x, z + d), 'road', `road ${d} m ahead`);
  assert.ok(city.spawns.vehicles.some(s => s.position[0] === x && s.position[2] === z && Math.abs(s.yaw) < 0.01), 'on a lane spawn heading +z');
  const [sx, , sz] = city.spawns.player.position;
  assert.ok(Math.hypot(x - sx, z - sz) < 150, 'near the player start');
  assert.deepEqual(realDrivingStart(generateRealCity()), [x, y, z]);
});
