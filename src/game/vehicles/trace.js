import { Quaternion, Vector3 } from 'three';
import { WHEEL_NAMES } from '../../vendor/extensions/vehicle-dynamics/index.js';
import { centeredBox, nearestHit, traceBox } from '../combat/resolve.js';
import { vehicleModel } from './catalog.js';

const boxes = new WeakMap();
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
  const { trackM, wheelbaseM, radiusM } = vehicleModel(car.modelId).definition.dynamics;
  const radius = car.tires?.[WHEEL_NAMES[i]]?.radiusM ?? radiusM;
  return new Vector3(i % 2 ? trackM / 2 : -trackM / 2, radius + (car.tireRideDropM ?? 0),
    i < 2 ? wheelbaseM / 2 : -wheelbaseM / 2)
    .applyQuaternion(new Quaternion().fromArray(car.quaternion))
    .add(new Vector3().fromArray(car.position)).toArray();
}

// Intersect a tire cylinder along the axle, bounded by its two sidewalls.
function traceTire(length, radius, halfWidth, wheel) {
  const y = start.y - hub.y, z = start.z - hub.z;
  const x = start.x - hub.x;
  const a = ray.y ** 2 + ray.z ** 2;
  const b = y * ray.y + z * ray.z;
  const determinant = b ** 2 - a * (y ** 2 + z ** 2 - radius ** 2);
  let distance = Infinity;
  for (const side of [-1, 1]) {
    if (ray.x) {
      const t = (side * halfWidth - x) / ray.x;
      if (t >= 0 && t <= length && t < distance && (y + t * ray.y) ** 2 + (z + t * ray.z) ** 2 <= radius ** 2) {
        distance = t;
        normal.set(side, 0, 0);
      }
    }
    if (a && determinant >= 0) {
      const t = (-b + side * Math.sqrt(determinant)) / a;
      if (t >= 0 && t <= length && t < distance && Math.abs(x + t * ray.x) <= halfWidth) {
        distance = t;
        normal.set(0, y + t * ray.y, z + t * ray.z).normalize();
      }
    }
  }
  if (distance === Infinity) return null;
  point.copy(start).addScaledVector(ray, distance);
  return { distanceM: distance, localPoint: point.toArray(), point: point.applyQuaternion(rotation).add(origin).toArray(),
    normal: normal.applyQuaternion(rotation).toArray(), surface: 'tire', wheel };
}

export function traceVehicle(from, to, car) {
  const { definition } = vehicleModel(car.modelId);
  const { dynamics: tuning, dimensionsM: [width, height, length], schema } = definition;
  if (!boxes.has(definition)) {
    // Leave openings at the wheel arches while retaining the sills and bumpers.
    const [bodyWidth, , bodyLength] = tuning.chassisSizeM;
    const [,, bodyZ] = tuning.chassisOffsetM;
    const upperBottom = tuning.radiusM * 1.65;
    const upperTop = height * 0.64;
    const sillBottom = tuning.radiusM * 0.80;
    const insideAxle = tuning.wheelbaseM / 2 - tuning.radiusM;
    const outsideAxle = tuning.wheelbaseM / 2 + tuning.radiusM;
    const panel = (bottom, top, start, end) => centeredBox(
      [0, (bottom + top) / 2, (start + end) / 2], [bodyWidth, top - bottom, end - start]);
    const body = schema === 1 ? [centeredBox(tuning.chassisOffsetM, tuning.chassisSizeM)] : [
      panel(upperBottom, upperTop, bodyZ - bodyLength / 2, bodyZ + bodyLength / 2),
      panel(sillBottom, upperBottom, -insideAxle, insideAxle),
      panel(sillBottom, upperBottom, bodyZ - bodyLength / 2, -outsideAxle),
      panel(sillBottom, upperBottom, outsideAxle, bodyZ + bodyLength / 2),
    ];
    const cabin = schema === 1 ? centeredBox([0, 1.26, 0.05], [1.50, 0.40, 2.1])
      : centeredBox([0, height * 0.77, -length * 0.08], [width * 0.70, height * 0.36, length * 0.47]);
    boxes.set(definition, { body, cabin });
  }
  const { body, cabin } = boxes.get(definition);
  origin.fromArray(car.position);
  rotation.fromArray(car.quaternion);
  inverse.copy(rotation).invert();
  let shell = null;
  for (const panel of body) shell = nearestHit(shell, traceBox(from, to, origin, rotation, panel));
  const glass = traceBox(from, to, origin, rotation, cabin);
  let hit = nearestHit(shell, glass);
  if (hit) hit.surface = hit === glass ? 'glass' : 'metal';
  start.copy(from).sub(origin).applyQuaternion(inverse);
  ray.copy(to).sub(from).applyQuaternion(inverse);
  const rayLength = ray.length();
  if (!rayLength) return null;
  ray.divideScalar(rayLength);
  for (let i = 0; i < WHEEL_NAMES.length; i++) {
    const wheel = WHEEL_NAMES[i], tire = car.tires?.[wheel];
    hub.fromArray(wheelHub(car, i)).sub(origin).applyQuaternion(inverse);
    hit = nearestHit(hit, traceTire(hit?.distanceM ?? rayLength, tire?.radiusM ?? tuning.radiusM,
      schema === 1 ? 0.115 : tuning.radiusM * 0.34, wheel));
  }
  return hit && { ...hit, kind: 'vehicle', id: car.id, modelId: definition.id };
}
