// The versioned world-layout document. Units are metres; points are [x, z] with x east and z south (north is -z).
//
// {
//   schema: 'world-layout/1',
//   seed, grid: { tile, cell, tileAnchor, cellAnchor },
//   bounds: { minX, maxX, minZ, maxZ },
//   land:      [{ id, kind, poly | ellipse | cluster }],
//   water:     [{ id, kind, depth?, poly | ellipse | line+widths | lines+width }],
//   regions:   [{ id, name, ... }],
//   sections:  [{ id, name, order, requires? }],              build and ship units
//   districts: [{ id, name, region, section, poly }],
//   roads:     [{ id, class, lanes?, line, closed? }],         macro network; generators fill local streets
//   rail:      [{ id, kind, line, branch?, closed? }],
//   stations:  [{ id, at, lines }], bus: [{ id, line }],
//   airfields: [{ id, kind, runways: [{ from, to, width }] }],
//   pois:      [{ id, kind, at }], services: [{ kind, at }],
//   terrain:   { hills: [{ id, at, radius, height }] }, habitats: [...]
// }
//
// Unknown fields are kept, so games can carry their own data alongside.

export const SCHEMA = 'world-layout/1';
export const ROAD_CLASSES = ['highway', 'causeway', 'arterial', 'rural', 'local', 'alley', 'dirt'];
const ARRAYS = ['land', 'water', 'regions', 'sections', 'districts', 'roads', 'rail', 'stations', 'bus', 'airfields', 'pois', 'services', 'habitats'];

const migrations = new Map();

/** Register a migration from one schema tag to the next. `fn(doc, opts)` returns the new document. */
export function registerMigration(from, to, fn) { migrations.set(from, { to, fn }); }

// Unversioned macro documents (a hand-authored layout with land/water/districts but no `schema`) become
// world-layout/1. Their own version tag is kept as `source`. The grid and seed have no safe default, so a game passes
// them; districts without a section go to a single section.
registerMigration(undefined, SCHEMA, (doc, opts = {}) => {
  const grid = doc.grid ?? opts.grid;
  if (!grid) throw new Error('world-layout: an unversioned document needs opts.grid ({ tile, cell, tileAnchor, cellAnchor })');
  const out = { ...doc, schema: SCHEMA, seed: doc.seed ?? opts.seed ?? 1, grid, source: doc.version ?? null };
  delete out.version;
  for (const key of ARRAYS) out[key] = doc[key] ? doc[key].map(x => ({ ...x })) : [];
  if (!out.sections.length) out.sections = [{ id: opts.defaultSection ?? 'main', name: 'Main', order: 1 }];
  const first = out.sections[0].id;
  for (const d of out.districts) d.section ??= first;
  out.terrain = { hills: [], ...(doc.terrain ?? {}) };
  return out;
});

/** Bring any known document up to SCHEMA. Pure: the input is not changed. */
export function migrate(doc, opts) {
  let cur = doc;
  for (let guard = 0; cur.schema !== SCHEMA; guard++) {
    const m = migrations.get(cur.schema);
    if (!m || guard > 16) throw new Error(`world-layout: no migration from ${cur.schema ?? 'an unversioned document'}`);
    cur = m.fn(cur, opts);
  }
  return cur;
}
