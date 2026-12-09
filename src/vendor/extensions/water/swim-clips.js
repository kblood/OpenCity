// Procedural swim clips in the avatar clip format (a fallback until authored clips exist): front crawl, treading water,
// an underwater glide-and-kick, climbing a ladder and hauling out over an edge. Pure, deterministic functions of time that
// return a canonical Pose:
//   Pose = { joints: { <canonicalJoint>: [x, y, z, w] }, root: [x, y, z] }   (parent-relative rest deltas,
//   character frame +X left, +Y up, +Z forward).
// Clip context: { rig, speedScale } as made by the avatar extension's makeContext (rig = humanoid restGeometry). Only the
// arm needs rig data (its rest direction, so the clip works for A-pose and T-pose rigs); everything else is rotations.
//
// Placement: the game positions the character origin so the waterline sits WATERLINE[clip] x hipHeight above it.
// `swim` lies prone with the hips just under the surface, `tread` is upright with the shoulders clear, `dive` is fully under.
//
// `climb` is a one-shot on a fixed timeline (CLIMB_PHASES): reach for the edge, press up past it, bring a knee onto it,
// stand. The game moves the body on the same timeline so the hands stay on the edge (see CLIMB_PHASES). `ladder` loops
// hand over hand while the game raises the body up a ladder.
import { mirrorPose, qAxisAngle, qMul } from '../humanoid/index.js';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const rx = a => qAxisAngle([1, 0, 0], a);
const ry = a => qAxisAngle([0, 1, 0], a);
const rz = a => qAxisAngle([0, 0, 1], a);
const phaseOf = (t, T) => (((t % T) + T) % T) / T;
const smooth = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
const lerp = (a, b, s) => a + (b - a) * s;
const clamp01 = x => Math.min(1, Math.max(0, x));

/** Waterline height above the character origin, in hip heights, per clip. */
export const WATERLINE = Object.freeze({ swim: 1.12, tread: 1.42, dive: 3, climb: 1.3 });

/**
 * The haul-out's timeline (s), for the game to move the body in step with the clip. reach: the hands go up onto the edge
 * while the body stays in the water; press: the body rises until the shoulders are about 0.6 m over the edge (hips at it,
 * arms straight); knee: one knee comes up onto the edge and the body rises onto it; stand: the body steps forward and
 * straightens up.
 */
export const CLIMB_PHASES = Object.freeze({ reach: 0.25, press: 0.45, knee: 0.25, stand: 0.3 });
const CLIMB_DURATION = CLIMB_PHASES.reach + CLIMB_PHASES.press + CLIMB_PHASES.knee + CLIMB_PHASES.stand;

/**
 * Where the game holds the edge through a haul-out, in metres from the character origin: its height over the feet while
 * the hands reach for it (`reach`), when the press ends (`press`) and when the knee phase ends (`top`, the feet just
 * over it), and how far in front of the body's axis the hands land on it (`forward`). The clip reaches the hands to it,
 * so a game that moves the body between these heights on CLIMB_PHASES (steadily within each phase) keeps them on the edge.
 */
export const CLIMB_EDGE = Object.freeze({ reach: 1.5, press: 0.85, top: -0.06, forward: 0.45 });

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

/**
 * Two-bone reach in the body's sagittal plane: the swing and elbow bend that put the wrist `forward` and `up` (m) from
 * the shoulder, with the torso pitched forward by `pitch` and the arm abducted by `out` (rad; as arm() poses it: out
 * first, then the swing, the elbow flexing forward). Out of reach, the straight arm points at the target.
 */
function reachArm(ctx, forward, up, pitch, out) {
  const U = ctx.rig?.len?.leftUpperArm ?? 0.29, L = ctx.rig?.len?.leftLowerArm ?? 0.26;
  const co = Math.cos(out), want = Math.hypot(forward, up);
  // the wrist's distance from the shoulder in the sagittal plane grows with cos(bend): bisect for it
  const reachOf = c => Math.hypot(co * (U + L * c), L * Math.sqrt(Math.max(0, 1 - c * c)));
  let lo = -1, hi = 1;
  for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (reachOf(m) < want) lo = m; else hi = m; }
  const c = (lo + hi) / 2, bend = Math.acos(c);
  const behind = Math.atan2(L * Math.sin(bend), co * (U + L * c));   // the wrist's angle forward of the upper arm
  const phi = Math.atan2(forward, -up) + pitch;                       // the target's, from the torso's down axis
  return { swing: behind - phi, bend };
}

/** The shoulder's [forward, up] in the character frame with the root moved `forward` and the torso joints pitched. */
function shoulderAt(ctx, forward, pitches) {
  const h = ctx.rig?.heads;
  const chain = h && h.hips && h.spine && h.chest && h.upperChest && h.leftUpperArm
    ? [h.hips, h.spine, h.chest, h.upperChest, h.leftUpperArm].map(p => [p[1], p[2]])
    : [[0.98, 0], [1.08, 0], [1.22, 0], [1.34, 0], [1.42, -0.02]];
  let y = chain[0][0], z = chain[0][1] + forward, a = 0;
  for (let i = 1; i < chain.length; i++) {
    a += pitches[i - 1];
    const dy = chain[i][0] - chain[i - 1][0], dz = chain[i][1] - chain[i - 1][1];
    y += dy * Math.cos(a) - dz * Math.sin(a);
    z += dy * Math.sin(a) + dz * Math.cos(a);
  }
  return [z, y];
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
    // Arms scull forward and out just under the surface, elbows soft; legs egg-beater in opposite phase.
    return {
      root: [0, 0.02 * Math.sin(p * TAU * 2), 0],
      joints: {
        hips: rx(8 * DEG), spine: rx(4 * DEG), chest: rx(2 * DEG), upperChest: rx(0), neck: rx(-6 * DEG), head: rx(-6 * DEG),
        ...arm(ctx, 'left', { swing: -34 * DEG + 16 * DEG * s, out: 44 * DEG + 9 * DEG * c, bend: 52 * DEG, wrist: 14 * DEG * c }),
        ...arm(ctx, 'right', { swing: -34 * DEG - 16 * DEG * s, out: 44 * DEG - 9 * DEG * c, bend: 52 * DEG, wrist: -14 * DEG * c }),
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

// Hauling out over a wall, a ladder's top or a pool edge, on CLIMB_PHASES: the hands go up onto the edge in front and stay
// on it (a two-bone reach to where CLIMB_EDGE says the game holds the edge) while the body presses up past them, a knee
// comes up onto the edge with the other leg trailing, and the body stands. A one-shot: it holds its last frame, and the
// game ends the climb.
const climb = {
  name: 'climb', loop: false, duration: CLIMB_DURATION,
  timing: () => ({ duration: CLIMB_DURATION, speed: 0, stride: 0, velocity: [0, 0, 0] }),
  contacts: () => ({ left: 0, right: 0 }),
  sample(t, ctx) {
    const { reach, press, knee, stand } = CLIMB_PHASES;
    const t1 = reach, t2 = t1 + press, t3 = t2 + knee;
    const r = smooth(t / t1), pl = clamp01((t - t1) / press), s = smooth(pl), kl = clamp01((t - t2) / knee), k = smooth(kl);
    const u = smooth((t - t3) / stand);
    // the edge over the feet, as the game moves the body: held through the reach, then rising steadily
    const edge = t < t2 ? lerp(CLIMB_EDGE.reach, CLIMB_EDGE.press, pl) : lerp(CLIMB_EDGE.press, CLIMB_EDGE.top, kl);
    // the shoulders come forward over the hands as the body rises (elbows bending back, then locking out over the edge),
    // the torso leans further for the knee, then straightens
    const lean = t < t1 ? lerp(6, 10, r) : t < t2 ? lerp(10, 30, s) : t < t3 ? lerp(30, 40, k) : lerp(40, 5, u);
    const spineBend = lerp(6, 10, s) * (1 - u);
    const forward = t < t1 ? lerp(0.04, 0.1, r) : t < t2 ? 0.1 : t < t3 ? lerp(0.1, 0.18, k) : lerp(0.18, 0, u);
    const pitches = [lean * DEG, spineBend * DEG, 4 * DEG, 2 * DEG];
    const [shoulderZ, shoulderY] = shoulderAt(ctx, forward, pitches);
    const pitch = pitches[0] + pitches[1] + pitches[2] + pitches[3];
    // the hands go a little wider than the shoulders, elbows out, so they show beside the body from behind; they come
    // in as the arms straighten at the top of the press (abducted, a straight arm reaches less far down)
    const out = (t < t1 ? lerp(14, 30, r) : t < t2 ? lerp(30, 16, s) : t < t3 ? 16 : lerp(16, 9, u)) * DEG;
    const onEdge = reachArm(ctx, CLIMB_EDGE.forward - shoulderZ, edge + 0.05 - shoulderY, pitch, out);
    // the hands come up out of the water onto the edge, stay there, then drop to the sides as the body stands
    const from = { swing: -50 * DEG, bend: 34 * DEG }, rest = { swing: -4 * DEG, bend: 14 * DEG };
    const blend = (a, b, x) => ({ swing: lerp(a.swing, b.swing, x), bend: lerp(a.bend, b.bend, x) });
    const hands = t < t1 ? blend(from, onEdge, r) : t < t3 ? onEdge : blend(onEdge, rest, u);
    // the palm flat on the edge (the forearm's angle from straight down, back to level)
    const forearm = -hands.swing + hands.bend - pitch;
    const flat = Math.min(20 * DEG, Math.max(-75 * DEG, forearm - Math.PI / 2)) * 0.8;
    const wrist = t < t1 ? flat * r : t < t3 ? flat : flat * (1 - u);
    const armPose = { swing: hands.swing, out, bend: hands.bend, wrist };
    // legs: a gentle kick in the water, then the left knee up onto the edge with the right trailing, then standing
    const kick = t < t2 ? Math.sin(t * TAU * 1.6) * (1 - s) : 0;
    const lThigh = t < t2 ? -20 + 10 * kick : t < t3 ? lerp(-20, -100, k) : lerp(-100, -6, u);
    const lKnee = t < t2 ? 42 + 8 * kick : t < t3 ? lerp(42, 116, k) : lerp(116, 8, u);
    const rThigh = t < t2 ? 6 - 10 * kick : t < t3 ? lerp(6, 22, k) : lerp(22, 2, u);
    const rKnee = t < t2 ? 26 - 6 * kick : t < t3 ? lerp(26, 32, k) : lerp(32, 6, u);
    return {
      root: [0, 0, forward],
      joints: {
        hips: rx(pitches[0]), spine: rx(pitches[1]), chest: rx(pitches[2]), upperChest: rx(pitches[3]),
        neck: rx(lerp(-16, -4, u) * DEG), head: rx(lerp(-10, -4, u) * DEG),
        ...arm(ctx, 'left', armPose), ...arm(ctx, 'right', armPose),
        ...leg('left', { thigh: lThigh * DEG, knee: lKnee * DEG, foot: 20 * DEG, spread: 5 * DEG }),
        ...leg('right', { thigh: rThigh * DEG, knee: rKnee * DEG, foot: lerp(36, 8, u) * DEG, spread: 4 * DEG }),
      },
    };
  },
};

// Climbing a ladder, facing it: hand over hand with the opposite foot (left hand and right knee up together), elbows in.
const ladder = {
  name: 'ladder', loop: true, duration: 1.1,
  timing: ctx => ({ duration: 1.1 / (ctx.speedScale ?? 1), speed: 0, stride: 0, velocity: [0, 0, 0] }),
  contacts: () => ({ left: 0, right: 0 }),
  sample(t, ctx) {
    const p = phaseOf(t, ladder.timing(ctx).duration);
    const s = Math.sin(p * TAU);
    return {
      root: [0, 0.03 * Math.cos(p * TAU * 2), 0.04],
      joints: {
        hips: rx(4 * DEG), spine: rx(3 * DEG), chest: rx(2 * DEG), upperChest: rx(0), neck: rx(-12 * DEG), head: rx(-8 * DEG),
        ...arm(ctx, 'left', { swing: (-138 - 22 * s) * DEG, out: 14 * DEG, bend: (58 - 30 * s) * DEG, wrist: -18 * DEG }),
        ...arm(ctx, 'right', { swing: (-138 + 22 * s) * DEG, out: 14 * DEG, bend: (58 + 30 * s) * DEG, wrist: -18 * DEG }),
        ...leg('left', { thigh: (-48 + 26 * s) * DEG, knee: (82 - 26 * s) * DEG, foot: 12 * DEG, spread: 4 * DEG }),
        ...leg('right', { thigh: (-48 - 26 * s) * DEG, knee: (82 + 26 * s) * DEG, foot: 12 * DEG, spread: 4 * DEG }),
      },
    };
  },
};

export const SWIM_CLIPS = Object.freeze({ swim, tread, dive, climb, ladder });
