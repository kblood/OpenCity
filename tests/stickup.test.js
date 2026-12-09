import assert from 'node:assert/strict';
import test from 'node:test';
import { STICKUP, createStickup, temperamentOf } from '../src/game/business/stickup.js';

const run = (stick, seconds, ctx, dt = 0.1) => {
  const events = [];
  let last = null;
  for (let t = 0; t < seconds; t += dt) { last = stick.step(dt, ctx); events.push(...last.events); }
  return { events, last };
};
const fresh = (kind = 'comply', id = 'shop') => { const s = createStickup({ seed: 7, id }); s.force(kind); return s; };

test('temperament is deterministic per clerk and robbery, and most clerks comply', () => {
  assert.equal(temperamentOf(1, 'a', 0), temperamentOf(1, 'a', 0));
  const kinds = { comply: 0, police: 0, hero: 0 };
  for (let i = 0; i < 4000; i++) kinds[temperamentOf(3, 'shop-' + i, i % 5)]++;
  assert.ok(kinds.comply / 4000 > 0.75, JSON.stringify(kinds));
  assert.ok(Math.abs(kinds.police / 4000 - STICKUP.policeChance) < 0.03, JSON.stringify(kinds));
  assert.ok(kinds.hero > 0 && kinds.hero < kinds.police);
});

test('a stick-up starts only after the clerk has been held in the sights, and a flicker does nothing', () => {
  const s = fresh();
  assert.equal(s.step(0.1, { state: 'idle', aimed: true }).aiming, false);
  s.step(0.1, { state: 'idle', aimed: false });
  assert.equal(s.step(0.2, { state: 'idle', aimed: true }).aiming, false);
  assert.equal(s.step(0.2, { state: 'idle', aimed: true }).aiming, true);
});

test('once filling, the clerk complies when the gun is lowered', () => {
  const s = fresh();
  s.step(0.4, { state: 'idle', aimed: true });
  const { last, events } = run(s, 6, { state: 'filling', aimed: false, robber: { distance: 2 } });
  assert.equal(last.aiming, true);
  assert.equal(s.stopped, null);
  assert.deepEqual(events, []);
});

test('a compliant clerk calls the police only after the payout, within the configured delay', () => {
  const s = fresh();
  run(s, 1, { state: 'filling', robber: { distance: 2 } });
  const { events } = run(s, STICKUP.afterCallS[1] + 1, { state: 'robbed' });
  assert.deepEqual(events, [{ type: 'call-police', when: 'after' }]);
});

test('a clerk who secretly calls does it while the robbery runs, once', () => {
  const s = fresh('police');
  const { events } = run(s, 5, { state: 'filling', robber: { distance: 2 } });
  assert.deepEqual(events.filter(e => e.type === 'call-police'), [{ type: 'call-police', when: 'during' }]);
  assert.equal(s.stopped, null, 'the bag still fills');
});

test('a hero stops the stick-up (no payout) and nothing else follows from the clerk', () => {
  const s = fresh('hero');
  const { events, last } = run(s, 5, { state: 'filling', robber: { distance: 2 } });
  assert.equal(events.filter(e => e.type === 'hero').length, 1);
  assert.equal(last.aiming, false);
  assert.equal(s.stopped, 'hero');
  assert.deepEqual(run(s, 15, { state: 'robbed' }).events, []);
});

test('knocked out, arrested or running off ends it; running off also gets a call', () => {
  for (const [robber, reason] of [[{ dead: true }, 'knocked-out'], [{ arrested: true }, 'arrested'], [{ distance: STICKUP.runOffM + 1 }, 'ran-off']]) {
    const s = fresh();
    run(s, 0.5, { state: 'filling', robber: { distance: 2 } });
    const { events, last } = run(s, 0.2, { state: 'filling', robber });
    assert.equal(last.aiming, false, reason);
    assert.equal(s.stopped, reason);
    assert.deepEqual(events.filter(e => e.type === 'stopped'), [{ type: 'stopped', reason }]);
    assert.equal(events.some(e => e.type === 'call-police'), reason === 'ran-off', reason);
    assert.equal(run(s, 15, { state: 'robbed' }).events.length, 0, 'no second call after ' + reason);
  }
});

test('the distance limit is generous: walking around the counter does not end it', () => {
  const s = fresh();
  const { last } = run(s, 4, { state: 'filling', robber: { distance: STICKUP.runOffM - 1 } });
  assert.equal(last.aiming, true);
});

test('a new robbery on the same clerk re-rolls and resets', () => {
  const s = createStickup({ seed: 5, id: 'x', count: (() => { let n = 0; return () => n; })() });
  run(s, 1, { state: 'filling', robber: { distance: 1 } });
  run(s, 12, { state: 'robbed' });
  s.step(0.1, { state: 'idle' });
  assert.equal(s.phase, 'idle');
});
