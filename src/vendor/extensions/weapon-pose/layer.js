// GameSystems weapon-pose extension: the per-character weapon layer. Takes any locomotion pose (clip, procedural NPC
// animator, melee) and holds a weapon in it: stance on the spine, aim shared over the spine bones, shoulders, head look
// or rifle cheek weld, the weapon placed for the mode (carry, hip, ADS, run), recoil, reload and draw / holster on top,
// both hands on the weapon by limb IK, and the weapon re-derived from the hand that actually got there, so it is never
// left floating. Weapon-first: the weapon's transform is decided from the body and the target, then the arms follow.
//
// Frames: the character frame of anim-graph (+X left, +Y up, +Z forward, origin at the feet). Inputs and outputs are in
// it; a game maps them to world with the character root's transform. Allocation-free per update after creation.
import {
  JOINT_COUNT, JOINT_INDEX, PARENT_INDEX, createSkeleton, createFK, fk, fkFrom, createPose, copyPose, fromCanonical, toCanonical,
  canonicalTarget, solveLimb, createLimitIK, handFrames, handRotation, lookAt, gripTable, qFrameZY, createJointLimits,
  qmul, qmulConjA, qmulConjB, qrot, qrotInv, qaxis, qslerp, qnorm, qident, qcopy, qfromTo, clamp, smooth01, len3,
} from '../anim-graph/index.js';
import { CLASSES, CURLS, MOUNTS, RELOADS, weaponTier } from './classes.js';
import { createRecoil } from './recoil.js';

const JI = JOINT_INDEX;
const HIPS = JI.hips, SPINE = JI.spine, CHEST = JI.chest, UCHEST = JI.upperChest, NECK = JI.neck, HEAD = JI.head;
const LCLAV = JI.leftShoulder, RCLAV = JI.rightShoulder, LARM = JI.leftUpperArm, RARM = JI.rightUpperArm, LHAND = JI.leftHand, RHAND = JI.rightHand;
const SPINE_CHAIN = [SPINE, CHEST, UCHEST], SPINE_SHARE = [0.3, 0.3, 0.4];
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'];
const NEUTRAL_EYE = 1.553;
const MAX_TORSO_YAW = 1.1, MAX_AIM_YAW = 0.75, MAX_PITCH = 1.25;
const NECK_MAX = 0.75;
const OFF_GUARD_FRAME = Object.freeze({ palm: [0.5, 0.03] });
const POCKET = Object.freeze([0.05, 0.012, 0.075]);  // shoulder pocket from the shoulder joint (torso frame, neutral body)
const POLE_FOLLOW = 0.25;                      // share of the elbow pole that keeps the forearm in line with the hand
const HAND_SLACK = 0.12;                       // rad the grip may turn in the hand before the weapon follows the hand's turn
const MODES = Object.freeze(['carry', 'hip', 'ads']);

// ---- small vector / transform helpers on Float64Array scratch (transform = [px, py, pz, qx, qy, qz, qw]) ----
const v3 = () => new Float64Array(3);
const tf = () => { const t = new Float64Array(7); t[6] = 1; return t; };
const sub = (o, a, b) => { o[0] = a[0] - b[0]; o[1] = a[1] - b[1]; o[2] = a[2] - b[2]; return o; };
const add = (o, a, b) => { o[0] = a[0] + b[0]; o[1] = a[1] + b[1]; o[2] = a[2] + b[2]; return o; };
const madd = (o, a, b, s) => { o[0] = a[0] + b[0] * s; o[1] = a[1] + b[1] * s; o[2] = a[2] + b[2] * s; return o; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = a => len3(a[0], a[1], a[2]);
const nrm = a => { const l = len(a) || 1; a[0] /= l; a[1] /= l; a[2] /= l; return a; };
const cross = (o, a, b) => { const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0]; o[0] = x; o[1] = y; o[2] = z; return o; };
const set3 = (o, x, y, z) => { o[0] = x; o[1] = y; o[2] = z; return o; };
const cp3 = (o, a, ao = 0) => { o[0] = a[ao]; o[1] = a[ao + 1]; o[2] = a[ao + 2]; return o; };
const lerp = (a, b, t) => a + (b - a) * t;
/** Point (weapon local) -> character frame through transform t. */
const tPoint = (o, t, v) => { qrot(o, 0, t, 3, v, 0); o[0] += t[0]; o[1] += t[1]; o[2] += t[2]; return o; };
const tDir = (o, t, v) => { qrot(o, 0, t, 3, v, 0); return o; };
function tBlend(o, a, b, w) {
  if (w <= 0) { if (o !== a) o.set(a); return o; }
  if (w >= 1) { if (o !== b) o.set(b); return o; }
  for (let i = 0; i < 3; i++) o[i] = a[i] + (b[i] - a[i]) * w;
  qslerp(o, 3, a, 3, b, 3, w);
  return o;
}
/** Critically damped follow (exact for a constant target): s = { x, v }. */
function follow(s, target, omega, dt) {
  const x0 = s.x - target, v0 = s.v, e = Math.exp(-omega * dt), j = (v0 + omega * x0) * dt;
  s.x = target + (x0 + j) * e;
  s.v = (v0 - omega * j) * e;
  return s.x;
}
const follower = (x = 0) => ({ x, v: 0 });
// a weight still blending toward its target: the pose keeps changing for a few frames after the motion that set it ends
const moving = (s, target) => Math.abs(s.x - target) > 1e-3 || Math.abs(s.v) > 1e-2;

const FWD_W = new Float64Array([0, 0, -1]), UP = new Float64Array([0, 1, 0]), ZC = new Float64Array([0, 0, 1]);

/**
 * Create the weapon layer for one body.
 *   rig: the body's rest rig (avatar measureCharacter() / rigdata prepareRig(): heads, len, dir, axes, eyeOffset, eyeHeight)
 *   opts: { tier: 'HIGH' | 'MEDIUM' | 'LOW' | 'MINIMAL', seed, weapon: descriptor (equipped and ready), stance: 'isosceles' | 'weaver' }
 * Returns { update(base, input, dt) -> out, equip(desc), select(desc), fire(scale), reload({ empty, duration }),
 *   setTier(t), state, skel }. See docs/weapon_pose.md for the input and output fields.
 */
export function createWeaponPose(rig, opts = {}) {
  const skel = createSkeleton(rig);
  const frames = handFrames(skel);
  const grips = gripTable(skel, frames);
  const H = rig.heads;
  const k = (rig.eyeHeight || NEUTRAL_EYE) / NEUTRAL_EYE;
  // the aiming eye: the dominant eye (default right), half the interpupillary distance (63 mm) off the head's midline
  const eyeOff = Float64Array.from(rig.eyeOffset || [0, 0.038 * k, 0.078 * k]);
  const eyeSide = opts.eye === 'left' ? 1 : opts.eye === 'center' ? 0 : -1;
  eyeOff[0] += eyeSide * 0.0315 * k;
  const handLen = {
    right: Math.hypot(...[0, 1, 2].map(i => (H.rightMiddleProximal?.[i] ?? 0) - H.rightHand[i])) || 0.1 * k,
    left: Math.hypot(...[0, 1, 2].map(i => (H.leftMiddleProximal?.[i] ?? 0) - H.leftHand[i])) || 0.1 * k,
  };
  const reachR = skel.limbs.rightHand.a + skel.limbs.rightHand.b, reachL = skel.limbs.leftHand.a + skel.limbs.leftHand.b;
  const fingerIdx = { left: [], right: [] };
  for (const side of ['left', 'right']) for (const f of FINGERS) {
    fingerIdx[side].push(Int16Array.from(['Metacarpal', 'Proximal', 'Intermediate', 'Distal'].map(s => JI[`${side}${f}${s}`]).filter(i => i !== undefined && skel.present[i])));
  }
  let tier = weaponTier(opts.tier);
  const mounts = opts.mounts ? { ...MOUNTS, ...opts.mounts } : MOUNTS;
  const limView = weaponLimits(skel).view('all'), limIK = createLimitIK(limView);

  const pose = createPose(), fkS = createFK(), W = fkS.W, P = fkS.P, canon = canonicalTarget();
  // per-instance scratch
  const R4 = new Float64Array(4), R5 = new Float64Array(4), R6 = new Float64Array(4), Hd = new Float64Array(4), Hl = new Float64Array(4);
  const a = v3(), b = v3(), c = v3(), d = v3(), e = v3(), f = v3(), g = v3(), T = v3(), E = v3(), Lat = v3(), Fwd = v3(), Up = v3();
  const wrist = v3(), Fc = v3(), Dc = v3(), poleR = v3(), poleL = v3();
  const tCarry = tf(), tAim = tf(), tTmp = tf(), tW = tf(), tMount = tf(), tSpace = tf(), tFinal = tf(), tHand = tf(), tMag = tf(), handToMag = tf();

  const state = {
    weapon: null, cls: null, C: null,
    draw: 'none',            // none | drawing | ready | holstering
    u: 0,                    // draw progress 0..1 (1 = in hand, ready)
    next: undefined,         // weapon waiting for the holster to finish (null = holster only)
    reload: { on: false, u: 0, dur: 1, empty: false, keys: null },
    swing: { on: false, kind: null, u: 0, dur: 1, rows: null, contact: 0, contactEnd: 0 },
    block: follower(),
    aim: follower(), ads: follower(), run: follower(), trigger: follower(), support: follower(1),
    recoil: createRecoil({}, opts.seed ?? 1),
    stance: opts.stance === 'weaver' ? 'weaver' : 'isosceles',
  };

  const out = {
    pose: canon, flat: pose, fk: fkS,
    weapon: { id: null, cls: null, state: 'none', position: new Float64Array(3), quaternion: new Float64Array([0, 0, 0, 1]) },
    muzzle: { position: new Float64Array(3), direction: new Float64Array([0, 0, 1]) },
    sights: { rear: new Float64Array(3), front: new Float64Array(3) },
    eye: new Float64Array(3),
    magazine: { state: 'none', position: new Float64Array(3), quaternion: new Float64Array([0, 0, 0, 1]) },
    ready: false, busy: false, reloading: false, drawing: false, holstering: false, reloadProgress: 0,
    swing: { kind: null, u: 0, active: false, contact: false, block: 0 },
    weights: { aim: 0, ads: 0, run: 0 },
    events: [],
    stats: { eyeGap: 0, stockGap: 0, palmGap: new Float64Array(2), aimError: 0, handTurn: 0 },
  };

  // per-class tuning (opts.tune = { rifle: { ads: { lean: 0.14 }, pocket: [...] } }), merged once per class
  const tuned = {};
  function classTable(cls) {
    if (tuned[cls]) return tuned[cls];
    const base = CLASSES[cls], t = opts.tune?.[cls];
    if (!t) return (tuned[cls] = base);
    const merged = { ...base, ...t };
    for (const key of ['ads', 'hip', 'carry', 'run', 'weaver', 'guard', 'reloadSpace']) if (base[key] && t[key]) merged[key] = { ...base[key], ...t[key] };
    return (tuned[cls] = merged);
  }

  // ---------------------------------------------------------------- weapon selection
  function setWeapon(desc) {
    state.weapon = desc || null;
    state.cls = desc ? desc.cls : null;
    state.C = desc ? classTable(desc.cls) : null;
    state.recoil = createRecoil(desc?.recoil ?? {}, (opts.seed ?? 1) + (desc ? hash(desc.id) : 0));
    state.reload.on = false;
    state.swing.on = false;
    out.weapon.id = desc ? desc.id : null;
    out.weapon.cls = state.cls;
  }
  /** Equip instantly (spawn, cutscene): weapon in hand and ready. null empties the hands. */
  function equip(desc) {
    setWeapon(desc);
    state.draw = desc ? 'ready' : 'none'; state.u = desc ? 1 : 0; state.next = undefined;
    state.support.x = desc && state.C.hands === 2 ? 1 : 0; state.support.v = 0;
    return api;
  }
  // A call that starts motion marks the output at once: a host that spends frames only on a busy layer (out.busy) would
  // otherwise never run the update that sets it, and a draw on an idle body would wait at u = 0 forever.
  function pending() { out.ready = false; out.busy = true; }
  /** Switch weapons with a holster of the current one and a draw of the next (null = holster only). */
  function select(desc) {
    desc = desc || null;
    if (desc === state.weapon && state.draw !== 'holstering') {
      if (desc && state.draw === 'none') { state.draw = 'drawing'; state.u = 0; pending(); }
      return api;
    }
    if (!state.weapon || state.draw === 'none') {
      setWeapon(desc); state.draw = desc ? 'drawing' : 'none'; state.u = 0; state.next = undefined;
      if (desc) pending();
      return api;
    }
    state.next = desc;
    if (state.draw !== 'holstering') state.draw = 'holstering';
    state.reload.on = false;
    state.swing.on = false;
    pending();
    return api;
  }
  function fire(scale = 1) {
    if (!state.weapon || state.weapon.melee) return false;
    state.recoil.kick(scale);
    return true;
  }
  function reload({ empty = false, duration = null } = {}) {
    const desc = state.weapon;
    if (!desc || desc.melee || state.draw !== 'ready') return false;
    const r = state.reload, set = RELOADS[desc.long ? 'rifle' : 'pistol'];
    r.on = true; r.u = 0; r.empty = Boolean(empty); r.dur = duration > 0 ? duration : desc.reload; r.keys = empty ? set.empty : set.full;
    r.ins = null; for (const key of r.keys) if (key.ev === 'magIn') r.ins = key;
    pending();
    return true;
  }
  /**
   * Melee attack: one keyed swing of the class (classes.js `swings`; kind defaults to the class' `swing`). Needs the weapon
   * in the hand; a swing in progress is not restarted. Heavier weapons than the class reference swing slower
   * (sqrt of the mass ratio, 0.85..1.25). Returns { kind, duration, contact: [start, end] seconds } or null.
   */
  function swing(kind) {
    const desc = state.weapon, C = state.C;
    if (!desc || !desc.melee || state.draw !== 'ready' || !C.swings || state.swing.on) return null;
    const name = kind && C.swings[kind] ? kind : C.swing;
    const def = C.swings[name];
    if (!def) return null;
    const sw = state.swing;
    sw.rows = swingRows(C, name);
    sw.on = true; sw.kind = name; sw.u = 0;
    sw.dur = def.dur * clamp(Math.sqrt((desc.massKg || C.massKg || 1) / (C.massKg || 1)), 0.85, 1.25);
    sw.contact = 1; sw.contactEnd = 1;
    for (const key of def.keys) { if (key.ev === 'contact') sw.contact = key.u; else if (key.ev === 'contactEnd') sw.contactEnd = key.u; }
    if (sw.contactEnd < sw.contact) sw.contactEnd = sw.contact;
    pending();
    return { kind: name, duration: sw.dur, contact: [sw.contact * sw.dur, sw.contactEnd * sw.dur] };
  }
  // keyed swing: per key [u, at x, y, z, pitch, yaw, roll, twist, lean, hips, tangent x 9], guard at both ends (the last
  // with endYaw added: a bat that comes back over the head), fields a key leaves out held from the key before
  const SW_FIELDS = 9, SW_ROW = 1 + 2 * SW_FIELDS;
  const swingCache = new Map();
  function swingRows(C, name) {
    const id = C.swings[name];
    let rows = swingCache.get(id);
    if (rows) return rows;
    const g = C.guard, keys = [{ u: 0 }, ...id.keys, { u: 1, end: true }];
    rows = keys.map(() => new Float64Array(SW_ROW));
    let prev = [g.at[0], g.at[1], g.at[2], g.pitch ?? 0, g.yaw ?? 0, g.roll ?? 0, g.twist ?? 0, g.lean ?? 0, 0];
    keys.forEach((key, i) => {
      const r = rows[i];
      let v;
      if (i === 0) v = prev.slice();
      else if (key.end) v = [g.at[0], g.at[1], g.at[2], g.pitch ?? 0, (g.yaw ?? 0) + (id.endYaw ?? 0), g.roll ?? 0, g.twist ?? 0, g.lean ?? 0, 0];
      else v = [key.at?.[0] ?? prev[0], key.at?.[1] ?? prev[1], key.at?.[2] ?? prev[2], key.pitch ?? prev[3], key.yaw ?? prev[4],
        key.roll ?? prev[5], key.twist ?? prev[6], key.lean ?? prev[7], key.hips ?? prev[8]];
      r[0] = key.u;
      for (let f = 0; f < SW_FIELDS; f++) r[1 + f] = v[f];
      prev = v;
    });
    // Catmull-Rom tangents (per unit u) on the uneven key spacing; zero at the guard ends (start from and settle into rest)
    for (let i = 1; i < rows.length - 1; i++) {
      const du = rows[i + 1][0] - rows[i - 1][0];
      for (let f = 1; f <= SW_FIELDS; f++) rows[i][SW_FIELDS + f] = (rows[i + 1][f] - rows[i - 1][f]) / du;
    }
    swingCache.set(id, rows);
    return rows;
  }
  /** Interpolated swing spec at u into o (the guard spec's other fields are kept). */
  function swingSpec(o, rows, u) {
    let i = 0; while (i < rows.length - 2 && rows[i + 1][0] <= u) i++;
    const r0 = rows[i], r1 = rows[i + 1], h = Math.max(1e-4, r1[0] - r0[0]), s = clamp((u - r0[0]) / h, 0, 1);
    const s2 = s * s, s3 = s2 * s, h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
    const v = swingVals;
    for (let f = 1; f <= SW_FIELDS; f++) v[f - 1] = h00 * r0[f] + h10 * h * r0[SW_FIELDS + f] + h01 * r1[f] + h11 * h * r1[SW_FIELDS + f];
    o.at[0] = v[0]; o.at[1] = v[1]; o.at[2] = v[2];
    o.pitch = v[3]; o.yaw = v[4]; o.roll = v[5]; o.twist = v[6]; o.lean = v[7]; o.hips = v[8];
    return o;
  }
  const swingVals = new Float64Array(SW_FIELDS);
  const swSpec = { place: 'grip', at: [0, 0, 0], pitch: 0, yaw: 0, roll: 0, twist: 0, lean: 0, hips: 0, yawShare: 0, pitchShare: 0, head: null, shrug: 0, protract: 0, look: 1 };
  /** Melee stance spec for this frame: the guard, a block blended over it, or the swing. */
  function meleeSpec(C, wBlock) {
    const g = C.guard, o = swSpec;
    o.yawShare = g.yawShare ?? 0; o.pitchShare = g.pitchShare ?? 0; o.head = g.head ?? null; o.shrug = g.shrug ?? 0;
    o.protract = g.protract ?? 0; o.look = g.look ?? 1;
    const sw = state.swing;
    if (sw.on) return swingSpec(o, sw.rows, sw.u);
    const bl = C.block;
    o.at[0] = g.at[0]; o.at[1] = g.at[1]; o.at[2] = g.at[2];
    o.pitch = g.pitch ?? 0; o.yaw = g.yaw ?? 0; o.roll = g.roll ?? 0; o.twist = g.twist ?? 0; o.lean = g.lean ?? 0; o.hips = 0;
    if (bl && wBlock > 0) {
      for (let i = 0; i < 3; i++) o.at[i] = lerp(o.at[i], bl.at[i], wBlock);
      o.pitch = lerp(o.pitch, bl.pitch ?? o.pitch, wBlock); o.yaw = lerp(o.yaw, bl.yaw ?? o.yaw, wBlock);
      o.roll = lerp(o.roll, bl.roll ?? o.roll, wBlock); o.twist = lerp(o.twist, bl.twist ?? o.twist, wBlock);
      o.lean = lerp(o.lean, bl.lean ?? o.lean, wBlock);
    }
    return o;
  }

  // ---------------------------------------------------------------- pose helpers
  /** World pre-rotation r of joint j about its own head: W'_j = r W_j (children follow). */
  function preRotate(j, r) {
    const p = PARENT_INDEX[j];
    qmul(R6, 0, r, 0, W, j * 4);
    if (p >= 0) qmulConjA(pose.q, j * 4, W, p * 4, R6, 0); else qcopy(pose.q, j * 4, R6, 0);
    fkFrom(skel, pose, W, P, j);
  }
  /**
   * Weight through the hips: turn the pelvis about the vertical by `angle` (+ = to the left) with both feet kept where and
   * how they were (leg IK; the knees turn half as far), so a swing pivots on planted feet instead of the whole body.
   */
  function leadHips(angle) {
    if (!(Math.abs(angle) > 1e-4)) return;
    const LF = skel.limbs.leftFoot, RF = skel.limbs.rightFoot;
    cp3(footL, P, LF.end * 3); cp3(footR, P, RF.end * 3);
    qcopy(footQL, 0, W, LF.end * 4); qcopy(footQR, 0, W, RF.end * 4);
    set3(kneeL, P[LF.lower * 3] - P[LF.upper * 3], P[LF.lower * 3 + 1] - P[LF.upper * 3 + 1], P[LF.lower * 3 + 2] - P[LF.upper * 3 + 2]);
    set3(kneeR, P[RF.lower * 3] - P[RF.upper * 3], P[RF.lower * 3 + 1] - P[RF.upper * 3 + 1], P[RF.lower * 3 + 2] - P[RF.upper * 3 + 2]);
    qaxis(R4, 0, 0, 1, 0, angle * 0.5);
    qrot(kneeL, 0, R4, 0, kneeL, 0); qrot(kneeR, 0, R4, 0, kneeR, 0);
    qaxis(R4, 0, 0, 1, 0, angle);
    preRotate(HIPS, R4);
    solveLimb(skel, pose, fkS, 'leftFoot', footL, 0, 1, kneeL, 0, footQL, 0, 1, null);
    solveLimb(skel, pose, fkS, 'rightFoot', footR, 0, 1, kneeR, 0, footQR, 0, 1, null);
  }
  const footL = v3(), footR = v3(), kneeL = v3(), kneeR = v3(), footQL = new Float64Array(4), footQR = new Float64Array(4);
  function eye(o) { qrot(o, 0, W, HEAD * 4, eyeOff, 0); o[0] += P[HEAD * 3]; o[1] += P[HEAD * 3 + 1]; o[2] += P[HEAD * 3 + 2]; return o; }
  /** Torso-frame offset (neutral body, scaled) -> character-frame point. */
  function torsoPoint(o, off) { set3(a, off[0] * k, off[1] * k, off[2] * k); qrot(o, 0, W, UCHEST * 4, a, 0); o[0] += P[UCHEST * 3]; o[1] += P[UCHEST * 3 + 1]; o[2] += P[UCHEST * 3 + 2]; return o; }
  /** Direction pitched / yawed in the torso frame. */
  function torsoDir(o, pitch, yaw) {
    set3(a, Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    return qrot(o, 0, W, UCHEST * 4, a, 0);
  }
  /** Shoulder pocket: in front of and inside the right shoulder joint, on the chest surface. */
  function pocket(o, drop) {
    const po = state.C.pocket ?? POCKET;
    set3(a, po[0] * k, po[1] * k, po[2] * k); qrot(o, 0, W, UCHEST * 4, a, 0);
    o[0] += P[RARM * 3]; o[1] += P[RARM * 3 + 1] - drop * k; o[2] += P[RARM * 3 + 2];
    return o;
  }
  /** Weapon rotation with -Z along fwd, up toward `up` (made orthogonal), then rolled (+ = top to the right). */
  function orient(t, fwd, up, roll) {
    set3(b, -fwd[0], -fwd[1], -fwd[2]);
    if (Math.abs(dot(b, up)) > 0.995 * len(b) * len(up)) { qFrameZY(t, 3, b, 0, ZC, 0); } else qFrameZY(t, 3, b, 0, up, 0);
    if (roll) { qaxis(R4, 0, fwd[0], fwd[1], fwd[2], roll); qmul(t, 3, R4, 0, t, 3); qnorm(t, 3); }
  }
  /** Position t so weapon-local point pw lands on character point pc. */
  function pin(t, pw, pc) { qrot(c, 0, t, 3, pw, 0); t[0] = pc[0] - c[0]; t[1] = pc[1] - c[1]; t[2] = pc[2] - c[2]; }
  /** Bore at the target: re-aim so the line from the muzzle hits T, keeping pw on pc. */
  function boreAt(t, pw, pc, roll, iters) {
    const desc = state.weapon, mw = desc.muzzle ?? desc.tip;
    for (let i = 0; i < iters; i++) {
      tPoint(d, t, mw);
      sub(e, T, d); if (len(e) < 0.3) return;
      nrm(e); clampAim(e);
      orient(t, e, UP, roll); pin(t, pw, pc);
    }
  }
  /** Keep an aim direction inside what the torso and arms can follow (relative to the torso's forward). */
  function clampAim(dir) {
    qrotInv(f, 0, W, UCHEST * 4, dir, 0);
    let yaw = Math.atan2(f[0], f[2]), pitch = Math.atan2(f[1], Math.hypot(f[0], f[2]));
    const cy = clamp(yaw, -MAX_AIM_YAW, MAX_AIM_YAW), cp = clamp(pitch, -MAX_PITCH, MAX_PITCH);
    if (cy === yaw && cp === pitch) return dir;
    set3(f, Math.sin(cy) * Math.cos(cp), Math.sin(cp), Math.cos(cy) * Math.cos(cp));
    qrot(dir, 0, W, UCHEST * 4, f, 0);
    return dir;
  }
  /** Placement of the weapon for one stance spec into t (character frame). aimed: bore at T, else the fixed orientation. */
  function place(t, spec, aimed) {
    const desc = state.weapon;
    if (spec.place === 'sight' && desc.sightRear) {
      // pistol sight picture: the rear sight on the eye -> target line, spec.eye ahead of the eye (shortened to reach)
      eye(E);
      sub(e, T, E); nrm(e); clampAim(e);
      let relief = spec.eye * k;
      for (let it = 0; it < 3; it++) {
        orient(t, e, UP, 0);
        madd(g, E, e, relief); pin(t, desc.sightRear, g);
        boreAt(t, desc.sightRear, g, 0, 2);
        wristFor(wrist, t, desc.grip, desc.frames.primary, 'right');
        const over = len(sub(f, wrist, cp3(a, P, RARM * 3))) - 0.99 * reachR;
        if (over <= 0.002) break;
        relief = Math.max(0.3 * k, relief - over * 1.05);
        tDir(e, t, FWD_W);
      }
      return;
    }
    let pw;
    if (spec.place === 'stock' && desc.stock) { pocket(g, spec.drop ?? 0); pw = desc.stock; }
    else if (spec.place === 'stock') { pocket(g, (spec.drop ?? 0) + 0.04); pw = desc.grip; }
    else { torsoPoint(g, spec.at ?? [0, 0.1, 0.35]); pw = desc.grip; }
    if (aimed && !desc.melee) {
      sub(e, T, g); nrm(e); clampAim(e);
      orient(t, e, UP, 0); pin(t, pw, g);
      boreAt(t, pw, g, 0, 2);
    } else {
      torsoDir(e, spec.pitch ?? 0.6, spec.yaw ?? 0);
      qrot(f, 0, W, UCHEST * 4, UP, 0);
      orient(t, e, f, spec.roll ?? 0); pin(t, pw, g);
    }
  }
  /** One-handed: keep the incoming right wrist, turn the hand so the weapon points per spec (torso frame). */
  function placeInHand(t, spec) {
    const desc = state.weapon;
    torsoDir(e, spec.pitch ?? 1, spec.yaw ?? 0);
    qrot(f, 0, W, UCHEST * 4, UP, 0);
    orient(t, e, f, spec.roll ?? 0);
    // grip so that the wrist lands on the incoming wrist position
    const fr = desc.frames.primary;
    tDir(Fc, t, fr.F); tDir(Dc, t, fr.D);
    cp3(wrist, P, RHAND * 3);
    madd(g, wrist, Fc, fr.palm[0] * handLen.right); madd(g, g, Dc, -fr.palm[1] * k);
    pin(t, desc.grip, g);
  }
  /** Wrist position (and Fc / Dc) for a hand frame fr holding weapon-local point pw of transform t. */
  function wristFor(o, t, pw, fr, side) {
    tDir(Fc, t, fr.F); tDir(Dc, t, fr.D);
    tPoint(g, t, pw);
    madd(o, g, Dc, fr.palm[1] * k); madd(o, o, Fc, -fr.palm[0] * handLen[side]);
    return o;
  }
  /** Hand target from a palm point and a frame given in character-frame directions (Fc, Dc already set). */
  function wristFromPalm(o, palm, fr, side) { madd(o, palm, Dc, fr.palm[1] * k); madd(o, o, Fc, -fr.palm[0] * handLen[side]); return o; }

  /** Spread stance + aim over spine / chest / upperChest, then the clavicles. */
  function torso(twist, lean, yawShare, pitchShare, shrug, protract, aimYaw, aimPitch, recoilBody) {
    const yaw = clamp(aimYaw * yawShare, -MAX_TORSO_YAW, MAX_TORSO_YAW) + twist - recoilBody * 0.05;
    const pitch = lean - clamp(aimPitch, -MAX_PITCH, MAX_PITCH) * pitchShare - recoilBody * 0.035;
    const ay = clamp(aimYaw * yawShare, -MAX_TORSO_YAW, MAX_TORSO_YAW);
    set3(Lat, Math.cos(ay), 0, -Math.sin(ay));
    if (Math.abs(yaw) < 1e-5 && Math.abs(pitch) < 1e-5 && !shrug && !protract) return;
    for (let i = 0; i < 3; i++) {
      const s = SPINE_SHARE[i];
      qaxis(R4, 0, 0, 1, 0, yaw * s);
      qaxis(R5, 0, Lat[0], Lat[1], Lat[2], pitch * s);
      qmul(R4, 0, R4, 0, R5, 0);
      preRotate(SPINE_CHAIN[i], R4);
    }
    if (shrug || protract) {
      qrot(Fwd, 0, W, UCHEST * 4, ZC, 0); qrot(Up, 0, W, UCHEST * 4, UP, 0);
      qaxis(R4, 0, Up[0], Up[1], Up[2], protract); qaxis(R5, 0, Fwd[0], Fwd[1], Fwd[2], -shrug - recoilBody * 0.04); qmul(R4, 0, R4, 0, R5, 0);
      preRotate(RCLAV, R4);
      qaxis(R4, 0, Up[0], Up[1], Up[2], -protract); qaxis(R5, 0, Fwd[0], Fwd[1], Fwd[2], shrug * 0.3); qmul(R4, 0, R4, 0, R5, 0);
      preRotate(LCLAV, R4);
    }
  }
  /** Bring a shoulder toward a wrist target the arm cannot reach (clavicle protraction / elevation, at most 0.4 rad). */
  function reachAssist(clav, arm, target, reach) {
    sub(a, target, cp3(b, P, arm * 3));
    const over = len(a) - 0.985 * reach;
    if (over <= 0) return;
    cp3(c, P, clav * 3);
    sub(d, b, c); sub(e, target, c);
    cross(f, d, e); const fl = len(f); if (fl < 1e-6) return;
    const ang = Math.min(0.4, over / Math.max(0.05, len(d)));
    qaxis(R4, 0, f[0] / fl, f[1] / fl, f[2] / fl, ang);
    preRotate(clav, R4);
  }
  /** Rifle cheek weld: neck and head bring the eye onto the sight line (point L0, direction s), within the relief range. */
  function weld(L0, s, rMin, rMax, w, neckMax) {
    if (!(w > 0)) return;
    for (let it = 0; it < 3; it++) {
      eye(E);
      sub(a, E, L0); const t = clamp(dot(a, s), -rMax * k, -rMin * k);
      madd(b, L0, s, t);                              // closest allowed point on the sight line
      cp3(c, P, NECK * 3);
      sub(d, E, c); sub(e, b, c);
      qfromTo(R4, 0, d, 0, e, 0);
      scaleRot(R4, w, neckMax / 3);
      preRotate(NECK, R4);
      if (tier.limitIK && limView.clamp(pose.q, NECK * 4, NECK) > 0) fkFrom(skel, pose, W, P, NECK);
      qrot(f, 0, W, HEAD * 4, ZC, 0);
      qfromTo(R4, 0, f, 0, s, 0);
      scaleRot(R4, w, 0.6);
      preRotate(HEAD, R4);
      if (tier.limitIK && limView.clamp(pose.q, HEAD * 4, HEAD) > 0) fkFrom(skel, pose, W, P, HEAD);
    }
  }
  function scaleRot(q, w, maxAngle) {
    const s = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2]);
    if (s < 1e-9) return;
    let ang = 2 * Math.atan2(s, q[3]) * w;
    ang = clamp(ang, -maxAngle, maxAngle);
    qaxis(q, 0, q[0] / s, q[1] / s, q[2] / s, ang);
  }
  function curls(side, cv, w) {
    if (!(w > 0) || !tier.fingers) return;
    const lists = fingerIdx[side];
    for (let fi = 0; fi < 5; fi++) {
      const list = lists[fi], cu = clamp(cv[fi], 0, 1);
      for (let i = 0; i < list.length; i++) {
        const j = list[i];
        qident(R4, 0); qslerp(R4, 0, R4, 0, grips.table, j * 4, cu);
        qslerp(pose.q, j * 4, pose.q, j * 4, R4, 0, w);
      }
    }
  }
  /** Mount transform (holster / sling) of the current weapon from the body's current pose. */
  function mount(t, desc) {
    const m = mounts[desc.holsterMount] ?? mounts['hip-right'];
    const bi = JI[m.bone];
    set3(a, m.at[0] * k, m.at[1] * k, m.at[2] * k); qrot(g, 0, W, bi * 4, a, 0);
    g[0] += P[bi * 3]; g[1] += P[bi * 3 + 1]; g[2] += P[bi * 3 + 2];
    set3(a, m.forward[0], m.forward[1], m.forward[2]); nrm(a); qrot(e, 0, W, bi * 4, a, 0);
    set3(a, m.up[0], m.up[1], m.up[2]); qrot(f, 0, W, bi * 4, a, 0);
    orient(t, e, f, 0); pin(t, desc.holster, g);
  }
  /** Reload key position (palm point) and hand frame -> wrist target (o) and hand rotation (q). */
  function reloadKey(o, q, key, wt, desc, side) {
    const C = state.C;
    if (key.space === 'support') {
      const fr = desc.frames.support ?? C.frames.support;
      wristFor(o, wt, desc.support, fr, side);
      handRotation(q, 0, frames, side, Fc, 0, Dc, 0);
      return fr;
    }
    const fr = key.hand;
    if (key.space === 'hips') {
      set3(a, key.at[0] * k, key.at[1] * k, key.at[2] * k); qrot(g, 0, W, HIPS * 4, a, 0);
      g[0] += P[HIPS * 3]; g[1] += P[HIPS * 3 + 1]; g[2] += P[HIPS * 3 + 2];
      set3(a, fr.F[0], fr.F[1], fr.F[2]); qrot(Fc, 0, W, HIPS * 4, a, 0);
      set3(a, fr.D[0], fr.D[1], fr.D[2]); qrot(Dc, 0, W, HIPS * 4, a, 0);
    } else {
      // weapon-frame point: 'weapon' (as is), 'mag' (from the magazine well along the insertion axis), 'mechanism'
      if (key.space === 'mag') {
        const ax = desc.magAxis, w0 = desc.magWell;
        set3(b, w0[0] + key.at[0] + ax[0] * key.at[2], w0[1] + key.at[1] + ax[1] * key.at[2], w0[2] + ax[2] * key.at[2]);
      } else if (key.space === 'mechanism') {
        const ax = desc.mechanismAxis, m0 = desc.mechanism;
        set3(b, m0[0] + key.at[0] + ax[0] * key.at[2], m0[1] + key.at[1] + ax[1] * key.at[2], m0[2] + ax[2] * key.at[2]);
      } else set3(b, key.at[0], key.at[1], key.at[2]);
      tPoint(g, wt, b);
      tDir(Fc, wt, fr.F); tDir(Dc, wt, fr.D);
    }
    wristFromPalm(o, g, fr, side);
    handRotation(q, 0, frames, side, Fc, 0, Dc, 0);
    return fr;
  }

  // ---------------------------------------------------------------- update
  /**
   * base: the incoming pose (canonical { joints, root } or flat { q, root }); input: see docs/weapon_pose.md; dt seconds.
   */
  function update(base, input = {}, dt = 1 / 60) {
    dt = clamp(Number(dt) || 0, 0, 0.1);
    out.events.length = 0;
    if (base && base.q) copyPose(pose, base); else fromCanonical(pose, base);
    fk(skel, pose, W, P);
    const desc = state.weapon;

    // --- draw / holster progress
    if (state.draw === 'drawing') {
      state.u = Math.min(1, state.u + dt / (state.C.draw || 0.5));
      if (state.u >= 1) { state.draw = 'ready'; out.events.push('drawn'); }
    } else if (state.draw === 'holstering') {
      state.u = Math.max(0, state.u - dt / (state.C.stow || 0.5));
      if (state.u <= 0) {
        out.events.push('holstered');
        const nx = state.next; state.next = undefined;
        setWeapon(nx ?? null);
        state.draw = nx ? 'drawing' : 'none'; state.u = 0;
      }
    }
    const weapon = state.weapon;
    if (!weapon) return finishEmpty(base, input, dt);
    const C = state.C, melee = weapon.melee;

    // --- mode weights
    const modeIn = MODES.includes(input.mode) ? input.mode : input.aim && input.mode === undefined ? 'hip' : input.mode === 'guard' ? 'hip' : 'carry';
    const sw = state.swing;
    // a melee swing or block raises the guard whatever the mode (quickly, so a swing from the carry still winds up)
    const wBlock = melee && C.block ? clamp(follow(state.block, sw.on ? 0 : clamp(Number(input.block) || 0, 0, 1), 18, dt), 0, 1) : 0;
    const aimTarget = modeIn === 'carry' && !(melee && (sw.on || wBlock > 0.02)) ? 0 : 1;
    const wAim = clamp(follow(state.aim, aimTarget, sw.on ? 32 : input.aimRate ?? 20, dt), 0, 1);
    const adsTarget = modeIn === 'ads' && !melee ? 1 : 0;
    const wAds = clamp(follow(state.ads, adsTarget, input.adsRate ?? 15, dt), 0, 1);
    const runTarget = input.running && aimTarget === 0 ? 1 : 0;
    const wRun = clamp(follow(state.run, runTarget, 9, dt), 0, 1);
    follow(state.trigger, input.trigger ? 1 : 0, 30, dt);
    let settling = moving(state.aim, aimTarget) || moving(state.ads, adsTarget) || moving(state.run, runTarget)
      || moving(state.trigger, input.trigger ? 1 : 0) || melee && C.block && moving(state.block, sw.on ? 0 : clamp(Number(input.block) || 0, 0, 1));
    out.weights.aim = wAim; out.weights.ads = wAds; out.weights.run = wRun;

    // --- recoil and reload clocks
    state.recoil.update(dt);
    const rc = state.recoil, rl = state.reload;
    let wSpace = 0;
    if (rl.on) {
      const u0 = rl.u;
      rl.u = Math.min(1, rl.u + dt / rl.dur);
      for (const key of rl.keys) if (key.ev && key.u > u0 && key.u <= rl.u) out.events.push(key.ev);
      if (rl.u >= 1) { rl.on = false; out.events.push('reloaded'); }
      wSpace = smooth01(rl.u / 0.12) * (1 - smooth01((rl.u - 0.86) / 0.14));
    }
    if (sw.on) {
      const u0 = sw.u;
      sw.u = Math.min(1, sw.u + dt / sw.dur);
      for (const key of C.swings[sw.kind].keys) if (key.ev && key.u > u0 && key.u <= sw.u) out.events.push(key.ev);
      if (sw.u >= 1) { sw.on = false; out.events.push('swingEnd'); }
    }

    // --- target (character frame)
    const ai = input.aim;
    eye(E);
    if (ai && Number.isFinite(ai[0]) && Number.isFinite(ai[1]) && Number.isFinite(ai[2])) set3(T, ai[0], ai[1], ai[2]);
    else { qrot(a, 0, W, HIPS * 4, ZC, 0); a[1] = 0; nrm(a); madd(T, E, a, 20); }
    sub(a, T, E);
    if (len(a) < 1.2 * k) { nrm(a); madd(T, E, a, 1.2 * k); sub(a, T, E); }
    const aimYaw = Math.atan2(a[0], a[2]), aimPitch = Math.atan2(a[1], Math.hypot(a[0], a[2]));
    // the pelvis' own yaw: aim yaw relative to it
    qrot(b, 0, W, HIPS * 4, ZC, 0);
    let relYaw = wrapPi(aimYaw - Math.atan2(b[0], b[2]));

    // --- stance blend (carry/run <-> hip <-> ads)
    const sCarry = C.carry, sRun = C.run ?? C.carry, sHip = melee && C.guard ? meleeSpec(C, wBlock) : C.hip ?? C.guard;
    const sAds = (state.stance === 'weaver' && C.weaver) || C.ads || sHip;
    // the swing's weight: the hips turn first on planted feet, the torso's own twist follows
    if (melee && tier.hipsLead && sHip.hips) {
      leadHips(sHip.hips * wAim);
      qrot(b, 0, W, HIPS * 4, ZC, 0);
      relYaw = wrapPi(aimYaw - Math.atan2(b[0], b[2]));
    }
    const P_ = name => {
      const low = lerp(sCarry[name] ?? 0, sRun[name] ?? 0, wRun);
      const hi = lerp(sHip[name] ?? 0, sAds[name] ?? 0, wAds);
      return lerp(low, hi, wAim);
    };
    const bodyRecoil = tier.recoilBody ? rc.body : 0;
    torso(P_('twist'), P_('lean'), P_('yawShare'), P_('pitchShare'), P_('shrug'), P_('protract'), relYaw, aimPitch, bodyRecoil);
    // head: pre-tilt (cheek weld start) then look at the target
    const hp = lerp(lerp(sCarry.head?.[0] ?? 0, sRun.head?.[0] ?? 0, wRun), lerp(sHip.head?.[0] ?? 0, sAds.head?.[0] ?? 0, wAds), wAim);
    const hr = lerp(0, lerp(sHip.head?.[1] ?? 0, sAds.head?.[1] ?? 0, wAds), wAim);
    if (hp || hr) {
      qaxis(R4, 0, Lat[0], Lat[1], Lat[2], hp);
      set3(f, -Lat[2], 0, Lat[0]); // forward of the aim (Lat x up reversed)
      qaxis(R5, 0, f[0], f[1], f[2], hr);
      qmul(R4, 0, R4, 0, R5, 0);
      preRotate(NECK, R4);
    }
    const lookW = tier.look ? clamp(P_('look'), 0, 1) * (1 - wSpace * 0.4) : 0;
    if (lookW > 0) lookAt(skel, pose, fkS, T, 0, lookW, 1.2);
    else if (input.look && tier.look) lookAt(skel, pose, fkS, input.look, 0, 0.7, 1.0);

    // --- weapon transforms
    if (wAim < 1) {
      if (wRun < 1) { if (sCarry.place === 'hand') placeInHand(tCarry, sCarry); else place(tCarry, sCarry, false); }
      if (wRun > 0) {
        if (sRun.place === 'hand') placeInHand(tTmp, sRun); else place(tTmp, sRun, false);
        tBlend(tCarry, tCarry, tTmp, wRun);
      }
    }
    const welded = !melee && weapon.long && sAds.weld && tier.weld;
    if (wAim > 0) {
      if (wAds < 1) place(tAim, sHip, true);
      if (wAds > 0) { place(tTmp, sAds, true); tBlend(tAim, tAim, tTmp, wAds); }
    }
    tBlend(tW, tCarry, tAim, wAim);
    // cheek weld on the blended rifle, then the residual moves the rifle onto the eye
    out.stats.eyeGap = 0;
    if (welded && wAim * wAds > 0.01) {
      const ww = wAim * wAds * (1 - wSpace);
      tPoint(g, tW, weapon.sightRear); tDir(e, tW, FWD_W);
      const L0 = cp3(new0, g), s = cp3(new1, e);
      weld(L0, s, sAds.relief[0], sAds.relief[1], ww, sAds.neck ?? NECK_MAX);
      eye(E);
      sub(a, E, L0); const t = dot(a, s); madd(b, L0, s, t);
      sub(c, E, b);                                    // eye off the line (perpendicular)
      // shift the rifle by the residual (the stock leaves the pocket by as much), then re-aim keeping the sight on the eye
      madd(tW, tW, c, ww);
      if (ww > 0.5) { tPoint(g, tW, weapon.sightRear); boreAt(tW, weapon.sightRear, g, 0, 1); }
    }
    // reload workspace
    if (wSpace > 0 && C.reloadSpace) {
      place(tSpace, C.reloadSpace, false);
      tBlend(tW, tW, tSpace, wSpace);
    }
    // draw / holster: from the mount through a pull out of it to the stance
    let wHand = 1, inHand = true, wSupport = C.hands === 2 && !(sRun.oneHand && wRun > 0.5) ? 1 : 0;
    if (C.hands === 2 && sRun.oneHand) wSupport = 1 - smooth01(wRun * 1.6 - 0.3);
    if (C.hands === 2 && sCarry.oneHand) wSupport *= wAim;
    if (C.offGuard && !weapon.support) wSupport = wAim;
    if (state.draw !== 'ready') {
      const u = state.u;
      mount(tMount, weapon);
      wHand = smooth01(u / 0.3);
      inHand = u >= 0.32;
      if (!inHand) tFinal.set(tMount);
      else {
        const s = smooth01((u - 0.32) / 0.68), pull = smooth01((u - 0.32) / 0.2) * (1 - s);
        tBlend(tFinal, tMount, tW, s);
        // pull out of the holster along the weapon's own +Z (out of a muzzle-down holster: upward)
        tDir(a, tMount, ZC); madd(tFinal, tFinal, a, pull * 0.12 * k);
      }
      tW.set(tFinal);
      wSupport *= smooth01((u - 0.72) / 0.28);
    }
    // recoil: muzzle rise and jitter about the grip (pistol) / stock (rifle), kick back along the bore
    if (inHand && (rc.pitch || rc.back || rc.yaw)) {
      const pv = weapon.long && weapon.stock ? weapon.stock : weapon.grip;
      tPoint(g, tW, pv);
      qaxis(R4, 0, 1, 0, 0, rc.pitch); qaxis(R5, 0, 0, 1, 0, rc.yaw); qmul(R4, 0, R5, 0, R4, 0);
      qmul(tW, 3, tW, 3, R4, 0); qnorm(tW, 3);
      pin(tW, pv, g);
      tDir(a, tW, ZC); madd(tW, tW, a, rc.back);
    }

    // --- right hand onto the grip
    // limit-aware arms for firearms (an aim can point anywhere). Melee stances and swing keys are authored inside the
    // reach, and a clamped wrist in a fast arc would turn the weapon away from the stroke; switching the limits on and off
    // at the ends of a swing would flip the elbow, so melee arms never use them.
    const armLim = tier.limitIK && !melee ? limIK : null;
    const frP = weapon.frames.primary;
    const aimHold = !melee && wAim > 0.5 && !rl.on && state.draw === 'ready';
    wristFor(wrist, tW, weapon.grip, frP, 'right');
    handRotation(Hd, 0, frames, 'right', Fc, 0, Dc, 0);
    poleFor(poleR, 0, wrist);
    if (wHand > 0.999) reachAssist(RCLAV, RARM, wrist, reachR);
    solveLimb(skel, pose, fkS, 'rightHand', wrist, 0, wHand, poleR, 0, Hd, 0, wHand, armLim);
    // the weapon follows the hand that got there (never floating): R' = Ha conj(Hd) R, grip on the actual palm point
    if (inHand) {
      qmulConjB(R4, 0, W, RHAND * 4, Hd, 0);
      const herr = 2 * Math.acos(clamp(Math.abs(R4[3]), 0, 1));
      out.stats.handTurn = herr;
      // drawing: the weapon leaves the mount only as the hand pulls it, so a mount the hand barely reaches never makes it jump
      const fw = state.draw === 'ready' ? 1 : smooth01((state.u - 0.32) / 0.3);
      const wr = (aimHold ? smooth01((herr - HAND_SLACK) / 0.3) : 1) * fw;
      if (wr > 0) { if (wr < 1) { qident(R5, 0); qslerp(R4, 0, R5, 0, R4, 0, wr); } qmul(tW, 3, R4, 0, tW, 3); qnorm(tW, 3); }
      wristFor(a, tW, weapon.grip, frP, 'right');      // where the wrist would be for the corrected rotation
      cp3(b, P, RHAND * 3); sub(c, b, a);
      madd(tW, tW, c, fw);
    }
    out.stats.palmGap[0] = Math.hypot(P[RHAND * 3] - wrist[0], P[RHAND * 3 + 1] - wrist[1], P[RHAND * 3 + 2] - wrist[2]);

    // --- support hand: the support socket, or the reload keys
    out.magazine.state = 'weapon';
    let supportCurl = CURLS[C.supportCurl ?? 'support'] ?? CURLS.support;
    const wL = clamp(follow(state.support, wSupport, 25, dt), 0, 1);
    settling ||= moving(state.support, wSupport);
    if (weapon.support || (rl.on && !melee)) {
      if (rl.on) {
        const keys = rl.keys;
        let i = 0; while (i < keys.length - 2 && keys[i + 1].u <= rl.u) i++;
        const k0 = keys[i], k1 = keys[i + 1];
        const s = smooth01((rl.u - k0.u) / Math.max(1e-4, k1.u - k0.u));
        reloadKey(a, R5, k0, tW, weapon, 'left'); cp3(d, a);
        reloadKey(b, Hl, k1, tW, weapon, 'left');
        for (let j = 0; j < 3; j++) wrist[j] = lerp(d[j], b[j], s);
        qslerp(Hl, 0, R5, 0, Hl, 0, s);
        // lift the arc between distant keys so the hand does not cut through the body
        const gap = Math.hypot(b[0] - d[0], b[1] - d[1], b[2] - d[2]);
        wrist[1] += Math.sin(Math.PI * s) * gap * 0.15; wrist[2] += Math.sin(Math.PI * s) * gap * 0.25;
        const ca = CURLS[k0.curl] ?? supportCurl, cb = CURLS[k1.curl] ?? supportCurl;
        supportCurl = blendCurls(ca, cb, s);
        // the magazine changes place at a key, except that a hand pulling it out of the well carries it at once
        out.magazine.state = k0.mag === 'weapon' && k1.mag === 'hand' ? 'hand' : k0.mag;
        poleFor(poleL, 1, wrist);
        reachAssist(LCLAV, LARM, wrist, reachL);
        solveLimb(skel, pose, fkS, 'leftHand', wrist, 0, 1, poleL, 0, Hl, 0, 1, armLim);
      } else if (wL > 0) {
        const frS = weapon.frames.support;
        wristFor(wrist, tW, weapon.support, frS, 'left');
        handRotation(Hl, 0, frames, 'left', Fc, 0, Dc, 0);
        poleFor(poleL, 1, wrist);
        if (wL > 0.999) reachAssist(LCLAV, LARM, wrist, reachL);
        solveLimb(skel, pose, fkS, 'leftHand', wrist, 0, wL, poleL, 0, Hl, 0, wL, armLim);
      }
      // measured only while the hand is meant to be there (a released support hand has no gap)
      out.stats.palmGap[1] = rl.on || wL > 0.5 ? Math.hypot(P[LHAND * 3] - wrist[0], P[LHAND * 3 + 1] - wrist[1], P[LHAND * 3 + 2] - wrist[2]) : 0;
    } else if (C.offGuard && wL > 0) {
      // one-handed melee: the free hand up as a guard in front of the chest (fist, back of the hand toward the opponent)
      const og = C.offGuard;
      torsoPoint(g, og.at);
      set3(a, og.F[0], og.F[1], og.F[2]); nrm(a); qrot(Fc, 0, W, UCHEST * 4, a, 0);
      set3(a, og.D[0], og.D[1], og.D[2]); nrm(a); qrot(Dc, 0, W, UCHEST * 4, a, 0);
      wristFromPalm(wrist, g, OFF_GUARD_FRAME, 'left');
      handRotation(Hl, 0, frames, 'left', Fc, 0, Dc, 0);
      poleFor(poleL, 1, wrist);
      solveLimb(skel, pose, fkS, 'leftHand', wrist, 0, wL, poleL, 0, Hl, 0, wL, armLim);
      out.stats.palmGap[1] = 0;
    } else out.stats.palmGap[1] = 0;

    // --- head during the reload: glance at the magazine well
    if (rl.on && tier.look && weapon.magWell) { tPoint(g, tW, weapon.magWell); lookAt(skel, pose, fkS, g, 0, wSpace * 0.75, 1.0); }

    // --- fingers
    if (inHand) {
      const tr = state.trigger.x;
      if (melee) curls('right', CURLS.fist, wHand);
      else curls('right', blendCurls(CURLS.firing, CURLS.trigger, clamp(tr, 0, 1)), wHand);
    } else curls('right', CURLS.open, wHand * 0.6);
    if (weapon.support || rl.on) curls('left', supportCurl, rl.on ? 1 : wL);
    else if (C.offGuard) curls('left', CURLS.fist, wL);

    // --- outputs
    out.weapon.state = inHand ? 'hand' : 'holster';
    out.weapon.position.set(tW.subarray(0, 3)); out.weapon.quaternion.set(tW.subarray(3, 7));
    const mw = weapon.muzzle ?? weapon.tip;
    tPoint(out.muzzle.position, tW, mw); tDir(out.muzzle.direction, tW, FWD_W);
    if (weapon.sightRear) { tPoint(out.sights.rear, tW, weapon.sightRear); tPoint(out.sights.front, tW, weapon.sightFront); }
    eye(out.eye);
    magazineOut(weapon, tW, rl);
    // rubric numbers: eye off the sight line, stock off the pocket, muzzle off the target
    if (weapon.sightRear) {
      sub(a, out.eye, out.sights.rear); tDir(e, tW, FWD_W);
      const t = dot(a, e); madd(b, out.sights.rear, e, t); out.stats.eyeGap = len(sub(c, out.eye, b));
    }
    if (weapon.stock) { tPoint(g, tW, weapon.stock); pocket(a, sAds.drop ?? 0); out.stats.stockGap = len(sub(c, g, a)); }
    sub(a, T, out.muzzle.position); nrm(a);
    out.stats.aimError = Math.acos(clamp(dot(a, out.muzzle.direction), -1, 1));

    const os = out.swing;
    os.kind = sw.on ? sw.kind : null; os.u = sw.on ? sw.u : 0; os.active = sw.on;
    os.contact = sw.on && sw.u >= sw.contact && sw.u <= sw.contactEnd; os.block = wBlock;
    out.ready = state.draw === 'ready' && !rl.on && !sw.on;
    out.drawing = state.draw === 'drawing'; out.holstering = state.draw === 'holstering';
    out.reloading = rl.on; out.reloadProgress = rl.on ? rl.u : 0;
    // busy until the weights settle too: a host that stops animating an idle body when the layer is not busy would
    // otherwise freeze the support hand halfway onto the gun after a draw
    out.busy = !out.ready || Boolean(settling);
    toCanonical(pose, canon);
    return out;
  }
  const new0 = v3(), new1 = v3();

  function finishEmpty(base, input, dt) {
    if (input.look && tier.look) lookAt(skel, pose, fkS, input.look, 0, 0.7, 1.0);
    out.weapon.state = 'none'; out.weapon.id = null; out.weapon.cls = null;
    out.magazine.state = 'none';
    out.swing.kind = null; out.swing.u = 0; out.swing.active = out.swing.contact = false; out.swing.block = 0;
    out.ready = false; out.busy = state.draw !== 'none'; out.reloading = false; out.drawing = false; out.holstering = false;
    out.stats.eyeGap = out.stats.stockGap = out.stats.aimError = 0;
    toCanonical(pose, canon);
    return out;
  }
  /**
   * Elbow pole: mostly where the elbow sits when the forearm runs along the hand's finger axis (Fc, set by wristFor /
   * reloadKey for this hand), so the wrist stays near neutral; the class style pole decides the rest (elbows down / out).
   */
  function poleFor(o, side, target) {
    const C = state.C, src = (state.stance === 'weaver' && C.weaver?.poles) ? C.weaver.poles : C.poles;
    set3(a, src[side][0], src[side][1], src[side][2]); nrm(a);
    qrot(o, 0, W, UCHEST * 4, a, 0);
    const lb = side === 0 ? skel.limbs.rightHand.b : skel.limbs.leftHand.b, sh = (side === 0 ? RARM : LARM) * 3;
    set3(b, target[0] - Fc[0] * lb - P[sh], target[1] - Fc[1] * lb - P[sh + 1], target[2] - Fc[2] * lb - P[sh + 2]);
    // only the part off the reach axis steers the bend
    set3(c, target[0] - P[sh], target[1] - P[sh + 1], target[2] - P[sh + 2]); nrm(c);
    madd(b, b, c, -dot(b, c)); const bl = len(b);
    if (bl > 1e-4) { const wv = POLE_FOLLOW; for (let i = 0; i < 3; i++) o[i] = o[i] * (1 - wv) + (b[i] / bl) * wv; }
    return nrm(o);
  }
  const curlTmp = new Float64Array(5);
  function blendCurls(x, y, s) { for (let i = 0; i < 5; i++) curlTmp[i] = lerp(x[i], y[i], s); return curlTmp; }
  function magazineOut(weapon, wt, rl) {
    const m = out.magazine;
    if (weapon.melee || !weapon.magWell) { m.state = 'none'; return; }
    if (m.state === 'hand') {
      // the magazine keeps the relation to the hand it has when seated in the reload's insertion key
      const ins = rl.ins;
      if (ins) {
        // seated magazine transform = weapon transform; hand transform at that key, weapon frame
        reloadKey(a, R5, ins, wt, weapon, 'left');     // wrist target and hand rotation for the insert key
        tMag.set(wt);
        tHand[0] = a[0]; tHand[1] = a[1]; tHand[2] = a[2]; qcopy(tHand, 3, R5, 0);
        // handToMag = inv(hand) * mag
        sub(b, tMag, tHand); qrotInv(c, 0, tHand, 3, b, 0);
        qmulConjA(R4, 0, tHand, 3, tMag, 3);
        // actual hand now
        qmul(m.quaternion, 0, W, LHAND * 4, R4, 0);
        qrot(d, 0, W, LHAND * 4, c, 0);
        m.position[0] = P[LHAND * 3] + d[0]; m.position[1] = P[LHAND * 3 + 1] + d[1]; m.position[2] = P[LHAND * 3 + 2] + d[2];
        return;
      }
    }
    m.position.set(wt.subarray(0, 3)); m.quaternion.set(wt.subarray(3, 7));
  }

  const api = {
    skel, state, out, update, equip, select, fire, reload, swing,
    setTier(t) { tier = weaponTier(t); return api; },
    setStance(s) { state.stance = s === 'weaver' ? 'weaver' : 'isosceles'; return api; },
    get tier() { return tier; },
    get weapon() { return state.weapon; },
  };
  if (opts.weapon) equip(opts.weapon);
  return api;
}

/**
 * Joint limits for armed poses: the humanoid profile with the wrist's ulnar deviation opened to 45 degrees (the
 * anatomical range; a firing grip sits in ulnar deviation because of the grip angle). Cached per skeleton.
 */
export const WEAPON_LIMIT_OVERRIDES = Object.freeze({ leftHand: Object.freeze({ side: [-45, 25] }) });
function weaponLimits(skel) {
  if (!skel._weaponLimits) Object.defineProperty(skel, '_weaponLimits', { value: createJointLimits(skel, { overrides: WEAPON_LIMIT_OVERRIDES }), enumerable: false });
  return skel._weaponLimits;
}
function wrapPi(x) { x = (x + Math.PI) % (2 * Math.PI); if (x < 0) x += 2 * Math.PI; return x - Math.PI; }
function hash(s) { let h = 2166136261; s = String(s); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
