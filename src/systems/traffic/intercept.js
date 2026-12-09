import { pursuitSteering } from './model.js';

// Physical police stops: a unit steers its own body into the suspect's rear quarter (PIT) or two units converge around the
// suspect (box). Pure geometry and controls, no world access: the traffic system calls `interceptControls` for a car that has
// an intercept goal, the crime world builds the goal from both cars' poses. Poses are { x, z, yaw, speed }; yaw 0 faces +z and
// the car's right side is (cos yaw, -sin yaw), the same convention as `pursuitSteering`.
export const INTERCEPT = Object.freeze({
  // Extra speed over the suspect while closing in on the quarter (m/s, ~8 km/h): the contact's relative speed stays modest, so
  // the nudge turns the car without wrecking either one.
  pitClosingMps: 3.0,
  // PIT approach: the unit lines up beside the suspect's rear quarter (`trailM` behind its centre, `sideM` out from its centre
  // line, a hand's width of paint between the cars) and commits when its nose has just reached the rear bumper. The commit
  // steers its centre at a point `aimAlongM` ahead of the suspect's rear bumper and `aimAcrossM` from the centre line, so the
  // nose meets the flank at the rear wheel arch and shoves the tail sideways (a rear-end shunt would not turn the car).
  trailM: 3.6, sideM: 2.3, commitAlong: [3.0, 4.3], commitAcross: 1.3, commitSpeedMps: 3.2, aimAlongM: 2.6, aimAcrossM: 0.3,
  pushSeconds: 0.7, maxOverSpeedMps: 10,
  // Box: the front unit passes on the side, cuts in this far ahead of the suspect's centre and brakes; the rear unit follows.
  boxAheadM: 6.4, boxBehindM: 5.6, boxPassAlong: 7.5, boxSideM: 3.4, boxBrakeMps2: 2.4,
  suspectLengthM: 4.65, suspectWidthM: 1.95,
});

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const forward = yaw => [Math.sin(yaw), Math.cos(yaw)];
const right = yaw => [Math.cos(yaw), -Math.sin(yaw)];

/** `point` in the frame of `pose`: metres along the facing direction and across to the right. */
export function inFrame(pose, point) {
  const dx = point.x - pose.x, dz = point.z - pose.z, [fx, fz] = forward(pose.yaw), [rx, rz] = right(pose.yaw);
  return { along: dx * fx + dz * fz, across: dx * rx + dz * rz };
}

/** The world point `along` metres ahead of and `across` metres to the right of `pose`. */
export function fromFrame(pose, along, across) {
  const [fx, fz] = forward(pose.yaw), [rx, rz] = right(pose.yaw);
  return { x: pose.x + fx * along + rx * across, z: pose.z + fz * along + rz * across };
}

/** Steering and pedals that bring a car to `goal` ({ x, z, speed }): the same law traffic cars follow their lane with. */
export function interceptControls(car, goal) {
  const error = goal.speed - car.speed;
  return {
    gear: 1,
    throttle: error > 0 ? Math.min(1, 0.12 + error * 0.5) : 0,
    brake: error < 0 ? Math.min(1, -error * 0.45) : 0,
    steer: pursuitSteering(car.pose, goal, car.wheelbase, car.maxSteer),
    handbrake: false,
  };
}

export const createPit = (now, side = 0) => ({ kind: 'pit', phase: 'close', side, since: now, phaseSince: now, contactAt: null, pushedAt: null });
export const createBox = (now, role, side = 0) => ({ kind: 'box', role, phase: role === 'front' ? 'pass' : 'follow', side, since: now,
  phaseSince: now, ready: false, contactAt: null });

// A point on the line parallel to the suspect's heading, `across` out from it, a steering lookahead beyond the unit: aiming at the
// slot itself (a few metres off) makes pure pursuit weave across the lane, the speed term closes the gap along it.
function lane(suspect, unit, rel, behind, across, trail) {
  const ahead = -behind + clamp(4 + unit.speed * 0.6, 6, 10);
  // Near the slot with the lateral error small the slot itself is the goal; otherwise run down the lane.
  return fromFrame(suspect, Math.abs(rel.across - across) > 1 ? ahead : Math.min(trail, ahead), across);
}

function enter(plan, phase, now) {
  plan.phase = phase;
  plan.phaseSince = now;
}

/**
 * One PIT step. Returns { goal, phase, done } for a unit at `unit` chasing `suspect`. `plan.contactAt` is set by the caller when
 * the physics reports the two bodies touching; the unit then keeps pushing for `pushSeconds` and reports `done`.
 */
export function pitGoal(plan, unit, suspect, now, config = INTERCEPT) {
  const rel = inFrame(suspect, unit);
  const behind = -rel.along;
  if (!plan.side) plan.side = rel.across >= 0 ? 1 : -1;
  const side = plan.side, vs = Math.max(0, suspect.speed);
    if (plan.contactAt !== null && plan.phase !== 'push') enter(plan, 'push', now);
  if (plan.phase === 'close') {
    // Run up behind and beside the suspect, matching its speed over the last stretch.
    const spot = lane(suspect, unit, rel, behind, side * config.sideM, -(config.trailM + 4));
    const goal = { ...spot, speed: Math.min(vs + config.maxOverSpeedMps, vs + clamp((behind - config.trailM) * 0.7, -4, config.maxOverSpeedMps)) };
    if (behind < 16 && Math.abs(rel.across - side * config.sideM) < 3) enter(plan, 'align', now);
    return { goal, phase: plan.phase };
  }
  if (plan.phase === 'align') {
    const spot = lane(suspect, unit, rel, behind, side * config.sideM, -config.trailM + vs * 0.15);
    const goal = { ...spot, speed: Math.max(0, vs + (behind > config.trailM ? clamp((behind - config.trailM) * 0.8, 0.8, 5) : clamp((behind - config.trailM) * 0.8, -4, 0.8))) };
    const lined = behind >= config.commitAlong[0] && behind <= config.commitAlong[1] &&
      Math.abs(rel.across - side * config.sideM) < config.commitAcross && Math.abs(unit.speed - vs) < config.commitSpeedMps;
    if (lined) enter(plan, 'commit', now);
    else if (behind > 22) enter(plan, 'close', now);
    return { goal, phase: plan.phase };
  }
  if (plan.phase === 'commit') {
    // Run at the rear quarter: the unit gains a little on the suspect while it closes in.
    const goal = { ...fromFrame(suspect, -config.suspectLengthM / 2 + config.aimAlongM, side * config.aimAcrossM), speed: vs + config.pitClosingMps };
    if (behind < 0.5 || behind > config.commitAlong[1] + 4) enter(plan, 'align', now);
    return { goal, phase: plan.phase };
  }
  // push: stay on the quarter a moment so the contact turns the car, then ease off.
  const elapsed = now - plan.contactAt;
  return { goal: { ...fromFrame(suspect, -config.suspectLengthM / 2 + config.aimAlongM, side * config.aimAcrossM), speed: elapsed < config.pushSeconds ? vs + 1.2 : Math.max(0, vs - 5) },
    phase: plan.phase, done: elapsed >= config.pushSeconds };
}

/**
 * One box step for the front or the rear unit. The front unit overtakes on `side`, cuts in ahead of the suspect and brakes
 * gradually; the rear unit follows close behind and closes in while the suspect slows. `ready` is set once the unit sits in
 * its slot.
 */
export function boxGoal(plan, unit, suspect, now, config = INTERCEPT) {
  const rel = inFrame(suspect, unit);
  if (!plan.side) plan.side = rel.across >= 0 ? 1 : -1;
  const vs = Math.max(0, suspect.speed);
  if (plan.role === 'front') {
    if (plan.phase === 'pass') {
      const goal = { ...fromFrame(suspect, config.boxAheadM + 6, plan.side * config.boxSideM), speed: vs + clamp((config.boxPassAlong - rel.along) * 0.6, 1, config.maxOverSpeedMps) };
      if (rel.along > config.boxPassAlong) enter(plan, 'cut', now);
      return { goal, phase: plan.phase };
    }
    // cut: slide in ahead of the suspect and slow down. A suspect that brakes along with it stays behind it.
    const settle = now - plan.phaseSince;
    const slot = fromFrame(suspect, config.boxAheadM, plan.side * Math.max(0, config.boxSideM * (1 - settle / 1.6)));
    plan.ready = Math.abs(rel.along - config.boxAheadM) < 2.2 && Math.abs(rel.across) < 1.2;
    const brake = plan.ready ? Math.min(vs, config.boxBrakeMps2 * (now - (plan.readyAt ??= now))) : 0;
    if (!plan.ready) plan.readyAt = undefined;
    return { goal: { ...slot, speed: Math.max(0, vs - brake) }, phase: plan.phase };
  }
  // follow: sit behind the suspect, then close up to a bumper's length once the front unit is in place.
  const slot = fromFrame(suspect, -config.boxBehindM + (plan.close ? 0.9 : 0), -plan.side * 0.5);
  const behind = -rel.along;
  plan.ready = behind < config.boxBehindM + 1.8 && Math.abs(rel.across) < 1.6;
  return { goal: { ...slot, speed: Math.max(0, vs + clamp((behind - config.boxBehindM) * 0.6, -3, 5)) }, phase: plan.phase };
}
