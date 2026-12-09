// R4-5: the city a tile worker builds from. The generators are deterministic, so a worker given the page's world switches
// generates the very city the main thread did, and its tiles are the main thread's tiles: no 272k-object structured clone of
// the city crosses to the worker, only these few settings. main.js generates its own city through cityFromSettings too, so the
// two cannot drift apart.
import { DEFAULT_SEED } from './generate.js';
import { generateLegacyWorld } from './legacy-world.js';
import { generateRealCity } from './real-city.js';
import { buildTileData, tileGeometries } from './tile-build.js';

/**
 * The page's world switches as plain data (what main.js reads from the URL): `real` (?world=real), `realWorld` (?realWorld=off
 * clears it), `seed`, `expanded` (false for the test core map), `buildings` (?buildings=off clears it), `assetTrees` (street
 * trees drawn as models, so the tiles leave them out).
 */
export function citySettings(params, { seed = DEFAULT_SEED } = {}) {
  const real = params.get('world') === 'real';
  const realWorld = real && params.get('realWorld') !== 'off';
  return {
    real, realWorld, seed: Number.isSafeInteger(seed) ? seed : DEFAULT_SEED,
    expanded: !(params.get('test') === '1' && params.get('cityMap') === 'core'),
    buildings: params.get('buildings') !== 'off',
    assetTrees: real && realWorld && params.get('trees') !== 'blocks',
  };
}

export function cityFromSettings({ real, realWorld, seed, expanded, buildings }) {
  return real ? generateRealCity({ buildings, world: realWorld })
    // R7-8: the legacy world (B9 sites, B10 shop lots, plaza storefronts) is built in one place, with its anchors, for the game and the tests.
    : generateLegacyWorld({ seed, expanded, buildings });
}

/** A worker's builder: `build(index)` is tile `index`'s batch buffers (tile-build.js), as the view builds them itself. */
export function createTileBuilder({ separateRoofs = false, facades = true, ...settings }) {
  const city = cityFromSettings(settings);
  city.assetTrees = Boolean(settings.assetTrees);
  const tiles = city.tiles ?? city.chunks;
  const geometries = tileGeometries();
  return {
    city,
    count: tiles.length,
    build(index) {
      const tile = tiles[index];
      if (!tile) throw new RangeError(`tile worker: no tile ${index} (the city has ${tiles.length})`);
      return buildTileData(city, tile, { separateRoofs, facades, geometries });
    },
  };
}
