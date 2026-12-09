import assert from 'node:assert/strict';
import test from 'node:test';
import { BLUNT_MAX_SPEED, BLUNT_MIN_SPEED, bluntGore, createBluntCooldown } from '../src/game/combat/impact-gore.js';
import { COMBAT_QUALITY } from '../src/game/combat/quality.js';

test('no blood below the blunt-impact speed threshold', () => {
  assert.equal(bluntGore(0, COMBAT_QUALITY.HIGH), null);
  assert.equal(bluntGore(BLUNT_MIN_SPEED - 0.01, COMBAT_QUALITY.HIGH), null);
  assert.equal(bluntGore(NaN, COMBAT_QUALITY.HIGH), null);
  assert.ok(bluntGore(BLUNT_MIN_SPEED, COMBAT_QUALITY.HIGH));
});

test('blood and decal size grow with impact speed and saturate', () => {
  const slow = bluntGore(4, COMBAT_QUALITY.HIGH);
  const mid = bluntGore(12, COMBAT_QUALITY.HIGH);
  const fast = bluntGore(BLUNT_MAX_SPEED, COMBAT_QUALITY.HIGH);
  const absurd = bluntGore(200, COMBAT_QUALITY.HIGH);
  assert.ok(slow.spray.count < mid.spray.count && mid.spray.count < fast.spray.count);
  assert.ok(slow.spray.speed < fast.spray.speed);
  assert.ok(slow.splat.size < mid.splat.size && mid.splat.size < fast.splat.size);
  assert.deepEqual(absurd, fast);
  assert.ok(fast.spray.count <= 24);
  assert.ok(fast.spray.spread > 0.6, 'blunt mist is wide, not a tight bullet jet');
});

test('quality tiers cap particles and decals', () => {
  assert.equal(bluntGore(20, COMBAT_QUALITY.MINIMAL), null);
  const low = bluntGore(20, COMBAT_QUALITY.LOW);
  assert.ok(low.spray.count <= COMBAT_QUALITY.LOW.blood);
  assert.ok(low.splat);
  // Particle budget nearly exhausted: only what fits is requested.
  const squeezed = bluntGore(20, COMBAT_QUALITY.LOW, { particles: COMBAT_QUALITY.LOW.blood - 3 });
  assert.equal(squeezed.spray.count, 3);
  // Budget exhausted: decal only, no particles.
  const full = bluntGore(20, COMBAT_QUALITY.LOW, { particles: COMBAT_QUALITY.LOW.blood });
  assert.equal(full.spray.count, 0);
  assert.ok(full.splat);
  // No decal budget and no particle room: nothing to do.
  assert.equal(bluntGore(20, { blood: 8, decals: 0 }, { particles: 8 }), null);
  assert.equal(bluntGore(20, { blood: 8, decals: 0 }).splat, null);
});

test('blood responses are rate limited per pedestrian', () => {
  const cooldown = createBluntCooldown(0.5);
  assert.equal(cooldown.ready('a', 10), true);
  assert.equal(cooldown.ready('a', 10.2), false);
  assert.equal(cooldown.ready('b', 10.2), true);
  assert.equal(cooldown.ready('a', 10.6), true);
  for (let i = 0; i < 100; i++) cooldown.ready(`p${i}`, 20 + i);
  cooldown.clear();
  assert.equal(cooldown.ready('a', 0), true);
});
