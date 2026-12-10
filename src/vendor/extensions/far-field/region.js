// Region massing: the built-up land beyond the playable city, filled from macro district outlines so the horizon is a
// city that goes on, not fog. Engine-free and deterministic (same zones and seed, same masses).
//
// A zone is `{ id, poly: [[x, z], ...], profile }`. A profile says how a district of that kind is built: a street grid
// (block pitch and street width), lots along the block edges, coverage, a height distribution and the facade presets
// the buildings draw with. Masses come out in the format of massing.js with group 'region'.
import { facadeSpec, FLAGS } from '../facades/params.js';
import { landmarkMasses, towerMasses } from './forms.js';
import { hash01, mass, seeded } from './massing.js';

/** Even-odd point-in-polygon test; poly is [[x, z], ...]. */
export function insidePolygon(poly, x, z) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Bounds [minX, minZ, maxX, maxZ] of a polygon. */
export function polygonBounds(poly) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of poly) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
  return [x0, z0, x1, z1];
}

/** Distance from (x, z) to a polyline [[x, z], ...]. */
export function polylineDistance(line, x, z) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, az] = line[i - 1], [bx, bz] = line[i];
    const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

/**
 * Facade presets by building type. Each is a function of a seeded random returning facadeSpec numbers; the wall tint
 * comes with it. These mirror the near city's choices (OpenCity facades.js / R7-3 styles) so a far district reads like
 * the streets the player drives.
 */
const pick = (random, list) => list[Math.floor(random() * list.length) % list.length];
const between = (random, lo, hi) => lo + (hi - lo) * random();
// Wall tints span what a real skyline shows from afar: pale render and stone, buff and red brick, weathered and dark concrete.
const STUCCO = ['#efe4cf', '#e8d9bd', '#f1e6d6', '#ded3bf', '#d9c9ae', '#f0dccb', '#e5e0d2', '#cdbb9c', '#d8c7b4', '#c9b7a3'];
const BRICK = ['#9a5a45', '#a8674e', '#8f5444', '#b07a5f', '#7d4a3c', '#6e4236', '#c29a74', '#a88466', '#874f3f'];
const CONCRETE = ['#c9c5bb', '#bfb9ad', '#d2cdc2', '#b5b1a8', '#a8a49b', '#9a968e', '#8b877f', '#b3a998', '#7e7c78'];
const METAL = ['#b9bdbf', '#a9b0b3', '#c6c3b9', '#8d9599', '#d0cdc4', '#7c8a8f', '#9aa39a'];
const TOWER_PALE = ['#d9d5cc', '#e4e1d8', '#cfcabe', '#bfc3c4', '#d6cfc2'];
const STONE = ['#d8cbb0', '#c9b79a', '#e2d9c8', '#bba98d', '#cdb9a6', '#a99d8c'];
// Beachfront condominiums: mostly white and cream render, with the coast's sand, peach, coral and pale aqua ones.
// A strip of them is not one white wall: weathered cream, sand and stone, the odd salmon or grey-blue one, older ones greyed.
const CONDO = ['#f4f1ea', '#efe8da', '#e9eef0', '#f1e3cf', '#e2ece9', '#f3e6de', '#ece9e2', '#ead3b0', '#f0cdb4', '#e3b9a2', '#cfe2e0', '#dfe8d2', '#e8dcb8',
  '#cdbb9f', '#d6b49c', '#b9c5c7', '#c8c2b4', '#d9c3a0', '#a9b4b2'];
// Tree canopy from afar: live oak, sea grape and palm greens, darker than the lawns under them.
const TREE = ['#3d5530', '#465e36', '#38492b', '#4f6440', '#41573a', '#566a42', '#334a2e'];
const ROOF = ['#7d5a4a', '#8a6a55', '#6e5446', '#9a7158', '#5f5651', '#7a7068'];

export const FACADE_PRESETS = Object.freeze({
  house(random) {
    const brick = random() < 0.3;
    return { color: brick ? pick(random, BRICK) : pick(random, STUCCO), spec: facadeSpec({ layer: brick ? 'brick' : random() < 0.5 ? 'siding' : 'stucco',
      scheme: 'punched', seed: random(), bay: between(random, 3.2, 4.2), storey: 3.0, ground: 3.0, parapet: 0, lit: 0.42,
      window: { width: 1.2, sill: 0.95, head: 2.2 }, room: 'apartment', roof: 'roof-tile', wear: between(random, 0.25, 0.5), trim: 0.92 }) };
  },
  walkup(random) {
    const brick = random() < 0.55;
    return { color: brick ? pick(random, BRICK) : pick(random, STUCCO), spec: facadeSpec({ layer: brick ? 'brick' : 'stucco', scheme: 'punched',
      seed: random(), flags: random() < 0.5 ? FLAGS.retail | FLAGS.streetPZ : 0, bay: between(random, 3.0, 3.7), storey: 3.1, ground: 4.2,
      window: { width: between(random, 1.1, 1.5), sill: 0.85, head: 2.5 }, lit: between(random, 0.3, 0.5), room: 'apartment', wear: between(random, 0.35, 0.7) }) };
  },
  apartment(random) {
    const band = random() < 0.4, brick = !band && random() < 0.35;
    return { color: pick(random, brick ? BRICK : band ? STUCCO : CONCRETE), spec: facadeSpec({ layer: brick ? 'brick' : band ? 'stucco' : 'concrete', scheme: band ? 'ribbon' : 'punched',
      seed: random(), bay: band ? 3.2 : 3.0, storey: 3.1, ground: 4.5, window: band ? { width: 3, sill: 0.9, head: 2.3 } : { width: 1.6, sill: 0.9, head: 2.4 },
      lit: between(random, 0.32, 0.5), room: 'apartment', wear: between(random, 0.3, 0.6) }) };
  },
  office(random) {
    return { color: pick(random, CONCRETE), spec: facadeSpec({ layer: 'concrete', scheme: 'ribbon', seed: random(), flags: FLAGS.frameMetal,
      bay: between(random, 2.8, 3.2), storey: 3.6, ground: 5.0, window: { width: 3, sill: 0.95, head: 2.8 }, lit: between(random, 0.3, 0.45), room: 'office',
      wear: between(random, 0.3, 0.55) }) };
  },
  tower(random) {
    // Most towers are curtain wall; a share are precast or stone with punched or ribbon windows, which gives a skyline its
    // warm and pale tones between the glass.
    const roll = random();
    if (roll < 0.6) {
      const bay = pick(random, [1.5, 1.8, 2.4, 3.0]), storey = pick(random, [3.6, 3.8, 4.0, 4.2]);
      return { color: pick(random, CONCRETE), spec: facadeSpec({ layer: 'concrete', scheme: 'curtain', seed: random(), bay, storey, ground: 5.5,
        parapet: 1.2, window: { width: bay, sill: 0, head: storey }, room: random() < 0.75 ? 'office' : 'hotel', lit: between(random, 0.34, 0.52), wear: 0.3, trim: 0.8 }) };
    }
    const ribbon = roll < 0.8;
    return { color: pick(random, ribbon ? TOWER_PALE : STONE), spec: facadeSpec({ layer: ribbon ? 'concrete' : 'stucco', scheme: ribbon ? 'ribbon' : 'punched',
      seed: random(), flags: FLAGS.frameMetal, bay: ribbon ? 3.0 : between(random, 1.8, 2.6), storey: between(random, 3.5, 3.9), ground: 5.5, parapet: 1.2,
      window: ribbon ? { width: 3, sill: 0.8, head: 3.1 } : { width: 1.5, sill: 0.8, head: 3.0 }, room: 'office', lit: between(random, 0.32, 0.5), wear: 0.3, trim: 0.75 }) };
  },
  condo(random) {
    // Florida beachfront condominium: pale render, balcony bands (ribbon glazing), tall storeys of flats; a newer one is
    // a glass tower. Many flats are second homes, so fewer windows are lit at night than in a city block.
    if (random() < 0.28) {
      return { color: pick(random, CONCRETE), spec: facadeSpec({ layer: 'concrete', scheme: 'curtain', seed: random(), bay: between(random, 1.8, 3.0),
        storey: between(random, 3.1, 3.4), ground: 6, parapet: 1.4, window: { width: 3, sill: 0, head: 3.3 }, room: 'apartment',
        lit: between(random, 0.18, 0.42), wear: 0.15, trim: 0.9 }) };
    }
    return { color: pick(random, CONDO), spec: facadeSpec({ layer: 'stucco', scheme: random() < 0.7 ? 'ribbon' : 'punched', seed: random(), bay: between(random, 3.0, 3.8),
      storey: between(random, 3.0, 3.3), ground: 5.5, parapet: 1.1, window: { width: 2.8, sill: 0.15, head: 2.7 }, room: random() < 0.85 ? 'apartment' : 'hotel',
      lit: between(random, 0.18, 0.45), wear: between(random, 0.15, 0.35), trim: 0.95 }) };
  },
  hotel(random) {
    return { color: pick(random, STUCCO), spec: facadeSpec({ layer: 'stucco', scheme: random() < 0.5 ? 'ribbon' : 'punched', seed: random(), bay: 3.4,
      storey: 3.0, ground: 5.0, window: { width: 2.6, sill: 0.4, head: 2.5 }, room: 'hotel', lit: between(random, 0.4, 0.6), wear: 0.3 }) };
  },
  shed(random) {
    const roll = random();
    return { color: pick(random, METAL), spec: facadeSpec({ layer: roll < 0.55 ? 'metal-rib' : roll < 0.8 ? 'block' : 'concrete', scheme: 'industrial',
      seed: random(), flags: FLAGS.streetPZ, bay: between(random, 5.6, 6.6), storey: 2.6, ground: 5, parapet: 0.45,
      window: { width: 4, sill: 0.9, head: 2.4 }, lit: 0.2, room: 'storage', roof: 'membrane', wear: between(random, 0.45, 0.8), trim: 0.35 }) };
  },
  retail(random) {
    return { color: pick(random, STUCCO), spec: facadeSpec({ layer: 'stucco', scheme: 'ribbon', seed: random(), flags: FLAGS.retail | FLAGS.streetPZ,
      bay: 3.0, storey: 4.5, ground: 4.5, window: { width: 3, sill: 0.45, head: 3.2 }, room: 'shop', lit: 0.8, wear: 0.4 }) };
  },
});

/**
 * Profiles: how a district kind is built. block = street pitch (m), street = right-of-way, lot = [frontage, depth],
 * coverage = share of a lot's area under the building, types = [[preset, weight, [minH, maxH]], ...]. Heights are drawn
 * skewed low (most buildings near the minimum, a few near the maximum), so a skyline has a profile.
 *
 * node: the buildings round a density centre (fillRegion `nodes`: a downtown core, a station, a mall), drawn instead of
 * `types` with a chance that grows towards the centre; their heights are drawn from [min, the node's peak]. shore: the
 * buildings on lots within the `shore` test (the beachfront), e.g. the condominium towers of a barrier island.
 * waterTowers: one municipal water tower per this many square kilometres of the zone (US suburbs and towns).
 * trees: tree clumps per hectare (type 'trees', facade-less green masses): street trees, yards, hammocks and shore scrub,
 * so a far district has a green floor and a far shore a dark band under its towers.
 */
export const PROFILES = Object.freeze({
  cbd: { block: 120, street: 24, lot: [40, 46], coverage: 0.72, fill: 0.92, types: [['office', 0.5, [22, 72]], ['apartment', 0.35, [20, 56]], ['tower', 0.15, [45, 100]]], trees: 0.3,
    node: [['tower', 0.5, [60, 270]], ['office', 0.3, [36, 100]], ['apartment', 0.2, [30, 72]]] },
  midrise: { block: 110, street: 20, lot: [26, 34], coverage: 0.74, fill: 0.88, types: [['walkup', 0.48, [11, 22]], ['apartment', 0.3, [16, 34]], ['office', 0.17, [18, 42]], ['tower', 0.05, [32, 58]]], trees: 1.2,
    node: [['tower', 0.45, [40, 130]], ['apartment', 0.35, [24, 64]], ['office', 0.2, [24, 80]]] },
  resort: { block: 120, street: 20, lot: [36, 40], coverage: 0.6, fill: 0.8, types: [['hotel', 0.55, [16, 64]], ['apartment', 0.25, [12, 30]], ['house', 0.2, [3.4, 6.5]]], trees: 3,
    node: [['condo', 0.6, [36, 150]], ['hotel', 0.4, [24, 90]]], shore: [['condo', 0.62, [30, 170]], ['hotel', 0.24, [18, 84]], ['apartment', 0.14, [10, 28]]] },
  suburb: { block: 140, street: 16, lot: [20, 34], coverage: 0.36, fill: 0.82, types: [['house', 0.9, [3.2, 6.6]], ['walkup', 0.06, [7, 12]], ['retail', 0.04, [4.5, 6]]], trees: 4,
    node: [['apartment', 0.5, [12, 48]], ['office', 0.25, [12, 40]], ['walkup', 0.25, [9, 16]]], waterTowers: 4 },
  industrial: { block: 170, street: 22, lot: [58, 70], coverage: 0.58, fill: 0.78, types: [['shed', 0.86, [7, 15]], ['office', 0.08, [10, 18]], ['retail', 0.06, [5, 7]]], trees: 0.6,
    node: [['office', 0.6, [14, 36]], ['shed', 0.4, [10, 18]]], waterTowers: 6 },
  village: { block: 160, street: 14, lot: [24, 36], coverage: 0.3, fill: 0.45, types: [['house', 0.92, [3.2, 6]], ['retail', 0.08, [4.5, 6]]], trees: 3,
    node: [['walkup', 0.6, [7, 14]], ['retail', 0.4, [5, 8]]], waterTowers: 3 },
  rural: { block: 420, street: 10, lot: [40, 60], coverage: 0.12, fill: 0.12, types: [['house', 0.6, [3.5, 6]], ['shed', 0.4, [5, 9]]], trees: 1.4 },
});

/** Buildings this tall (above their ground) or taller take a tower form (forms.js): setbacks, crowns, plant, spires. */
export const FORM_HEIGHT = 36;

function chooseType(types, random) {
  const total = types.reduce((n, t) => n + t[1], 0);
  let roll = random() * total;
  for (const t of types) { roll -= t[1]; if (roll <= 0) return t; }
  return types[types.length - 1];
}

/**
 * The pull of the density centres at (x, z): 0 outside every node, 1 at a centre, with the peak height of the strongest.
 * node = { x, z, radius, peak }.
 */
export function nodeInfluence(nodes, x, z) {
  let best = 0, peak = 0;
  for (const n of nodes) {
    const d2 = ((x - n.x) ** 2 + (z - n.z) ** 2) / (n.radius * n.radius);
    if (d2 >= 1) continue;
    const k = (1 - d2) ** 2;
    if (k > best) { best = k; peak = n.peak; }
  }
  return { k: best, peak };
}

/**
 * One clump of trees about (x, z): one to three overlapping canopy boxes turned at random, 7-15 m tall, so a far clump has
 * an uneven outline. Each box is sunk a metre into the ground under it and left off where blocked. Pushed into out as
 * region masses of type 'trees' (no facade: plain foliage colour).
 */
export function treeClump(out, x, z, random, { ground = () => 0, blocked = () => false } = {}) {
  const color = pick(random, TREE);
  const n = 1 + Math.floor(random() * 3);
  for (let i = 0; i < n; i++) {
    const r = between(random, 3.5, 8);
    const bx = x + (random() - 0.5) * r * 1.8, bz = z + (random() - 0.5) * r * 1.8;
    const top = 1 + between(random, 6, 14), depth = r * 2 * between(random, 0.7, 1.2), yaw = random() * Math.PI;
    if (blocked(bx, bz)) continue;
    const g = ground(bx, bz) - 1;
    // A canopy is wider low down than at its crown: a lower box and, mostly, a narrower crown over it, so a row of clumps
    // has a stepped, uneven top instead of reading as a flat green wall.
    const cx = bx + (random() - 0.5) * r * 0.5, cz = bz + (random() - 0.5) * r * 0.5;
    const crown = random() < 0.7 && !blocked(cx, cz);
    out.push(mass({ x: bx, z: bz, y0: g, y1: g + (crown ? top * 0.72 : top), width: r * 2, depth, yaw, color, group: 'region', type: 'trees' }));
    if (crown) out.push(mass({ x: cx, z: cz, y0: g + top * 0.5, y1: g + top, width: r * 1.25, depth: depth * 0.65, yaw: yaw + 0.6, color,
      group: 'region', type: 'trees' }));
  }
  return out;
}

/**
 * Fills zones with far masses.
 * @param {object[]} zones `{ id, poly, profile }` (profile = PROFILES key or a profile object)
 * @param {object} options
 * @param {number} [options.seed]
 * @param {(x: number, z: number) => boolean} [options.blocked] true where nothing may stand (water, the playable city)
 * @param {(x: number, z: number) => number} [options.ground] ground height (the horizon terrain), so masses and lights stand on it
 * @param {{x: number, z: number, radius: number, peak: number}[]} [options.nodes] density centres: a downtown core, stations
 * @param {(x: number, z: number) => boolean} [options.treeBlocked] true where no tree clump may stand (default `blocked`; a game
 *   can keep them back from its playable edge, where a clump is near enough to read as a box)
 * @param {(x: number, z: number) => boolean} [options.shore] true on a beachfront lot (the profile's `shore` buildings)
 * @returns {{ masses: object[], lights: number[], beacons: number[] }} masses, street-light points [x, y, z, ...] along the
 *   zone streets, and aviation-light points that stand on no mass (none from the fill itself: a tall building's top piece
 *   carries `beacon`, and the runtime lights it only on the tiers that keep the building, so a tier that drops a far tower
 *   never leaves its red light floating over nothing)
 */
export function fillRegion(zones, { seed = 1, blocked = () => false, ground = () => 0, nodes = [], shore = null, lightSpacing = 46, lightHeight = 6, maxBuildings = 48000, maxTrees = 48000, treeBlocked = blocked } = {}) {
  const masses = [], lights = [], beacons = [], trees = [];
  // Trees are kept apart and appended last, so they never take the buildings' budget.
  const done = () => ({ masses: trees.length ? masses.concat(trees) : masses, lights, beacons });
  for (const zone of zones) {
    const profile = typeof zone.profile === 'string' ? PROFILES[zone.profile] : zone.profile;
    if (!profile) continue;
    const random = seeded(Math.floor(hash01(`${seed}:${zone.id}`) * 2 ** 31));
    const treeRandom = seeded(Math.floor(hash01(`${seed}:${zone.id}:trees`) * 2 ** 31));
    const [bx0, bz0, bx1, bz1] = polygonBounds(zone.poly);
    const pitch = profile.block, street = profile.street;
    // Each zone's street grid has its own phase, so neighbouring districts do not line up street for street.
    const phaseX = random() * pitch, phaseZ = random() * pitch;
    const zoneNodes = nodes.filter(n => n.x + n.radius > bx0 && n.x - n.radius < bx1 && n.z + n.radius > bz0 && n.z - n.radius < bz1);
    for (let gx = Math.floor((bx0 - phaseX) / pitch) * pitch + phaseX; gx < bx1; gx += pitch) {
      for (let gz = Math.floor((bz0 - phaseZ) / pitch) * pitch + phaseZ; gz < bz1; gz += pitch) {
        const cx = gx + pitch / 2, cz = gz + pitch / 2;
        if (!insidePolygon(zone.poly, cx, cz) || blocked(cx, cz)) continue;
        // Street lights down the block's two near streets.
        for (let t = 0; t < pitch; t += lightSpacing) {
          for (const [lx, lz] of [[gx + t, gz + street * 0.42], [gx + street * 0.42, gz + t]]) {
            if (insidePolygon(zone.poly, lx, lz) && !blocked(lx, lz)) lights.push(lx, ground(lx, lz) + lightHeight, lz);
          }
        }
        // Tree clumps over the block (their own random stream, so the buildings do not change with them).
        if (profile.trees) {
          const count = Math.floor(profile.trees * pitch * pitch / 1e4 + treeRandom());
          for (let i = 0; i < count; i++) {
            // Inside the block (the lots' area), never on its streets: a clump in a street would close the view down it.
            const tx = gx + street / 2 + treeRandom() * (pitch - street), tz = gz + street / 2 + treeRandom() * (pitch - street);
            if (trees.length < maxTrees && insidePolygon(zone.poly, tx, tz) && !treeBlocked(tx, tz)) treeClump(trees, tx, tz, treeRandom, { ground, blocked: treeBlocked });
          }
        }
        if (random() > profile.fill) continue;
        const inner = pitch - street;
        const [front, deep] = profile.lot;
        const depth = Math.min(deep, inner / 2);
        // Two rows of lots back to back along x, frontage along x; big lots fill the block.
        const rows = inner >= deep * 2 ? 2 : 1;
        for (let r = 0; r < rows; r++) {
          const lotZ0 = gz + street / 2 + (rows === 2 ? r * (inner - depth) : 0);
          const facing = r === 0 ? -1 : 1;
          const count = Math.max(1, Math.floor(inner / front));
          const frontage = inner / count;
          for (let k = 0; k < count; k++) {
            if (masses.length >= maxBuildings) return done();
            const lx = gx + street / 2 + frontage * (k + 0.5);
            const lz = lotZ0 + (rows === 2 ? depth : inner) / 2;
            if (blocked(lx, lz) || !insidePolygon(zone.poly, lx, lz)) continue;
            // Which table: the beachfront's, a density centre's (more likely nearer it), else the district's own.
            const pull = profile.node && zoneNodes.length ? nodeInfluence(zoneNodes, lx, lz) : { k: 0, peak: 0 };
            const front_ = profile.shore && shore?.(lx, lz);
            // The odd beachfront lot is a gap (a beach park, a car park, a low beach club), so the strip has breaks.
            if (front_ && random() < 0.12) continue;
            const atNode = pull.k > 0 && random() < Math.min(0.9, pull.k * 1.3);
            const table = front_ ? profile.shore : atNode ? profile.node : profile.types;
            const [type, , [hMin, hMax0]] = chooseType(table, random);
            // At a node the range tops out at the node's peak, reached only at its centre (the cap falls off with the pull),
            // and the draw stays long-tailed: many mid-rises, a few towers, the tallest one or two in the middle.
            const hMax = atNode ? Math.max(hMin + 4, Math.min(hMax0, hMin + (pull.peak - hMin) * pull.k ** 1.2)) : hMax0;
            const skew = random() ** (atNode ? 4.0 - 2.2 * pull.k : front_ ? 2.5 : 2.2);
            let height = hMin + (hMax - hMin) * skew;
            const lotDepth = rows === 2 ? depth : inner;
            const cover = Math.sqrt(profile.coverage) * between(random, 0.86, 1.06);
            let w = Math.min(frontage - 2, frontage * cover), d = Math.min(lotDepth - 2, lotDepth * cover);
            if (type === 'tower') { w = Math.min(w, between(random, 26, 46)); d = Math.min(d, between(random, 26, 44)); }
            // A condo slab runs along the beach or, as often, stands end on to it (every flat gets the sea view), so seen across
            // the water a strip of them is a rhythm of broad and narrow towers, not one row of equal slabs.
            let yaw = 0;
            if (type === 'condo') {
              w = Math.min(frontage - 2, between(random, 34, 56)); d = Math.min(d, between(random, 16, 24));
              if (random() < 0.42) { const long = Math.min(lotDepth - 2, w); w = Math.min(frontage - 2, d); d = long; }
              yaw = (random() - 0.5) * 0.14;
            }
            if (w < 5 || d < 5) continue;
            const { color, spec } = FACADE_PRESETS[type](random);
            const setback = (lotDepth - d) * (type === 'house' ? 0.35 : 0.15);
            const z = lz + facing * ((lotDepth - d) / 2 - setback);
            const x = lx + (random() - 0.5) * Math.max(0, frontage - 2 - w);
            if (blocked(x, z)) continue;
            if (type === 'house') height = Math.round(height / 3) * 3 || 3.2;
            // Sunk a metre into the ground, so a mass on a slope never floats on its low side.
            const g = ground(x, z) - 1;
            const tall = height >= FORM_HEIGHT && type !== 'house' && type !== 'shed';
            const base = { x, z, y0: g, y1: g + height, width: w, depth: d, yaw, color, facade: spec, group: 'region', type };
            if (tall) {
              // An upper piece over a blocked spot (the lot runs to the water's edge) is left off.
              const pieces = towerMasses(base, random).filter((p, i) => i === 0 || !blocked(p.x, p.z));
              masses.push(...pieces);
            } else masses.push(mass(base));
            if (type === 'house') {
              const alongX = w >= d;
              const rise = Math.min(w, d) * between(random, 0.22, 0.38);
              masses.push({ x, z, y0: g + height - 0.02, y1: g + height + rise, width: (alongX ? w : d) + 0.7, depth: (alongX ? d : w) + 0.7,
                yaw: alongX ? 0 : Math.PI / 2, color: pick(random, ROOF), kind: 'gable', group: 'region', type: 'roof',
                facade: facadeSpec({ layer: 'siding', scheme: 'none', seed: random(), roof: 'roof-tile', room: null, wear: 0.4 }) });
            } else if ((type === 'tower' || type === 'condo') && height > 70 && random() < 0.6) {
              // A podium under the taller towers: the base fills the lot, the shaft steps back.
              masses.push(mass({ x: lx, z: lz, y0: g, y1: g + between(random, 9, 16), width: Math.min(frontage - 2, w + 14),
                depth: Math.min(lotDepth - 2, d + 12), color, facade: FACADE_PRESETS.office(random).spec, group: 'region', type: 'podium', h: height }));
            }
          }
        }
      }
    }
    // Water towers: a few per zone, on open lots, never in the water.
    if (profile.waterTowers) {
      const area = ((bx1 - bx0) * (bz1 - bz0)) / 1e6;
      const count = Math.floor(area / profile.waterTowers + random());
      for (let i = 0, tries = 0; i < count && tries < count * 8; tries++) {
        const x = bx0 + (bx1 - bx0) * random(), z = bz0 + (bz1 - bz0) * random();
        if (!insidePolygon(zone.poly, x, z) || blocked(x, z)) continue;
        const { masses: tower } = landmarkMasses({ kind: 'water', x, z, ground: ground(x, z) - 1, height: between(random, 36, 48), seed: random(),
          color: pick(random, ['#e6e8e4', '#dfe6ea', '#e9e4d6', '#cfd8dc']) });
        masses.push(...tower);
        i++;
      }
    }
  }
  return done();
}

/** Points every `spacing` m along a polyline, `offset` to each side (street lights along a macro road), into `out`. */
export function lightsAlong(line, { spacing = 40, offset = 9, height = 9, blocked = () => false, ground = () => 0, out = [] } = {}) {
  for (let i = 1; i < line.length; i++) {
    const [ax, az] = line[i - 1], [bx, bz] = line[i];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1) continue;
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    for (let t = 0; t < len; t += spacing) {
      for (const side of [-1, 1]) {
        const x = ax + ux * t - uz * offset * side, z = az + uz * t + ux * offset * side;
        if (!blocked(x, z)) out.push(x, ground(x, z) + height, z);
      }
    }
  }
  return out;
}

/**
 * A causeway or bridge deck along a polyline, where `keep(x, z)` holds (over the water): box masses of up to `step` metres
 * from `y0` to `y1`, `width` wide, type 'deck' (every tier keeps them, so the lights along them never float).
 */
export function deckAlong(line, { width = 26, y0 = 0, y1 = 4, step = 90, keep = () => true, color = '#a39e94', seed = 0, out = [] } = {}) {
  const facade = facadeSpec({ layer: 'concrete', scheme: 'none', seed: hash01(`deck:${seed}:${line[0]}`), room: null, roof: 'membrane', lit: 0, wear: 0.6 });
  for (let i = 1; i < line.length; i++) {
    const [ax, az] = line[i - 1], [bx, bz] = line[i];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1) continue;
    const n = Math.max(1, Math.ceil(len / step));
    // three.js turns local +x by `yaw` about +y to (cos yaw, -sin yaw) in (x, z).
    const yaw = Math.atan2(-(bz - az), bx - ax);
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      // A piece runs from shore to shore: keep it when any of its ends or its middle is over the water.
      const at = f => keep(ax + (bx - ax) * f, az + (bz - az) * f);
      if (!at(t) && !at(k / n) && !at((k + 1) / n)) continue;
      out.push(mass({ x, z, y0, y1, width: len / n + width * 0.5, depth: width, yaw, color, facade, group: 'region', type: 'deck' }));
    }
  }
  return out;
}
