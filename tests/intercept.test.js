import test from 'node:test';
import assert from 'node:assert/strict';
import { INTERCEPT, boxGoal, createBox, createPit, fromFrame, inFrame, interceptControls, pitGoal } from '../src/systems/traffic/intercept.js';
import { MANEUVER_DAMAGE, maneuverDamage } from '../src/game/city/crime-world.js';
import { CRIME_QUALITY } from '../src/systems/crime/dispatch.js';

const car = (x, z, yaw = 0, speed = 12) => ({ x, z, yaw, speed });

test('frames: along is the facing direction and across is to the right, in both directions', () => {
  const pose = car(10, -4, Math.PI / 2);
  const there = fromFrame(pose, 3, 2);
  assert.ok(Math.abs(there.x - 13) < 1e-9 && Math.abs(there.z - -6) < 1e-9, JSON.stringify(there));
  const back = inFrame(pose, there);
  assert.ok(Math.abs(back.along - 3) < 1e-9 && Math.abs(back.across - 2) < 1e-9);
});

test('PIT: the unit runs up beside the rear quarter, commits only when lined up, pushes after contact and then finishes', () => {
  const suspect = car(0, 0, 0, 12), plan = createPit(0);
  const far = pitGoal(plan, car(-2.3, -30, 0, 14), suspect, 0);
  assert.equal(far.phase, 'close');
  assert.ok(far.goal.speed > 12, 'closes in faster than the suspect');
  assert.equal(plan.side, -1, 'it keeps to the side it arrived on');
  // Beside the quarter: nose just past the suspect's rear bumper, a paint's width out.
  const lined = pitGoal(plan, car(-2.3, -3.6, 0, 12.5), suspect, 1);
  assert.ok(['align', 'commit'].includes(lined.phase));
  pitGoal(plan, car(-2.3, -3.6, 0, 12.5), suspect, 1.1);
  const commit = pitGoal(plan, car(-2.3, -3.6, 0, 12.5), suspect, 1.2);
  assert.equal(commit.phase, 'commit');
  const rear = fromFrame(suspect, -INTERCEPT.suspectLengthM / 2 + INTERCEPT.aimAlongM, plan.side * INTERCEPT.aimAcrossM);
  assert.ok(Math.hypot(commit.goal.x - rear.x, commit.goal.z - rear.z) < 1e-9, 'it steers at the flank just ahead of the rear bumper');
  assert.ok(commit.goal.speed - 12 <= INTERCEPT.pitClosingMps + 1e-9 && commit.goal.speed > 12, 'a modest closing speed');
  plan.contactAt = 2;
  const pushing = pitGoal(plan, car(-1.9, -3, 0, 12.5), suspect, 2.3);
  assert.equal(pushing.phase, 'push');
  assert.ok(!pushing.done);
  assert.equal(pitGoal(plan, car(-1.9, -3, 0, 12.5), suspect, 2 + INTERCEPT.pushSeconds + 0.01).done, true);
});

test('PIT: a unit that overshoots or falls back re-aligns instead of committing', () => {
  const suspect = car(0, 0, 0, 12), plan = createPit(0, 1);
  plan.phase = 'commit';
  assert.equal(pitGoal(plan, car(2.3, 0.2, 0, 12), suspect, 5).phase, 'align', 'beside or ahead of the suspect: line up again');
  plan.phase = 'commit';
  pitGoal(plan, car(2.3, -30, 0, 12), suspect, 6);
  assert.equal(plan.phase, 'align');
  pitGoal(plan, car(2.3, -30, 0, 12), suspect, 6.1);
  assert.equal(plan.phase, 'close');
});

test('box: the front unit passes on its side, then cuts in ahead and brakes once in its slot; the rear unit follows', () => {
  const suspect = car(0, 0, 0, 12), front = createBox(0, 'front'), rear = createBox(0, 'rear');
  const pass = boxGoal(front, car(3.4, -2, 0, 16), suspect, 0);
  assert.equal(pass.phase, 'pass');
  assert.ok(pass.goal.z > 6 && pass.goal.speed > 12, 'aims ahead of the suspect and gains');
  boxGoal(front, car(3.4, INTERCEPT.boxPassAlong + 0.5, 0, 16), suspect, 1);
  assert.equal(front.phase, 'cut');
  const slotAt = car(0.2, INTERCEPT.boxAheadM, 0, 12);
  const first = boxGoal(front, slotAt, suspect, 2.5);
  assert.equal(front.ready, true);
  boxGoal(front, slotAt, suspect, 3.5);
  const braking = boxGoal(front, slotAt, suspect, 4.5);
  assert.ok(braking.goal.speed < 12 && first.goal.speed <= 12, 'brakes once in place');
  const follow = boxGoal(rear, car(0.3, -INTERCEPT.boxBehindM, 0, 12), suspect, 2);
  assert.equal(follow.phase, 'follow');
  assert.equal(rear.ready, true);
});

test('controls steer toward the goal and drive the speed error', () => {
  const unit = { pose: { x: 0, z: 0, yaw: 0 }, speed: 10, wheelbase: 2.7, maxSteer: 0.5 };
  const left = interceptControls(unit, { x: -5, z: 10, speed: 14 }), right = interceptControls(unit, { x: 5, z: 10, speed: 6 });
  assert.ok(left.steer < 0 && right.steer > 0, `${left.steer} ${right.steer}`);
  assert.ok(left.throttle > 0 && left.brake === 0 && right.brake > 0 && right.throttle === 0);
});

test('stop damage is light and by mass: the lighter car loses more, a truck barely notices, and low tiers stay logical', () => {
  const sedan = maneuverDamage(3, 1465, 1135), hatch = maneuverDamage(3, 1135, 1465), truck = maneuverDamage(3, 6000, 1465);
  assert.ok(hatch > sedan, 'the lighter car takes more');
  assert.ok(truck < sedan / 2, 'a truck takes far less than a car');
  for (const value of [sedan, hatch, truck]) assert.ok(value >= MANEUVER_DAMAGE.min && value <= 0.02, `${value}`);
  assert.equal(maneuverDamage(60, 1135, 1135), MANEUVER_DAMAGE.max, 'bounded');
  assert.deepEqual(Object.fromEntries(Object.entries(CRIME_QUALITY).map(([tier, config]) => [tier, config.physicalStops])),
    { HIGH: true, MEDIUM: true, LOW: false, MINIMAL: false });
});
