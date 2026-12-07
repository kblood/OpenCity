// Region massing: the built-up land beyond the playable city, filled from macro district outlines so the horizon is a
// city that goes on, not fog. Engine-free and deterministic (same zones and seed, same masses).
//
// A zone is `{ id, poly: [[x, z], ...], profile }`. A profile says how a district of that kind is built: a street grid
// (block pitch and street width), lots along the block edges, coverage, a height distribution and the facade presets
// the buildings draw with. Masses come out in the format of massing.js with group 'region'.
import { facadeSpec, FLAGS } from '../facades/params.js';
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
    const bay = pick(random, [1.5, 1.8, 2.4, 3.0]), storey = pick(random, [3.6, 3.8, 4.0, 4.2]);
    return { color: pick(random, CONCRETE), spec: facadeSpec({ layer: 'concrete', scheme: 'curtain', seed: random(), bay, storey, ground: 5.5,
      parapet: 1.2, window: { width: bay, sill: 0, head: storey }, room: random() < 0.75 ? 'office' : 'hotel', lit: between(random, 0.34, 0.52), wear: 0.3, trim: 0.8 }) };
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
 */
export const PROFILES = Object.freeze({
  cbd: { block: 120, street: 24, lot: [40, 46], coverage: 0.72, fill: 0.92, types: [['tower', 0.62, [55, 215]], ['office', 0.28, [24, 60]], ['apartment', 0.1, [20, 40]]] },
  midrise: { block: 110, street: 20, lot: [26, 34], coverage: 0.74, fill: 0.88, types: [['walkup', 0.5, [11, 22]], ['apartment', 0.32, [16, 34]], ['office', 0.18, [18, 42]]] },
  resort: { block: 120, street: 20, lot: [36, 40], coverage: 0.6, fill: 0.8, types: [['hotel', 0.55, [16, 64]], ['apartment', 0.25, [12, 30]], ['house', 0.2, [3.4, 6.5]]] },
  suburb: { block: 140, street: 16, lot: [20, 34], coverage: 0.36, fill: 0.82, types: [['house', 0.9, [3.2, 6.6]], ['walkup', 0.06, [7, 12]], ['retail', 0.04, [4.5, 6]]] },
  industrial: { block: 170, street: 22, lot: [58, 70], coverage: 0.58, fill: 0.78, types: [['shed', 0.86, [7, 15]], ['office', 0.08, [10, 18]], ['retail', 0.06, [5, 7]]] },
  village: { block: 160, street: 14, lot: [24, 36], coverage: 0.3, fill: 0.45, types: [['house', 0.92, [3.2, 6]], ['retail', 0.08, [4.5, 6]]] },
  rural: { block: 420, street: 10, lot: [40, 60], coverage: 0.12, fill: 0.12, types: [['house', 0.6, [3.5, 6]], ['shed', 0.4, [5, 9]]] },
});

function chooseType(types, random) {
  const total = types.reduce((n, t) => n + t[1], 0);
  let roll = random() * total;
  for (const t of types) { roll -= t[1]; if (roll <= 0) return t; }
  return types[types.length - 1];
}

/**
 * Fills zones with far masses.
 * @param {object[]} zones `{ id, poly, profile }` (profile = PROFILES key or a profile object)
 * @param {object} options
 * @param {number} [options.seed]
 * @param {(x: number, z: number) => boolean} [options.blocked] true where nothing may stand (water, the playable city)
 * @param {(x: number, z: number) => number} [options.ground] ground height (the horizon terrain), so masses and lights stand on it
 * @returns {{ masses: object[], lights: number[] }} masses, and street-light points [x, y, z, ...] along the zone streets
 */
export function fillRegion(zones, { seed = 1, blocked = () => false, ground = () => 0, lightSpacing = 46, lightHeight = 6, maxBuildings = 40000 } = {}) {
  const masses = [], lights = [];
  for (const zone of zones) {
    const profile = typeof zone.profile === 'string' ? PROFILES[zone.profile] : zone.profile;
    if (!profile) continue;
    const random = seeded(Math.floor(hash01(`${seed}:${zone.id}`) * 2 ** 31));
    const [bx0, bz0, bx1, bz1] = polygonBounds(zone.poly);
    const pitch = profile.block, street = profile.street;
    // Each zone's street grid has its own phase, so neighbouring districts do not line up street for street.
    const phaseX = random() * pitch, phaseZ = random() * pitch;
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
            if (masses.length >= maxBuildings) return { masses, lights };
            const lx = gx + street / 2 + frontage * (k + 0.5);
            const lz = lotZ0 + (rows === 2 ? depth : inner) / 2;
            if (blocked(lx, lz) || !insidePolygon(zone.poly, lx, lz)) continue;
            const [type, , [hMin, hMax]] = chooseType(profile.types, random);
            const skew = random() ** 2.2;
            let height = hMin + (hMax - hMin) * skew;
            const cover = Math.sqrt(profile.coverage) * between(random, 0.86, 1.06);
            let w = Math.min(frontage - 2, frontage * cover), d = Math.min((rows === 2 ? depth : inner) - 2, (rows === 2 ? depth : inner) * cover);
            if (type === 'tower') { w = Math.min(w, between(random, 26, 44)); d = Math.min(d, between(random, 26, 44)); }
            if (w < 5 || d < 5) continue;
            const { color, spec } = FACADE_PRESETS[type](random);
            const setback = ((rows === 2 ? depth : inner) - d) * (type === 'house' ? 0.35 : 0.15);
            const z = lz + facing * (((rows === 2 ? depth : inner) - d) / 2 - setback);
            const x = lx + (random() - 0.5) * Math.max(0, frontage - 2 - w);
            if (blocked(x, z)) continue;
            if (type === 'house') height = Math.round(height / 3) * 3 || 3.2;
            // Sunk a metre into the ground, so a mass on a slope never floats on its low side.
            const g = ground(x, z) - 1;
            height += g;
            const base = { x, z, y0: g, y1: height, width: w, depth: d, color, facade: spec, group: 'region', type };
            masses.push(mass(base));
            if (type === 'house') {
              const alongX = w >= d;
              const rise = Math.min(w, d) * between(random, 0.22, 0.38);
              masses.push({ x, z, y0: height - 0.02, y1: height + rise, width: (alongX ? w : d) + 0.7, depth: (alongX ? d : w) + 0.7,
                yaw: alongX ? 0 : Math.PI / 2, color: pick(random, ROOF), kind: 'gable', group: 'region', type: 'roof',
                facade: facadeSpec({ layer: 'siding', scheme: 'none', seed: random(), roof: 'roof-tile', room: null, wear: 0.4 }) });
            } else if (type === 'tower' && height > 70 && random() < 0.6) {
              // A podium under the taller towers: the base fills the lot, the shaft steps back.
              masses.push(mass({ x: lx, z: lz, y0: g, y1: g + between(random, 9, 16), width: Math.min(frontage - 2, w + 14),
                depth: Math.min((rows === 2 ? depth : inner) - 2, d + 12), color, facade: FACADE_PRESETS.office(random).spec, group: 'region', type: 'podium' }));
            }
          }
        }
      }
    }
  }
  return { masses, lights };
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
