// Slot generators: parallel kerb runs along a straight road, and angled or perpendicular rows in front of a lot. Pure geometry.
// Exclusions keep slots off driveways, hydrants, corners, bus stops and anything else a host lists:
//   { x, z, r }                      a circle (a hydrant: keep a car's half length plus a gap clear)
//   { min: [x, z], max: [x, z] }     an axis-aligned rectangle (a driveway mouth, a building site's clear zone)
// A slot is dropped when its footprint (a rotated rectangle, approximated by its bounding circle for circles and by the four
// corners plus the centre for rectangles) touches an exclusion.

const turn = (x, z, yaw) => [x * Math.cos(yaw) + z * Math.sin(yaw), -x * Math.sin(yaw) + z * Math.cos(yaw)];

/** World corners of a slot footprint: size = [width (across), length (along the heading)]. */
export function footprint({ position: [px, , pz], yaw, size: [width, length] }) {
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    const [x, z] = turn(a * width / 2, b * length / 2, yaw);
    return [px + x, pz + z];
  });
}

export function blocked(slot, exclusions) {
  if (!exclusions?.length) return false;
  const [px, , pz] = slot.position;
  const half = Math.hypot(slot.size[0], slot.size[1]) / 2;
  const corners = footprint(slot);
  for (const e of exclusions) {
    if (e.r !== undefined) {
      if (Math.hypot(e.x - px, e.z - pz) < e.r + (e.fit ? half : 0)) return true;
      continue;
    }
    const [x0, z0] = e.min, [x1, z1] = e.max;
    if ([[px, pz], ...corners].some(([x, z]) => x >= x0 && x <= x1 && z >= z0 && z <= z1)) return true;
    // A thin rectangle can sit inside a slot without containing any of its corners.
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const [lx, lz] = turn(cx - px, cz - pz, -slot.yaw);
    if (Math.abs(lx) <= slot.size[0] / 2 + (x1 - x0) / 2 && Math.abs(lz) <= slot.size[1] / 2 + (z1 - z0) / 2 &&
        Math.hypot(cx - px, cz - pz) < half + Math.hypot(x1 - x0, z1 - z0) / 2) return true;
  }
  return false;
}

/**
 * Parallel parking along one road segment, on both kerbs.
 *   from, to    [x, z] road centre at the two junction centres
 *   lateral     centre line to the car's centre line (half road width minus the kerb gap minus half the car's width)
 *   margin      distance from a junction centre to the nearest slot edge (half road, crosswalk and a car's room to turn)
 *   pitch       bay length, a car plus its gap
 *   sides       [1] only the left-of-travel kerb, [-1] the other, default both
 * Slots face their own kerb's traffic (right-hand traffic: the left normal (-dz, dx) is the +d lane's side).
 */
export function curbRun({ from, to, lateral, margin, pitch = 5.9, size = [1.9, 4.8], sides = [1, -1], exclusions, y = 0, jitter }) {
  const dx = to[0] - from[0], dz = to[1] - from[1], length = Math.hypot(dx, dz);
  if (!(length > 0)) return [];
  const ux = dx / length, uz = dz / length;
  const lx = -uz, lz = ux;
  const usable = length - 2 * margin;
  const count = Math.floor((usable + (pitch - size[1])) / pitch);
  const out = [];
  if (count < 1) return out;
  const packed = count * pitch - (pitch - size[1]);
  const start = margin + (usable - packed) / 2 + size[1] / 2;
  for (const side of sides) {
    for (let i = 0; i < count; i++) {
      const t = start + i * pitch + (jitter ? jitter(i, side) : 0);
      // +d kerb: the car heads along +d; the opposite kerb heads along -d.
      const yaw = Math.atan2(side > 0 ? ux : -ux, side > 0 ? uz : -uz);
      const slot = { index: i, side, t, kind: 'curb', yaw, size,
        position: [from[0] + ux * t + lx * side * lateral, y, from[1] + uz * t + lz * side * lateral] };
      if (!blocked(slot, exclusions)) out.push(slot);
    }
  }
  return out;
}

/**
 * A row of angled or perpendicular bays in front of a lot.
 *   origin      [x, z] the first bay's kerb-side point (where the front bumper rests)
 *   along       [x, z] unit vector the row runs along
 *   into        [x, z] unit vector pointing from the row into the bay (away from the street or lot edge)
 *   angle       degrees between the bay and the row: 90 perpendicular, 45 to 60 angled
 *   head        'in' (nose to the kerb, the usual way) or 'out' (reversed in)
 */
export function bayRow({ origin, along, into, count, pitch, size = [1.9, 4.8], angle = 90, head = 'in', y = 0, exclusions }) {
  const out = [];
  // The bay's own axis points from the open end to the kerb: `into` turned by (90 - angle) towards `along`.
  const slant = (90 - angle) * Math.PI / 180;
  const sign = head === 'in' ? -1 : 1;
  const axis = [into[0] * Math.cos(slant) + along[0] * Math.sin(slant), into[1] * Math.cos(slant) + along[1] * Math.sin(slant)];
  const spacing = angle >= 89 ? pitch : pitch / Math.sin(angle * Math.PI / 180);
  for (let i = 0; i < count; i++) {
    const kx = origin[0] + along[0] * pitch * (i + 0.5), kz = origin[1] + along[1] * pitch * (i + 0.5);
    const cx = kx + axis[0] * size[1] / 2, cz = kz + axis[1] * size[1] / 2;
    const slot = { index: i, kind: angle >= 89 ? 'perpendicular' : 'angled', size, position: [cx, y, cz],
      yaw: Math.atan2(sign * axis[0], sign * axis[1]), spacing };
    if (!blocked(slot, exclusions)) out.push(slot);
  }
  return out;
}
