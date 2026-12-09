import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCity } from '../src/game/city/generate.js';
import { COLLISION, createCityPhysics, FIXED_STEP } from '../src/game/physics.js';

for (const backend of ['cannon', 'jolt']) {
  test(`${backend} city physics supports the player capsule and tier changes`, async t => {
    const city = generateCity({ seed: 1704 });
    const physics = await createCityPhysics(city, { backend, tier: 'high' });
    t.after(() => physics.dispose());
    const { adapter } = physics;
    const [x, y, z] = city.spawns.player.position;
    const pose = { position: [x, y + 0.9, z] };
    const player = adapter.addBody({ type: 'capsule', radius: 0.34, height: 1.08 }, 75, pose, {
      fixedRotation: true, group: COLLISION.player,
    });
    adapter.applyImpulse(player, [0, 0, 10], [x, y + 1.3, z]);
    for (let i = 0; i < 30; i++) adapter.stepFixed(FIXED_STEP);
    assert.ok(Math.hypot(...adapter.velocity(player).angular) < 1e-6);
    const hit = adapter.raycast([x, y + 1, z], [x, y - 1, z], {
      group: COLLISION.player, mask: COLLISION.city,
    });
    assert.ok(hit?.normal[1] > 0.9);
    physics.setTier('MINIMAL');
    assert.ok(adapter.suspendBody(player));
    assert.ok(adapter.resumeBody(player, pose));
    assert.ok(adapter.pose(player).position.every((value, i) => Math.abs(value - pose.position[i]) < 1e-4));
  });
}

test('Jolt enables CCD for a fast body at a live MEDIUM tier', async t => {
  const physics = await createCityPhysics(generateCity({ seed: 1704 }), { backend: 'jolt', tier: 'low' });
  t.after(() => physics.dispose());
  const { adapter } = physics;
  adapter.addBody({ type: 'box', size: [0.02, 4, 10] }, 0, { position: [0, 30, 0] });
  const fast = adapter.addBody({ type: 'sphere', radius: 0.06 }, 1, { position: [-0.3, 30, 0] }, {
    velocity: [72, 0, 0], linearDamping: 0,
  });
  physics.setTier('MEDIUM');
  adapter.stepFixed(FIXED_STEP);
  assert.ok(adapter.pose(fast).position[0] < 0);
});

// P1: a car could drive through a traffic light. Every signal pole now has a static collider where the life view draws it,
// in the expanded city too (the poles sit in streamed tiles, like the bollards).
for (const [backend, expanded] of [['cannon', false], ['jolt', false], ['jolt', true]]) {
  test(`${backend}${expanded ? ' (expanded city)' : ''}: traffic signal poles are solid where they are drawn`, async t => {
    const { signalPoles } = await import('../src/game/props/layout.js');
    const city = generateCity({ seed: 1704, expanded });
    const poles = signalPoles(city);
    assert.ok(poles.length >= 16, `signal poles laid out (${poles.length})`);
    assert.equal(new Set(poles.map(pole => `${pole.x},${pole.z}`)).size, poles.length, 'one pole per corner');
    const physics = await createCityPhysics(city, { backend, tier: 'medium' });
    t.after(() => physics.dispose());
    const near = poles.filter(pole => Math.hypot(pole.x - city.spawns.player.position[0], pole.z - city.spawns.player.position[2]) < 60);
    assert.ok(near.length, 'a pole near the spawn (its tile is loaded)');
    for (const pole of near) {
      // A ray at bumper height across the corner, from the road side: it stops at the pole, not the building behind it.
      const from = [pole.x + pole.dx * 3, 0.6, pole.z + pole.dz * 3];
      const hit = physics.adapter.raycast(from, [pole.x - pole.dx * 3, 0.6, pole.z - pole.dz * 3], { group: COLLISION.vehicle, mask: COLLISION.city });
      assert.ok(hit, `the ray hits ${pole.id}`);
      assert.ok(Math.hypot(hit.point[0] - pole.x, hit.point[2] - pole.z) < 0.3, `${pole.id} hit at its pole (${hit.point.map(v => v.toFixed(2))})`);
    }
  });
}
