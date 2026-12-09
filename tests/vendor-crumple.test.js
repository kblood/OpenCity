import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';

// Goal A3 was once committed on the game side while src/vendor still held the old radial dent (the GameSystems branch was never
// merged), so no car visibly dented. The synced vendor must carry the model-agnostic crumple and the per-mesh dent jobs.
const vendor = new URL('../src/vendor/extensions/vehicle-damage/', import.meta.url);

test('the synced vehicle-damage has the crumple deformer and per-mesh dent jobs', async () => {
  assert.ok(existsSync(new URL('crumple.js', vendor)), 'src/vendor lacks vehicle-damage/crumple.js: run npm run sync against a GameSystems main with A3');
  const THREE = await import('three');
  const { createDamageVisual } = await import(new URL('visuals.js', vendor));
  // Any model, no rig: a plain box crumples where it is hit, through the jobs the game's dent queue runs.
  const root = new THREE.Group();
  const geometry = new THREE.BoxGeometry(1.8, 1.4, 4.4, 10, 8, 20);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  mesh.position.y = 0.7;
  root.add(mesh);
  const visual = createDamageVisual({ THREE, root, quality: 'MEDIUM' });
  const contact = { localPoint: [0, 0.7, 2.2], localNormal: [0, 0, 1], deltaV: 6, crash: 1, zone: 'front' };
  visual.apply(contact, {}, true, {}, { deform: false });
  assert.equal(mesh.geometry, geometry, 'vendor apply() must leave geometry to the queue when deform is false');
  const jobs = visual.dentJobs(contact);
  assert.ok(jobs.length > 0);
  for (const job of jobs) job();
  const before = geometry.attributes.position, after = mesh.geometry.attributes.position;
  let peak = 0;
  for (let i = 0; i < before.count; i++) peak = Math.max(peak, before.getZ(i) - after.getZ(i));
  assert.ok(peak > 0.1, `a 6 m/s frontal crash pushes the nose in (${peak.toFixed(3)} m)`);
  visual.dispose();
});
