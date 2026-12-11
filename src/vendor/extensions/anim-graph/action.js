// GameSystems anim-graph extension: the action runner - plays an action clip against a target's interaction anchors.
//
// An action clip (keyed.js bakes them) lives in an "action space": for vehicles the car's local frame (driver door at
// -X; the mirrored clip serves the other side). Its markers:
//   { type: 'align',   t, anchor, effector = 'root', axes = 'xz' | 'xyz' | 'y', yaw = false, from }  motion warping key
//   { type: 'contact', effector, anchor, t0, t1, t2, t3, offset?, pole?, grip?, rot? }     IK onto a (moving) anchor
//   { type: 'plant',   effector, t0, t1, t2, t3, space?, maxSlip? }  hold the effector where it was authored (feet stay
//                                                    on the ground while the root is warped up a truck step). space:
//                                                    'world' takes the authored point carried by the root warp (xz +
//                                                    yaw at t1, authored height), latches it in WORLD space at t1 and
//                                                    holds it there, so a foot on the road stays put while the action
//                                                    frame (a rolling car) moves on; past maxSlip metres (default 0.6)
//                                                    from where it was planted on the frame the plant lets go (the foot
//                                                    drags instead of over-stretching the leg)
//   { type: 'look',    anchor, t0, t1, t2, t3 }      head look-at
// Contact/plant/look weights ramp 0 -> 1 over [t0, t1], hold, and 1 -> 0 over [t2, t3] (smoothstep).
//
// At start() the runner measures, for each align marker, where the clip puts its effector at that time (baked effector
// tracks) and where the runtime anchor is, and turns the differences into a warp offset curve (warp.js). The character's
// actual start root becomes the first key, so an action can start from wherever locomotion left the character. Each
// update: sample pose + root motion, add the warp offset, place the root in the world through the action frame (the
// car's world transform, read every frame so a rolling car carries the action), then solve the contacts with two-bone
// IK (tier permitting), the grip curls and the look-at. Paired actions: a follower runner synced to a leader shares its
// clock and warp, and its root is pulled toward the leader's contact hand (createPairedAction).
//
// anchors: (name, out, offset) => boolean writes an action-space point. Allocation-free per update.
import { createPose, copyPose } from './pose.js';
import { sampleClip, sampleMotion, sampleCurve, sampleEffector, eventsBetween, EFFECTOR_INDEX } from './clip.js';
import { createFK, fk, JOINT_INDEX, JOINT_COUNT } from './skeleton.js';
import { solveLimb, lookAt, applyGrip, gripTable, handFrames, handRotation, createLimitIK } from './ik.js';
import { limitsFor } from './limits.js';
import { createInertializer } from './inertial.js';
import { createWarp } from './warp.js';
import { tierOf, tierAllowsIK } from './tiers.js';
import { smooth01, qyaw, qmul, qrot, qrotInv, wrapPi, clamp } from './math.js';

const ramp = (m, t) => (t <= m.t0 || t >= m.t3 ? 0 : t < m.t1 ? smooth01((t - m.t0) / Math.max(1e-6, m.t1 - m.t0))
  : t <= m.t2 ? 1 : 1 - smooth01((t - m.t2) / Math.max(1e-6, m.t3 - m.t2)));

/** Anchor provider from a plain { name: [x, y, z] | () => [x, y, z] } object (allocation only if a getter allocates). */
export function staticAnchors(map) {
  return (name, out, o = 0) => {
    let v = map[name];
    if (typeof v === 'function') v = v();
    if (!v) return false;
    out[o] = v[0]; out[o + 1] = v[1]; out[o + 2] = v[2];
    return true;
  };
}

/**
 * createActionRunner(skeleton, { tier, limits }) -> runner.
 *   limits: joint limits (limits.js createJointLimits; default the skeleton's limitsFor(), false = none). The tier picks the
 *     mode (tier.limits) and whether the contact IK solves inside them (tier.limitIK); update() ends with one clamp pass
 *     unless runner.deferLimits (an animator that clamps after its own IK sets it). runner.setLimits(on) toggles them.
 *   runner.start(clip, { anchors, frame: { position, quaternion } (world transform of action space, arrays read each
 *     update), from: { position, yaw } (world, current root), fromPose (current pose, for an inertialized entry),
 *     blend = 0.25, speed = 1, startAt = 0, onEvent(event), leader (paired follower), follow })
 *   runner.update(dt) -> runner   (pose: runner.pose, world root: runner.position + runner.quaternion)
 *   runner.cancel() ; runner.active ; runner.done ; runner.t ; runner.curve(name) ; runner.targets (debug)
 */
export function createActionRunner(skel, { tier = 'HIGH', limits = true } = {}) {
  let T = tierOf(tier);
  const JL = limits === false || limits == null ? null : limits === true ? limitsFor(skel) : limits;
  let limitsOn = !!JL, LV = JL ? JL.view(T.limits) : null;
  const lik = JL ? createLimitIK(LV) : null;
  const grabOffset = new Float32Array(3);
  const pose = createPose(), fkState = createFK(), inert = createInertializer(), warp = createWarp(24);
  const frames = handFrames(skel), grip = gripTable(skel, frames);
  const W4 = new Float32Array(4), M4 = new Float32Array(4), A3 = new Float32Array(3), B3 = new Float32Array(3), C3 = new Float32Array(3);
  const rootA = new Float32Array(4);                    // warped root in action space (x, y, z, yaw)
  const yawQ = new Float32Array(4), ROT = new Float32Array(4);
  const position = new Float32Array(3), quaternion = new Float32Array([0, 0, 0, 1]);
  const targets = Array.from({ length: 8 }, () => ({ name: '', effector: '', weight: 0, world: new Float32Array(3) }));
  let clip = null, t = 0, speed = 1, anchors = null, frame = null, onEvent = null, active = false, done = false;
  let leader = null, leaderClip = null, follow = null, followOffset = new Float32Array(3), targetCount = 0;
  const grabPoint = new Float32Array(3); // action-space position of this runner's `follow.joint` (read by a leader)
  // world-space plants: marker -> { set, p: world point } (allocated at start(), reused by update())
  const latches = new Map();
  let worldPlants = false;
  const PLANT_SLIP = 0.6, PLANT_FADE = 0.2;
  const PM4 = new Float32Array(4), PW4 = new Float32Array(4), PQ = new Float32Array(4), P3 = new Float32Array(3), D3 = new Float32Array(3);
  // world plant target: the authored point at t1, moved with the root warp at t1 (xz offset + yaw about the root), kept
  // on its authored height - so a car whose handle sits wider than the authoring car does not leave the foot behind
  function plantPoint(m, eff, out) {
    sampleEffector(clip, EFFECTOR_INDEX[eff], m.t1, out, 0);
    sampleMotion(clip, m.t1, PM4); warp.sample(m.t1, PW4);
    P3[0] = out[0] - PM4[0]; P3[1] = 0; P3[2] = out[2] - PM4[2];
    qyaw(PQ, 0, PW4[3]); qrot(D3, 0, PQ, 0, P3, 0);
    out[0] = PM4[0] + PW4[0] + D3[0]; out[2] = PM4[2] + PW4[2] + D3[2];
    return out;
  }

  // ---- action space <-> world / character frame ----
  function toWorld(out, p, po = 0) {        // action space point -> world
    if (!frame) { out[0] = p[po]; out[1] = p[po + 1]; out[2] = p[po + 2]; return out; }
    qrot(out, 0, frame.quaternion, 0, p, po);
    out[0] += frame.position[0]; out[1] += frame.position[1]; out[2] += frame.position[2];
    return out;
  }
  function toChar(out, p, po = 0) {         // action space point -> character frame of the warped root
    C3[0] = p[po] - rootA[0]; C3[1] = p[po + 1] - rootA[1]; C3[2] = p[po + 2] - rootA[2];
    qrotInv(out, 0, yawQ, 0, C3, 0);
    return out;
  }
  function fromChar(out, p, po = 0) {       // character frame -> action space
    qrot(out, 0, yawQ, 0, p, po);
    out[0] += rootA[0]; out[1] += rootA[1]; out[2] += rootA[2];
    return out;
  }
  function worldToAction(out, p) {
    if (!frame) { out[0] = p[0]; out[1] = p[1]; out[2] = p[2]; return out; }
    C3[0] = p[0] - frame.position[0]; C3[1] = p[1] - frame.position[1]; C3[2] = p[2] - frame.position[2];
    qrotInv(out, 0, frame.quaternion, 0, C3, 0);
    return out;
  }
  const frameYaw = () => {
    if (!frame) return 0;
    const q = frame.quaternion; // yaw of the frame's +Z projected on the ground plane
    const fx = 2 * (q[0] * q[2] + q[3] * q[1]), fz = 1 - 2 * (q[0] * q[0] + q[1] * q[1]);
    return Math.atan2(fx, fz);
  };

  function sampleRoot() {
    sampleMotion(clip, t, M4);
    const off = warp.sample(t, W4);
    rootA[0] = M4[0] + off[0]; rootA[1] = M4[1] + off[1]; rootA[2] = M4[2] + off[2]; rootA[3] = M4[3] + off[3];
  }
  function worldRoot() {
    qyaw(yawQ, 0, rootA[3]);
    toWorld(position, rootA, 0);
    if (frame) qmul(quaternion, 0, frame.quaternion, 0, yawQ, 0); else quaternion.set(yawQ);
  }
  function placeRoot() { sampleRoot(); worldRoot(); }
  function buildWarp(from) {
    warp.clear();
    const motion = M4;
    // start key: actual root vs authored root at the start time
    sampleMotion(clip, t, motion);
    let sx = 0, sz = 0, sy = 0, syaw = 0;
    if (from && T) {
      worldToAction(A3, from.position);
      sx = A3[0] - motion[0]; sy = A3[1] - motion[1]; sz = A3[2] - motion[2];
      syaw = wrapPi((from.yaw ?? 0) - frameYaw() - motion[3]);
    }
    // without a start root (an action that starts in place, e.g. seated) the first align marker sets the offset
    if (from) warp.add(t, sx, sy, sz, syaw);
    let dx = sx, dy = sy, dz = sz, dyaw = syaw;
    for (const m of clip.markers) {
      if (m.type !== 'align' || m.t < t) continue;
      if (!anchors(m.anchor, A3, 0)) continue;
      const eff = m.effector || 'root';
      if (eff === 'root') { sampleMotion(clip, m.t, M4); B3[0] = M4[0]; B3[1] = M4[1]; B3[2] = M4[2]; }
      else sampleEffector(clip, EFFECTOR_INDEX[eff], m.t, B3, 0);
      if (m.offset) { A3[0] += m.offset[0]; A3[1] += m.offset[1]; A3[2] += m.offset[2]; }
      const axes = m.axes || 'xz';
      const nx = axes.includes('x') ? A3[0] - B3[0] : dx, ny = axes.includes('y') ? A3[1] - B3[1] : (m.resetY ? 0 : dy), nz = axes.includes('z') ? A3[2] - B3[2] : dz;
      let nyaw = m.yaw ? 0 : dyaw;
      if (m.yawAnchor && anchors(m.yawAnchor, C3, 0)) { sampleMotion(clip, m.t, M4); nyaw = wrapPi(Math.atan2(C3[0], C3[2]) - M4[3]); }
      warp.add(m.t, nx, ny, nz, nyaw, m.from);
      dx = nx; dy = ny; dz = nz; dyaw = nyaw;
    }
  }

  const runner = {
    pose, position, quaternion, fk: fkState, targets, grabPoint, grabOffset,
    get active() { return active; }, get done() { return done; }, get t() { return t; }, get clip() { return clip; },
    get targetCount() { return targetCount; }, get tier() { return T; },
    get warpOffset() { return warp.sample(t, W4); },
    /** The active joint-limit view (null when off), its limit-aware IK state, and the deferred final clamp flag. */
    get limitView() { return limitsOn && LV && !LV.empty ? LV : null; }, get limitIK() { return limitsOn && T.limitIK && lik && !LV.empty ? lik : null; },
    deferLimits: false,
    /** With reportLimits = true the final clamp writes each joint's excess before clamping (rad) to limitReport (debug views). */
    reportLimits: false, limitReport: new Float32Array(JOINT_COUNT),
    setTier(x) { T = tierOf(x); if (JL) { LV = JL.view(T.limits); lik.setView(LV); } },
    setLimits(on) { limitsOn = !!on && !!JL; if (lik) lik.reset(); },
    start(c, opts = {}) {
      clip = c; t = opts.startAt ?? 0; speed = opts.speed ?? 1; anchors = opts.anchors || (() => false);
      frame = opts.frame || null; onEvent = opts.onEvent || null; leader = opts.leader || null; leaderClip = leader ? leader.clip : null; follow = opts.follow || null;
      active = true; done = false; followOffset.fill(0);
      worldPlants = opts.plants === 'world';
      for (const l of latches.values()) l.set = false;
      for (const m of clip.markers) if (m.type === 'plant' && (worldPlants || m.space === 'world') && !latches.has(m)) latches.set(m, { set: false, p: new Float32Array(3) });
      if (lik) lik.reset();
      if (leader) { leader._followers = leader._followers || []; }
      buildWarp(opts.from);
      // entry blend: inertialize from the outgoing pose
      sampleClip(clip, t, pose);
      placeRoot();   // the world root is valid from start, not only after the first update (a decimated tier reads it first)
      const blend = (opts.blend ?? 0.25) * T.blendScale;
      if (opts.fromPose && blend > 0) inert.start(opts.fromPose, opts.fromPose2 || null, pose, opts.dt || 1 / 60, blend); else inert.cancel();
      return runner;
    },
    cancel() { active = false; inert.cancel(); },
    curve(name, fallback = 0) { return clip ? sampleCurve(clip, name, t, fallback) : fallback; },
    /** Advance and solve. dt in seconds (scaled by speed). */
    update(dt) {
      if (!active) return runner;
      const t0 = t;
      // detach for good once the leader finishes or its runner moves on to another clip (attacker chains into enter)
      if (leader && (!leader.active || leader.done || leader.clip !== leaderClip)) leader = null;
      if (leader) t = leader.t; else t = clip.loop ? t + dt * speed : Math.min(clip.duration, t + dt * speed);
      if (onEvent && t > t0) eventsBetween(clip, t0, t, onEvent);
      if (t >= clip.duration && !clip.loop) done = true;
      sampleClip(clip, t, pose);
      inert.apply(pose, dt);
      // root: authored motion + warp (a follower warps to its own anchors; `follow` corrects what the pair disagrees on)
      sampleRoot();
      // follower: pulled toward the leader's hand (the offset the leader's contact could not absorb)
      // (kept after the leader detaches: the accumulated offset relaxes instead of popping)
      if (follow) {
        const w = leader ? ramp(follow, t) : 0;
        // integrate the gap the leader's hand could not close (hand vs. grab joint + the contact's grip offset), so an
        // out-of-reach pull drags the follower; relax slowly once released
        if (w > 0 && leader.handPoint) for (let k = 0; k < 3; k++) followOffset[k] += (leader.handPoint[k] - grabPoint[k] - leader.grabOffset[k]) * w * Math.min(1, dt * 10);
        else for (let k = 0; k < 3; k++) followOffset[k] *= Math.max(0, 1 - dt * 0.5);
        rootA[0] += followOffset[0]; rootA[1] += followOffset[1]; rootA[2] += followOffset[2];
      }
      worldRoot();
      // IK and contacts
      fk(skel, pose, fkState.W, fkState.P);
      targetCount = 0;
      for (const m of clip.markers) {
        if (m.type === 'align') continue;
        let w = ramp(m, t);
        if (w <= 0) { const l = m.type === 'plant' && latches.get(m); if (l) l.set = false; continue; }
        if (m.type === 'look') {
          if (!T.look || !anchors(m.anchor, A3, 0)) continue;
          toChar(B3, A3); lookAt(skel, pose, fkState, B3, 0, w * (m.weight ?? 1));
          note(m, A3, w); continue;
        }
        const eff = m.effector;
        if (!tierAllowsIK(T, eff)) { if (m.grip != null && T.fingers) applyGrip(pose, grip, eff.startsWith('left') ? 'left' : 'right', m.grip, w); continue; }
        let have = false;
        if (m.type === 'plant') {
          const l = (worldPlants || m.space === 'world') && frame ? latches.get(m) : null;
          if (l) plantPoint(m, eff, A3); else sampleEffector(clip, EFFECTOR_INDEX[eff], m.t1, A3, 0);
          have = true;
          if (l) {
            // ramping in: the warped authored (frame-carried) point; from t1 on: the latched world point, back in action space
            if (!l.set && t >= m.t1) { toWorld(l.p, A3, 0); l.set = true; }
            if (l.set) {
              worldToAction(B3, l.p);
              const slip = Math.hypot(B3[0] - A3[0], B3[2] - A3[2]), max = m.maxSlip ?? PLANT_SLIP;
              if (slip > max) w *= clamp(1 - (slip - max) / PLANT_FADE, 0, 1);
              A3[0] = B3[0]; A3[1] = B3[1]; A3[2] = B3[2];
              if (w <= 0) continue;
            }
          }
        }
        else if (m.anchor === '@grab' && m.source) {
          const src = m.source();
          if (src) { A3.set(src.grabPoint); have = true; if (m.offset && eff === runner._handName) runner.grabOffset.set(m.offset); }
        }
        else have = anchors(m.anchor, A3, 0);
        if (!have) continue;
        if (m.offset) { A3[0] += m.offset[0]; A3[1] += m.offset[1]; A3[2] += m.offset[2]; }
        toChar(B3, A3);
        let rot = null;
        if (m.rot && eff.endsWith('Hand')) {
          // rot: [fingersDir, backDir] in action space -> character frame
          qrotInv(C3, 0, yawQ, 0, m.rot[0], 0); A3.set(C3); qrotInv(C3, 0, yawQ, 0, m.rot[1], 0);
          handRotation(ROT, 0, frames, eff.startsWith('left') ? 'left' : 'right', A3, 0, C3, 0); rot = ROT;
        }
        solveLimb(skel, pose, fkState, eff, B3, 0, w * (m.weight ?? 1), m.pole || null, 0, rot, 0, w * (m.weight ?? 1), runner.limitIK);
        if (m.grip != null && T.fingers) applyGrip(pose, grip, eff.startsWith('left') ? 'left' : 'right', m.grip, w);
        fromChar(A3, B3); note(m, A3, w);
      }
      // joint limits: one clamp pass over what the inertialized entry, look-at and contacts produced (deferred to an
      // animator's own pass when it wraps this runner); FK is refreshed only when the clamp changed something
      const lv = runner.limitView;
      if (lv && !runner.deferLimits && lv.apply(pose, runner.reportLimits ? runner.limitReport : null) > 0) fk(skel, pose, fkState.W, fkState.P);
      // points other runners read: this runner's grab joint and contact hand (action space)
      if (runner._grabJoint != null) { const j = runner._grabJoint * 3; fromChar(grabPoint, fkState.P, j); }
      if (runner._handJoint != null) { const j = runner._handJoint * 3; runner.handPoint = runner.handPoint || new Float32Array(3); fromChar(runner.handPoint, fkState.P, j); }
      return runner;
    },
    /** Expose a joint's action-space position as grabPoint (a leader's '@grab' contact target). */
    exposeGrab(jointName) { runner._grabJoint = JOINT_INDEX[jointName]; return runner; },
    /** Expose a hand's action-space position as handPoint (what a follower is pulled toward). */
    exposeHand(jointName) { runner._handJoint = JOINT_INDEX[jointName]; runner._handName = jointName; runner.handPoint = new Float32Array(3); return runner; },
    toWorld,
  };
  function note(m, actionPoint, w) {
    if (targetCount >= targets.length) return;
    const d = targets[targetCount++];
    d.name = m.anchor || m.type; d.effector = m.effector || 'head'; d.weight = w;
    toWorld(d.world, actionPoint, 0);
  }
  return runner;
}

/**
 * Paired action: leader and follower share one timeline and one anchor frame (each warps to its own anchors). The leader's contact marked
 * anchor '@grab' targets the follower's exposed joint (e.g. the victim's upper chest); the follower's root is pulled
 * toward the leader's hand by `follow` ({ t0, t1, t2, t3 } weights). Update the leader first each frame.
 */
export function createPairedAction(leaderRunner, followerRunner, { leaderClip, followerClip, grabJoint = 'upperChest', hand = 'rightHand',
  follow = null, ...common }) {
  followerRunner.exposeGrab(grabJoint);
  leaderRunner.exposeHand(hand);
  for (const m of leaderClip.markers) if (m.anchor === '@grab') m.source = () => followerRunner;
  return {
    start(opts = {}) {
      leaderRunner.start(leaderClip, { ...common, ...opts.leader });
      followerRunner.start(followerClip, { ...common, ...opts.follower, leader: leaderRunner, follow: follow ?? followerClip.meta?.follow ?? null });
    },
    update(dt) { leaderRunner.update(dt); followerRunner.update(dt); },
    get done() { return leaderRunner.done; },
  };
}
export { copyPose, clamp };
