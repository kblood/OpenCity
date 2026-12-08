// R4-5: a hash of what the city view uploads for every tile: each instanced batch's name, count, material slot, shadow flags,
// instance matrices, colours, facade attributes and bounding sphere, tile by tile, for `?world=legacy` and `?world=real`. The
// tile builds moved into a Worker (city/tile-build.js); tests/tile-build.test.js pins these hashes so the worker's buffers stay
// bit-identical to the synchronous build they replaced.
//   node tools/tile-view-hash.mjs [--root <checkout>] [--worker]   one line per world. `--root` hashes another checkout (the
//   baseline commit) with this script; `--worker` builds the tiles in worker threads running city/tile-worker.js.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';

const options = parseArgs({ options: { root: { type: 'string', default: new URL('../', import.meta.url).pathname.replace(/^\/(\w:)/, '$1') },
  worker: { type: 'boolean', default: false } }, strict: false }).values;
const load = file => import(pathToFileURL(resolve(options.root, file)).href);

/** A stand-in `document` for the view's canvas texture (the tests do the same). */
export function withDocument(run) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) } });
  try { return run(); } finally {
    if (saved) Object.defineProperty(globalThis, 'document', saved);
    else delete globalThis.document;
  }
}

function update(hash, value) {
  if (ArrayBuffer.isView(value)) hash.update(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  else hash.update(JSON.stringify(value));
}

/** The tile batches of a built view (instanced meshes under each `City r,c` group), hashed in tile order. */
export function hashTiles(groups) {
  const hash = createHash('sha256'), materials = new Map();
  let meshes = 0, instances = 0;
  for (const group of groups) {
    update(hash, group.name);
    for (const mesh of group.children) {
      if (!mesh.isInstancedMesh) continue;
      if (!materials.has(mesh.material)) materials.set(mesh.material, materials.size);
      const { center, radius } = mesh.boundingSphere;
      update(hash, [mesh.name, mesh.count, mesh.instanceMatrix.count, materials.get(mesh.material), mesh.castShadow, mesh.receiveShadow,
        mesh.frustumCulled, center.toArray(), radius, Object.keys(mesh.geometry.attributes).sort()]);
      update(hash, mesh.instanceMatrix.array);
      update(hash, mesh.instanceColor.array);
      for (const name of Object.keys(mesh.geometry.attributes).sort()) {
        const attribute = mesh.geometry.attributes[name];
        if (attribute.isInstancedBufferAttribute) update(hash, attribute.array);
      }
      meshes++;
      instances += mesh.instanceMatrix.count;
    }
  }
  return { hash: hash.digest('hex'), groups: groups.length, meshes, instances };
}

/** A Worker-like object over a node worker thread running the game's tile worker (city/tile-worker.js) as a browser would. */
export function nodeTileWorker(root = options.root) {
  const entry = pathToFileURL(resolve(root, 'src/game/city/tile-worker.js')).href;
  const code = `
    import { parentPort } from 'node:worker_threads';
    Object.assign(globalThis, { self: globalThis, postMessage: (data, transfer) => parentPort.postMessage(data, transfer),
      addEventListener: (type, fn) => parentPort.on('message', data => fn({ data })), removeEventListener() {} });
    await import(${JSON.stringify(entry)});`;
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`));
  return {
    postMessage: (data, transfer) => worker.postMessage(data, transfer),
    addEventListener: (type, fn) => worker.on(type === 'message' ? 'message' : 'error', data => fn(type === 'message' ? { data } : { error: data })),
    terminate: () => worker.terminate(),
  };
}

/**
 * Tile hashes per world. `worker: true` builds the tiles the way the game does with workers (R4-5): a stream-jobs pool of node
 * worker threads running city/tile-worker.js, which generates its own city from the settings and transfers the buffers back.
 */
export async function viewHashes({ worker = false, workers = 2 } = {}) {
  const { Scene } = await import('three');
  const { createCityView } = await load('src/game/city/view.js');
  const { createJobPool } = worker ? await load('src/vendor/extensions/stream-jobs/index.js') : {};
  const { generateLegacyWorld } = await load('src/game/city/legacy-world.js');
  const { generateRealCity } = await load('src/game/city/real-city.js');
  const worlds = {
    legacy: [() => generateLegacyWorld(), { real: false, realWorld: false, seed: 0x5eed, expanded: true, buildings: true, assetTrees: false }],
    real: [() => { const city = generateRealCity({ buildings: true, world: true }); city.assetTrees = true; return city; },
      { real: true, realWorld: true, seed: 0x5eed, expanded: true, buildings: true, assetTrees: true }],
  };
  const out = {};
  for (const [name, [make, settings]] of Object.entries(worlds)) {
    const city = make();
    const pool = worker ? createJobPool({ size: workers, spawn: () => nodeTileWorker(),
      init: { ...settings, seed: city.seed, separateRoofs: false, facades: true } }) : null;
    try {
      const view = withDocument(() => createCityView(new Scene(), city, { tileBuilds: pool }));
      try {
        if (pool) {
          if (!view.builds) throw new Error(`${name}: the view did not take the worker path`);
          await view.prepareNear(0, 0, Infinity);
          if (view.builds.failed) throw new Error(`${name}: ${view.builds.failed} tile(s) fell back to the main thread`);
        }
        out[name] = hashTiles(view.warmRoots);
      } finally { view.dispose(); }
    } finally { pool?.terminate(); }
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [name, { hash, groups, meshes, instances }] of Object.entries(await viewHashes({ worker: options.worker }))) {
    console.log(`${name} ${hash} tiles=${groups} meshes=${meshes} instances=${instances}`);
  }
  process.exit(0);
}
