// R7-7b: the animals of the real-scale city (C14 fauna zones, C16 bird sites and cat perches). The same shapes the legacy
// functions in zones.js and sites.js return, built from the real blocks, sites, water and zones instead of the 48 m grid.
// Pure and deterministic; read through the `city.real` branch of those functions.
import { CURB } from '../city/real-tiles.js';

const LAWN = '#6f8f54';
const unit = text => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
};
const rect = (x0, z0, x1, z1) => ({ min: [x0, z0], max: [x1, z1] });
const realBlocks = city => city.blocks.filter(b => b.face);

/** Sidewalk, yard, park, alley and shore zones. Each carries a habitat `kind`; the species come from HABITAT_FAUNA. */
export function realFaunaZones(city, add, rectZone) {
  const lakeZone = city.zones?.find(z => z.id === 'park:mallowmere');
  for (const block of realBlocks(city)) {
    const [x0, z0, x1, z1] = block.extent, [f0, g0, f1, g1] = block.face;
    // the sidewalk band: four strips between the slab edge and the block face
    add(rectZone(`sidewalk:${block.id}:n`, 'sidewalk', x0, z0, x1, g0));
    add(rectZone(`sidewalk:${block.id}:s`, 'sidewalk', x0, g1, x1, z1));
    add(rectZone(`sidewalk:${block.id}:w`, 'sidewalk', x0, g0, f0, g1));
    add(rectZone(`sidewalk:${block.id}:e`, 'sidewalk', f1, g0, x1, g1));
  }
  for (const site of city.sites) {
    if (site.archetype !== 'house-real') continue;
    const lawn = site.boxes.find(b => b.color === LAWN);
    if (lawn) add(rectZone(`yard:${site.id}`, 'yard', lawn.at[0] - lawn.size[0] / 2 + 0.3, lawn.at[2] - lawn.size[2] / 2 + 0.3, lawn.at[0] + lawn.size[0] / 2 - 0.3, lawn.at[2] + lawn.size[2] / 2 - 0.3));
  }
  for (const alley of city.alleys ?? []) add(rectZone(`alley:${alley.id}`, 'alley', ...alley.rect));
  if (lakeZone) add(rectZone('park:mallowmere', 'park', ...lakeZone.rect));
  for (const zone of city.zones ?? []) if (zone.kind === 'shore' || zone.kind === 'beach') add(rectZone(zone.id, zone.kind, ...zone.rect));
}

/** The low solid boxes (buildings, ramps, walls) and trees of the city in a 24 m hash, shared by the terrain and the floor. */
function obstacleGrid(city, { pad = 0, roofs = false } = {}) {
  const cell = 24, grid = new Map();
  const put = (box, top) => {
    for (let i = Math.floor(box[0] / cell); i <= Math.floor(box[2] / cell); i++) for (let j = Math.floor(box[1] / cell); j <= Math.floor(box[3] / cell); j++) {
      const id = `${i},${j}`; (grid.get(id) ?? grid.set(id, []).get(id)).push([...box, top]);
    }
  };
  for (const site of city.sites) for (const b of [...site.boxes, ...site.details]) {
    if (b.solid === false && !roofs) continue;
    const top = b.at[1] + b.size[1] / 2;
    if (top < CURB + 0.4 || b.size[1] < 0.3) continue;
    // The box's exact axis-aligned bounds at its yaw. (Its circumscribed circle, used before, made the 64 m storefront row at
    // yaw PI a 67 m square that took in the whole plaza in front of it, and the c14 cat and dog there could not take a step.)
    const c = Math.abs(Math.cos(b.yaw ?? 0)), s = Math.abs(Math.sin(b.yaw ?? 0));
    const hx = (c * b.size[0] + s * b.size[2]) / 2, hz = (s * b.size[0] + c * b.size[2]) / 2;
    put([b.at[0] - hx - pad, b.at[2] - hz - pad, b.at[0] + hx + pad, b.at[2] + hz + pad], top);
  }
  for (const block of city.blocks) for (const t of block.trees) { const s = t.s ?? 1; put([t.x - 0.2 * s - pad, t.z - 0.2 * s - pad, t.x + 0.2 * s + pad, t.z + 0.2 * s + pad], CURB + 5.6 * s); }
  return { cell, grid, at: (x, z) => grid.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`) ?? [] };
}

function slabQuery(city) {
  const cell = 64, grid = new Map();
  for (const block of city.blocks) for (const r of block.islandPieces ?? []) {
    for (let i = Math.floor(r[0] / cell); i <= Math.floor(r[2] / cell); i++) for (let j = Math.floor(r[1] / cell); j <= Math.floor(r[3] / cell); j++) {
      const id = `${i},${j}`; (grid.get(id) ?? grid.set(id, []).get(id)).push(r);
    }
  }
  return (x, z) => (grid.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`) ?? []).some(r => x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3]);
}

/** `ground(x, z)`: the slab (kerb) height or the road; `blocked(x0, z0, x1, z1)`: a step that ends in a building, tree or the water. */
export function realFaunaTerrain(city) {
  const onSlab = slabQuery(city), obstacles = obstacleGrid(city, { pad: 0.15 });
  const water = city.water;
  const onIsland = (x, z) => onSlab(x, z);
  return {
    ground: (x, z) => onSlab(x, z) ? CURB : 0,
    blocked(x0, z0, x1, z1) {
      if (water?.inHole(x1, z1, 0.4)) return true;
      for (const [bx0, bz0, bx1, bz1] of obstacles.at(x1, z1)) if (x1 > bx0 && x1 < bx1 && z1 > bz0 && z1 < bz1) return true;
      return false;
    },
    onIsland,
  };
}

/** The top of whatever stands at (x, z), so birds fly over roofs and crowns. */
export function realFloor(city) {
  const onSlab = slabQuery(city), obstacles = obstacleGrid(city, { pad: 0.3, roofs: true });
  return (x, z) => {
    let top = onSlab(x, z) ? CURB : 0;
    for (const [x0, z0, x1, z1, y] of obstacles.at(x, z)) if (y > top && x > x0 && x < x1 && z > z0 && z < z1) top = y;
    return top;
  };
}

/** Pigeon flocks on the plaza, a share of the downtown sidewalks and the lake banks; gulls on the mole and the quay. */
export function realBirdSites(city) {
  const sites = [];
  const add = site => {
    const c = site.area ? (site.area.min ? [(site.area.min[0] + site.area.max[0]) / 2, (site.area.min[1] + site.area.max[1]) / 2] : site.area.center)
      : [site.perches.reduce((s, p) => s + p[0], 0) / site.perches.length, site.perches.reduce((s, p) => s + p[2], 0) / site.perches.length];
    sites.push({ ...site, center: c });
  };
  // The plaza in front of the Wren plaza row (C8, which faces -z): its open paving is the classic pigeon spot, as the legacy plaza
  // square is: a north flock 1.2-8 m beyond the plaza centre (10 m out from the shopfronts) and a south one between it and the row.
  const plaza = city.plaza;
  if (plaza) {
    const x = plaza.lot.x, z = plaza.frontZ - 10;
    add({ key: `pigeon:plaza:${plaza.block}:n`, kind: 'plaza', species: 'pigeon', count: 10, area: rect(x - 8, z - 8, x + 8, z - 1.2) });
    add({ key: `pigeon:plaza:${plaza.block}:s`, kind: 'plaza', species: 'pigeon', count: 8, area: rect(x - 8, z + 1.2, x + 8, z + 6) });
  }
  for (const block of realBlocks(city)) {
    if (block.realDistrict !== 'downtown' && block.realDistrict !== 'midrise') continue;
    const [z0, z1] = [block.extent[1], block.extent[3]], [f0, g0, f1, g1] = block.face;
    for (const [side, strip] of [['n', rect(f0 + 6, z0 + 0.4, f1 - 6, g0 - 0.4)], ['s', rect(f0 + 6, g1 + 0.4, f1 - 6, z1 - 0.4)]]) {
      const key = `pigeon:walk:${block.id}:${side}`;
      if (unit(`${city.seed}:${key}`) < 0.2 && strip.max[1] - strip.min[1] > 1.2) add({ key, kind: 'sidewalk', species: 'pigeon', count: 6, area: strip });
    }
  }
  const lake = city.water?.lake;
  if (lake) {
    const [cx, cz] = lake.centre, [rx, rz] = lake.radius;
    add({ key: 'pigeon:lake:n', kind: 'park', species: 'pigeon', count: 8, area: rect(cx - rx * 0.8, cz - rz - 16, cx + rx * 0.8, cz - rz - 3) });
    add({ key: 'gull:lake', kind: 'pond', species: 'gull', count: 4, area: rect(cx - rx * 0.5, cz - rz * 0.4, cx + rx * 0.5, cz + rz * 0.4) });
  }
  const w = city.water;
  if (w) {
    const perches = [];
    for (let x = w.quay + 4; x <= w.mole.x1 - 4; x += 6) for (const z of [w.mole.z - 2.4, w.mole.z + 2.4]) perches.push([x, 0.62, z]);
    perches.push([w.mole.x1 - 1.2, 4.9, w.mole.z]);
    add({ key: 'gull:mole', kind: 'quay', species: 'gull', count: 6, perches, area: rect(w.quay + 2, w.mole.z - 3, w.mole.x1 - 2, w.mole.z + 3) });
    add({ key: 'gull:harbour', kind: 'quay', species: 'gull', count: 5, area: rect(w.quay + 4, 40, w.edge - 8, 200) });
    add({ key: 'gull:beach', kind: 'quay', species: 'gull', count: 4, area: rect(w.quay + 2, -w.edge + 20, w.quay + 40, w.mole.z - 25) });
  }
  return sites;
}

/** Doorsteps of the suburb houses: [{ key, kind, position, heading }] as catPerches returns them. */
export function realCatPerches(city) {
  const spots = [];
  for (const site of city.sites) {
    if (site.archetype !== 'house-real') continue;
    const { x, z, yaw } = site.lot, fx = Math.sin(yaw), fz = Math.cos(yaw);
    const body = site.boxes.filter(b => b.solid !== false && b.size[1] > 2);
    if (!body.length) continue;
    const depth = Math.max(...body.map(b => Math.abs((b.at[0] - x) * fx + (b.at[2] - z) * fz) + (Math.abs(b.size[0] * fx) + Math.abs(b.size[2] * fz)) / 2));
    const key = `cat:${site.id}`, r = unit(`${city.seed}:${key}`);
    spots.push({ key, kind: 'doorstep', position: [x + fx * (depth + 0.6) - fz * 0.75, CURB, z + fz * (depth + 0.6) + fx * 0.75], heading: yaw + (r - 0.5) * 3 });
  }
  return spots;
}
