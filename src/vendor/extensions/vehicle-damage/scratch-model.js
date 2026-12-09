// Car scratches, the model-agnostic part: no three.js, no DOM. A scratch is a stroke in the vehicle's model frame (metres, the same
// frame as the contact `localPoint` and the crumple's dents). Strokes are painted into a small object-space mask (scratch-paint.js)
// that the car's paint samples (scratch-gpu.js), so a model needs no UVs. This file holds what a physics layer and a save file need:
// the mask layout (a box projection of the model's bounds onto five face tiles), the face a normal selects, the stroke records and
// their validation, and the generators that turn contacts into strokes (a scrape along a wall, a bump scuff, gashes around a dent).

export const FACES = Object.freeze(['+x', '-x', '+y', '+z', '-z']);
// [u axis, v axis] of each face tile in model coordinates (x right, y up, z forward). The underside has no tile.
const FACE_AXES = Object.freeze([[2, 1], [2, 1], [0, 2], [0, 1], [0, 1]]);
export const FACE_BLEND_POWER = 6; // the shader weights the three axis faces by |n|^6; painting uses the same weights
export const FACE_MIN_WEIGHT = 0.12;
export const STROKE_KINDS = Object.freeze({ scrape: 0, scuff: 1, gash: 2 });
const KIND_COUNT = 3;

// Per-tier budgets. `size` is the mask edge in texels, `masks` the most masks alive at once (the pool evicts the least recently
// seen car's mask beyond it), `strokes` the strokes one car keeps, `detail` 0 for the simpler shader path (one direction bin, no
// groove normals, one haze scale).
export const SCRATCH_TIERS = Object.freeze({
  HIGH: Object.freeze({ size: 512, masks: 10, strokes: 192, mips: false, detail: 1 }),
  MEDIUM: Object.freeze({ size: 384, masks: 8, strokes: 160, mips: false, detail: 1 }),
  LOW: Object.freeze({ size: 256, masks: 6, strokes: 128, mips: false, detail: 0 }),
  MINIMAL: Object.freeze({ size: 128, masks: 4, strokes: 64, mips: false, detail: 0 }),
});
export const scratchTier = quality => SCRATCH_TIERS[quality] ?? SCRATCH_TIERS.MEDIUM;
export const MAX_STROKES = SCRATCH_TIERS.HIGH.strokes;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round2 = value => Math.round(value * 100) / 100;

// ---- hashing -----------------------------------------------------------------------------------------------------------------
// Deterministic integer hash and value noise: replaying the same strokes always paints the same mask.
export function hash32(...values) {
  let h = 0x811c9dc5;
  for (const value of values) {
    h ^= (Math.imul(Math.round(value * 64) | 0, 0x9e3779b1) >>> 0);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return h >>> 0;
}
export const hash01 = (...values) => hash32(...values) / 4294967296;
export function noise1(seed, x) {
  const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
  return hash01(seed, i) * (1 - u) + hash01(seed, i + 1) * u;
}

// ---- faces and layout ---------------------------------------------------------------------------------------------------------
// The faces a surface normal samples, with the weights the shader gives them. A stroke is painted into every face that carries at
// least FACE_MIN_WEIGHT of it, so the blended look matches the painted strokes.
export function faceWeights(nx, ny, nz, out = []) {
  out.length = 0;
  const x = Math.abs(nx) ** FACE_BLEND_POWER, y = Math.abs(ny) ** FACE_BLEND_POWER, z = Math.abs(nz) ** FACE_BLEND_POWER;
  const total = x + y + z;
  if (!(total > 0)) return out;
  if (x / total >= FACE_MIN_WEIGHT) out.push({ face: nx >= 0 ? 0 : 1, weight: x / total });
  if (ny > 0 && y / total >= FACE_MIN_WEIGHT) out.push({ face: 2, weight: y / total });
  if (z / total >= FACE_MIN_WEIGHT) out.push({ face: nz >= 0 ? 3 : 4, weight: z / total });
  return out;
}

// A normal for a point that came without one: the box axis it is furthest along (the same call damageZone makes).
export function outwardNormal(point, min, size) {
  const unit = [0, 1, 2].map(i => (point[i] - min[i]) / Math.max(1e-6, size[i]) * 2 - 1);
  const axis = Math.abs(unit[0]) > Math.abs(unit[2]) ? 0 : 2;
  const out = [0, 0, 0];
  if (Math.abs(unit[1]) > Math.abs(unit[axis]) && unit[1] > 0) out[1] = 1;
  else out[axis] = unit[axis] >= 0 ? 1 : -1;
  return out;
}

// Pack the five face tiles of a box (`min`, `size` in metres) into a square atlas. Every tile gets the same texel density: the
// largest one at which the tiles (each with a 2 texel gutter) still shelf-pack into `atlas` texels. Returns `d` (texels per metre)
// and, per face, its rectangle in texels: `x`, `y`, `w`, `h` (the usable area) with the axes it maps.
export function scratchLayout(min, size, atlas, gutter = 2) {
  const extent = FACE_AXES.map(([u, v]) => [size[u], size[v]]);
  const place = density => {
    const tiles = extent.map(([a, b], face) => ({ face, w: Math.max(4, Math.floor(a * density)), h: Math.max(4, Math.floor(b * density)) }));
    const order = [...tiles].sort((p, q) => q.h - p.h || p.face - q.face);
    let x = 0, y = 0, row = 0;
    for (const tile of order) {
      const width = tile.w + gutter * 2, height = tile.h + gutter * 2;
      if (width > atlas) return null;
      if (x + width > atlas) { x = 0; y += row; row = 0; }
      if (y + height > atlas) return null;
      tile.x = x + gutter;
      tile.y = y + gutter;
      x += width;
      row = Math.max(row, height);
    }
    return tiles;
  };
  let low = 1, high = atlas, best = place(low);
  for (let i = 0; i < 22; i++) {
    const mid = (low + high) / 2, tiles = place(mid);
    if (tiles) { low = mid; best = tiles; } else high = mid;
  }
  return { atlas, density: low, min: [...min], size: [...size],
    tiles: best.map(({ face, x, y, w, h }) => ({ face, x, y, w, h, u: FACE_AXES[face][0], v: FACE_AXES[face][1] })) };
}

// Texel coordinates (continuous, texel centres at integers) of a model-frame point on one face tile.
export function faceTexel(layout, face, point, out = [0, 0]) {
  const tile = layout.tiles[face];
  const fu = clamp((point[tile.u] - layout.min[tile.u]) / Math.max(1e-6, layout.size[tile.u]), 0, 1);
  const fv = clamp((point[tile.v] - layout.min[tile.v]) / Math.max(1e-6, layout.size[tile.v]), 0, 1);
  out[0] = tile.x + fu * (tile.w - 1);
  out[1] = tile.y + fv * (tile.h - 1);
  return out;
}

// Per-face uniform rectangles for the shader: (u0, v0, du, dv) in atlas UV, aimed at texel centres.
export function tileUniforms(layout) {
  return layout.tiles.map(({ x, y, w, h }) => [(x + 0.5) / layout.atlas, (y + 0.5) / layout.atlas, (w - 1) / layout.atlas, (h - 1) / layout.atlas]);
}

// The box that bounds the scratchable meshes, padded a little so a bumper contact on the collision box still lands on the tile.
export function boundsOf(points, pad = 0.03) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const point of points) for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], point[i]); max[i] = Math.max(max[i], point[i]); }
  return { min: min.map(value => value - pad), size: max.map((value, i) => value - min[i] + pad * 2) };
}

// ---- strokes ------------------------------------------------------------------------------------------------------------------
// { k: 0 scrape | 1 scuff | 2 gash, a: [x, y, z] (a scrape's older end, the centre of the others), b: [x, y, z] (a scrape's newer
// end), n: [x, y, z] (outward surface normal), w: metres (a scrape's band width, the others' radius), s: 0..1 strength, seed }
export function makeStroke(kind, a, b, n, w, s, seed) {
  const length = Math.hypot(n[0], n[1], n[2]) || 1;
  return { k: kind, a: a.map(round2), b: b.map(round2), n: n.map(value => round2(value / length)),
    w: round2(clamp(w, 0.01, 2)), s: round2(clamp(s, 0.05, 1)), seed: seed >>> 0 };
}

const vector = (value, limit) => Array.isArray(value) && value.length === 3 && value.every(item => Number.isFinite(item) && Math.abs(item) <= limit);
// A stroke from a save file or a replay, or null: a hand-edited record cannot paint outside the model or run the brush for ever.
export function sanitizeStroke(stroke) {
  if (!stroke || typeof stroke !== 'object') return null;
  const { k, a, b, n, w, s, seed } = stroke;
  if (!Number.isInteger(k) || k < 0 || k >= KIND_COUNT || !vector(a, 20) || !vector(b, 20) || !vector(n, 1.01)) return null;
  if (!Number.isFinite(w) || w <= 0 || w > 2 || !Number.isFinite(s) || s <= 0 || s > 1 || !Number.isInteger(seed)) return null;
  if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 40) return null;
  return makeStroke(k, a, b, n, w, s, seed);
}
export function sanitizeStrokes(list, limit = MAX_STROKES) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const stroke of list.slice(-limit)) {
    const clean = sanitizeStroke(stroke);
    if (clean) out.push(clean);
  }
  return out;
}

// Append strokes to a car's list, newest last, dropping the oldest beyond the cap.
export function pushStrokes(list, strokes, limit = MAX_STROKES) {
  for (const stroke of strokes) list.push(stroke);
  if (list.length > limit) list.splice(0, list.length - limit);
  return list;
}

const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const unit = value => {
  const length = Math.hypot(value[0], value[1], value[2]);
  return length > 1e-6 ? [value[0] / length, value[1] / length, value[2] / length] : null;
};
// `slide` projected onto the surface the normal describes, unit length; null when the car is not sliding along the surface.
export function surfaceSlide(slide, normal) {
  const along = dot(slide, normal);
  return unit([slide[0] - normal[0] * along, slide[1] - normal[1] * along, slide[2] - normal[2] * along]);
}

// ---- generators ---------------------------------------------------------------------------------------------------------------
export const SCRAPE_MIN_SPEED = 1.2;      // m/s of tangential sliding that marks the paint
export const SCRAPE_MAX_LENGTH = 6;       // a merged scrape stroke is closed beyond this length
const SCRAPE_JOIN_DISTANCE = 0.55;        // a sample this close to the previous stroke's end continues it

// A scrape starts as worn clear coat (faster: more of it) and wears through, toward primer and metal, the longer it rubs.
export const scrapeStrength = speed => clamp(0.3 + speed / 40, 0.3, 0.75);
const SCRAPE_WEAR_STEP = 0.01;            // strength each contact sample of an ongoing scrape adds (about 0.6 per second at 60 Hz)
const wear = (current, strength) => round2(Math.min(1, Math.max(current, strength) + SCRAPE_WEAR_STEP));
const REPEAT_WEAR = 0.15;                 // strength a new scrape over an older one's line adds to it

// A new scrape stroke that runs over an older one in `list` (same face, same line, overlapping span) deepens that one instead of
// stacking a copy: the paint wears through where a car scrapes the same place twice. Returns the older stroke, grown to cover both,
// or null.
export function reinforce(list, stroke) {
  if (stroke.k !== STROKE_KINDS.scrape) return null;
  for (let i = list.length - 1; i >= 0; i--) {
    const old = list[i];
    if (old === stroke || old.k !== STROKE_KINDS.scrape || dot(old.n, stroke.n) < 0.85) continue;
    const course = unit([old.b[0] - old.a[0], old.b[1] - old.a[1], old.b[2] - old.a[2]]);
    if (!course) continue;
    const place = point => {
      const d = [point[0] - old.a[0], point[1] - old.a[1], point[2] - old.a[2]], t = dot(d, course);
      return { t, lateral: Math.hypot(d[0] - course[0] * t, d[1] - course[1] * t, d[2] - course[2] * t) };
    };
    const p = place(stroke.a), q = place(stroke.b);
    const length = Math.hypot(old.b[0] - old.a[0], old.b[1] - old.a[1], old.b[2] - old.a[2]);
    if (p.lateral > 0.1 || q.lateral > 0.1 || Math.max(p.t, q.t) < 0 || Math.min(p.t, q.t) > length) continue;
    const from = Math.min(0, p.t, q.t), to = Math.max(length, p.t, q.t);
    if (to - from > SCRAPE_MAX_LENGTH) continue;
    const a = [...old.a];
    old.a = [0, 1, 2].map(k => round2(a[k] + course[k] * from));
    old.b = [0, 1, 2].map(k => round2(a[k] + course[k] * to));
    old.s = round2(Math.min(1, Math.max(old.s, stroke.s) + REPEAT_WEAR));
    old.w = Math.max(old.w, stroke.w);
    return old;
  }
  return null;
}

// One scrape sample: the car's contact point `point` slid `slide` (unit, model frame, the direction the car moves relative to what
// it rubs) at `speed` m/s over the `dt` seconds since the last sample. The older end of the mark is where the contact was `dt`
// ago, ahead of the point along the slide. The sample extends the previous stroke when it carries on the same line, else starts
// one; returns the stroke to store and paint (`added`: true for a new stroke).
export function scrapeSample(trail, { point, normal, slide, speed, dt, serial }) {
  const direction = surfaceSlide(slide, normal);
  if (!direction || !(speed >= SCRAPE_MIN_SPEED)) return null;
  const reach = clamp(speed * Math.min(dt, 0.25) * 0.9, 0.3, 1.8);
  const older = [point[0] + direction[0] * reach, point[1] + direction[1] * reach, point[2] + direction[2] * reach];
  const last = trail.stroke;
  if (last && last.k === 0 && dot(last.n, normal) > 0.85) {
    const course = unit([last.b[0] - last.a[0], last.b[1] - last.a[1], last.b[2] - last.a[2]]);
    const offset = [point[0] - last.b[0], point[1] - last.b[1], point[2] - last.b[2]];
    const ahead = course ? dot(offset, course) : 0;
    const lateral = course ? Math.hypot(offset[0] - course[0] * ahead, offset[1] - course[1] * ahead, offset[2] - course[2] * ahead) : 0;
    const length = course ? Math.hypot(last.b[0] - last.a[0], last.b[1] - last.a[1], last.b[2] - last.a[2]) : 0;
    if (course && dot(course, direction) < -0.9 && lateral < 0.14 && Math.abs(ahead) < SCRAPE_JOIN_DISTANCE + reach && length < SCRAPE_MAX_LENGTH) {
      // The car keeps sliding the same way along the same line: the stroke grows at its newer end (and never shrinks).
      if (ahead > 0) last.b = [point[0], point[1], point[2]].map(round2);
      last.s = wear(last.s, scrapeStrength(speed));
      return { stroke: last, added: false };
    }
  }
  const width = clamp(0.03 + speed * 0.0025, 0.03, 0.06);
  const stroke = makeStroke(STROKE_KINDS.scrape, older, point, normal, width, scrapeStrength(speed), hash32(serial, point[0], point[2]));
  trail.stroke = stroke;
  return { stroke, added: true };
}

// A scrape along a flat flank: the wall touches the whole stretch of the car's side between `front` and `rear` (model-frame points on
// the flank), so the mark covers that span at once and the car's sliding only repeats it; it grows when more of the side touches.
export function scrapeSpan(trail, { front, rear, normal, speed, serial }) {
  if (!(speed >= SCRAPE_MIN_SPEED)) return null;
  const strength = scrapeStrength(speed);
  const last = trail.stroke;
  if (last && last.k === STROKE_KINDS.scrape && dot(last.n, normal) > 0.85) {
    const course = unit([last.b[0] - last.a[0], last.b[1] - last.a[1], last.b[2] - last.a[2]]);
    const length = Math.hypot(last.b[0] - last.a[0], last.b[1] - last.a[1], last.b[2] - last.a[2]);
    const side = point => { const d = [point[0] - last.a[0], point[1] - last.a[1], point[2] - last.a[2]], t = course ? dot(d, course) : 0;
      return { t, lateral: Math.hypot(d[0] - (course?.[0] ?? 0) * t, d[1] - (course?.[1] ?? 0) * t, d[2] - (course?.[2] ?? 0) * t) }; };
    const f = side(front), r = side(rear);
    if (course && f.lateral < 0.14 && r.lateral < 0.14 && Math.max(f.t, r.t) - Math.min(f.t, r.t, 0) < SCRAPE_MAX_LENGTH && length < SCRAPE_MAX_LENGTH) {
      const from = Math.min(0, f.t, r.t), to = Math.max(length, f.t, r.t);
      last.a = [0, 1, 2].map(i => round2(last.a[i] + course[i] * from));
      last.b = [0, 1, 2].map(i => round2(last.a[i] + course[i] * (to - from)));
      last.s = wear(last.s, strength);
      return { stroke: last, added: false };
    }
  }
  const stroke = makeStroke(STROKE_KINDS.scrape, front, rear, normal, clamp(0.03 + speed * 0.0025, 0.03, 0.06), strength,
    hash32(serial, front[0], front[2], rear[2]));
  trail.stroke = stroke;
  return { stroke, added: true };
}

// An impact's second end: `slide` (model frame, unit, along the surface) is the way the bodies slid as they hit, and the painter runs
// the impact's gouges along a→b. Without a slide b is a, and the gouges point every way.
const slideEnd = (point, slide) => slide ? point.map((value, i) => value + slide[i] * IMPACT_SLIDE_M) : point;
export const IMPACT_SLIDE_M = 0.05;

// A light bump: a scuff patch with a few short silver scratches, sized by the closing speed.
export function bumpStroke({ point, normal, speed, serial, slide = null }) {
  return makeStroke(STROKE_KINDS.scuff, point, slideEnd(point, slide), normal, clamp(0.08 + speed * 0.018, 0.1, 0.26),
    clamp(0.4 + speed * 0.06, 0.4, 1), hash32(serial, point[0], point[1], point[2]));
}

// A hard hit: gashes, short deep scratches with chipped edges, at the struck spot (a corner hit marks where the bodies met, not the
// whole panel). `stage` 0 is the first sign (delta-v 3 m/s), 1 a heavier hit (7 m/s): each adds its own, larger set. They spread
// with the crush (a 40 km/h wall hit's ~1 m crumple carries ~0.5 m of marks): at 0.36 m most of a crumpled fender stayed clean
// (blind review 7).
export function gashStrokes({ point, normal, deltaV, serial, stage = 0, slide = null }) {
  const radius = clamp(0.08 + deltaV * 0.035, 0.12, 0.45) * (stage ? 1.2 : 1);
  const count = stage ? 2 : 1;
  const strokes = [];
  for (let i = 0; i < count; i++) {
    strokes.push(makeStroke(STROKE_KINDS.gash, point, slideEnd(point, slide), normal, radius * (1 - i * 0.2),
      clamp(0.55 + deltaV * 0.05, 0.55, 1), hash32(serial, stage, i, point[0], point[2])));
  }
  return strokes;
}

// ---- per-car trail ------------------------------------------------------------------------------------------------------------
export const newTrail = () => ({ stroke: null, tick: -Infinity, serial: 0 });
export const trailWarm = (trail, tick, gap = 14) => tick - trail.tick <= gap;
