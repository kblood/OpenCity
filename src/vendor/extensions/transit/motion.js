// A kinematic follower for vehicles that drive themselves along a path: speed limit, curve caps, a stop point and a movement
// authority (the block limit) all become one "allowed speed", reached with bounded acceleration and braking. It is what keeps
// a train honest near a player: it stops at the platform, it stops for a red, and it does not teleport.
import { nextSlowSection } from './path.js';

export function createFollower({ accel = 1, brake = 1.2, emergency = 2.6, margin = 0.85 } = {}) {
  return {
    accel, brake, emergency,
    /** Allowed speed that still lets the vehicle stop `distance` metres ahead. */
    stopSpeed(distance, decel = brake) { return distance <= 0 ? 0 : Math.sqrt(2 * decel * margin * distance); },
    /**
     * Advance state {s, v, a} by dt. `target` = { vmax, stop, limit, curve } where `stop` is the distance to a point to halt at
     * (Infinity: none), `limit` the distance to the movement authority, `curve` a curveSpeedLimit function.
     */
    step(state, dt, target) {
      const stop = Math.min(target.stop ?? Infinity, target.limit ?? Infinity);
      let allowed = target.vmax;
      if (target.curve) {
        allowed = Math.min(allowed, target.curve(state.s));
        const slow = nextSlowSection(target.curve, state.s, state.v, Math.max(40, state.v * state.v / (2 * brake) + 40));
        if (slow) allowed = Math.min(allowed, Math.sqrt(slow.speed * slow.speed + 2 * brake * margin * slow.distance));
      }
      allowed = Math.min(allowed, stop <= 0 ? 0 : Math.sqrt(2 * brake * margin * stop));
      const emergencyStop = (target.limit ?? Infinity) < state.v * state.v / (2 * brake);
      let a;
      if (state.v < allowed) a = Math.min(accel, (allowed - state.v) / Math.max(dt, 1e-3));
      else a = -Math.min(emergencyStop ? emergency : brake, (state.v - allowed) / Math.max(dt, 1e-3));
      const v = Math.max(0, state.v + a * dt);
      let ds = (state.v + v) * 0.5 * dt;
      // never overshoot a real stop point
      if (target.stop !== undefined && ds > target.stop && target.stop >= -0.5) ds = Math.max(0, target.stop);
      state.a = (v - state.v) / Math.max(dt, 1e-3);
      state.s += ds;
      state.v = v;
      // settle onto the stop point instead of creeping
      if (target.stop !== undefined && target.stop < 0.4 && state.v < 0.8) { state.s += Math.max(0, target.stop); state.v = 0; state.a = 0; state.settled = true; } else state.settled = false;
      return state;
    },
  };
}
