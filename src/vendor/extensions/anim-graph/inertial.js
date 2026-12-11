// GameSystems anim-graph extension: inertialization (offset decay). On a transition the difference between the last
// output pose and the new source pose is captured per joint (axis + angle, with its angular velocity from the previous
// frame), and decays to zero with a quintic that matches position, velocity and acceleration at the switch and reaches
// zero with zero velocity/acceleration at the blend time (D. Bollo, "Inertialization", GDC 2018). Only the new source is
// evaluated during the blend, so any state can cut to any other - including an interrupted action - without a pop and
// without paying for two poses. Allocation-free after creation.
import { JOINT_COUNT } from './skeleton.js';
import { qmulConjB, qmul, qaxis, qtoAxisAngle, qcopy, len3 } from './math.js';

const K = 8; // per joint: axis xyz, x0, v0, A, B, C (a0 folded in)

function coeffs(o, i, x0, v0, T) {
  // x0 >= 0 by construction (angle); the offset must not grow at the start
  if (v0 > 0) v0 = 0;
  const a0 = Math.max(0, (-8 * v0 * T - 20 * x0) / (T * T));
  const T2 = T * T, T3 = T2 * T, T4 = T3 * T, T5 = T4 * T;
  o[i + 3] = x0; o[i + 4] = v0;
  o[i + 5] = -(a0 * T2 + 6 * v0 * T + 12 * x0) / (2 * T5);
  o[i + 6] = (3 * a0 * T2 + 16 * v0 * T + 30 * x0) / (2 * T4);
  o[i + 7] = -(3 * a0 * T2 + 12 * v0 * T + 20 * x0) / (2 * T3);
  return a0;
}
const evalQ = (A, B, C, a0, v0, x0, t) => (((A * t + B) * t + C) * t + a0 / 2) * t * t + v0 * t + x0;

export function createInertializer() {
  const j = new Float32Array((JOINT_COUNT + 1) * K), a0 = new Float32Array(JOINT_COUNT + 1);
  const dq = new Float32Array(4), dq2 = new Float32Array(4), ax = new Float32Array(3), off = new Float32Array(4);
  const rootV = new Float32Array(3);
  let T = 0, t = 0, active = false;
  return {
    get active() { return active; },
    get remaining() { return active ? Math.max(0, T - t) : 0; },
    /**
     * Start a blend: prev = last output pose, prevPrev = the output before it (null = zero velocity), next = the new
     * source pose this frame, dt = time between prevPrev and prev, blendTime in seconds.
     */
    start(prev, prevPrev, next, dt, blendTime) {
      if (!(blendTime > 0)) { active = false; return; }
      T = blendTime; t = 0; active = true;
      for (let i = 0; i < JOINT_COUNT; i++) {
        const o = i * K;
        qmulConjB(dq, 0, prev.q, i * 4, next.q, i * 4);          // offset: prev = dq * next
        const x0 = qtoAxisAngle(dq, 0, j, o);
        let v0 = 0;
        if (prevPrev && dt > 0 && x0 > 1e-5) {
          qmulConjB(dq2, 0, prevPrev.q, i * 4, next.q, i * 4);
          const x1 = qtoAxisAngle(dq2, 0, ax, 0);
          // project the previous offset on the current axis
          v0 = (x0 - x1 * (ax[0] * j[o] + ax[1] * j[o + 1] + ax[2] * j[o + 2])) / dt;
        }
        a0[i] = x0 > 1e-5 ? coeffs(j, o, x0, v0, T) : (j[o + 3] = 0, 0);
      }
      // root: one decaying offset along the displacement direction
      const o = JOINT_COUNT * K;
      let rx = prev.root[0] - next.root[0], ry = prev.root[1] - next.root[1], rz = prev.root[2] - next.root[2];
      const x0 = len3(rx, ry, rz);
      if (x0 > 1e-6) {
        j[o] = rx / x0; j[o + 1] = ry / x0; j[o + 2] = rz / x0;
        let v0 = 0;
        if (prevPrev && dt > 0) {
          for (let k = 0; k < 3; k++) rootV[k] = (prev.root[k] - prevPrev.root[k]) / dt;
          v0 = rootV[0] * j[o] + rootV[1] * j[o + 1] + rootV[2] * j[o + 2];
        }
        a0[JOINT_COUNT] = coeffs(j, o, x0, v0, T);
      } else j[o + 3] = 0;
    },
    cancel() { active = false; },
    /** Advance by dt and apply the decaying offsets onto `pose` (the current source pose) in place. */
    apply(pose, dt) {
      if (!active) return pose;
      t += dt;
      if (t >= T) { active = false; return pose; }
      for (let i = 0; i < JOINT_COUNT; i++) {
        const o = i * K, x0 = j[o + 3];
        if (x0 === 0) continue;
        const x = evalQ(j[o + 5], j[o + 6], j[o + 7], a0[i], j[o + 4], x0, t);
        qaxis(off, 0, j[o], j[o + 1], j[o + 2], x);
        qmul(pose.q, i * 4, off, 0, pose.q, i * 4);
      }
      const o = JOINT_COUNT * K;
      if (j[o + 3] !== 0) {
        const x = evalQ(j[o + 5], j[o + 6], j[o + 7], a0[JOINT_COUNT], j[o + 4], j[o + 3], t);
        pose.root[0] += j[o] * x; pose.root[1] += j[o + 1] * x; pose.root[2] += j[o + 2] * x;
      }
      return pose;
    },
  };
}
export { qcopy };
