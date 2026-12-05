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
