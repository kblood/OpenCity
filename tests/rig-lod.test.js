import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createRigLODs, rigLevel } from '../src/game/people/rig-lod.js';
import { simplifierReady } from '../src/vendor/extensions/lod/index.js';

test('rig LOD levels follow the rig distance with hysteresis', () => {
  assert.equal(rigLevel(5, 30), 0);
  assert.equal(rigLevel(12.5, 30), 0, 'LOD 1 is taken 10 % past 12 m');
  assert.equal(rigLevel(13.5, 30), 1);
  assert.equal(rigLevel(11.5, 30, 1), 1, 'and kept until 10 % inside it');
  assert.equal(rigLevel(10.5, 30, 1), 0);
  assert.equal(rigLevel(25, 30, 1), 2);
  assert.equal(rigLevel(20.5, 30, 2), 2);
  assert.equal(rigLevel(5, 9), 1, 'MINIMAL rigs reach LOD 1 at 3.6 m');
});

test('a rig swaps to index-only levels of the same skinned geometry and back', async () => {
  await simplifierReady();
  const geometry = new THREE.SphereGeometry(0.5, 64, 48);
  const count = geometry.attributes.position.count;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(count * 4).fill(0.25), 4));
  const bone = new THREE.Bone();
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
  mesh.add(bone);
  mesh.bind(new THREE.Skeleton([bone]));
  const teeth = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.02, 0.02), new THREE.MeshStandardMaterial());
  teeth.name = 'Teeth';
  const root = new THREE.Group().add(mesh, teeth);
  const lods = createRigLODs({ budget: 1 });
  lods.begin();
  assert.ok(lods.set(root, 2));
  assert.equal(teeth.visible, false, 'mouth parts are LOD 0 only');
  assert.notEqual(mesh.geometry, geometry);
  assert.equal(mesh.geometry.attributes.skinWeight, geometry.attributes.skinWeight, 'skin weights are shared, not copied');
  assert.equal(mesh.geometry.attributes.position, geometry.attributes.position);
  assert.ok(mesh.geometry.index.count < geometry.index.count * 0.5, `fewer triangles: ${mesh.geometry.index.count / 3}`);
  assert.equal(mesh.skeleton.bones[0], bone);
  assert.ok(lods.set(root, 0));
  assert.equal(mesh.geometry, geometry);
  assert.equal(teeth.visible, true);
});

test('built() says whether a rig already has its levels, so a bake can take one that builds nothing', async () => {
  await simplifierReady();
  const rig = () => new THREE.Group().add(new THREE.Mesh(new THREE.SphereGeometry(0.5, 32, 24), new THREE.MeshStandardMaterial()));
  const [first, second] = [rig(), rig()];
  const lods = createRigLODs({ budget: 2 });
  lods.begin();
  assert.equal(lods.built(first), false);
  assert.ok(lods.set(first, 1));
  assert.equal(lods.built(first), true, 'built at its first level, all levels at once');
  assert.ok(lods.set(first, 0));
  assert.equal(lods.built(first), true, 'and kept back at level 0');
  assert.equal(lods.built(second), false, 'levels are per rig');
  assert.equal(lods.built(new THREE.Group()), false, 'a root without meshes has nothing built');
});

test('a rig level carries its morphs applied (no second morph texture), at the weights the rig had', async () => {
  await simplifierReady();
  const geometry = new THREE.SphereGeometry(0.5, 48, 32);
  const count = geometry.attributes.position.count;
  geometry.morphAttributes.position = [new THREE.Float32BufferAttribute(new Float32Array(count * 3).fill(0.2), 3)];
  geometry.morphTargetsRelative = true;
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  mesh.updateMorphTargets();
  mesh.morphTargetInfluences[0] = 1;
  const root = new THREE.Group().add(mesh);
  const lods = createRigLODs({ budget: 1 });
  lods.begin();
  assert.ok(lods.set(root, 1));
  assert.equal(mesh.geometry.morphAttributes.position, undefined);
  assert.ok(Math.abs(mesh.geometry.attributes.position.getX(0) - geometry.attributes.position.getX(0) - 0.2) < 1e-6);
  assert.ok(lods.set(root, 0));
  assert.equal(mesh.geometry, geometry, 'back to the morphing source');
});

test('warm() builds a rig\'s levels outside the budget and poses it at one until put back', async () => {
  await simplifierReady();
  const source = new THREE.SphereGeometry(0.5, 32, 24);
  const teeth = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.02, 0.02), new THREE.MeshStandardMaterial());
  teeth.name = 'Teeth';
  const mesh = new THREE.Mesh(source, new THREE.MeshStandardMaterial());
  const root = new THREE.Group().add(mesh, teeth);
  const lods = createRigLODs({ budget: 0, link: () => { throw new Error('a warmed rig is linked by its warm-up'); } });
  lods.begin();
  const restore = lods.warm(root, 1);
  assert.equal(typeof restore, 'function');
  assert.equal(lods.built(root), true, 'built though the frame budget is spent');
  assert.equal(mesh.geometry.userData.lodOf, source, 'posed at the level for the warm-up draw');
  assert.equal(teeth.visible, false);
  assert.equal(lods.level(root), 0, 'its level is still the one the game set');
  restore();
  assert.equal(mesh.geometry, source, 'put back');
  assert.equal(teeth.visible, true);
  assert.ok(lods.set(root, 1), 'a later set needs no build and no link');
  assert.equal(mesh.geometry.userData.lodOf, source);
});
