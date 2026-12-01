import { Quaternion, Vector3 } from 'three';
import { ASTER_DYNAMICS, WHEEL_NAMES } from '../../vendor/extensions/vehicle-dynamics/index.js';
import { centeredBox, nearestHit, traceBox } from '../combat/resolve.js';

const { chassisOffsetM, chassisSizeM, trackM, wheelbaseM, radiusM } = ASTER_DYNAMICS;
const body = centeredBox(chassisOffsetM, chassisSizeM);
const cabin = centeredBox([0, 1.26, 0.05], [1.50, 0.40, 2.1]);
const HALF_WIDTH = 0.115;
const origin = new Vector3();
const rotation = new Quaternion();
const inverse = new Quaternion();
const start = new Vector3();
const ray = new Vector3();
const hub = new Vector3();
const point = new Vector3();
const normal = new Vector3();

export function wheelHub(car, i) {
  const wheel = car.wheels?.[i];
  if (wheel) return wheel.position;
  const radius = car.tires?.[WHEEL_NAMES[i]].radiusM ?? radiusM;
  return new Vector3(i % 2 ? trackM / 2 : -trackM / 2, radius + (car.tireRideDropM ?? 0),
    i < 2 ? wheelbaseM / 2 : -wheelbaseM / 2)
    .applyQuaternion(new Quaternion().fromArray(car.quaternion))
    .add(new Vector3().fromArray(car.position)).toArray();
}

// Intersect a tire cylinder along the axle, bounded by its two sidewalls.
function traceTire(length, radius) {
  const y = start.y - hub.y, z = start.z - hub.z;
  const x = start.x - hub.x;
  const a = ray.y ** 2 + ray.z ** 2;
  const b = y * ray.y + z * ray.z;
  const determinant = b ** 2 - a * (y ** 2 + z ** 2 - radius ** 2);
  let distance = Infinity;
  for (const side of [-1, 1]) {
    if (ray.x) {
      const t = (side * HALF_WIDTH - x) / ray.x;
      if (t >= 0 && t <= length && t < distance && (y + t * ray.y) ** 2 + (z + t * ray.z) ** 2 <= radius ** 2) {
        distance = t;
        normal.set(side, 0, 0);
      }
    }
    if (a && determinant >= 0) {
      const t = (-b + side * Math.sqrt(determinant)) / a;
      if (t >= 0 && t <= length && t < distance && Math.abs(x + t * ray.x) <= HALF_WIDTH) {
        distance = t;
        normal.set(0, y + t * ray.y, z + t * ray.z).normalize();
      }
    }
  }
  if (distance === Infinity) return null;
  point.copy(start).addScaledVector(ray, distance);
  return { distanceM: distance, localPoint: point.toArray(), point: point.applyQuaternion(rotation).add(origin).toArray(),
    normal: normal.applyQuaternion(rotation).toArray(), surface: 'tire' };
}

export function traceAster(from, to, car) {
  origin.fromArray(car.position);
  rotation.fromArray(car.quaternion);
  inverse.copy(rotation).invert();
  const shell = traceBox(from, to, origin, rotation, body);
  const glass = traceBox(from, to, origin, rotation, cabin);
  let hit = nearestHit(shell, glass);
  if (hit) hit.surface = hit === glass ? 'glass' : 'metal';
  start.copy(from).sub(origin).applyQuaternion(inverse);
  ray.copy(to).sub(from).applyQuaternion(inverse);
  const length = ray.length();
  if (!length) return null;
  ray.divideScalar(length);
  for (let i = 0; i < WHEEL_NAMES.length; i++) {
    const tire = car.tires?.[WHEEL_NAMES[i]];
    hub.fromArray(wheelHub(car, i)).sub(origin).applyQuaternion(inverse);
    hit = nearestHit(hit, traceTire(hit?.distanceM ?? length, tire?.radiusM ?? radiusM));
  }
  return hit && { ...hit, kind: 'vehicle', id: car.id };
}
