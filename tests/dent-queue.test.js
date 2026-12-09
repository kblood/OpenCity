import assert from 'node:assert/strict';
import test from 'node:test';
import { createDentBacklog, createDentQueue } from '../src/game/vehicles/dent-queue.js';

const hit = (x, deltaV, { zone = 'front', crash = 1 } = {}) => ({ zone, crash, localPoint: [x, 0.5, 2], localNormal: [0, 0, 1], deltaV });

test('reports of one crash at one 0.5 m spot merge into the latest one with the largest delta-v', () => {
  const backlog = createDentBacklog();
  backlog.push(hit(0.0, 3));
  backlog.push(hit(0.1, 5));
  backlog.push(hit(0.2, 4));
  backlog.push(hit(1.2, 2));
  assert.equal(backlog.size, 2);
  const first = backlog.shift();
  assert.equal(first.deltaV, 5);
  assert.deepEqual(first.localPoint, [0.2, 0.5, 2]);
  assert.equal(backlog.shift().deltaV, 2);
  assert.equal(backlog.shift(), undefined);
});

test('a crumple report with a delta-v and no damage is queued; reports that cannot crush are not', () => {
  const backlog = createDentBacklog();
  backlog.push({ zone: 'front', crash: 3, localPoint: [0, 0.5, 2], localNormal: [0, 0, 1], deltaV: 1.4 });
  assert.equal(backlog.size, 1);
  backlog.clear();
  backlog.push({ zone: 'front', damage: 0.5 });
  backlog.push({ zone: 'front', localPoint: [0, 0, 0], damage: 0 });
  backlog.push({ zone: 'front', localPoint: [0, 0, 0], deltaV: 0 });
  assert.equal(backlog.size, 0);
});

test('crush and health reports share a spot while different crashes and crash-less hits stay separate', () => {
  const backlog = createDentBacklog();
  backlog.push({ ...hit(0, 3), zone: undefined });
  backlog.push({ ...hit(0, 3), damage: 0.01 });
  backlog.push(hit(0, 3, { crash: 2 }));
  backlog.push({ zone: 'left', localPoint: [0.9, 0.6, 0], damage: 0.1 });
  backlog.push({ zone: 'left', localPoint: [0.9, 0.6, 0], damage: 0.1 });
  assert.equal(backlog.size, 4);
  assert.equal(backlog.shift().damage, 0.01);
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
