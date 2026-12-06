// GameSystems anim-graph extension: keyed action authoring. An action is written as a few body keys in action space
// (pelvis position, facing, torso/head angles, wrist and ankle positions, finger curl) rather than joint rotations; the
// baker interpolates the channels (monotone cubic, so planted feet never drift between equal keys) and poses each frame
// with the same two-bone IK the runtime uses. The result is body-adaptive: a short or tall body bakes the same clip with
// its own limb lengths, feet land where the keys say and hands reach the authored contacts.
//
// key = { t,
//   pelvis: [x, y, z]  hips joint position          yaw: facing (rad, 0 = +Z of action space)     ground: root height
//   hip: [pitch, roll] pelvis tilt (+pitch = forward) spine: [pitch, yaw, roll] spread over spine/chest/upperChest
//   head: [pitch, yaw] neck + head                     shrug: [left, right] shoulder lift (rad)
//   lh / rh: wrist position   lhPole / rhPole: elbow direction (character frame)   lhRot / rhRot: [fingersDir, backDir]
//   lf / rf: ankle position   lfPole / rfPole: knee direction (character frame)    lfPitch / rfPitch, lfYaw / rfYaw: foot
//   gripL / gripR: finger curl 0..1 }
// Channels omitted on a key carry over from the previous key (keys are filled forward), so a key only lists what
// changes. Positions/directions are action space (vehicle clips: car local, driver door at -X).
import { createPose, identityPose } from './pose.js';
import { createFK, fk, fkFrom, JOINT_INDEX as JI } from './skeleton.js';
import { solveLimb, applyGrip, gripTable, handFrames, handRotation, createLimitIK } from './ik.js';
import { bakeClip } from './clip.js';
import { qeuler, qrotInv, qyaw, qident, qcopy, qslerp, smooth01 } from './math.js';
import { limitsFor } from './limits.js';

const VEC = ['pelvis', 'lh', 'rh', 'lf', 'rf', 'lhPole', 'rhPole', 'lfPole', 'rfPole', 'hip', 'spine', 'head', 'shrug'];
const ROT = ['lhRot', 'rhRot'];
const SCALAR = ['yaw', 'ground', 'lfPitch', 'rfPitch', 'lfYaw', 'rfYaw', 'gripL', 'gripR'];
const DEFAULTS = {
  yaw: 0, ground: 0, lfPitch: 0, rfPitch: 0, lfYaw: 0, rfYaw: 0, gripL: 0.15, gripR: 0.15,
  hip: [0, 0], spine: [0, 0, 0], head: [0, 0], shrug: [0, 0],
  lhPole: [0.55, -0.35, -0.75], rhPole: [-0.55, -0.35, -0.75], lfPole: [0.05, 0, 1], rfPole: [-0.05, 0, 1],
};

/** Fill every key with every channel (forward fill, then DEFAULTS). Returns new keys. */
export function fillKeys(keys) {
  const out = [], cur = { ...DEFAULTS };
  for (const k of [...keys].sort((a, b) => a.t - b.t)) {
    for (const [c, v] of Object.entries(k)) if (c !== 't') cur[c] = v;
    out.push({ ...cur, t: k.t });
  }
  for (const c of ['pelvis', 'lh', 'rh', 'lf', 'rf']) if (!out[0][c]) throw new Error(`keyed: first key needs ${c}`);
  return out;
}

/** Monotone cubic (Fritsch-Carlson) sampler over keys of one scalar component. */
function monotone(ts, vs) {
  const n = ts.length, m = new Float64Array(n), d = new Float64Array(Math.max(1, n - 1));
  for (let i = 0; i < n - 1; i++) d[i] = (vs[i + 1] - vs[i]) / Math.max(1e-9, ts[i + 1] - ts[i]);
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) { m[i] = 0; continue; }
    const w1 = 2 * (ts[i + 1] - ts[i]) + (ts[i] - ts[i - 1]), w2 = (ts[i + 1] - ts[i]) + 2 * (ts[i] - ts[i - 1]);
    m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
  }
  return t => {
    if (t <= ts[0]) return vs[0];
    if (t >= ts[n - 1]) return vs[n - 1];
    let i = 0;
    while (i < n - 2 && t > ts[i + 1]) i++;
    const h = ts[i + 1] - ts[i], x = (t - ts[i]) / h, x2 = x * x, x3 = x2 * x;
    return (2 * x3 - 3 * x2 + 1) * vs[i] + (x3 - 2 * x2 + x) * h * m[i] + (-2 * x3 + 3 * x2) * vs[i + 1] + (x3 - x2) * h * m[i + 1];
  };
}

/** Channel samplers for filled keys: ch(name, t) -> number | number[] */
export function keySampler(keys) {
  const F = fillKeys(keys), ts = F.map(k => k.t), S = {};
  // unwrap yaw so interpolation takes the short way between keys
  const yaws = []; let prev = F[0].yaw;
  for (const k of F) { let y = k.yaw; while (y - prev > Math.PI) y -= 2 * Math.PI; while (y - prev < -Math.PI) y += 2 * Math.PI; yaws.push(y); prev = y; }
  for (const c of SCALAR) S[c] = c === 'yaw' ? monotone(ts, yaws) : monotone(ts, F.map(k => k[c]));
  for (const c of VEC) { const n = F[0][c].length, f = []; for (let i = 0; i < n; i++) f.push(monotone(ts, F.map(k => k[c][i]))); S[c] = t => f.map(g => g(t)); }
  for (const c of ROT) {
    if (!F.some(k => k[c])) continue;
    // keys without a hand orientation borrow the nearest keyed one (so the directions interpolate sanely) and the
    // orientation fades in / out by weight (poseFromChannels slerps from the relaxed hand), instead of snapping
    const filled = F.map(k => k[c]);
    for (let i = 1; i < filled.length; i++) if (!filled[i]) filled[i] = filled[i - 1];
    for (let i = filled.length - 2; i >= 0; i--) if (!filled[i]) filled[i] = filled[i + 1];
    const parts = [0, 1].map(p => [0, 1, 2].map(i => monotone(ts, filled.map(r => r[p][i]))));
    const has = monotone(ts, F.map(k => (k[c] ? 1 : 0)));
    S[c] = t => { const w = has(t); return w > 1e-3 ? { dirs: parts.map(g => g.map(h => h(t))), w: Math.min(1, w) } : null; };
  }
  return { keys: F, ch: (c, t) => S[c]?.(t), duration: ts[ts.length - 1] };
}

/**
 * Pose one frame from channel values into `pose` and return the root motion [x, y, z, yaw]. ctx: from keyedContext(skel).
 */
export function poseFromChannels(ctx, v, pose) {
  const { skel, fkState, grip, frames } = ctx, s = ctx.scratch;
  identityPose(pose);
  const yaw = v.yaw;
  const root = [v.pelvis[0], v.ground, v.pelvis[2], yaw];
  qyaw(s.yawQ, 0, yaw);
  // pelvis offset in the character frame
  s.a[0] = v.pelvis[0] - root[0]; s.a[1] = v.pelvis[1] - root[1]; s.a[2] = v.pelvis[2] - root[2];
  qrotInv(s.b, 0, s.yawQ, 0, s.a, 0);
  const H = skel.heads, hi = JI.hips * 3;
  pose.root[0] = s.b[0] - H[hi]; pose.root[1] = s.b[1] - H[hi + 1]; pose.root[2] = s.b[2] - H[hi + 2];
  qeuler(pose.q, JI.hips * 4, v.hip[0], 0, v.hip[1]);
  const [sp, sy, sr] = v.spine;
  qeuler(pose.q, JI.spine * 4, sp * 0.35, sy * 0.3, sr * 0.35);
  qeuler(pose.q, JI.chest * 4, sp * 0.35, sy * 0.35, sr * 0.35);
  qeuler(pose.q, JI.upperChest * 4, sp * 0.3, sy * 0.35, sr * 0.3);
  qeuler(pose.q, JI.neck * 4, v.head[0] * 0.4, v.head[1] * 0.4, 0);
  qeuler(pose.q, JI.head * 4, v.head[0] * 0.6, v.head[1] * 0.6, 0);
  qeuler(pose.q, JI.leftShoulder * 4, 0, 0, v.shrug[0]);
  qeuler(pose.q, JI.rightShoulder * 4, 0, 0, -v.shrug[1]);
  fk(skel, pose, fkState.W, fkState.P);
  const toChar = (out, p) => { s.a[0] = p[0] - root[0]; s.a[1] = p[1] - root[1]; s.a[2] = p[2] - root[2]; qrotInv(out, 0, s.yawQ, 0, s.a, 0); return out; };
  const dirChar = (out, d) => { s.a[0] = d[0]; s.a[1] = d[1]; s.a[2] = d[2]; qrotInv(out, 0, s.yawQ, 0, s.a, 0); return out; };
  // legs: ankle targets, flat (or pitched) feet
  for (const [limb, key, pole, pitch, fyaw] of LEGS) {
    toChar(s.t, v[key]);
    qeuler(s.rot, 0, v[pitch], v[fyaw], 0);
    s.pole.set(v[pole]);
    solveLimb(skel, pose, fkState, limb, s.t, 0, 1, s.pole, 0, s.rot, 0, 1, ctx.limits);
  }
  // arms: wrist targets; hand orientation from lhRot/rhRot, else straight along the forearm
  for (const [limb, key, pole, rotKey, side] of ARMS) {
    toChar(s.t, v[key]);
    const r = v[rotKey], Lb = skel.limbs[limb], e4 = Lb.end * 4;
    if (r) { dirChar(s.f, r.dirs[0]); dirChar(s.k, r.dirs[1]); handRotation(s.rot, 0, frames, side, s.f, 0, s.k, 0); }
    // relaxed hand = straight along the forearm; a keyed orientation fades in from it: solve relaxed, then re-solve toward
    // the orientation part-way from the relaxed hand, so the elbow and forearm twist follow the fade instead of jumping
    const w = r ? smooth01(r.w) : 0;
    s.pole.set(v[pole]);
    solveLimb(skel, pose, fkState, limb, s.t, 0, 1, s.pole, 0, w >= 1 ? s.rot : null, 0, 1, ctx.limits);
    if (w < 1) qident(pose.q, e4);
    if (w > 0 && w < 1) {
      fkFrom(skel, pose, fkState.W, fkState.P, Lb.end);
      qslerp(s.rot, 0, fkState.W, e4, s.rot, 0, w);
      solveLimb(skel, pose, fkState, limb, s.t, 0, 1, s.pole, 0, s.rot, 0, 1, ctx.limits);
    }
  }
  // joints the keys set directly (spine, neck, shrug) and anything the IK could not keep inside: one clamp pass
  if (ctx.limits) ctx.limits.view.apply(pose);
  applyGrip(pose, grip, 'left', v.gripL, 1);
  applyGrip(pose, grip, 'right', v.gripR, 1);
  return root;
}

const LEGS = [['leftFoot', 'lf', 'lfPole', 'lfPitch', 'lfYaw'], ['rightFoot', 'rf', 'rfPole', 'rfPitch', 'rfYaw']];
const ARMS = [['leftHand', 'lh', 'lhPole', 'lhRot', 'left'], ['rightHand', 'rh', 'rhPole', 'rhRot', 'right']];

export function keyedContext(skel, { limits = true } = {}) {
  const frames = handFrames(skel);
  return { skel, fkState: createFK(), frames, grip: gripTable(skel, frames),
    limits: limits === false || limits == null ? null : createLimitIK((limits === true ? limitsFor(skel) : limits).view('all')),
    scratch: { yawQ: new Float32Array(4), a: new Float32Array(3), b: new Float32Array(3), t: new Float32Array(3), f: new Float32Array(3), k: new Float32Array(3), rot: new Float32Array(4), pole: new Float32Array(3) } };
}

/**
 * Bake a keyed action for one skeleton. spec = { name, keys, events, markers, curves: { name: [[t, v], ...] }, fps,
 * loop, mirror (also bake .mirrored), meta, limits (true = the skeleton's default joint limits, false = none, or a
 * createJointLimits() result): the IK poses every frame inside the limits and a clamp pass catches the directly keyed joints }. Returns the baked clip (clip.js) with root motion and effector tracks.
 */
export function bakeKeyed(skel, spec) {
  const K = keySampler(spec.keys), ctx = keyedContext(skel, { limits: spec.limits ?? true });
  const duration = spec.duration ?? K.duration;
  const curves = {};
  for (const [n, pts] of Object.entries(spec.curves || {})) {
    const f = monotone(pts.map(p => p[0]), pts.map(p => p[1]));
    curves[n] = f;
  }
  let lastRoot = null;
  const values = t => {
    const v = {};
    for (const c of [...VEC, ...SCALAR, ...ROT]) v[c] = K.ch(c, t) ?? DEFAULTS[c] ?? null;
    return v;
  };
  return bakeClip({
    name: spec.name, duration, fps: spec.fps ?? 30, loop: !!spec.loop, skeleton: skel, mirror: spec.mirror ?? true,
    events: spec.events || [], markers: spec.markers || [], curves, meta: { ...spec.meta, keyed: true },
    sample: (t, out) => { lastRoot = poseFromChannels(ctx, values(t), out); return out; },
    motion: () => lastRoot,
  });
}
export { qcopy };
