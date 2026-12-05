// GameSystems anim-graph extension: the canonical humanoid as flat arrays (joint indices, parents, rest heads) and
// allocation-free forward kinematics. Built once per body from the humanoid rest geometry (rig = restGeometry(heads),
// the ctx.rig the avatar clips use). Character frame: +X = the character's left, +Y up, +Z forward, metres.
import { JOINT_NAMES, PARENT } from '../humanoid/index.js';
import { qident, qmul, qrot } from './math.js';

export { JOINT_NAMES };
export const JOINT_COUNT = JOINT_NAMES.length;
export const JOINT_INDEX = Object.freeze(Object.fromEntries(JOINT_NAMES.map((n, i) => [n, i])));
export const PARENT_INDEX = Int16Array.from(JOINT_NAMES.map(n => (PARENT[n] ? JOINT_INDEX[PARENT[n]] : -1)));
export const MIRROR_INDEX = Int16Array.from(JOINT_NAMES.map(n =>
  JOINT_INDEX[n.startsWith('left') ? 'right' + n.slice(4) : n.startsWith('right') ? 'left' + n.slice(5) : n]));
export const J = n => JOINT_INDEX[n];

/** Limb chains: [upper, lower, end] joint indices, plus the hinge (rest bend axis, world) used to keep elbows/knees planar. */
export const LIMBS = Object.freeze({
  leftHand: { upper: J('leftUpperArm'), lower: J('leftLowerArm'), end: J('leftHand'), side: 'left', arm: true },
  rightHand: { upper: J('rightUpperArm'), lower: J('rightLowerArm'), end: J('rightHand'), side: 'right', arm: true },
  leftFoot: { upper: J('leftUpperLeg'), lower: J('leftLowerLeg'), end: J('leftFoot'), side: 'left', arm: false },
  rightFoot: { upper: J('rightUpperLeg'), lower: J('rightLowerLeg'), end: J('rightFoot'), side: 'right', arm: false },
});
export const EFFECTORS = Object.freeze(['leftHand', 'rightHand', 'leftFoot', 'rightFoot', 'hips', 'head']);

/**
 * Skeleton of one body. rig: restGeometry(heads) from the humanoid extension (or anything with heads/len/dir/axes).
 * Joints missing from rig.heads sit on their nearest present ancestor (zero-length bones).
 */
export function createSkeleton(rig) {
  const heads = new Float32Array(JOINT_COUNT * 3), offsets = new Float32Array(JOINT_COUNT * 3), present = new Uint8Array(JOINT_COUNT);
  for (let i = 0; i < JOINT_COUNT; i++) {
    const h = rig.heads[JOINT_NAMES[i]], p = PARENT_INDEX[i];
    if (h) { heads.set(h, i * 3); present[i] = 1; }
    else if (p >= 0) heads.set(heads.subarray(p * 3, p * 3 + 3), i * 3);
  }
  for (let i = 0; i < JOINT_COUNT; i++) {
    const p = PARENT_INDEX[i];
    for (let k = 0; k < 3; k++) offsets[i * 3 + k] = p >= 0 ? heads[i * 3 + k] - heads[p * 3 + k] : heads[i * 3 + k];
  }
  const limbs = {};
  for (const [name, L] of Object.entries(LIMBS)) {
    const a = rig.len[JOINT_NAMES[L.upper]], b = rig.len[JOINT_NAMES[L.lower]];
    const hinge = L.arm ? rig.axes[`${L.side}LowerArm`] : rig.axes[`${L.side}LowerLeg`] || [1, 0, 0];
    const restLen = Math.hypot(...[0, 1, 2].map(k => heads[L.end * 3 + k] - heads[L.upper * 3 + k]));
    limbs[name] = { ...L, a, b, hinge: Float32Array.from(hinge), restReach: restLen,
      upperDir: Float32Array.from(rig.dir[JOINT_NAMES[L.upper]]), lowerDir: Float32Array.from(rig.dir[JOINT_NAMES[L.lower]]) };
  }
  return {
    rig, heads, offsets, present, limbs,
    hipHeight: rig.hipHeight, legLength: rig.legLength, armLength: rig.armLength, height: rig.height,
  };
}

/**
 * Forward kinematics of a pose (pose.q parent-relative deltas, pose.root) into world (character-frame, rest-relative)
 * rotations W (J*4) and joint head positions P (J*3). Allocation-free.
 */
export function fk(skel, pose, W, P) {
  const q = pose.q, o = skel.offsets;
  for (let i = 0; i < JOINT_COUNT; i++) {
    const p = PARENT_INDEX[i], i4 = i * 4, i3 = i * 3;
    if (p < 0) {
      W[i4] = q[i4]; W[i4 + 1] = q[i4 + 1]; W[i4 + 2] = q[i4 + 2]; W[i4 + 3] = q[i4 + 3];
      P[i3] = o[i3] + pose.root[0]; P[i3 + 1] = o[i3 + 1] + pose.root[1]; P[i3 + 2] = o[i3 + 2] + pose.root[2];
    } else {
      qmul(W, i4, W, p * 4, q, i4);
      qrot(P, i3, W, p * 4, o, i3);
      P[i3] += P[p * 3]; P[i3 + 1] += P[p * 3 + 1]; P[i3 + 2] += P[p * 3 + 2];
    }
  }
}

/** FK of one subtree only (joint i and its descendants), after its pose rotation changed. JOINTS are parent-first. */
export function fkFrom(skel, pose, W, P, start) {
  const q = pose.q, o = skel.offsets;
  // descendants follow their parent in JOINT order, so one forward pass from `start` with a parent check suffices
  const mark = fkMark; mark.fill(0, 0, JOINT_COUNT); mark[start] = 1;
  for (let i = start; i < JOINT_COUNT; i++) {
    const p = PARENT_INDEX[i];
    if (i !== start && (p < 0 || !mark[p])) continue;
    mark[i] = 1;
    const i4 = i * 4, i3 = i * 3;
    if (p < 0) { qident(W, i4); qmul(W, i4, W, i4, q, i4); P[i3] = o[i3] + pose.root[0]; P[i3 + 1] = o[i3 + 1] + pose.root[1]; P[i3 + 2] = o[i3 + 2] + pose.root[2]; continue; }
    qmul(W, i4, W, p * 4, q, i4);
    qrot(P, i3, W, p * 4, o, i3);
    P[i3] += P[p * 3]; P[i3 + 1] += P[p * 3 + 1]; P[i3 + 2] += P[p * 3 + 2];
  }
}
const fkMark = new Uint8Array(JOINT_COUNT);

/** A reusable FK state for one skeleton. */
export const createFK = () => ({ W: new Float32Array(JOINT_COUNT * 4), P: new Float32Array(JOINT_COUNT * 3) });
