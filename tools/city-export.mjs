#!/usr/bin/env node
// U1 (OpenCityUnity docs/SLICE_PLAN.md 5.1): export the real-scale city (`?world=real`) as `opencity.city-export.v1`, the one
// city the Unity client imports. The JS generator stays the only source of truth; nothing here changes what it builds.
//
//   node tools/city-export.mjs [--out <dir>] [--seed <n>]     write the export (default test-results/city-export)
//   node tools/city-export.mjs --check <dir>                  rebuild in memory and compare with <dir>/city.lock.json; exit 1 on drift
//   node tools/city-export.mjs --hash                         print only the export hash (no files written)
//
// Layout of <dir> (every file is deterministic: same commit + seed gives the same bytes):
//   city.lock.json          schema, generator commit, seed, per-file sha256 and `exportSha256` (sha256 over the sorted
//                           "<sha256>  <path>" lines of every data file; the lock itself and the commit are not part of it)
//   layout.json             the compiled world-layout document (sections, districts, bounds), the 768 m cell / 192 m tile grid
//                           (tiles anchored at -48, cells at -432), every tile and cell, the street centre lines with their
//                           class, the cross-section of each class (strips, kerb-to-kerb, right-of-way), storey heights, kerb height
//   graph.json              the lane graph (lanes with paths, intersections with their control), the walker graph, the
//                           sidewalk strips and the kerb parking runs; every element carries the tile it starts in
//   anchors.json            the named anchors (R7-8), each with the point one metre ahead along its yaw (the handedness golden)
//   tiles/<i>_<j>.json      per 192 m tile: the JSON index (bounds, cell, section table of the binary, sites, props, lamps,
//                           signal poles, block records, anchor names) ...
//   tiles/<i>_<j>.bin       ... and its float64 little-endian sections: roads, slabs, flats, boxes, trees
//   cells/<ci>_<cj>.json    far-field massing per 768 m cell: one box per building site (its footprint and height)
//
// Coordinates are the JS world frame: right-handed, y up, metres, yaw = atan2(x, z) (0 faces +z). The Unity reader converts
// once (negate x, yaw -> -yaw). Colours are 0xRRGGBB numbers. A "tile" key is `<column>_<row>` of the 192 m grid.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const SCHEMA = 'opencity.city-export.v1';
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const load = file => import(pathToFileURL(join(ROOT, file)).href);

const GRID = Object.freeze({ tile: 192, cell: 768, tileAnchor: -48, cellAnchor: -432 });
const tileOf = v => Math.floor((v - GRID.tileAnchor) / GRID.tile);
const cellOfTile = i => Math.floor((GRID.tileAnchor + i * GRID.tile - GRID.cellAnchor) / GRID.cell);
const key = (i, j) => `${i}_${j}`;
const tileKeyAt = (x, z) => key(tileOf(x), tileOf(z));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const colour = c => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? parseInt(c.slice(1), 16) : -1);

/** Section layouts of the tile binary: name -> fields (each one float64). */
export const SECTIONS = Object.freeze({
  // A road surface clipped to the tile, kerb to kerb, at y 0. `class` indexes layout.classes; `street` layout.streets (-1: alley).
  roads: ['x0', 'z0', 'x1', 'z1', 'class', 'street'],
  // A raised slab (sidewalk island, edge band or median) clipped to nothing: it stands in the tile that owns its block. Top at
  // layout.curb; every side is a kerb. `kind` 0 block, 1 edge band, 2 median; `block` indexes the tile's `blocks`.
  slabs: ['x0', 'z0', 'x1', 'z1', 'kind', 'block'],
  // A flat painted rectangle (lane line, crosswalk, stop bar, verge, tree pit, apron): centre, size, colour. `kind` 0 paint, 1 verge or pit, 2 apron.
  flats: ['x', 'y', 'z', 'width', 'depth', 'colour', 'kind'],
  // A box: centre, size, yaw and pitch (radians), colour, flags (1 solid: collides, 2 hidden: collider only, never drawn,
  // 4 b9 kit box), facade (index into the tile's `strings`, -1 none). This is every structure the browser view and physics read.
  boxes: ['x', 'y', 'z', 'width', 'height', 'depth', 'yaw', 'pitch', 'colour', 'flags', 'facade'],
  // A street tree: base point, scale `s` (4.5 m of height per unit), yaw, species (0 oak, 1 conifer), crown colour.
  trees: ['x', 'z', 's', 'yaw', 'species', 'crown'],
});

function generatorCommit() {
  try {
    const commit = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { windowsHide: true, encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['-C', ROOT, 'status', '--porcelain', '--', 'src', 'tools/city-export.mjs'], { windowsHide: true, encoding: 'utf8' }).trim() !== '';
    return { commit, dirty };
  } catch { return { commit: null, dirty: true }; }
}

const clip = ([x0, z0, x1, z1], b) => {
  const r = [Math.max(x0, b.minX), Math.max(z0, b.minZ), Math.min(x1, b.maxX), Math.min(z1, b.maxZ)];
  return r[2] - r[0] > 1e-6 && r[3] - r[1] > 1e-6 ? r : null;
};

/** Builds the whole export in memory: { files: Map(path -> Buffer|string), lock }. */
export async function buildExport({ seed } = {}) {
  const { generateRealCity, REAL_SEED, CURB } = await load('src/game/city/real-city.js');
  const { REAL_SCALE, kerbToKerb, rightOfWay } = await load('src/game/city/scale.js');
  const { realStreetProps, realSignalPoles } = await load('src/game/city/real-props.js');
  const { realLayoutDoc } = await load('src/game/world/index.js');
  const { analyseSection } = await load('src/vendor/extensions/world-layout/index.js');
  seed ??= REAL_SEED;
  const city = generateRealCity({ seed });
  const files = new Map();
  const json = value => `${JSON.stringify(value, null, 1)}\n`;

  // ---- layout ------------------------------------------------------------------------------------------------------------
  const classes = ['arterial', 'downtown', 'collector', 'local', 'alley'];
  const profiles = Object.fromEntries(classes.map(cls => {
    const street = REAL_SCALE.streets[cls];
    const info = cls === 'alley' ? null : analyseSection(cls);
    return [cls, { strips: street.strips, kerbToKerb: kerbToKerb(street), rightOfWay: rightOfWay(street), lanesPerDirection: street.lanesPerDirection,
      speed: street.speed, ...(info ? { kerb: info.kerb, sectionStrips: info.strips.map(({ index, kind, width, side, from, to, mid }) => ({ index, kind, width, side, from, to, mid })) } : {}) }];
  }));
  const tiles = [...city.tiles].sort((a, b) => a.row - b.row || a.column - b.column);
  const cells = new Map();
  for (const t of tiles) {
    const ci = cellOfTile(t.column), cj = cellOfTile(t.row), k = key(ci, cj);
    if (!cells.has(k)) cells.set(k, { key: k, i: ci, j: cj, bounds: { minX: GRID.cellAnchor + ci * GRID.cell, minZ: GRID.cellAnchor + cj * GRID.cell,
      maxX: GRID.cellAnchor + (ci + 1) * GRID.cell, maxZ: GRID.cellAnchor + (cj + 1) * GRID.cell }, tiles: [] });
    cells.get(k).tiles.push(key(t.column, t.row));
  }
  const layout = {
    schema: SCHEMA, world: 'real', seed,
    frame: { handedness: 'right', up: 'y', units: 'metres', yaw: 'atan2(x, z); 0 faces +z' },
    grid: GRID, curb: CURB, storey: REAL_SCALE.storey, lane: REAL_SCALE.lane,
    document: realLayoutDoc(city),
    bounds: city.bounds, cityEdge: city.cityEdge,
    districts: city.districts.map(d => ({ id: d.id, profile: d.profile, street: d.street, polygon: d.polygon })),
    classes, profiles,
    streets: city.streets.map(s => ({ id: s.id, class: s.class, line: s.line })),
    roadSurfaces: city.roadSurfaces, alleys: (city.alleys ?? []).map(a => ({ id: a.id, rect: a.rect })),
    tiles: tiles.map(t => ({ key: key(t.column, t.row), i: t.column, j: t.row, cell: key(cellOfTile(t.column), cellOfTile(t.row)),
      bounds: { minX: t.minX, minZ: t.minZ, maxX: t.maxX, maxZ: t.maxZ } })),
    cells: [...cells.values()].sort((a, b) => a.j - b.j || a.i - b.i),
    spawns: { player: city.spawns.player },
  };
  files.set('layout.json', json(layout));

  // ---- graph -------------------------------------------------------------------------------------------------------------
  const g = city.laneGraph;
  const firstPoint = p => (Array.isArray(p) ? p : [p.x, p.z]);
  const graph = {
    schema: SCHEMA,
    lanes: g.edges.map(e => ({ ...e, tile: tileKeyAt(...firstPoint(e.path[0])) })),
    nodes: g.nodes.map(n => ({ ...n, tile: tileKeyAt(n.x, n.z) })),
    intersections: g.intersections.map(n => ({ ...n, tile: tileKeyAt(n.x, n.z) })),
    links: city.network.links.map(l => ({ id: l.id, street: l.street, class: l.class, from: l.from, to: l.to, length: l.length, lanes: l.lanes,
      standStart: l.standStart, standEnd: l.standEnd, line: l.line, tile: tileKeyAt(...l.line[0]) })),
    walk: { nodes: g.walk.nodes.map(n => ({ ...n, tile: tileKeyAt(n.x, n.z) })), edges: g.walk.edges },
    sidewalks: city.network.sidewalks.map(w => ({ ...w, tile: tileKeyAt(...w.points[0]) })),
    parking: city.parkingRuns.map(p => ({ ...p, tile: tileKeyAt(...p.points[0]) })),
  };
  files.set('graph.json', json(graph));

  // ---- anchors -----------------------------------------------------------------------------------------------------------
  const anchors = Object.values(city.anchors).map(a => {
    const [x, y, z] = a.position;
    return { ...a, tile: tileKeyAt(x, z), ahead: [x + Math.sin(a.yaw), y, z + Math.cos(a.yaw)] };
  }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  files.set('anchors.json', json({ schema: SCHEMA, note: 'ahead = position + (sin yaw, 0, cos yaw): one metre along the heading, JS frame', anchors }));

  // ---- tiles -------------------------------------------------------------------------------------------------------------
  const { props, lamps } = realStreetProps(city);
  const poles = realSignalPoles(city);
  const byTile = list => { const m = new Map(); for (const item of list) { const k = tileKeyAt(item.x, item.z); if (!m.has(k)) m.set(k, []); m.get(k).push(item); } return m; };
  const propsBy = byTile(props), lampsBy = byTile(lamps), polesBy = byTile(poles);
  const sitesBy = new Map();
  for (const site of city.sites) { const k = tileKeyAt(site.lot.x, site.lot.z); if (!sitesBy.has(k)) sitesBy.set(k, []); sitesBy.get(k).push(site); }
  const anchorsBy = new Map();
  for (const a of anchors) { if (!anchorsBy.has(a.tile)) anchorsBy.set(a.tile, []); anchorsBy.get(a.tile).push(a.name); }
  const roadRects = [...city.roadSurfaces.map((r, i) => ({ rect: r, cls: classes.indexOf(city.streets[i].class), street: i })),
    ...(city.alleys ?? []).map(a => ({ rect: a.rect, cls: classes.indexOf('alley'), street: -1 }))];
  if (city.roadSurfaces.length !== city.streets.length) throw new Error('road surfaces and streets are no longer one to one');

  const counts = { tiles: 0, roads: 0, slabs: 0, flats: 0, boxes: 0, trees: 0, sites: 0, props: 0, lamps: 0, signalPoles: 0 };
  for (const t of tiles) {
    const k = key(t.column, t.row), bounds = { minX: t.minX, minZ: t.minZ, maxX: t.maxX, maxZ: t.maxZ };
    const rows = Object.fromEntries(Object.keys(SECTIONS).map(name => [name, []]));
    const strings = [], stringId = s => { if (s === undefined || s === null) return -1; let i = strings.indexOf(s); if (i < 0) { i = strings.length; strings.push(s); } return i; };
    for (const r of roadRects) { const c = clip(r.rect, bounds); if (c) rows.roads.push([...c, r.cls, r.street]); }
    const blocks = [];
    for (const block of t.blocks) {
      const index = blocks.length;
      const kind = block.face ? 0 : block.id.startsWith('median.') ? 2 : block.id.startsWith('edge.') ? 1 : -1;
      blocks.push({ id: block.id, district: block.realDistrict ?? null, face: block.face ?? null, extent: block.extent, insets: block.insets ?? null,
        station: block.station === true, alley: block.alley ?? null });
      if (kind >= 0) for (const p of block.islandPieces ?? []) rows.slabs.push([...p, kind, index]);
      for (const p of block.props ?? []) {
        if (!(p.height <= 0.08)) continue;
        const flatKind = block.id.startsWith('paint.') ? 0 : block.id.startsWith('street.') ? 1 : 2;
        rows.flats.push([p.x, p.y, p.z, p.width, p.depth, colour(p.color), flatKind]);
      }
      for (const tree of block.trees ?? []) rows.trees.push([tree.x, tree.z, tree.s, tree.yaw ?? 0, tree.species === 'conifer' ? 1 : 0, colour(tree.crown)]);
    }
    for (const s of t.structures) {
      const flags = (s.solid ? 1 : 0) | (s.hidden ? 2 : 0) | (s.b9 ? 4 : 0);
      rows.boxes.push([s.x, s.y, s.z, s.width, s.height, s.depth, s.yaw ?? 0, s.pitch ?? 0, colour(s.color), flags, stringId(s.facade)]);
    }
    // The binary: each section's rows back to back, float64 little-endian.
    const sections = {}, parts = [];
    let offset = 0;
    for (const [name, fields] of Object.entries(SECTIONS)) {
      const list = rows[name], buf = Buffer.alloc(list.length * fields.length * 8);
      list.forEach((row, r) => { if (row.length !== fields.length) throw new Error(`${name} row of ${row.length}`); row.forEach((v, f) => {
        if (!Number.isFinite(v)) throw new Error(`${k} ${name}[${r}].${fields[f]} is ${v}`);
        buf.writeDoubleLE(v, (r * fields.length + f) * 8);
      }); });
      sections[name] = { offset, count: list.length, stride: fields.length * 8, fields };
      parts.push(buf);
      offset += buf.length;
      counts[name] += list.length;
    }
    const bin = Buffer.concat(parts);
    const siteList = (sitesBy.get(k) ?? []).map(site => ({
      id: site.id, archetype: site.archetype, name: site.name, district: site.site.district, block: site.site.block, role: site.site.role ?? null,
      lot: site.lot, bounds: site.bounds, height: site.height, footprint: site.footprint ?? null, plan: site.plan ?? null,
      storeys: site.storeys ?? null, facade: site.facade ?? null, enterable: site.enterable ?? null,
    }));
    const index = {
      schema: SCHEMA, key: k, i: t.column, j: t.row, cell: key(cellOfTile(t.column), cellOfTile(t.row)), bounds,
      binary: { file: `${k}.bin`, bytes: bin.length, sha256: sha256(bin), sections },
      strings, blocks, sites: siteList,
      props: (propsBy.get(k) ?? []).map(({ tile, ...p }) => p),
      lamps: lampsBy.get(k) ?? [],
      signalPoles: (polesBy.get(k) ?? []).map(({ tile, ...p }) => p),
      anchors: anchorsBy.get(k) ?? [],
    };
    counts.tiles++; counts.sites += siteList.length; counts.props += index.props.length; counts.lamps += index.lamps.length; counts.signalPoles += index.signalPoles.length;
    files.set(`tiles/${k}.json`, json(index));
    files.set(`tiles/${k}.bin`, bin);
  }

  // ---- far-field massing per cell ------------------------------------------------------------------------------------------
  const far = new Map();
  for (const site of city.sites) {
    const ci = cellOfTile(tileOf(site.lot.x)), cj = cellOfTile(tileOf(site.lot.z)), k = key(ci, cj);
    if (!far.has(k)) far.set(k, []);
    const { min, max } = site.bounds;
    far.get(k).push({ site: site.id, archetype: site.archetype, rect: [min[0], min[1], max[0], max[1]], base: CURB, height: site.height });
  }
  for (const [k, list] of [...far].sort(([a], [b]) => (a < b ? -1 : 1))) files.set(`cells/${k}.json`, json({ schema: SCHEMA, cell: k, massing: list }));

  // ---- lock --------------------------------------------------------------------------------------------------------------
  const fileHashes = Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, data]) => [path, sha256(data)]));
  const exportSha256 = sha256(Object.entries(fileHashes).map(([path, h]) => `${h}  ${path}\n`).join(''));
  const lock = { schema: SCHEMA, generator: { repo: 'https://github.com/kblood/OpenCity.git', ...generatorCommit(), tool: 'tools/city-export.mjs' },
    seed, world: 'real', exportSha256, counts, files: fileHashes };
  return { files, lock };
}

export function writeExport(out, { files, lock }) {
  rmSync(out, { recursive: true, force: true });
  for (const [path, data] of files) { mkdirSync(dirname(join(out, path)), { recursive: true }); writeFileSync(join(out, path), data); }
  writeFileSync(join(out, 'city.lock.json'), `${JSON.stringify(lock, null, 1)}\n`);
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: 'string' }, seed: { type: 'string' }, check: { type: 'string' }, hash: { type: 'boolean' } } });
  const built = await buildExport({ seed: values.seed === undefined ? undefined : Number(values.seed) });
  if (values.hash) { console.log(built.lock.exportSha256); return; }
  if (values.check) {
    const want = JSON.parse(readFileSync(join(resolve(values.check), 'city.lock.json'), 'utf8'));
    const drift = Object.keys({ ...want.files, ...built.lock.files }).filter(p => want.files[p] !== built.lock.files[p]);
    if (want.exportSha256 !== built.lock.exportSha256) {
      console.error(`city-export: drift in ${drift.length} file(s): ${drift.slice(0, 10).join(', ')}`);
      process.exitCode = 1;
    } else console.log(`city-export: ${values.check} matches (${built.lock.exportSha256})`);
    return;
  }
  const out = resolve(values.out ?? join(ROOT, 'test-results', 'city-export'));
  writeExport(out, built);
  const bytes = [...built.files.values()].reduce((n, d) => n + Buffer.byteLength(d), 0);
  console.log(`city-export: ${built.files.size} files, ${(bytes / 1e6).toFixed(1)} MB in ${out}`);
  console.log(`city-export: exportSha256 ${built.lock.exportSha256} (commit ${built.lock.generator.commit?.slice(0, 10)}${built.lock.generator.dirty ? ', dirty' : ''})`);
  console.log(`city-export: ${JSON.stringify(built.lock.counts)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
