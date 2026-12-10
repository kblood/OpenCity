import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCity } from '../src/game/city/generate.js';
import { generateRealCity } from '../src/game/city/real-city.js';
import { SERVICES, SITE_CLEARANCE, depotAt, emergencySites, emergencySiteExclusions } from '../src/game/emergency/config.js';
import { kerbSlots } from '../src/game/parking/city-slots.js';

// A depot issues its vehicle only when no car stands within SITE_CLEARANCE of its bay (vehicles.issueServiceVehicle), and a call
// opens only at a site with no car within SITE_CLEARANCE (emergency/jobs.js openCall). The legacy bays and call sites lie in the
// kerb lane, where street parking used to put cars on them: J at a depot answered "The service bay is blocked.", and a shift that
// got going had no call to open after its first level (c3 paramedic and firefighter).
for (const [world, make] of [['legacy', () => generateCity({ expanded: true })], ['real', () => generateRealCity()]]) {
  test(`${world}: no kerb parking slot stands on a depot bay or a call site`, () => {
    const city = make();
    const sites = emergencySites(city);
    assert.equal(emergencySiteExclusions(city).length, Object.keys(SERVICES).length + sites.calls.length);
    const slots = kerbSlots(city);
    assert.ok(slots.length > 100);
    const points = [...Object.keys(SERVICES).map(kind => [kind, sites[kind].bay[0], sites[kind].bay[2]]),
      ...sites.calls.map(({ x, z }, index) => [`call ${index}`, x, z])];
    for (const [name, x, z] of points) {
      const near = slots.filter(slot => Math.hypot(slot.position[0] - x, slot.position[2] - z) < SITE_CLEARANCE);
      assert.deepEqual(near.map(slot => slot.id), [], `${name} at ${x}, ${z}`);
    }
  });
}

// The real rescue depot's ambulance and fire doors are 3 m apart, inside the 3.2 m reach: J at the fire door used to request the
// ambulance (the first service listed), so no fire engine could ever be had there (c3 firefighter --world=real).
for (const [world, make] of [['legacy', () => generateCity({ expanded: true })], ['real', () => generateRealCity()]]) {
  test(`${world}: J at each depot door requests that depot's vehicle`, () => {
    const sites = emergencySites(make());
    for (const kind of Object.keys(SERVICES)) assert.equal(depotAt(sites, sites[kind].position), kind);
    assert.equal(depotAt(sites, { x: sites.fire.position.x + 40, z: sites.fire.position.z + 40 }), undefined);
  });
}

test('a city without depot sites has no emergency-site exclusions', () => {
  assert.deepEqual(emergencySiteExclusions({ blocks: [] }), []);
});
