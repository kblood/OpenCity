// R7-7a: T2 off-street slot sources for the real-scale city, read from its sites instead of the legacy block plan:
//   - house driveways (the slab the site draws between the garage door and the street),
//   - garage stalls (the parking-garage-real archetype lists them; motel rooms list their own one-stall lots),
//   - lot fields: double-loaded rows of perpendicular stalls on the open ground of supermarkets, strip centres, motels and
//     apartment blocks, between the street edge and the building, clear of every solid box the site draws.
// Pure and deterministic (city in, same list out). Kerb slots come from the lane network's parking strips (city-slots.js).
export const STALL = Object.freeze({ pitch: 2.8, depth: 5.5, aisle: 7 });
const LOT_ARCHETYPES = new Set(['supermarket-real', 'strip-centre-real', 'motel-real', 'apartment-real']);
const MAX_PER_LOT = { 'apartment-real': 20, 'motel-real': 24 };
const DEFAULT_MAX = 48;
const Y = 0.17;

const yawOf = (dx, dz) => Math.atan2(dx, dz);
const axisOf = (dx, dz) => Math.abs(dx) >= Math.abs(dz) ? [Math.sign(dx) || 1, 0] : [0, Math.sign(dz) || 1];

/** Solid boxes that stand in the way of a parked car, as world rectangles [minX, minZ, maxX, maxZ]. */
function obstacles(site) {
  const out = [];
  for (const box of [...site.boxes, ...(site.details ?? []).filter(detail => detail.solid)]) {
    if (box.solid === false || box.size[1] < 0.5 || box.at[1] - box.size[1] / 2 > 3.2 || box.driveway) continue;
    const turned = Math.abs(Math.sin(box.yaw ?? 0)) > 0.7;
    const [w, d] = turned ? [box.size[2], box.size[0]] : [box.size[0], box.size[2]];
    out.push([box.at[0] - w / 2, box.at[2] - d / 2, box.at[0] + w / 2, box.at[2] + d / 2]);
  }
  return out;
}

const overlaps = (rect, list, pad) => list.some(o => rect[0] < o[2] + pad && rect[2] > o[0] - pad && rect[1] < o[3] + pad && rect[3] > o[1] - pad);

function houseSlots(site, district, out) {
  const mouth = site.boxes.find(box => box.driveway);
  if (!mouth) return;
  const [ix, iz] = axisOf(site.lot.x - mouth.at[0], site.lot.z - mouth.at[2]);
  // the driveway slab the site draws: a flat, non-solid box in line with the mouth, just inside it
  const slab = site.boxes.find(box => box.solid === false && box.size[1] < 0.3 && Math.min(box.size[0], box.size[2]) > 2.5 && Math.max(box.size[0], box.size[2]) < 12 &&
    Math.abs(box.at[0] - mouth.at[0]) < 0.6 + (iz ? 0 : 5) && Math.abs(box.at[2] - mouth.at[2]) < 6 + (ix ? 0 : 0) && box.color !== site.boxes[0]?.color && box !== mouth);
  const at = slab ? [slab.at[0], slab.at[2]] : [mouth.at[0] + ix * 5, mouth.at[2] + iz * 5];
  out.push({ id: `${site.id}:drive`, kind: 'driveway', position: [at[0], Y, at[1]], yaw: yawOf(-ix, -iz), district, tags: ['driveway'], public: false });
}

function lotField(site, district, out) {
  const mouths = site.boxes.filter(box => box.driveway);
  if (!mouths.length || !site.bounds) return;
  const [ix, iz] = axisOf(site.lot.x - mouths[0].at[0], site.lot.z - mouths[0].at[2]);
  const { min, max } = site.bounds;
  const block = obstacles(site);
  const mine = [];
  // v runs inward from the street edge, u along the street
  const alongX = iz !== 0;
  const edge = ix + iz > 0 ? (alongX ? min[1] : min[0]) : (alongX ? max[1] : max[0]);
  // a footpath from every door to the street edge stays free
  for (const door of site.doors ?? []) {
    const [dx, , dz] = door.at;
    block.push(alongX ? [dx - 2.4, Math.min(edge, dz), dx + 2.4, Math.max(edge, dz)] : [Math.min(edge, dx), dz - 2.4, Math.max(edge, dx), dz + 2.4]);
  }
  const inward = ix + iz;
  const [u0, u1] = alongX ? [min[0], max[0]] : [min[1], max[1]];
  const world = (u, v) => alongX ? [u, edge + inward * v] : [edge + inward * v, u];
  const depthMax = Math.abs(alongX ? max[1] - min[1] : max[0] - min[0]);
  for (let band = 0; band * (STALL.aisle + 2 * STALL.depth) < depthMax; band++) {
    const start = 1 + band * (STALL.aisle + 2 * STALL.depth) + STALL.aisle;
    for (const [row, nose] of [[0, 1], [1, -1]]) {
      const v = start + STALL.depth * (row + 0.5);
      for (let u = u0 + 3 + STALL.pitch / 2; u <= u1 - 3 - STALL.pitch / 2; u += STALL.pitch) {
        const [x, z] = world(u, v);
        const rect = alongX ? [x - 1.15, z - 2.75, x + 1.15, z + 2.75] : [x - 2.75, z - 1.15, x + 2.75, z + 1.15];
        if (x < min[0] + 2 || x > max[0] - 2 || z < min[1] + 2 || z > max[1] - 2 || overlaps(rect, block, 0.6) || overlaps(rect, mine, 0)) continue;
        mine.push(rect);
        const face = [ix * nose, iz * nose];
        out.push({ id: `${site.id}:lot${mine.length - 1}`, kind: 'perpendicular', position: [x, Y, z], yaw: yawOf(face[0], face[1]), district, tags: ['lot'], public: true });
        if (mine.length >= (MAX_PER_LOT[site.archetype] ?? DEFAULT_MAX)) return;
      }
    }
  }
}

/** Every off-street slot of a real city's sites (without the shared `size`; city-slots.js adds it). */
export function realLotSlots(city) {
  const out = [];
  for (const site of city.sites ?? []) {
    const district = site.site?.district ?? 'downtown';
    if (site.archetype === 'house-real') houseSlots(site, district, out);
    else if (site.archetype === 'parking-garage-real') {
      for (const slot of site.slots ?? []) if (slot.kind === 'car') out.push({ id: slot.id, kind: 'perpendicular', position: [slot.at[0], slot.at[1] + 0.01, slot.at[2]], yaw: slot.yaw, district, tags: ['garage'], public: true });
    } else if (LOT_ARCHETYPES.has(site.archetype)) {
      if (site.archetype === 'motel-real') {
        for (const garage of site.garages ?? []) for (const slot of garage.slots ?? []) {
          out.push({ id: `${garage.id}:${slot.id}`, kind: 'perpendicular', position: [slot.at[0], slot.at[1] + 0.01, slot.at[2]], yaw: slot.yaw, district, tags: ['lot'], public: false });
        }
      }
      lotField(site, district, out);
    }
  }
  return out;
}
