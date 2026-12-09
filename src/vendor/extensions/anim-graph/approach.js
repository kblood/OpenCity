// GameSystems anim-graph extension: approach steering - walk a character root to an interaction point (a door's entry
// point) and arrive facing the right way, at a speed the locomotion blend space plays without foot sliding. The game
// owns collision; this only proposes the root motion. The residual error when it reports `arrived` is absorbed by the
// action's start warp (action.js), so the hand-off into the action has no snap.
import { clamp, wrapPi, len2 } from './math.js';

export function createApproach({ walkSpeed = 1.35, accel = 2.2, turnRate = 4.5, arriveRadius = 0.14, slowRadius = 1.1, alignRadius = 0.9 } = {}) {
  let tx = 0, tz = 0, tyaw = 0, speed = 0, active = false, arrived = false;
  return {
    get active() { return active; }, get arrived() { return arrived; }, get speed() { return speed; },
    /** target: { position: [x, y, z], yaw } in the same frame as the root passed to update(). */
    begin(target, { initialSpeed = 0 } = {}) { tx = target.position[0]; tz = target.position[2]; tyaw = target.yaw; speed = initialSpeed; active = true; arrived = false; },
    cancel() { active = false; },
    /** Move root ({ position: [x,y,z], yaw }) in place for dt. Returns the root speed (feed it to the locomotion blend). */
    update(dt, root) {
      if (!active) return 0;
      const dx = tx - root.position[0], dz = tz - root.position[2], dist = len2(dx, dz);
      const want = dist < arriveRadius ? 0 : Math.min(walkSpeed, walkSpeed * Math.sqrt(clamp(dist / slowRadius, 0, 1)) + 0.15);
      speed += clamp(want - speed, -accel * 1.6 * dt, accel * dt);
      // heading: toward the point, blending to the final facing inside alignRadius
      const toward = Math.atan2(dx, dz), k = clamp(1 - dist / alignRadius, 0, 1);
      const desired = dist > 1e-3 ? toward + wrapPi(tyaw - toward) * k * k : tyaw;
      root.yaw += clamp(wrapPi(desired - root.yaw), -turnRate * dt, turnRate * dt);
      if (dist > 1e-4) {
        const s = Math.min(speed * dt, dist), mx = Math.sin(root.yaw), mz = Math.cos(root.yaw);
        // move along facing, corrected toward the point so the path converges
        const cx = dx / dist, cz = dz / dist, blend = 0.6;
        const vx = mx * (1 - blend) + cx * blend, vz = mz * (1 - blend) + cz * blend, vl = len2(vx, vz) || 1;
        root.position[0] += (vx / vl) * s; root.position[2] += (vz / vl) * s;
      }
      if (dist < arriveRadius && Math.abs(wrapPi(tyaw - root.yaw)) < 0.25 && speed < 0.25) { arrived = true; active = false; }
      return speed;
    },
  };
}
