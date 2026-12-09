import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera, Vector3 } from 'three';
import { createFollowCamera, createVehicleOrbit, VEHICLE_ORBIT } from '../src/game/camera.js';

const still = { x: 0, y: 0 };

test('vehicle orbit wraps yaw, clamps pitch and clears with a seat or input reset', () => {
  const orbit = createVehicleOrbit();
  const { sensitivity, minPitch, maxPitch, neutralPitch } = VEHICLE_ORBIT;
  orbit.update(0, 0, { x: -(Math.PI + 0.3) / sensitivity, y: 1000 }, false);
  assert.ok(Math.abs(orbit.yaw - (-Math.PI + 0.3)) < 1e-10);
  assert.equal(orbit.pitch, maxPitch);
  orbit.update(16, 0, { x: 0, y: -1000 }, false);
  assert.equal(orbit.pitch, minPitch);
  assert.equal(orbit.reset(), true);
  assert.equal(orbit.yaw, 0);
  assert.equal(orbit.pitch, neutralPitch);
  assert.equal(orbit.animating, false);
  assert.equal(orbit.wakeAt, Infinity);
});

test('recenter starts after the last input, begins sooner in reverse at speed and settles exactly', () => {
  const stopped = createVehicleOrbit();
  const fast = createVehicleOrbit();
  const { stoppedDelayMs, fastDelayMs, fastSpeed, neutralPitch } = VEHICLE_ORBIT;
  for (const [orbit, speed, delay] of [[stopped, 0, stoppedDelayMs], [fast, -fastSpeed, fastDelayMs]]) {
    orbit.update(0, speed, { x: 100, y: 40 }, false);
    orbit.update(400, speed, { x: 100, y: 40 }, false);
    const deadline = 400 + delay;
    assert.equal(orbit.wakeAt, deadline);
    assert.equal(orbit.update(deadline - 1, speed, still, false), false);
    assert.equal(orbit.animating, false);
    assert.equal(orbit.update(deadline + 100, speed, still, false), true);
    assert.equal(orbit.animating, true);
    assert.equal(orbit.wakeAt, Infinity);
  }
  assert.ok(Math.abs(fast.yaw) < Math.abs(stopped.yaw));
  for (let now = 400 + fastDelayMs + 200; now <= 400 + fastDelayMs + 1500; now += 100) {
    fast.update(now, 0, still, false);
  }
  assert.equal(fast.yaw, 0);
  assert.equal(fast.pitch, neutralPitch);
  assert.equal(fast.animating, false);
  assert.equal(fast.wakeAt, Infinity);
});

test('look-back holds the reverse view, pauses the deadline and blends back across the yaw seam', () => {
  const orbit = createVehicleOrbit();
  const { sensitivity, neutralPitch, stoppedDelayMs } = VEHICLE_ORBIT;
  orbit.update(0, 0, { x: (Math.PI - 0.4) / sensitivity, y: 60 }, false);
  const yaw = orbit.yaw;
  const pitch = orbit.pitch;
  orbit.update(1000, 0, still, true);
  orbit.update(3950, 0, { x: -110, y: 100 }, true);
  assert.equal(orbit.yaw, Math.PI);
  assert.equal(orbit.pitch, neutralPitch);
  assert.equal(orbit.animating, false);
  assert.equal(orbit.wakeAt, Infinity);
  orbit.update(4000, 0, still, false);
  assert.ok(orbit.yaw > -Math.PI && orbit.yaw < yaw, 'release crosses the seam toward the saved yaw');
  assert.equal(orbit.animating, true);
  for (let now = 4100; now <= 5000; now += 100) orbit.update(now, 0, still, false);
  assert.equal(orbit.yaw, yaw);
  assert.equal(orbit.pitch, pitch);
  assert.equal(orbit.wakeAt, stoppedDelayMs + 3000);
});

test('a seated orbit pulls inside the boom immediately beside a building and eases back out', () => {
  const camera = new PerspectiveCamera(59);
  const origin = new Vector3();
  const rig = createFollowCamera(camera, {
    chunks: [{ buildings: [{ center: [-3, 2, 0], size: [1, 6, 6] }] }], borders: [],
  });
  const pitch = VEHICLE_ORBIT.neutralPitch;
  const drive = { speed: 0 };
  rig.update(origin, 0, pitch, 1 / 60, drive);
  const clearDistance = rig.distance;
  assert.equal(rig.obstructed, false);

  rig.update(origin, Math.PI / 2, pitch, 1 / 60, drive);
  const pulledIn = rig.distance;
  assert.equal(rig.sweeps, 1);
  assert.equal(rig.obstructed, true);
  assert.ok(pulledIn < clearDistance / 2);
  assert.ok(camera.position.x > -2.24, 'camera clears the padded wall');

  rig.update(origin, 0, pitch, 1 / 60, drive);
  assert.equal(rig.obstructed, false);
  assert.equal(rig.settling, true);
  assert.ok(rig.distance > pulledIn && rig.distance < clearDistance);
  rig.update(origin, 0, pitch, 1 / 60, drive);
  assert.equal(rig.sweeps, 0, 'returning along the same clear ray reuses the collision result');
});
