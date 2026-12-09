// Streets: a cross-section (arterial, downtown, collector, local, alley) laid along a polyline becomes right-of-way
// edges, kerb lines, lane centre lines (with the lane count per direction), parking strips, sidewalk bands, verges, bike
// lanes and medians, all as polylines on [x, z] points. Pure and engine-free. The result depends only on the
// cross-section and the polyline (there are no random choices, so it is the same on every tile and for every seed).
//
// Conventions: x east, z south, so north is -z. "Left" and "right" are seen along the polyline's direction of travel on a
// top-down map with north up. Offsets are metres from the street axis (the middle of the right-of-way), positive to the
// left. Traffic keeps right (`driveOn: 'right'`): lanes on the right of the axis run forward (direction +1), lanes on the
// left run against the polyline (direction -1), and a lane on the axis (an alley) is shared (direction 0).
import { STREET_PROFILES } from './profiles.js';

const r2 = v => Math.round(v * 100) / 100;
const EPS = 1e-9;

/** Right-of-way of a cross-section: the sum of its strips. */
export function rightOfWay(section) {
  return r2(section.strips.reduce((sum, { width }) => sum + width, 0));
}

/** Kerb to kerb: everything between the outer kerbs, so all but sidewalks and verges (parking and bike lanes count). */
export function kerbToKerb(section) {
  return r2(section.strips.filter(({ kind }) => kind !== 'sidewalk' && kind !== 'verge').reduce((sum, { width }) => sum + width, 0));
}

/** A cross-section by class name (`'arterial'`) or as given (`{ strips, speed?, lanesPerDirection? }`). */
export function resolveSection(spec) {
  if (typeof spec === 'string') {
    const found = STREET_PROFILES[spec];
    if (!found) throw new RangeError(`unknown street class '${spec}' (${Object.keys(STREET_PROFILES).join(', ')})`);
    return { id: spec, ...found };
  }
  if (!spec || !Array.isArray(spec.strips) || !spec.strips.length) throw new TypeError('a street section needs strips');
  return { id: spec.id ?? 'custom', ...spec };
}

/**
 * A cross-section analysed: each strip gets its side, its offsets from the axis and, for lanes, its direction.
 * `from` is the left edge (larger offset), `to` the right edge.
 */
export function analyseSection(spec, { driveOn = 'right' } = {}) {
  const section = resolveSection(spec);
  const row = rightOfWay(section);
  const sign = driveOn === 'left' ? -1 : 1;
  let edge = row / 2;
  const strips = section.strips.map((s, i) => {
    const from = edge, to = edge - s.width;
    edge = to;
    const mid = (from + to) / 2;
    const side = mid > EPS ? 'left' : mid < -EPS ? 'right' : 'centre';
    return { index: i, kind: s.kind, width: s.width, side, from, to, mid };
  });
  // Lanes are numbered from the axis outwards inside each direction; a turn lane is not a travel lane.
  const left = strips.filter(s => s.kind === 'lane' && s.side === 'left').sort((a, b) => a.mid - b.mid);
  const right = strips.filter(s => s.kind === 'lane' && s.side === 'right').sort((a, b) => b.mid - a.mid);
  left.forEach((s, i) => { s.direction = -sign; s.lane = i; });
  right.forEach((s, i) => { s.direction = sign; s.lane = i; });
  for (const s of strips) if (s.kind === 'lane' && s.side === 'centre') { s.direction = 0; s.lane = 0; }
  const travel = strips.filter(s => s.kind === 'lane');
  const outside = strips.filter(s => s.kind !== 'sidewalk' && s.kind !== 'verge');
  return {
    id: section.id, label: section.label, speed: section.speed, row, kerbToKerb: kerbToKerb(section),
    strips, lanes: travel.length, lanesPerDirection: travel.length / 2,
    kerb: outside.length ? { left: outside[0].from, right: outside[outside.length - 1].to } : { left: 0, right: 0 },
  };
}

/** The strip under a lateral offset from the axis (metres, left positive), or null outside the right-of-way. */
export function stripAt(spec, offset) {
  const { strips, row } = spec.strips?.[0]?.from !== undefined ? spec : analyseSection(spec);
  if (Math.abs(offset) > row / 2 + EPS) return null;
  return strips.find(s => offset <= s.from + EPS && offset >= s.to - EPS) ?? null;
}

function clean(line, closed) {
  const out = [];
  for (const p of line) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) out.push([p[0], p[1]]);
  }
  if (closed && out.length > 1) {
    const a = out[0], b = out[out.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-6) out.pop();
  }
  return out;
}

/**
 * Parallel curve of a polyline at `d` metres to its left (negative: right), with mitred joins. A join sharper than
 * `miterLimit` times the offset is cut back to that length. Points with the same index correspond.
 */
export function offsetPolyline(line, d, { closed = false, miterLimit = 4 } = {}) {
  const pts = clean(line, closed), n = pts.length;
  if (n < 2) return pts.map(p => [p[0], p[1]]);
  const segs = closed ? n : n - 1;
  const normal = i => {
    const a = pts[i], b = pts[(i + 1) % n];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
    return [dz / l, -dx / l];                       // left of the direction of travel
  };
  const ns = Array.from({ length: segs }, (_, i) => normal(i));
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const hasPrev = closed || i > 0, hasNext = closed || i < n - 1;
    const n0 = hasPrev ? ns[(i - 1 + segs) % segs] : ns[i], n1 = hasNext ? ns[i % segs] : ns[i - 1];
    let mx = n0[0] + n1[0], mz = n0[1] + n1[1];
    const dot = n0[0] * n1[0] + n0[1] * n1[1];
    if (1 + dot < 1e-6) { mx = n0[0]; mz = n0[1]; }        // a full reversal has no mitre
    else { const k = 1 / (1 + dot); mx *= k; mz *= k; }
    const len = Math.hypot(mx, mz);
    if (len > miterLimit) { mx *= miterLimit / len; mz *= miterLimit / len; }
    out[i] = [pts[i][0] + mx * d, pts[i][1] + mz * d];
  }
  return out;
}

/** Number of segments of an offset line that run backwards against the source line: a fold, from a curve tighter than the offset. */
function folds(source, offset, closed) {
  const pts = clean(source, closed), n = pts.length, segs = closed ? n : n - 1;
  let count = 0;
  for (let i = 0; i < segs; i++) {
    const a = pts[i], b = pts[(i + 1) % n], c = offset[i], d = offset[(i + 1) % n];
    if ((b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1]) <= 0) count++;
  }
  return count;
}

function length(line, closed) {
  let sum = 0;
  for (let i = 0; i < line.length - (closed ? 0 : 1); i++) {
    const p = line[i], q = line[(i + 1) % line.length];
    sum += Math.hypot(q[0] - p[0], q[1] - p[1]);
  }
  return sum;
}

/**
 * Lay a cross-section along a polyline.
 *
 * `buildStreet({ section, line, closed, driveOn, miterLimit })` where `section` is a class name (`'collector'`) or
 * `{ strips, speed? }`. Returns
 * - `row`, `kerbToKerb`, `length`, `speed`, `lanesPerDirection`, `line` (the axis, cleaned);
 * - `propertyLines` and `kerbs` as `{ left, right }` polylines (kerbs sit on the outer edge of the outermost
 *   non-sidewalk strip: parking and bike lanes are inside it);
 * - `strips`: every strip as `{ kind, side, width, from, to, direction?, lane?, edges: { left, right }, centre }`, where
 *   `edges` and `centre` are polylines with one point per axis vertex;
 * - the same strips grouped as `lanes` (each with `direction` and `lane`, 0 nearest the axis), `parking`, `sidewalks`,
 *   `verges`, `bikes`, `medians` and `turns`;
 * - `warnings`: strings, for example where the curve is tighter than half the right-of-way and an edge folds.
 */
export function buildStreet({ section, line, closed = false, driveOn = 'right', miterLimit = 4 }) {
  const info = analyseSection(section, { driveOn });
  const axis = clean(line, closed);
  if (axis.length < 2) throw new RangeError('a street needs a polyline of at least two distinct points');
  const cache = new Map();
  const at = d => {
    const key = d.toFixed(4);
    if (!cache.has(key)) cache.set(key, Math.abs(d) < EPS ? axis.map(p => [p[0], p[1]]) : offsetPolyline(axis, d, { closed, miterLimit }));
    return cache.get(key);
  };
  const strips = info.strips.map(s => ({
    kind: s.kind, side: s.side, width: s.width, from: s.from, to: s.to,
    ...(s.direction !== undefined ? { direction: s.direction, lane: s.lane } : {}),
    edges: { left: at(s.from), right: at(s.to) }, centre: at(s.mid),
  }));
  const pick = kind => strips.filter(s => s.kind === kind);
  const warnings = [];
  const outer = folds(axis, at(info.row / 2), closed) + folds(axis, at(-info.row / 2), closed);
  if (outer) warnings.push(`the right-of-way edge folds at ${outer} segment(s): the curve is tighter than half the right-of-way (${r2(info.row / 2)} m)`);
  return {
    class: info.id, row: info.row, kerbToKerb: info.kerbToKerb, length: length(axis, closed), speed: info.speed,
    lanesPerDirection: info.lanesPerDirection, closed, line: axis,
    propertyLines: { left: at(info.row / 2), right: at(-info.row / 2) },
    kerbs: { left: at(info.kerb.left), right: at(info.kerb.right) },
    strips, lanes: strips.filter(s => s.kind === 'lane'), parking: pick('parking'), sidewalks: pick('sidewalk'),
    verges: pick('verge'), bikes: pick('bike'), medians: pick('median'), turns: pick('turn'), warnings,
  };
}
