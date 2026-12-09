// GameSystems anim-graph extension: flat pose buffers and the blend operators layers use.
// A pose is { q: Float32Array(JOINT_COUNT * 4), root: Float32Array(3) }: q = parent-relative character-frame deltas
// (the canonical humanoid pose of humanoid/canonical.js, identity = rest), root = pelvis translation from the rest
// placement (canonical pose.root). Every operator writes into a caller-owned pose and allocates nothing.
import { JOINT_COUNT, JOINT_NAMES, JOINT_INDEX, MIRROR_INDEX } from './skeleton.js';
import { qnlerp, qslerp, qident, qmul, qmulConjA, qcopy } from './math.js';

export function createPose() {
  const q = new Float32Array(JOINT_COUNT * 4);
  for (let i = 3; i < q.length; i += 4) q[i] = 1;
  return { q, root: new Float32Array(3) };
}
export function identityPose(p) { p.q.fill(0); for (let i = 3; i < p.q.length; i += 4) p.q[i] = 1; p.root.fill(0); return p; }
export function copyPose(dst, src) { dst.q.set(src.q); dst.root.set(src.root); return dst; }

/**
 * out = blend(a, b, w) per joint (shortest-arc nlerp), scaled per joint by mask (Float32Array(JOINT_COUNT + 1), the
 * last entry weights pose.root). out may alias a or b.
 */
export function blendPose(out, a, b, w, mask = null) {
  if (w <= 0) { if (out !== a) copyPose(out, a); return out; }
  for (let i = 0; i < JOINT_COUNT; i++) {
    const t = mask ? w * mask[i] : w;
    if (t <= 0) { if (out !== a) qcopy(out.q, i * 4, a.q, i * 4); continue; }
    if (t >= 1) { qcopy(out.q, i * 4, b.q, i * 4); continue; }
    qnlerp(out.q, i * 4, a.q, i * 4, b.q, i * 4, t);
  }
  const tr = mask ? w * mask[JOINT_COUNT] : w;
  for (let k = 0; k < 3; k++) out.root[k] = a.root[k] + (b.root[k] - a.root[k]) * tr;
  return out;
}

/** out = base with the additive delta pose applied (out_j = base_j * slerp(I, add_j, w * mask_j); root adds). */
const ID = new Float32Array([0, 0, 0, 1]);
const tmp = new Float32Array(4);
export function addPose(out, base, add, w, mask = null) {
  for (let i = 0; i < JOINT_COUNT; i++) {
    const t = mask ? w * mask[i] : w, o = i * 4;
    if (t <= 0 || (add.q[o] === 0 && add.q[o + 1] === 0 && add.q[o + 2] === 0)) { if (out !== base) qcopy(out.q, o, base.q, o); continue; }
    if (t === 1) qcopy(tmp, 0, add.q, o); else qslerp(tmp, 0, ID, 0, add.q, o, t);
    qmul(out.q, o, base.q, o, tmp, 0);
  }
  const tr = mask ? w * mask[JOINT_COUNT] : w;
  for (let k = 0; k < 3; k++) out.root[k] = base.root[k] + add.root[k] * tr;
  return out;
}

/** Additive delta: out_j = conj(ref_j) * src_j, root = src.root - ref.root (so addPose(ref, out) == src). */
export function diffPose(out, src, ref) {
  for (let i = 0; i < JOINT_COUNT; i++) qmulConjA(out.q, i * 4, ref.q, i * 4, src.q, i * 4);
  for (let k = 0; k < 3; k++) out.root[k] = src.root[k] - ref.root[k];
  return out;
}

/** Mirror across the sagittal plane: left <-> right joints, rotations (x, -y, -z, w), root x flipped. out must not alias src. */
export function mirrorPose(out, src) {
  for (let i = 0; i < JOINT_COUNT; i++) {
    const m = MIRROR_INDEX[i] * 4, o = i * 4;
    out.q[m] = src.q[o]; out.q[m + 1] = -src.q[o + 1]; out.q[m + 2] = -src.q[o + 2]; out.q[m + 3] = src.q[o + 3];
  }
  out.root[0] = -src.root[0]; out.root[1] = src.root[1]; out.root[2] = src.root[2];
  return out;
}

/** Canonical pose object ({ joints: { name: [x,y,z,w] }, root }) -> flat pose. Absent joints = rest. */
export function fromCanonical(out, pose) {
  identityPose(out);
  const joints = pose?.joints || {};
  for (const name in joints) { const i = JOINT_INDEX[name]; if (i !== undefined) qcopy(out.q, i * 4, joints[name]); }
  if (pose?.root) out.root.set(pose.root);
  return out;
}

/**
 * Flat pose -> canonical pose object. Pass `target` (from canonicalTarget()) to reuse its arrays: allocation-free,
 * the object stays valid and is overwritten by the next call.
 */
export function toCanonical(src, target = canonicalTarget()) {
  for (let i = 0; i < JOINT_COUNT; i++) {
    const a = target.joints[JOINT_NAMES[i]], o = i * 4;
    a[0] = src.q[o]; a[1] = src.q[o + 1]; a[2] = src.q[o + 2]; a[3] = src.q[o + 3];
  }
  target.root[0] = src.root[0]; target.root[1] = src.root[1]; target.root[2] = src.root[2];
  return target;
}
export function canonicalTarget() {
  const joints = {};
  for (const n of JOINT_NAMES) joints[n] = [0, 0, 0, 1];
  return { joints, root: [0, 0, 0] };
}

/** True when every quaternion and the root are finite (tests, debug asserts). */
export function poseFinite(p) {
  for (let i = 0; i < p.q.length; i++) if (!Number.isFinite(p.q[i])) return false;
  return Number.isFinite(p.root[0]) && Number.isFinite(p.root[1]) && Number.isFinite(p.root[2]);
}
export { qident };
