import { Box3, Ray, Vector3 } from 'three';

const delta = new Vector3();

export function nearestHit(...hits) {
  let nearest = null;
  for (const hit of hits) if (hit && (!nearest || hit.distanceM < nearest.distanceM)) nearest = hit;
  return nearest;
}

// The crosshair selects the aim point. A second query from the gun owns damage,
// including any obstacle hidden below the shoulder camera's line of sight.
export function resolveShot({ eye, direction, grip, muzzle, range, trace, cover }) {
  const end = eye.clone().addScaledVector(direction, range);
  const sight = trace(eye, end);
  if (sight) end.fromArray(sight.point);
  const obstructed = cover(grip, muzzle);
  if (obstructed) return { hit: obstructed, blocked: true, end: new Vector3().fromArray(obstructed.point) };
  delta.subVectors(end, muzzle);
  if (delta.dot(direction) <= 0.005) return { hit: sight, blocked: true, end };
  // Extend slightly to preserve the same surface after float rounding.
  end.addScaledVector(delta.normalize(), 0.015);
  const hit = trace(muzzle, end);
  if (hit) end.fromArray(hit.point);
  return { hit, blocked: false, end };
}

export function traceBox(from, to, origin, rotation, box) {
  const inverse = rotation.clone().invert();
  const localStart = from.clone().sub(origin).applyQuaternion(inverse);
  const localEnd = to.clone().sub(origin).applyQuaternion(inverse);
  const direction = localEnd.sub(localStart);
  const length = direction.length();
  if (!length) return null;
  const local = new Ray(localStart, direction.divideScalar(length)).intersectBox(box, new Vector3());
  if (!local) return null;
  const distanceM = local.distanceTo(localStart);
  if (distanceM > length) return null;
  const normal = new Vector3();
  let nearest = Infinity;
  for (const axis of ['x', 'y', 'z']) {
    for (const [boundary, sign] of [[box.min, -1], [box.max, 1]]) {
      const distance = Math.abs(local[axis] - boundary[axis]);
      if (distance >= nearest) continue;
      nearest = distance;
      normal.set(0, 0, 0);
      normal[axis] = sign;
    }
  }
  return { distanceM, point: local.clone().applyQuaternion(rotation).add(origin).toArray(),
    localPoint: local.toArray(), normal: normal.applyQuaternion(rotation).toArray() };
}

export function centeredBox(center, size) {
  const half = new Vector3().fromArray(size).multiplyScalar(0.5);
  const middle = new Vector3().fromArray(center);
  return new Box3(middle.clone().sub(half), middle.add(half));
}

export function explosionFalloff(distance, radius) {
  return Math.max(0, 1 - distance / radius) ** 2;
}

export function damagePlayer(health, armor, damage) {
  const absorbed = Math.min(armor, damage * 0.65);
  return { health: Math.max(0, health - (damage - absorbed)), armor: armor - absorbed };
}

export function routeHit(hit, weapon, { pedestrian, vehicle, world }) {
  if (!hit) return null;
  if (hit.kind === 'pedestrian') return pedestrian(hit, weapon.damage, weapon.impulse);
  if (hit.kind === 'vehicle') return vehicle(hit, weapon.vehicleDamage, weapon.tireDamage);
  return world(hit);
}
