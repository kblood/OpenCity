// C14 animals: where animals live in the generated city. Pure: city plan in, fauna zone descriptions and ground/blocked
// queries out (GameSystems fauna zones: rect zones tagged with a habitat `kind`, see docs/C14_ANIMALS_NOTES.md).
//
// Habitats taken from the city plan:
//   sidewalk  the 2.45 m band round every island (cats; dogs)
//   yard      the open lawn in front of each Alderbank house (cats; the odd dog)
//   park      Mallowmere Park islands, round the pond where there is one (dogs, cats)
//   plaza     the downtown plaza (dogs)
//   alley     the gaps between downtown buildings, where they are wide enough (cats)
// A zone's species come from HABITAT_FAUNA, restricted to the species the game has models for (`available`).

/** Habitat -> [[species, weight], ...]. Data, so a new world layout (W0) only tags zones; see the notes for the planned
 * beach, wetland, mangrove, pasture, farmyard and harbour rows. */
export const HABITAT_FAUNA = Object.freeze({
  yard: [['cat', 3], ['dog', 0.6]],
  sidewalk: [['pigeon', 3], ['cat', 1], ['dog', 1.2]],
  plaza: [['pigeon', 4], ['sparrow', 2], ['dog', 0.5]],
  park: [['squirrel', 3], ['pigeon', 2], ['dog', 2.5], ['sparrow', 2], ['cat', 0.6]],
  alley: [['rat', 3], ['cat', 2]],
  // R7-7b: the real city's harbour front and beach.
  shore: [['pigeon', 3], ['dog', 1], ['cat', 0.5]],
  beach: [['dog', 2.5], ['pigeon', 1]],
});

import { realFaunaTerrain, realFaunaZones } from './real-sites.js';

const LAWN_COLOR = '#74885d';

function rect(id, kind, x0, z0, x1, z1, fauna) {
  if (!(x1 - x0 >= 1.2 && z1 - z0 >= 1.2)) return null;
  return { id, kind, shape: 'rect', min: [x0, z0], max: [x1, z1], ...(fauna ? { fauna } : {}) };
}

/** Building, solid prop and tree footprints of a block, as [x0, z0, x1, z1] boxes grown by `pad`. */
function footprints(block, pad = 0) {
  const boxes = [];
  for (const { x, z, width, depth } of block.buildings) boxes.push([x - width / 2 - pad, z - depth / 2 - pad, x + width / 2 + pad, z + depth / 2 + pad]);
  for (const prop of block.props ?? []) {
    if (prop.solid) boxes.push([prop.x - prop.width / 2 - pad, prop.z - prop.depth / 2 - pad, prop.x + prop.width / 2 + pad, prop.z + prop.depth / 2 + pad]);
  }
  for (const { x, z } of block.trees) {
    const r = (block.plaza ? 1.2 : 0.2) + pad;
    boxes.push([x - r, z - r, x + r, z + r]);
  }
  return boxes;
}

function speciesFor(kind, available) {
  const list = (HABITAT_FAUNA[kind] ?? []).filter(([species]) => available.has(species));
  return list.length ? list : null;
}

/**
 * Fauna zone descriptions for the city (rect zones; each carries the species list the game can show there).
 * available: species with models (default cat and dog).
 */
export function cityFaunaZones(city, { available = new Set(['cat', 'dog']) } = {}) {
  if (city.real) {
    const out = [];
    realFaunaZones(city, zone => { if (!zone) return; const fauna = speciesFor(zone.kind, available); if (fauna) out.push({ ...zone, fauna }); }, rect);
    return out;
  }
  const { pitch, roadWidth, sidewalk } = city.grid;
  const h = (pitch - roadWidth) / 2;
  const zones = [];
  const add = zone => {
    if (!zone) return;
    const fauna = speciesFor(zone.kind, available);
    if (fauna) zones.push({ ...zone, fauna });
  };
  const blocks = [...city.blocks, ...(city.districtBlocks ?? [])];
  for (const block of blocks) {
    const { x, z, row, column } = block;
    const id = `${row}:${column}`;
    const district = block.district ?? 'downtown';
    if (district === 'highway') continue;
    // the sidewalk band, as four strips that do not overlap at the corners
    add(rect(`sidewalk:${id}:n`, 'sidewalk', x - h, z - h, x + h, z - h + sidewalk));
    add(rect(`sidewalk:${id}:s`, 'sidewalk', x - h, z + h - sidewalk, x + h, z + h));
    add(rect(`sidewalk:${id}:w`, 'sidewalk', x - h, z - h + sidewalk, x - h + sidewalk, z + h - sidewalk));
    add(rect(`sidewalk:${id}:e`, 'sidewalk', x + h - sidewalk, z - h + sidewalk, x + h, z + h - sidewalk));
    const inner = h - sidewalk;
    if (district === 'suburbs') {
      for (const [index, lawn] of (block.props ?? []).filter(prop => prop.color === LAWN_COLOR).entries()) {
        const x0 = lawn.x - lawn.width / 2, x1 = lawn.x + lawn.width / 2, z0 = lawn.z - lawn.depth / 2, z1 = lawn.z + lawn.depth / 2;
        const house = block.buildings.find(b => b.x > x0 && b.x < x1 && b.z > z0 && b.z < z1);
        if (!house) { add(rect(`yard:${id}:${index}`, 'yard', x0, z0, x1, z1)); continue; }
        const hz0 = house.z - house.depth / 2 - 0.4, hz1 = house.z + house.depth / 2 + 0.4;
        // the larger open strip in front of or behind the house
        const front = z1 - hz1, back = hz0 - z0;
        add(front >= back ? rect(`yard:${id}:${index}`, 'yard', x0 + 0.3, hz1, x1 - 0.3, z1 - 0.3)
          : rect(`yard:${id}:${index}`, 'yard', x0 + 0.3, z0 + 0.3, x1 - 0.3, hz0));
      }
    } else if (district === 'park') {
      if (block.pond) {
        // round the pond (24 x 18 m with its rim): north, south, west and east banks
        add(rect(`park:${id}:n`, 'park', x - inner, z - inner, x + inner, z - 9.6));
        add(rect(`park:${id}:s`, 'park', x - inner, z + 9.6, x + inner, z + inner));
        add(rect(`park:${id}:w`, 'park', x - inner, z - 9.6, x - 12.6, z + 9.6));
        add(rect(`park:${id}:e`, 'park', x + 12.6, z - 9.6, x + inner, z + 9.6));
      } else add(rect(`park:${id}`, 'park', x - inner, z - inner, x + inner, z + inner));
    } else if (district === 'downtown') {
      if (block.plaza) add(rect(`plaza:${id}`, 'plaza', x - inner, z - inner, x + inner, z + inner));
      else {
        // alleys: the cross of open ground between the four buildings
        const boxes = footprints(block, 0.25);
        const west = Math.max(x - inner, ...boxes.filter(b => b[2] <= x + 1).map(b => b[2]));
        const east = Math.min(x + inner, ...boxes.filter(b => b[0] >= x - 1).map(b => b[0]));
        const north = Math.max(z - inner, ...boxes.filter(b => b[3] <= z + 1).map(b => b[3]));
        const south = Math.min(z + inner, ...boxes.filter(b => b[1] >= z - 1).map(b => b[1]));
        add(rect(`alley:${id}:ns`, 'alley', west, z - inner, east, z + inner));
        add(rect(`alley:${id}:ew`, 'alley', x - inner, north, x + inner, south));
      }
    }
  }
  return zones;
}

/**
 * Ground and obstacle queries for the fauna core: `ground(x, z)` is the island (curb) height or the road, and
 * `blocked(x0, z0, x1, z1)` is true when a step ends inside a building, solid prop, tree, or the park pond.
 */
export function cityFaunaTerrain(city) {
  if (city.real) return realFaunaTerrain(city);
  const { pitch, roadWidth, curb } = city.grid;
  const h = (pitch - roadWidth) / 2;
  const origin = city.coordinates[0];
  const blocks = new Map();
  for (const block of [...city.blocks, ...(city.districtBlocks ?? [])]) {
    blocks.set(`${block.row}:${block.column}`, { block, boxes: footprints(block, 0.15) });
  }
  const cellOf = (x, z) => [Math.floor((z - origin) / pitch), Math.floor((x - origin) / pitch)];
  const entryAt = (x, z) => {
    const [row, column] = cellOf(x, z);
    return blocks.get(`${row}:${column}`);
  };
  const onIsland = (x, z) => {
    const entry = entryAt(x, z);
    return Boolean(entry) && Math.abs(x - entry.block.x) <= h && Math.abs(z - entry.block.z) <= h;
  };
  return {
    ground: (x, z) => onIsland(x, z) ? curb : 0,
    blocked(x0, z0, x1, z1) {
      const entry = entryAt(x1, z1);
      if (!entry) return false;
      const { block, boxes } = entry;
      if (block.pond) {
        const dx = (x1 - block.x) / 12.6, dz = (z1 - block.z) / 9.6;
        if (dx * dx + dz * dz < 1) return true;
      }
      for (const [bx0, bz0, bx1, bz1] of boxes) if (x1 > bx0 && x1 < bx1 && z1 > bz0 && z1 < bz1) return true;
      return false;
    },
    onIsland,
  };
}
