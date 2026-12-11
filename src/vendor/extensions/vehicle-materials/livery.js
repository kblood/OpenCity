// Liveries in UV1: a design (a second colour over the roof or the lower body, stripes, decal images) is painted once on the CPU
// into an RGBA8 texture the paint patch lays over the base colour where its alpha is set (paint-material.js). It is drawn from
// the model's surface index (wear-paint.js), so a design is written in the model's own metres and lands on any car of any shape,
// and it is cut into slices of triangles so a garage swap never stalls a frame. No three.js here except the texture wrapper.
//
// design = {
//   fade: { from: '#rrggbb', to: '#rrggbb', axis?: 'z' | 'y' (default z, nose to tail), start?: 0.15, end?: 0.85 (shares of the
//          body along the axis) }: a printed colour run over the whole body, the wrap finish's usual print,
//   secondary: { color: '#rrggbb', mask: 'roof' | 'lower' | 'none', line?: share of the body height (default roof 0.7, lower 0.22) },
//   stripes: [{ color, width (m), offset (m from the centreline, x), gap (m, a twin stripe), from?, to? (z range, m) }],
//   decals: [{ image: { width, height, data: RGBA8 }, point: [x, y, z], normal: [x, y, z], up?: [0, 1, 0], size: [w, h] (m),
//              mirror?: true (the same decal on the other flank, x mirrored) }],
// }
import { parseHex } from './finishes.js';

const DEFAULT_LINE = { roof: 0.7, lower: 0.22 };

export function createLiveryTexture(THREE, size = 512) {
  const data = new Uint8Array(size * size * 4);
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  // Premultiplied sRGB, stored raw: the paint patch decodes it after filtering (a decode per texel would darken the edges).
  texture.colorSpace = THREE.NoColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.flipY = false;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { size, data, texture };
}

function bounds(index) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < index.P.length; k += 3) for (let i = 0; i < 3; i++) {
    const value = index.P[k + i];
    if (value < min[i]) min[i] = value;
    if (value > max[i]) max[i] = value;
  }
  return { min, max };
}

// The top of the body seen from above: the highest upward face over each TOP_CELL square of (x, z), and how far it faces up. A
// stripe runs only on it, in straight-ended spans along z where its lines lie on faces turned up by STRIPE_FACING or more.
// Cut face by face instead (a facing test per triangle), a stripe ended in a torn edge where a curved header turned down, and it
// reappeared on the top faces of grille slats under the truck's cab (blind review 10).
const TOP_CELL = 0.03, TOP_TOLERANCE = 0.05, STRIPE_FACING = 0.5, STRIPE_INSET = 0.02, STRIPE_MIN = 0.15;
function topSurface(index, box) {
  const { P, N, S, count } = index;
  const nx = Math.max(1, Math.ceil((box.max[0] - box.min[0]) / TOP_CELL));
  const nz = Math.max(1, Math.ceil((box.max[2] - box.min[2]) / TOP_CELL));
  const top = new Float32Array(nx * nz).fill(-Infinity), facing = new Float32Array(nx * nz);
  const column = x => Math.min(nx - 1, Math.max(0, Math.floor((x - box.min[0]) / TOP_CELL)));
  const row = z => Math.min(nz - 1, Math.max(0, Math.floor((z - box.min[2]) / TOP_CELL)));
  const put = (i, k, y, up) => { const c = k * nx + i; if (y > top[c]) { top[c] = y; facing[c] = up; } };
  for (let t = 0; t < count; t++) {
    const up = S?.[t] ? Math.abs(N[t * 3 + 1]) : N[t * 3 + 1];
    if (up < 0.05) continue;
    const o = t * 9;
    const ax = P[o], ay = P[o + 1], az = P[o + 2], bx = P[o + 3], by = P[o + 4], bz = P[o + 5];
    const qx = P[o + 6], qy = P[o + 7], qz = P[o + 8];
    put(column(ax), row(az), ay, up); put(column(bx), row(bz), by, up); put(column(qx), row(qz), qy, up);
    const area = (bx - ax) * (qz - az) - (qx - ax) * (bz - az);
    if (Math.abs(area) < 1e-12) continue;
    const i1 = column(Math.max(ax, bx, qx)), k1 = row(Math.max(az, bz, qz));
    for (let k = row(Math.min(az, bz, qz)); k <= k1; k++) {
      const pz = box.min[2] + (k + 0.5) * TOP_CELL;
      for (let i = column(Math.min(ax, bx, qx)); i <= i1; i++) {
        const px = box.min[0] + (i + 0.5) * TOP_CELL;
        const b1 = ((px - ax) * (qz - az) - (qx - ax) * (pz - az)) / area;
        const b2 = ((bx - ax) * (pz - az) - (px - ax) * (bz - az)) / area;
        if (b1 < 0 || b2 < 0 || b1 + b2 > 1) continue;
        put(i, k, ay * (1 - b1 - b2) + by * b1 + qy * b2, up);
      }
    }
  }
  return { top, facing, nx, nz, column, row, minZ: box.min[2], at: (x, z) => top[row(z) * nx + column(x)] };
}
// Where a stripe's lines (x positions) all lie on the top surface facing up: [z0, z1] spans, set back off the curve where the surface
// turns down, without slivers, inside the stripe's own from / to.
function stripeSpans(surface, xs, from, to) {
  const spans = [];
  let start = null;
  for (let k = 0; k <= surface.nz; k++) {
    const on = k < surface.nz && xs.every(x => surface.facing[k * surface.nx + surface.column(x)] >= STRIPE_FACING);
    const z = surface.minZ + k * TOP_CELL;
    if (on && start === null) start = z;
    if (!on && start !== null) { spans.push([start, z]); start = null; }
  }
  return spans.map(([a, b]) => [Math.max(a + STRIPE_INSET, from), Math.min(b - STRIPE_INSET, to)]).filter(([a, b]) => b - a > STRIPE_MIN);
}

// The design, compiled to plain numbers once.
export function compileLivery(design = {}, index) {
  const box = bounds(index);
  const height = Math.max(1e-6, box.max[1] - box.min[1]);
  const layers = [];
  const rgb = value => (parseHex(value) ?? [1, 1, 1]).map(c => Math.round(c * 255));
  const fade = design.fade;
  if (fade) {
    const axis = fade.axis === 'y' ? 1 : 2;
    const length = Math.max(1e-6, box.max[axis] - box.min[axis]);
    layers.push({ type: 'fade', axis, from: rgb(fade.from), to: rgb(fade.to),
      start: box.min[axis] + length * (fade.start ?? 0.15), end: box.min[axis] + length * (fade.end ?? 0.85) });
  }
  const secondary = design.secondary;
  if (secondary && secondary.mask && secondary.mask !== 'none') {
    const line = box.min[1] + height * (secondary.line ?? DEFAULT_LINE[secondary.mask] ?? 0.5);
    layers.push({ type: 'mask', above: secondary.mask === 'roof', line, color: rgb(secondary.color) });
  }
  const surface = design.stripes?.length && index?.count ? topSurface(index, box) : null;
  for (const stripe of design.stripes ?? []) {
    const half = (stripe.width ?? 0.25) / 2, offset = stripe.offset ?? 0, gap = stripe.gap ?? 0;
    const from = stripe.from ?? -Infinity, to = stripe.to ?? Infinity;
    const xs = gap > 0 ? [offset - gap / 2 - half, offset + gap / 2 + half] : [offset];
    layers.push({ type: 'stripe', color: rgb(stripe.color), half, offset, gap, from, to,
      spans: surface ? stripeSpans(surface, xs, from, to) : [[from, to]] });
  }
  for (const decal of design.decals ?? []) {
    const placements = decal.mirror ? [decal, { ...decal, point: [-decal.point[0], decal.point[1], decal.point[2]],
      normal: [-decal.normal[0], decal.normal[1], decal.normal[2]], flip: true }] : [decal];
    for (const placed of placements) {
      const n = normalize(placed.normal ?? [1, 0, 0]);
      let up = placed.up ?? [0, 1, 0];
      // up made orthogonal to n; right = up x n, so an image reads left to right seen from outside.
      const d = dot(up, n);
      up = normalize([up[0] - n[0] * d, up[1] - n[1] * d, up[2] - n[2] * d]);
      let right = cross(up, n);
      if (placed.flip) right = right.map(v => -v);
      layers.push({ type: 'decal', image: placed.image, point: placed.point, n, up, right,
        half: [(placed.size?.[0] ?? 0.5) / 2, (placed.size?.[1] ?? 0.5) / 2], depth: placed.depth ?? 0.3, flip: Boolean(placed.flip) });
    }
  }
  return { layers, box, surface };
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

// A bilinear tap of an RGBA8 decal image at (u, v) (v up), premultiplied: out = [r * a, g * a, b * a, a], a in 0..1. Outside the
// image is clear.
const tap = [0, 0, 0, 0], decalColor = [0, 0, 0];
function sampleImage({ width, height, data }, u, v, out) {
  const x = u * width - 0.5, y = (1 - v) * height - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
  out[0] = out[1] = out[2] = out[3] = 0;
  for (let k = 0; k < 4; k++) {
    const px = x0 + (k & 1), py = y0 + (k >> 1);
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const w = ((k & 1) ? tx : 1 - tx) * ((k >> 1) ? ty : 1 - ty);
    const o = (py * width + px) * 4, a = data[o + 3] / 255 * w;
    out[0] += data[o] * a; out[1] += data[o + 1] * a; out[2] += data[o + 2] * a; out[3] += a;
  }
}

// One texel: the design at model point (x, y, z) on a face with normal n. `fw` is the texel's size in metres (edge softening).
// A two-sided face (a double-sided material, maybe wound inwards: a box van's skin) takes a decal from either side. The layers
// composite over transparent black, so `out` is premultiplied (rgb already times alpha), which filters cleanly at mask edges; the
// paint patch blends it that way.
const fadeColor = [0, 0, 0];
function shade(compiled, x, y, z, nx, ny, nz, fw, out, twoSided = false) {
  let r = 0, g = 0, b = 0, a = 0;
  const over = (color, alpha) => {
    if (alpha <= 0) return;
    r = r + (color[0] - r) * alpha; g = g + (color[1] - g) * alpha; b = b + (color[2] - b) * alpha;
    a = a + (1 - a) * alpha;
  };
  for (const layer of compiled.layers) {
    if (layer.type === 'fade') {
      const at = layer.axis === 1 ? y : z;
      const f = Math.min(1, Math.max(0, (at - layer.start) / Math.max(1e-6, layer.end - layer.start)));
      const s = f * f * (3 - 2 * f);
      for (let i = 0; i < 3; i++) fadeColor[i] = layer.from[i] + (layer.to[i] - layer.from[i]) * s;
      over(fadeColor, 1);
    } else if (layer.type === 'mask') {
      const s = layer.above ? y - layer.line : layer.line - y;
      over(layer.color, Math.min(1, Math.max(0, s / fw + 0.5)));
    } else if (layer.type === 'stripe') {
      // The tops only. Down the nose and tail a stripe ran over the dark returns of the hood and onto the lower lip, where it read
      // as paint on the black grille in the blind review. On the top surface (nothing under an overhang), inside one of its spans,
      // each end a straight cut across the stripe (see topSurface).
      if (ny < 0.3) continue;
      if (compiled.surface && y < compiled.surface.at(x, z) - TOP_TOLERANCE) continue;
      let along = 0;
      for (const [a, b] of layer.spans) along = Math.max(along, Math.min(1, Math.max(0, (z - a) / fw + 0.5), Math.max(0, (b - z) / fw + 0.5)));
      if (along <= 0) continue;
      const lateral = Math.abs(x - layer.offset);
      const inner = layer.gap > 0 ? Math.abs(lateral - (layer.gap / 2 + layer.half)) : lateral;
      over(layer.color, Math.min(1, Math.max(0, (layer.half - inner) / fw + 0.5)) * along);
    } else {
      const facing = nx * layer.n[0] + ny * layer.n[1] + nz * layer.n[2];
      if ((twoSided ? Math.abs(facing) : facing) < 0.3) continue;
      const dx = x - layer.point[0], dy = y - layer.point[1], dz = z - layer.point[2];
      if (Math.abs(dx * layer.n[0] + dy * layer.n[1] + dz * layer.n[2]) > layer.depth) continue;
      const u = (dx * layer.right[0] + dy * layer.right[1] + dz * layer.right[2]) / layer.half[0] * 0.5 + 0.5;
      const v = (dx * layer.up[0] + dy * layer.up[1] + dz * layer.up[2]) / layer.half[1] * 0.5 + 0.5;
      // The texel's footprint on the image: one livery texel covers several image pixels, so a single tap would alias the
      // decal's edge into texel-sized steps. Average a grid of bilinear taps over it (premultiplied), at most 6 x 6.
      const fu = fw / (2 * layer.half[0]), fv = fw / (2 * layer.half[1]);
      if (u < -fu || u > 1 + fu || v < -fv || v > 1 + fv) continue;
      const { width, height } = layer.image;
      const n = Math.min(6, Math.max(1, Math.ceil(Math.max(fu * width, fv * height))));
      let pr = 0, pg = 0, pb = 0, pa = 0;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        sampleImage(layer.image, u + ((i + 0.5) / n - 0.5) * fu, v + ((j + 0.5) / n - 0.5) * fv, tap);
        pr += tap[0]; pg += tap[1]; pb += tap[2]; pa += tap[3];
      }
      if (pa <= 0) continue;
      decalColor[0] = pr / pa; decalColor[1] = pg / pa; decalColor[2] = pb / pa;
      over(decalColor, pa / (n * n));
    }
  }
  out[0] = r; out[1] = g; out[2] = b; out[3] = a;
}

// A paint job over the surface index: `step(allows)` rasterises triangles while `allows()` says the frame has room (at least one
// slice per call), `done` once every triangle is drawn. `metresPerUV` converts a texel to metres for the edge softening. A slice
// is 256 triangles at 512 texels and scales with the texel count, so a slice costs about the same at any size.
export function paintLivery(target, index, design, { metresPerUV = 1, slice } = {}) {
  const compiled = compileLivery(design, index);
  const { size, data } = target;
  slice ??= Math.max(16, Math.round(256 * (512 / size) ** 2));
  data.fill(0);
  const { P, U, N, S, count } = index;
  const fw = metresPerUV / size;
  const texel = new Float32Array(4);
  let next = 0;
  const job = {
    compiled,
    get done() { return next >= count; },
    get progress() { return count ? next / count : 1; },
    step(allows = () => true) {
      do {
        const end = Math.min(count, next + slice);
        for (let t = next; t < end; t++) raster(t);
        next = end;
      } while (next < count && allows());
      if (next >= count) target.texture.needsUpdate = true;
      return next >= count;
    },
  };
  function raster(t) {
    const u0 = U[t * 6] * size - 0.5, v0 = U[t * 6 + 1] * size - 0.5, u1 = U[t * 6 + 2] * size - 0.5, v1 = U[t * 6 + 3] * size - 0.5;
    const u2 = U[t * 6 + 4] * size - 0.5, v2 = U[t * 6 + 5] * size - 0.5;
    const area = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
    const nx = N[t * 3], ny = N[t * 3 + 1], nz = N[t * 3 + 2];
    const o = t * 9;
    if (Math.abs(area) < 1e-9) {
      // No area in UV1 (a face laid edge-on): it draws from the texels along its edges, so walk them in half-texel steps and give
      // any empty texel the colour of the point there.
      const u = [u0, u1, u2], v = [v0, v1, v2];
      for (let c = 0; c < 3; c++) {
        const e = (c + 1) % 3, steps = Math.ceil(Math.hypot(u[e] - u[c], v[e] - v[c]) * 2) + 1;
        for (let i = 0; i <= steps; i++) {
          const f = i / steps;
          const x = Math.min(size - 1, Math.max(0, Math.round(u[c] + (u[e] - u[c]) * f)));
          const y = Math.min(size - 1, Math.max(0, Math.round(v[c] + (v[e] - v[c]) * f)));
          const k = (y * size + x) * 4;
          if (data[k + 3] > 0) continue;
          const lerp = i3 => P[o + c * 3 + i3] + (P[o + e * 3 + i3] - P[o + c * 3 + i3]) * f;
          shade(compiled, lerp(0), lerp(1), lerp(2), nx, ny, nz, fw, texel, Boolean(S?.[t]));
          data[k] = texel[0]; data[k + 1] = texel[1]; data[k + 2] = texel[2]; data[k + 3] = Math.max(1, Math.round(texel[3] * 255));
        }
      }
      return;
    }
    const x0 = Math.max(0, Math.floor(Math.min(u0, u1, u2)) - 1), x1 = Math.min(size - 1, Math.ceil(Math.max(u0, u1, u2)) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(v0, v1, v2)) - 1), y1 = Math.min(size - 1, Math.ceil(Math.max(v0, v1, v2)) + 1);
    // 1.5 texels of slack past every edge, in that edge's barycentric units: the gutters around a chart take the edge colour, so
    // bilinear filtering never bleeds black. Per edge, so a sliver (a bevel strip under a texel thick in UV1) still paints the
    // texels it is drawn from; one slack for the whole triangle left a sliver's texels empty, and the base colour showed through
    // as a seam line.
    const slack0 = 1.5 * Math.hypot(u2 - u1, v2 - v1) / Math.abs(area), slack1 = 1.5 * Math.hypot(u2 - u0, v2 - v0) / Math.abs(area);
    const slack2 = 1.5 * Math.hypot(u1 - u0, v1 - v0) / Math.abs(area);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const b1 = ((x - u0) * (v2 - v0) - (u2 - u0) * (y - v0)) / area;
      const b2 = ((u1 - u0) * (y - v0) - (x - u0) * (v1 - v0)) / area;
      const b0 = 1 - b1 - b2;
      if (b0 < -slack0 || b1 < -slack1 || b2 < -slack2) continue;
      const k = (y * size + x) * 4;
      const inside = b0 >= 0 && b1 >= 0 && b2 >= 0;
      if (!inside && data[k + 3] > 0) continue; // a real texel owns it already
      // A gutter texel takes the design at its own point in the triangle's plane (extrapolated), which is what the chart's next
      // triangle would give it. Clamped and renormalised, a sliver's gutter texel slid far along the strip.
      const px = P[o] * b0 + P[o + 3] * b1 + P[o + 6] * b2;
      const py = P[o + 1] * b0 + P[o + 4] * b1 + P[o + 7] * b2;
      const pz = P[o + 2] * b0 + P[o + 5] * b1 + P[o + 8] * b2;
      shade(compiled, px, py, pz, nx, ny, nz, fw, texel, Boolean(S?.[t]));
      data[k] = texel[0]; data[k + 1] = texel[1]; data[k + 2] = texel[2];
      data[k + 3] = Math.max(inside ? 0 : 1, Math.round(texel[3] * 255));
    }
  }
  return job;
}

// A tiny RGBA image from a draw callback (a racing number, a plain logo block) for decals without an image file.
export function makeDecalImage(width, height, draw) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b, a] = draw((x + 0.5) / width, (y + 0.5) / height);
    data.set([r, g, b, a], (y * width + x) * 4);
  }
  return { width, height, data };
}
