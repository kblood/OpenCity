import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createCaptureCamera } from '../src/game/replay/camera.js';
import { createReplayRecording } from '../src/game/replay/recording.js';

test('the replay finds sample brackets across ring wrap and keeps retired actors by value', () => {
  const root = new THREE.Object3D();
  const person = new THREE.Object3D();
  const state = { health: 1, wheels: [] };
  const visual = { root, replayPose: state, replayCore: { parts: {}, controls: {} }, modelId: 'aster_sedan', paint: '#35495a' };
  let live = true;
  const recording = createReplayRecording({
    vehicles: { replayVehicles(visit) { if (live) visit('car', visual); }, replayDebris: [] },
    player: { replayPose() {} }, burning: () => false,
    pedestrians: { replayPeople(visit) { if (live) visit('pedestrian-1', 17, person, null, null, 2, 'wander', 1); } },
  });
  recording.setTier('HIGH');
  for (let time = 0; time <= 30_000; time += 10) {
    root.position.x = time / 1000;
    person.position.z = time / 1000;
    recording.sample(time, root.position, 'car');
  }
  live = false;
  root.position.x = 1000;
  person.position.z = 1000;
  recording.sample(30_050, root.position, null, true);
  const clip = recording.session();
  assert.equal(clip.end - clip.start, 20_000);
  const { a, b, t } = clip.bracket(clip.start + 273);
  assert.ok(a.time < b.time && t > 0 && t < 1);
  assert.equal(a.cars[0].id, 'car');
  assert.ok(Math.abs(a.cars[0].position[0] - a.time / 1000) < .001);
  assert.equal(a.people[0].generation, 17);
  assert.ok(Math.abs(a.people[0].position[2] - a.time / 1000) < .001);
  assert.equal(clip.bracket(clip.end).b.carCount, 0);
  recording.setTier('MINIMAL');
  assert.equal(recording.session(), null);
});

test('the photo camera stops at a wall and stays in range', () => {
  const liveCamera = new THREE.PerspectiveCamera();
  liveCamera.position.set(0, 1, 0);
  const camera = liveCamera.clone();
  const focus = new THREE.Vector3();
  const layout = { chunks: [{ buildings: [{ center: [0, 2, -3], size: [10, 4, .5] }], surfaces: [] }], borders: [] };
  const control = createCaptureCamera(camera, layout, liveCamera, focus, false);
  const keys = new Set(['KeyW', 'ShiftLeft']);
  for (let i = 0; i < 10; i++) control.update(focus, 0, 0, keys, .1, 0);
  assert.ok(camera.position.z < -2.4 && camera.position.z > -2.57);
  keys.delete('KeyW');
  keys.add('KeyS');
  for (let i = 0; i < 30; i++) control.update(focus, 0, 0, keys, .1, 0);
  assert.ok(camera.position.distanceTo(new THREE.Vector3(0, 1.15, 0)) <= 24.00001);
  assert.ok(camera.position.z > 23.9);
});
