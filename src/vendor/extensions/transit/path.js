// A route as a polyline with arc length. Engine-free. Coordinates are metres, X east / Z south as in OpenCity, Y up;
// yaw is measured from +Z towards +X (atan2(dx, dz)), pitch is negative when climbing (the lane-graph convention).
//
//   const path = createPath([[0, 0], [100, 0], [100, 50, 7]], { closed: false });
//   path.at(40)              -> { x, y, z, yaw, pitch }
//   path.project(x, z)       -> { s, distance, yaw }
//   path.offset(1.9)         -> a new path 1.9 m to the right of travel (a second track, or a lane)
//   path.reversed()          -> the same line the other way
//   curveSpeedLimit(path, { lateral: 1.3, vmax: 20 }) -> (s) => speed cap at s

const norm = point => {
  if (Array.isArray(point)) return point.length >= 3 ? { x: point[0], y: point[1], z: point[2] } : { x: point[0], y: 0, z: point[1] };
  return { x: point.x, y: point.y ?? 0, z: point.z };
};
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

export function createPath(points, { closed = false } = {}) {
  const pts = points.map(norm).filter((p, i, all) => i === 0 || Math.hypot(p.x - all[i - 1].x, p.z - all[i - 1].z) > 1e-9);
  if (pts.length < 2) throw new RangeError('A path needs at least two points');
  if (closed && Math.hypot(pts[0].x - pts.at(-1).x, pts[0].z - pts.at(-1).z) > 1e-6) pts.push({ ...pts[0] });
  const starts = [0];
  const segments = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dx = b.x - a.x, dz = b.z - a.z, size = Math.hypot(dx, dz);
    if (size < 1e-9) continue;
    segments.push({ a, b, size, start: starts.at(-1), yaw: Math.atan2(dx, dz), slope: (b.y - a.y) / size });
    starts.push(starts.at(-1) + size);
  }
  if (!segments.length) throw new RangeError('A path needs two distinct points');
  const length = starts.at(-1);

  function indexAt(s) {
    let lo = 0, hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segments[mid].start <= s) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  const path = {
    closed, length, segments, points: pts,
    /** The pose at arc length `s` (clamped, or wrapped on a closed path). */
    at(s, out = {}) {
      const at = closed ? ((s % length) + length) % length : Math.min(length, Math.max(0, s));
      const segment = segments[indexAt(at)];
      const t = (at - segment.start) / segment.size;
      out.x = segment.a.x + (segment.b.x - segment.a.x) * t;
      out.z = segment.a.z + (segment.b.z - segment.a.z) * t;
      out.y = segment.a.y + (segment.b.y - segment.a.y) * t;
      out.yaw = segment.yaw;
      out.pitch = -Math.atan(segment.slope);
      return out;
    },
    /** Nearest arc length to (x, z). `near` = { s, window } restricts the search to a window around a known s. */
    project(x, z, near = null) {
      let best = { s: 0, distance: Infinity, yaw: 0 };
      for (const segment of segments) {
        if (near) {
          const lo = near.s - near.window, hi = near.s + near.window;
          const reach = closed ? Math.min(Math.abs(segment.start - near.s), length - Math.abs(segment.start - near.s)) : segment.start - near.s;
          if (!closed && (segment.start + segment.size < lo || segment.start > hi)) continue;
          if (closed && reach - segment.size > near.window) continue;
        }
        const { a, b } = segment;
        const t = Math.min(1, Math.max(0, ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / segment.size ** 2));
        const d = Math.hypot(x - (a.x + (b.x - a.x) * t), z - (a.z + (b.z - a.z) * t));
        if (d < best.distance) best = { s: segment.start + segment.size * t, distance: d, yaw: segment.yaw };
      }
      return best;
    },
    /** A copy `distance` metres to the right of travel (negative = left). Mitred at corners. */
    offset(distance) {
      const moved = pts.map((p, i) => {
        const before = segments[Math.max(0, Math.min(segments.length - 1, i - 1))];
        const after = segments[Math.min(segments.length - 1, i)];
        const a = closed && i === 0 ? segments.at(-1) : before;
        const b = closed && i === pts.length - 1 ? segments[0] : after;
        // right of travel = (-cos(yaw), sin(yaw)) in X/Z
        const ax = -Math.cos(a.yaw), az = Math.sin(a.yaw), bx = -Math.cos(b.yaw), bz = Math.sin(b.yaw);
        const scale = distance / Math.max(0.35, 1 + ax * bx + az * bz);
        return { x: p.x + (ax + bx) * scale, y: p.y, z: p.z + (az + bz) * scale };
      });
      return createPath(moved, { closed });
    },
    reversed() {
      return createPath([...pts].reverse(), { closed: false });
    },
    /** Slice [from, to] as a new path (open). */
    slice(from, to) {
      const a = Math.max(0, from), b = Math.min(length, to);
      const out = [path.at(a)];
      for (const segment of segments) if (segment.start > a && segment.start < b) out.push(segment.a);
      out.push(path.at(b));
      return createPath(out.map(({ x, y, z }) => ({ x, y, z })));
    },
    /** Turning angle (radians, absolute) between the heading at s - window and s + window. */
    bend(s, window = 6) {
      return Math.abs(wrap(path.at(s + window).yaw - path.at(Math.max(0, s - window)).yaw));
    },
  };
  return path;
}

/**
 * Speed cap from curvature, sampled every `spacing` metres. `lateral` is the comfortable lateral acceleration (m/s^2).
 * Returns a function of s (linear lookup) with `.min` and `.samples`.
 */
export function curveSpeedLimit(path, { lateral = 1.3, vmax = 20, spacing = 4, window = 6 } = {}) {
  const count = Math.max(2, Math.ceil(path.length / spacing) + 1);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const s = Math.min(path.length, i * spacing);
    const bend = path.bend(s, window);
    // arc of length 2*window turning by `bend` has radius ~ 2*window / bend
    const radius = bend < 1e-3 ? Infinity : 2 * window / bend;
    samples[i] = Math.min(vmax, Math.sqrt(lateral * radius));
  }
  // a corner caps the speed before it too: a vehicle has to be slow at the corner, braking is handled by the follower
  const limit = s => {
    const f = Math.min(count - 1, Math.max(0, s / spacing));
    const i = Math.floor(f);
    return samples[i] + (samples[Math.min(count - 1, i + 1)] - samples[i]) * (f - i);
  };
  limit.samples = samples;
  limit.spacing = spacing;
  limit.min = samples.reduce((m, v) => Math.min(m, v), vmax);
  return limit;
}

/** Distance to the first sample ahead of `s` whose cap is below `speed` (Infinity if none within `reach`). */
export function nextSlowSection(limit, s, speed, reach = 200) {
  const { samples, spacing } = limit;
  for (let at = s; at < s + reach && at / spacing < samples.length; at += spacing) {
    if (limit(at) < speed - 0.5) return { distance: at - s, speed: limit(at) };
  }
  return null;
}
