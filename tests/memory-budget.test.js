// MEM-1: the per-tier memory ceilings (scripts/lib/memory-budget.mjs) that the gate, the tier bench and the load probe enforce.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MEMORY_BUDGETS, memoryBudget, overBudget } from '../scripts/lib/memory-budget.mjs';

test('every tier has a ceiling, lower tiers no higher than higher ones', () => {
  const order = ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL'];
  for (const tier of order) assert.ok(MEMORY_BUDGETS[tier].heapMb > 0 && MEMORY_BUDGETS[tier].textures > 0, tier);
  for (let i = 1; i < order.length; i++) {
    assert.ok(MEMORY_BUDGETS[order[i]].heapMb <= MEMORY_BUDGETS[order[i - 1]].heapMb, `${order[i]} heap`);
    assert.ok(MEMORY_BUDGETS[order[i]].textures <= MEMORY_BUDGETS[order[i - 1]].textures, `${order[i]} textures`);
  }
  assert.equal(memoryBudget('minimal'), MEMORY_BUDGETS.MINIMAL);
  assert.equal(memoryBudget('nonsense'), MEMORY_BUDGETS.MEDIUM);
});

test('the pre-MEM-1 load (2.7 GB heap, ~900 textures) fails on every tier; a lean one passes', () => {
  for (const tier of Object.keys(MEMORY_BUDGETS)) {
    assert.equal(overBudget(tier, { heapMb: 2700, textures: 880 }).length, 2, tier);
    assert.deepEqual(overBudget(tier, { heapMb: 300, textures: 150 }), [], tier);
  }
  assert.deepEqual(overBudget('HIGH', { heapMb: NaN, textures: undefined }), []);
});
