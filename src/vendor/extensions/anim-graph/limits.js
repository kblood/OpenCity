// GameSystems anim-graph extension: skeleton joint limits. Resolves the humanoid extension's anatomical profile
// (humanoid/joint_limits.js) against one body's rest geometry and clamps flat poses with it, allocation-free.
//
// A joint's local rotation q (pose.q: parent-relative, character frame at rest) is checked in two parts:
//   swing  the bone's direction d = q * T (T = rest bone direction) measured from the reference direction R as the
//          angle pair (a, b) = (toward F, toward S) of the log map around R. A cone clamps (a, b) to a per-quadrant ellipse
//          (radii flex max / extension, side + / side -); a hinge clamps them independently, so knees and elbows bend
//          one way only and barely sideways. The correction is the minimal arc from d to the clamped direction.
//   twist  swing-twist about R of q * B^-1 (B = the minimal arc T -> R, identity when R = T): measured in the cone
//          centre's frame, so the decomposition's singularity sits at -R (through the torso for a shoulder) instead of
//          at -T (an A-pose arm's would be up and across the head, where a roof grab goes). Clamped to [tMin, tMax] by a
//          rotation about T applied on the joint's own side (q * twist(T)), which is the same twist about R moved to rest.
//          Wrists (twistToParent) first hand their excess twist to the forearm's free twist range (the hand's world
//          rotation is kept), as a forearm pronates when the hand turns.
// Limits apply per quality tier mode (all / limbs / hinges / off, humanoid LIMIT_MODES): createJointLimits(skel).view(mode)
// returns a cached view with apply(pose) (the post-IK clamp pass), clamp / excess on any quaternion (the IK solvers use
// them to pick bend directions and to keep solved chains inside the limits) and decompose() for tests and debug views.
import { JOINT_COUNT, JOINT_NAMES, PARENT_INDEX } from './skeleton.js';
import { JOINT_LIMIT_PROFILE, LIMIT_MODES, limitFor, mergeLimitProfile } from '../humanoid/joint_limits.js';
import { len3, qfromTo } from './math.js';
import { handFrames } from './ik.js';

const DEG = Math.PI / 180;
export const LIMIT_KIND = Object.freeze({ none: 0, cone: 1, hinge: 2 });
const GROUP_NAMES = ['spine', 'neck', 'clavicle', 'shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle'];
const EPS = 1e-6, TAU = Math.PI * 2;

/** Twist angle (-pi, pi] of q about the unit axis (ax, ay, az) (swing-twist decomposition, q = swing * twist). */
export function twistAngle(q, qo, ax, ay, az) {
  let a = 2 * Math.atan2(q[qo] * ax + q[qo + 1] * ay + q[qo + 2] * az, q[qo + 3]);
  if (a > Math.PI) a -= 2 * Math.PI; else if (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}

/**
 * Swing-twist split of q about the unit axis: swing (o, oo) and twist (t, to) with q = swing * twist. Returns the twist angle.
 */
export function swingTwist(q, qo, axis, ao, o, oo, t, to) {
  const ax = axis[ao], ay = axis[ao + 1], az = axis[ao + 2];
  const p = q[qo] * ax + q[qo + 1] * ay + q[qo + 2] * az;
  let tx = ax * p, ty = ay * p, tz = az * p, tw = q[qo + 3];
  const l = Math.sqrt(tx * tx + ty * ty + tz * tz + tw * tw);
  if (l < 1e-9) { tx = 0; ty = 0; tz = 0; tw = 1; } else { tx /= l; ty /= l; tz /= l; tw /= l; }
  t[to] = tx; t[to + 1] = ty; t[to + 2] = tz; t[to + 3] = tw;
  // swing = q * conj(twist)
  const x = q[qo], y = q[qo + 1], z = q[qo + 2], w = q[qo + 3], bx = -tx, by = -ty, bz = -tz, bw = tw;
  o[oo] = w * bx + x * bw + y * bz - z * by;
  o[oo + 1] = w * by - x * bz + y * bw + z * bx;
  o[oo + 2] = w * bz + x * by - y * bx + z * bw;
  o[oo + 3] = w * bw - x * bx - y * by - z * bz;
  return twistAngle(q, qo, ax, ay, az);
}

const vnorm = v => { const l = len3(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const orthoTo = (v, n) => { const k = vdot(v, n); return [v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2]]; };
function perpendicular(v, n) {
  let p = orthoTo(v, n);
  if (len3(p[0], p[1], p[2]) < 1e-4) p = orthoTo(Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1], n);
  return vnorm(p);
}

/**
 * Resolve the joint-limit profile for one skeleton (createSkeleton(prepareRig(heads))). opts: profile (default humanoid
 * JOINT_LIMIT_PROFILE), overrides ({ joint: partial entry | null }, merged over the profile: per-rig tweaks), scale
 * (multiplies every range, e.g. 1.15 for a loose cartoon rig).
 */
export function createJointLimits(skel, { profile = JOINT_LIMIT_PROFILE, overrides = null, scale = 1 } = {}) {
  const prof = overrides ? mergeLimitProfile(profile, overrides) : profile;
  const rig = skel.rig, J = JOINT_COUNT;
  const kind = new Uint8Array(J), group = new Int8Array(J).fill(-1), toParent = new Uint8Array(J);
  const T = new Float32Array(J * 3), R = new Float32Array(J * 3), F = new Float32Array(J * 3), Sd = new Float32Array(J * 3);
  const lim = new Float32Array(J * 6), B = new Float32Array(J * 4);
  // fast-path bounds: cos of the swing radius inside every quadrant's limit, tan of half the twist inside both twist limits
  const cosIn = new Float32Array(J).fill(2), tanIn = new Float32Array(J);
  const HP = new Float32Array(J * 3), EL = new Float32Array(J);   // hinges: rest bone off the hinge axis, its elevation
  let frames = null;
  const handDir = (side, what) => {
    frames ||= handFrames(skel);
    const f = frames[side];
    if (what === 'palm') return [-f.D[0], -f.D[1], -f.D[2]];
    // radial (thumb side): handFrames builds D = radial x F (left) / F x radial (right), so radial = F x D / D x F
    return vnorm(side === 'left' ? vcross(f.F, f.D) : vcross(f.D, f.F));
  };
  for (let j = 0; j < J; j++) {
    const name = JOINT_NAMES[j], e = limitFor(name, prof);
    if (!e || !e.type) continue;
    const side = name.startsWith('left') ? 'left' : name.startsWith('right') ? 'right' : null;
    const t = vnorm(rig.dir?.[name] || [0, 1, 0]);
    let r, f, s;
    if (e.type === 'hinge') {
      // hinge: flexion is the turn about the hinge axis h (the bone sweeps a cone about h when it is not quite
      // perpendicular to it, as a knee with an inward-angled shin does); side is the bone's elevation off that cone.
      // F = the in-plane direction the rest bone turns toward (h x tp), S = h, HP = the rest bone projected off h.
      const h = vnorm(e.hinge === 'rig' || !e.hinge ? (rig.axes?.[name] || [1, 0, 0]) : e.hinge);
      const tp = perpendicular(t, h);
      r = t; f = vnorm(vcross(h, tp)); s = h;
      HP.set(tp, j * 3); EL[j] = Math.asin(Math.max(-1, Math.min(1, vdot(t, h))));
    } else {
      r = e.ref === 'rest' || !e.ref ? t : vnorm(e.ref);
      const fd = typeof e.flexDir === 'string' ? handDir(side, e.flexDir) : e.flexDir || [0, 0, 1];
      f = perpendicular(fd, r);
      const sd = typeof e.sideDir === 'string' ? handDir(side, e.sideDir) : e.sideDir || vcross(r, f);
      s = perpendicular(orthoTo(sd, f), r);
    }
    kind[j] = e.type === 'hinge' ? LIMIT_KIND.hinge : LIMIT_KIND.cone;
    group[j] = GROUP_NAMES.indexOf(e.group);
    toParent[j] = e.twistToParent ? 1 : 0;
    T.set(t, j * 3); R.set(r, j * 3); F.set(f, j * 3); Sd.set(s, j * 3);
    qfromTo(B, j * 4, T, j * 3, R, j * 3);
    const rest = e.type === 'hinge' ? (rig.restBend?.[name] ?? 0) : 0;
    const k = j * 6, sc = scale * DEG;
    lim[k] = e.flex[0] * sc - rest; lim[k + 1] = e.flex[1] * sc - rest;
    lim[k + 2] = e.side[0] * sc; lim[k + 3] = e.side[1] * sc;
    lim[k + 4] = e.twist[0] * sc; lim[k + 5] = e.twist[1] * sc;
    const inner = (lo, hi) => (lo < 0 && hi > 0 ? Math.min(-lo, hi) : 0);
    const rIn = Math.min(inner(lim[k], lim[k + 1]), inner(lim[k + 2], lim[k + 3])) * 0.98;
    cosIn[j] = rIn > 0 ? Math.cos(rIn) : 2;
    tanIn[j] = Math.tan(inner(lim[k + 4], lim[k + 5]) * 0.49);
  }

  const sw = new Float32Array(4);           // scratch (single-threaded)
  // results of the last limitQ: [0] excess angle (rad), [1] realised twist (rad). Numbers go through this array instead
  // of return values, so hot callers never box a double at a call boundary (allocation-free per frame)
  // [2] is an input: the twist reference of a check() called with useRef = 1
  const OUT = new Float64Array(3);
  /**
   * Check / clamp one joint rotation (arr[off..off+3], joint j). apply = false only measures. parentArr/parentOff: the
   * parent's rotation for twist hand-off (wrists); twistRef: last frame's realised twist (continuity past the wrap).
   * Writes the excess angle (rad: swing + twist beyond the limits) to OUT[0], the realised twist to OUT[1]; returns 1 when
   * the rotation was outside, else 0.
   */
  function limitQ(arr, off, j, apply, parentArr = null, parentOff = 0, twistRef = NaN) {
    OUT[2] = twistRef;
    return limitCore(arr, off, j, apply, parentArr, parentOff);
  }
  /** limitQ with the twist reference in OUT[2] (NaN = none): only Smi / object arguments, so nothing is boxed. */
  function limitCore(arr, off, j, apply, parentArr, parentOff) {
    const twistRef = OUT[2];
    const kd = kind[j];
    OUT[0] = 0;
    if (!kd) return 0;
    const j3 = j * 3, j6 = j * 6;
    const tx = T[j3], ty = T[j3 + 1], tz = T[j3 + 2];
    // d = q * T
    let x = arr[off], y = arr[off + 1], z = arr[off + 2], w = arr[off + 3];
    let cx = y * tz - z * ty, cy = z * tx - x * tz, cz = x * ty - y * tx;
    const dx = tx + 2 * (w * cx + y * cz - z * cy), dy = ty + 2 * (w * cy + z * cx - x * cz), dz = tz + 2 * (w * cz + x * cy - y * cx);
    const rx = R[j3], ry = R[j3 + 1], rz = R[j3 + 2], c = dx * rx + dy * ry + dz * rz;
    // fast path: well inside the swing limits and the twist range (and no unwrap against the reference) = nothing to do
    if (c > cosIn[j]) {
      twistQuat(arr, off, j);
      const s = sw[0] * rx + sw[1] * ry + sw[2] * rz, sww = sw[3];
      if ((s < 0 ? -s : s) < tanIn[j] * (sww < 0 ? -sww : sww)) {
        let t0 = 2 * Math.atan2(s, sww);
        if (t0 > Math.PI) t0 -= TAU; else if (t0 <= -Math.PI) t0 += TAU;
        if (!(twistRef === twistRef) || Math.abs(twistRef - t0) < Math.PI) { OUT[1] = t0; return 0; }
      }
    }
    const fx = F[j3], fy = F[j3 + 1], fz = F[j3 + 2], sx = Sd[j3], sy = Sd[j3 + 1], sz = Sd[j3 + 2];
    SA[0] = dx; SA[1] = dy; SA[2] = dz; SA[3] = c;
    swingOf(j);
    const a = SA[0], b = SA[1];
    let a2 = a, b2 = b;
    if (kd === LIMIT_KIND.cone) {
      const la = a >= 0 ? lim[j6 + 1] : -lim[j6], lb = b >= 0 ? lim[j6 + 3] : -lim[j6 + 2];
      const ea = a / (la > 1e-4 ? la : 1e-4), eb = b / (lb > 1e-4 ? lb : 1e-4), e = ea * ea + eb * eb;
      if (e > 1) { const k = 1 / Math.sqrt(e); a2 = a * k; b2 = b * k; }
    } else {
      a2 = a < lim[j6] ? lim[j6] : a > lim[j6 + 1] ? lim[j6 + 1] : a;
      b2 = b < lim[j6 + 2] ? lim[j6 + 2] : b > lim[j6 + 3] ? lim[j6 + 3] : b;
    }
    let excess = Math.sqrt((a2 - a) * (a2 - a) + (b2 - b) * (b2 - b));
    if (excess > EPS && apply) {
      let ex, ey, ez;
      if (kd === LIMIT_KIND.cone) {
        const th2 = Math.sqrt(a2 * a2 + b2 * b2), cs = Math.cos(th2), sn = th2 > 1e-9 ? Math.sin(th2) / th2 : 1;
        ex = rx * cs + (fx * a2 + sx * b2) * sn; ey = ry * cs + (fy * a2 + sy * b2) * sn; ez = rz * cs + (fz * a2 + sz * b2) * sn;
      } else {
        // turn the rest bone a2 about the hinge (in its plane), then lift it off the plane to the clamped elevation
        const be = EL[j] + b2, cb = Math.cos(be), sb = Math.sin(be), ca = Math.cos(a2), sa = Math.sin(a2);
        ex = cb * (HP[j3] * ca + fx * sa) + sb * sx; ey = cb * (HP[j3 + 1] * ca + fy * sa) + sb * sy; ez = cb * (HP[j3 + 2] * ca + fz * sa) + sb * sz;
      }
      // qc = minimal arc d -> e (both unit); q = qc * q
      const dd = dx * ex + dy * ey + dz * ez;
      let qx = dy * ez - dz * ey, qy = dz * ex - dx * ez, qz = dx * ey - dy * ex, qw = 1 + dd;
      if (qw < 1e-6) { // opposite: rotate pi about F (perpendicular to R, near-perpendicular to d)
        qx = fx; qy = fy; qz = fz; qw = 0;
      }
      const ql = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw); qx /= ql; qy /= ql; qz /= ql; qw /= ql;
      const nx = qw * x + qx * w + qy * z - qz * y, ny = qw * y - qx * z + qy * w + qz * x;
      const nz = qw * z + qx * y - qy * x + qz * w, nw = qw * w - qx * x - qy * y - qz * z;
      arr[off] = nx; arr[off + 1] = ny; arr[off + 2] = nz; arr[off + 3] = nw;
      x = nx; y = ny; z = nz; w = nw;
    }
    // twist about R of q * B^-1 (applied about T)
    twistSet(arr, off, j);
    let tw = TV[0];
    const lo = lim[j6 + 4], hi = lim[j6 + 5];
    // a twist far outside the range is ambiguous (+170 and -190 are the same rotation): with a reference (last frame's
    // unwrapped twist) take the turn nearest it, so a hand turning past the wrap stays clamped on the same side
    if (twistRef === twistRef) { tw += TAU * Math.round((twistRef - tw) / TAU); }
    const tw0 = tw;
    if ((tw < lo || tw > hi) && toParent[j] && parentArr) {
      // hand the excess to the parent (forearm) within its own twist range; the hand's world rotation is kept
      const p = PARENT_INDEX[j], p3 = p * 3, p6 = p * 6;
      if (kind[p]) {
        const e = tw < lo ? tw - lo : tw - hi;
        const ptx = T[p3], pty = T[p3 + 1], ptz = T[p3 + 2];
        twistSet(parentArr, parentOff, p);
        const ptw = TV[0];
        let give = e > 0 ? Math.min(e, Math.max(0, lim[p6 + 5] - ptw)) : Math.max(e, Math.min(0, lim[p6 + 4] - ptw));
        if (give !== 0) {
          if (apply) {
            const hs = Math.sin(give / 2), hc = Math.cos(give / 2);
            // parent = parent * tw(T_p, give)
            MQ[0] = ptx * hs; MQ[1] = pty * hs; MQ[2] = ptz * hs; MQ[3] = hc;
            mulRight(parentArr, parentOff);
            // child = tw(T_p, -give) * child
            MQ[0] = -MQ[0]; MQ[1] = -MQ[1]; MQ[2] = -MQ[2];
            mulLeft(arr, off);
            const want = tw - give;
            twistSet(arr, off, j);
            tw = TV[0];
            tw += TAU * Math.round((want - tw) / TAU);
          } else tw -= give;
        }
      }
    }
    const tw2 = tw < lo ? lo : tw > hi ? hi : tw;
    OUT[1] = tw0 - (tw - tw2);                // the twist actually realised (hand-off included): the next frame's reference
    if (tw2 !== tw) {
      excess += Math.abs(tw2 - tw);
      if (apply) { const h = (tw2 - tw) / 2, hs = Math.sin(h); MQ[0] = tx * hs; MQ[1] = ty * hs; MQ[2] = tz * hs; MQ[3] = Math.cos(h); mulRight(arr, off); }
    }
    OUT[0] = excess;
    return excess > EPS ? 1 : 0;
  }

  // swing in/out: SA[0..3] = bone direction d and c = d . R in, SA[0] flex, SA[1] side out (doubles passed as call
  // arguments are boxed when the call is not inlined, so the hot path hands them over in a typed array)
  const SA = new Float64Array(4);
  /** Swing angles (SA[0] flex, SA[1] side) of the bone direction d = SA[0..2] for joint j (SA[3] = d . R). */
  function swingOf(j) {
    const j3 = j * 3, dx = SA[0], dy = SA[1], dz = SA[2], c = SA[3];
    if (kind[j] === LIMIT_KIND.hinge) {
      // flex: turn about the hinge axis from the rest bone (in the plane off the axis); side: elevation change off it
      const u = dx * HP[j3] + dy * HP[j3 + 1] + dz * HP[j3 + 2], v = dx * F[j3] + dy * F[j3 + 1] + dz * F[j3 + 2];
      const dh = dx * Sd[j3] + dy * Sd[j3 + 1] + dz * Sd[j3 + 2];
      SA[0] = Math.atan2(v, u); SA[1] = Math.asin(dh > 1 ? 1 : dh < -1 ? -1 : dh) - EL[j];
      return;
    }
    const u = dx * F[j3] + dy * F[j3 + 1] + dz * F[j3 + 2], v = dx * Sd[j3] + dy * Sd[j3 + 1] + dz * Sd[j3 + 2];
    const rr = Math.sqrt(u * u + v * v), th = Math.atan2(rr, c);
    SA[0] = rr > 1e-9 ? th * u / rr : 0; SA[1] = rr > 1e-9 ? th * v / rr : 0;
  }
  /** (flex, side, twist) of a rotation for joint j into out[0..2] (rad; flex/side relative to the joint's reference). */
  function decompose(arr, off, j, out) {
    const j3 = j * 3, tx = T[j3], ty = T[j3 + 1], tz = T[j3 + 2];
    const x = arr[off], y = arr[off + 1], z = arr[off + 2], w = arr[off + 3];
    const cx = y * tz - z * ty, cy = z * tx - x * tz, cz = x * ty - y * tx;
    const dx = tx + 2 * (w * cx + y * cz - z * cy), dy = ty + 2 * (w * cy + z * cx - x * cz), dz = tz + 2 * (w * cz + x * cy - y * cx);
    SA[0] = dx; SA[1] = dy; SA[2] = dz; SA[3] = dx * R[j3] + dy * R[j3 + 1] + dz * R[j3 + 2];
    swingOf(j);
    out[0] = SA[0]; out[1] = SA[1];
    out[2] = twistOf(arr, off, j);
    return out;
  }
  // hot paths read twist through TV (a returned double would be boxed when the call is not inlined)
  const TV = new Float64Array(1);
  /** TV[0] = twist (-pi, pi] of a rotation for joint j: about R, of q * conj(B). */
  function twistSet(arr, off, j) {
    twistQuat(arr, off, j);
    const j3 = j * 3;
    let a = 2 * Math.atan2(sw[0] * R[j3] + sw[1] * R[j3 + 1] + sw[2] * R[j3 + 2], sw[3]);
    if (a > Math.PI) a -= TAU; else if (a <= -Math.PI) a += TAU;
    TV[0] = a;
  }
  /** Twist of a rotation for joint j: about R, of q * conj(B). */
  function twistOf(arr, off, j) { twistSet(arr, off, j); return TV[0]; }
  /** sw = q * conj(B): the rotation whose twist about R is the joint's twist. */
  function twistQuat(arr, off, j) {
    const b = j * 4;
    const x = arr[off], y = arr[off + 1], z = arr[off + 2], w = arr[off + 3];
    const bx = -B[b], by = -B[b + 1], bz = -B[b + 2], bw = B[b + 3];
    sw[0] = w * bx + x * bw + y * bz - z * by;
    sw[1] = w * by - x * bz + y * bw + z * bx;
    sw[2] = w * bz + x * by - y * bx + z * bw;
    sw[3] = w * bw - x * bx - y * by - z * bz;
  }

  const views = {};
  function view(mode = 'all') {
    if (mode === true) mode = 'all';
    if (!mode) mode = 'off';
    if (views[mode]) return views[mode];
    const groups = LIMIT_MODES[mode];
    if (!groups) throw new Error(`anim-graph limits: unknown mode ${mode}`);
    const mask = new Uint8Array(J), idx = [];
    for (let j = 0; j < J; j++) if (kind[j] && groups.includes(GROUP_NAMES[group[j]])) { mask[j] = 1; idx.push(j); }
    const list = Int16Array.from(idx);
    const v = {
      mode, mask, list, limits,
      get empty() { return list.length === 0; },
      has: j => mask[j] === 1,
      /** Excess angle (rad) of a rotation for joint j, without changing it. */
      excess: (arr, off, j, parentArr = null, parentOff = 0, twistRef = NaN) => (mask[j] ? (limitQ(arr, off, j, false, parentArr, parentOff, twistRef), OUT[0]) : 0),
      /**
       * Clamp a rotation for joint j in place (parentArr/off: the parent's rotation for a wrist's twist hand-off; twistRef:
       * last frame's realised twist, for continuity past the wrap - limits.lastTwist holds this call's realised twist).
       * Returns the excess before clamping (rad).
       */
      clamp: (arr, off, j, parentArr = null, parentOff = 0, twistRef = NaN) => (mask[j] ? (limitQ(arr, off, j, true, parentArr, parentOff, twistRef), OUT[0]) : 0),
      /**
       * Allocation-free check / clamp (apply 0/1): returns 1 when outside; excess and realised twist in limits.out[0..1].
       * useRef 1: the twist reference (last frame's realised twist) is limits.out[2], set by the caller just before.
       */
      check: (arr, off, j, apply, parentArr = null, parentOff = 0, useRef = 0) => {
        if (!mask[j]) { OUT[0] = 0; OUT[1] = NaN; return 0; }
        if (useRef !== 1) OUT[2] = NaN;
        return limitCore(arr, off, j, apply === 1 || apply === true, parentArr, parentOff);
      },
      /** Summed excess (rad) the last apply() found. */
      excessSum: 0,
      /**
       * Clamp every limited joint of a pose (parents first). report: optional Float32Array(JOINT_COUNT) receiving each
       * joint's excess before clamping (rad). measureOnly: report without changing the pose. Returns how many joints were
       * outside their limits; the summed excess is in view.excessSum.
       */
      apply(pose, report = null, measureOnly = false) {
        const q = pose.q;
        let sum = 0, n = 0;
        if (report) report.fill(0);
        for (let i = 0; i < list.length; i++) {
          const j = list[i], p = PARENT_INDEX[j];
          OUT[2] = NaN;
          n += limitCore(q, j * 4, j, !measureOnly, p >= 0 && mask[p] ? q : null, p * 4);
          if (report) report[j] = OUT[0];
          sum += OUT[0];
        }
        v.excessSum = sum;
        return n;
      },
    };
    views[mode] = v;
    return v;
  }
  const limits = { kind, group, T, R, F, S: Sd, B, lim, toParent, view, decompose, limitQ, twistOf, groupNames: GROUP_NAMES, out: OUT,
    /** Realised twist (rad) of the last check / clamp. */
    get lastTwist() { return OUT[1]; } };
  return limits;
}

/** The skeleton's default limits (created once and cached on the skeleton). */
export function limitsFor(skel) {
  if (!skel._limits) Object.defineProperty(skel, '_limits', { value: createJointLimits(skel), enumerable: false });
  return skel._limits;
}

const MQ = new Float64Array(4);                   // the quaternion b of mulRight / mulLeft (no boxed double arguments)
function mulRight(a, o) {                         // a = a * MQ
  const bx = MQ[0], by = MQ[1], bz = MQ[2], bw = MQ[3];
  const ax = a[o], ay = a[o + 1], az = a[o + 2], aw = a[o + 3];
  a[o] = aw * bx + ax * bw + ay * bz - az * by;
  a[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  a[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  a[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
function mulLeft(a, o) {                          // a = MQ * a
  const bx = MQ[0], by = MQ[1], bz = MQ[2], bw = MQ[3];
  const ax = a[o], ay = a[o + 1], az = a[o + 2], aw = a[o + 3];
  a[o] = bw * ax + bx * aw + by * az - bz * ay;
  a[o + 1] = bw * ay - bx * az + by * aw + bz * ax;
  a[o + 2] = bw * az + bx * ay - by * ax + bz * aw;
  a[o + 3] = bw * aw - bx * ax - by * ay - bz * az;
}
export { DEG as LIMIT_DEG };
