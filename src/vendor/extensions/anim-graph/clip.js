// GameSystems anim-graph extension: baked clips. Any pose source (the avatar extension's procedural clips, keyed action
// specs, a glTF track) is baked once per body into flat typed arrays; sampling is then a lerp between two frames and
// allocates nothing. A clip also carries:
//   motion   root trajectory (x, y, z, yaw) in its own space (action clips: the vehicle/anchor frame)
//   events   notifies on the timeline [{ name, t, data }] ('door_handle_grab', 'foot_plant_l', ...)
//   markers  interaction markers (motion warping, contact IK) - see action.js
//   curves   scalar channels (a door fraction, a grip curl) sampled like the pose
//   effectors baked positions (clip space, root motion applied) of hands, feet, hips and head: what motion warping
//            and contact IK compare runtime anchors against
import { JOINT_COUNT, JOINT_INDEX, EFFECTORS, createFK, fk } from './skeleton.js';
import { createPose, fromCanonical, mirrorPose } from './pose.js';
import { qnlerp, qrot, qyaw, wrapPi } from './math.js';

export const EFFECTOR_INDEX = Object.freeze(Object.fromEntries(EFFECTORS.map((n, i) => [n, i])));
const EFFECTOR_JOINT = Int16Array.from(EFFECTORS.map(n => JOINT_INDEX[n]));

/**
 * Bake a clip. sample(t, outPose) fills a flat pose (or returns a canonical { joints, root } object); motion(t) returns
 * [x, y, z, yaw] (clip space, default origin). skeleton: needed for effector tracks (createSkeleton). mirror: also bake
 * the left/right mirrored variant (clip.mirrored), for the other side of a car.
 */
export function bakeClip({ name, duration, fps = 30, loop = false, sample, motion = null, events = [], markers = [], curves = {},
  skeleton = null, speed = 0, meta = {}, mirror = false }) {
  if (!(duration > 0)) throw new Error(`bakeClip ${name}: duration must be > 0`);
  const frames = loop ? Math.max(2, Math.round(duration * fps)) : Math.max(2, Math.ceil(duration * fps) + 1);
  const step = loop ? duration / frames : duration / (frames - 1);
  const clip = {
    name, duration, fps: 1 / step, frames, loop, speed, meta,
    q: new Float32Array(frames * JOINT_COUNT * 4), root: new Float32Array(frames * 3), motion: new Float32Array(frames * 4),
    events: [...events].sort((a, b) => a.t - b.t), markers: markers.map(m => ({ ...m })), curves: {},
    effectors: skeleton ? new Float32Array(frames * EFFECTORS.length * 3) : null,
  };
  const pose = createPose(), fkState = skeleton ? createFK() : null, tmp = new Float32Array(3), yq = new Float32Array(4);
  let lastYaw = 0;
  for (let f = 0; f < frames; f++) {
    const t = f * step;
    const r = sample(t, pose);
    if (r && r !== pose && r.joints) fromCanonical(pose, r);
    clip.q.set(pose.q, f * JOINT_COUNT * 4); clip.root.set(pose.root, f * 3);
    const m = motion ? motion(t) : null;
    let yaw = m ? m[3] || 0 : 0;
    if (f > 0) yaw = lastYaw + wrapPi(yaw - lastYaw);   // unwrap so lerp never spins the long way
    lastYaw = yaw;
    clip.motion.set([m ? m[0] : 0, m ? m[1] : 0, m ? m[2] : 0, yaw], f * 4);
    if (skeleton) {
      fk(skeleton, pose, fkState.W, fkState.P);
      qyaw(yq, 0, yaw);
      for (let e = 0; e < EFFECTORS.length; e++) {
        qrot(tmp, 0, yq, 0, fkState.P, EFFECTOR_JOINT[e] * 3);
        const o = (f * EFFECTORS.length + e) * 3;
        clip.effectors[o] = tmp[0] + clip.motion[f * 4]; clip.effectors[o + 1] = tmp[1] + clip.motion[f * 4 + 1]; clip.effectors[o + 2] = tmp[2] + clip.motion[f * 4 + 2];
      }
    }
  }
  for (const [k, fn] of Object.entries(curves)) {
    const c = clip.curves[k] = new Float32Array(frames);
    for (let f = 0; f < frames; f++) c[f] = fn(f * step);
  }
  if (mirror) clip.mirrored = mirrorClip(clip);
  return clip;
}

/** Left/right mirror of a baked clip (pose, motion x/yaw, effectors x, left<->right effector and marker names). */
export function mirrorClip(clip) {
  const m = { ...clip, name: `${clip.name}:mirror`, q: new Float32Array(clip.q.length), root: new Float32Array(clip.root.length),
    motion: new Float32Array(clip.motion), effectors: clip.effectors ? new Float32Array(clip.effectors.length) : null,
    markers: clip.markers.map(mk => ({ ...mk, effector: swapSide(mk.effector) })), mirrored: null, isMirror: true, events: clip.events };
  const a = createPose(), b = createPose();
  for (let f = 0; f < clip.frames; f++) {
    a.q.set(clip.q.subarray(f * JOINT_COUNT * 4, (f + 1) * JOINT_COUNT * 4)); a.root.set(clip.root.subarray(f * 3, f * 3 + 3));
    mirrorPose(b, a);
    m.q.set(b.q, f * JOINT_COUNT * 4); m.root.set(b.root, f * 3);
    m.motion[f * 4] = -clip.motion[f * 4]; m.motion[f * 4 + 3] = -clip.motion[f * 4 + 3];
    if (clip.effectors) for (let e = 0; e < EFFECTORS.length; e++) {
      const src = (f * EFFECTORS.length + EFFECTOR_INDEX[swapSide(EFFECTORS[e])]) * 3, dst = (f * EFFECTORS.length + e) * 3;
      m.effectors[dst] = -clip.effectors[src]; m.effectors[dst + 1] = clip.effectors[src + 1]; m.effectors[dst + 2] = clip.effectors[src + 2];
    }
  }
  return m;
}
const swapSide = n => (typeof n !== 'string' ? n : n.startsWith('left') ? 'right' + n.slice(4) : n.startsWith('right') ? 'left' + n.slice(5) : n);

/** Frame index pair + fraction for time t (wraps when looping, clamps otherwise). Written into FR (shared scratch). */
const FR = { i0: 0, i1: 0, u: 0 };
function frameAt(clip, t) {
  let x;
  if (clip.loop) { const d = clip.duration; x = (((t % d) + d) % d) * clip.fps; }
  else x = Math.min(Math.max(t, 0), clip.duration) * clip.fps;
  let i0 = Math.floor(x), u = x - i0;
  if (clip.loop) { i0 %= clip.frames; FR.i1 = (i0 + 1) % clip.frames; }
  else { if (i0 >= clip.frames - 1) { i0 = clip.frames - 1; u = 0; } FR.i1 = Math.min(i0 + 1, clip.frames - 1); }
  FR.i0 = i0; FR.u = u;
  return FR;
}

/** Sample the pose at time t into out (flat pose). */
export function sampleClip(clip, t, out) {
  const { i0, i1, u } = frameAt(clip, t), q = clip.q, J4 = JOINT_COUNT * 4, a = i0 * J4, b = i1 * J4;
  if (u < 1e-6) { const o = out.q; for (let j = 0; j < J4; j++) o[j] = q[a + j]; }
  else for (let j = 0; j < J4; j += 4) qnlerp(out.q, j, q, a + j, q, b + j, u);
  for (let k = 0; k < 3; k++) out.root[k] = clip.root[i0 * 3 + k] + (clip.root[i1 * 3 + k] - clip.root[i0 * 3 + k]) * u;
  return out;
}
/** Root motion (x, y, z, yaw) at t into out[0..3]. Looping clips: within one cycle. */
export function sampleMotion(clip, t, out) {
  const { i0, i1, u } = frameAt(clip, t), m = clip.motion;
  for (let k = 0; k < 4; k++) out[k] = m[i0 * 4 + k] + (m[i1 * 4 + k] - m[i0 * 4 + k]) * u;
  return out;
}
export function sampleCurve(clip, name, t, fallback = 0) {
  const c = clip.curves[name];
  if (!c) return fallback;
  const { i0, i1, u } = frameAt(clip, t);
  return c[i0] + (c[i1] - c[i0]) * u;
}
/** Baked effector position (clip space) at t: effector = index or name of EFFECTORS. */
export function sampleEffector(clip, effector, t, out, oo = 0) {
  const e = typeof effector === 'number' ? effector : EFFECTOR_INDEX[effector], n = EFFECTORS.length;
  const { i0, i1, u } = frameAt(clip, t), E = clip.effectors;
  for (let k = 0; k < 3; k++) out[oo + k] = E[(i0 * n + e) * 3 + k] + (E[(i1 * n + e) * 3 + k] - E[(i0 * n + e) * 3 + k]) * u;
  return out;
}

/**
 * Calls cb(event) for every event with t in (t0, t1] in timeline order; looping clips wrap (t1 < t0 or several cycles).
 * Allocation-free. Returns the number fired.
 */
export function eventsBetween(clip, t0, t1, cb) {
  const ev = clip.events;
  if (!ev.length || t1 === t0) return 0;
  let n = 0;
  if (!clip.loop) {
    for (let i = 0; i < ev.length; i++) if (ev[i].t > t0 && ev[i].t <= t1) { cb(ev[i]); n++; }
    return n;
  }
  const d = clip.duration;
  let c0 = Math.floor(t0 / d), a = t0 - c0 * d;
  const total = t1 - t0;
  if (total <= 0) return 0;
  let left = total;
  while (left > 0) {
    const end = Math.min(d, a + left);
    for (let i = 0; i < ev.length; i++) if (ev[i].t > a && ev[i].t <= end) { cb(ev[i]); n++; }
    left -= end - a; a = 0;
    if (n > 64) break;
  }
  return n;
}

/**
 * Bake one of the avatar extension's procedural clips (CLIPS.walk, ...) for a body. ctx = makeContext(rig) from the
 * avatar clips. Foot contacts become 'foot_plant_l' / 'foot_plant_r' events (sync markers); timing().speed becomes
 * clip.speed (m/s of in-place travel) so blend spaces can match playback to root speed.
 */
export function fromAvatarClip(def, ctx, { skeleton = null, fps = 30, name = def.name } = {}) {
  const timing = def.timing(ctx), duration = timing.duration || def.duration;
  const events = [];
  if (def.contacts) {
    const N = Math.max(60, Math.round(duration * 240));
    let prev = def.contacts(0, ctx);
    for (let i = 1; i <= N; i++) {
      const t = (i / N) * duration, c = def.contacts(t, ctx);
      if (c.left >= 0.5 && prev.left < 0.5) events.push({ name: 'foot_plant_l', t });
      if (c.right >= 0.5 && prev.right < 0.5) events.push({ name: 'foot_plant_r', t });
      prev = c;
    }
  }
  for (const [k, t] of Object.entries(timing.events || {})) events.push({ name: k, t });
  return bakeClip({ name, duration, fps, loop: !!def.loop, skeleton, speed: timing.speed || 0, events,
    sample: t => def.sample(t, ctx), meta: { source: 'avatar', stride: timing.stride || 0 } });
}

/** A single static pose as a 2-frame clip (seated idle base, debug poses). */
export function poseClip(name, pose, { duration = 1, loop = true, skeleton = null } = {}) {
  return bakeClip({ name, duration, loop, skeleton, sample: (t, out) => { out.q.set(pose.q); out.root.set(pose.root); return out; } });
}
