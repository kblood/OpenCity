import test from 'node:test';
import assert from 'node:assert/strict';
import { createAudioSystem } from '../src/vendor/extensions/audio/system.js';
import { createVehicleSystem } from '../src/vendor/extensions/vehicle/index.js';
import { createVehicleDynamicsSystem } from '../src/vendor/extensions/vehicle-dynamics/index.js';
import { VENDOR_API, VendorCapabilityError, missingMethods, requireVendor } from '../src/game/vendor-capabilities.js';

test('requireVendor lists every missing method and names the fix', () => {
  const partial = { add() {}, step() {}, setSurfaceGrip: 1 };
  assert.deepEqual(missingMethods(partial, ['add', 'setSurfaceGrip', 'step', 'state']), ['setSurfaceGrip', 'state']);
  assert.throws(() => requireVendor('vehicle-dynamics', partial), error => {
    assert.ok(error instanceof VendorCapabilityError);
    assert.ok(error.missing.includes('setSurfaceGrip'));
    assert.ok(error.missing.includes('wheelAt'));
    assert.match(error.message, /vehicle-dynamics: .*setSurfaceGrip/);
    assert.match(error.message, /npm run sync/);
    return true;
  });
  assert.throws(() => requireVendor('no-such-system', {}), /no API list/);
});

test('the synced vehicle-dynamics system has everything the game calls', () => {
  const dynamics = createVehicleDynamicsSystem({ vehicle: createVehicleSystem(), quality: 'minimal' });
  assert.equal(requireVendor('vehicle-dynamics', dynamics), dynamics);
  dynamics.dispose();
});

test('the synced audio system has everything the game calls', () => {
  const pool = createAudioSystem({ quality: 'low' });
  assert.equal(requireVendor('audio', pool), pool);
  assert.ok(VENDOR_API.audio.includes('setVoiceLimit'));
  pool.dispose();
});
