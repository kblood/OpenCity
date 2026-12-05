import { clamp } from '../host/system.js';
import { add, cross, dot, headingOf, horizontal, inverse, mul, norm, rotate, sub, unit, UP, ZERO } from './math.js';
import { HOLD_ENTER_MPS, HOLD_EXIT_MPS, HOLD_MIN_BRAKE, HOLD_OMEGA, TIER_INTERVAL, WHEEL_NAMES } from './tuning.js';

function torqueAt(curve, rpm) {
  for (let i = 1; i < curve.length; i++) {
    const [high, end] = curve[i];
    if (rpm <= high) {
      const [low, start] = curve[i - 1];
      return start + (end - start) * clamp((rpm - low) / (high - low), 0, 1);
    }
  }
  return 0;
}

function gearbox(car, controls, throttle, signedSpeed, running) {
  const t = car.tuning;
  const front = (car.tireProfiles[0].radiusScale + car.tireProfiles[1].radiusScale) / 2;
  const rear = (car.tireProfiles[2].radiusScale + car.tireProfiles[3].radiusScale) / 2;
  const drivenRadius = t.radiusM * (front * (1 - t.rearDrive) + rear * t.rearDrive);
  const wheelRpm = Math.abs(signedSpeed) / drivenRadius * 60 / (2 * Math.PI);
  if (controls.gear === 1) {
    const rpm = wheelRpm * t.finalDrive * t.ratios[car.gear];
    // Shift up at the limit set in the data, or earlier once the next gear pulls at least as hard: a shift point
    // above the torque fall-off would otherwise pin the car in a gear whose drive force only just beats drag.
    const nextRpm = wheelRpm * t.finalDrive * (t.ratios[car.gear + 1] ?? 0);
    const pullsHarder = car.gear < t.ratios.length - 1 && nextRpm >= t.shiftDownRpm &&
      torqueAt(t.torqueCurve, nextRpm) * t.ratios[car.gear + 1] >= torqueAt(t.torqueCurve, rpm) * t.ratios[car.gear];
    if ((rpm > t.shiftUpRpm || pullsHarder) && car.gear < t.ratios.length - 1) car.gear++;
    else if (rpm < t.shiftDownRpm && car.gear > 0) car.gear--;
  } else car.gear = 0;
  const ratio = controls.gear === -1 ? t.reverseRatio : t.ratios[car.gear];
  const coupledRpm = controls.gear === 0 || signedSpeed * controls.gear < 0 ? 0 : wheelRpm * ratio * t.finalDrive;
  const rpm = Math.max(t.idleRpm + (t.launchRpm - t.idleRpm) * Math.abs(throttle), coupledRpm);
  car.rpm = running ? Math.min(t.torqueCurve.at(-1)[0], rpm) : 0;
  // Fade reverse torque over the last part of the range without rewriting rigid-body momentum.
  const governor = controls.gear === -1 ?
    clamp((t.reverseLimitMps + signedSpeed) / Math.min(1, t.reverseLimitMps * 0.25), 0, 1) : 1;
  return throttle * governor * torqueAt(t.torqueCurve, rpm) * ratio * t.finalDrive * t.efficiency;
}

function wheelGeometry(car, centerPose, up, physics) {
  const t = car.tuning;
  const sag = car.massKg * 9.81 / (4 * t.springNPerM);
  const mountHeight = t.radiusM + t.restM - sag;
  const castLength = t.radiusM + t.restM + t.droopM;
  const world = local => add(centerPose.position, rotate(centerPose.quaternion, sub(local, t.centerM)));
  const sweep = mul(horizontal(headingOf(centerPose.quaternion)),
    Math.sign(car.signedSpeed) * Math.min(t.wheelbaseM * 1.15, t.radiusM * 0.65 + Math.abs(car.signedSpeed) * 0.12));
  const ray = origin => physics.raycast(add(origin, mul(UP, t.radiusM * 2)),
    add(origin, mul(up, -castLength)), car.wheelRay);
  const lengthAt = (origin, hit, radiusM) => {
    const alignment = hit ? dot(up, hit.normal) : 0;
    return alignment > 0.25 && hit.normal[1] > 0.6 ?
      (dot(sub(origin, hit.point), hit.normal) - radiusM) / alignment : Infinity;
  };
  const sample = (origin, radiusM = t.radiusM) => {
    const base = ray(origin);
    if (Math.abs(car.signedSpeed) < 0.5) return { hit: base, lift: 0 };
    const ahead = ray(add(origin, sweep));
    const baseLength = lengthAt(origin, base, radiusM), aheadLength = lengthAt(origin, ahead, radiusM);
    // Let the leading tires load at a curb or break in slope before the bumper
    // reaches it. An established contact plane needs no additional lift.
    const stepHeight = radiusM * 0.5;
    const rise = ahead ? -dot(sweep, ahead.normal) : 0;
    if (rise > 0 && aheadLength <= baseLength + rise && base && dot(base.normal, ahead.normal) < 0.99 &&
        aheadLength >= Math.min(baseLength, t.restM) - stepHeight)
      return { hit: ahead, lift: rise };
    if (aheadLength < baseLength - 0.015 && aheadLength >= Math.min(baseLength, t.restM) - stepHeight)
      return { hit: ahead, lift: 0 };
    return { hit: base, lift: 0 };
  };
  const axleHits = car.tier === 'low' ? [sample(world([0, mountHeight, t.wheelbaseM / 2])),
    sample(world([0, mountHeight, -t.wheelbaseM / 2]))] : null;

  return WHEEL_NAMES.map((name, i) => {
    const front = i < 2;
    const tire = car.tireProfiles[i], radiusM = t.radiusM * tire.radiusScale;
    const origin = world([(i % 2 ? 1 : -1) * t.trackM / 2, mountHeight, (front ? 1 : -1) * t.wheelbaseM / 2]);
    const { hit, lift } = axleHits ? axleHits[front ? 0 : 1] : sample(origin, radiusM);
    // At low quality the two wheels on each axle share the sampled ground plane.
    const contactLength = lengthAt(origin, hit, radiusM);
    const distance = contactLength - lift;
    const grounded = car.tires[i].state !== 'detached' && distance <= t.restM + t.droopM;
    const lengthM = grounded ? clamp(distance, t.restM - t.compressionM, t.restM + t.droopM) : t.restM + t.droopM;
    const hub = add(origin, mul(up, -lengthM));
    return { name, front, tire, radiusM, grounded, compressionM: t.restM - lengthM,
      localHub: rotate(inverse(centerPose.quaternion), sub(hub, centerPose.position)),
      ...(grounded ? { point: sub(add(origin, mul(up, -contactLength)), mul(hit.normal, radiusM)),
        normal: hit.normal, ground: hit.handle, lift, stopM: Math.max(0, lengthM - distance) } : {}) };
  });
}

function sampleTires(car, centerPose, velocity, physics, steer, dt) {
  const t = car.tuning, q = centerPose.quaternion;
  const up = rotate(q, [0, 1, 0]);
  const wheels = wheelGeometry(car, centerPose, up, physics);
  const speedLimit = 1 + 0.035 * Math.abs(car.signedSpeed);
  const angle = steer * t.maxSteerRad / speedLimit;
  const frontDirection = rotate(q, [Math.sin(angle), 0, Math.cos(angle)]);
  const rearDirection = rotate(q, [0, 0, 1]);
  const maxLoad = car.massKg * 9.81;
  const worldPointVelocity = point => add(velocity.linear, cross(velocity.angular, sub(point, centerPose.position)));

  for (let i = 0; i < wheels.length; i++) {
    const w = wheels[i];
    if (!w.grounded) continue;
    const otherLinear = w.ground ? physics.velocity(w.ground).linear : ZERO;
    const relative = sub(worldPointVelocity(w.point), otherLinear);
    const mate = wheels[i ^ 1];
    const roll = mate.grounded ? (w.compressionM - mate.compressionM) * t.antiRollNPerM : 0;
    w.load = clamp((w.compressionM + w.stopM) * t.springNPerM - dot(relative, w.normal) * t.damperNsPerM + roll, 0, maxLoad);
    const direction = w.front ? frontDirection : rearDirection;
    w.forward = unit(sub(direction, mul(w.normal, dot(direction, w.normal))));
    w.side = cross(w.normal, w.forward);
    w.localPoint = rotate(inverse(q), sub(w.point, centerPose.position));
    w.longSpeed = dot(relative, w.forward);
    const sideSpeed = w.sideSpeed = dot(relative, w.side), maxSideForce = Math.abs(sideSpeed) * car.massKg / (4 * dt);
    w.slipAngle = Math.atan2(sideSpeed, Math.abs(w.longSpeed) + 2.5);
    const sideForce = car.tier === 'high' ? -w.slipAngle * t.corneringStiffnessN :
      -sideSpeed * car.massKg / (car.tier === 'medium' ? 0.39 : 0.26);
    w.lateral = clamp(sideForce * w.tire.corneringStiffness, -maxSideForce, maxSideForce);
  }
  car.steerRad = angle;
  car.wheels = wheels;
}

function highLongitudinal(car, i, w, motor, brake, grip, dt) {
  const t = car.tuning, wheelMass = t.wheelInertia / w.radiusM ** 2;
  const rolling = t.rollingN * clamp(w.longSpeed * 4, -1, 1);
  const speed = car.treadSpeed[i];
  const slipDenominator = Math.max(3, Math.abs(w.longSpeed));
  const stiffness = t.longitudinalStiffnessN * w.tire.longitudinalStiffness / slipDenominator;
  // Implicit wheel inertia and linear tire stiffness avoid an explicit stiff
  // spring at low speed. Braking may stop the tread but never reverses it.
  const free = speed + (motor - rolling) * dt / wheelMass;
  const unlocked = (free + stiffness * dt / wheelMass * w.longSpeed) / (1 + stiffness * dt / wheelMass);
  const braking = Math.sign(unlocked) * Math.min(brake, Math.abs(unlocked) * (wheelMass / dt + stiffness));
  const target = (free + (stiffness * w.longSpeed - braking) * dt / wheelMass) / (1 + stiffness * dt / wheelMass);
  const longitudinal = stiffness * (target - w.longSpeed);
  const lateral = w.lateral * grip.lateral;
  const friction = Math.min(1, grip.limit / Math.max(1e-12, Math.hypot(longitudinal, lateral)));
  const actual = longitudinal * friction;
  const next = free - (actual + braking) * dt / wheelMass;
  // Bound the virtual tread speed when a tire spins on a low-grip patch.
  const maxSlipSpeed = Math.max(6, Math.abs(w.longSpeed) * 0.6);
  car.treadSpeed[i] = clamp(next, w.longSpeed - maxSlipSpeed, w.longSpeed + maxSlipSpeed);
  w.slipRatio = (car.treadSpeed[i] - w.longSpeed) / slipDenominator;
  return [actual, lateral * friction];
}


// Static friction. A tire that is braked and nearly stationary sticks to the road through a stiff damped
// bristle (an anchor deflection in the contact plane) instead of creeping at the slip speed that its slip
// stiffness needs to carry the load. The bristle force is capped by the static friction limit and by what the
// brake can hold, and the tire releases into the sliding model once it moves faster than HOLD_EXIT_MPS.
function holdTire(car, i, w, drive, brake, dt, update, surfaceGrip) {
  const t = car.tuning, hold = car.holds[i];
  const speed = Math.hypot(w.longSpeed, w.sideSpeed);
  const cap = Math.min(w.load * t.grip * surfaceGrip * w.tire.grip * t.staticGripScale, brake - Math.abs(drive));
  if (!(cap > t.brakeN * HOLD_MIN_BRAKE) || speed >= (hold.active ? HOLD_EXIT_MPS : HOLD_ENTER_MPS)) {
    hold.active = false;
    hold.x = hold.y = 0;
    return null;
  }
  hold.active = true;
  if (update) {
    hold.x += w.longSpeed * update;
    hold.y += w.sideSpeed * update;
  }
  const mass = car.massKg / 4, stiffness = mass * HOLD_OMEGA ** 2, damping = 2 * mass * HOLD_OMEGA;
  let x = -(stiffness * hold.x + damping * w.longSpeed), y = -(stiffness * hold.y + damping * w.sideSpeed);
  const magnitude = Math.hypot(x, y);
  if (magnitude > cap) {
    // Past the friction limit the bristle slides: keep the force on the circle and re-seat the anchor under it.
    x *= cap / magnitude;
    y *= cap / magnitude;
    hold.x = -(x + damping * w.longSpeed) / stiffness;
    hold.y = -(y + damping * w.sideSpeed) / stiffness;
  }
  return [x, y];
}

export function stepChassis(car, centerPose, velocity, physics, core, throttle, dt, tick, surfaceGrip = 1) {
  const t = car.tuning, interval = TIER_INTERVAL[car.tier], controls = core.controls;
  const crossing = interval > 1 && Math.abs(car.signedSpeed) * dt * interval > t.radiusM &&
    car.wheels.some(w => w.lift > 0 || (w.grounded && w.normal[1] < 0.99));
  let sampledDt = 0;
  if (tick % interval === 0 || !car.wheels.length || crossing || car.resampleTires) {
    sampledDt = dt * (crossing ? 1 : interval);
    sampleTires(car, centerPose, velocity, physics, controls.steer, sampledDt);
    car.resampleTires = false;
  }
  car.holds ??= WHEEL_NAMES.map(() => ({ active: false, x: 0, y: 0 }));
  const torque = gearbox(car, controls, throttle, car.signedSpeed, core.running);
  const { position, quaternion } = centerPose;
  let driveN = 0;
  for (let i = 0; i < car.wheels.length; i++) {
    const w = car.wheels[i];
    if (!w.grounded) {
      car.treadSpeed[i] = car.signedSpeed;
      car.holds[i].active = false;
      car.holds[i].x = car.holds[i].y = 0;
      continue;
    }
    const handbrake = controls.handbrake && !w.front;
    const brake = controls.brake * t.brakeN * (w.front ? 1 : 0.74) + (handbrake ? t.handbrakeN : 0);
    const drive = torque * (w.front ? 1 - t.rearDrive : t.rearDrive) / (2 * w.radiusM);
    driveN += drive;
    const limit = w.load * t.grip * surfaceGrip * w.tire.grip * (handbrake ? t.handbrakeGrip : 1);
    const lateralScale = handbrake ? 0.34 : 1;
    let longitudinal, lateral;
    const held = holdTire(car, i, w, drive, brake, dt, sampledDt, surfaceGrip);
    if (held) {
      [longitudinal, lateral] = held;
      w.slipRatio = 0;
      car.treadSpeed[i] = w.longSpeed;
    } else if (car.tier === 'high') {
      [longitudinal, lateral] = highLongitudinal(car, i, w, drive, brake, { limit, lateral: lateralScale }, dt);
    } else {
      const stopForce = w.longSpeed * car.massKg / (4 * dt * interval);
      longitudinal = drive - Math.sign(stopForce) * Math.min(Math.abs(stopForce), brake + t.rollingN);
      lateral = w.lateral * lateralScale;
      const scale = Math.min(1, limit / Math.max(1e-12, Math.hypot(longitudinal, lateral)));
      longitudinal *= scale;
      lateral *= scale;
      w.slipRatio = 0;
      car.treadSpeed[i] = w.longSpeed;
    }
    // Energy lost deforming the tire or scraping the rim acts at this wheel's contact patch.
    if (w.tire.extraRollingN) {
      longitudinal -= w.tire.extraRollingN * clamp(w.longSpeed * 4, -1, 1) * Math.min(1, w.load * 4 / (car.massKg * 9.81));
    }
    const force = add(mul(w.normal, w.load), add(mul(w.forward, longitudinal), mul(w.side, lateral)));
    if (w.load > 0) {
      physics.applyForce(car.body, force, add(position, rotate(quaternion, w.localPoint)));
      if (w.ground) physics.applyForce(w.ground, mul(force, -1), w.point);
    }
  }
  const planarVelocity = [velocity.linear[0], 0, velocity.linear[2]], speed = norm(planarVelocity);
  const drag = mul(planarVelocity, -t.drag * speed);
  const aero = t.downforce ? add(drag, mul(rotate(quaternion, [0, -1, 0]), t.downforce * speed ** 2)) : drag;
  if (norm(aero) > 0) physics.applyForce(car.body, aero);
  car.driveN = driveN;
}

// The chassis boxes clear the tires, so hard steps and wheel-height walls can
// strike a tire before generating a body contact. Probe its leading lower tread.
export function tireImpactProbes(car, pose, velocity, physics, dt) {
  if (!car.impactRay.mask) return;
  const threshold = car.tuning.tireDamage.impactSpeedMps;
  const up = rotate(pose.quaternion, UP);
  let hits;
  for (let i = 0; i < car.wheels.length; i++) {
    if (car.tires[i].state !== 'intact') continue;
    if (car.tires[i].state === 'detached') continue;
    const wheel = car.wheels[i];
    const arm = rotate(pose.quaternion, wheel.localHub);
    const hubVelocity = add(velocity.linear, cross(velocity.angular, arm));
    const planar = [hubVelocity[0], 0, hubVelocity[2]], speed = norm(planar);
    if (!speed || speed < threshold) continue;
    const from = add(add(pose.position, arm), mul(up, -wheel.radiusM * 0.66));
    const to = add(from, mul(planar, wheel.radiusM * 0.75 / speed + dt));
    const hit = physics.raycast(from, to, car.impactRay);
    if (!hit || Math.abs(hit.normal[1]) > 0.6) continue;
    const relative = hit.handle == null ? hubVelocity : sub(hubVelocity, physics.velocity(hit.handle).linear);
    const impactSpeed = -dot(relative, hit.normal);
    if (impactSpeed >= threshold) {
      hits ??= [];
      hits[i] = { point: hit.point, speed: impactSpeed };
    }
  }
  return hits;
}
