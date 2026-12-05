import { clamp, finite } from '../host/system.js';
import { add, dot, sub } from './math.js';
import { WHEEL_NAMES } from './tuning.js';

const INTACT = Object.freeze({ radiusScale: 1, grip: 1, longitudinalStiffness: 1, corneringStiffness: 1,
  extraRollingN: 0, minimalSpeedLimitMps: 58 });

export function newTires() {
  return WHEEL_NAMES.map(() => ({ state: 'intact', damage: 0, deflateSeconds: 0, flatDriveSeconds: 0 }));
}

function profile(tuning, tire) {
  if (tire.state === 'detached') return { ...tuning.rim, grip: 0 };
  if (tire.state === 'intact') return INTACT;
  if (tire.state !== 'punctured') return tuning[tire.state];
  const loss = tire.deflateSeconds / tuning.deflateSeconds;
  const flat = tuning.flat;
  return {
    radiusScale: 1 + (flat.radiusScale - 1) * loss,
    grip: 1 + (flat.grip - 1) * loss,
    longitudinalStiffness: 1 + (flat.longitudinalStiffness - 1) * loss,
    corneringStiffness: 1 + (flat.corneringStiffness - 1) * loss,
    extraRollingN: flat.extraRollingN * loss,
    minimalSpeedLimitMps: 58 + (flat.minimalSpeedLimitMps - 58) * loss,
  };
}

export function setTires(car, tires) {
  car.tires = tires;
  car.tireProfiles = tires.map(tire => profile(car.tuning.tireDamage, tire));
  car.activeTires = tires.some(tire => tire.state !== 'intact');
}

export function tireState(car, index) {
  const tire = car.tires[index], radiusScale = car.tireProfiles[index].radiusScale;
  return { ...tire, pressure: 1 - tire.deflateSeconds / car.tuning.tireDamage.deflateSeconds,
    radiusScale, radiusM: car.tuning.radiusM * radiusScale, radiusDropM: car.tuning.radiusM * (1 - radiusScale) };
}

export function tireStates(car) {
  return Object.fromEntries(WHEEL_NAMES.map((wheel, i) => [wheel, tireState(car, i)]));
}

function transition(car, index, state, detail, events) {
  const tire = car.tires[index], tuning = car.tuning.tireDamage;
  tire.state = state;
  if (state !== 'punctured') tire.deflateSeconds = tuning.deflateSeconds;
  car.tireProfiles[index] = profile(tuning, tire);
  car.activeTires = true;
  car.resampleTires = true;
  events.push([`vehicle:tire-${state}`, { id: car.id, wheel: WHEEL_NAMES[index], ...tireState(car, index), ...detail }]);
}

export function applyTireDamage(car, index, detail, events) {
  const tire = car.tires[index], tuning = car.tuning.tireDamage;
  if (tire.state === 'detached') return;
  tire.damage = clamp(tire.damage + detail.amount, 0, 1);
  if (tire.state !== 'rim' && tire.damage >= tuning.rimAmount) transition(car, index, 'rim', detail, events);
  else if (detail.burst && (tire.state === 'intact' || tire.state === 'punctured')) transition(car, index, 'flat', detail, events);
  else if (tire.state === 'intact' && tire.damage >= tuning.punctureAmount) transition(car, index, 'punctured', detail, events);
}

export function advanceTires(car, dt, events) {
  const tuning = car.tuning.tireDamage;
  const moving = Math.abs(car.signedSpeed) >= tuning.wearSpeedMps;
  for (let i = 0; i < car.tires.length; i++) {
    const tire = car.tires[i];
    if (tire.state === 'punctured') {
      tire.deflateSeconds = Math.min(tuning.deflateSeconds, tire.deflateSeconds + dt);
      if (tire.deflateSeconds >= tuning.deflateSeconds - 1e-10)
        transition(car, i, 'flat', { amount: 0, point: null, cause: 'deflation' }, events);
      else car.tireProfiles[i] = profile(tuning, tire);
    } else if (tire.state === 'flat' && moving && (car.body == null || car.wheels[i]?.grounded)) {
      tire.flatDriveSeconds = Math.min(tuning.flatDriveSeconds, tire.flatDriveSeconds + dt);
      if (tire.flatDriveSeconds >= tuning.flatDriveSeconds - 1e-10)
        transition(car, i, 'rim', { amount: 0, point: null, cause: 'wear' }, events);
    }
  }
}

// Local points use the model's ground origin. Sampled hubs include suspension travel.
export function nearestWheel(car, localPoint, radius) {
  const t = car.tuning;
  let closest = radius * radius, wheel = -1;
  for (let i = 0; i < WHEEL_NAMES.length; i++) {
    if (car.tires[i].state === 'detached') continue;
    const hub = car.wheels[i] ? add(car.wheels[i].localHub, t.centerM) :
      [(i % 2 ? 1 : -1) * t.trackM / 2, t.radiusM * car.tireProfiles[i].radiusScale + car.minimalRideM,
        (i < 2 ? 1 : -1) * t.wheelbaseM / 2];
    const delta = sub(localPoint, hub), distance = dot(delta, delta);
    if (distance > closest || (wheel !== -1 && distance === closest)) continue;
    closest = distance;
    wheel = i;
  }
  return wheel;
}

export function minimalTraction(car) {
  let grip = 0, rollingN = 0, imbalanceN = 0, radiusScale = 0, speedLimitMps = 58;
  for (let i = 0; i < car.tireProfiles.length; i++) {
    const p = car.tireProfiles[i];
    grip += p.grip;
    rollingN += p.extraRollingN;
    imbalanceN += i % 2 ? p.extraRollingN : -p.extraRollingN;
    radiusScale += p.radiusScale;
    speedLimitMps = Math.min(speedLimitMps, p.minimalSpeedLimitMps);
  }
  const t = car.tuning;
  return { brakeScale: grip / 4, dragMps2: rollingN / car.massKg,
    pullPerM: imbalanceN / (car.massKg * 9.81 / 4) * t.tireDamage.minimalPullPerM,
    speedLimitMps, rideDropM: t.radiusM * (1 - radiusScale / 4) };
}

export function validateTires(raw, tuning) {
  if (raw === undefined) return newTires();
  if (!Array.isArray(raw) || raw.length !== WHEEL_NAMES.length) throw new TypeError('Invalid saved tires');
  return raw.map(tire => {
    const { state, damage, deflateSeconds, flatDriveSeconds } = tire ?? {};
    for (const [value, max] of [[damage, 1], [deflateSeconds, tuning.deflateSeconds], [flatDriveSeconds, tuning.flatDriveSeconds]]) {
      if (finite(value, 'tire damage or timer') < 0 || value > max) throw new RangeError('Invalid saved tire damage or timer');
    }
    const punctureDamage = damage >= tuning.punctureAmount && damage < tuning.rimAmount;
    const tireState = { state, damage, deflateSeconds, flatDriveSeconds };
    switch (state) {
      case 'detached':
        if (damage === 1 && deflateSeconds === tuning.deflateSeconds && flatDriveSeconds === 0) return tireState;
        break;
      case 'intact':
        if (damage < tuning.punctureAmount && deflateSeconds === 0 && flatDriveSeconds === 0) return tireState;
        break;
      case 'punctured':
        if (punctureDamage && deflateSeconds < tuning.deflateSeconds && flatDriveSeconds === 0) return tireState;
        break;
      case 'flat':
        if (punctureDamage && deflateSeconds === tuning.deflateSeconds && flatDriveSeconds < tuning.flatDriveSeconds) return tireState;
        break;
      case 'rim':
        if (deflateSeconds === tuning.deflateSeconds && (damage >= tuning.rimAmount ||
            (punctureDamage && flatDriveSeconds === tuning.flatDriveSeconds))) return tireState;
        break;
    }
    throw new RangeError('Invalid saved tire state progression');
  });
}
