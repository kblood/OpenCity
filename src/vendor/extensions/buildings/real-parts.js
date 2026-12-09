// Shared parts of the real-size generators. B9's own helpers live in generators.js (and parts.js on its branch); these are
// the same ideas at real dimensions, kept in separate files so the legacy descriptors stay byte-for-byte what they were.
import { hoursFor } from './catalog.js';
import { DOORS, ENTERABLE_TIERS, REAL_PROFILE_SCHEMA } from './real-scale.js';

export const PI = Math.PI;
export const pick = (random, list) => list[Math.floor(random() * list.length)];
export const C = Object.freeze({
  CONCRETE: '#a9a69d', ASPHALT: '#3a4044', PAINT: '#e8e2cf', FRAME: '#3c464b', OFF_WHITE: '#efe8d8', METAL: '#7f8c94',
  DARK_METAL: '#4a5258', LENS: '#f1f5ff', COOL: '#e6eeff', WARMWHITE: '#f6ead2', PLAQUE: '#efe6cf', FLOOR: '#d8d4c8', WALL_IN: '#ece7dc',
  ROOM_DARK: '#2b2826', CURTAIN: '#b4896a', WARM: '#fff1d8', LOT: '#8e8b84', GRASS: '#6f8f54', ROOF_TILE: '#b5603f',
});
export const STUCCO = ['#e8d9c0', '#d9e4de', '#efd2c4', '#e4dcc2', '#cfdde6', '#f0e3cf'];
export const TRIM = ['#2f7f86', '#d9664f', '#e3a23a', '#2e4a73', '#3a9a8f', '#c4553f'];
export const STOCK = ['#c9584a', '#d9a441', '#4f86b8', '#6f9e72', '#e0d2b0', '#8a6fb0', '#d07a4a', '#3f6f7a', '#b9b3a4'];

export function slot(id, building, type, name, extra) {
  return { schema: 'gamesystems.business-slot.v1', id: `${building}:${id}`, building, type, name, entrances: [], counters: [],
    service: [], queue: [], staff: [], customers: [], stock: [], seats: [], robbery: null, hours: hoursFor(type), lights: [], ...extra };
}

/** Lot paving, paint and decks: `at` and `size` give the visible top; the box runs 0.2 m below grade (shadow-map acne, see README). */
export function paved(s, [x, y, z], [w, h, d], color, extra) {
  const top = y + h / 2, bottom = -0.2;
  return s.trim([x, (top + bottom) / 2, z], [w, top - bottom, d], color, extra);
}

/** Kerb ramps from the lot edge at +z down to the road, for driveways: `width` wide (a commercial drive is 7.6-12 m). */
export function driveways(s, xs, edge, kerb, width = 9) {
  for (const x of xs) s.ramp(x, width, edge, 0, edge + kerb * 9, -kerb, 0.12, C.CONCRETE, { driveway: true });
}

/** Storefront glazing in a wall opening: a framed pane per bay, `frames` bays across [x0, x1] at wall z. */
export function glaze(s, prefix, x0, x1, z, bottom, top, light, frames = 3, level = 0.45) {
  const width = (x1 - x0) / frames;
  for (let i = 0; i < frames; i++) {
    const cx = x0 + width * (i + 0.5);
    s.pane(`${prefix}-${i}`, [cx, (bottom + top) / 2, z], [width - 0.08, top - bottom - 0.08, 0.05], { light, level });
    s.trim([x0 + width * i, (bottom + top) / 2, z], [0.08, top - bottom, 0.12], C.FRAME);
  }
  s.trim([x1, (bottom + top) / 2, z], [0.08, top - bottom, 0.12], C.FRAME);
}

/** The same along a side wall (x fixed, glazing across z). `out` is +1 when the outside is +x. */
export function glazeSide(s, prefix, x, z0, z1, bottom, top, light, frames = 3, level = 0.45) {
  const width = (z1 - z0) / frames;
  for (let i = 0; i < frames; i++) {
    s.pane(`${prefix}-${i}`, [x, (bottom + top) / 2, z0 + width * (i + 0.5)], [0.05, top - bottom - 0.08, width - 0.08], { light, level });
    s.trim([x, (bottom + top) / 2, z0 + width * i], [0.12, top - bottom, 0.08], C.FRAME);
  }
  s.trim([x, (bottom + top) / 2, z1], [0.12, top - bottom, 0.08], C.FRAME);
}

/**
 * A wall-mounted LED pack on a +z face: a housing with a back plate, a visor and an emissive lens, and the soft pools it
 * throws on the apron. No wall decal: a radial pool on a wall reads as a round blob, so a lit door is built with `shutterGlow`.
 */
export function wallPack(s, x, y, face, light, { pool = 2.4, level = 0.35, reach = 1.2 } = {}) {
  s.trim([x, y, face + 0.08], [0.5, 0.26, 0.04], C.DARK_METAL);                  // back plate
  s.trim([x, y + 0.02, face + 0.2], [0.44, 0.16, 0.22], C.DARK_METAL);            // housing
  s.trim([x, y - 0.1, face + 0.23], [0.4, 0.04, 0.26], C.METAL);                  // visor
  s.lit([x, y - 0.125, face + 0.22], [0.34, 0.02, 0.16], C.LENS, light);          // emissive lens under the visor
  // Three stacked, progressively wider and fainter pools (a warm white) so the edge of the light dissolves instead of ending in one ellipse.
  for (const [r, wide, lv] of [[1.0, 1.4, 0.3], [0.8, 1.05, 0.26], [0.5, 0.6, 0.18]]) s.pool([x, 0.03, face + reach * r], [pool * wide, pool * wide * 0.8], C.WARMWHITE, light, { level: level * lv });
}

/**
 * A roll-up shutter or dock leaf seen under a wall pack: `width` wide from y0 to y1 on a +z face (`z` is the surface the
 * bands sit on), as stacked lit bands that are bright under the lamp and fall off down the door, separated by dark ribs.
 * By day the bands are the shutter's own grey; at night they carry the lamp's light, so the door reads as lit grey slats.
 */
export function shutterGlow(s, x, y0, y1, z, width, light, { color = '#9aa3a7', top = 0.5, bands = 5 } = {}) {
  const h = (y1 - y0) / bands;
  for (let i = 0; i < bands; i++) {
    const t = i / (bands - 1);                                                     // 0 at the top
    s.lit([x, y1 - h * (i + 0.5), z], [width, h - 0.04, 0.02], color, light, { level: top * (1 - 0.7 * t) });
    s.trim([x, y1 - h * (i + 1), z + 0.005], [width, 0.04, 0.03], '#4a5258');       // rib between slats
  }
  for (const sx of [-1, 1]) s.trim([x + sx * (width / 2 + 0.05), (y0 + y1) / 2, z + 0.01], [0.1, y1 - y0, 0.05], '#6f777d');   // guide rails
}

/** A ceiling light panel under a slab at height `y`, with its halo on the ceiling and its pool on the floor. */
export function ceilingLight(s, x, y, z, light, { width = 2.4, depth = 0.6, pool = 3.4, level = 0.32, floor = 0, halo = null, ceiling = y + 0.1, strip = 1, wash = null } = {}) {
  s.lit([x, y - 0.04, z], [width, 0.05, depth], strip < 1 ? '#e8e6dc' : '#fff6e4', light, strip < 1 ? { level: strip } : undefined);
  s.pool([x, floor + 0.035, z], wash ?? pool, C.WARM, light, { level });
  if (halo) s.pool([x, ceiling - 0.02, z], halo, C.COOL, light, { level: 0.12, surface: 'ceiling' });   // the soffit the strip lights
}

/**
 * A door leaf of a real size from DOORS[use]: `at` is the bottom centre [x, y, z] of the leaf on its wall line, `yaw` as
 * the kit's doors (0 faces +z). `kind` hinge, slide or roller. Returns the door; the `use` field names its row in DOORS.
 */
export function leaf(s, id, use, [x, y, z], { kind = 'hinge', yaw = 0, width = null, height = null, thickness = 0.06, ...extra } = {}) {
  const row = DOORS[use];
  if (!row) throw new RangeError(`No door use ${use}`);
  const w = width ?? row.size[0], h = height ?? row.size[1];
  return s.door(id, { kind, use, at: [x, y + h / 2, z], size: [w, h, thickness], yaw, ...extra });
}

/**
 * A copy of a shell whose every coordinate moves by (dx, dz) and whose ids gain `prefix`: lets a generator build a part
 * (the supermarket of a strip centre) with the same code that builds it stand-alone. Only the calls the parts use.
 */
export function offsetShell(s, dx, dz, prefix = '') {
  const mv = ([x, y, z]) => [x + dx, y, z + dz];
  const o = { d: s.d, prefix };
  for (const name of ['box', 'trim', 'detail', 'lit', 'pane', 'pool']) {
    o[name] = name === 'pane'
      ? (id, at, size, extra) => s.pane(prefix + id, mv(at), size, extra)
      : name === 'pool' ? (at, radius, color, light, extra) => s.pool(mv(at), radius, color, light, extra)
        : name === 'lit' ? (at, size, color, light, extra) => s.lit(mv(at), size, color, light, extra)
          : (at, size, color, extra) => s[name](mv(at), size, color, extra);
  }
  o.collider = (at, size) => s.collider(mv(at), size);
  o.sign = (id, text, at, size, extra) => s.sign(prefix + id, text, mv(at), size, extra);
  o.wall = (x0, z0, x1, z1, ...rest) => s.wall(x0 + dx, z0 + dz, x1 + dx, z1 + dz, ...rest);
  o.slab = (x0, x1, z0, z1, ...rest) => s.slab(x0 + dx, x1 + dx, z0 + dz, z1 + dz, ...rest);
  o.rail = (x0, z0, x1, z1, ...rest) => s.rail(x0 + dx, z0 + dz, x1 + dx, z1 + dz, ...rest);
  o.ramp = (x, width, z0, y0, z1, y1, thickness, color, extra) => s.ramp(x + dx, width, z0 + dz, y0, z1 + dz, y1, thickness, color, extra);
  o.door = (id, options) => s.door(prefix + id, { ...options, at: mv(options.at) });
  o.ladder = (id, bottom, top, yaw) => s.ladder(prefix + id, mv(bottom), mv(top), yaw);
  o.cell = (id, center, size, portals = [], extra) => s.cell(prefix + id, mv(center), size, portals.map(p => prefix + p), extra);
  o.spawn = (id, role, at, yaw, extra) => s.spawn(prefix + id, role, mv(at), yaw, extra?.business ? { ...extra, business: prefix + extra.business } : extra);
  o.slot = (id, kind, at, yaw, extra) => s.slot(prefix + id, kind, mv(at), yaw, extra);
  o.light = (id, kind, extra) => s.light(prefix + id, kind, extra?.business ? { ...extra, business: prefix + extra.business } : extra);
  o.business = slotObject => s.business(slotObject);
  return o;
}

/**
 * Fills the fields every real descriptor shares and returns the descriptor. `storeys` is the list of { use, height };
 * `plan` carries the numbers a test or a host reads (lot, built footprint, areas).
 */
export function realDescriptor(d, { enterable, lot, building, storeys, plan = {}, facade }) {
  if (!ENTERABLE_TIERS.includes(enterable)) throw new RangeError(`Unknown enterable tier ${enterable}`);
  d.profile = 'real';
  d.schema = REAL_PROFILE_SCHEMA;
  d.enterable = enterable;
  d.footprint = { width: lot[0], depth: lot[1] };
  const area = building ? Math.round(building[0] * building[1] * 10) / 10 : null;
  d.plan = { lot: [...lot], lotArea: Math.round(lot[0] * lot[1]), building: building ? { width: building[0], depth: building[1], area } : null, ...plan };
  d.storeys = storeys;
  d.facade = facade;
  d.height = Math.round(storeys.reduce((sum, s) => sum + s.height, 0) * 100) / 100;
  return d;
}
