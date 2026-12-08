const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const CAR_LENGTH = 4.65;
export const IDM_DEFAULTS = Object.freeze({ timeGap: 1.05, minGap: 1.8, acceleration: 2.2, braking: 3.2, exponent: 4 });
// Per-vehicle driving profile. Hosts can supply longer, slower profiles (trucks) through the adapter.
export const DEFAULT_TRAFFIC_PROFILE = Object.freeze({ length: CAR_LENGTH, idm: IDM_DEFAULTS, wheelbase: 2.68, maxSteer: 0.51,
  lookahead: 2.5, politeness: 0.28, paceScale: 1 });
export const trafficSpan = (a, b) => ((a?.length ?? CAR_LENGTH) + (b?.length ?? CAR_LENGTH)) / 2;

export function idmAcceleration(speed, target, gap = Infinity, leaderSpeed = speed, tuning = IDM_DEFAULTS) {
  const { timeGap, minGap, acceleration, braking, exponent } = tuning;
  if (target <= 0) return speed > 0 ? -braking : 0;
  const desired = minGap + Math.max(0, speed * timeGap + speed * (speed - leaderSpeed) / (2 * Math.sqrt(acceleration * braking)));
  return clamp(acceleration * (1 - (speed / target) ** exponent - (desired / Math.max(0.1, gap)) ** 2), -8, acceleration);
}

export function mobilLaneChange({ before, after, oldFollowerBefore = 0, oldFollowerAfter = 0,
  newFollowerBefore = 0, newFollowerAfter = 0, politeness = 0.28, threshold = 0.24, safeBrake = 3.4, bias = 0 }) {
  return newFollowerAfter >= -safeBrake &&
    after - before + politeness * (oldFollowerAfter - oldFollowerBefore + newFollowerAfter - newFollowerBefore) + bias > threshold;
}

export function pursuitSteering(pose, target, wheelbase = 2.68, maxSteer = 0.51) {
  const dx = target.x - pose.x, dz = target.z - pose.z;
  const side = dx * Math.cos(pose.yaw) - dz * Math.sin(pose.yaw);
  const ahead = dx * Math.sin(pose.yaw) + dz * Math.cos(pose.yaw);
  if (ahead < 0) return Math.sign(side) || 1;
  return clamp(Math.atan2(2 * wheelbase * side, Math.max(0.3, dx * dx + dz * dz)) / maxSteer, -1, 1);
}

// Cars within this distance of the player are solid on every tier, with a full body or a proxy collider.
export const PROXY_RANGE = 75; // a margin over the 60 m body range: the list refreshes at the tier rate, a car does 17 m/s

export function trafficPhysicsTier(distance, current, quality, held = false) {
  if (held && current) return current;
  if (distance > (current ? 90 : 60)) return null;
  if (quality === 'HIGH') return 'medium';
  if (quality === 'MEDIUM' || quality === 'LOW') return 'low';
  return null;
}

export function canSpawnTraffic({ distance, visible, gap, bootstrap = false, inner, outer }) {
  return distance >= inner && distance <= outer && (!visible || bootstrap) && gap >= CAR_LENGTH + 3;
}
