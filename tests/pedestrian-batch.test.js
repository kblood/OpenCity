import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createFigure, createPedestrianBatch, pedestrianUsesRig, setFigure } from '../src/game/combat/pedestrian-batch.js';
import { lookRandom, rollLook } from '../src/game/people/appearance.js';

test('a walking silhouette keeps independent world and limb transforms in the shared draw', () => {
  const scene = new THREE.Scene();
  const batch = createPedestrianBatch(scene, 2);
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader };
  batch.mesh.material.onBeforeCompile(shader);
  const bones = shader.uniforms.pedestrianBones.value;
  const { data } = bones.image;
  const actor = x => ({
    root: Object.assign(new THREE.Group(), { name: `actor-${x}` }),
    proxy: new THREE.Object3D(),
    legs: Array.from({ length: 2 }, () => ({ mesh: new THREE.Object3D() })),
    arms: Array.from({ length: 2 }, () => ({ pivot: new THREE.Object3D(), mesh: new THREE.Object3D() })),
    figure: setFigure(createFigure(), rollLook(lookRandom(x))),
  });
  const left = actor(1), right = actor(2);
  left.root.position.x = 1;
  right.root.position.x = 2;
  right.proxy.position.y = -.25;
  left.legs[0].mesh.position.z = .5;
  right.arms[1].pivot.position.x = .25;
  right.arms[1].mesh.position.y = -.5;
  scene.add(left.root, right.root);

  batch.begin();
  batch.add(left);
  batch.add(right);
  batch.finish();
  assert.equal(batch.mesh.count, 2);
  const matrix = new THREE.Matrix4();
  batch.mesh.getMatrixAt(1, matrix);
  assert.deepEqual(matrix.elements.slice(12, 15), [2, -.25, 0]);
  assert.deepEqual([...data.slice(12, 15)], [0, 0, .5]);
  assert.deepEqual([...data.slice(124, 127)], [.25, -.5, 0]);
  const version = bones.version;
  batch.begin();
  batch.add(left);
  batch.add(right);
  batch.finish();
  assert.equal(bones.version, version);
  batch.dispose();
  assert.equal(batch.mesh.parent, null);
});

test('pedestrian detail has separate entry and exit distances and keeps interaction rigs', () => {
  assert.equal(pedestrianUsesRig(12.9, 13, false, false), true);
  assert.equal(pedestrianUsesRig(13.5, 13, false, false), false);
  assert.equal(pedestrianUsesRig(13.5, 13, true, false), true);
  assert.equal(pedestrianUsesRig(14.5, 13, true, false), false);
  assert.equal(pedestrianUsesRig(30, 13, false, true), true);
});
