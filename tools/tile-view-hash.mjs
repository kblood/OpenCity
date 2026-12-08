// R4-5: a hash of what the city view uploads for every tile: each instanced batch's name, count, material slot, shadow flags,
// instance matrices, colours, facade attributes and bounding sphere, tile by tile, for `?world=legacy` and `?world=real`. The
// tile builds moved into a Worker (city/tile-build.js); tests/tile-build.test.js pins these hashes so the worker's buffers stay
// bit-identical to the synchronous build they replaced.
//   node tools/tile-view-hash.mjs [--root <checkout>] [--worker]   one line per world. `--root` hashes another checkout (the
//   baseline commit) with this script; `--worker` builds through the worker's entry point (city/tile-build.js) instead of the view.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const options = parseArgs({ options: { root: { type: 'string', default: new URL('../', import.meta.url).pathname.replace(/^\/(\w:)/, '$1') } },
  strict: false }).values;
const load = file => import(pathToFileURL(resolve(options.root, file)).href);

/** A stand-in `document` for the view's canvas texture (the tests do the same). */
function withDocument(run) {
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

export async function viewHashes() {
  const { Scene } = await import('three');
  const { createCityView } = await load('src/game/city/view.js');
  const { generateLegacyWorld } = await load('src/game/city/legacy-world.js');
  const { generateRealCity } = await load('src/game/city/real-city.js');
  const worlds = {
    legacy: () => generateLegacyWorld(),
    real: () => { const city = generateRealCity({ buildings: true, world: true }); city.assetTrees = true; return city; },
  };
  const out = {};
  for (const [name, make] of Object.entries(worlds)) {
    const city = make();
    out[name] = withDocument(() => {
      const view = createCityView(new Scene(), city);
      try {
        return hashTiles(view.warmRoots);
      } finally { view.dispose(); }
    });
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [name, { hash, groups, meshes, instances }] of Object.entries(await viewHashes())) {
    console.log(`${name} ${hash} tiles=${groups} meshes=${meshes} instances=${instances}`);
  }
}
