// GameSystems anim-graph extension: allocation-free vector/quaternion math on flat typed arrays.
// Conventions match humanoid/qmath.js: quaternions [x, y, z, w] (glTF order), Hamilton product (qmul(a, b) = apply b
// first, then a), vectors [x, y, z]. Every function writes into `out` (an array or typed array) at an optional offset
// and returns nothing that allocates. Arguments may alias the output unless noted.

// Math.hypot is not inlined by V8 and boxes its result on every call; these are (and allocate nothing).
export const len2 = (x, y) => Math.sqrt(x * x + y * y);
export const len3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);
export const len4 = (x, y, z, w) => Math.sqrt(x * x + y * y + z * z + w * w);
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const smooth01 = x => { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); };
export const smoother01 = x => { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * x * (x * (x * 6 - 15) + 10); };
export const wrapPi = a => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };
export const lerp = (a, b, t) => a + (b - a) * t;

/** Blend curves by name for crossfades and weight ramps. */
export const CURVES = Object.freeze({
  linear: x => clamp(x, 0, 1),
  smooth: smooth01,
  smoother: smoother01,
  easeIn: x => { x = clamp(x, 0, 1); return x * x; },
  easeOut: x => { x = clamp(x, 0, 1); return 1 - (1 - x) * (1 - x); },
});
export const curveFn = c => (typeof c === 'function' ? c : CURVES[c] || CURVES.smooth);

// ---- vectors (a, ao = array + offset) ----
export function vset(o, oo, x, y, z) { o[oo] = x; o[oo + 1] = y; o[oo + 2] = z; }
export function vcopy(o, oo, a, ao = 0) { o[oo] = a[ao]; o[oo + 1] = a[ao + 1]; o[oo + 2] = a[ao + 2]; }
export const vdist = (a, ao, b, bo) => len3(a[ao] - b[bo], a[ao + 1] - b[bo + 1], a[ao + 2] - b[bo + 2]);

// ---- quaternions ----
export function qset(o, oo, x, y, z, w) { o[oo] = x; o[oo + 1] = y; o[oo + 2] = z; o[oo + 3] = w; }
export function qcopy(o, oo, a, ao = 0) { o[oo] = a[ao]; o[oo + 1] = a[ao + 1]; o[oo + 2] = a[ao + 2]; o[oo + 3] = a[ao + 3]; }
export function qident(o, oo = 0) { o[oo] = 0; o[oo + 1] = 0; o[oo + 2] = 0; o[oo + 3] = 1; }

/** out = a * b. Safe when out aliases a or b. */
export function qmul(o, oo, a, ao, b, bo) {
  const ax = a[ao], ay = a[ao + 1], az = a[ao + 2], aw = a[ao + 3];
  const bx = b[bo], by = b[bo + 1], bz = b[bo + 2], bw = b[bo + 3];
  o[oo] = aw * bx + ax * bw + ay * bz - az * by;
  o[oo + 1] = aw * by - ax * bz + ay * bw + az * bx;
  o[oo + 2] = aw * bz + ax * by - ay * bx + az * bw;
  o[oo + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
/** out = conj(a) * b (the delta that takes a to b, for unit quaternions). */
export function qmulConjA(o, oo, a, ao, b, bo) {
  const ax = -a[ao], ay = -a[ao + 1], az = -a[ao + 2], aw = a[ao + 3];
  const bx = b[bo], by = b[bo + 1], bz = b[bo + 2], bw = b[bo + 3];
  o[oo] = aw * bx + ax * bw + ay * bz - az * by;
  o[oo + 1] = aw * by - ax * bz + ay * bw + az * bx;
  o[oo + 2] = aw * bz + ax * by - ay * bx + az * bw;
  o[oo + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
/** out = a * conj(b). */
export function qmulConjB(o, oo, a, ao, b, bo) {
  const ax = a[ao], ay = a[ao + 1], az = a[ao + 2], aw = a[ao + 3];
  const bx = -b[bo], by = -b[bo + 1], bz = -b[bo + 2], bw = b[bo + 3];
  o[oo] = aw * bx + ax * bw + ay * bz - az * by;
  o[oo + 1] = aw * by - ax * bz + ay * bw + az * bx;
  o[oo + 2] = aw * bz + ax * by - ay * bx + az * bw;
  o[oo + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
export function qnorm(o, oo) {
  const l = len4(o[oo], o[oo + 1], o[oo + 2], o[oo + 3]);
  if (l > 1e-12) { o[oo] /= l; o[oo + 1] /= l; o[oo + 2] /= l; o[oo + 3] /= l; } else qident(o, oo);
}
export function qaxis(o, oo, x, y, z, rad) {
  const l = len3(x, y, z) || 1, s = Math.sin(rad / 2) / l;
  o[oo] = x * s; o[oo + 1] = y * s; o[oo + 2] = z * s; o[oo + 3] = Math.cos(rad / 2);
}
/** Normalised lerp on the shortest arc; t outside 0..1 is allowed (extrapolation). */
export function qnlerp(o, oo, a, ao, b, bo, t) {
  const d = a[ao] * b[bo] + a[ao + 1] * b[bo + 1] + a[ao + 2] * b[bo + 2] + a[ao + 3] * b[bo + 3];
  const s = d < 0 ? -t : t, u = 1 - t;
  o[oo] = a[ao] * u + b[bo] * s; o[oo + 1] = a[ao + 1] * u + b[bo + 1] * s;
  o[oo + 2] = a[ao + 2] * u + b[bo + 2] * s; o[oo + 3] = a[ao + 3] * u + b[bo + 3] * s;
  qnorm(o, oo);
}
/** Spherical interpolation (for large angles / IK weights). */
export function qslerp(o, oo, a, ao, b, bo, t) {
  let bx = b[bo], by = b[bo + 1], bz = b[bo + 2], bw = b[bo + 3];
  let d = a[ao] * bx + a[ao + 1] * by + a[ao + 2] * bz + a[ao + 3] * bw;
  if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let wa, wb;
  if (d > 0.9995) { wa = 1 - t; wb = t; } else { const th = Math.acos(d), s = Math.sin(th); wa = Math.sin((1 - t) * th) / s; wb = Math.sin(t * th) / s; }
  o[oo] = a[ao] * wa + bx * wb; o[oo + 1] = a[ao + 1] * wa + by * wb; o[oo + 2] = a[ao + 2] * wa + bz * wb; o[oo + 3] = a[ao + 3] * wa + bw * wb;
  qnorm(o, oo);
}
/** Rotate vector v (vo) by q (qo) into out (oo). out may alias v. */
export function qrot(o, oo, q, qo, v, vo) {
  const x = q[qo], y = q[qo + 1], z = q[qo + 2], w = q[qo + 3], vx = v[vo], vy = v[vo + 1], vz = v[vo + 2];
  const cx = y * vz - z * vy, cy = z * vx - x * vz, cz = x * vy - y * vx;
  o[oo] = vx + 2 * (w * cx + y * cz - z * cy);
  o[oo + 1] = vy + 2 * (w * cy + z * cx - x * cz);
  o[oo + 2] = vz + 2 * (w * cz + x * cy - y * cx);
}
/** Rotate v by conj(q). */
export function qrotInv(o, oo, q, qo, v, vo) {
  const x = -q[qo], y = -q[qo + 1], z = -q[qo + 2], w = q[qo + 3], vx = v[vo], vy = v[vo + 1], vz = v[vo + 2];
  const cx = y * vz - z * vy, cy = z * vx - x * vz, cz = x * vy - y * vx;
  o[oo] = vx + 2 * (w * cx + y * cz - z * cy);
  o[oo + 1] = vy + 2 * (w * cy + z * cx - x * cz);
  o[oo + 2] = vz + 2 * (w * cz + x * cy - y * cx);
}
/** Minimal-arc rotation taking direction u onto v (need not be unit). */
export function qfromTo(o, oo, u, uo, v, vo) {
  const lu = len3(u[uo], u[uo + 1], u[uo + 2]) || 1, lv = len3(v[vo], v[vo + 1], v[vo + 2]) || 1;
  const ax = u[uo] / lu, ay = u[uo + 1] / lu, az = u[uo + 2] / lu, bx = v[vo] / lv, by = v[vo + 1] / lv, bz = v[vo + 2] / lv;
  const d = ax * bx + ay * by + az * bz;
  if (d < -0.999999) {
    // antiparallel: rotate pi about any perpendicular axis
    let px = 0, py = -az, pz = ay;
    if (Math.abs(ax) > 0.9) { px = az; py = 0; pz = -ax; }
    qaxis(o, oo, px, py, pz, Math.PI); return;
  }
  o[oo] = ay * bz - az * by; o[oo + 1] = az * bx - ax * bz; o[oo + 2] = ax * by - ay * bx; o[oo + 3] = 1 + d;
  qnorm(o, oo);
}
/** Rotation angle (0..pi) of q and its unit axis written to axis[ao..]. */
export function qtoAxisAngle(q, qo, axis, ao) {
  let x = q[qo], y = q[qo + 1], z = q[qo + 2], w = q[qo + 3];
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = len3(x, y, z);
  if (s < 1e-9) { axis[ao] = 1; axis[ao + 1] = 0; axis[ao + 2] = 0; return 0; }
  axis[ao] = x / s; axis[ao + 1] = y / s; axis[ao + 2] = z / s;
  return 2 * Math.atan2(s, w);
}
/** Yaw rotation about +Y. */
export function qyaw(o, oo, yaw) { o[oo] = 0; o[oo + 1] = Math.sin(yaw / 2); o[oo + 2] = 0; o[oo + 3] = Math.cos(yaw / 2); }
/** Euler (pitch about X, then yaw about Y, then roll about Z applied as yaw*pitch*roll). */
export function qeuler(o, oo, pitch, yaw, roll) {
  const cx = Math.cos(pitch / 2), sx = Math.sin(pitch / 2), cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cz = Math.cos(roll / 2), sz = Math.sin(roll / 2);
  // q = qy * qx * qz
  const ax = cy * sx, ay = sy * cx, az = -sy * sx, aw = cy * cx; // qy*qx
  o[oo] = aw * 0 + ax * cz + ay * sz - az * 0;
  o[oo + 1] = aw * 0 - ax * sz + ay * cz + az * 0;
  o[oo + 2] = aw * sz + ax * 0 - ay * 0 + az * cz;
  o[oo + 3] = aw * cz - ax * 0 - ay * 0 - az * sz;
  qnorm(o, oo);
}
