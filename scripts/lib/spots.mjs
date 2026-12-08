// Places a smoke needs that are not named anchors but follow from the world's own data, found the same way in both worlds:
// a kerb beside the player's start, and a building wall with open ground in front of it (the game's own collider boxes,
// city/generate.js cityCollisionLayout, so a building that B9 sites replaced is never picked).
import { cityCollisionLayout } from '../../src/game/city/generate.js';
import { insideAny, surfaceAt } from '../../src/game/city/anchors.js';

const AXES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** The solid building boxes of the world (centre, size, optional yaw quaternion `orientation`). */
export const colliderBoxes = city => cityCollisionLayout(city).chunks.flatMap(chunk => chunk.buildings);

/** Is a point inside any collider box (a camera eye, say)? */
export const insideCollider = (boxes, [x, y, z]) => insideAny(boxes, x, y, z, 0, 0);

/**
 * The kerb nearest `from` (default the player's start) along a world axis: `stand` (a pavement point), `toward` (the unit axis to
 * the road), `metres` (to the road's edge) and `yaw`, the heading that puts the road on the player's LEFT (A walks to it).
 */
export function kerbBeside(city, from = city.spawns.player.position) {
  const [sx, , sz] = from;
  let best = null;
  for (const toward of AXES) {
    for (let d = 0; d < 40; d += 0.05) {
      if (surfaceAt(city, sx + toward[0] * d, sz + toward[1] * d) !== 'road') continue;
      if (!best || d < best.metres) best = { stand: [sx, from[1], sz], toward, metres: Math.round(d * 100) / 100 };
      break;
    }
  }
  if (!best) throw new Error('no road within 40 m of the start');
  // the player's left for heading yaw is (cos yaw, -sin yaw) (yaw = atan2(x, z), 0 faces +z)
  best.yaw = Math.atan2(-best.toward[1], best.toward[0]);
  return best;
}

/**
 * An axis-aligned building box nearest `from` whose +x wall has 6 m of open pavement or road in front of it (on the wall's middle
 * line). Returns the box and `wall`, the x of that face. `skip` passes over the nearest ones (a second, different building).
 */
export function wallFacingEast(city, { from = city.spawns.player.position, skip = 0, boxes = colliderBoxes(city) } = {}) {
  const [sx, , sz] = from;
  const open = (x, z) => ['slab', 'road'].includes(surfaceAt(city, x, z)) && !insideAny(boxes, x, 0.2, z, 1.8, 0.3);
  const fits = boxes.filter(box => !box.orientation && box.size[0] > 3 && box.size[1] > 4 && box.size[2] > 4 && box.center[1] - box.size[1] / 2 < 0.5)
    .filter(box => {
      const wall = box.center[0] + box.size[0] / 2;
      for (let d = 0.6; d <= 6; d += 0.5) if (!open(wall + d, box.center[2])) return false;
      return true;
    })
    .sort((a, b) => Math.hypot(a.center[0] - sx, a.center[2] - sz) - Math.hypot(b.center[0] - sx, b.center[2] - sz));
  const box = fits[skip];
  if (!box) throw new Error('no building with open ground east of its wall');
  return { box, wall: box.center[0] + box.size[0] / 2, x: box.center[0], z: box.center[2], width: box.size[0], depth: box.size[2], height: box.size[1] };
}

/**
 * The nearest building box a car at `from` can drive straight into: axis-aligned, grounded, and the line from `from` to the box has
 * pavement or road under it and no other building in the way. Returns { x, z, width, depth, height } (the box's footprint).
 */
export function buildingAhead(city, from, { boxes = colliderBoxes(city), min = 12, max = 90 } = {}) {
  const [fx, , fz] = from;
  const footprint = box => ({ x: box.center[0], z: box.center[2], width: box.size[0], depth: box.size[2], height: box.size[1] });
  const inBox = (box, x, z, e = 0) => Math.abs(x - box.center[0]) < box.size[0] / 2 + e && Math.abs(z - box.center[2]) < box.size[2] / 2 + e;
  const candidates = boxes.filter(box => !box.orientation && box.size[0] > 4 && box.size[2] > 4 && box.size[1] > 4 && box.center[1] - box.size[1] / 2 < 0.5)
    .map(box => ({ box, distance: Math.hypot(box.center[0] - fx, box.center[2] - fz) }))
    .filter(({ distance }) => distance > min && distance < max)
    .sort((a, b) => a.distance - b.distance);
  for (const { box, distance } of candidates) {
    let clear = true;
    for (let d = 3; d < distance && clear; d += 0.75) {
      const x = fx + (box.center[0] - fx) * d / distance, z = fz + (box.center[2] - fz) * d / distance;
      if (inBox(box, x, z, 0.5)) break;   // reached this building's wall
      clear = ['slab', 'road'].includes(surfaceAt(city, x, z)) && !insideAny(boxes, x, 0.3, z, 1.4, 1.2);
    }
    if (clear) return footprint(box);
  }
  throw new Error(`no building a car at ${fx},${fz} can drive straight into`);
}
