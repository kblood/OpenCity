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

/**
 * Does the ground-plan segment from [fx, fz] to [tx, tz] cross a box (centre, size, optional yaw-only `orientation`, the same boxes
 * insideAny reads), grown by `margin` metres? Heights are the caller's: pass only the boxes that stand in the line's height band.
 */
export function segmentHitsBox([fx, fz], [tx, tz], { center: [cx, , cz], size: [w, , d], orientation }, margin = 0) {
  let c = 1, s = 0;
  if (orientation) {
    const [qx, qy, qz, qw] = orientation;
    const yaw = Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qy * qy + qx * qx));
    c = Math.cos(yaw); s = Math.sin(yaw);
  }
  const local = (x, z) => [(x - cx) * c - (z - cz) * s, (x - cx) * s + (z - cz) * c];
  const [ax, az] = local(fx, fz), [bx, bz] = local(tx, tz);
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[ax - bx, ax + w / 2 + margin], [bx - ax, w / 2 + margin - ax], [az - bz, az + d / 2 + margin], [bz - az, d / 2 + margin - az]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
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

/** The B9 sites' doors as boxes (buildings/index.js gives each closed door a static wood or metal blocker). */
export const doorBoxes = city => (city.buildingSites ?? []).flatMap(site => (site.doors ?? []).map(({ at, size: [w, h, d], yaw = 0 }) =>
  ({ center: at, size: [w, h, Math.max(d, 0.2)], orientation: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] })));

/**
 * The nearest building a car at `from` can drive straight into: an axis-aligned grounded solid box or a B9 site footprint (the real
 * world's buildings are sites), with pavement or road under the line from `from` to it and no other solid or site in the way.
 * `yaw` (atan2(x, z), the car's heading) keeps to buildings within `cone` radians of it: ahead of a moving car, not behind it,
 * where the run would start with a U-turn round whatever stands beside the lane. Without `yaw` any direction counts.
 * `movers` (boxes: cars, parked or planned) block the line anywhere, inside a building's footprint too, as do the sites' doors
 * (a car meets a door's wood or metal, not the wall). A site's footprint is its whole parcel, lot, drive and yard with it: the
 * wall is the first of the site's own colliders the line meets inside it, and a site the line crosses to its centre without
 * meeting one is no target.
 * Returns { x, z, width, depth, height } (the footprint), `wall`, the [x, z] where the line meets the building, and `site` (its id
 * when the building is a site).
 */
export function buildingAhead(city, from, { boxes = colliderBoxes(city), movers = [], min = 12, max = 90, yaw, cone = Math.PI / 3 } = {}) {
  const [fx, , fz] = from;
  const inCone = box => {
    if (yaw === undefined) return true;
    const off = Math.atan2(box.center[0] - fx, box.center[2] - fz) - yaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) <= cone;
  };
  const sites = buildingBoxes(city, []);
  const blockers = [...movers, ...doorBoxes(city)];
  const footprint = (box, wall) => ({ x: box.center[0], z: box.center[2], width: box.size[0], depth: box.size[2], height: box.size[1], wall,
    site: box.site ?? null });
  const inBox = (box, x, z, e = 0) => Math.abs(x - box.center[0]) < box.size[0] / 2 + e && Math.abs(z - box.center[2]) < box.size[2] / 2 + e;
  const candidates = [...boxes, ...sites].filter(box => !box.orientation && box.size[0] > 4 && box.size[2] > 4 && box.size[1] > 4 && box.center[1] - box.size[1] / 2 < 0.5)
    .map(box => ({ box, distance: Math.hypot(box.center[0] - fx, box.center[2] - fz) }))
    .filter(({ box, distance }) => distance > min && distance < max && inCone(box))
    .sort((a, b) => a.distance - b.distance);
  for (const { box, distance } of candidates) {
    let wall = null;
    // the building's own colliders (its wall panels and entrance, centred inside its footprint) are where the car stops, not in
    // the way: from 1.5 m off the lane's centre the 1.2 m probe reached the legacy plaza building's wall panels a step before the
    // footprint and the search found no building at all
    const own = boxes.filter(other => inBox(box, other.center[0], other.center[2], 0.3));
    const others = boxes.filter(other => !own.includes(other));
    const otherSites = sites.filter(site => site !== box);
    for (let d = 3; d < distance; d += 0.75) {
      const x = fx + (box.center[0] - fx) * d / distance, z = fz + (box.center[2] - fz) * d / distance;
      if (insideAny(blockers, x, 0.3, z, 1.4, 1.2)) break;
      if (inBox(box, x, z, 0.5)) {
        // a solid box's face is its wall; inside a site's parcel the line carries on over open ground to the site's own colliders
        if (!box.site || insideAny(own, x, 0.3, z, 1.4, 1.2)) { wall = [x, z]; break; }
        continue;
      }
      if (!['slab', 'road'].includes(surfaceAt(city, x, z)) || insideAny(others, x, 0.3, z, 1.4, 1.2) ||
        insideAny(otherSites, x, 0.3, z, 1.4, 1.2)) break;
    }
    if (wall) return footprint(box, wall);
  }
  throw new Error(`no building a car at ${fx},${fz}${yaw === undefined ? '' : ` heading ${yaw.toFixed(2)}`} can drive straight into`);
}

/**
 * A lap round the block beside a car: from the lane under `from` heading `yaw` (atan2(x, z)), take the `turn` ('right' by default,
 * straight on where a junction has none) at every junction until the lap is back on its first lane. Returns `points` (the corners
 * where one lane's line meets the next, then the start again) and `metres`. Read from the lane graph, so it works in both worlds.
 * `offset(lane)` moves a lane's line sideways as the traffic does (metres, traffic's `lateral` sign: negative is left of the lane's
 * direction): a kerb lane is driven 1.25 m in from its centre, clear of the cars parked along it. `pullOut` (metres) starts the lap
 * with a point that far along that line ahead of `from`, so a car parked at the kerb steers out into the lane first.
 */
export function laneLap(city, from, yaw, { turn = 'right', maxLanes = 12, offset = () => 0, pullOut = 0 } = {}) {
  const { nodes, edges } = city.laneGraph;
  const node = new Map(nodes.map(n => [n.id, n]));
  const out = new Map();
  for (const edge of edges) {
    if (!out.has(edge.from)) out.set(edge.from, []);
    out.get(edge.from).push(edge);
  }
  const centre = lane => [node.get(lane.from), node.get(lane.to)];
  const ends = lane => {
    const [a, b] = centre(lane);
    const lateral = offset(lane);
    if (!lateral) return [a, b];
    const along = Math.atan2(b.x - a.x, b.z - a.z), dx = -Math.cos(along) * lateral, dz = Math.sin(along) * lateral;
    return [{ x: a.x + dx, z: a.z + dz }, { x: b.x + dx, z: b.z + dz }];
  };
  const heading = [Math.sin(yaw), Math.cos(yaw)];
  const [fx, , fz] = from;
  const offLine = lane => {
    const [a, b] = centre(lane);
    const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
    const t = Math.max(0, Math.min(1, ((fx - a.x) * dx + (fz - a.z) * dz) / (length * length)));
    return Math.hypot(a.x + dx * t - fx, a.z + dz * t - fz);
  };
  const start = edges.filter(edge => edge.kind === 'lane').filter(lane => {
    const [a, b] = centre(lane);
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    return length > 1 && ((b.x - a.x) * heading[0] + (b.z - a.z) * heading[1]) / length > 0.9;
  }).sort((p, q) => offLine(p) - offLine(q))[0];
  if (!start || offLine(start) > 4) throw new Error(`no lane under ${fx},${fz} heading ${yaw}`);
  // where the line through lane p meets the line through lane q (a lap corner)
  const corner = (p, q) => {
    const [a, b] = ends(p), [c, d] = ends(q);
    const r = [b.x - a.x, b.z - a.z], s = [d.x - c.x, d.z - c.z];
    const cross = r[0] * s[1] - r[1] * s[0];
    if (Math.abs(cross) < 1e-6) return [b.x, b.z];
    const t = ((c.x - a.x) * s[1] - (c.z - a.z) * s[0]) / cross;
    return [a.x + r[0] * t, a.z + r[1] * t];
  };
  const points = [];
  if (pullOut > 0) {
    const [a, b] = ends(start);
    const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
    const t = ((fx - a.x) * dx + (fz - a.z) * dz) / length + pullOut;
    points.push([a.x + dx / length * t, a.z + dz / length * t]);
  }
  let lane = start;
  for (let i = 0; i < maxLanes; i++) {
    const exits = (out.get(lane.to) ?? []).filter(edge => edge.kind === 'connector' && !edge.uTurn);
    const exit = exits.find(edge => edge.turn === turn) ?? exits.find(edge => edge.turn === 'straight');
    if (!exit) throw new Error(`lap stuck at the end of ${lane.id}`);
    const next = (out.get(exit.to) ?? []).find(edge => edge.kind === 'lane');
    if (!next) throw new Error(`no lane after ${exit.id}`);
    if (exit.turn !== 'straight') points.push(corner(lane, next));
    lane = next;
    if (lane === start) {
      const [a, b] = ends(start);
      const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
      const t = ((fx - a.x) * dx + (fz - a.z) * dz) / length;
      points.push([a.x + dx / length * t, a.z + dz / length * t]);
      let metres = Math.hypot(points[0][0] - fx, points[0][1] - fz);
      for (let k = 1; k < points.length; k++) metres += Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]);
      return { points, metres, lanes: i + 1 };
    }
  }
  throw new Error(`no ${turn}-turn lap within ${maxLanes} lanes from ${start.id}`);
}

/**
 * The spot nearest `from` where a car heading `yaw` has `ahead` metres of open pavement or road in front of it (and `behind` behind):
 * no solid box within `clearance` of its centre line from 0.3 m to 1.7 m up. `from` itself when it has the room. Searched on a 1 m
 * grid out to `radius`. Returns [x, z].
 */
export function openRun(city, from, yaw, { boxes = colliderBoxes(city), ahead = 20, behind = 3, clearance = 1.2, radius = 24 } = {}) {
  const [fx, , fz] = from;
  const reach = radius + ahead + behind + clearance + 2;
  const near = boxes.filter(box => Math.abs(box.center[0] - fx) < reach + Math.max(box.size[0], box.size[2]) &&
    Math.abs(box.center[2] - fz) < reach + Math.max(box.size[0], box.size[2]));
  const [sx, sz] = [Math.sin(yaw), Math.cos(yaw)];
  const open = (x, z) => {
    for (let d = -behind; d <= ahead; d += 0.5) {
      const px = x + sx * d, pz = z + sz * d;
      if (!['slab', 'road'].includes(surfaceAt(city, px, pz)) || insideAny(near, px, 0.3, pz, 1.4, clearance)) return false;
    }
    return true;
  };
  const offsets = [];
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) if (Math.hypot(dx, dz) <= radius) offsets.push([dx, dz]);
  offsets.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
  for (const [dx, dz] of offsets) if (open(fx + dx, fz + dz)) return [fx + dx, fz + dz];
  throw new Error(`no ${ahead} m run within ${radius} m of ${fx},${fz}`);
}
