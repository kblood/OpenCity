// C16 city animals: where the birds and the perched cats are, from the city plan. Pure (no three.js, no DOM), so the
// tests read it directly. See docs/C16_ANIMALS_NOTES.md.
//
//   cityBirdSites(city)   pigeon flocks (the downtown plaza, some downtown sidewalks, the park paths and pond banks) and
//                         gull flocks (Brindle Quay: container tops and the crane beam as perches, the open quay lane;
//                         the park pond)
//   cityFloor(city)       floor(x, z): the top of whatever stands there (roof, container, tree crown), so birds fly over
//   catPerches(city)      Alderbank doorsteps and garden-wall tops a cat can sit on
import { realBirdSites, realCatPerches, realFloor } from './real-sites.js';

const LAWN_COLOR = '#74885d';
const WALL_COLOR = '#e1d8bc';

/** Birds and pets per renderer tier. birds: live birds (GameSystems BIRD_BUDGETS); pets: live cats and dogs, of which at
 * most `leashed` are walked by pedestrians and `perched` sit on walls and doorsteps. */
export const C16_TIERS = Object.freeze({
  MINIMAL: Object.freeze({ birds: 20, flocks: 'minimal', draw: 60, far: 16, shadows: false, radius: 55, pets: 0, leashed: 0, perched: 0 }),
  LOW: Object.freeze({ birds: 30, flocks: 'low', draw: 70, far: 20, shadows: false, radius: 65, pets: 4, leashed: 1, perched: 1 }),
  MEDIUM: Object.freeze({ birds: 44, flocks: 'mid', draw: 85, far: 26, shadows: false, radius: 75, pets: 8, leashed: 3, perched: 2 }),
  HIGH: Object.freeze({ birds: 60, flocks: 'high', draw: 100, far: 32, shadows: true, radius: 90, pets: 12, leashed: 4, perched: 3 }),
});

/** A stable 0..1 hash of a string. */
export function unitHash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

const allBlocks = city => [...city.blocks, ...(city.districtBlocks ?? [])];
const rect = (x0, z0, x1, z1) => ({ min: [x0, z0], max: [x1, z1] });

/**
 * Bird flock sites: [{ key, species, count, area?, perches?, center: [x, z], kind }]. `count` is the flock size wanted;
 * the host trims flocks to the tier's bird budget, nearest sites first.
 */
export function cityBirdSites(city) {
  if (city.real) return realBirdSites(city);
  const { pitch, roadWidth, sidewalk, curb } = city.grid;
  const h = (pitch - roadWidth) / 2;
  const inner = h - sidewalk;
  const sites = [];
  const add = site => {
    const c = site.area ? (site.area.min ? [(site.area.min[0] + site.area.max[0]) / 2, (site.area.min[1] + site.area.max[1]) / 2] : site.area.center)
      : [site.perches.reduce((s, p) => s + p[0], 0) / site.perches.length, site.perches.reduce((s, p) => s + p[2], 0) / site.perches.length];
    sites.push({ ...site, center: c });
  };
  for (const block of allBlocks(city)) {
    const { x, z, row, column } = block;
    const id = `${row}:${column}`;
    const district = block.district ?? 'downtown';
    if (district === 'highway') continue;
    if (district === 'downtown') {
      if (block.plaza) {
        // the open square between the benches and the four trees: the classic pigeon spot
        add({ key: `pigeon:plaza:${id}:n`, kind: 'plaza', species: 'pigeon', count: 10, area: rect(x - 8, z - 8, x + 8, z - 1.2) });
        // B9-2's storefront row stands on the square's south half: the south flock then takes the paving strip behind it.
        const south = [rect(x - 8, z + 1.2, x + 8, z + 8), rect(x - 8, z + 13.2, x + 8, z + 17)]
          .find(area => !(city.buildingSites ?? []).some(({ bounds: b }) => b && area.min[0] < b.max[0] + 0.5 && area.max[0] > b.min[0] - 0.5
            && area.min[1] < b.max[1] + 0.5 && area.max[1] > b.min[1] - 0.5));
        if (south) add({ key: `pigeon:plaza:${id}:s`, kind: 'plaza', species: 'pigeon', count: 8, area: south });
      }
      // a few sidewalks: a strip along one side of the block, off the corners
      for (const [side, strip] of [
        ['n', rect(x - h + 4, z - h + 0.3, x + h - 4, z - h + sidewalk - 0.3)],
        ['s', rect(x - h + 4, z + h - sidewalk + 0.3, x + h - 4, z + h - 0.3)],
        ['w', rect(x - h + 0.3, z - h + 4, x - h + sidewalk - 0.3, z + h - 4)],
        ['e', rect(x + h - sidewalk + 0.3, z - h + 4, x + h - 0.3, z + h - 4)],
      ]) {
        const key = `pigeon:walk:${id}:${side}`;
        if (unitHash(`${city.seed}:${key}`) < 0.22) add({ key, kind: 'sidewalk', species: 'pigeon', count: 6, area: strip });
      }
    } else if (district === 'park') {
      if (block.pond) {
        add({ key: `pigeon:pond:${id}:n`, kind: 'park', species: 'pigeon', count: 8, area: rect(x - inner + 2, z - inner + 1, x + inner - 2, z - 10) });
        add({ key: `pigeon:pond:${id}:s`, kind: 'park', species: 'pigeon', count: 6, area: rect(x - inner + 2, z + 10, x + inner - 2, z + inner - 1) });
        // gulls loaf on the bank and wheel over the water
        add({ key: `gull:pond:${id}`, kind: 'pond', species: 'gull', count: 3, area: rect(x + 13.4, z - 9, x + inner - 1, z + 9) });
      } else if (unitHash(`${city.seed}:pigeon:park:${id}`) < 0.6) {
        // round the crossing of the two paths
        add({ key: `pigeon:park:${id}`, kind: 'park', species: 'pigeon', count: 7, area: { center: [x + 0.5, z - 0.5], radius: 5.5 } });
      }
    } else if (district === 'docks') {
      // container stacks: the top box of each stack holds two gulls; the crane beam holds a row of them
      const stacks = new Map();
      for (const prop of block.props ?? []) {
        if (!prop.solid || Math.abs(prop.height - 2.45) > 0.01) continue;
        const k = `${prop.x.toFixed(2)}:${prop.z.toFixed(2)}`;
        const top = prop.y + prop.height / 2;
        if (!stacks.has(k) || stacks.get(k)[1] < top) stacks.set(k, [prop.x, top, prop.z]);
      }
      const perches = [];
      for (const [px, top, pz] of stacks.values()) for (const end of [-1, 1]) perches.push([px + end * 0.4, top, pz + end * 2.6]);
      for (const prop of block.props ?? []) {
        if (prop.width > 30 && prop.height > 1 && prop.y > curb + 10) {
          for (const ox of [-12, -4, 4, 12]) perches.push([prop.x + ox, prop.y + prop.height / 2, prop.z]);
        }
      }
      if (perches.length) {
        add({ key: `gull:quay:${id}`, kind: 'quay', species: 'gull', count: Math.min(6, 2 + Math.floor(perches.length / 6)), perches,
          area: rect(x - 5.2, z - inner + 1, x + 3.2, z + inner - 1) });
      }
    }
  }
  return sites;
}

/**
 * The top of whatever stands at (x, z): building roofs (plus the house gable), solid props (containers, crane legs),
 * tree crowns, else the ground (curb on an island, 0 on the road). Each block is rasterised to a 0.5 m height grid the
 * first time a bird flies over it, so a query is one array read (birds ask several times a frame each).
 */
export function cityFloor(city, { cell: step = 0.5 } = {}) {
  if (city.real) return realFloor(city);
  const { pitch, roadWidth, curb } = city.grid;
  const h = (pitch - roadWidth) / 2;
  const origin = city.coordinates[0];
  const n = Math.ceil(pitch / step);
  const KEY = 4096;
  const cells = new Map(); // row * KEY + column -> { block, boxes, grid: Float32Array | null }
  for (const block of allBlocks(city)) {
    const boxes = [];
    for (const b of block.buildings) {
      const roof = curb + b.height + (b.style === 'house' ? 0.9 : b.cap ? 0.3 : 0.1);
      boxes.push([b.x - b.width / 2 - 0.3, b.z - b.depth / 2 - 0.3, b.x + b.width / 2 + 0.3, b.z + b.depth / 2 + 0.3, roof]);
    }
    for (const p of block.props ?? []) {
      if (!p.solid && !(p.height > 1 && p.y > curb + 8)) continue;
      boxes.push([p.x - p.width / 2 - 0.2, p.z - p.depth / 2 - 0.2, p.x + p.width / 2 + 0.2, p.z + p.depth / 2 + 0.2, p.y + p.height / 2 + 0.1]);
    }
    for (const t of block.trees) boxes.push([t.x - 2.2, t.z - 2.2, t.x + 2.8, t.z + 2.6, curb + 5.6]);
    cells.set((block.row + KEY / 2) * KEY + block.column + KEY / 2, { block, boxes, grid: null });
  }
  // the exact query, sampled at each grid cell's centre to fill a block's grid
  const exact = (cell, x, z) => {
    const { block, boxes } = cell;
    let top = Math.abs(x - block.x) <= h && Math.abs(z - block.z) <= h ? curb : 0;
    for (const [x0, z0, x1, z1, y] of boxes) if (y > top && x > x0 && x < x1 && z > z0 && z < z1) top = y;
    return top;
  };
  const rasterise = (cell, x0, z0) => {
    const grid = new Float32Array(n * n);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      grid[r * n + c] = exact(cell, x0 + (c + 0.5) * step, z0 + (r + 0.5) * step);
    }
    return grid;
  };
  return (x, z) => {
    const row = Math.floor((z - origin) / pitch), column = Math.floor((x - origin) / pitch);
    const cell = cells.get((row + KEY / 2) * KEY + column + KEY / 2);
    if (!cell) return 0;
    const x0 = origin + column * pitch, z0 = origin + row * pitch;
    cell.grid ??= rasterise(cell, x0, z0);
    const c = Math.min(n - 1, Math.floor((x - x0) / step)), r = Math.min(n - 1, Math.floor((z - z0) / step));
    return cell.grid[r * n + c];
  };
}

/**
 * Spots in Alderbank where a cat sits: on the low garden wall by the pavement, or by the front door. [{ key, kind:
 * 'wall' | 'doorstep', position: [x, y, z], heading }]; y is the perch height (the wall top, or the ground at a door).
 */
export function catPerches(city) {
  if (city.real) return realCatPerches(city);
  const { curb } = city.grid;
  const spots = [];
  for (const block of allBlocks(city)) {
    if (block.district !== 'suburbs') continue;
    const id = `${block.row}:${block.column}`;
    const walls = (block.props ?? []).filter(p => p.color === WALL_COLOR && Math.abs(p.height - 0.88) < 0.01);
    const lawns = (block.props ?? []).filter(p => p.color === LAWN_COLOR);
    for (const [index, house] of block.buildings.filter(b => b.style === 'house').entries()) {
      const key = `cat:${id}:${index}`;
      const r = unitHash(`${city.seed}:${key}`);
      const lawn = lawns.find(l => Math.abs(house.x - l.x) < l.width / 2 && Math.abs(house.z - l.z) < l.depth / 2);
      const wall = walls.find(w => lawn && Math.abs(w.x - lawn.x) < lawn.width / 2 && Math.abs(w.z - lawn.z) < lawn.depth / 2 + 1.2);
      const street = house.facing >= 0 ? 0 : Math.PI;
      if (wall && r < 0.75) {
        const along = (unitHash(`${key}:x`) - 0.5) * (wall.width - 1);
        spots.push({ key, kind: 'wall', position: [wall.x + along, wall.y + wall.height / 2, wall.z], heading: street + (r - 0.25) * 2 });
      } else {
        const front = house.z + house.facing * (house.depth / 2 + 0.5);
        spots.push({ key, kind: 'doorstep', position: [house.x + 0.75, curb, front], heading: street + (r - 0.875) * 3 });
      }
    }
  }
  return spots;
}

/**
 * Trims sites near (px, pz) to a bird budget: nearest first, each flock at its wanted size or what is left (a flock of
 * fewer than 3 is not worth a flock). Returns [{ site, count }].
 */
export function planFlocks(sites, { position: [px, pz], radius, budget }) {
  const near = sites.map(site => ({ site, d: Math.hypot(site.center[0] - px, site.center[1] - pz) }))
    .filter(entry => entry.d < radius).sort((a, b) => a.d - b.d);
  const out = [];
  let left = budget;
  for (const { site } of near) {
    const count = Math.min(site.count, left);
    if (count < 3) continue;
    out.push({ site, count });
    left -= count;
  }
  return out;
}

/** Should this pedestrian walk a dog? Stable per person slot and life (generation), about one walker in `share`. */
export function walksDog(actor, seed, share = 0.14) {
  if (!actor || actor.guard || actor.fixture || actor.expired || actor.agent?.dead) return false;
  return unitHash(`${seed}:walker:${actor.id}:${actor.generation ?? 0}`) < share;
}

/** The hand holding the leash: right of the walker's hips, a little forward. [x, y, z]. */
export function leashHand(position, yaw, out = [0, 0, 0]) {
  const s = Math.sin(yaw), c = Math.cos(yaw);
  out[0] = position[0] - c * 0.28 + s * 0.12;
  out[1] = position[1] + 0.86;
  out[2] = position[2] + s * 0.28 + c * 0.12;
  return out;
}
