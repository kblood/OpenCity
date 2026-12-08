// Places a scenario or smoke needs that are not named anchors but follow from the world's own data, found the same way in both
// worlds: a kerb beside the player's start, a building wall with open ground in front of it, a building a car can drive into. They
// read the game's own collider boxes (cityCollisionLayout), so a building that B9 sites or B10 lots replaced is never picked and the
// real world's buildings (tile structures, not block.buildings) are found too.
import { cityCollisionLayout } from './generate.js';
import { insideAny, surfaceAt } from './anchors.js';

const AXES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * A box turned by a whole number of quarter turns (the real world's kit boxes mostly carry yaw pi) is an axis-aligned box: return
 * it without `orientation` (width and depth swapped for an odd quarter), so the axis-aligned searches below see it. Others as is.
 */
export function axisAligned(box) {
  if (!box.orientation) return box;
  const [qx, qy, qz, qw] = box.orientation;
  const quarters = Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qy * qy + qx * qx)) / (Math.PI / 2);
  const k = Math.round(quarters);
  if (Math.abs(quarters - k) > 1e-3 || Math.abs(qx) > 1e-6 || Math.abs(qz) > 1e-6) return box;
  const [w, h, d] = box.size;
  return { center: box.center, size: k % 2 ? [d, h, w] : [w, h, d] };
}

/** The solid boxes of the world's tiles (centre, size, `orientation` kept only for a box that is not on a quarter turn). */
export const colliderBoxes = city => cityCollisionLayout(city).chunks.flatMap(chunk => chunk.buildings).map(axisAligned);

/** Is a point inside any collider box (a camera eye, say)? */
export const insideCollider = (boxes, [x, y, z]) => insideAny(boxes, x, y, z, 0, 0);

/**
 * The world's buildings: grounded solid boxes at least 3 m wide, deep and tall (not tree trunks, planters, posts or kerb props),
 * and the footprint of every B9 building site (a site is a shell of thin wall panels; its footprint box, marked `site`, stands for
 * the whole building so a point inside it counts as inside the building).
 */
export function buildingBoxes(city, boxes = colliderBoxes(city)) {
  const solids = boxes.filter(box => box.size[0] >= 3 && box.size[2] >= 3 && box.size[1] >= 3 && box.center[1] - box.size[1] / 2 < 0.5);
  const curb = city.grid.curb;
  const sites = (city.buildingSites ?? []).filter(site => site.bounds && site.height > 0).map(({ id, bounds: { min, max }, height }) => ({
    center: [(min[0] + max[0]) / 2, curb + height / 2, (min[1] + max[1]) / 2], size: [max[0] - min[0], height, max[1] - min[1]], site: id }));
  return [...solids, ...sites];
}

/** The building box a point is inside, or null. */
export const buildingBoxAt = (boxes, [x, y, z]) => boxes.find(box => insideAny([box], x, y, z, 0, 0)) ?? null;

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
  const fits = boxes.filter(box => !box.orientation && !box.site && box.size[0] > 3 && box.size[1] > 4 && box.size[2] > 4 && box.center[1] - box.size[1] / 2 < 0.5)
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
  const candidates = boxes.filter(box => !box.orientation && !box.site && box.size[0] > 4 && box.size[2] > 4 && box.size[1] > 4 && box.center[1] - box.size[1] / 2 < 0.5)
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
