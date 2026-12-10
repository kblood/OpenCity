import { addPose, bakeKeyed, blendPose, canonicalTarget, createFK, createPose, createSkeleton, fk, fromCanonical,
  identityPose, JOINT_INDEX, limitsFor, MASKS, qeuler, sampleClip, toCanonical } from '../anim-graph/index.js';
import { MELEE_TIERS, MOVES } from './controller.js';

const stance = {
  pelvis: [0, .908, 0],
  lh: [.19, 1.49, .36], rh: [-.16, 1.46, .26],
  lhPole: [.12, -1, -.28], rhPole: [-.12, -1, -.28],
  lf: [.145, .082, .17], rf: [-.16, .082, -.15],
  spine: [.08, -.22, 0], hip: [0, 0], head: [-.05, .18],
  lfYaw: .03, rfYaw: -.26, rfPitch: 0, gripL: 1, gripR: 1,
};
const shots = {
  jab: [
    [.09, { lh: [.23, 1.45, .26], spine: [.06, -.12, -.04] }],
    [.172, { lh: [.13, 1.42, .69], spine: [.14, -.35, -.04] }],
    [.24, { lh: [.17, 1.42, .48], spine: [.12, -.31, -.01] }],
  ],
  cross: [
    [.13, { rh: [-.29, 1.37, .14], spine: [.04, -.40, .05] }],
    [.234, { rh: [-.07, 1.40, .69], spine: [.16, .48, .07], lh: [.19, 1.46, .28], rfYaw: .17 }],
    [.31, { rh: [.02, 1.37, .51], spine: [.17, .40, .07], rfYaw: .05 }],
  ],
  hook: [
    [.18, { lh: [.44, 1.37, .23], lhPole: [.85, -.13, -.30], spine: [.04, .27, -.08] }],
    [.302, { lh: [.12, 1.44, .54], lhPole: [.94, -.18, -.20], spine: [.11, -.28, -.05] }],
    [.39, { lh: [-.13, 1.37, .42], lhPole: [.91, -.32, -.27], spine: [.12, -.52, .03] }],
  ],
  kick: [
    [.21, { rf: [-.19, .45, .31], rh: [-.30, 1.38, .17], spine: [-.12, .18, -.13] }],
    [.381, { rf: [-.16, .81, .73], rfPitch: -.64, pelvis: [0, .86, 0], spine: [-.27, .16, -.12] }],
    [.49, { rf: [-.18, .42, .31], rfPitch: -.30, spine: [-.09, .08, -.08] }],
  ],
  whip: [
    [.16, { rh: [-.36, 1.58, .08], rhPole: [-.83, -.36, -.20], spine: [.03, -.35, .05], gripR: .75 }],
    [.287, { rh: [0, 1.42, .56], rhPole: [-.82, -.34, -.22], spine: [.11, .38, -.06], gripR: .75 }],
    [.37, { rh: [.23, 1.25, .38], spine: [.15, .53, .02], gripR: .75 }],
  ],
  takedown: [
    [.21, { pelvis: [0, .74, 0], lf: [.19, .082, .30], rh: [-.34, 1.24, .14], spine: [.26, -.30, -.07] }],
    [.4, { pelvis: [0, .61, 0], lf: [.19, .082, .30], rh: [-.12, .61, .74], lh: [.23, .95, .29],
      spine: [.64, .24, .04], head: [.23, -.15] }],
    [.53, { pelvis: [0, .67, 0], lf: [.19, .082, .28], rh: [-.17, .72, .49], spine: [.36, .12, 0] }],
  ],
  dodge: [
    [.12, { pelvis: [0, .85, 0], lf: [.29, .16, .18], rf: [-.20, .082, -.16],
      spine: [.13, -.18, -.19], lh: [.21, 1.39, .33], rh: [-.18, 1.39, .27] }],
    [.23, { pelvis: [0, .84, 0], lf: [.29, .082, .18], spine: [.14, -.17, -.15] }],
  ],
};

const down = { pelvis: [0, .46, 0], spine: [.58, .08, -.13], hip: [.15, .10],
  lf: [.20, .082, .30], rf: [-.21, .13, -.39], rfPitch: .65,
  lh: [.26, .25, .44], rh: [-.23, .42, .33], head: [.30, -.12] };
const brace = { lh: [.28, 1.36, .36], rh: [-.25, 1.36, .28], spine: [-.10, -.11, -.10] };
const guard = { lh: [.16, 1.53, .31], rh: [-.14, 1.49, .29], spine: [.10, -.16, .02], head: [.03, .13] };
const cover = { pelvis: [0, .80, 0], spine: [.27, .03, -.12], head: [.16, 0],
  lh: [.19, 1.43, .30], rh: [-.23, 1.39, .24], lf: [.17, .082, .10], rf: [-.17, .082, -.14], gripL: .24, gripR: .24 };
const points = ['pelvis', 'lh', 'rh', 'lf', 'rf'];
const full = new Set(['kick', 'takedown', 'dodge', 'down', 'recover']);
const feet = ['leftFoot', 'rightFoot', 'leftToes', 'rightToes'].map(name => JOINT_INDEX[name] * 3 + 1);
const knees = ['leftLowerLeg', 'rightLowerLeg'].map(name => JOINT_INDEX[name] * 3 + 1);

/** Samples a masked layer over the host locomotion pose. Bakes each observed move once per rig. */
export function createMeleePose(rig) {
  const skeleton = createSkeleton(rig);
  const limits = limitsFor(skeleton).view('all');
  const heightScale = skeleton.hipHeight / .93;
  const fkState = createFK();
  const movingMask = new Float32Array(MASKS.upperBody.length);
  const clips = new Map();
  const base = createPose(), overlay = createPose(), additive = createPose(), output = canonicalTarget();
  let lastKind, lastSample = -Infinity, clock = 0, weight = 0;

  function clip(kind) {
    if (clips.has(kind)) return clips.get(kind);
    const move = MOVES[kind];
    const duration = move?.duration ?? 1;
    const motion = shots[kind] ?? {
      ready: [[0, stance], [1, stance]], guard: [[0, guard], [1, guard]],
      cover: [[0, cover], [1, cover]], stagger: [[0, brace], [1, brace]],
      down: [[0, stance], [1, down]],
      recover: [[0, down], [.48, { pelvis: [0, .58, 0], spine: [.43, .04, 0],
        lf: [.20, .082, .34], rf: [-.21, .11, -.26], rfPitch: .38,
        lh: [.24, .65, .35], rh: [-.25, .81, .22] }], [1, stance]],
    }[kind];
    const frames = move ? [[0, stance], ...motion, [duration, stance]] : motion;
    const keys = frames.map(([t, data]) => {
      const key = { ...stance, ...data, t };
      for (const point of points) key[point] = key[point].map(value => value * heightScale);
      // Grounded ankle keys are measured from each rig's own neutral sole height.
      key.lf[1] += skeleton.heads[feet[0]] - .082 * heightScale;
      key.rf[1] += skeleton.heads[feet[1]] - .082 * heightScale;
      return key;
    });
    const baked = bakeKeyed(skeleton, { name: kind, keys, events: move?.events, mirror: kind === 'dodge', fps: 45 });
    clips.set(kind, baked);
    return baked;
  }

  return (pose, { action, blocking, ready, covering, staggered, reaction, collapse, offsets, moving = 0, airborne }, dt, tier) => {
    const kind = reaction === 'downed' ? 'down' : reaction === 'recovering' ? 'recover' :
      action?.kind ?? (staggered ? 'stagger' : blocking ? 'guard' : ready ? 'ready' : covering ? 'cover' : null);
    clock += dt;
    const flinch = tier === 'HIGH' && offsets && Object.keys(offsets).length;
    if (!kind && weight <= 0 && !flinch) return null;
    weight = kind ? Math.min(1, weight + dt * 15) : Math.max(0, weight - dt * 12);
    if (!weight && !flinch) return null;
    if (kind && (kind !== lastKind || clock - lastSample >= 1 / MELEE_TIERS[tier].poseHz - .001)) {
      const t = kind === 'down' ? collapse : kind === 'recover' ? 1 - collapse : action?.t ?? 0;
      const baked = clip(kind);
      sampleClip(action?.side < 0 && baked.mirrored ? baked.mirrored : baked, t, overlay);
      lastKind = kind;
      lastSample = clock;
    }
    fromCanonical(base, pose);
    if (weight) {
      let mask = null;
      if (airborne) mask = MASKS.upperBody;
      else if (moving && !full.has(lastKind)) {
        for (let i = 0; i < movingMask.length; i++) movingMask[i] = 1 - moving * (1 - MASKS.upperBody[i]);
        mask = movingMask;
      }
      blendPose(base, base, overlay, weight, mask);
    }
    if (flinch) {
      identityPose(additive);
      for (const [joint, angles] of Object.entries(offsets)) qeuler(additive.q, JOINT_INDEX[joint] * 4, ...angles);
      addPose(base, base, additive, .8, MASKS.upperBody);
    }
    limits.apply(base);
    if (weight && !airborne) {
      // Correct sole clearance after the IK bake, interpolation and final clamp.
      fk(skeleton, base, fkState.W, fkState.P);
      let floor = Infinity;
      for (const y of feet) floor = Math.min(floor, fkState.P[y] - skeleton.heads[y]);
      for (const y of knees) floor = Math.min(floor, fkState.P[y] - .07 * heightScale);
      base.root[1] -= Math.min(0, floor);
    }
    return toCanonical(base, output);
  };
}
