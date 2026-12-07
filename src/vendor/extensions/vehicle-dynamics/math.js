import { vector } from '../host/system.js';

export const UP = Object.freeze([0, 1, 0]);
export const ZERO = Object.freeze([0, 0, 0]);
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = a => Math.hypot(...a);
export const unit = a => mul(a, 1 / norm(a));
export const horizontal = heading => [Math.sin(heading), 0, Math.cos(heading)];
export const yaw = angle => [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];
export const inverse = ([x, y, z, w]) => [-x, -y, -z, w];
export const headingOf = q => {
  const [x, , z] = rotate(q, [0, 0, 1]);
  // The right axis is still horizontal when a car is standing on its nose.
  return Math.hypot(x, z) > 1e-6 ? Math.atan2(x, z) : Math.atan2(-rotate(q, [1, 0, 0])[2], rotate(q, [1, 0, 0])[0]);
};

export function rotate([x, y, z, w], v) {
  const axis = [x, y, z], t = mul(cross(axis, v), 2);
  return add(v, add(mul(t, w), cross(axis, t)));
}

export function multiplyQuaternion(a, b) {
  const [x, y, z] = add(add(mul(a, b[3]), mul(b, a[3])), cross(a, b));
  return [x, y, z, a[3] * b[3] - dot(a, b)];
}

export function spinQuaternion(angular, dt) {
  const rate = norm(angular);
  if (rate < 1e-12) return [0, 0, 0, 1];
  const halfAngle = rate * dt / 2;
  return [...mul(angular, Math.sin(halfAngle) / rate), Math.cos(halfAngle)];
}

export function quaternion(value) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite) || Math.abs(norm(value) - 1) > 1e-5)
    throw new TypeError('Expected a unit quaternion [x, y, z, w]');
  return [...value];
}

export function copyMotion(motion) {
  return { position: vector(motion.position), quaternion: quaternion(motion.quaternion),
    linear: vector(motion.linear, 'linear'), angular: vector(motion.angular, 'angular') };
}
