import assert from 'node:assert/strict';
import test from 'node:test';
import { createDentBacklog, createDentQueue, dentKey } from '../src/game/vehicles/dent-queue.js';

const hit = (x, damage, zone = 'front') => ({ zone, localPoint: [x, 0.5, 2], damage });

test('reports for one 0.4 m cell merge into a single dent with the summed damage', () => {
  const backlog = createDentBacklog();
  backlog.push(hit(0.0, 0.02));
  backlog.push(hit(0.1, 0.03));
  backlog.push(hit(1.2, 0.01));
  assert.equal(backlog.size, 2);
  const first = backlog.shift();
  assert.ok(Math.abs(first.damage - 0.05) < 1e-12);
  assert.deepEqual(first.localPoint, [0.1, 0.5, 2]);
  assert.equal(backlog.shift().damage, 0.01);
  assert.equal(backlog.shift(), undefined);
});

test('the backlog ignores reports that cannot dent and caps the merged damage at 1', () => {
  const backlog = createDentBacklog();
  backlog.push({ zone: 'front', damage: 0.5 });
  backlog.push({ zone: 'front', localPoint: [0, 0, 0], damage: 0 });
  assert.equal(backlog.size, 0);
  backlog.push(hit(0, 0.8));
  backlog.push(hit(0, 0.8));
  assert.equal(backlog.shift().damage, 1);
});

test('zones keep their own cells', () => {
  assert.notEqual(dentKey(hit(0, 1, 'front')), dentKey(hit(0, 1, 'rear')));
});

function owner(count, log, name = 'car') {
  let left = count;
  return { runDent() { if (!left) return false; left--; log.push(name); return true; } };
}

test('a pump spends its budget, always runs one cell, and keeps owners with work left', () => {
  let clock = 0;
  const queue = createDentQueue({ now: () => clock, budgetMs: 3 });
  const log = [];
  const slow = { left: 5, runDent() { if (!this.left) return false; this.left--; clock += 2; log.push('slow'); return true; } };
  queue.add(slow);
  assert.equal(queue.pump(), 2);
  assert.equal(queue.owners, 1);
  assert.equal(queue.pump(), 2);
  assert.equal(queue.pump(), 1);
  assert.equal(queue.pump(), 0);
  assert.equal(queue.owners, 0);
  assert.equal(log.length, 5);
});

test('a pump moves on to the next owner once one drains, and a removed owner never runs', () => {
  const queue = createDentQueue({ now: () => 0, budgetMs: 3 });
  const log = [];
  const a = owner(2, log, 'a'), b = owner(1, log, 'b'), c = owner(1, log, 'c');
  queue.add(a);
  queue.add(b);
  queue.add(c);
  queue.delete(b);
  assert.equal(queue.pump(), 3);
  assert.deepEqual(log, ['a', 'a', 'c']);
  assert.equal(queue.owners, 0);
});
