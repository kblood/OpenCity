// Wander zones on the ground plane (x, z). A zone answers contains(), sample(rng) and clamp(); a bounded zone (a pen)
// also keeps a fleeing animal inside. Pure.
import { positive } from '../host/system.js';

const point = (p, name) => { if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) throw new TypeError(`${name} needs [x, z]`); return [p[0], p[1]]; };
const base = (id, kind, bounded) => {
  if (typeof id !== 'string' || !id) throw new TypeError('zone id must be a non-empty string');
  if (typeof kind !== 'string' || !kind) throw new TypeError('zone kind must be a non-empty string');
  return { id, kind, bounded: bounded ?? kind === 'pen' };
};

export function rectZone({ id, kind, min, max, bounded }) {
  const [x0, z0] = point(min, 'min'), [x1, z1] = point(max, 'max');
  if (!(x1 > x0 && z1 > z0)) throw new RangeError('rect zone max must exceed min');
  return Object.freeze({ ...base(id, kind, bounded), shape: 'rect', area: (x1 - x0) * (z1 - z0), centre: [(x0 + x1) / 2, (z0 + z1) / 2],
    contains: (x, z) => x >= x0 && x <= x1 && z >= z0 && z <= z1,
    sample: rng => [x0 + (x1 - x0) * rng.next(), z0 + (z1 - z0) * rng.next()],
    clamp: (x, z) => [Math.min(x1, Math.max(x0, x)), Math.min(z1, Math.max(z0, z))] });
}

export function circleZone({ id, kind, center, radius, bounded }) {
  const [cx, cz] = point(center, 'center'); positive(radius, 'radius');
  return Object.freeze({ ...base(id, kind, bounded), shape: 'circle', area: Math.PI * radius * radius, centre: [cx, cz],
    contains: (x, z) => Math.hypot(x - cx, z - cz) <= radius,
    sample: rng => { const r = radius * Math.sqrt(rng.next()), a = rng.next() * Math.PI * 2; return [cx + r * Math.cos(a), cz + r * Math.sin(a)]; },
    clamp: (x, z) => { const d = Math.hypot(x - cx, z - cz); return d <= radius ? [x, z] : [cx + (x - cx) * radius / d, cz + (z - cz) * radius / d]; } });
}

/** A strip of `width` along the segment from..to (a sidewalk, a hedge line, a riverbank). */
export function stripZone({ id, kind, from, to, width, bounded }) {
  const [ax, az] = point(from, 'from'), [bx, bz] = point(to, 'to'); positive(width, 'width');
  const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
  if (len < 1e-6) throw new RangeError('strip zone needs from != to');
  const ux = dx / len, uz = dz / len, h = width / 2;
  const local = (x, z) => [(x - ax) * ux + (z - az) * uz, -(x - ax) * uz + (z - az) * ux];
  return Object.freeze({ ...base(id, kind, bounded), shape: 'strip', area: len * width, centre: [(ax + bx) / 2, (az + bz) / 2],
    contains: (x, z) => { const [s, t] = local(x, z); return s >= 0 && s <= len && Math.abs(t) <= h; },
    sample: rng => { const s = len * rng.next(), t = (rng.next() * 2 - 1) * h; return [ax + ux * s - uz * t, az + uz * s + ux * t]; },
    clamp: (x, z) => { let [s, t] = local(x, z); s = Math.min(len, Math.max(0, s)); t = Math.min(h, Math.max(-h, t)); return [ax + ux * s - uz * t, az + uz * s + ux * t]; } });
}

/** A simple polygon (no self-intersections), points [[x, z], ...] in either winding. */
export function polygonZone({ id, kind, points, bounded }) {
  if (!Array.isArray(points) || points.length < 3) throw new TypeError('polygon zone needs at least three points');
  const pts = points.map((p, i) => point(p, `points[${i}]`));
  let area = 0, cx = 0, cz = 0, x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[(i + 1) % pts.length], c = ax * bz - bx * az;
    area += c; cx += (ax + bx) * c; cz += (az + bz) * c;
    x0 = Math.min(x0, ax); x1 = Math.max(x1, ax); z0 = Math.min(z0, az); z1 = Math.max(z1, az);
  }
  if (Math.abs(area) < 1e-9) throw new RangeError('polygon zone has no area');
  const centre = [cx / (3 * area), cz / (3 * area)];
  const contains = (x, z) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, zi] = pts[i], [xj, zj] = pts[j];
      if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  };
  const clamp = (x, z) => {
    if (contains(x, z)) return [x, z];
    let best = null, bd = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[(i + 1) % pts.length], dx = bx - ax, dz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      const px = ax + dx * t, pz = az + dz * t, d = Math.hypot(x - px, z - pz);
      if (d < bd) { bd = d; best = [px, pz]; }
    }
    // a hair inside, toward the centroid
    return [best[0] + (centre[0] - best[0]) * 1e-3, best[1] + (centre[1] - best[1]) * 1e-3];
  };
  return Object.freeze({ ...base(id, kind, bounded), shape: 'polygon', area: Math.abs(area) / 2, centre,
    contains, clamp,
    sample: rng => { for (let k = 0; k < 64; k++) { const x = x0 + (x1 - x0) * rng.next(), z = z0 + (z1 - z0) * rng.next(); if (contains(x, z)) return [x, z]; } return [...centre]; } });
}

/** Accepts a ready zone or a plain description ({shape: 'rect'|'circle'|'strip'|'polygon', ...}). */
export function toZone(z) {
  if (z && typeof z.contains === 'function' && typeof z.sample === 'function' && typeof z.clamp === 'function') return z;
  switch (z?.shape) {
    case 'rect': return rectZone(z);
    case 'circle': return circleZone(z);
    case 'strip': return stripZone(z);
    case 'polygon': return polygonZone(z);
    default: throw new TypeError(`Unknown zone shape: ${String(z?.shape)}`);
  }
}
