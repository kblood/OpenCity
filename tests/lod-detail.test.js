import assert from 'node:assert/strict';
import test from 'node:test';
import { LOD_DETAIL_DEFAULTS, lodDetail, withLODDetail } from '../src/game/lod-detail.js';

test('lodDetail: tier defaults, one setting for every tier, per-tier settings and parts kept full', () => {
  for (const [tier, detail] of Object.entries(LOD_DETAIL_DEFAULTS)) assert.equal(lodDetail(tier, 'cars', ''), detail);
  assert.equal(lodDetail('HIGH', 'cars', '?lodDetail=full'), 'full');
  assert.equal(lodDetail('MINIMAL', 'cars', '?lodDetail=balanced'), 'balanced');
  assert.equal(lodDetail('HIGH', 'cars', '?lodDetail=HIGH:full,MEDIUM:balanced'), 'full');
  assert.equal(lodDetail('MEDIUM', 'cars', '?lodDetail=high:full,medium:balanced'), 'balanced');
  assert.equal(lodDetail('LOW', 'cars', '?lodDetail=HIGH:full'), LOD_DETAIL_DEFAULTS.LOW);
  assert.equal(lodDetail('HIGH', 'cars', '?lodDetail=nonsense'), LOD_DETAIL_DEFAULTS.HIGH);
  assert.equal(lodDetail('HIGH', 'people', '?lodDetail=balanced&lodFull=cars,people'), 'full');
  assert.equal(lodDetail('HIGH', 'parking', '?lodDetail=balanced&lodFull=cars,people'), 'balanced');
});

test('withLODDetail merges the balanced overrides only into balanced tiers', () => {
  const full = { HIGH: { a: 1, b: 2 }, MINIMAL: { a: 3, b: 4 } };
  const balanced = { HIGH: { a: 9 }, MINIMAL: { a: 8 } };
  const table = withLODDetail(full, balanced, 'cars', '?lodDetail=HIGH:balanced,MINIMAL:full');
  assert.deepEqual(table, { HIGH: { a: 9, b: 2 }, MINIMAL: { a: 3, b: 4 } });
  assert.ok(Object.isFrozen(table) && Object.isFrozen(table.HIGH));
  assert.deepEqual(withLODDetail(full, balanced, 'cars', '?lodDetail=full'), full);
});
