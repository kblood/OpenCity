// R4-5: the city tiles are built off the main thread (city/tile-build.js in city/tile-worker.js). Same seed, same city: the
// buffers the view draws must stay bit-identical to the synchronous build before R4-5 (master 74fba815), on both paths.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene } from 'three';
import { generateLegacyWorld } from '../src/game/city/legacy-world.js';
import { createTileBuilder } from '../src/game/city/tile-builder.js';
import { createCityView } from '../src/game/city/view.js';
import { QUALITY } from '../src/game/quality.js';
import { createJobPool } from '../src/vendor/extensions/stream-jobs/index.js';
import { viewHashes, withDocument } from '../tools/tile-view-hash.mjs';

// tools/tile-view-hash.mjs on 74fba815, the last synchronous build (every instance matrix, colour, facade attribute and bounding
// sphere of every tile, in tile order).
const PINNED = {
  legacy: { hash: 'a09abf7111a78207c8d866f0358ba91f4b00a7ba932c8690a2fbe2c13065d469', groups: 54, meshes: 92, instances: 14186 },
  real: { hash: '8445487ae42c2248f1d453c9bbdca4cc0a17bdbd671dc584cf090f88fa5afcd1', groups: 50, meshes: 96, instances: 238603 },
};

test('the synchronous view (?tileWorker=off) builds the pre-R4-5 tile buffers bit for bit', async () => {
  assert.deepEqual(await viewHashes(), PINNED);
});

test('tiles built in worker threads (city/tile-worker.js) are the pre-R4-5 buffers bit for bit', async () => {
  assert.deepEqual(await viewHashes({ worker: true }), PINNED);
});

test('a lazy view mounts built tiles a budget at a time and draws a tile only once its buffers are uploaded', async t => {
  const city = generateLegacyWorld();
  const settings = { real: false, realWorld: false, seed: city.seed, expanded: true, buildings: true, assetTrees: false };
  const builder = createTileBuilder({ ...settings, facades: true });
  const pool = createJobPool({ size: 0, fallback: (type, { index }) => builder.build(index) });
  const uploads = new Map();
  const prepareTile = group => new Promise(resolve => uploads.set(group.name, resolve));
  let ready = 0;
  const scene = new Scene();
  const view = withDocument(() => createCityView(scene, city, { tileBuilds: pool, tier: 'MEDIUM', prepareTile, onTileReady: () => ready++ }));
  t.after(() => { view.dispose(); pool.terminate(); });
  const tiles = city.tiles ?? city.chunks;
  view.setQuality(QUALITY.MEDIUM, 0, 0);
  assert.equal(view.warmRoots.length, 0, 'nothing is built synchronously');

  // The tiles near the start come first; prepareNear mounts them at once (the boot warm-up uploads them).
  await view.prepareNear(0, 0, QUALITY.MEDIUM.distance + 18);
  const near = view.warmRoots.length;
  assert.ok(near > 0 && near < tiles.length, `${near} of ${tiles.length} tiles mounted for the first frame`);
  view.updateVisibility(0, 0, true);
  const drawn = () => scene.getObjectByName('City').children.filter(child => child.name.startsWith('City ')).length;
  const drawnAtBoot = drawn();
  assert.ok(drawnAtBoot > 0, 'the start tiles draw without waiting for an upload');

  // The rest build in the background and mount a frame budget at a time, nearest first.
  while (view.builds.built < tiles.length) await new Promise(resolve => setTimeout(resolve, 1));
  assert.ok(ready >= tiles.length - near);
  let frames = 0;
  while (view.builds.waiting) {
    view.updateVisibility(0, 0);
    frames++;
    assert.ok(view.builds.lastWorkMs <= view.builds.budgetMs + 25, `frame ${frames}: ${view.builds.lastWorkMs} ms of mounting`);
  }
  assert.equal(view.warmRoots.length, tiles.length);

  // Driving away: a tile entering the stream's reach waits for its upload, then draws.
  const centre = tile => [(tile.minX + tile.maxX) / 2, (tile.minZ + tile.maxZ) / 2];
  const far = tiles.reduce((a, b) => Math.hypot(...centre(b)) > Math.hypot(...centre(a)) ? b : a);
  const name = `City ${far.row},${far.column}`;
  const group = view.warmRoots.find(root => root.name === name);
  assert.ok(uploads.has(name), 'every background tile is uploaded between frames');
  const [fx, fz] = centre(far);
  for (let step = 1; step <= 40; step++) view.updateVisibility(fx * step / 40, fz * step / 40);
  assert.equal(group.parent, null, 'an entering tile does not draw before its upload');
  uploads.get(name)();
  await new Promise(resolve => setTimeout(resolve, 0));
  view.updateVisibility(fx, fz);
  assert.equal(group.parent?.name, 'City', 'it draws once uploaded');
});
