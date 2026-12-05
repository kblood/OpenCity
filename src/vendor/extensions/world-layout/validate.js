// Validation of a world-layout document. Errors block shipping; warnings are things generators or authors still owe.
//   structure     ids unique, references resolve, shapes well formed, road classes known
//   connectivity  every macro road joins the main network (or touches the bounds, i.e. continues off-map)
//   slopes        authored terrain under each road and rail line against its class limit (warning: generators grade)
//   access        every POI, service and station within reach of a road, rail line or navigable channel
//   coverage      per-section gap p95 under a limit ("no empty filler" at macro level)
import { SCHEMA, ROAD_CLASSES } from './schema.js';
import { compileLayout } from './layout.js';
import { polylineDistance, segmentDistance, walkPolyline } from './geometry.js';
import { coverageAnchors, createGapField, sampleCoverage } from './sample.js';

export const DEFAULT_LIMITS = {
  joinTolerance: 60,          // m: a road joins another when a vertex lies this close to it
  boundsTolerance: 120,       // m: a road reaching this close to the bounds continues off-map
  access: 400,                // m: POI to nearest road / rail / channel
  coverageP95: 800,           // m: per section
  grade: { highway: 0.06, causeway: 0.05, arterial: 0.08, rural: 0.1, local: 0.12, alley: 0.15, dirt: 0.2, rail: 0.03, metro: 0.04 },
};

const isPoint = p => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/**
 * @param {object} doc world-layout document (or a compiled layout)
 * @param {{ limits?: object, coverage?: boolean, slopes?: boolean, compileOptions?: object }} [opts]
 * @returns {{ ok: boolean, errors: string[], warnings: string[], stats: object }}
 */
export function validateLayout(doc, { limits = {}, coverage = true, slopes = true, compileOptions } = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits, grade: { ...DEFAULT_LIMITS.grade, ...(limits.grade ?? {}) } };
  const errors = [], warnings = [], stats = {};
  const raw = doc.doc ?? doc;
  if (raw.schema !== SCHEMA && raw.schema !== undefined) errors.push(`schema is ${raw.schema}, expected ${SCHEMA}`);
  let L;
  try { L = doc.doc ? doc : compileLayout(raw, compileOptions); } catch (e) { return { ok: false, errors: [...errors, e.message], warnings, stats }; }
  const d = L.doc;

  // ---- structure ----
  const ids = (list, name) => {
    const seen = new Set();
    for (const x of list ?? []) {
      if (x.id === undefined) continue;
      if (seen.has(x.id)) errors.push(`${name}: duplicate id ${x.id}`);
      seen.add(x.id);
    }
    return seen;
  };
  for (const key of ['land', 'water', 'regions', 'sections', 'districts', 'roads', 'rail', 'stations', 'bus', 'airfields', 'pois']) ids(d[key], key);
  const regionIds = new Set((d.regions ?? []).map(r => r.id)), railIds = new Set((d.rail ?? []).map(r => r.id));
  for (const s of d.sections) for (const req of s.requires ?? []) if (!L.sectionIds.has(req)) errors.push(`section ${s.id}: requires unknown section ${req}`);
  for (const x of d.districts) {
    if (!L.sectionIds.has(x.section)) errors.push(`district ${x.id}: unknown section ${x.section}`);
    if (x.region && regionIds.size && !regionIds.has(x.region)) errors.push(`district ${x.id}: unknown region ${x.region}`);
    if (!Array.isArray(x.poly) || x.poly.length < 3 || !x.poly.every(isPoint)) errors.push(`district ${x.id}: poly needs 3+ [x, z] points`);
  }
  for (const s of d.sections) if (!d.districts.some(x => x.section === s.id)) warnings.push(`section ${s.id}: has no districts`);
  for (const r of d.roads) {
    if (!ROAD_CLASSES.includes(r.class)) errors.push(`road ${r.id}: unknown class ${r.class}`);
    if (!Array.isArray(r.line) || r.line.length < 2 || !r.line.every(isPoint)) errors.push(`road ${r.id}: line needs 2+ [x, z] points`);
  }
  for (const r of d.rail) if (!Array.isArray(r.line) || r.line.length < 2 || !r.line.every(isPoint)) errors.push(`rail ${r.id}: line needs 2+ [x, z] points`);
  for (const s of d.stations ?? []) {
    if (!isPoint(s.at)) errors.push(`station ${s.id}: bad position`);
    for (const l of s.lines ?? []) if (!railIds.has(l)) errors.push(`station ${s.id}: unknown line ${l}`);
  }
  for (const p of [...(d.pois ?? []), ...(d.services ?? [])]) if (!isPoint(p.at)) errors.push(`poi ${p.id ?? p.name}: bad position`);
  if (errors.length) return { ok: false, errors, warnings, stats };

  // ---- connectivity of the macro road network ----
  const roads = d.roads, n = roads.length, parent = roads.map((_, i) => i);
  const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const touches = (a, b) => a.line.some(([x, z]) => polylineDistance(x, z, b.line, b.closed) <= lim.joinTolerance);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (touches(roads[i], roads[j]) || touches(roads[j], roads[i])) parent[find(i)] = find(j);
  const groups = {};
  for (let i = 0; i < n; i++) (groups[find(i)] ??= []).push(roads[i]);
  const main = Object.values(groups).sort((a, b) => b.length - a.length)[0] ?? [];
  const b = d.bounds, nearBounds = ([x, z]) => x - b.minX <= lim.boundsTolerance || b.maxX - x <= lim.boundsTolerance || z - b.minZ <= lim.boundsTolerance || b.maxZ - z <= lim.boundsTolerance;
  for (const g of Object.values(groups)) {
    if (g === main) continue;
    const offMap = g.some(r => nearBounds(r.line[0]) || nearBounds(r.line.at(-1)));
    const names = g.map(r => r.id).join(', ');
    if (offMap) warnings.push(`roads [${names}] are not joined to the main network inside the map (they continue off-map)`);
    else errors.push(`roads [${names}] are not joined to the main network`);
  }
  stats.roadGroups = Object.keys(groups).length;

  // ---- slopes (authored terrain only; generators grade, cut and bridge) ----
  if (slopes) {
    const check = (item, limit, label) => {
      let worst = 0, prevH = null;
      walkPolyline(item.line, 20, (x, z, len) => {
        const h = L.heightAt(x, z);
        if (prevH !== null) worst = Math.max(worst, Math.abs(h - prevH) / len);
        prevH = h;
      });
      if (worst > limit) warnings.push(`${label} ${item.id}: authored terrain reaches ${(worst * 100).toFixed(1)} % (limit ${(limit * 100).toFixed(0)} %), needs grading, switchbacks or a tunnel`);
    };
    for (const r of d.roads) check(r, lim.grade[r.class] ?? 0.1, 'road');
    for (const r of d.rail) check(r, r.kind === 'metro' ? lim.grade.metro : lim.grade.rail, 'rail');
  }

  // ---- access ----
  const { segs } = coverageAnchors(L, { channels: true });
  const near = (x, z) => segs.some(([a, c]) => segmentDistance(x, z, a, c) <= lim.access);
  for (const p of [...(d.pois ?? []), ...(d.services ?? []), ...(d.stations ?? [])]) {
    if (!near(p.at[0], p.at[1])) warnings.push(`${p.id ?? p.name}: more than ${lim.access} m from any road, rail or channel`);
  }

  // ---- coverage ----
  if (coverage) {
    const cov = sampleCoverage(L);
    stats.coverage = cov;
    for (const [sec, c] of Object.entries(cov)) {
      if (c.p95 > lim.coverageP95) errors.push(`section ${sec}: coverage gap p95 ${c.p95} m exceeds ${lim.coverageP95} m (empty filler)`);
    }
  }
  stats.counts = { districts: d.districts.length, sections: d.sections.length, roads: d.roads.length, rail: d.rail.length, pois: (d.pois ?? []).length };
  return { ok: errors.length === 0, errors, warnings, stats };
}

export { createGapField };
