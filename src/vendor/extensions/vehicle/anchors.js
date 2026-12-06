// GameSystems vehicle extension: character interaction anchors per seat - where a character stands, grabs, steps and
// sits when it enters, leaves or is pulled out of a seat. Data: export/vehicles/<asset>.anchors.json
// (schema gamesystems.vehicle-anchors.v1), derived from the GLB door bounds, the door hinges and seats.json by
// tools/derive_anchors.mjs. All points are car-local (+Y up, +Z forward, drivers on -X), metres.
//   handle, innerHandle   door-mounted: swing with the door fraction about the door's hinge (same as the door visual)
//   sill, floor, seat     sill top at the opening, footwell floor, hip joint target in the seat
//   roofEdge              top of the door opening above the seat (hand hold while ducking in)
//   approach / approachYaw where to stand facing the door before reaching for the handle; exitPoint: clear of the door
//   wheel { center, radius, tilt }  steering wheel (driver); grips at 9 and 3 o'clock turn with the steering angle
//   pedals                footwell pedal point; step / grab (high cabs): step plate and grab handle
// Pure; no three.js. The anim-graph action runner reads them through provider().
const SCHEMA = 'gamesystems.vehicle-anchors.v1';
const NAMES = ['handle', 'innerHandle', 'sill', 'floor', 'seat', 'roofEdge', 'approach', 'exitPoint', 'pedals', 'step', 'grab', 'hinge'];

function rotateAbout(out, p, pivot, axis, angle) {
  const ax = axis[0], ay = axis[1], az = axis[2], l = Math.sqrt(ax * ax + ay * ay + az * az) || 1, x = ax / l, y = ay / l, z = az / l;
  const vx = p[0] - pivot[0], vy = p[1] - pivot[1], vz = p[2] - pivot[2];
  const c = Math.cos(angle), s = Math.sin(angle), d = (x * vx + y * vy + z * vz) * (1 - c);
  out[0] = pivot[0] + vx * c + (y * vz - z * vy) * s + x * d;
  out[1] = pivot[1] + vy * c + (z * vx - x * vz) * s + y * d;
  out[2] = pivot[2] + vz * c + (x * vy - y * vx) * s + z * d;
  return out;
}

/** Validate + normalise an anchors document. Throws on a malformed one. */
export function loadVehicleAnchors(json) {
  const doc = typeof json === 'string' ? JSON.parse(json) : json;
  if (doc?.schema !== SCHEMA || typeof doc.seats !== 'object') throw new TypeError('Invalid vehicle anchors');
  for (const [id, a] of Object.entries(doc.seats)) {
    for (const n of ['handle', 'sill', 'seat', 'approach', 'hinge']) {
      if (!Array.isArray(a[n]) || a[n].length !== 3 || !a[n].every(Number.isFinite)) throw new TypeError(`anchors ${id}.${n} must be [x, y, z]`);
    }
    if (!Number.isFinite(a.openAngle) || !Array.isArray(a.hingeAxis)) throw new TypeError(`anchors ${id}: door hinge missing`);
  }
  return doc;
}

/**
 * createVehicleAnchors(doc) -> { asset, seats: [ids], forSeat(id) }. forSeat(id) -> {
 *   id, side (-1 = door on -X: play clips unmirrored; +1 = mirrored), mirror, data,
 *   point(name, { doorFraction = 0, steer = 0 }, out = [0,0,0]) -> out | null   (car-local)
 *   wheelGrip('left' | 'right', steerRad, out) -> out                             (car-local)
 *   provider(state) -> (name, out, offset) => boolean   anchor provider for the anim-graph action runner; `state` is
 *     read every call: { doorFraction, steer } (keep one object and mutate it each frame)
 * }
 */
export function createVehicleAnchors(json) {
  const doc = loadVehicleAnchors(json);
  const cache = new Map();
  const forSeat = id => {
    if (cache.has(id)) return cache.get(id);
    const a = doc.seats[id];
    if (!a) throw new Error(`No anchors for seat ${id}`);
    const doorMounted = new Set(doc.doorMounted || ['handle', 'innerHandle']);
    const W = a.wheel ? { c: a.wheel.center, r: a.wheel.radius, tilt: a.wheel.tilt } : null;
    const wheelGrip = (hand, steer, out = [0, 0, 0]) => {
      if (!W) return null;
      // rim point at 9 (left hand) / 3 o'clock (right hand) in the wheel plane, turned by the steering angle; the wheel
      // plane leans back by `tilt` about X (top of the rim toward the driver)
      const ang = (hand === 'left' ? Math.PI : 0) + Math.PI * 0.08 * (hand === 'left' ? -1 : 1) + steer;
      // character's left = +X; at 9 o'clock the left hand sits at +X of the centre
      const lx = -Math.cos(ang) * W.r, ly = Math.sin(ang) * W.r;
      out[0] = W.c[0] + lx; out[1] = W.c[1] + ly * Math.cos(W.tilt); out[2] = W.c[2] - ly * Math.sin(W.tilt);
      return out;
    };
    const point = (name, { doorFraction = 0, steer = 0 } = {}, out = [0, 0, 0]) => {
      if (name === 'wheelL' || name === 'wheelR') return wheelGrip(name === 'wheelL' ? 'left' : 'right', steer, out);
      if (name === 'wheel') return W ? (out[0] = W.c[0], out[1] = W.c[1], out[2] = W.c[2], out) : null;
      const p = a[name];
      if (!Array.isArray(p)) return null;
      if (doorMounted.has(name) && doorFraction) return rotateAbout(out, p, a.hinge, a.hingeAxis, a.openAngle * doorFraction);
      out[0] = p[0]; out[1] = p[1]; out[2] = p[2];
      return out;
    };
    const tmp = [0, 0, 0];
    const api = {
      id, side: a.side, mirror: a.side > 0, data: a, point, wheelGrip, names: NAMES.filter(n => a[n]).concat(W ? ['wheelL', 'wheelR', 'wheel'] : []),
      provider(state = {}) {
        return (name, out, o = 0) => {
          // a step/grab-less car falls back to the sill / roof edge so one clip serves every body
          let p = point(name, state, tmp);
          if (!p && name === 'step') p = point('sill', state, tmp);
          if (!p && name === 'grab') p = point('roofEdge', state, tmp);
          if (!p) return false;
          out[o] = p[0]; out[o + 1] = p[1]; out[o + 2] = p[2];
          return true;
        };
      },
    };
    cache.set(id, api);
    return api;
  };
  return { asset: doc.asset, seats: Object.keys(doc.seats), forSeat, doc };
}
