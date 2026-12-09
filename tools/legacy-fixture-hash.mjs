// R7-8: a hash of the frozen legacy fixture world: the generated layout (blocks, buildings, tiles, collision layout), the B9 sites, the
// B10 business lots and plaza units, the water, the economy's anchor points, the spawns and the landmarks. `?world=legacy` is the fixture
// the smokes and tests run against until R7-9 retires it; tests/legacy-fixture.test.js pins these hashes.
//   node tools/legacy-fixture-hash.mjs [--root <checkout>]   one line per part. `--root` hashes another checkout (the baseline commit)
//   with this script; the anchors part exists only where src/game/city/anchors.js does.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { root } = parseArgs({ options: { root: { type: 'string', default: new URL('../', import.meta.url).pathname.replace(/^\/(\w:)/, '$1') } } }).values;
const load = file => import(pathToFileURL(resolve(root, file)).href);
const { generateCity, cityCollisionLayout } = await load('src/game/city/generate.js');
const { applySites } = await load('src/game/buildings/sites.js');
const { reserveBusinessLots } = await load('src/game/business/lots.js');
const { reservePlazaUnits } = await load('src/game/business/plaza.js');
const { economyLocations } = await load('src/game/economy/locations.js');

const sha = value => createHash('sha256').update(JSON.stringify(value, (key, v) => v instanceof Set ? [...v] : v)).digest('hex');
export const parts = {};
// The core 6x6 map and the expanded city, with and without the kit buildings (`?buildings=off`).
for (const [name, expanded, buildings] of [['core', false, false], ['expanded', true, false], ['full', true, true]]) {
  const city = generateCity({ expanded });
  if (buildings) applySites(city);
  reserveBusinessLots(city);
  reservePlazaUnits(city);
  parts[`${name}.blocks`] = sha(city.blocks);
  parts[`${name}.tiles`] = sha((city.tiles ?? []).map(t => [t.id, t.blocks.length, t.structures?.length ?? 0, t.structures ?? []]));
  parts[`${name}.districtBlocks`] = sha(city.districtBlocks ?? []);
  parts[`${name}.collision`] = sha(cityCollisionLayout(city));
  parts[`${name}.spawns`] = sha(city.spawns);
  parts[`${name}.economy`] = sha(economyLocations(city));
  parts[`${name}.landmarks`] = sha([city.landmarks ?? [], city.highway ?? null, city.water ?? null, city.repairLot]);
  if (buildings) {
    parts[`${name}.sites`] = sha(city.buildingSites);
    parts[`${name}.businessLots`] = sha(city.businessLots);
    parts[`${name}.plazaUnits`] = sha([city.plazaUnits, city.replacedKiosks]);
  }
}
if (existsSync(resolve(root, 'src/game/city/legacy-world.js'))) {
  const { generateLegacyWorld } = await load('src/game/city/legacy-world.js');
  parts.anchors = sha(generateLegacyWorld().anchors);
}
export const combined = sha(parts);
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [key, value] of Object.entries(parts)) console.log(key.padEnd(24), value);
  console.log('combined'.padEnd(24), combined);
}
