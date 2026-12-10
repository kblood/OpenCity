import { add, dot, mul, multiplyQuaternion, rotate, sub, unit, UP } from './math.js';

export function seatWorld(car, seat) {
  const { position, quaternion } = car.motion;
  const world = local => add(position, rotate(quaternion, local));
  return { position: world(seat.position), quaternion: multiplyQuaternion(quaternion, seat.quaternion),
    entry: world(seat.entry), exit: world(seat.exit), door: seat.door,
    ...(seat.requiresFrontSeatFolded ? { requiresFrontSeatFolded: true } : {}) };
}

export function safeExit(car, seat, physics) {
  if (!physics?.raycast) return null;
  const { entry, exit } = seatWorld(car, seat);
  const opts = { ...car.exitRay, ignore: car.body, skipBackfaces: false };
  const ray = (a, b) => physics.raycast(a, b, opts);
  const probe = ray(add(exit, [0, 0.65, 0]), add(exit, [0, -0.8, 0]));
  if (!probe || dot(probe.normal, UP) < 0.65) return null;
  const start = [entry[0], probe.point[1], entry[2]];
  const end = probe.point;
  const direction = unit(sub(end, start));
  const side = [-direction[2], 0, direction[0]];
  const radius = 0.26;
  // Sample the walking corridor at ankle, waist and shoulder height,
  // including the footprint's outside edges and clearance above the exit.
  for (const offset of [-radius, 0, radius]) {
    const lane = mul(side, offset);
    for (const height of [0.25, 0.9, 1.5]) {
      const lift = add(lane, [0, height, 0]);
      if (ray(add(start, lift), add(add(end, lift), mul(direction, radius)))) return null;
    }
    if (ray(add(end, add(lane, [0, 0.06, 0])), add(end, add(lane, [0, 1.85, 0])))) return null;
  }
  return { position: [...end], facing: direction };
}
