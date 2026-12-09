import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCity } from '../src/game/city/generate.js';
import { generateRealCity } from '../src/game/city/real-city.js';
import { SERVICES, SERVICE_BAY_CLEARANCE, emergencySites, serviceBayExclusions } from '../src/game/emergency/config.js';
import { kerbSlots } from '../src/game/parking/city-slots.js';

// The depots issue their vehicle only when no car stands within SERVICE_BAY_CLEARANCE of the bay (vehicles.issueServiceVehicle).
// The legacy bays lie in the kerb lane, where street parking used to put a car on each, so J at a depot always answered
// "The service bay is blocked." (c3 paramedic and firefighter).
for (const [world, make] of [['legacy', () => generateCity({ expanded: true })], ['real', () => generateRealCity()]]) {
  test(`${world}: no kerb parking slot blocks a depot service bay`, () => {
    const city = make();
    const sites = emergencySites(city);
    assert.equal(serviceBayExclusions(city).length, Object.keys(SERVICES).length);
    const slots = kerbSlots(city);
    assert.ok(slots.length > 100);
    for (const kind of Object.keys(SERVICES)) {
      const [x, , z] = sites[kind].bay;
      const near = slots.filter(slot => Math.hypot(slot.position[0] - x, slot.position[2] - z) < SERVICE_BAY_CLEARANCE);
      assert.deepEqual(near.map(slot => slot.id), [], `${kind} bay ${x}, ${z}`);
    }
  });
}

test('a city without depot sites has no service-bay exclusions', () => {
  assert.deepEqual(serviceBayExclusions({ blocks: [] }), []);
});
