// Sections: the units a world is built and shipped in. Each tile has exactly one owning section (the one at its
// centre); a section's manifest pins its content hash and generator version, so adding or editing a section never
// changes another one. Portals are the stable, named points where roads and rails cross between sections; the lane
// graph joins sections by portal id, and an unshipped neighbour closes them.
import { bbox, walkPolyline } from './geometry.js';
import { contentHash } from './hash.js';

/**
 * Tiles and cells per section over the layout bounds (or `bounds`).
 * @returns {{ [sectionId]: { tiles: number, cells: Array<[number, number]> } }}
 */
export function sectionCoverage(L, { bounds = L.doc.bounds, landOnly = false } = {}) {
  const g = L.grid;
  const [i0, j0, i1, j1] = g.tilesIn([bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ]);
  const out = {}, cellSets = {};
  for (const s of L.doc.sections) { out[s.id] = { tiles: 0, cells: [] }; cellSets[s.id] = new Set(); }
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const [cx, cz] = g.tileCenter(i, j);
      if (landOnly && !L.isLand(cx, cz)) continue;
      const sec = L.tileOwner(i, j);
      if (!sec || !out[sec]) continue;
      out[sec].tiles++;
      const [ci, cj] = g.cellOfTile(i, j), key = `${ci},${cj}`;
      if (!cellSets[sec].has(key)) { cellSets[sec].add(key); out[sec].cells.push([ci, cj]); }
    }
  }
  for (const s of Object.values(out)) s.cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  return out;
}

/**
 * Portals: where each road or rail line crosses from one section to another, sampled every `step` metres.
 * Ids are `p:<A>-<B>:<lineId>[:<n>]` with A < B, so they are stable while the line keeps its id.
 */
export function findPortals(L, { step = 24 } = {}) {
  const portals = [];
  for (const [kind, list] of [['road', L.doc.roads], ['rail', L.doc.rail]]) {
    for (const r of list) {
      let prev = null, prevAt = null;
      const counts = {};
      walkPolyline(r.closed ? [...r.line, r.line[0]] : r.line, step, (x, z) => {
        const sec = L.sectionAt(x, z);
        if (prev && sec && sec !== prev) {
          const [a, b] = [prev, sec].sort(cmpSection);
          const base = `p:${a}-${b}:${r.id}`;
          counts[base] = (counts[base] ?? 0) + 1;
          portals.push({ id: counts[base] > 1 ? `${base}:${counts[base]}` : base, kind, line: r.id, class: r.class ?? r.kind,
            sections: [a, b], at: [Math.round((x + prevAt[0]) / 2), Math.round((z + prevAt[1]) / 2)] });
        }
        if (sec) { prev = sec; prevAt = [x, z]; }
      });
    }
  }
  return portals;
}

/** Section order by numeric suffix where present (S2 < S10), else by string. */
export function cmpSection(a, b) {
  const na = /\d+$/.exec(a), nb = /\d+$/.exec(b);
  if (na && nb && a.slice(0, na.index) === b.slice(0, nb.index)) return +na[0] - +nb[0];
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Everything a section owns: its districts, and the point features inside it. Roads and rail are global overlay. */
export function sectionContent(L, sectionId) {
  const doc = L.doc, inSection = p => L.sectionAt(p[0], p[1]) === sectionId;
  return {
    districts: doc.districts.filter(d => d.section === sectionId),
    pois: (doc.pois ?? []).filter(p => inSection(p.at)),
    services: (doc.services ?? []).filter(p => inSection(p.at)),
    stations: (doc.stations ?? []).filter(p => inSection(p.at)),
  };
}

/**
 * The manifest of one section. `version` and `generator` come from the caller's release process; everything else is
 * derived, and `contentHash` changes only when this section's own content changes.
 */
export function buildManifest(L, sectionId, { version = 1, generator = 'gen-1', coverage = null, portals = null } = {}) {
  const s = L.section(sectionId);
  if (!s) throw new Error(`world-layout: unknown section ${sectionId}`);
  const content = sectionContent(L, sectionId);
  const pts = content.districts.flatMap(d => d.poly);
  const [x0, z0, x1, z1] = pts.length ? bbox(pts) : [0, 0, 0, 0];
  const cov = (coverage ?? sectionCoverage(L))[sectionId];
  const own = (portals ?? findPortals(L)).filter(p => p.sections.includes(sectionId)).map(p => p.id);
  return {
    id: sectionId, name: s.name, order: s.order ?? null, version, schema: L.doc.schema, generator,
    requires: s.requires ?? [],
    bounds: [x0, z0, x1, z1], cells: cov?.cells ?? [], tiles: cov?.tiles ?? 0, portals: own,
    districts: content.districts.map(d => d.id),
    contentHash: contentHash({ seed: L.doc.seed, grid: L.doc.grid, section: s, ...content }),
  };
}

/**
 * The world index: global data that always ships (seed, grid, bounds, sections, the global overlay of roads, rail and
 * water) plus the list of shipped sections. Section-local content lives in the manifests.
 */
export function buildWorldIndex(L, { shipped = L.doc.sections.map(s => s.id), versions = {}, generator = 'gen-1' } = {}) {
  const coverage = sectionCoverage(L), portals = findPortals(L);
  const sections = L.doc.sections.map(s => buildManifest(L, s.id, { version: versions[s.id] ?? 1, generator, coverage, portals }));
  const doc = L.doc;
  const overlay = { land: doc.land, water: doc.water, roads: doc.roads, rail: doc.rail, regions: doc.regions };
  return {
    schema: doc.schema, seed: doc.seed, grid: doc.grid, bounds: doc.bounds,
    overlayHash: contentHash(overlay),
    shipped: sections.filter(s => shipped.includes(s.id)).map(s => s.id),
    sections, portals,
  };
}
