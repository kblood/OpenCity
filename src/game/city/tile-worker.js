// R4-5: the city tile builder, in a Worker. It generates the same city the main thread does (the same generator, seed and
// switches, so the same tiles: the generators are deterministic) and answers `tile` jobs with the tile's batch buffers
// (tile-build.js), transferred back as ArrayBuffers. The main thread only wraps them in meshes, a frame budget at a time.
//
// Messages: { init: { world, seed, expanded, buildings, realWorld, assetTrees, separateRoofs, facades } } first, then
// stream-jobs jobs { id, type: 'tile', payload: { index } }.
import { serveJobs } from '../../vendor/extensions/stream-jobs/index.js';
import { createTileBuilder } from './tile-builder.js';

let builder = null;
let failed = null;
self.addEventListener('message', event => {
  const init = event.data?.init;
  if (!init) return;
  try { builder = createTileBuilder(init); } catch (error) { failed = error; }
});
serveJobs({
  tile({ index }) {
    if (failed) throw failed;
    if (!builder) throw new Error('tile worker: no init message before the first job');
    return builder.build(index);
  },
});
