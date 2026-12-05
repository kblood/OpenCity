// Car paint detail and contact shadows (GameSystems vehicle/paint.js, vehicle/contact-shadows.js): the CPU side. The look itself
// needs WebGL: tools/scratch-lab (paint=on, contact=on) and the GPU smokes draw it.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCarPaint } from '../src/vendor/extensions/vehicle/paint.js';
import { createContactShadows } from '../src/vendor/extensions/vehicle/contact-shadows.js';

// The shader three.js would hand onBeforeCompile for a physical material.
const physicalShader = () => ({
  uniforms: {},
  vertexShader: THREE.ShaderLib.physical.vertexShader,
  fragmentShader: THREE.ShaderLib.physical.fragmentShader,
});

test('paint detail patches paint once, carries over to clones, and adds one shared program variant', () => {
  const paint = createCarPaint({ THREE });
  const coat = new THREE.MeshPhysicalMaterial({ name: 'Paint_DeepPetrol', clearcoat: 1 });
  assert.equal(paint.wants(coat), true);
  assert.equal(paint.wants(new THREE.MeshPhysicalMaterial({ name: 'Glass' })), false);
  assert.equal(paint.wants(new THREE.MeshBasicMaterial({ name: 'Paint' })), false);
  const key = coat.customProgramCacheKey();
  assert.equal(paint.apply(coat), true);
  assert.equal(paint.apply(coat), false, 'a second apply changes nothing');
  assert.equal(coat.customProgramCacheKey(), `${key}|car-paint-detail`);

  const shader = physicalShader();
  coat.onBeforeCompile(shader);
  // Every injection point is a three.js chunk: a missing one would silently drop the detail.
  assert.match(shader.vertexShader, /varying vec3 vPaintP;/);
  assert.match(shader.vertexShader, /vPaintP = transformed;/);
  assert.match(shader.fragmentShader, /float ocPaintFoot = length\(fwidth\(vPaintP\)\)/);
  assert.match(shader.fragmentShader, /clearcoatNormal = ocPaintBump\(/);
  assert.equal(shader.uniforms.uPaintDetail, paint.uniforms.uPaintDetail);
  // The flakes come after the base normal is known, the peel after the clear coat's.
  const fragment = shader.fragmentShader;
  assert.ok(fragment.indexOf('#include <normal_fragment_maps>') < fragment.indexOf('ocPaintFoot ='));
  assert.ok(fragment.indexOf('#include <clearcoat_normal_fragment_maps>') < fragment.indexOf('clearcoatNormal = ocPaintBump'));

  // A clone (the scratch and damage layers clone paint) draws the same detail.
  const copy = coat.clone();
  assert.equal(copy.customProgramCacheKey(), `${key}|car-paint-detail`);
  const copied = physicalShader();
  copy.onBeforeCompile(copied);
  assert.equal(copied.fragmentShader, shader.fragmentShader);

  // The lower tiers turn it off through the uniform: no recompile.
  paint.detail = 0;
  assert.equal(shader.uniforms.uPaintDetail.value, 0);
});

test('paint detail chains whatever hook the material already had', () => {
  const paint = createCarPaint({ THREE });
  const coat = new THREE.MeshPhysicalMaterial({ name: 'Paint', clearcoat: 1 });
  let earlier = 0;
  coat.onBeforeCompile = shader => { earlier += 1; shader.fragmentShader += '\n// earlier hook'; };
  paint.apply(coat);
  const shader = physicalShader();
  coat.onBeforeCompile(shader);
  assert.equal(earlier, 1);
  assert.match(shader.fragmentShader, /earlier hook/);
  assert.match(shader.fragmentShader, /ocPaintFoot/);
  // Same wrapper, different hook underneath: a different program, never a shared one.
  const plain = new THREE.MeshPhysicalMaterial({ name: 'Paint', clearcoat: 1 });
  paint.apply(plain);
  assert.notEqual(plain.customProgramCacheKey(), coat.customProgramCacheKey());
  // A material's own key is kept under the paint's.
  const keyed = new THREE.MeshPhysicalMaterial({ name: 'Paint', clearcoat: 1 });
  keyed.customProgramCacheKey = () => 'own-key';
  paint.apply(keyed);
  assert.equal(keyed.customProgramCacheKey(), 'own-key|car-paint-detail');
});

test('contact shadows: one instance per upright car on the road, none for a car on its side or in the air', () => {
  const shadows = createContactShadows({ THREE, capacity: 3, strength: 0.6 });
  const upright = new THREE.Quaternion();
  shadows.begin();
  assert.equal(shadows.add({ position: [4, 0.3, -2], quaternion: upright, width: 1.8, length: 4.5, ground: 0.3 }), true);
  // On its side: none.
  const side = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
  assert.equal(shadows.add({ position: [0, 0, 0], quaternion: side, width: 1.8, length: 4.5 }), false);
  // High in the air: none; just off the ground: a fainter one.
  assert.equal(shadows.add({ position: [0, 0, 0], quaternion: upright, width: 1.8, length: 4.5, lift: 1.2 }), false);
  assert.equal(shadows.add({ position: [0, 0, 0], quaternion: upright, width: 1.8, length: 4.5, lift: 0.6 }), true);
  shadows.end();
  assert.equal(shadows.count, 2);
  const strength = shadows.mesh.geometry.getAttribute('aShadow');
  assert.ok(Math.abs(strength.getX(0) - 0.9) < 1e-6 && Math.abs(strength.getY(0) - 2.25) < 1e-6, 'half width, half length');
  assert.ok(Math.abs(strength.getZ(0) - 0.6) < 1e-6, 'full strength on the road');
  assert.ok(strength.getZ(1) > 0.01 && strength.getZ(1) < 0.6, 'fainter in the air');
  // On the road surface, just above it, and reaching past the body.
  const matrix = new THREE.Matrix4(), at = new THREE.Vector3(), turn = new THREE.Quaternion(), size = new THREE.Vector3();
  shadows.mesh.getMatrixAt(0, matrix);
  matrix.decompose(at, turn, size);
  assert.ok(Math.abs(at.y - 0.312) < 1e-6);
  assert.ok(size.x > 1.8 && size.z > 4.5);
  // Night: the sky's share drops, so does the shadow.
  shadows.level = 0.25;
  shadows.begin();
  shadows.add({ position: [0, 0, 0], quaternion: upright, width: 1.8, length: 4.5 });
  assert.ok(Math.abs(strength.getZ(0) - 0.15) < 1e-6);
  shadows.dispose();
});

test('contact shadows lie flat whatever the body pitch and roll, turned with the car, and stop at capacity', () => {
  const shadows = createContactShadows({ THREE, capacity: 2 });
  const yaw = 0.7;
  const body = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, yaw, 0.15, 'YXZ'));
  shadows.begin();
  shadows.add({ position: new THREE.Vector3(1, 0, 1), quaternion: body, width: 2, length: 4 });
  assert.equal(shadows.add({ position: [0, 0, 0], quaternion: [0, 0, 0, 1], width: 2, length: 4 }), true);
  assert.equal(shadows.add({ position: [0, 0, 0], quaternion: [0, 0, 0, 1], width: 2, length: 4 }), false, 'full');
  const matrix = new THREE.Matrix4(), at = new THREE.Vector3(), turn = new THREE.Quaternion(), size = new THREE.Vector3();
  shadows.mesh.getMatrixAt(0, matrix);
  matrix.decompose(at, turn, size);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(turn);
  assert.ok(up.y > 0.999999, 'flat on the road');
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(turn);
  const bodyForward = new THREE.Vector3(0, 0, 1).applyQuaternion(body);
  assert.ok(Math.abs(Math.atan2(forward.x, forward.z) - Math.atan2(bodyForward.x, bodyForward.z)) < 1e-6, 'turned with the car');
  shadows.dispose();
});
