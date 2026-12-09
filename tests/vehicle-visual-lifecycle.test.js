import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createVehicleVisualLOD, vehicleVisualNodes } from '../src/vendor/extensions/vehicle/visuals.js';
import { vehicleModel } from '../src/game/vehicles/catalog.js';

const { definition } = vehicleModel('vireo_coupe');

// A minimal model that satisfies the binder: every required node, wheel pivots under steer pivots, one Paint material.
function fakeModel(lod) {
  const root = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ name: 'Paint' });
  const geometry = new THREE.BoxGeometry();
  const make = name => {
    const node = name === 'Body' ? new THREE.Mesh(geometry, paint) : new THREE.Group();
    node.name = name;
    return node;
  };
  const nodes = new Map(vehicleVisualNodes(definition, lod).map(name => [name, make(name)]));
  for (const label of ['FL', 'FR', 'RL', 'RR']) {
    const steer = nodes.get(`Steer_${label}`), wheel = nodes.get(`Wheel_${label}`);
    steer.add(wheel);
    root.add(steer);
    if (lod === 0) wheel.add(nodes.get(`Tire_${label}`));
  }
  for (const [name, node] of nodes) if (!node.parent) root.add(node);
  return { root, paint, geometry };
}

function harness() {
  const loads = [], released = [], pending = [];
  const parent = new THREE.Group();
  const visual = createVehicleVisualLOD({
    definition, THREE, parent,
    load(file, lod) {
      const model = fakeModel(lod);
      loads.push(model);
      const gate = pending.shift();
      return gate ? gate.then(() => model.root) : Promise.resolve(model.root);
    },
    release: root => released.push(root),
  });
  return { visual, parent, loads, released, pending };
}

const paintClone = visual => visual.root.getObjectByName('Body').material;

test('swapping LOD releases the previous root and disposes its per-instance paint clone', async () => {
  const { visual, parent, loads, released } = harness();
  await visual.setLOD(0);
  const first = visual.root, clone = paintClone(visual);
  assert.notEqual(clone, loads[0].paint, 'paint is cloned per instance so tint does not leak into the shared model');
  let disposed = 0;
  clone.addEventListener('dispose', () => disposed++);
  await visual.setLOD(1);
  assert.equal(disposed, 1);
  assert.deepEqual(released, [first]);
  assert.equal(parent.children.length, 1);
  assert.equal(loads[0].paint.name, 'Paint');
  assert.equal(loads[0].geometry.type, 'BoxGeometry');
});

test('dispose removes the root, releases it once and disposes the paint clone', async () => {
  const { visual, parent, released } = harness();
  await visual.setLOD(0);
  const root = visual.root, clone = paintClone(visual);
  let disposed = 0;
  clone.addEventListener('dispose', () => disposed++);
  visual.dispose();
  visual.dispose();
  assert.equal(disposed, 1);
  assert.deepEqual(released, [root]);
  assert.equal(parent.children.length, 0);
  await assert.rejects(visual.setLOD(1), /disposed/);
});

test('a load that resolves after dispose is released and never attached', async () => {
  const { visual, parent, loads, released, pending } = harness();
  let open;
  pending.push(new Promise(resolve => { open = resolve; }));
  const request = visual.setLOD(0);
  visual.dispose();
  open();
  assert.equal(await request, false);
  assert.equal(parent.children.length, 0);
  assert.deepEqual(released, [loads[0].root]);
});

test('a stale LOD request is released when a newer request wins', async () => {
  const { visual, parent, loads, released, pending } = harness();
  let open;
  pending.push(new Promise(resolve => { open = resolve; }));
  const stale = visual.setLOD(0);
  const fresh = visual.setLOD(1);
  open();
  assert.equal(await stale, false);
  assert.equal(await fresh, true);
  assert.equal(visual.lod, 1);
  assert.deepEqual(released, [loads[0].root]);
  assert.equal(parent.children.length, 1);
});
