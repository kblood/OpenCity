import assert from 'node:assert/strict';
import test from 'node:test';
import { stepProjectile, throwVelocity } from '../src/game/combat/throwables.js';
import { weaponMove } from '../src/game/combat/melee.js';
import { zoomedFov } from '../src/game/camera.js';

const floor = (from, to) => {
  if (to[1] > 0 || from[1] < 0) return null;
  const fraction = from[1] / (from[1] - to[1]);
  return { point: from.map((value, i) => value + (to[i] - value) * fraction), normal: [0, 1, 0], fraction };
};

test('a thrown grenade arcs, bounces off the ground and comes to rest', () => {
  const grenade = { position: [0, 1.5, 0], velocity: throwVelocity([0, 0, -1], 15), resting: false };
  let peak = 0, bounced = false;
  for (let i = 0; i < 120 * 6 && !grenade.resting; i++) {
    const falling = grenade.velocity[1] < 0;
    stepProjectile(grenade, 1 / 120, floor);
    peak = Math.max(peak, grenade.position[1]);
    if (falling && grenade.velocity[1] > 0) bounced = true;
  }
  assert.ok(peak > 1.5, 'the loft lifts a level throw');
  assert.ok(bounced);
  assert.ok(grenade.resting);
  assert.ok(grenade.position[1] >= 0 && grenade.position[1] < .05);
  assert.ok(grenade.position[2] < -8 && grenade.position[2] > -40, `landed at ${grenade.position[2]}`);
});

test('a held bat hits harder and reaches further than a fist', () => {
  const jab = { damage: 11, impulse: 3.8, reach: 1.24, arc: .81 };
  const bat = weaponMove(jab, { damage: 1.35, reach: .55 });
  const knife = weaponMove(jab, { damage: 1.05, reach: .05 });
  assert.ok(bat.damage > knife.damage && knife.damage > jab.damage);
  assert.ok(bat.reach > knife.reach && knife.reach > jab.reach);
  assert.equal(bat.arc, undefined, 'only damage, impulse and reach change');
});

test('a 4x scope narrows the aiming field of view to a quarter of its tangent', () => {
  assert.equal(zoomedFov(46, 1), 46);
  const fov = zoomedFov(46, 4);
  const ratio = Math.tan((46 / 2) * Math.PI / 180) / Math.tan((fov / 2) * Math.PI / 180);
  assert.ok(Math.abs(ratio - 4) < 1e-9);
});
