// GameSystems anim-graph extension: procedural additive layers (deltas applied on top of whatever the base and override
// layers produced): breathing, lean into acceleration/turns, weapon recoil, flinch. Each is a small damped state that
// writes an additive pose (identity where it does nothing). Allocation-free; zero cost when idle (settled() = true).
import { JOINT_INDEX as JI } from './skeleton.js';
import { identityPose } from './pose.js';
import { qeuler, qmul, clamp } from './math.js';

const spring = (s, target, k, d, dt) => { const a = (target - s.x) * k - s.v * d; s.v += a * dt; s.x += s.v * dt; };

/**
 * createAdditives() -> { breathe(rate, depth), lean(lateral, forward), recoil(strength), flinch(dirX, dirZ, strength),
 *   update(dt, outPose) -> outPose (additive delta), settled() }.
 * lean inputs are accelerations or turn rates in g-like units (1 = strong); recoil/flinch are impulses.
 */
export function createAdditives({ breathing = true } = {}) {
  let t = 0, rate = 0.25, depth = 1;
  const lat = { x: 0, v: 0 }, fwd = { x: 0, v: 0 }, rec = { x: 0, v: 0 }, flx = { x: 0, v: 0 }, flz = { x: 0, v: 0 };
  let latT = 0, fwdT = 0;
  const q = new Float32Array(4);
  const put = (pose, joint, pitch, yaw, roll) => {
    if (pitch === 0 && yaw === 0 && roll === 0) return;
    const o = JI[joint] * 4;
    qeuler(q, 0, pitch, yaw, roll);
    qmul(pose.q, o, pose.q, o, q, 0);
  };
  return {
    breathe(r = 0.25, d = 1) { rate = r; depth = d; },
    lean(lateral, forward) { latT = clamp(lateral, -1, 1); fwdT = clamp(forward, -1, 1); },
    recoil(strength = 1) { rec.v += 9 * strength; },
    flinch(dirX, dirZ, strength = 1) { flx.v += 7 * dirX * strength; flz.v += 7 * dirZ * strength; },
    settled() { return !breathing && Math.abs(lat.x) + Math.abs(fwd.x) + Math.abs(rec.x) + Math.abs(flx.x) + Math.abs(flz.x) < 1e-4 && latT === 0 && fwdT === 0; },
    update(dt, pose) {
      identityPose(pose);
      t += dt;
      spring(lat, latT, 40, 11, dt); spring(fwd, fwdT, 40, 11, dt);
      spring(rec, 0, 160, 18, dt); spring(flx, 0, 90, 14, dt); spring(flz, 0, 90, 14, dt);
      const b = breathing ? Math.sin(t * rate * 2 * Math.PI) * 0.018 * depth : 0;
      // breathing: chest rises, shoulders follow a little
      put(pose, 'chest', -b * 0.6, 0, 0); put(pose, 'upperChest', -b, 0, 0);
      put(pose, 'leftShoulder', 0, 0, b * 0.5); put(pose, 'rightShoulder', 0, 0, -b * 0.5);
      // lean: roll into turns, pitch into acceleration; head counter-rotates to stay level
      const L = lat.x * 0.14, F = fwd.x * 0.12;
      put(pose, 'spine', F * 0.5, 0, L * 0.5); put(pose, 'chest', F * 0.3, 0, L * 0.3); put(pose, 'head', -F * 0.5, 0, -L * 0.6);
      // recoil: upper chest and head kick back, right arm rises
      const R = rec.x * 0.12;
      put(pose, 'upperChest', -R, 0, 0); put(pose, 'head', -R * 0.7, 0, 0); put(pose, 'rightUpperArm', -R * 0.8, 0, 0); put(pose, 'leftUpperArm', -R * 0.5, 0, 0);
      // flinch: torso and head bend away from the hit direction (dirX: + = from the left)
      const fx = flx.x * 0.18, fz = flz.x * 0.18;
      put(pose, 'spine', -fz * 0.4, 0, -fx * 0.4); put(pose, 'chest', -fz * 0.4, fx * 0.3, -fx * 0.3); put(pose, 'head', -fz * 0.6, fx * 0.6, -fx * 0.3);
      return pose;
    },
  };
}
