// R7-8b: a straight run out of the fixture yard for the crash fixtures, found the same way in either world.
//
// The crash smokes drive a car with held keys along a line from the yard: into a parked car (`park`) or into a building wall
// (`wall`). The line must be free of everything a car body meets at bumper height in the static collision layout (block
// buildings, building sites, street trees, solid props, the plaza's shop boxes, bollards and signal poles) and of the street
// props (lamps, benches, bins, hydrants), tested as boxes against the run's whole width, not sampled: a 0.34 m tree trunk
// between two samples stopped the real city's wall run 10 m after the start. A parked target also needs raised pavement
// under it (no road, so no ambient traffic drives into the parked car or across the impact).
//
//   findRunway(city, layout, { kind: 'park' })  -> { heading: [hx, hz], side, back, level }
//   findRunway(city, layout, { kind: 'wall' })  -> { heading: [hx, hz], side, back, wall }
//
// Offsets are yard offsets along the line: a point `ahead` metres along it and `right` metres to its right is
// [hx * ahead + hz * right, hz * ahead - hx * right] from the yard (the fixture origin). `back` is where the run starts,
// `wall` where the wall face is (both metres ahead of the yard along the line).
import { SIGNAL_POLE, signalPoles, streetProps } from './props/layout.js';

const HEADINGS = [[0, 1], [1, 0], [0, -1], [-1, 0]];
const SIDES = [0, 6, -6, 12, -12, 18, -18];
const WALL_SIDES = [...SIDES, 3, -3, 9, -9, 15, -15];
const yawOf = q => q ? Math.atan2(2 * (q[3] * q[1] + q[0] * q[2]), 1 - 2 * (q[1] * q[1] + q[2] * q[2])) : 0;

/** Every solid a car body can meet between `low` and `high` metres above `ground`, as { center, size, yaw }. */
export function runwayObstacles(city, layout, { ground = 0, low = 0.3, high = 1.8, props = streetProps(city).props } = {}) {
  const curb = city.grid.curb;
  const boxes = [
    ...layout.chunks.flatMap(chunk => chunk.buildings.map(({ center, size, orientation }) => ({ center, size, yaw: yawOf(orientation) }))),
    ...streetProps(city).bollards.map(({ center, size }) => ({ center, size, yaw: 0 })),
    ...signalPoles(city).map(({ x, z }) => ({ center: [x, curb + SIGNAL_POLE.collider[1] / 2, z], size: SIGNAL_POLE.collider, yaw: 0 })),
    // A street prop's footprint is under a metre; a metre-wide box stands in for any of them.
    ...props.map(({ x, z }) => ({ center: [x, curb + 1, z], size: [1, 2, 1], yaw: 0, prop: true })),
  ];
  return boxes.filter(({ center, size }) => center[1] - size[1] / 2 < ground + high && center[1] + size[1] / 2 > ground + low);
}

// The box in the run's frame: `a` metres along the heading from the start, `l` to the right of the line.
function inFrame({ center, size, yaw }, [sx, sz], [hx, hz]) {
  const c = Math.cos(yaw), s = Math.sin(yaw), [w, , d] = size;
  let a0 = Infinity, a1 = -Infinity, l0 = Infinity, l1 = -Infinity;
  for (const [u, v] of [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]]) {
    const px = center[0] + u * c + v * s - sx, pz = center[2] - u * s + v * c - sz;
    const a = px * hx + pz * hz, l = px * hz - pz * hx;
    a0 = Math.min(a0, a); a1 = Math.max(a1, a); l0 = Math.min(l0, l); l1 = Math.max(l1, l);
  }
  return { a0, a1, l0, l1 };
}

/** The first obstacle a `halfWidth`-wide strip from `start` along `heading` meets within `length` metres: { box, a0, a1, l0, l1 } or null. */
export function firstObstacle(obstacles, start, heading, length, halfWidth) {
  let best = null;
  for (const box of obstacles) {
    const reach = Math.hypot(box.size[0], box.size[2]) / 2 + halfWidth;
    if (Math.abs(box.center[0] - start[0]) > length + reach || Math.abs(box.center[2] - start[1]) > length + reach) continue;
    const frame = inFrame(box, start, heading);
    if (frame.l0 < halfWidth && frame.l1 > -halfWidth && frame.a1 > 0 && frame.a0 < length && (!best || frame.a0 < best.a0)) best = { box, ...frame };
  }
  return best;
}

/** True when the strip stands on the raised slabs (pavement, plaza) all along: no road, so no traffic lane. */
function onPavement(slabs, start, [hx, hz], length, halfWidth) {
  for (let a = 0; a <= length; a += 0.5) for (const l of [-halfWidth, 0, halfWidth]) {
    const px = start[0] + hx * a + hz * l, pz = start[1] + hz * a - hx * l;
    if (!slabs.some(({ center, size, orientation }) => {
      const yaw = yawOf(orientation), c = Math.cos(yaw), s = Math.sin(yaw), dx = px - center[0], dz = pz - center[2];
      return Math.abs(dx * c - dz * s) < size[0] / 2 && Math.abs(dx * s + dz * c) < size[2] / 2;
    })) return false;
  }
  return true;
}

/**
 * kind 'park': a `runUp` metre run (`halfWidth` wide) then a `zone` metre stretch for the parked target (`zoneHalfWidth` wide,
 * a sideways truck), clear of obstacles, the zone on pavement. Lines that are on pavement from the start are preferred.
 * kind 'wall': from `back` (default 26 m behind the yard), the first obstacle is a wall face at least `minRun` metres away
 * that spans the car's width and stands `minHeight` tall; `skip` passes over that many such lines (a retry takes the next one).
 */
export function findRunway(city, layout, { kind = 'park', yard, ground = 0, props, runUp = 16, zone = 14, halfWidth = 1.6,
  zoneHalfWidth = 3.4, back: wallBack = -26, minRun = 56, maxRun = 200, carHalfWidth = 1.3, minHeight = 2.5, skip = 0 } = {}) {
  const [x, z] = yard;
  const obstacles = runwayObstacles(city, layout, { ground, ...(props ? { props } : {}) });
  const at = ([hx, hz], ahead, right) => [x + hx * ahead + hz * right, z + hz * ahead - hx * right];
  if (kind === 'wall') {
    let found = 0;
    for (const heading of HEADINGS) for (const side of WALL_SIDES) {
      const hit = firstObstacle(obstacles, at(heading, wallBack, side), heading, maxRun, carHalfWidth);
      if (hit && !hit.box.prop && hit.a0 >= minRun && hit.l0 <= -carHalfWidth && hit.l1 >= carHalfWidth && hit.box.size[1] >= minHeight) {
        if (found++ === skip) return { heading, side, back: wallBack, wall: wallBack + hit.a0 };
      }
    }
    return null;
  }
  const curb = city.grid.curb;
  const slabs = layout.chunks.flatMap(chunk => chunk.surfaces).filter(({ center, size }) => Math.abs(center[1] + size[1] / 2 - curb) < 0.02)
    .filter(({ center }) => Math.hypot(center[0] - x, center[2] - z) < 400);
  let fallback = null;
  for (const back of [0, -13, -24]) for (const heading of HEADINGS) for (const side of SIDES) {
    const start = at(heading, back, side), target = at(heading, back + runUp, side);
    if (firstObstacle(obstacles, start, heading, runUp, halfWidth) || firstObstacle(obstacles, target, heading, zone, zoneHalfWidth)) continue;
    if (!onPavement(slabs, target, heading, zone, zoneHalfWidth)) continue;
    if (onPavement(slabs, start, heading, runUp, halfWidth)) return { heading, side, back, level: true };
    fallback ??= { heading, side, back, level: false };
  }
  return fallback;
}
