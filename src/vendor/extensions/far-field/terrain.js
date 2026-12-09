// Horizon terrain: a ring of land and sea from the edge of the playable ground out to the horizon. Engine-free: it
// returns typed arrays (positions, colours, indices) that runtime.js turns into one mesh for the land and one for the sea.
//
// The ring's inner edge is a square (the playable ground plane is a square), its outer edge a circle; rings are spaced
// geometrically, so vertices are dense near the city and sparse at the horizon, where a 200 m step is a pixel.

/** Inner boundary point of the ring at angle `a` on a square of half-size `half`. */
const squarePoint = (a, half) => {
  const c = Math.cos(a), s = Math.sin(a);
  const k = half / Math.max(Math.abs(c), Math.abs(s));
  return [c * k, s * k];
};

/**
 * The ring grid. Returns { positions (xyz, y = 0), index, rings, segments, inner, outer, radial } where radial[i] is the
 * 0..1 fraction from the inner square to the outer circle of vertex i.
 */
export function ringGrid({ inner = 1000, outer = 16000, rings = 72, segments = 288, centre = [0, 0] } = {}) {
  const count = (rings + 1) * segments;
  const positions = new Float32Array(count * 3);
  const radial = new Float32Array(count);
  for (let r = 0; r <= rings; r++) {
    const f = r / rings;
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      const [ix, iz] = squarePoint(a, inner);
      const r0 = Math.hypot(ix, iz);
      // Geometric from the square to the circle: the step grows with the distance.
      const dist = r0 * (outer / r0) ** f;
      const i = r * segments + s;
      positions[i * 3] = centre[0] + Math.cos(a) * dist;
      positions[i * 3 + 2] = centre[1] + Math.sin(a) * dist;
      radial[i] = f;
    }
  }
  const index = new Uint32Array(rings * segments * 6);
  let k = 0;
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * segments + s, b = r * segments + (s + 1) % segments;
      const c = a + segments, d = b + segments;
      // Wound so the face normal points up (+y) in a y-up, x-east, z-south frame.
      index[k++] = a; index[k++] = b; index[k++] = c;
      index[k++] = b; index[k++] = d; index[k++] = c;
    }
  }
  return { positions, index, rings, segments, inner, outer, radial };
}

/**
 * Lifts and paints a ring grid. `height(x, z)` gives the natural ground height (metres, sea level 0; under 0 is sea floor),
 * `cover(x, z, h)` a linear [r, g, b] ground colour. Near the inner edge the land eases down to `edgeHeight` and `edgeColor`
 * over `blend` metres, so the ring meets the playable ground plane without a step; the sea floor keeps its depth.
 * Returns { positions, colors, index, water } where water[i] = 1 for vertices under the sea.
 */
export function shadeRing(grid, { height, cover, edgeHeight = 0.05, edgeColor = [0.24, 0.25, 0.2], blend = 360 } = {}) {
  const { positions, segments } = grid;
  const count = positions.length / 3;
  const colors = new Float32Array(count * 3);
  const water = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3], z = positions[i * 3 + 2];
    const ring = Math.floor(i / segments), s = i % segments;
    const a = (s / segments) * Math.PI * 2;
    const [ix, iz] = squarePoint(a, grid.inner);
    const fromEdge = Math.hypot(x, z) - Math.hypot(ix, iz);
    const t = ring === 0 ? 0 : Math.min(1, Math.max(0, fromEdge / blend));
    const ease = t * t * (3 - 2 * t);
    const h = height(x, z);
    const c = cover(x, z, h);
    // The sea floor keeps its depth up to the edge (the sea surface covers it); land eases to the ground plane.
    const wet = h < 0;
    const k = wet ? 1 : ease;
    positions[i * 3 + 1] = wet ? h : edgeHeight + (h - edgeHeight) * ease;
    colors[i * 3] = edgeColor[0] + (c[0] - edgeColor[0]) * k;
    colors[i * 3 + 1] = edgeColor[1] + (c[1] - edgeColor[1]) * k;
    colors[i * 3 + 2] = edgeColor[2] + (c[2] - edgeColor[2]) * k;
    water[i] = wet ? 1 : 0;
  }
  return { positions, colors, index: grid.index, water };
}

/** Value noise and fBm for natural relief (deterministic, no tables). */
function hash2(x, z) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function valueNoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}
export function fbm(x, z, octaves = 4) {
  let sum = 0, amp = 0.5, f = 1, norm = 0;
  for (let o = 0; o < octaves; o++) { sum += valueNoise(x * f, z * f) * amp; norm += amp; amp *= 0.5; f *= 2.03; }
  return sum / norm;
}

/**
 * Hills as smooth domes with ridged noise on their flanks: `hills` is [{ at: [x, z], radius, height }]. Returns a function
 * (x, z) => metres above the base.
 */
export function hillField(hills, { roughness = 0.35 } = {}) {
  return (x, z) => {
    let h = 0;
    for (const hill of hills) {
      const d = Math.hypot(x - hill.at[0], z - hill.at[1]) / hill.radius;
      if (d >= 1.6) continue;
      const dome = Math.exp(-d * d * 2.2);
      const n = fbm(x / (hill.radius * 0.35) + hill.at[0] * 0.001, z / (hill.radius * 0.35), 4);
      const ridged = 1 - Math.abs(n * 2 - 1);
      h = Math.max(h, hill.height * dome * (1 - roughness + roughness * 1.6 * ridged));
    }
    return h;
  };
}

const SHORE_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071]];

/**
 * Sharpens a coastline the ring grid would draw in steps. Near the water's edge the height becomes a ramp through `level`
 * (the sea surface) proportional to the signed distance to the edge, found by bisection along eight directions; a triangle
 * across the edge then meets the sea surface where the edge really is, so a straight shore is drawn straight. `wet(x, z)`
 * is the water test, `height(x, z)` the natural height; `reach(x, z)` is how far to look (about a grid step there) and
 * `within` the radius past which the natural height is returned as it is (the shore is under a pixel there).
 */
export function shoreline(wet, height, { level = 0, slope = 0.08, within = 7000, reach = (x, z) => Math.max(24, Math.hypot(x, z) * 0.05) } = {}) {
  return (x, z) => {
    const h = height(x, z);
    if (Math.hypot(x, z) > within) return h;
    const w = wet(x, z);
    const r = reach(x, z);
    let d = Infinity;
    for (const [dx, dz] of SHORE_DIRS) {
      if (wet(x + dx * r, z + dz * r) === w) continue;
      let lo = 0, hi = r;
      for (let k = 0; k < 7; k++) {
        const m = (lo + hi) / 2;
        if (wet(x + dx * m, z + dz * m) === w) lo = m; else hi = m;
      }
      d = Math.min(d, (lo + hi) / 2);
    }
    if (d === Infinity) return h;
    return w ? Math.max(h, level - d * slope) : Math.min(h, level + d * slope);
  };
}
