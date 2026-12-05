// Procedural swim clips in the avatar clip format (a fallback until authored clips exist): front crawl, treading water and
// an underwater glide-and-kick. Pure, deterministic functions of time that return a canonical Pose:
//   Pose = { joints: { <canonicalJoint>: [x, y, z, w] }, root: [x, y, z] }   (parent-relative rest deltas,
//   character frame +X left, +Y up, +Z forward).
// Clip context: { rig, speedScale } as made by the avatar extension's makeContext (rig = humanoid restGeometry). Only the
// arm needs rig data (its rest direction, so the clip works for A-pose and T-pose rigs); everything else is rotations.
//
// Placement: the game positions the character origin so the waterline sits WATERLINE[clip] x hipHeight above it.
// `swim` lies prone with the hips just under the surface, `tread` is upright with the shoulders clear, `dive` is fully under.
import { mirrorPose, qAxisAngle, qMul } from '../humanoid/index.js';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const rx = a => qAxisAngle([1, 0, 0], a);
const ry = a => qAxisAngle([0, 1, 0], a);
const rz = a => qAxisAngle([0, 0, 1], a);
const phaseOf = (t, T) => (((t % T) + T) % T) / T;
const smooth = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

/** Waterline height above the character origin, in hip heights, per clip. */
export const WATERLINE = Object.freeze({ swim: 1.12, tread: 1.55, dive: 3 });

function arm(ctx, side, { swing = 0, out = 10 * DEG, bend = 15 * DEG, wrist = 0 }) {
  const rig = ctx.rig;
  const d = rig?.dir?.leftUpperArm ?? [0.67, -0.74, 0];
  const restOut = Math.atan2(d[0], -d[1]);
  const axis = rig?.axes?.leftLowerArm ?? [0, 1, 0];
  const restBend = rig?.restBend?.leftLowerArm ?? 0;
  const joints = {
    leftUpperArm: qMul(rx(swing), rz(out - restOut)),
    leftLowerArm: qAxisAngle(axis, bend - restBend),
    leftHand: rx(wrist),
  };
  return side === 'left' ? joints : mirrorPose({ joints }).joints;
}

const leg = (side, { thigh = 0, knee = 0, foot = 0, spread = 0 }) => ({
  [`${side}UpperLeg`]: qMul(rx(thigh), rz(side === 'left' ? spread : -spread)),
  [`${side}LowerLeg`]: rx(knee),
  [`${side}Foot`]: rx(foot),
});

function crawlArm(p) {
  // p: 0 hand enters overhead, 0..0.5 pull under the body to the hip, 0.5..1 recovery over the water (high elbow).
  const swing = -Math.PI + TAU * p;
  const recovery = p > 0.5 ? Math.sin((p - 0.5) * TAU) : 0;
  const pull = p < 0.5 ? Math.sin(p * TAU) : 0;
  return { swing, out: (12 + 28 * recovery) * DEG, bend: (10 + 55 * pull + 70 * recovery) * DEG, wrist: -10 * DEG * pull };
}

const swim = {
  name: 'swim', loop: true, duration: 1.4,
  timing: ctx => { const d = 1.4 / (ctx.speedScale ?? 1); return { duration: d, speed: 1.25 * (ctx.speedScale ?? 1), stride: 0, velocity: [0, 0, 1.25 * (ctx.speedScale ?? 1)] }; },
  contacts: () => ({ left: 0, right: 0 }),
  sample(t, ctx) {
    const p = phaseOf(t, swim.timing(ctx).duration);
    const roll = 32 * DEG * Math.sin(p * TAU);
    const kick = Math.sin(p * TAU * 3);
    const breathe = smooth((Math.sin(p * TAU - 0.6) - 0.55) / 0.45);   // a breath to the side once a cycle
    const hips = qMul(rx(82 * DEG), ry(roll));
    return {
      root: [0, 0, -0.42],
      joints: {
        hips,
        spine: ry(-0.25 * roll), chest: ry(-0.2 * roll), upperChest: rx(-4 * DEG),
        neck: qMul(rx(-38 * DEG), ry(-0.4 * roll)), head: qMul(rx(-14 * DEG), ry(55 * DEG * breathe)),
        ...arm(ctx, 'left', crawlArm(p)),
        ...arm(ctx, 'right', crawlArm((p + 0.5) % 1)),
        ...leg('left', { thigh: 16 * DEG * kick, knee: (14 + 14 * Math.max(0, kick)) * DEG, foot: 48 * DEG, spread: 3 * DEG }),
        ...leg('right', { thigh: -16 * DEG * kick, knee: (14 + 14 * Math.max(0, -kick)) * DEG, foot: 48 * DEG, spread: 3 * DEG }),
      },
    };
  },
};

const tread = {
  name: 'tread', loop: true, duration: 1.1,
  timing: ctx => ({ duration: 1.1 / (ctx.speedScale ?? 1), speed: 0, stride: 0, velocity: [0, 0, 0] }),
  contacts: () => ({ left: 0, right: 0 }),
  sample(t, ctx) {
    const p = phaseOf(t, tread.timing(ctx).duration);
    const s = Math.sin(p * TAU), c = Math.cos(p * TAU);
    // Arms scull flat under the surface; legs egg-beater in opposite phase.
    return {
      root: [0, 0.02 * Math.sin(p * TAU * 2), 0],
      joints: {
        hips: rx(8 * DEG), spine: rx(4 * DEG), chest: rx(2 * DEG), upperChest: rx(0), neck: rx(-6 * DEG), head: rx(-6 * DEG),
        ...arm(ctx, 'left', { swing: -22 * DEG + 18 * DEG * s, out: 68 * DEG + 10 * DEG * c, bend: 40 * DEG, wrist: 12 * DEG * c }),
        ...arm(ctx, 'right', { swing: -22 * DEG - 18 * DEG * s, out: 68 * DEG - 10 * DEG * c, bend: 40 * DEG, wrist: -12 * DEG * c }),
        ...leg('left', { thigh: (-38 + 10 * s) * DEG, knee: (78 + 18 * c) * DEG, foot: 20 * DEG, spread: (18 + 8 * c) * DEG }),
        ...leg('right', { thigh: (-38 - 10 * s) * DEG, knee: (78 - 18 * c) * DEG, foot: 20 * DEG, spread: (18 - 8 * c) * DEG }),
      },
    };
  },
};

const dive = {
  name: 'dive', loop: true, duration: 1.8,
  timing: ctx => { const d = 1.8 / (ctx.speedScale ?? 1); return { duration: d, speed: 1.15 * (ctx.speedScale ?? 1), stride: 0, velocity: [0, 0, 1.15 * (ctx.speedScale ?? 1)] }; },
  contacts: () => ({ left: 0, right: 0 }),
  sample(t, ctx) {
    const p = phaseOf(t, dive.timing(ctx).duration);
    // Breaststroke-style pull (0..0.45), glide with arms forward (0.45..1); dolphin kick through the glide.
    const pull = p < 0.45 ? Math.sin((p / 0.45) * Math.PI) : 0;
    const sweep = p < 0.45 ? p / 0.45 : 0;
    const kick = Math.sin(p * TAU * 2);
    const armPose = { swing: -Math.PI + 0.15 + sweep * 2.2 * (1 - smooth((sweep - 0.7) / 0.3)), out: (8 + 70 * pull) * DEG, bend: (8 + 60 * pull) * DEG };
    return {
      root: [0, 0, -0.42],
      joints: {
        hips: rx((86 + 4 * kick) * DEG), spine: rx(-3 * DEG * kick), chest: rx(-2 * DEG * kick), upperChest: rx(0),
        neck: rx(-22 * DEG), head: rx(-10 * DEG),
        ...arm(ctx, 'left', armPose), ...arm(ctx, 'right', armPose),
        ...leg('left', { thigh: 14 * DEG * kick, knee: (18 + 16 * Math.max(0, kick)) * DEG, foot: 55 * DEG }),
        ...leg('right', { thigh: 14 * DEG * kick, knee: (18 + 16 * Math.max(0, kick)) * DEG, foot: 55 * DEG }),
      },
    };
  },
};

export const SWIM_CLIPS = Object.freeze({ swim, tread, dive });
