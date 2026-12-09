// Plane geometry on [x, z] points: shapes from compact authoring forms, point tests, distances, areas.
// Engine-free and allocation-light; every function is deterministic for the same input.

/** Small, fast, seedable PRNG (mulberry32). Returns floats in [0, 1). */
export function mulberry32(seed) {
  let s = seed | 0;
  return () => {
    s = s + 0x6D2B79F5 | 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/**
 * Polygon from an ellipse `[cx, cz, rx, rz, rotationDeg]`. A small deterministic wobble keyed by the centre keeps
 * islands and lakes from reading as perfect ellipses; pass `wobble: 0` for an exact ellipse.
 */
export function ellipse([cx, cz, rx, rz, rot = 0], n = 48, wobble = 1) {
  const a = rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / n * Math.PI * 2;
    const w = 1 + wobble * (0.06 * Math.sin(t * 3 + cx) + 0.04 * Math.sin(t * 5 + cz));
    const x = Math.cos(t) * rx * w, z = Math.sin(t) * rz * w;
    out[i] = [cx + x * c - z * s, cz + x * s + z * c];
  }
  return out;
}

/** A deterministic scatter of small islands: `{ center, spread: [sx, sz], count, size: [min, max], seed }`. */
export function cluster({ center, spread, count, size, seed = 1 }) {
  const rand = mulberry32(seed);
  return Array.from({ length: count }, () => {
    const r = Math.sqrt(rand()), t = rand() * Math.PI * 2;
    const rx = size[0] + rand() * (size[1] - size[0]);
    return ellipse([Math.round(center[0] + Math.cos(t) * r * spread[0]), Math.round(center[1] + Math.sin(t) * r * spread[1]),
      rx, rx * (0.45 + rand() * 0.4), Math.round(rand() * 180)], 20);
  });
}

/** Polygons of an area item that uses one of `poly`, `ellipse` or `cluster`. */
export function shapesOf(item) {
  if (item.poly) return [item.poly];
  if (item.ellipse) return [ellipse(item.ellipse)];
  if (item.cluster) return cluster(item.cluster);
  return [];
}

export function bbox(points) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of points) {
    if (x < x0) x0 = x; if (z < z0) z0 = z;
    if (x > x1) x1 = x; if (z > z1) z1 = z;
  }
  return [x0, z0, x1, z1];
}

/** Even-odd point-in-polygon. */
export function pointInPolygon(poly, x, z) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1], xj = poly[j][0], zj = poly[j][1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}

/** A point test with a bounding-box reject, for repeated queries against one polygon. */
export function polygonTest(poly) {
  const [x0, z0, x1, z1] = bbox(poly);
  return (x, z) => x >= x0 && x <= x1 && z >= z0 && z <= z1 && pointInPolygon(poly, x, z);
}

/** Distance from a point to segment a-b. */
export function segmentDistance(px, pz, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
  const t = l2 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / l2)) : 0;
  return Math.hypot(px - a[0] - t * dx, pz - a[1] - t * dz);
}

/** Distance from a point to a polyline (optionally closed). */
export function polylineDistance(px, pz, line, closed = false) {
  let best = Infinity;
  const n = line.length;
  for (let i = 0; i < n - (closed ? 0 : 1); i++) best = Math.min(best, segmentDistance(px, pz, line[i], line[(i + 1) % n]));
  return best;
}

/** Shoelace area (absolute). */
export function polygonArea(poly) {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % poly.length];
    sum += x1 * z2 - x2 * z1;
  }
  return Math.abs(sum) / 2;
}

export function polylineLength(line, closed = false) {
  let sum = 0;
  for (let i = 0; i < line.length - (closed ? 0 : 1); i++) {
    const p = line[i], q = line[(i + 1) % line.length];
    sum += Math.hypot(q[0] - p[0], q[1] - p[1]);
  }
  return sum;
}

/** Walk a polyline in steps of about `step` metres, calling fn(x, z, metresCovered) at each step's midpoint. */
export function walkPolyline(line, step, fn, closed = false) {
  for (let i = 0; i < line.length - (closed ? 0 : 1); i++) {
    const p = line[i], q = line[(i + 1) % line.length];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.max(1, Math.round(len / step));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      fn(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, len / n);
    }
  }
}
