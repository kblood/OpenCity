// The wear field painter: scratch strokes (vehicle-damage scratch-model.js, unchanged format and events) painted into a per-car RGBA8
// field in UV1. Pure: typed arrays only.
//
// A3e painted the strokes into five box-projected face tiles and the shader projected the fragment's current position onto them, so a
// mark stayed where the metal had been before a dent (and a dent pushed a mark off its own face). Here every texel of the field belongs
// to one point of the model's rest surface (UV1 is never touched by the crumple deformer), so a mark stays on the metal it was painted
// on and follows every dent, on any LOD, at any later time.
//
// Field channels:
//   R scuff (worn clear coat: fine parallel scratches and a matte haze)
//   G gouge (deep marks through to primer and bare metal)
//   BA the stroke's across coordinate as a phase: (cos, sin) of 2 pi across / period, times a confidence, stored as
//      v * 0.5 + 0.5. The confidence drops to 0 where the phase turns too fast per texel to filter (a sliver of the atlas, steep to
//      its projection: a wheel-arch lip); the shader draws only the haze there, not lines.
//
// The lines are drawn from the across coordinate (metres on the surface, at right angles to the slide), not from a direction in
// UV1 axes. The direction of a surface line in UV1 changes from triangle to triangle (and at every chart seam), and lines drawn
// from a texel's direction in UV1 metres stepped at triangle edges and bent into contour ripples round a scuff (the first blind
// review). The across coordinate is one smooth 3D quantity, so a line runs straight over triangles and seams, and the shader
// takes the line's direction from the phase's own gradient. The phase wraps every `period` metres (fieldPeriod below): a field
// texel holds a smooth phase, so a line comes out sharper than the texels.
//
// Painting works in 3D, against the model's rest triangles: a stroke defines a frame on the surface (origin a, `d` along the slide,
// `t` across it, `n` out of the paint). Only triangles that face the stroke and stand proud of it are painted: the contact plane is
// the outermost surface point near the stroke, and a texel more than `reach` behind it (a recessed door belly, a window, the inside of
// a wheel arch, the far flank) is never marked. A light rub marks the high points only; a hard grind reaches into the hollows.
import { IMPACT_SLIDE_M, STROKE_KINDS, hash01, noise1 } from '../vehicle-damage/scratch-model.js';

export const FIELD_NEUTRAL = 128;
// The shader's line spacings (fine 4 mm, deep 28 mm) both divide PHASE_UNIT_M, so a wrap of the phase falls between two line cells.
export const PHASE_UNIT_M = 0.028;
// The phase period (metres) for a field of `size` texels over `metresPerUV`: at least 12 texels a period, so the phase turns at
// most 30 degrees a texel and the filtered (cos, sin) keeps it, and at least 0.168 m, so the line pattern does not repeat inside
// a scrape.
export function fieldPeriod(metresPerUV, size) {
  const texel = (metresPerUV > 0 ? metresPerUV : 4) / Math.max(1, size);
  return PHASE_UNIT_M * Math.max(6, Math.round(12 * texel / PHASE_UNIT_M));
}
const smooth = (edge0, edge1, x) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

// ---- surface index ------------------------------------------------------------------------------------------------------------
// The rest triangles of every wear mesh of one model, in the model frame, with their UV1 and a uniform grid for lookups. Built once
// per model and shared by every car of that model. `parts`: [{ positions (model frame), uv1, index | null, normals? }]. A triangle's
// outward side is its winding's, or, with vertex normals (model frame), the side they point to: a mirrored or flipped mesh still
// faces out. A `twoSided` part (a double-sided material) takes a mark from either side: some panels are wound inwards (a box van's
// skin), and a contact normal from the physics always points out of the car.
export function createSurfaceIndex(parts, { cell = 0.2 } = {}) {
  let count = 0;
  for (const part of parts) count += (part.index ? part.index.length : part.positions.length / 3) / 3 | 0;
  const P = new Float32Array(count * 9), U = new Float32Array(count * 6), N = new Float32Array(count * 3), S = new Uint8Array(count);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let t = 0;
  for (const part of parts) {
    const { positions, uv1, index, normals, twoSided = false } = part;
    const tris = (index ? index.length : positions.length / 3) / 3 | 0;
    for (let k = 0; k < tris; k++, t++) {
      for (let c = 0; c < 3; c++) {
        const v = index ? index[k * 3 + c] : k * 3 + c;
        for (let i = 0; i < 3; i++) {
          const value = positions[v * 3 + i];
          P[t * 9 + c * 3 + i] = value;
          if (value < min[i]) min[i] = value;
          if (value > max[i]) max[i] = value;
        }
        U[t * 6 + c * 2] = uv1[v * 2];
        U[t * 6 + c * 2 + 1] = uv1[v * 2 + 1];
      }
      const o = t * 9;
      const e1x = P[o + 3] - P[o], e1y = P[o + 4] - P[o + 1], e1z = P[o + 5] - P[o + 2];
      const e2x = P[o + 6] - P[o], e2y = P[o + 7] - P[o + 1], e2z = P[o + 8] - P[o + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      let length = Math.hypot(nx, ny, nz) || 1;
      if (normals) {
        let sx = 0, sy = 0, sz = 0;
        for (let c = 0; c < 3; c++) {
          const v = index ? index[k * 3 + c] : k * 3 + c;
          sx += normals[v * 3]; sy += normals[v * 3 + 1]; sz += normals[v * 3 + 2];
        }
        if (sx * nx + sy * ny + sz * nz < 0) length = -length;
      }
      N[t * 3] = nx / length; N[t * 3 + 1] = ny / length; N[t * 3 + 2] = nz / length;
      S[t] = twoSided ? 1 : 0;
    }
  }
  if (!count) return { count: 0, P, U, N, S, min: [0, 0, 0], dims: [1, 1, 1], cell, start: new Uint32Array(2), items: new Uint32Array(0) };
  const dims = [0, 1, 2].map(i => Math.max(1, Math.ceil((max[i] - min[i]) / cell) + 1));
  const cellOf = (value, i) => Math.min(dims[i] - 1, Math.max(0, Math.floor((value - min[i]) / cell)));
  // Counting pass, then fill (CSR).
  const cells = dims[0] * dims[1] * dims[2];
  const start = new Uint32Array(cells + 1);
  const range = new Int32Array(count * 6);
  for (let k = 0; k < count; k++) {
    const o = k * 9;
    for (let i = 0; i < 3; i++) {
      range[k * 6 + i] = cellOf(Math.min(P[o + i], P[o + 3 + i], P[o + 6 + i]), i);
      range[k * 6 + 3 + i] = cellOf(Math.max(P[o + i], P[o + 3 + i], P[o + 6 + i]), i);
    }
    for (let z = range[k * 6 + 2]; z <= range[k * 6 + 5]; z++) for (let y = range[k * 6 + 1]; y <= range[k * 6 + 4]; y++)
      for (let x = range[k * 6]; x <= range[k * 6 + 3]; x++) start[(z * dims[1] + y) * dims[0] + x + 1]++;
  }
  for (let c = 0; c < cells; c++) start[c + 1] += start[c];
  const items = new Uint32Array(start[cells]);
  const fill = start.slice(0, cells);
  for (let k = 0; k < count; k++) {
    for (let z = range[k * 6 + 2]; z <= range[k * 6 + 5]; z++) for (let y = range[k * 6 + 1]; y <= range[k * 6 + 4]; y++)
      for (let x = range[k * 6]; x <= range[k * 6 + 3]; x++) items[fill[(z * dims[1] + y) * dims[0] + x]++] = k;
  }
  return { count, P, U, N, S, min, dims, cell, start, items, stamp: new Uint32Array(count), serial: 0 };
}

// Triangles whose cells overlap the box [lo, hi] (model frame). Each triangle once.
function query(index, lo, hi, out) {
  out.length = 0;
  if (!index.count) return out;
  const { min, dims, cell, start, items, stamp } = index;
  const serial = ++index.serial;
  const at = (v, i) => Math.min(dims[i] - 1, Math.max(0, Math.floor((v - min[i]) / cell)));
  const x0 = at(lo[0], 0), y0 = at(lo[1], 1), z0 = at(lo[2], 2), x1 = at(hi[0], 0), y1 = at(hi[1], 1), z1 = at(hi[2], 2);
  for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const c = (z * dims[1] + y) * dims[0] + x;
    for (let k = start[c]; k < start[c + 1]; k++) {
      const tri = items[k];
      if (stamp[tri] === serial) continue;
      stamp[tri] = serial;
      out.push(tri);
    }
  }
  return out;
}

// ---- field ----------------------------------------------------------------------------------------------------------------------
export function createField(size) {
  const field = { size, data: new Uint8Array(size * size * 4) };
  clearField(field);
  return field;
}
// One neutral texel as a 32-bit word in this machine's byte order, so a clear is one native fill. A car's first scratch takes a
// field from the pool and clears it on the main thread: as a byte loop that was 2.6 ms of one frame at 512² in the GPU trace.
const NEUTRAL_TEXEL = new Uint32Array(new Uint8Array([0, 0, FIELD_NEUTRAL, FIELD_NEUTRAL]).buffer)[0];
export function clearField(field) {
  const { data } = field;
  if (data.byteOffset % 4 === 0 && data.length % 4 === 0) new Uint32Array(data.buffer, data.byteOffset, data.length / 4).fill(NEUTRAL_TEXEL);
  else for (let i = 0; i < data.length; i += 4) { data[i] = 0; data[i + 1] = 0; data[i + 2] = FIELD_NEUTRAL; data[i + 3] = FIELD_NEUTRAL; }
  field.dirty = null;
}
// The texel rectangle changed since the last upload (x0, y0, x1, y1), for partial uploads.
function touch(field, x, y) {
  const d = field.dirty ??= [x, y, x, y];
  if (x < d[0]) d[0] = x; if (y < d[1]) d[1] = y; if (x > d[2]) d[2] = x; if (y > d[3]) d[3] = y;
}

// Keep the stronger of what the texel holds and the new (scuff, gouge) pair (A3e's rule: painting a stroke twice changes nothing;
// strokes accumulate through their strength). The phase changes hands only to a clearly stronger mark: two crossing strokes of
// similar strength would otherwise trade texels with their ragged edges, and the filtered phase would wobble.
const PHASE_TAKEOVER = 24;
// The phase alone, on an unmarked texel round a mark (the rest of the footprint). The shader filters the field over 4 x 4 texels;
// at a ragged mark edge (and along a thin tail of one) only some of them held a phase, the filtered phase leant towards them, and
// the lines bent with the edge's texel steps. With the phase written round the mark the filter sees a whole neighbourhood.
function halo(field, x, y, phase, confidence) {
  const { data, size } = field;
  const at = (y * size + x) * 4;
  if (data[at] || data[at + 1] || data[at + 2] !== FIELD_NEUTRAL || data[at + 3] !== FIELD_NEUTRAL) return;
  touch(field, x, y);
  data[at + 2] = Math.round(255 * (Math.cos(phase) * confidence * 0.5 + 0.5));
  data[at + 3] = Math.round(255 * (Math.sin(phase) * confidence * 0.5 + 0.5));
}
function put(field, x, y, scuff, gouge, phase, confidence) {
  const { data, size } = field;
  const at = (y * size + x) * 4;
  const r = Math.round(255 * Math.min(1, scuff)), g = Math.round(255 * Math.min(1, gouge));
  if (r === 0 && g === 0) { halo(field, x, y, phase, confidence); return; }
  if (r <= data[at] && g <= data[at + 1]) return;
  touch(field, x, y);
  const old = Math.max(data[at], data[at + 1]);
  if (r > data[at]) data[at] = r;
  if (g > data[at + 1]) data[at + 1] = g;
  if (old > 0 && Math.max(r, g) < old + PHASE_TAKEOVER) return;
  data[at + 2] = Math.round(255 * (Math.cos(phase) * confidence * 0.5 + 0.5));
  data[at + 3] = Math.round(255 * (Math.sin(phase) * confidence * 0.5 + 0.5));
}

// ---- brushes in the stroke's surface frame (metres) -------------------------------------------------------------------------------
// A scrape: a contact band along d with a ragged, wandering edge and tapered ends (A3e's band, in metres instead of tile texels).
function scrapeBrush(stroke, length) {
  const { seed, w, s } = stroke;
  const half = Math.max(0.018, w * 1.6);
  const taper = 0.12, cell = 0.3, step = 0.01;
  const count = Math.ceil((length + taper * 2) / step) + 2;
  const centre = new Float32Array(count), height = new Float32Array(count), weight = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const along = i * step - taper;
    centre[i] = (noise1(seed ^ 0x3c1, along / (cell * 1.7)) - 0.5) * half * 0.5;
    height[i] = Math.max(0.012, half * (0.6 + 0.55 * noise1(seed ^ 0x9e7, along / cell)));
    weight[i] = (0.7 + 0.3 * noise1(seed ^ 0x51ed, along / (cell * 0.6)))
      * smooth(-taper, taper * 0.6, along) * smooth(length + taper, length - taper * 0.6, along);
  }
  // A firm scrape (s ~0.7) already drags a few grooves through to primer and metal; a light one (under 0.45) leaves none.
  const gouge = Math.max(0, s - 0.45) * 1.3;
  return {
    reach: half * 1.6 + taper,
    radius: Math.max(half * 1.7, 0.05),
    eval(x, y, out) {
      const f = (x + taper) / step;
      if (f < 0 || f > count - 2) return false;
      const i = f | 0, u = f - i;
      const wgt = weight[i] + (weight[i + 1] - weight[i]) * u;
      if (wgt <= 0) return false;
      const across = y - (centre[i] + (centre[i + 1] - centre[i]) * u);
      const off = Math.abs(across) / (height[i] + (height[i + 1] - height[i]) * u);
      if (off >= 1) return false;
      out.scuff = s * smooth(1, 0.3, off) * wgt;
      out.gouge = gouge * smooth(0.65, 0.05, off) * wgt;
      return true;
    },
  };
}

// An impact: lumpy patches of scuff with gouges at their centres (A3e's patch). Every patch draws the stroke's one set of lines
// (along d: the slide when the bodies slid, else level across the panel): lumps with lines of their own crossed at ragged
// borders, and the filtered phase turned into whorls there.
const LUMP_STEPS = 64;
function lumpTable(seed, r) {
  const lumps = new Float32Array(LUMP_STEPS + 1);
  for (let i = 0; i <= LUMP_STEPS; i++) {
    const turn = i / LUMP_STEPS;
    lumps[i] = r * (0.65 + 0.5 * (noise1(seed ^ 0x1f, turn * 7) * (1 - turn) + noise1(seed ^ 0x1f, turn * 7 - 7) * turn));
  }
  return lumps;
}
// `stretch` draws the lump that many times longer along d (x) than across it.
function patchBrush(cx, cy, radius, { strength, gouge, seed, stretch = 1 }) {
  const r = Math.max(0.015, radius), lumps = lumpTable(seed, r);
  return { cx, cy, r: r * stretch, eval(x, y, out) {
    const rx = (x - cx) / stretch, ry = y - cy, distance = Math.hypot(rx, ry);
    if (distance >= r * 1.15) return false;
    const f = (Math.atan2(ry, rx) / (Math.PI * 2) + 0.5) * LUMP_STEPS, i = Math.min(LUMP_STEPS - 1, f | 0), t = f - i;
    const off = distance / (lumps[i] + (lumps[i + 1] - lumps[i]) * t);
    if (off >= 1) return false;
    out.scuff = strength * smooth(1, 0.35, off);
    out.gouge = gouge * smooth(0.7, 0.1, off);
    return true;
  } };
}
function impactBrush(stroke) {
  const { seed, w, s, k } = stroke;
  if (k === STROKE_KINDS.scuff) {
    const patch = patchBrush(0, 0, w * 0.7, { strength: s * 0.8, gouge: s * 0.15, seed });
    return { reach: patch.r * 1.2, radius: patch.r * 1.2, eval: patch.eval };
  }
  // A gash is torn along the way the bodies moved: its lumps are long and narrow along d and spread along it, with a lighter haze
  // than their gouges. Round, with the full haze, a gash read as a pale stamped disc from a few metres and as a block of short
  // dashes close up (blind review 10).
  const gash = k === STROKE_KINDS.gash;
  const patches = [];
  const lumps = 2 + (seed % 2);
  for (let i = 0; i < lumps; i++) {
    const around = hash01(seed, i, 35) * Math.PI * 2, spread = w * 0.3 * Math.sqrt(hash01(seed, i, 34));
    const size = gash ? w * (0.2 + hash01(seed, i, 33) * 0.12) : w * (0.35 + hash01(seed, i, 33) * 0.2);
    patches.push(patchBrush(Math.cos(around) * spread * (gash ? 1.6 : 1), Math.sin(around) * spread * (gash ? 0.45 : 1), size,
      { strength: s * (gash ? 0.5 : 0.8), gouge: s * (0.45 + hash01(seed, i, 36) * 0.4), seed: seed + i * 29, stretch: gash ? 2.6 : 1 }));
  }
  const best = { scuff: 0, gouge: 0 }, one = { scuff: 0, gouge: 0 };
  // (A gash lump reaches 1.44 w along d: 0.48 w of spread plus 1.15 x 0.32 w x 2.6 of lump.)
  const reach = w * (gash ? 1.5 : 1.1);
  return { reach, radius: reach, eval(x, y, out) {
    let hit = false;
    best.scuff = best.gouge = 0;
    for (const patch of patches) {
      if (!patch.eval(x, y, one)) continue;
      if (!hit || Math.max(one.scuff, one.gouge) > Math.max(best.scuff, best.gouge)) Object.assign(best, one);
      else { best.scuff = Math.max(best.scuff, one.scuff); best.gouge = Math.max(best.gouge, one.gouge); }
      hit = true;
    }
    if (hit) Object.assign(out, best);
    return hit;
  } };
}

// ---- painting -------------------------------------------------------------------------------------------------------------------
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm3 = v => { const l = Math.hypot(v[0], v[1], v[2]); return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : null; };

// The direction the phase is measured along: a stroke's t up to sign, snapped to a model axis when within 10 degrees of it.
// Lines only show which way t runs, not its sign, and on a flank t's small tilt out of the panel (the tumblehome under each
// hit's own normal) only shifts the phase. Most contacts slide level along a flank (t near vertical), so two hits on one panel
// then write the same phase where their marks meet and their lines join. A scrape one way and a gash the other way wrote t and
// -t, and the filter bent one set of lines into the other: a fan of curved lines where the marks met.
const PHASE_SNAP = Math.cos(10 * Math.PI / 180);
const PHASE_SIDE = norm3([0.21, 0.92, 0.33]);
export function phaseAxis(t) {
  for (let i = 0; i < 3; i++) if (Math.abs(t[i]) >= PHASE_SNAP) return [0, 1, 2].map(j => (j === i ? 1 : 0));
  return dot3(t, PHASE_SIDE) < 0 ? [-t[0], -t[1], -t[2]] : [t[0], t[1], t[2]];
}
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// The stroke's frame on the surface: n out of the paint, d along the slide (a scrape's a -> b, an impact's slide), t = n x d.
export function strokeFrame(stroke) {
  const n = norm3(stroke.n) ?? [0, 1, 0];
  const ab = [stroke.b[0] - stroke.a[0], stroke.b[1] - stroke.a[1], stroke.b[2] - stroke.a[2]];
  const along = dot3(ab, n);
  let d = norm3([ab[0] - n[0] * along, ab[1] - n[1] * along, ab[2] - n[2] * along]);
  const length = d ? Math.hypot(ab[0] - n[0] * along, ab[1] - n[1] * along, ab[2] - n[2] * along) : 0;
  const slid = Boolean(d) && length > 0.25 * IMPACT_SLIDE_M;
  if (!d) {
    // No slide: a level tangent (on a flank the lines run fore and aft, the way most car-to-car contact goes).
    const helper = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    d = norm3(cross3(helper, n));
  }
  return { n, d, t: cross3(n, d), length, slid };
}

// How deep behind the contact plane a texel may sit and still take the mark: a light rub reaches the high points only, a hard
// grind the gentle hollows. Impacts reach further (the struck metal was pushed in by the crash), a gash furthest: a corner's gash
// wraps round onto both faces of the corner, as the crumple does.
export const strokeReach = stroke => stroke.k === STROKE_KINDS.scrape ? 0.015 + 0.06 * stroke.s
  : stroke.k === STROKE_KINDS.gash ? 0.05 + 0.2 * stroke.s : 0.05 + 0.1 * stroke.s;
const FACING_MIN = 0.2;
const BIN_M = 0.25;          // the contact plane is found per quarter metre along a stroke
const SLAB_M = 0.35;         // how far in front of and behind the stroke's own point the surface may lie
const sample = { scuff: 0, gouge: 0 };

// Polygons are flat runs of [x, y, h, l0, l1, l2] vertices in reused Float64Arrays, so painting a stroke makes no garbage beyond
// its brush (a crash paints several strokes inside one frame). A triangle clipped by the 4 sides of a rectangle has at most 7
// vertices; MAX_VERTS leaves room.
const VERT = 6, MAX_VERTS = 16;
const polyIn = new Float64Array(MAX_VERTS * VERT);      // the triangle in the stroke frame
const pingA = new Float64Array(MAX_VERTS * VERT), pingB = new Float64Array(MAX_VERTS * VERT);
const binA = new Float64Array(MAX_VERTS * VERT), binB = new Float64Array(MAX_VERTS * VERT);
// Footprint polygons kept for the raster pass: `found` holds (triangle, start, count), `kept` their vertices and `top` the contact
// plane per bin. A stroke that stops between frames keeps its own set; a free set is reused, so strokes make no garbage.
const spare = [];
const takeBuffers = () => spare.pop() ?? { tris: [], found: [], kept: new Float64Array(1024 * VERT), top: new Float64Array(64) };
const giveBuffers = buffers => { buffers.tris.length = 0; buffers.found.length = 0; if (spare.length < 4) spare.push(buffers); };

// Clip the convex polygon src[0..n) to x >= lo (sign 1) or x <= lo (sign -1) on coordinate `axis`, into dst. Returns the count.
function clip(src, n, axis, lo, sign, dst) {
  let m = 0;
  for (let i = 0; i < n; i++) {
    const p = i * VERT, q = ((i + 1) % n) * VERT;
    const dp = (src[p + axis] - lo) * sign, dq = (src[q + axis] - lo) * sign;
    if (dp >= 0) { for (let k = 0; k < VERT; k++) dst[m * VERT + k] = src[p + k]; m++; }
    if ((dp >= 0) !== (dq >= 0)) {
      const f = dp / (dp - dq);
      for (let k = 0; k < VERT; k++) dst[m * VERT + k] = src[p + k] + (src[q + k] - src[p + k]) * f;
      m++;
    }
  }
  return m;
}
// Clip src[0..n) to the rectangle, ping-ponging a and b; the result is in `a` (returns the count).
function clipRect(src, n, x0, x1, y0, y1, a, b) {
  n = clip(src, n, 0, x0, 1, b);
  if (n) n = clip(b, n, 0, x1, -1, a);
  if (n) n = clip(a, n, 1, y0, 1, b);
  if (n) n = clip(b, n, 1, y1, -1, a);
  return n;
}

// Paint one stroke into `field` against the model's `index`, a few triangles at a time (A7: a gash on a dense front can take
// several ms, more than a frame's budget). The first step gathers the footprint (query, clip, contact plane); each step then
// rasterises triangles while `allows()` says the frame has room, at least one per step.
export function startStroke(field, index, stroke) {
  let buffers = null, begun = false, clipAt = 0, next = 0, row = -1, written = 0, done = false;
  const frame = strokeFrame(stroke);
  const { n, d, t, length } = frame;
  const brush = stroke.k === STROKE_KINDS.scrape ? scrapeBrush(stroke, length) : impactBrush(stroke);
  const a = stroke.a;
  // The footprint in the stroke's frame: x along d, y along t.
  const fx0 = -brush.reach, fx1 = length + brush.reach, fy = brush.radius + 0.02;
  const reach = strokeReach(stroke);
  const bins = Math.max(1, Math.ceil((fx1 - fx0) / BIN_M));
  const { P, U, N, S } = index;
  const size = field.size;
  // The phase: 2 pi across / period, with across measured along phaseAxis(t) from the model origin. Two strokes with one
  // direction (the strokes of one hit, or two level hits on one panel) then write the same phase where they overlap, so their
  // lines are one set; a per-stroke offset made overlapping strokes trade texels and the lines wobbled.
  const period = field.period > 0 ? field.period : 0.28;
  const pt = phaseAxis(t);
  const toPhase = Math.PI * 2 / period, phaseOffset = dot3(a, pt);
  let top = null, found = null;
  // The contact height at x along the stroke, linear between bin centres.
  const topAt = x => {
    const f = Math.min(bins - 1, Math.max(0, (x - fx0) / BIN_M - 0.5)), i = Math.floor(f), j = Math.min(bins - 1, i + 1);
    const u = f - i;
    if (top[i] === -Infinity) return top[j];
    if (top[j] === -Infinity) return top[i];
    return top[i] + (top[j] - top[i]) * u;
  };
  let used = 0;
  // Triangles in the oriented box round the footprint (into the stroke's own list, so the clip can stop between frames).
  function begin() {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const x = corner & 1 ? fx1 : fx0, y = corner & 2 ? fy : -fy, h = corner & 4 ? SLAB_M : -SLAB_M - reach;
    for (let i = 0; i < 3; i++) {
      const value = a[i] + d[i] * x + t[i] * y + n[i] * h;
      if (value < lo[i]) lo[i] = value;
      if (value > hi[i]) hi[i] = value;
    }
  }
  // Facing triangles clipped to the footprint (projected along n), and the contact plane per bin along the stroke: the outermost
  // surface there. A wall rubbing along a flank marks the wheel-arch lip and the door's crease, not the hollow between them.
  buffers = takeBuffers();
  if (buffers.top.length < bins) buffers.top = new Float64Array(Math.max(bins, buffers.top.length * 2));
  top = buffers.top;
  top.fill(-Infinity, 0, bins);
  found = buffers.found;
  found.length = 0;
  query(index, lo, hi, buffers.tris);
  }
  function clipOne(tri) {
    const facing = N[tri * 3] * n[0] + N[tri * 3 + 1] * n[1] + N[tri * 3 + 2] * n[2];
    if ((S?.[tri] ? Math.abs(facing) : facing) < FACING_MIN) return;
    for (let c = 0; c < 3; c++) {
      const o = tri * 9 + c * 3, v = c * VERT;
      const rx = P[o] - a[0], ry = P[o + 1] - a[1], rz = P[o + 2] - a[2];
      polyIn[v] = rx * d[0] + ry * d[1] + rz * d[2];
      polyIn[v + 1] = rx * t[0] + ry * t[1] + rz * t[2];
      polyIn[v + 2] = rx * n[0] + ry * n[1] + rz * n[2];
      polyIn[v + 3] = c === 0 ? 1 : 0;
      polyIn[v + 4] = c === 1 ? 1 : 0;
      polyIn[v + 5] = c === 2 ? 1 : 0;
    }
    const count = clipRect(polyIn, 3, fx0, fx1, -fy, fy, pingA, pingB);
    if (count < 3) return;
    let minX = Infinity, maxX = -Infinity;
    for (let i = 0; i < count; i++) { const x = pingA[i * VERT]; if (x < minX) minX = x; if (x > maxX) maxX = x; }
    const b0 = Math.max(0, Math.floor((minX - fx0) / BIN_M)), b1 = Math.min(bins - 1, Math.floor((maxX - fx0) / BIN_M));
    for (let b = b0; b <= b1; b++) {
      const partCount = b0 === b1 ? count : clipRect(pingA, count, fx0 + b * BIN_M, fx0 + (b + 1) * BIN_M, -fy, fy, binA, binB);
      const part = b0 === b1 ? pingA : binA;
      for (let i = 0; i < partCount; i++) if (part[i * VERT + 2] > top[b]) top[b] = part[i * VERT + 2];
    }
    let kept = buffers.kept;
    if ((used + count) * VERT > kept.length) {
      const grown = new Float64Array(Math.max(kept.length * 2, (used + count) * VERT));
      grown.set(kept.subarray(0, used * VERT));
      kept = buffers.kept = grown;
    }
    kept.set(pingA.subarray(0, count * VERT), used * VERT);
    found.push(tri, used, count);
    used += count;
  }
  // Rasterise one gathered triangle (k indexes `found`) from texel row `from`. Returns -1 when the triangle is done, or the row to
  // go on from when `allows()` stopped it (a big flat panel can be one triangle over thousands of texels).
  function raster(k, from, allows) {
    const kept = buffers.kept;
    const tri = found[k], first = found[k + 1], count = found[k + 2];
    let highest = -Infinity;
    for (let i = first; i < first + count; i++) highest = Math.max(highest, kept[i * VERT + 2] - topAt(kept[i * VERT]));
    if (highest < -reach) return -1;
    const o = tri * 9, q = tri * 6;
    // Rasterise the part of the triangle inside the footprint, in field texels, wider all round so the shader's spline filter (a
    // 4x4 texel footprint) at a chart's edge reads paint, not the gutter: one texel wider left the lines fading out a texel short
    // of every crease, a dark seam through the mark (blind review 8). Two texels, or what the UV1 gutters (2 texels a side at 512)
    // hold at this field size, so charts never paint into each other.
    const X0 = U[q] * size - 0.5, Y0 = U[q + 1] * size - 0.5, X1 = U[q + 2] * size - 0.5, Y1 = U[q + 3] * size - 0.5;
    const X2 = U[q + 4] * size - 0.5, Y2 = U[q + 5] * size - 0.5;
    const det = (X1 - X0) * (Y2 - Y0) - (X2 - X0) * (Y1 - Y0);
    if (Math.abs(det) < 1e-9) return -1;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let i = first; i < first + count; i++) {
      const w0 = kept[i * VERT + 3], w1 = kept[i * VERT + 4], w2 = kept[i * VERT + 5];
      const u = X0 * w0 + X1 * w1 + X2 * w2, v = Y0 * w0 + Y1 * w1 + Y2 * w2;
      if (u < minU) minU = u; if (u > maxU) maxU = u; if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
    const pad = Math.min(2, Math.max(1, size / 256)), reachTexels = Math.ceil(pad);
    const x0 = Math.max(0, Math.floor(minU) - reachTexels), x1 = Math.min(size - 1, Math.ceil(maxU) + reachTexels);
    const y0 = Math.max(0, Math.floor(minV) - reachTexels), y1 = Math.min(size - 1, Math.ceil(maxV) + reachTexels);
    // `pad` texels outside an edge, in barycentric units of that edge.
    const slack0 = pad * Math.hypot(X2 - X1, Y2 - Y1) / Math.abs(det), slack1 = pad * Math.hypot(X2 - X0, Y2 - Y0) / Math.abs(det);
    const slack2 = pad * Math.hypot(X1 - X0, Y1 - Y0) / Math.abs(det);
    // The stroke frame's y per texel step on this triangle (the map is affine): how fast the phase turns per texel.
    const e1x = P[o + 3] - P[o], e1y = P[o + 4] - P[o + 1], e1z = P[o + 5] - P[o + 2];
    const e2x = P[o + 6] - P[o], e2y = P[o + 7] - P[o + 1], e2z = P[o + 8] - P[o + 2];
    const l1X = (Y2 - Y0) / det, l1Y = -(X2 - X0) / det, l2X = -(Y1 - Y0) / det, l2Y = (X1 - X0) / det;
    const pXx = l1X * e1x + l2X * e2x, pXy = l1X * e1y + l2X * e2y, pXz = l1X * e1z + l2X * e2z;
    const pYx = l1Y * e1x + l2Y * e2x, pYy = l1Y * e1y + l2Y * e2y, pYz = l1Y * e1z + l2Y * e2z;
    const syX = pXx * pt[0] + pXy * pt[1] + pXz * pt[2], syY = pYx * pt[0] + pYy * pt[1] + pYz * pt[2];
    const turn = Math.hypot(syX, syY) * toPhase, confidence = smooth(1.3, 0.8, turn);
    for (let y = Math.max(y0, from); y <= y1; y++) {
      if (y > from && y > y0 && !allows()) return y;
      for (let x = x0; x <= x1; x++) {
      let l1 = ((x - X0) * (Y2 - Y0) - (X2 - X0) * (y - Y0)) / det;
      let l2 = ((X1 - X0) * (y - Y0) - (x - X0) * (Y1 - Y0)) / det;
      let l0 = 1 - l1 - l2;
      if (l0 < -slack0 || l1 < -slack1 || l2 < -slack2) continue;
      // The texel's own point in the triangle's plane (a texel just outside an edge extrapolates): its phase then matches what
      // the neighbouring triangle of the chart gives it. Clamped to the triangle, a sliver's edge texels took far points.
      const ex = P[o] * l0 + P[o + 3] * l1 + P[o + 6] * l2 - a[0];
      const ey = P[o + 1] * l0 + P[o + 4] * l1 + P[o + 7] * l2 - a[1];
      const ez = P[o + 2] * l0 + P[o + 5] * l1 + P[o + 8] * l2 - a[2];
      l0 = Math.max(0, l0); l1 = Math.max(0, l1); l2 = Math.max(0, l2);
      const total = l0 + l1 + l2;
      l0 /= total; l1 /= total; l2 /= total;
      const px = P[o] * l0 + P[o + 3] * l1 + P[o + 6] * l2 - a[0];
      const py = P[o + 1] * l0 + P[o + 4] * l1 + P[o + 7] * l2 - a[1];
      const pz = P[o + 2] * l0 + P[o + 5] * l1 + P[o + 8] * l2 - a[2];
      const sx = px * d[0] + py * d[1] + pz * d[2], sy = px * t[0] + py * t[1] + pz * t[2];
      const below = topAt(sx) - (px * n[0] + py * n[1] + pz * n[2]);
      if (below > reach) continue;
      const phase = (ex * pt[0] + ey * pt[1] + ez * pt[2] + phaseOffset) * toPhase;
      if (!brush.eval(sx, sy, sample)) { halo(field, x, y, phase, confidence); continue; }
      // Proud surfaces take the full mark; it fades into the hollow over the reach.
      const proud = smooth(reach, reach * 0.4, below);
      put(field, x, y, sample.scuff * proud, sample.gouge * proud, phase, confidence);
      written++;
      }
    }
    return -1;
  }
  const finish = () => {
    done = true;
    if (buffers) giveBuffers(buffers);
    buffers = null;
    return true;
  };
  return {
    get done() { return done; },
    get written() { return written; },
    // Paints until `allows()` says the frame is full (always at least one triangle). Returns true when the stroke is done.
    step(allows = () => true) {
      if (done) return true;
      if (!begun) {
        begun = true;
        begin();
      }
      const tris = buffers.tris;
      if (clipAt < tris.length) {
        while (clipAt < tris.length) {
          clipOne(tris[clipAt++]);
          if ((clipAt & 7) === 0 && clipAt < tris.length && !allows()) return false;
        }
        if (!found.length) return finish();
        if (!allows()) return false;
      }
      while (next < found.length) {
        row = raster(next, row, allows);
        if (row >= 0) return false;
        next += 3;
        if (next < found.length && !allows()) return false;
      }
      return finish();
    },
    // Drop the stroke unfinished (its field went away).
    cancel() { if (!done) finish(); },
  };
}

// Paint one stroke into `field` against the model's `index`, in one go. Returns the number of texels written.
export function paintStroke(field, index, stroke) {
  const job = startStroke(field, index, stroke);
  job.step();
  return job.written;
}

export function paintStrokes(field, index, strokes) {
  let written = 0;
  for (const stroke of strokes) written += paintStroke(field, index, stroke);
  return written;
}

// Texels whose scuff or gouge is over a quarter (tests and probes).
export function markedTexels(field) {
  let count = 0;
  const { data } = field;
  for (let i = 0; i < data.length; i += 4) if (data[i] > 64 || data[i + 1] > 64) count++;
  return count;
}
