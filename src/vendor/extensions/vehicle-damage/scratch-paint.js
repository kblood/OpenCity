// Paints car scratch strokes into an RGBA8 field mask (scratch-model.js lays it out). The mask holds no scratch lines: at 1-2 cm per
// texel it cannot. It holds the low-frequency field the shader (scratch-gpu.js) draws fine lines from, in object space, at any scale:
//   R  scuff: how worn the clear coat is (fine parallel scratches and a matte haze; more lines, and deeper, as it grows)
//   G  gouge: deep marks through to primer and bare metal
//   BA the scratch direction in tile space as a doubled-angle vector (cos 2a, sin 2a) scaled by its coherence and stored as
//      v * 0.5 + 0.5. A long scrape writes coherence 1 (long parallel lines); an impact writes a low one (short chaotic gouges).
// Each texel keeps the strongest stroke over it (max-blending, with the direction of that stroke), so painting a stroke twice, or a
// grown scrape over its earlier copy, changes nothing. Strokes accumulate through their strength, which the stroke model raises as a
// scrape goes on or is repeated over the same line. Every shape is a function of the stroke's seed, so a replay repaints the same field.
import { IMPACT_SLIDE_M, STROKE_KINDS, faceTexel, faceWeights, hash01, noise1 } from './scratch-model.js';

export const MASK_NEUTRAL = 128; // BA of a texel with no direction

const smooth = (edge0, edge1, x) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

// Write one texel: keeps the stronger of what is there and the new (scuff, gouge) pair, and takes the new direction with it.
function put(mask, x, y, scuff, gouge, du, dv, coherence) {
  const { data, size } = mask;
  const at = (y * size + x) * 4;
  const r = Math.round(255 * Math.min(1, scuff)), g = Math.round(255 * Math.min(1, gouge));
  const old = Math.max(data[at], data[at + 1]);
  if (Math.max(r, g) < old || Math.max(r, g) === 0) {
    // Weaker overall: the texel keeps its direction, but either channel can still rise.
    if (r > data[at]) data[at] = r;
    if (g > data[at + 1]) data[at + 1] = g;
    return;
  }
  if (r > data[at]) data[at] = r;
  if (g > data[at + 1]) data[at + 1] = g;
  // Doubled angle: a line has no sign, so u and -u are the same direction.
  const c = du * du - dv * dv, s = 2 * du * dv;
  data[at + 2] = Math.round(255 * (c * coherence * 0.5 + 0.5));
  data[at + 3] = Math.round(255 * (s * coherence * 0.5 + 0.5));
}

// The texel columns [from, to] of row `y` where `origin + t * dir` (t in [low, high]) can land within `reach` across the line, i.e.
// the row's span of a band of half-height `reach` around the segment. Clips the bounding box so a slanted band costs its area only.
function rowSpan(y, ax, ay, ux, uy, low, high, reach, x0, x1) {
  let from = x0, to = x1;
  const ry = y - ay;
  // Along the line: low - reach <= rx * ux + ry * uy <= high + reach (a loose bound that keeps the rounded ends).
  if (Math.abs(ux) > 1e-6) {
    const p = (low - reach - ry * uy) / ux, q = (high + reach - ry * uy) / ux;
    from = Math.max(from, Math.floor(ax + Math.min(p, q))); to = Math.min(to, Math.ceil(ax + Math.max(p, q)));
  }
  // Across it: |rx * -uy + ry * ux| <= reach.
  if (Math.abs(uy) > 1e-6) {
    const p = (ry * ux - reach) / uy, q = (ry * ux + reach) / uy;
    from = Math.max(from, Math.floor(ax + Math.min(p, q))); to = Math.min(to, Math.ceil(ax + Math.max(p, q)));
  }
  return [from, to];
}

// A scrape band from A to B (tile texels): a contact strip as tall as the contact, with a ragged edge and tapered ends. Its noise is
// sampled once per texel of length into small tables, so a band costs a few arithmetic operations per texel it covers.
function band(mask, tile, [ax, ay], [bx, by], { half, strength, gouge, seed, d }) {
  const dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy);
  const ux = length > 1e-6 ? dx / length : 1, uy = length > 1e-6 ? dy / length : 0;
  const px = -uy, py = ux;
  const taper = Math.max(1.5, 0.12 * d);   // the ends fade over about 12 cm
  const cell = Math.max(2, 0.3 * d);       // the edge wanders on a 30 cm scale
  // Per texel of length: the strip's centre and height wander along it (a worn, uneven edge rather than a ruled one), and so does
  // how hard it rubbed.
  const count = Math.ceil(length + taper * 2) + 2;
  const centre = new Float32Array(count), height = new Float32Array(count), weight = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const along = i - taper;
    centre[i] = (noise1(seed ^ 0x3c1, along / (cell * 1.7)) - 0.5) * half * 0.5;
    height[i] = Math.max(0.75, half * (0.6 + 0.55 * noise1(seed ^ 0x9e7, along / cell)));
    weight[i] = (0.7 + 0.3 * noise1(seed ^ 0x51ed, along / (cell * 0.6)))
      * smooth(-taper, taper * 0.6, along) * smooth(length + taper, length - taper * 0.6, along);
  }
  const reach = half * 1.6 + 1;
  const x0 = Math.max(tile.x, Math.floor(Math.min(ax, bx) - reach - taper)), x1 = Math.min(tile.x + tile.w - 1, Math.ceil(Math.max(ax, bx) + reach + taper));
  const y0 = Math.max(tile.y, Math.floor(Math.min(ay, by) - reach - taper)), y1 = Math.min(tile.y + tile.h - 1, Math.ceil(Math.max(ay, by) + reach + taper));
  for (let y = y0; y <= y1; y++) {
    const [from, to] = rowSpan(y, ax, ay, ux, uy, -taper, length + taper, reach, x0, x1);
    for (let x = from; x <= to; x++) {
      const rx = x - ax, ry = y - ay;
      const f = rx * ux + ry * uy + taper;
      if (f < 0 || f > count - 2) continue;
      const i = f | 0, t = f - i;
      const w = weight[i] + (weight[i + 1] - weight[i]) * t;
      if (w <= 0) continue;
      const across = rx * px + ry * py - (centre[i] + (centre[i + 1] - centre[i]) * t);
      const off = Math.abs(across) / (height[i] + (height[i + 1] - height[i]) * t);
      if (off >= 1) continue;
      // Gouges sit in the middle of the strip, where the pressure was highest.
      put(mask, x, y, strength * smooth(1, 0.3, off) * w, gouge * smooth(0.65, 0.05, off) * w, ux, uy, 1);
    }
  }
}

// An impact patch: a ragged blob of scuffing with gouges near its centre, its lines pointing every way (low coherence).
const LUMP_STEPS = 64;
const lumps = new Float32Array(LUMP_STEPS + 1);
function patch(mask, tile, [cx, cy], radius, { strength, gouge, seed, angle, coherence }) {
  const r = Math.max(1.5, radius);
  // A lumpy outline: the radius varies around the patch (noise in the angle, blended so it wraps), tabulated once per patch.
  for (let i = 0; i <= LUMP_STEPS; i++) {
    const turn = i / LUMP_STEPS;
    lumps[i] = r * (0.65 + 0.5 * (noise1(seed ^ 0x1f, turn * 7) * (1 - turn) + noise1(seed ^ 0x1f, turn * 7 - 7) * turn));
  }
  const x0 = Math.max(tile.x, Math.floor(cx - r * 1.2)), x1 = Math.min(tile.x + tile.w - 1, Math.ceil(cx + r * 1.2));
  const y0 = Math.max(tile.y, Math.floor(cy - r * 1.2)), y1 = Math.min(tile.y + tile.h - 1, Math.ceil(cy + r * 1.2));
  const du = Math.cos(angle), dv = Math.sin(angle);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const rx = x - cx, ry = y - cy;
      const distance = Math.hypot(rx, ry);
      if (distance >= r * 1.15) continue;
      const f = (Math.atan2(ry, rx) / (Math.PI * 2) + 0.5) * LUMP_STEPS, i = Math.min(LUMP_STEPS - 1, f | 0), t = f - i;
      const off = distance / (lumps[i] + (lumps[i + 1] - lumps[i]) * t);
      if (off >= 1) continue;
      put(mask, x, y, strength * smooth(1, 0.35, off), gouge * smooth(0.7, 0.1, off), du, dv, coherence);
    }
  }
}

function paintOnFace(mask, layout, stroke, face) {
  const tile = layout.tiles[face];
  const d = layout.density;
  const a = faceTexel(layout, face, stroke.a), b = faceTexel(layout, face, stroke.b);
  const { seed, w, s } = stroke;
  if (stroke.k === STROKE_KINDS.scrape) {
    // The contact strip: w is the scrape's band width; a stronger scrape also cuts deep lines in its middle.
    band(mask, tile, a, b, { half: Math.max(1.2, w * d * 1.6), strength: s, gouge: Math.max(0, s - 0.55) * 1.1, seed, d });
    return;
  }
  const radius = w * d;
  // Most impacts glance: the gouges run the way the bodies slid (a→b on this face), within a few degrees of each other. Only a square
  // hit with no slide (or one whose slide runs into this face) scatters them every way.
  const slid = Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.25 * IMPACT_SLIDE_M * d;
  const course = slid ? Math.atan2(b[1] - a[1], b[0] - a[0]) : hash01(seed, 1) * Math.PI;
  if (stroke.k === STROKE_KINDS.scuff) {
    // A light bump: worn clear coat in a patch smaller than the contact radius, few gouges.
    patch(mask, tile, a, radius * 0.7, { strength: s * 0.8, gouge: s * 0.15, seed, angle: course, coherence: slid ? 0.7 : 0.4 });
    return;
  }
  // Gash: two or three overlapping patches at the struck spot, deep at their centres.
  const lumps = 2 + (seed % 2);
  for (let i = 0; i < lumps; i++) {
    const around = hash01(seed, i, 35) * Math.PI * 2, spread = radius * 0.3 * Math.sqrt(hash01(seed, i, 34));
    const angle = slid ? course + (hash01(seed, i, 31) - 0.5) * 0.5 : hash01(seed, i, 31) * Math.PI;
    patch(mask, tile, [a[0] + Math.cos(around) * spread, a[1] + Math.sin(around) * spread], radius * (0.35 + hash01(seed, i, 33) * 0.2),
      { strength: s * 0.8, gouge: s * (0.45 + hash01(seed, i, 36) * 0.4), seed: seed + i * 29, angle, coherence: slid ? 0.65 : 0.35 });
  }
}

// Paint one stroke into the mask on every face its normal samples.
const scratchFaces = [];
export function paintStroke(mask, layout, stroke) {
  for (const { face } of faceWeights(stroke.n[0], stroke.n[1], stroke.n[2], scratchFaces)) paintOnFace(mask, layout, stroke, face);
}

// An empty field: no scuff, no gouge, no direction.
export function clearMask(mask) {
  const { data } = mask;
  for (let i = 0; i < data.length; i += 4) { data[i] = 0; data[i + 1] = 0; data[i + 2] = MASK_NEUTRAL; data[i + 3] = MASK_NEUTRAL; }
}

export function paintAll(mask, layout, strokes) {
  clearMask(mask);
  for (const stroke of strokes) paintStroke(mask, layout, stroke);
}

// How much of the mask is marked, for tests and probes: texels whose scuff or gouge is above a quarter.
export function markedTexels(mask) {
  let count = 0;
  const { data } = mask;
  for (let i = 0; i < data.length; i += 4) if (data[i] > 64 || data[i + 1] > 64) count++;
  return count;
}
