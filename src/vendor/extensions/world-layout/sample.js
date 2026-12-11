// Raster measurements of a compiled layout: land and water areas, district and section areas, and the coverage gap
// (how far any point of land is from the nearest macro road, rail line, POI, service, station or navigable channel).
// Used by validation, the editor and build tooling; never at game runtime.
import { segmentDistance } from './geometry.js';

/**
 * @param {ReturnType<import('./layout.js').compileLayout>} L
 * @param {{ step?: number, bounds?: {minX,maxX,minZ,maxZ}, keepSamples?: boolean }} [opts]
 */
export function sampleAreas(L, { step = 48, bounds = L.doc.bounds, keepSamples = false } = {}) {
  const cell = step * step / 1e6;
  const out = { step, landKm2: 0, inlandKm2: 0, seaKm2: 0, unassignedKm2: 0, district: {}, section: {}, samples: keepSamples ? [] : null };
  for (const s of L.doc.sections) out.section[s.id] = 0;
  for (let z = bounds.minZ + step / 2; z < bounds.maxZ; z += step) {
    for (let x = bounds.minX + step / 2; x < bounds.maxX; x += step) {
      if (!L.isLand(x, z)) { out.seaKm2 += cell; continue; }
      if (L.inlandWaterAt(x, z)) { out.inlandKm2 += cell; continue; }
      out.landKm2 += cell;
      const d = L.districtAt(x, z);
      if (!d) out.unassignedKm2 += cell;
      else out.district[d.id] = (out.district[d.id] ?? 0) + cell;
      const sec = d?.section ?? L.sectionAt(x, z);
      if (sec) out.section[sec] = (out.section[sec] ?? 0) + cell;
      if (keepSamples) out.samples.push([x, z, sec]);
    }
  }
  const r = v => +v.toFixed(3);
  for (const k of ['landKm2', 'inlandKm2', 'seaKm2', 'unassignedKm2']) out[k] = r(out[k]);
  for (const m of [out.district, out.section]) for (const k in m) m[k] = r(m[k]);
  return out;
}

/** Segments and points that count as "something to do or somewhere to go" for the coverage gap. */
export function coverageAnchors(L, { channels = true } = {}) {
  const doc = L.doc, segs = [], points = [];
  for (const r of [...doc.roads, ...doc.rail]) {
    for (const line of [r.line, ...(r.branch ? [r.branch] : [])]) {
      const n = line.length;
      for (let i = 0; i < n - (r.closed && line === r.line ? 0 : 1); i++) segs.push([line[i], line[(i + 1) % n]]);
    }
  }
  if (channels) for (const s of L.waterLines) segs.push([s.a, s.b]);
  for (const list of [doc.pois, doc.services, doc.stations]) for (const p of list ?? []) points.push(p.at);
  return { segs, points };
}

/** A bucketed nearest-distance query over anchors. */
export function createGapField({ segs, points }, bucket = 512) {
  const buckets = new Map(), key = (i, j) => `${i},${j}`;
  const put = (i, j, item) => { const k = key(i, j); let b = buckets.get(k); if (!b) buckets.set(k, b = []); b.push(item); };
  for (const p of points) put(Math.floor(p[0] / bucket), Math.floor(p[1] / bucket), { p });
  for (const s of segs) {
    const len = Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1]), n = Math.max(1, Math.ceil(len / (bucket / 2)));
    const seen = new Set();
    for (let k = 0; k <= n; k++) {
      const x = s[0][0] + (s[1][0] - s[0][0]) * k / n, z = s[0][1] + (s[1][1] - s[0][1]) * k / n;
      const i = Math.floor(x / bucket), j = Math.floor(z / bucket), kk = key(i, j);
      if (!seen.has(kk)) { seen.add(kk); put(i, j, { s }); }
    }
  }
  return function gap(x, z, maxRings = 12) {
    const ci = Math.floor(x / bucket), cj = Math.floor(z / bucket);
    let best = Infinity;
    for (let ring = 0; ring <= maxRings; ring++) {
      for (let i = ci - ring; i <= ci + ring; i++) {
        for (let j = cj - ring; j <= cj + ring; j++) {
          if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== ring) continue;
          for (const it of buckets.get(key(i, j)) ?? []) {
            const d = it.p ? Math.hypot(it.p[0] - x, it.p[1] - z) : segmentDistance(x, z, it.s[0], it.s[1]);
            if (d < best) best = d;
          }
        }
      }
      if (best <= ring * bucket) return best;
    }
    return best;
  };
}

/** Coverage gap per section: { [sectionId]: { p50, p95, max, samples } } in metres. */
export function sampleCoverage(L, { step = 64, channels = true } = {}) {
  const gap = createGapField(coverageAnchors(L, { channels }));
  const { samples } = sampleAreas(L, { step, keepSamples: true });
  const per = {};
  for (const [x, z, sec] of samples) (per[sec] ??= []).push(gap(x, z));
  const out = {};
  for (const [sec, list] of Object.entries(per)) {
    list.sort((a, b) => a - b);
    const q = f => Math.round(list[Math.min(list.length - 1, Math.floor(list.length * f))]);
    out[sec] = { p50: q(0.5), p95: q(0.95), max: Math.round(list.at(-1)), samples: list.length };
  }
  return out;
}
