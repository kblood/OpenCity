// R7-2: a hash of everything the legacy lane graph produces, so a refactor can prove it left the graph alone.
//   node tools/legacy-graph-hash.mjs [--root <checkout>]   one line per part and the combined hash
// Parts, for the plain and the expanded city: the generated lane graph, the vehicle spawns, the traffic network built from it
// (every lane and connector arc with its group, neighbours and next edges; with and without the arterial lane pairs), the
// sidewalk graph, and the kerb parking slots. `--root` hashes another checkout of the game (the baseline commit) with this script.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { root } = parseArgs({ options: { root: { type: 'string', default: new URL('../', import.meta.url).pathname.replace(/^\/(\w:)/, '$1') } } }).values;
const load = file => import(pathToFileURL(resolve(root, file)).href);
const { generateCity } = await load('src/game/city/generate.js');
const { createTrafficGraph } = await load('src/systems/traffic/graph.js');
const { createSidewalkGraph } = await load('src/systems/population/index.js');
const { kerbSlots } = await load('src/game/parking/city-slots.js');

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function network(city, options) {
  const graph = createTrafficGraph(city.laneGraph, options);
  return [...graph.byId.values()].map(e => [e.id, e.base, e.index, e.group, e.incoming, e.outgoing, e.speedLimit, e.length, e.next, e.neighbors,
    e.segments.map(s => [s.a.x, s.a.z, s.b.x, s.b.z])]).concat([...graph.intersections.values()].map(i => [i.id, i.mode, i.incoming, i.outgoing]));
}
export const parts = {};
for (const [name, expanded] of [['plain', false], ['expanded', true]]) {
  const city = generateCity({ expanded });
  parts[`${name}.laneGraph`] = sha(city.laneGraph);
  parts[`${name}.spawns`] = sha(city.spawns.vehicles);
  parts[`${name}.traffic`] = sha(network(city, { parallelSpacing: 2.65 }));
  parts[`${name}.traffic0`] = sha(network(city, {}));
  const walk = createSidewalkGraph(city.laneGraph, city.grid, city.parkPaths);
  parts[`${name}.sidewalks`] = sha([...walk.nodes.values()].map(n => [n.id, n.x, n.y, n.z, n.links.map(l => [l.id, l.length, l.crossing, l.width])]));
  parts[`${name}.kerbSlots`] = sha(kerbSlots(city));
  parts[`${name}.edges`] = String(city.laneGraph.edges.length);
}
export const combined = sha(parts);
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [key, value] of Object.entries(parts)) console.log(key.padEnd(20), value);
  console.log('combined'.padEnd(20), combined);
}
