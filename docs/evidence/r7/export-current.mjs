// R7: dump today's generated downtown for the top-down diagram.
//   node docs/evidence/r7/export-current.mjs current.json && python docs/evidence/r7/diagram.py current.json out.png
import { writeFileSync } from 'node:fs';
import { generateCity } from '../../../src/game/city/generate.js';
import { applySites } from '../../../src/game/buildings/sites.js';

const city = generateCity({ expanded: true });
applySites(city);
const { pitch, roadWidth, sidewalk } = city.grid;
const island = pitch - roadWidth;
const blocks = [...city.blocks, ...city.districtBlocks].map(block => ({
  x: block.x, z: block.z, d: block.district, plaza: Boolean(block.plaza), island, sw: sidewalk,
  buildings: block.buildings.map(({ x, z, width, depth, height }) => ({ x, z, w: width, d: depth, h: height })),
}));
const sites = city.buildingSites.map(site => ({ id: site.id, min: site.bounds.min, max: site.bounds.max }));
writeFileSync(process.argv[2] ?? 'current.json', JSON.stringify({ blocks, sites }));
