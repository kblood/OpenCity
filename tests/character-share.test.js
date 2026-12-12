// MEM-1: character-cc parses each GLB once and instances it per character (GameSystems extensions/character-cc/share.js).
// Synthetic skinned templates stand in for base_body.glb: no GLB, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  bakeMorphs, loadTemplate, clearTemplates, instanceGeometry, instanceScene, instanceMesh, disposeInstanceGeometry, rebake,
  influencesFor, isBaked, prepareParts, sharedUsers, markShared,
} from '../src/vendor/extensions/character-cc/share.js';
import { createResourceOwner } from '../src/vendor/extensions/character-cc/lifecycle.js';
import { bindToSkeleton } from '../src/vendor/extensions/character-cc/vendor/cc/character.js';
import { qualityFor } from '../src/vendor/extensions/character-cc/index.js';

function skinnedTemplate(name = 'Body', boneNames = ['root', 'head']) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Array(12).fill(0).map((_, i) => (i % 4 ? 0 : 1)), 4));
  geometry.setIndex([0, 1, 2]);
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = [
    new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3),
    new THREE.Float32BufferAttribute([2, 0, 0, 0, 0, 0, 0, 0, 0], 3),
  ];
  geometry.morphAttributes.normal = [
    new THREE.Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0], 3),
    new THREE.Float32BufferAttribute(new Array(9).fill(0), 3),
  ];
  const map = new THREE.Texture();
  const material = new THREE.MeshStandardMaterial({ name: 'Skin', map });
  const bones = boneNames.map(n => Object.assign(new THREE.Bone(), { name: n }));
  for (let i = 1; i < bones.length; i++) bones[0].add(bones[i]);
  const mesh = new THREE.SkinnedMesh(geometry, material);
  mesh.name = name;
  mesh.morphTargetDictionary = { up: 0, wide: 1 };
  mesh.morphTargetInfluences = [1, 1];
  const scene = new THREE.Group();
  scene.add(bones[0], mesh);
  scene.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones));
  return { scene, mesh, map };
}

test('bakeMorphs applies relative targets at their weights and renormalises normals', () => {
  const { mesh } = skinnedTemplate();
  const baked = bakeMorphs(mesh.geometry, [0.5, 0.25]);
  assert.deepEqual([...baked.position.slice(0, 3)], [0.5, 0.5, 0]);
  assert.deepEqual([...baked.position.slice(3, 6)], [1, 0.5, 0]);
  const n = baked.normal.slice(0, 3);
  assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-6);
  assert.ok(n[0] > 0.4 && n[2] > 0.8);
  assert.deepEqual(bakeMorphs(new THREE.BoxGeometry(), [1]), {});
});

test('instance geometry shares the template attributes; a baked one owns position/normal and has no morph targets', () => {
  const { mesh } = skinnedTemplate();
  const source = mesh.geometry;
  const live = instanceGeometry(source);
  assert.equal(live.attributes.position, source.attributes.position);
  assert.equal(live.attributes.skinIndex, source.attributes.skinIndex);
  assert.equal(live.morphAttributes, source.morphAttributes);
  assert.equal(live.index, source.index);
  live.setIndex([0, 2, 1]);
  assert.deepEqual([...source.index.array], [0, 1, 2], 'a character changing its index leaves the template alone');
  const baked = instanceGeometry(source, influencesFor(mesh, { up: 1 }));
  assert.ok(isBaked(baked));
  assert.notEqual(baked.attributes.position, source.attributes.position);
  assert.equal(baked.attributes.uv, source.attributes.uv);
  assert.equal(baked.attributes.skinWeight, source.attributes.skinWeight);
  assert.deepEqual(Object.keys(baked.morphAttributes), []);
  assert.equal(baked.attributes.position.getY(0), 1);
  const before = baked.attributes.position;
  assert.equal(rebake(baked, influencesFor(mesh, { up: 0, wide: 1 })), true);
  assert.equal(baked.attributes.position, before, 're-bake writes in place');
  assert.equal(baked.attributes.position.getX(0), 2);
  assert.equal(rebake(baked, influencesFor(mesh, { up: 0, wide: 1 })), false, 'same influences: no work');
});

test('disposing an instance geometry never frees what it shares with the template', () => {
  const { mesh } = skinnedTemplate();
  const source = mesh.geometry;
  const baked = instanceGeometry(source, [1, 0]);
  let disposed = 0;
  baked.addEventListener('dispose', () => {
    disposed++;
    // three.js frees the GPU buffers of the attributes still on the geometry at this point.
    assert.equal(baked.attributes.skinIndex, undefined);
    assert.equal(baked.index, null);
    assert.ok(baked.attributes.position, 'the baked position is the instance\'s own');
  });
  disposeInstanceGeometry(baked);
  assert.equal(disposed, 1);
  assert.ok(source.attributes.skinIndex && source.index && source.morphAttributes.position.length === 2);
});

test('instanceScene: one skeleton per character with its own bind inverses; parts bound to it', () => {
  const body = skinnedTemplate('Body');
  const eyes = new THREE.SkinnedMesh(body.mesh.geometry.clone(), new THREE.MeshStandardMaterial({ name: 'Eye' }));
  eyes.name = 'Eyes';
  eyes.morphTargetDictionary = { up: 0, wide: 1 }; eyes.morphTargetInfluences = [0, 0];
  body.scene.add(eyes);
  eyes.bind(new THREE.Skeleton(body.mesh.skeleton.bones));
  prepareParts(body.mesh, [body.mesh, eyes], body.mesh.skeleton, body.mesh.bindMatrix, bindToSkeleton);
  const a = instanceScene(body.scene, body.mesh, template => influencesFor(template, { up: 1 }));
  const b = instanceScene(body.scene, body.mesh, () => null);
  assert.equal(a.meshes.length, 2);
  assert.ok(a.meshes.every(m => m.skeleton === a.body.skeleton));
  assert.notEqual(a.body.skeleton, b.body.skeleton);
  assert.notEqual(a.body.skeleton.boneInverses[0], b.body.skeleton.boneInverses[0]);
  assert.notEqual(a.body.skeleton.boneInverses[0], body.mesh.skeleton.boneInverses[0]);
  a.body.skeleton.boneInverses[1].makeTranslation(5, 0, 0);
  assert.equal(b.body.skeleton.boneInverses[1].elements[12], body.mesh.skeleton.boneInverses[1].elements[12]);
  assert.equal(a.body.morphTargetInfluences, undefined, 'baked: no morph targets');
  assert.deepEqual(b.body.morphTargetInfluences, [0, 0], 'live: morphs reset to the neutral rest');
  assert.notEqual(a.body.material, body.mesh.material, 'materials are per character');
  assert.equal(a.body.material.map, body.mesh.material.map, 'textures are shared');
  assert.equal(a.body.geometry.attributes.uv, body.mesh.geometry.attributes.uv);
});

test('prepareParts remaps a garment to the body bone order once; instances bind without remapping again', () => {
  const body = skinnedTemplate('Body', ['root', 'head']);
  const shirt = skinnedTemplate('Shirt', ['head', 'root']);
  const before = [...shirt.mesh.geometry.attributes.skinIndex.array];
  prepareParts(shirt, [shirt.mesh], body.mesh.skeleton, body.mesh.bindMatrix, bindToSkeleton);
  const once = [...shirt.mesh.geometry.attributes.skinIndex.array];
  assert.notDeepEqual(once, before);
  prepareParts(shirt, [shirt.mesh], body.mesh.skeleton, body.mesh.bindMatrix, bindToSkeleton);
  assert.deepEqual([...shirt.mesh.geometry.attributes.skinIndex.array], once, 'second call is a no-op');
  const character = instanceScene(body.scene, body.mesh, () => null);
  const mesh = instanceMesh(shirt.mesh, character.body.skeleton, character.body.bindMatrix, [0, 0]);
  assert.equal(mesh.skeleton, character.body.skeleton);
  assert.deepEqual([...shirt.mesh.geometry.attributes.skinIndex.array], once);
});

test('resource owners ref-count shared template textures and dispose their own resources', () => {
  const { scene, mesh, map } = skinnedTemplate();
  markShared(map);
  let mapDisposed = 0;
  map.addEventListener('dispose', () => mapDisposed++);
  const owners = [createResourceOwner(), createResourceOwner()];
  const characters = owners.map(owner => {
    const character = instanceScene(scene, mesh, () => [1, 0]);
    owner.track(character.root);
    return character;
  });
  assert.equal(sharedUsers(map), 2);
  let geometryDisposed = 0, materialDisposed = 0;
  characters[0].body.geometry.addEventListener('dispose', () => geometryDisposed++);
  characters[0].body.material.addEventListener('dispose', () => materialDisposed++);
  owners[0].dispose();
  assert.equal(mapDisposed, 0, 'still used by the second character');
  assert.equal(geometryDisposed, 1);
  assert.equal(materialDisposed, 1);
  assert.ok(mesh.geometry.attributes.skinIndex, 'template intact');
  owners[0].dispose();
  assert.equal(sharedUsers(map), 1);
  owners[1].dispose();
  assert.equal(mapDisposed, 1, 'the last user frees the GPU copy');
  assert.equal(sharedUsers(map), 0);
});

test('loadTemplate parses a URL once; a failed load is retried', async () => {
  clearTemplates();
  let parses = 0;
  const load = async href => { parses++; if (href.endsWith('bad.glb') && parses < 3) throw new Error('404'); return { scene: new THREE.Group() }; };
  const [a, b] = await Promise.all([loadTemplate('x://a.glb', load), loadTemplate('x://a.glb', load)]);
  assert.equal(a, b);
  assert.equal(parses, 1);
  await assert.rejects(loadTemplate('x://bad.glb', load));
  const ok = await loadTemplate('x://bad.glb', load);
  assert.ok(ok.gltf.scene);
  clearTemplates();
});

test('qualityFor: NPCs bake their slider morphs, the player keeps live morphs', () => {
  assert.equal(qualityFor('low', 'npc').morphs, 'baked');
  assert.equal(qualityFor('low', 'player').morphs, 'live');
  assert.equal(qualityFor('low', 'npc', { morphs: 'live' }).morphs, 'live');
});
