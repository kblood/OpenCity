import assert from 'node:assert/strict';
import test from 'node:test';
import { capTiers, maxTier, tierWithinCap } from '../scripts/lib/tier-cap.mjs';

test('no OPENCITY_MAX_TIER means no cap', () => {
  assert.equal(maxTier({}), null);
  assert.deepEqual(capTiers(['MEDIUM', 'HIGH', 'LOW', 'MINIMAL'], {}), ['MEDIUM', 'HIGH', 'LOW', 'MINIMAL']);
});

test('a capped machine skips the tiers above its cap, keeping order and spelling', () => {
  const env = { OPENCITY_MAX_TIER: 'medium' };
  assert.equal(maxTier(env), 'MEDIUM');
  assert.deepEqual(capTiers(['MEDIUM', 'HIGH', 'LOW', 'MINIMAL'], env), ['MEDIUM', 'LOW', 'MINIMAL']);
  assert.deepEqual(capTiers(['minimal', 'low', 'medium', 'high'], env), ['minimal', 'low', 'medium']);
  assert.equal(tierWithinCap('HIGH', env), false);
  assert.equal(tierWithinCap('medium', env), true);
  assert.deepEqual(capTiers(['HIGH', 'MEDIUM', 'LOW', 'MINIMAL'], { OPENCITY_MAX_TIER: 'LOW' }), ['LOW', 'MINIMAL']);
});

test('an unknown cap value is ignored rather than hiding every tier', () => {
  assert.equal(maxTier({ OPENCITY_MAX_TIER: 'ULTRA' }), null);
  assert.deepEqual(capTiers(['HIGH'], { OPENCITY_MAX_TIER: 'ULTRA' }), ['HIGH']);
});
