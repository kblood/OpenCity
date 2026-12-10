const planarDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const facing = (yaw, x, z) => Math.sin(yaw) * x + Math.cos(yaw) * z;

// Pick a road on the same level and in the direction of the last sighting.
// Arc and occupancy adapters keep this independent of the game's road graph.
export function interceptionSite({ origin, heading, distance, minAhead, maxAhead = distance + 36,
  lanes, project, sample, available, endMargin = 5, maxLateral = 8 }) {
  const x = Math.sin(heading), z = Math.cos(heading);
  const predicted = { x: origin.x + x * distance, y: origin.y, z: origin.z + z * distance };
  let best = null;
  for (const lane of lanes) {
    if (lane.length < endMargin * 2) continue;
    const projection = project(lane, predicted);
    if (projection.distance > 35) continue;
    const s = Math.min(lane.length - endMargin, Math.max(endMargin, projection.s));
    const pose = sample(lane, s);
    const dx = pose.x - origin.x, dz = pose.z - origin.z;
    const ahead = dx * x + dz * z, lateral = dx * z - dz * x;
    if (ahead < minAhead || ahead > maxAhead || Math.abs(lateral) > maxLateral ||
        Math.abs((pose.y ?? 0) - (origin.y ?? 0)) > 2.4 || facing(pose.yaw, x, z) < .75) continue;
    const score = Math.abs(ahead - distance) + Math.abs(lateral) * 2;
    if ((!best || score < best.score) && available(lane, pose)) best = { lane, s, pose, lateral, score };
  }
  return best;
}

export function roadblockFormation(site, { lanes, project, sample, available, truck }) {
  const { pose, lane, s } = site;
  const members = [{ lane, s, pose, yawOffset: Math.PI / 2 }];
  let second;
  for (const other of lanes) {
    if (other.id === lane.id) continue;
    const arc = project(other, pose);
    if (arc.s < 6 || other.length - arc.s < 6 || arc.distance > 10) continue;
    const at = sample(other, arc.s);
    const gap = planarDistance(at, pose);
    if (gap < 2 || gap > 10 || Math.abs((at.y ?? 0) - (pose.y ?? 0)) > .8 ||
        Math.abs(Math.cos(at.yaw - pose.yaw)) < .9 || !available(other, at)) continue;
    // A neighbour lane that runs the same way closes the carriageway the player is on; an oncoming lane
    // (across a median) only fills the gap when no same-direction neighbour is free.
    const sameWay = Math.cos(at.yaw - pose.yaw) > 0;
    if (!second || (sameWay && !second.sameWay) || (sameWay === second.sameWay && gap < second.gap)) {
      second = { lane: other, s: arc.s, pose: at, yawOffset: .44, gap, sameWay };
    }
  }
  if (second) members.unshift(second);
  else if (s >= 13) {
    const at = sample(lane, s - 8);
    if (available(lane, at)) members.unshift({ lane, s: s - 8, pose: at, yawOffset: -.44, auxiliary: true });
  }
  if (truck && lane.length - s >= 17) {
    const at = sample(lane, s + 12);
    if (available(lane, at)) members.unshift({ lane, s: s + 12, pose: at, yawOffset: .14, truck: true, auxiliary: true });
  }
  return members;
}

// Sweep a tyre contact point across the strip's finite cross-section. Sampling
// only the new pose misses the strip at speed and on slower simulation tiers.
export function stripContact(strip, previous, current) {
  const { x, y = 0, z, yaw, halfWidth, pitch = 0 } = strip;
  const sine = Math.sin(yaw), cosine = Math.cos(yaw);
  const a = (previous[0] - x) * sine + (previous[2] - z) * cosine;
  const b = (current[0] - x) * sine + (current[2] - z) * cosine;
  const travel = b - a;
  if (Math.abs(travel) < .001 || Math.min(a, b) > .21 || Math.max(a, b) < -.21) return null;
  const t = Math.max(0, Math.min(1, -a / travel));
  const point = previous.map((coordinate, i) => coordinate + (current[i] - coordinate) * t);
  const along = a + travel * t;
  const lateral = (point[0] - x) * cosine - (point[2] - z) * sine;
  return Math.abs(lateral) <= halfWidth && Math.abs(point[1] - y + along * Math.tan(pitch)) < .28 ? point : null;
}
