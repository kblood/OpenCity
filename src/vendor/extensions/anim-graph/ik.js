// GameSystems anim-graph extension: allocation-free IK on a flat pose (two-bone limbs with a pole and planar hinges,
// end-effector orientation, look-at, finger grip, ground-following feet). Positions are character-frame (+X left,
// +Y up, +Z forward), the same frame as fk(). Every solver takes a weight 0..1 and blends from the incoming pose,
// so contacts fade in and out without pops. The analytic solve is the avatar extension's twobone.js (law of cosines
// with a pole), restated here on typed arrays so the per-frame path allocates nothing.
import { JOINT_COUNT, JOINT_INDEX, PARENT_INDEX, fkFrom } from './skeleton.js';
import { clamp, qcopy, qmul, qmulConjA, qrot, qfromTo, qaxis, qslerp, qnorm, qident, qtoAxisAngle, len3, wrapPi } from './math.js';

const S = new Float32Array(128);         // scratch vectors/quaternions (single-threaded, not re-entrant)
const V = { dir: 0, p: 3, mid: 6, end: 9, u1: 12, hr: 15, h1: 18, lr: 21, l1: 24, t: 27, p0: 64, m2: 67, dp: 70, flag: 73, ref: 74, refU: 75 };
const Q = { q1: 32, tw: 36, wu: 40, wl: 44, we: 48, a: 52, b: 56, c: 60, x: 76 };
// pole turns (rad, about the reach axis, around the previous frame's turn) tried when the bend direction is out of limits;
// the largest is the most the bend direction turns per solve, so it never jumps to a far solution in one frame (what still
// does not fit is clamped and caught up over the next frames)
const POLE_STEPS = new Float32Array([0.1, 0.3]);
const FIT = 0.01;                        // chain excess (rad) that counts as fitting; the clamp takes the rest
const POLE_RELAX = 0.1;                  // per solve, the turn relaxes back toward the requested pole while it still fits
const LIMB_SLOT = Object.freeze({ leftHand: 0, rightHand: 1, leftFoot: 2, rightFoot: 3 });
const EXC = new Float64Array(1);         // evalPole's chain excess (written, not returned: no boxed doubles per frame)
// solve inputs for solveCore / evalPole / rotatePole: [0] a, [1] b, [2] d, [3] phi. Doubles passed as arguments are
// boxed whenever the call is not inlined; these run several times per limb per frame in the limit-aware pole search
const G = new Float64Array(4);

/**
 * Limit-aware IK state for one character: a joint-limit view (limits.js view(mode)) plus each limb's current pole turn,
 * so the chosen bend direction carries over from frame to frame instead of flipping between equally good solutions.
 */
export function createLimitIK(view) {
  // tw: each limb's realised twist last frame, end (wrist / ankle) at slot, upper (shoulder / hip) at slot + 4;
  // pole: each limb's bend direction last frame (unit, 0 = none) - a requested pole nearly along the reach (whose
  // projection would flip the elbow / knee across) leans on it instead
  return { view, phi: new Float32Array(4), tw: new Float32Array(8).fill(NaN), pole: new Float32Array(12), setView(v) { this.view = v; return this; },
    reset() { this.phi.fill(0); this.tw.fill(NaN); this.pole.fill(0); return this; } };
}

/**
 * Solve one limb of `skel.limbs` (leftHand, rightHand, leftFoot, rightFoot) so its end joint reaches target (character
 * frame). fkState {W, P} must be current for the pose; it is updated for the limb's subtree.
 *   pole: preferred mid-joint direction (elbow/knee), null = keep the incoming bend direction
 *   endRot: desired world rotation (rest-relative) of the end joint, null = keep its incoming world rotation
 *   endWeight: weight of endRot separately (default = weight)
 *   limits: createLimitIK(view) (or a bare limits.js view, then without frame-to-frame memory) or null. With limits the
 *     solve stays inside them: when the requested pole would put the shoulder / hip out of its swing cone or twist range,
 *     or leave the hand / foot orientation beyond the wrist / ankle (plus forearm pronation), the pole is turned about the
 *     reach axis to the nearest bend direction that fits, starting from last frame's turn and relaxing back toward the
 *     requested pole while that still fits; if none fits, the upper joint is clamped and the elbow / knee re-aims at the
 *     target within its hinge range, so the hand or foot ends as close as the limits allow instead of in a clamped wrong
 *     pose. The wrist / ankle is clamped last (wrist twist beyond its range rolls the forearm).
 * Returns the reach ratio |T - A| / (a + b) (> 1 = target out of reach, the limb then points at it fully extended).
 */
export function solveLimb(skel, pose, fkState, limbName, target, to, weight, pole = null, po = 0, endRot = null, eo = 0, endWeight = weight, limits = null) {
  if (!(weight > 0)) {
    if (limits && limits.tw) { const s = LIMB_SLOT[limbName]; limits.tw[s] = NaN; limits.tw[s + 4] = NaN; limits.pole[s * 3] = limits.pole[s * 3 + 1] = limits.pole[s * 3 + 2] = 0; }
    return 0;
  }
  const L = skel.limbs[limbName], { W, P } = fkState, q = pose.q;
  const ui = L.upper, li = L.lower, ei = L.end, pi = PARENT_INDEX[ui];
  const A = ui * 3, Mi = li * 3;
  const ax = P[A], ay = P[A + 1], az = P[A + 2];
  let dx = target[to] - ax, dy = target[to + 1] - ay, dz = target[to + 2] - az;
  let dist = len3(dx, dy, dz);
  const a = L.a, b = L.b;
  if (dist < 1e-6) { dx = 0; dy = -1; dz = 0; dist = 1e-6; }
  S[V.dir] = dx / dist; S[V.dir + 1] = dy / dist; S[V.dir + 2] = dz / dist;
  const maxD = L.arm ? (a + b) * 0.995 : Math.min((a + b) * 0.999, L.restReach);
  const d = clamp(dist, Math.abs(a - b) + 1e-3, maxD);
  // pole: explicit, else the incoming mid joint's offset from the A->E line
  let px, py, pz;
  if (pole) { px = pole[po]; py = pole[po + 1]; pz = pole[po + 2]; }
  else { px = P[Mi] - ax; py = P[Mi + 1] - ay; pz = P[Mi + 2] - az; }
  const p0l = len3(px, py, pz) || 1;
  let k = px * S[V.dir] + py * S[V.dir + 1] + pz * S[V.dir + 2];
  px -= k * S[V.dir]; py -= k * S[V.dir + 1]; pz -= k * S[V.dir + 2];
  let pl = len3(px, py, pz);
  const mem = limits && limits.pole ? limits.pole : null, m3 = LIMB_SLOT[limbName] * 3;
  if (mem && (mem[m3] !== 0 || mem[m3 + 1] !== 0 || mem[m3 + 2] !== 0)) {
    // continuity: the weaker the requested pole's sideways part (pole near the reach axis), the more last frame's bend
    // direction (projected off the reach) decides, so the elbow / knee does not flip across as the reach passes the pole
    const wk = 1 - pl / p0l, c = 2.5 * wk * wk;
    if (c > 1e-4) {
      let qx = mem[m3], qy = mem[m3 + 1], qz = mem[m3 + 2];
      const kq = qx * S[V.dir] + qy * S[V.dir + 1] + qz * S[V.dir + 2];
      qx -= kq * S[V.dir]; qy -= kq * S[V.dir + 1]; qz -= kq * S[V.dir + 2];
      px = px / p0l + c * qx; py = py / p0l + c * qy; pz = pz / p0l + c * qz;
      pl = len3(px, py, pz);
    }
  }
  if (pl < 1e-5) {                       // pole parallel to the reach: fall back to the limb's natural bend side
    const fx = 0, fy = L.arm ? -0.3 : 0, fz = L.arm ? -1 : 1;
    k = fx * S[V.dir] + fy * S[V.dir + 1] + fz * S[V.dir + 2];
    px = fx - k * S[V.dir]; py = fy - k * S[V.dir + 1]; pz = fz - k * S[V.dir + 2]; pl = len3(px, py, pz) || 1;
  }
  S[V.p] = px / pl; S[V.p + 1] = py / pl; S[V.p + 2] = pz / pl;
  if (mem) { mem[m3] = S[V.p]; mem[m3 + 1] = S[V.p + 1]; mem[m3 + 2] = S[V.p + 2]; }
  G[0] = a; G[1] = b; G[2] = d;
  solveCore(L, P, A);
  const lv = limits && limits.view !== undefined ? limits.view : limits;
  const lim = lv && !lv.empty ? lv : null, state = lim && limits.phi ? limits.phi : null, slot = LIMB_SLOT[limbName];
  // last frame's realised wrist / ankle and shoulder / hip twists: clamps stay on the same side past the +-180 wrap
  S[V.ref] = state ? limits.tw[slot] : NaN; S[V.refU] = state ? limits.tw[slot + 4] : NaN;
  // end: requested world rotation or the incoming one (independent of the bend direction)
  if (endRot) { qslerp(S, Q.we, W, ei * 4, endRot, eo, clamp(endWeight, 0, 1)); } else qcopy(S, Q.we, W, ei * 4);
  // limit-aware bend direction: turn the pole about the reach axis until the shoulder / hip fits its cone and twist
  // range and the hand / foot orientation fits the wrist / ankle (with the forearm's pronation) - the elbow goes where
  // the hand's orientation needs it, as a person turns the elbow out to grip a collar
  if (lim && lim.has(ui)) {
    const prev = state ? state[slot] : 0;
    S[V.flag] = endRot && endWeight > 0 ? 1 : 0;   // only an explicitly oriented hand / foot steers the elbow / knee
    S[V.p0] = S[V.p]; S[V.p0 + 1] = S[V.p + 1]; S[V.p0 + 2] = S[V.p + 2];
    cross(S, V.dp, S, V.dir, S, V.p0);
    G[3] = prev; evalPole(lim, L, P, A, W, pi, ui, li, ei);
    let phi = prev;
    const ex = EXC[0];
    if (ex < FIT) {
      // fits: relax toward the requested pole (phi = 0) while the relaxed turn still fits
      if (prev !== 0) {
        const r = Math.abs(prev) <= POLE_RELAX ? 0 : prev - Math.sign(prev) * POLE_RELAX;
        G[3] = r; evalPole(lim, L, P, A, W, pi, ui, li, ei);
        if (EXC[0] < FIT) phi = r;
      }
    } else {
      // search outward from last frame's turn (toward the requested pole first) for the nearest turn that fits, then
      // bisect back to the boundary so the bend direction moves continuously as the target moves
      const toward = prev > 0 ? -1 : 1;
      let found = 0, lo = 0, hi = 0, minEx = ex, minPhi = prev;
      for (let i = 0; i < POLE_STEPS.length && !found; i++) {
        const m = POLE_STEPS[i];
        for (let k = 0; k < 2 && !found; k++) {
          const sg = k === 0 ? toward : -toward;
          G[3] = prev + m * sg; evalPole(lim, L, P, A, W, pi, ui, li, ei);
          const e = EXC[0];
          if (e < FIT) { found = sg; hi = m; } else if (e < minEx) { minEx = e; minPhi = prev + m * sg; }
        }
        if (!found) lo = m;
      }
      if (found) {
        for (let it = 0; it < 3; it++) {
          const mid = (lo + hi) / 2;
          G[3] = prev + mid * found; evalPole(lim, L, P, A, W, pi, ui, li, ei);
          if (EXC[0] < FIT) hi = mid; else lo = mid;
        }
        phi = prev + hi * found;
      } else phi = minEx < ex * 0.8 ? minPhi : prev;   // nothing fits: the closest
    }
    phi = wrapPi(phi);
    if (state) state[slot] = phi;
    G[3] = phi; rotatePole(); solveCore(L, P, A);
  }
  // world -> parent-relative
  upperLocal(W, pi);
  qmulConjA(S, Q.b, S, Q.wu, S, Q.wl);
  if (lim) {
    const O = lim.limits.out;              // check() results: [0] excess, [1] realised twist (no boxed returns)
    let ex = 0;
    if (lim.has(ui)) { O[2] = S[V.refU]; lim.check(S, Q.a, ui, 1, null, 0, 1); ex = O[0]; if (state) limits.tw[slot + 4] = O[1]; }
    if (ex > 1e-4) {
      // no bend direction fits: the upper joint stays at its limit, the lower one re-aims at the target from there
      if (pi >= 0) qmul(S, Q.wu, W, pi * 4, S, Q.a); else qcopy(S, Q.wu, S, Q.a);
      qrot(S, V.m2, S, Q.wu, L.upperDir, 0);
      qrot(S, V.lr, S, Q.wu, L.lowerDir, 0);
      for (let c = 0; c < 3; c++) S[V.l1 + c] = S[V.end + c] - (P[A + c] + S[V.m2 + c] * a);
      qfromTo(S, Q.q1, S, V.lr, S, V.l1);
      qmul(S, Q.wl, S, Q.q1, S, Q.wu);
      qmulConjA(S, Q.b, S, Q.wu, S, Q.wl);
    }
    if (lim.has(li) && lim.check(S, Q.b, li, 1) === 1 && O[0] > 1e-4) qmul(S, Q.wl, S, Q.wu, S, Q.b);
  }
  qmulConjA(S, Q.c, S, Q.wl, S, Q.we);
  if (lim && lim.has(ei)) {
    // only a requested end orientation hands its excess twist to the forearm / shin; a kept incoming one just clamps
    const O = lim.limits.out;
    O[2] = S[V.ref];
    lim.check(S, Q.c, ei, 1, endRot && endWeight > 0 && lim.has(li) ? S : null, Q.b, 1);
    if (state) limits.tw[slot] = O[1];
  }
  // blended by weight against the incoming locals
  const w = clamp(weight, 0, 1);
  if (w >= 1) { qcopy(q, ui * 4, S, Q.a); qcopy(q, li * 4, S, Q.b); qcopy(q, ei * 4, S, Q.c); }
  else {
    qslerp(q, ui * 4, q, ui * 4, S, Q.a, w);
    qslerp(q, li * 4, q, li * 4, S, Q.b, w);
    if (endRot) qslerp(q, ei * 4, q, ei * 4, S, Q.c, w);
    else { // keep the end's world rotation at any weight: recompute its local from the blended chain
      qmul(S, Q.a, W, pi * 4, q, ui * 4); qmul(S, Q.b, S, Q.a, q, li * 4); qmulConjA(q, ei * 4, S, Q.b, S, Q.we);
    }
  }
  fkFrom(skel, pose, W, P, ui);
  return dist / (a + b);
}
/** Two-bone solve (bone lengths G[0], G[1], reach G[2]) for the unit pole in S[V.p]: world rotations of the upper (Q.wu) and lower (Q.wl) bones. */
function solveCore(L, P, A) {
  const a = G[0], b = G[1], d = G[2];
  const ca = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1), sa = Math.sqrt(1 - ca * ca);
  for (let c = 0; c < 3; c++) {
    S[V.mid + c] = P[A + c] + S[V.dir + c] * a * ca + S[V.p + c] * a * sa;
    S[V.end + c] = P[A + c] + S[V.dir + c] * d;
    S[V.u1 + c] = (S[V.mid + c] - P[A + c]) / a;
    S[V.l1 + c] = S[V.end + c] - S[V.mid + c];
  }
  // upper: swing rest dir onto A->mid, then twist so the rest hinge matches the solve plane's hinge (pole x dir)
  qfromTo(S, Q.q1, L.upperDir, 0, S, V.u1);
  qrot(S, V.hr, S, Q.q1, L.hinge, 0);
  cross(S, V.h1, S, V.p, S, V.dir);
  const u1x = S[V.u1], u1y = S[V.u1 + 1], u1z = S[V.u1 + 2];
  const cx = S[V.hr + 1] * S[V.h1 + 2] - S[V.hr + 2] * S[V.h1 + 1], cy = S[V.hr + 2] * S[V.h1] - S[V.hr] * S[V.h1 + 2], cz = S[V.hr] * S[V.h1 + 1] - S[V.hr + 1] * S[V.h1];
  const tw = Math.atan2(cx * u1x + cy * u1y + cz * u1z, S[V.hr] * S[V.h1] + S[V.hr + 1] * S[V.h1 + 1] + S[V.hr + 2] * S[V.h1 + 2]);
  qaxis(S, Q.tw, u1x, u1y, u1z, tw);
  qmul(S, Q.wu, S, Q.tw, S, Q.q1);
  // lower: rotate the (upper-carried) rest lower dir onto mid->end
  qrot(S, V.lr, S, Q.wu, L.lowerDir, 0);
  qfromTo(S, Q.x, S, V.lr, S, V.l1);
  qmul(S, Q.wl, S, Q.x, S, Q.wu);
}
/** Solve with the pole turned by G[3]; the chain's limit excess goes to EXC[0]. */
function evalPole(lim, L, P, A, W, pi, ui, li, ei) {
  rotatePole(); solveCore(L, P, A);
  chainExcess(lim, W, pi, ui, li, ei, S[V.flag] > 0);
}
/** Limit excess of the solved chain (Q.wu, Q.wl, end world Q.we) into EXC[0]: shoulder/hip + elbow/knee + wrist/ankle (with hand-off). */
function chainExcess(lim, W, pi, ui, li, ei, withEnd) {
  upperLocal(W, pi);
  qmulConjA(S, Q.b, S, Q.wu, S, Q.wl);
  const O = lim.limits.out;
  O[2] = S[V.refU];
  lim.check(S, Q.a, ui, 0, null, 0, 1);
  let e = O[0];
  lim.check(S, Q.b, li, 0); e += O[0];
  if (withEnd) { qmulConjA(S, Q.c, S, Q.wl, S, Q.we); O[2] = S[V.ref]; lim.check(S, Q.c, ei, 0, lim.has(li) ? S : null, Q.b, 1); e += O[0]; }
  EXC[0] = e;
}
/** Q.a = the upper bone's parent-relative rotation for the world rotation in Q.wu. */
function upperLocal(W, pi) { if (pi >= 0) qmulConjA(S, Q.a, W, pi * 4, S, Q.wu); else qcopy(S, Q.a, S, Q.wu); }
/** S[V.p] = the original pole S[V.p0] turned by G[3] about the reach axis (V.dp = dir x p0). */
function rotatePole() {
  const c = Math.cos(G[3]), s = Math.sin(G[3]);
  for (let k = 0; k < 3; k++) S[V.p + k] = S[V.p0 + k] * c + S[V.dp + k] * s;
}
function cross(o, oo, a, ao, b, bo) {
  const x = a[ao + 1] * b[bo + 2] - a[ao + 2] * b[bo + 1], y = a[ao + 2] * b[bo] - a[ao] * b[bo + 2], z = a[ao] * b[bo + 1] - a[ao + 1] * b[bo];
  const l = len3(x, y, z) || 1; o[oo] = x / l; o[oo + 1] = y / l; o[oo + 2] = z / l;
}

/** Rotation whose +Z is z and +Y is y (orthonormalised), written to o[oo..]. Allocation-free. */
export function qFrameZY(o, oo, z, zo, y, yo) {
  let zx = z[zo], zy = z[zo + 1], zz = z[zo + 2];
  let l = len3(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l;
  let xx = y[yo + 1] * zz - y[yo + 2] * zy, xy = y[yo + 2] * zx - y[yo] * zz, xz = y[yo] * zy - y[yo + 1] * zx;
  l = len3(xx, xy, xz) || 1; xx /= l; xy /= l; xz /= l;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  // rotation matrix columns X, Y, Z -> quaternion
  const m00 = xx, m11 = yy, m22 = zz, tr = m00 + m11 + m22;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; o[oo + 3] = 0.25 * s; o[oo] = (yz - zy) / s; o[oo + 1] = (zx - xz) / s; o[oo + 2] = (xy - yx) / s; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; o[oo + 3] = (yz - zy) / s; o[oo] = 0.25 * s; o[oo + 1] = (yx + xy) / s; o[oo + 2] = (zx + xz) / s; }
  else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; o[oo + 3] = (zx - xz) / s; o[oo] = (yx + xy) / s; o[oo + 1] = 0.25 * s; o[oo + 2] = (zy + yz) / s; }
  else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; o[oo + 3] = (xy - yx) / s; o[oo] = (zx + xz) / s; o[oo + 1] = (zy + yz) / s; o[oo + 2] = 0.25 * s; }
  qnorm(o, oo);
}

/**
 * Hand rest frames of a skeleton (precomputed once): F = wrist -> middle knuckle, D = back of the hand (dorsal).
 * handRotation() turns a desired (fingers, back-of-hand) direction pair into the world rotation solveLimb's endRot wants.
 */
export function handFrames(skel) {
  const h = n => skel.rig.heads[n];
  const out = {};
  for (const side of ['left', 'right']) {
    const w = h(`${side}Hand`), mid = h(`${side}MiddleProximal`), idx = h(`${side}IndexProximal`), lit = h(`${side}LittleProximal`);
    let F = [0, -1, 0], D = [side === 'left' ? 1 : -1, 0, 0];
    if (w && mid && idx && lit) {
      F = norm(sub(mid, w));
      const R = norm(sub(idx, lit)), Rf = norm(sub(R, scale(F, dot(R, F))));
      D = norm(side === 'left' ? crossA(Rf, F) : crossA(F, Rf));
    }
    const rest = new Float32Array(4);
    qFrameZY(rest, 0, F, 0, D, 0);
    out[side] = { F: Float32Array.from(F), D: Float32Array.from(D), rest };
  }
  return out;
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crossA = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = len3(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** World (rest-relative) hand rotation that points the fingers along `fingers` with the back of the hand toward `back`. */
export function handRotation(o, oo, frames, side, fingers, fo, back, bo) {
  qFrameZY(S, Q.c, fingers, fo, back, bo);
  const r = frames[side].rest;
  // o = frame(F1, D1) * conj(frame(F0, D0))
  const x = -r[0], y = -r[1], z = -r[2], w = r[3];
  const ax = S[Q.c], ay = S[Q.c + 1], az = S[Q.c + 2], aw = S[Q.c + 3];
  o[oo] = aw * x + ax * w + ay * z - az * y;
  o[oo + 1] = aw * y - ax * z + ay * w + az * x;
  o[oo + 2] = aw * z + ax * y - ay * x + az * w;
  o[oo + 3] = aw * w - ax * x - ay * y - az * z;
}

/**
 * Turn neck + head toward a character-frame point. maxAngle clamps the total turn; 40 % goes to the neck.
 */
export function lookAt(skel, pose, fkState, target, to, weight, maxAngle = 1.1) {
  if (!(weight > 0)) return;
  const { W, P } = fkState, h = JOINT_INDEX.head, n = JOINT_INDEX.neck, uc = PARENT_INDEX[n];
  S[V.t] = 0; S[V.t + 1] = 0; S[V.t + 2] = 1;
  qrot(S, V.hr, W, h * 4, S, V.t);
  S[V.h1] = target[to] - P[h * 3]; S[V.h1 + 1] = target[to + 1] - P[h * 3 + 1]; S[V.h1 + 2] = target[to + 2] - P[h * 3 + 2];
  qfromTo(S, Q.a, S, V.hr, S, V.h1);
  const ang = qtoAxisAngle(S, Q.a, S, V.dir), turn = Math.min(ang, maxAngle) * clamp(weight, 0, 1);
  // neck share (world pre-rotation), then the head finishes the turn
  qaxis(S, Q.b, S[V.dir], S[V.dir + 1], S[V.dir + 2], turn * 0.4);
  qmul(S, Q.wu, S, Q.b, W, n * 4);
  qmulConjA(pose.q, n * 4, W, uc * 4, S, Q.wu);
  qaxis(S, Q.b, S[V.dir], S[V.dir + 1], S[V.dir + 2], turn);
  qmul(S, Q.wl, S, Q.b, W, h * 4);
  qmulConjA(pose.q, h * 4, S, Q.wu, S, Q.wl);
  fkFrom(skel, pose, W, P, n);
}

/**
 * Finger grip table: per side, the full-curl local rotation of every finger joint (rotation of the rest segment toward
 * the palm). applyGrip() slerps identity -> table by curl. Precompute once per skeleton.
 */
export function gripTable(skel, frames = handFrames(skel)) {
  const t = new Float32Array(JOINT_COUNT * 4), mask = new Uint8Array(JOINT_COUNT);
  for (let i = 0; i < JOINT_COUNT; i++) qident(t, i * 4);
  const CURL = { Proximal: 1.35, Intermediate: 1.45, Distal: 0.95, Metacarpal: 0.35 };
  for (const side of ['left', 'right']) {
    const D = frames[side].D;
    for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Little']) for (const seg of ['Metacarpal', 'Proximal', 'Intermediate', 'Distal']) {
      const name = `${side}${f}${seg}`, i = JOINT_INDEX[name];
      if (i === undefined) continue;
      const dir = skel.rig.dir[name] || [...frames[side].F];
      // flex toward the palm (-D): axis = dir x (-D); the thumb closes across the palm with less travel
      const ax = norm(crossA(dir, [-D[0], -D[1], -D[2]]));
      const amt = (CURL[seg] ?? 1) * (f === 'Thumb' ? 0.45 : 1);
      qaxis(t, i * 4, ax[0], ax[1], ax[2], amt);
      mask[i] = side === 'left' ? 1 : 2;
    }
  }
  return { table: t, mask };
}
const ID4 = new Float32Array([0, 0, 0, 1]);
/** Curl fingers of one side ('left' | 'right') toward a fist: curl 0..1, weight blends from the incoming fingers. */
export function applyGrip(pose, grip, side, curl, weight = 1) {
  if (!(weight > 0)) return;
  const want = side === 'left' ? 1 : 2;
  for (let i = 0; i < JOINT_COUNT; i++) {
    if (grip.mask[i] !== want) continue;
    qslerp(S, Q.a, ID4, 0, grip.table, i * 4, clamp(curl, 0, 1));
    qslerp(pose.q, i * 4, pose.q, i * 4, S, Q.a, clamp(weight, 0, 1));
  }
}

/**
 * Ground-following feet: heights[0..1] = ground height under the left/right ankle relative to the ground the pose was
 * authored on (character frame). Lowers the pelvis to the lower foot when needed, then lifts each foot by IK while keeping
 * its world orientation. Use for curbs and slopes during locomotion and planted action phases.
 */
const footT = new Float32Array(3);
export function groundFeet(skel, pose, fkState, heights, weight = 1, maxStep = 0.45) {
  if (!(weight > 0)) return;
  const hl = clamp(heights[0], -maxStep, maxStep), hr = clamp(heights[1], -maxStep, maxStep);
  const drop = Math.min(hl, hr, 0) * weight;
  if (drop !== 0) { pose.root[1] += drop; fkFrom(skel, pose, fkState.W, fkState.P, 0); }
  liftFoot(skel, pose, fkState, 'leftFoot', hl * weight - drop);
  liftFoot(skel, pose, fkState, 'rightFoot', hr * weight - drop);
}
function liftFoot(skel, pose, fkState, name, dy) {
  if (Math.abs(dy) < 1e-5) return;
  const e = skel.limbs[name].end * 3, P = fkState.P;
  footT[0] = P[e]; footT[1] = P[e + 1] + dy; footT[2] = P[e + 2];
  solveLimb(skel, pose, fkState, name, footT, 0, 1);
}
