import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createStaticInstances } from '../src/vendor/extensions/static-instances/index.js';

test('cell instances restore all four levels with stable bounds', () => {
  const parent = new THREE.Group();
  const geometry = new THREE.BoxGeometry();
  const material = new THREE.MeshStandardMaterial();
  const instance = (x, level, color) => ({
    matrix: new THREE.Matrix4().makeTranslation(x, 1, 1), color: new THREE.Color(color), level,
  });
  const batches = createStaticInstances({ THREE, parent, geometry, material, cellSize: 64, levelCount: 4, instances: [
    instance(2, 3, 0xff0000), instance(1, 0, 0x00ff00), instance(3, 2, 0x0000ff), instance(-1, 1, 0xffffff),
  ] });
  const [near, far] = parent.children;
  assert.equal(parent.children.length, 2);
  assert.equal(near.geometry, far.geometry);
  assert.equal(near.material, far.material);
  const color = new THREE.Color();
  near.getColorAt(0, color);
  assert.equal(color.getHex(), 0x00ff00);
  const bounds = near.boundingSphere.clone();
  for (const [level, count, farVisible] of [[0, 1, false], [1, 1, true], [2, 2, true], [3, 3, true], [0, 1, false]]) {
    batches.setLevel(level);
    assert.equal(near.count, count);
    assert.equal(far.visible, farVisible);
    assert.deepEqual(near.boundingSphere, bounds);
  }
  batches.dispose();
  assert.equal(parent.children.length, 0);
  geometry.dispose();
  material.dispose();
});
