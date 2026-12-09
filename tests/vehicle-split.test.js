import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { vehicleDamageRigs } from '../src/game/vehicles/damage-rigs.js';
import { PARKING_WEIGHTS, vehicleModel } from '../src/game/vehicles/catalog.js';
import { vehicleModelFile, vehicleVisualNodes } from '../src/vendor/extensions/vehicle/visuals.js';
import { parseGlb } from '../tools/vehicle-rig/glb.mjs';
import { clipTriangles } from '../tools/vehicle-rig/clip.mjs';

test('clipping splits a straddling triangle on the plane and keeps its area', () => {
  const attributes = { POSITION: { data: new Float32Array([-1, 0, 0, 1, 0, 0, 0, 1, 0]), width: 3 } };
  const { attributes: out, indices } = clipTriangles(attributes, [0, 1, 2], [{ n: [1, 0, 0], d: 0 }]);
  assert.ok(indices.length > 3 && indices.length % 3 === 0);
  const point = id => Array.from(out.POSITION.data.subarray(id * 3, id * 3 + 3));
  let area = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]].map(point);
    area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
    const xs = [a, b, c].map(v => v[0]);
    assert.ok(Math.min(...xs) >= -1e-6 || Math.max(...xs) <= 1e-6, 'no triangle crosses the plane');
  }
  assert.ok(Math.abs(area - 1) < 1e-6);
});

const assets = new URL('../public/vehicle-assets/', import.meta.url);
for (const [id, rig] of Object.entries(vehicleDamageRigs)) {
  const file = new URL(`${id}.glb`, assets);
  test(`${id} rig names bumpers, lamps and panes that exist in the synced GLB`, { skip: !existsSync(file) }, () => {
    const names = new Set(parseGlb(readFileSync(file)).json.nodes.map(node => node.name));
    const bumpers = rig.parts.filter(part => part.node.startsWith('Bumper_'));
    assert.deepEqual(bumpers.map(part => part.node), ['Bumper_Front', 'Bumper_Rear']);
    for (const part of rig.parts) {
      if (/^(Bumper_|Lamp_(Head|Tail)_|Glass_(Windshield|Rear))/.test(part.node)) {
        assert.ok(names.has(part.node), `${id} is missing ${part.node}`);
      }
    }
  });
}

// The runtime refuses a model level that lacks any node it looks up (createVehicleVisualLOD) and drives the car one level
// coarser: every lamp channel, seat and cargo marker at LOD0. A car that loses one only shows it in the browser console.
for (const [id] of PARKING_WEIGHTS) {
  const { definition } = vehicleModel(id);
  for (const lod of [0, 1, 2]) {
    const file = new URL(vehicleModelFile(definition, lod), assets);
    test(`${id} LOD${lod} carries every node the runtime looks up`, { skip: !existsSync(file) }, () => {
      const names = new Set(parseGlb(readFileSync(file)).json.nodes.map(node => node.name));
      const missing = vehicleVisualNodes(definition, lod).filter(name => !names.has(name));
      assert.deepEqual(missing, [], `${id} LOD${lod} is missing ${missing.join(', ')}`);
    });
  }
}
