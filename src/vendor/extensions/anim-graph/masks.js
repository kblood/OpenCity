// GameSystems anim-graph extension: per-bone layer masks. A mask is a Float32Array(JOINT_COUNT + 1) of weights 0..1
// (the last entry weights pose.root). Presets feather into the spine so an upper-body layer does not crease the waist.
import { JOINT_COUNT, JOINT_NAMES, JOINT_INDEX } from './skeleton.js';

const SIDE_PARTS = {
  arm: ['Shoulder', 'UpperArm', 'LowerArm', 'Hand'],
  fingers: ['Thumb', 'Index', 'Middle', 'Ring', 'Little'],
  leg: ['UpperLeg', 'LowerLeg', 'Foot', 'Toes'],
};
const isFinger = n => SIDE_PARTS.fingers.some(f => n.includes(f));
const sideOf = n => (n.startsWith('left') ? 'left' : n.startsWith('right') ? 'right' : null);
const partOf = n => n.replace(/^(left|right)/, '');

/** Mask from { jointName | group: weight } (groups: see GROUPS) plus `root`; unspecified joints get `fallback`. */
export function createMask(spec = {}, fallback = 0) {
  const m = new Float32Array(JOINT_COUNT + 1).fill(fallback);
  for (const [key, w] of Object.entries(spec)) {
    if (key === 'root') { m[JOINT_COUNT] = w; continue; }
    const group = GROUPS[key];
    if (group) { for (const n of group) m[JOINT_INDEX[n]] = w; continue; }
    const i = JOINT_INDEX[key];
    if (i === undefined) throw new Error(`createMask: unknown joint or group "${key}"`);
    m[i] = w;
  }
  return m;
}

/** Joint name lists by group. */
export const GROUPS = Object.freeze({
  leftArm: JOINT_NAMES.filter(n => sideOf(n) === 'left' && (SIDE_PARTS.arm.includes(partOf(n)) || isFinger(n))),
  rightArm: JOINT_NAMES.filter(n => sideOf(n) === 'right' && (SIDE_PARTS.arm.includes(partOf(n)) || isFinger(n))),
  leftFingers: JOINT_NAMES.filter(n => sideOf(n) === 'left' && isFinger(n)),
  rightFingers: JOINT_NAMES.filter(n => sideOf(n) === 'right' && isFinger(n)),
  leftLeg: JOINT_NAMES.filter(n => sideOf(n) === 'left' && SIDE_PARTS.leg.includes(partOf(n))),
  rightLeg: JOINT_NAMES.filter(n => sideOf(n) === 'right' && SIDE_PARTS.leg.includes(partOf(n))),
  spine: ['spine', 'chest', 'upperChest'],
  head: ['neck', 'head'],
});

/** Ready-made masks (frozen copies; clone with Float32Array.from to edit). */
export const MASKS = Object.freeze({
  full: createMask({}, 1),
  upperBody: createMask({ spine: 0.35, chest: 0.7, upperChest: 1, head: 1, leftArm: 1, rightArm: 1 }),
  lowerBody: createMask({ hips: 1, root: 1, leftLeg: 1, rightLeg: 1, spine: 0.65, chest: 0.3 }),
  legs: createMask({ leftLeg: 1, rightLeg: 1 }),
  arms: createMask({ leftArm: 1, rightArm: 1 }),
  leftArm: createMask({ leftArm: 1 }),
  rightArm: createMask({ rightArm: 1 }),
  head: createMask({ neck: 0.5, head: 1 }),
  fingers: createMask({ leftFingers: 1, rightFingers: 1 }),
});

/** w = a * b per entry (intersect), or max (union). */
export function combineMasks(a, b, mode = 'max') {
  const m = new Float32Array(JOINT_COUNT + 1);
  for (let i = 0; i <= JOINT_COUNT; i++) m[i] = mode === 'mul' ? a[i] * b[i] : Math.max(a[i], b[i]);
  return m;
}
export const invertMask = a => Float32Array.from(a, w => 1 - w);
