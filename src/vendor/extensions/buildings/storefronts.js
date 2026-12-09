// Storefront row: a two-storey block of shop units under one roof, the street-front type a plaza or a high street is
// lined with. Each unit is a walk-in shop (stall riser, glazing, a glass door under a transom, an eyebrow canopy, a box
// sign and a lit room dressed for its business type); the upper floor is offices and flats you cannot enter. Lot
// space: +z is the street, x runs along the row. Pure and deterministic for a given `random`.
import { createShell, emptyDescriptor } from './grammar.js';
import { createNamer } from './names.js';
import {
  CONCRETE, DARK_METAL, GLASS_FRAME, LENS, METAL, NAVY, OFF_WHITE, PI, PLAQUE, STOCK, STUCCO, TRIM, faceFrame, glaze, hollowWindow, pick, register, slot,
} from './parts.js';

// Real-world dimensions (metres; a retail ground floor is 4.5-6 floor to floor, an upper storey 3-4).
const GROUND = 5.0;           // retail floor to floor
const UPPER = GROUND + 3.6;   // top of the one upper storey (offices and flats, not entered)
const CEILING = 3.9;          // suspended shop ceiling, a service plenum above it
const SILL = 0.45, HEAD = 3.2; // shop glazing: stall riser to head rail; a transom band runs above the door to the head
const DOOR = [1.1, 2.2];      // glass shop door leaf (a 42-inch commercial leaf, 7 ft 2 in) under a glazed transom
const CANOPY = 3.85;          // eyebrow canopy underside, just over the head rail
const SIGN = 0.82;            // box sign height: it stands on the canopy's front edge, so the canopy never hides it
const WINDOW = { sill: 0.9, head: 2.45, width: 1.2 }; // upper windows, from the upper floor
const SHOP_GLOW = 0.15;       // glass glow share in front of a lit shop: the room is lit, so the glass stays clear
const ROOMS = {
  convenience: { floor: '#bcb7aa', wall: '#ece7dc' },
  'gun-store': { floor: '#6e5c4b', wall: '#bfae94' },
  clothing: { floor: '#c0ae92', wall: '#efe8dc' },
  barber: { floor: '#c6bfb1', wall: '#dfe7e4' },
};
const ROOM = { floor: '#bab5a9', wall: '#ece6da' };
const CLOTHES = ['#9a4a2c', '#23304a', '#e9e1cf', '#4f5634', '#6b2638', '#c39a35', '#3d5f8c', '#d9a6a0'];
const CUSTOMER_ZONE = 3.4;   // depth in front of a trade counter that stays free of solids (a host's hit zone)
const AMMO = ['#2f5d8a', '#c8a23a', '#8a2f2a', '#3d4a2f', '#e0d8c4', '#1f2a3a', '#b5532a'];   // cartridge-box brand colours
const PRINTS = ['#b5654a', '#3a6f8f', '#d9b45a', '#5f7f5a', '#8a5a7a', '#c7c2b4', '#2f4f5f'];
// Hung stock: the clothes palette without its near-white, which vanishes against a cream wall, plus black and slate.
const RAIL = [...CLOTHES.filter(c => c !== '#e9e1cf'), '#2a2a2e', '#5d6f80'];

/**
 * Framed prints along a side wall: `x` is the wall's inner face, `dir` +1 or -1 into the room, spread evenly over z0..z1
 * at centre height `y`. Flat (not colliders), so they never block a walk-in area.
 */
function prints(s, random, x, dir, z0, z1, y, { w = 0.7, h = 0.9, gap = 0.55 } = {}) {
  const n = Math.floor((z1 - z0 + gap) / (w + gap));
  const start = (z0 + z1) / 2 - (n * w + (n - 1) * gap) / 2 + w / 2;
  for (let k = 0; k < n; k++) {
    const z = start + k * (w + gap);
    s.detail([x + dir * 0.015, y, z], [0.03, h, w], '#2c2a2e');
    s.detail([x + dir * 0.033, y, z], [0.006, h - 0.12, w - 0.12], pick(random, PRINTS));
    // A picture, not a swatch: a ground band across the lower third and a subject standing on it.
    const ground = (h - 0.12) * 0.34;
    s.detail([x + dir * 0.037, y - (h - 0.12) / 2 + ground / 2, z], [0.004, ground, w - 0.12], pick(random, PRINTS));
    s.detail([x + dir * 0.04, y - 0.02, z + (random() - 0.5) * (w - 0.5)], [0.004, (h - 0.12) * 0.45, (w - 0.12) * 0.3], pick(random, ['#2c2a2e', '#ece6d8', '#8a2f2a']));
  }
}

/** `hex` scaled toward black by `k` (0..1). */
const shade = (hex, k) => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');

/**
 * A shirt or jacket on a hanger from a rail (running along z) at height y, facing +z: hook and hanger, shoulders, a
 * body `len` long, sleeves hanging a shade darker at its sides, a pale collar and a placket down the front.
 */
function garment(s, [x, y, z], len, color) {
  const top = y - 0.05, sleeve = Math.min(0.55, len * 0.75), dark = shade(color, 0.72);
  s.detail([x, y + 0.01, z], [0.02, 0.06, 0.02], METAL);
  s.detail([x, y - 0.035, z], [0.4, 0.025, 0.02], '#5a4a3a');
  s.detail([x, top - 0.05, z], [0.5, 0.1, 0.05], color);
  s.detail([x, top - 0.1 - len / 2, z], [0.38, len, 0.05], color);
  for (const side of [-1, 1]) s.detail([x + side * 0.215, top - 0.1 - sleeve / 2, z], [0.07, sleeve, 0.045], dark);
  s.detail([x, top - 0.03, z + 0.027], [0.14, 0.05, 0.004], '#ece6d8');
  s.detail([x, top - 0.08 - len / 2, z + 0.027], [0.018, len - 0.06, 0.004], dark);
}

/** A framed, lettered season banner facing +z, lit with the shop. */
function banner(s, id, light, [x, y, z], w) {
  s.detail([x, y, z], [w, 0.7, 0.02], '#2c2a2e');
  s.sign(`${id}-season`, 'NEW SEASON', [x, y, z + 0.015], [w - 0.1, 0.6, 0.02], { light, background: '#6b2638', color: '#f3ead6' });
}

/**
 * Default units when a host gives none: four shops of equal width.
 */
function defaultUnits(width = 28.4, types = ['convenience', 'cafe', 'laundromat', 'pharmacy']) {
  const step = width / types.length;
  return types.map((type, i) => ({ id: `unit-${i + 1}`, type, from: -width / 2 + step * i, to: -width / 2 + step * (i + 1) }));
}

/**
 * A storefront row. `units` is a list of { id, type, from, to, door?, name?, accent?, anchor?, mirror?, hours?, slot? }:
 * `from`/`to` are the party-wall lines along x (the row runs from the first `from` to the last `to`), `door` the door's
 * centre (default: the unit's centre), `anchor` the z of the counter's centre (counter trades) or of the customer's
 * spot (clothing, barber: the spot faces -z into a mirror on a partition just behind `mirror`), `hours` overrides the
 * type's trading hours and `slot` adds fields to the unit's business slot (a host's own ids). Unit names come from the
 * namer when a unit has none.
 */
export function storefrontRow(id, { random, name, units = null, depth = 18, canopy = 1.5 }) {
  const d = emptyDescriptor(id, 'storefront-row');
  const s = createShell(d);
  const namer = createNamer(random);
  const wall = pick(random, STUCCO), band = pick(random, TRIM);
  const list = (units ?? defaultUnits()).map(unit => ({ ...unit }));
  const x0 = Math.min(...list.map(u => u.from)), x1 = Math.max(...list.map(u => u.to)), cx = (x0 + x1) / 2;
  const zb = -(depth + canopy) / 2, zf = zb + depth, front = zf - 0.125, back = zb + 0.125;
  d.name = name; d.footprint = { width: x1 - x0 + 0.6, depth: depth + canopy + 0.3 }; d.height = UPPER + 2.9;
  const L = { walk: `${id}:walkway`, windows: `${id}:windows`, name: `${id}:name` };
  s.light(L.walk, 'walkway');
  s.light(L.windows, 'window');
  s.light(L.name, 'sign');

  // Ground storey front: per unit, glazing either side of a door opening that runs up to the transom head.
  const openings = [];
  for (const u of list) {
    u.door ??= (u.from + u.to) / 2;
    u.glazing = [[u.from + 0.35, u.door - 0.75], [u.door + 0.75, u.to - 0.35]].filter(([p, q]) => q - p > 0.6);
    for (const [p, q] of u.glazing) openings.push({ from: p - x0, to: q - x0, bottom: SILL, top: HEAD });
    openings.push({ from: u.door - 0.6 - x0, to: u.door + 0.6 - x0, bottom: 0, top: HEAD });
  }
  s.wall(x0, zf, x1, zf, 0, GROUND, 0.25, wall, openings);
  // Upper storey: evenly spaced windows on the street and the back, end walls glazed every few metres too.
  const wb = GROUND + WINDOW.sill, wt = GROUND + WINDOW.head, wy = (wb + wt) / 2, ww = WINDOW.width, wh = wt - wb;
  const count = Math.max(2, Math.round((x1 - x0) / 2.6)), pitch = (x1 - x0) / count;
  const uppers = Array.from({ length: count }, (_, i) => x0 + pitch * (i + 0.5));
  const upperHoles = uppers.map(x => ({ from: x - ww / 2 - x0, to: x + ww / 2 - x0, bottom: wb, top: wt }));
  s.wall(x0, zf, x1, zf, GROUND, UPPER - GROUND, 0.25, wall, upperHoles.map(h => ({ ...h, bottom: h.bottom - GROUND, top: h.top - GROUND })));
  s.wall(x0, zb, x1, zb, 0, UPPER, 0.25, wall, upperHoles);
  const sideCount = Math.max(1, Math.round((zf - zb) / 4.5)), sidePitch = (zf - zb) / sideCount;
  const sides = Array.from({ length: sideCount }, (_, i) => zb + sidePitch * (i + 0.5));
  for (const x of [x0, x1]) s.wall(x, zb, x, zf, 0, UPPER, 0.25, wall, sides.map(z => ({ from: z - ww / 2 - zb, to: z + ww / 2 - zb, bottom: wb, top: wt })));
  uppers.forEach((x, i) => {
    for (const [z, facing] of [[zf, 1], [zb, -1]]) {
      s.pane(`${id}:upper-${facing > 0 ? 'f' : 'b'}${i + 1}`, [x, wy, z], [ww - 0.08, wh - 0.08, 0.05], { light: L.windows, level: pick(random, [0.05, 0.3, 0.55]) });
      hollowWindow(s, x, wy, z, ww, wh, { face: faceFrame('z', z, facing) });
    }
  });
  for (const [x, facing] of [[x0, -1], [x1, 1]]) sides.forEach((z, i) => {
    s.pane(`${id}:upper-${facing > 0 ? 'e' : 'w'}${i + 1}`, [x, wy, z], [0.05, wh - 0.08, ww - 0.08], { light: L.windows, level: pick(random, [0.05, 0.3]) });
    hollowWindow(s, z, wy, null, ww, wh, { face: faceFrame('x', x, facing) });
  });
  // Roof: slab, cornice, parapet with three streamline bands and a stepped centre pediment carrying the name.
  s.slab(x0 - 0.15, x1 + 0.15, zb - 0.15, zf + 0.15, UPPER + 0.3, 0.3, CONCRETE);
  s.trim([cx, UPPER + 0.15, zf + 0.2], [x1 - x0 + 0.5, 0.3, 0.2], OFF_WHITE);
  for (const [a, b, c, e] of [[x0, zb, x1, zb], [x0, zf, x1, zf], [x0, zb, x0, zf], [x1, zb, x1, zf]]) s.rail(a, b, c, e, UPPER + 0.3, 0.9, wall, 0.22);
  for (const y of [UPPER + 0.55, UPPER + 0.75, UPPER + 0.95]) s.trim([cx, y, zf + 0.125], [x1 - x0 + 0.24, 0.07, 0.04], band);
  // The name reads from across a square: 0.6 m letters, cream on deep navy so only the lettering glows at night.
  s.box([cx, UPPER + 1.75, zf], [9.6, 1.1, 0.3], wall);
  s.box([cx, UPPER + 2.55, zf], [5.6, 0.5, 0.3], wall);
  s.trim([cx, UPPER + 2.83, zf + 0.02], [5.8, 0.06, 0.34], band);
  s.sign(`${id}:name`, name.toUpperCase(), [cx, UPPER + 1.75, zf + 0.17], [8.6, 0.92, 0.04], { light: L.name, background: NAVY, color: '#f3ead6' });
  for (const x of [x0 + 3.2, x1 - 4.5]) {
    s.trim([x, UPPER + 0.75, zb + 2.0], [1.5, 0.9, 1.1], '#b9bdbd');
    s.trim([x, UPPER + 1.21, zb + 2.0], [0.9, 0.02, 0.9], DARK_METAL);
  }
  // Pilasters at the unit lines, a string course at the floor line, a storefront head rail per unit.
  const lines = [...new Set(list.flatMap(u => [u.from, u.to]))].sort((a, b) => a - b);
  for (const x of lines) {
    const at = x === x0 ? x0 + 0.085 : x === x1 ? x1 - 0.085 : x;
    s.trim([at, (GROUND + 0.1) / 2, zf + 0.175], [0.42, GROUND + 0.1, 0.1], OFF_WHITE);
  }
  s.trim([cx, GROUND + 0.05, zf + 0.17], [x1 - x0 + 0.3, 0.2, 0.12], OFF_WHITE);
  // Party walls between the units, up to the floor line: each shop is its own room (the linings dress their faces).
  for (const x of lines) if (x !== x0 && x !== x1) s.wall(x, zb + 0.125, x, zf - 0.125, 0, GROUND, 0.2, wall);
  // Back: a service door per unit and a lamp over it.
  for (const u of list) {
    const x = Math.min(u.to - 0.9, u.door + 1.6);
    s.trim([x, 1.1, zb - 0.14], [1.0, 2.2, 0.04], DARK_METAL);
    s.trim([x, 2.3, zb - 0.16], [1.2, 0.1, 0.08], METAL);
    s.trim([x, 2.75, zb - 0.27], [0.36, 0.14, 0.28], DARK_METAL);
    s.lit([x, 2.67, zb - 0.27], [0.3, 0.03, 0.2], LENS, L.walk);
    s.pool([x, 0.03, zb - 1.3], 1.9, '#e4ecff', L.walk, { level: 0.3 });
  }
  // Eyebrow canopy (visual: the camera passes under it), lined underneath and lit along the walk.
  const cz = zf + 0.125 + (canopy - 0.125) / 2, cd = canopy - 0.125;
  // A 0.2 m slab with a 0.4 m fascia and returns at both ends, flush with the end walls: a canopy, not a ledge.
  s.trim([cx, CANOPY + 0.1, cz], [x1 - x0, 0.2, cd], '#ebe7dd');
  s.detail([cx, CANOPY - 0.004, cz], [x1 - x0 - 0.02, 0.008, cd - 0.02], '#e2dfd6', { cover: true });
  for (const x of [x0 + 0.03, x1 - 0.03]) s.trim([x, CANOPY, cz + 0.0075], [0.1, 0.4, cd + 0.015], OFF_WHITE);
  for (const u of list) {
    const ux = (u.from + u.to) / 2, w = u.to - u.from;
    u.accent ??= pick(random, TRIM);
    u.name ??= namer.name(u.type);
    // The accent band is a dim panel on the unit's fascia light: at night a dark accent would read as a black slot in
    // the lit row, so it keeps its colour the way a band under street and canopy light does.
    s.lit([ux, CANOPY, zf + canopy - 0.05], [w, 0.4, 0.12], u.accent, `${id}:${u.id}-sign`, { level: 0.25 });
    for (const x of [u.door - w * 0.28, u.door + w * 0.28]) {
      s.lit([x, CANOPY - 0.016, cz], [0.34, 0.02, 0.34], LENS, L.walk);
      s.pool([x, CANOPY - 0.012, cz], [0.8, 0.6], '#fff4e2', L.walk, { level: 0.16, surface: 'ceiling' });
      // Dim: the walk under the canopy must stay darker than the lit shops behind the glass.
      s.pool([x, 0.03, cz + 0.2], 1.7, '#fff1da', L.walk, { level: 0.14 });
    }
    unit(s, id, u, { random, zf, front, back, x0, x1, canopy });
  }
  return d;
}

/** One shop unit: front, sign, door, room shell linings, ceiling lights, the dressing for its type and its slot. */
function unit(s, id, u, { random, zf, front, back, x0, x1, canopy }) {
  const slotId = `${id}:${u.id}`, light = `${id}:${u.id}`, signLight = `${id}:${u.id}-sign`, doorId = `${id}:${u.id}-door`;
  const openLight = `${id}:${u.id}-open`;
  // A shut shop keeps its name sign and a few night lights on (never a black hole in a lit row); only OPEN goes dark.
  s.light(light, 'shop', { business: slotId });
  s.light(signLight, 'fascia', { business: slotId });
  s.light(openLight, 'open', { business: slotId });
  const a = u.from + (u.from === x0 ? 0.125 : 0.1), b = u.to - (u.to === x1 ? 0.125 : 0.1);
  const ux = (u.from + u.to) / 2, rx = (a + b) / 2, rz = (front + back) / 2, rw = b - a, rd = front - back;
  const room = ROOMS[u.type] ?? ROOM;
  // Street face: accent stall risers and sills under the glazing, the glazing, a glass door under a transom.
  u.glazing.forEach(([p, q], i) => {
    s.lit([(p + q) / 2, SILL / 2, zf + 0.145], [q - p + 0.1, SILL, 0.03], u.accent, signLight, { level: 0.2 });
    s.trim([(p + q) / 2, SILL + 0.02, zf + 0.12], [q - p + 0.12, 0.05, 0.22], OFF_WHITE);
    glaze(s, `${id}:${u.id}-${i ? 'r' : 'l'}`, p, q, zf, SILL, HEAD, light, Math.max(1, Math.round((q - p) / 1.4)), SHOP_GLOW);
  });
  s.trim([ux, HEAD + 0.06, zf + 0.06], [u.to - u.from - 0.5, 0.12, 0.16], GLASS_FRAME);
  s.door(doorId, { kind: 'hinge', at: [u.door, DOOR[1] / 2, zf], size: [DOOR[0], DOOR[1], 0.06], hinge: -1, lock: 'hours', business: slotId,
    radius: 2.4, color: '#9fc0cc', glass: true });
  for (const side of [-1, 1]) s.trim([u.door + side * 0.6, HEAD / 2, zf], [0.1, HEAD, 0.14], GLASS_FRAME);
  s.trim([u.door, DOOR[1] + 0.04, zf], [1.2, 0.08, 0.14], GLASS_FRAME);
  const transom = HEAD - DOOR[1] - 0.1;
  s.pane(`${id}:${u.id}-transom`, [u.door, DOOR[1] + 0.08 + transom / 2, zf], [1.1, transom, 0.05], { light, level: SHOP_GLOW });
  const last = u.glazing.at(-1);
  // In the middle of the first pane of the last glazing run, so a mullion never cuts it.
  const pane = last ? (last[1] - last[0]) / Math.max(1, Math.round((last[1] - last[0]) / 1.4)) : 0;
  if (last) s.sign(`${id}:${u.id}-open`, 'OPEN', [last[0] + pane / 2, 2.35, front - 0.2], [0.7, 0.26, 0.02],
    { light: openLight, background: NAVY, color: '#ff6a5a' });
  // Box sign standing on the canopy slab behind its fascia: seen over the canopy, never cut by it. At the row's ends it
  // keeps a metre in from the end wall, so in perspective it never seems to hang past the corner.
  const inL = u.from === x0 ? 1.0 : 0, inR = u.to === x1 ? 1.0 : 0;
  const sw = u.to - u.from - 0.6 - inL - inR, sx = ux + (inL - inR) / 2, sy = CANOPY + 0.2 + SIGN / 2, sz = zf + canopy - 0.3;
  s.trim([sx, sy, sz], [sw, SIGN, 0.18], u.accent);
  s.sign(`${id}:${u.id}-sign`, u.name.toUpperCase(), [sx, sy, sz + 0.11], [sw - 0.3, SIGN - 0.2, 0.04], { light: signLight, background: u.accent });
  // The room: floor, ceiling and wall linings (lit as indoors), the strip over the glazing, a ceiling panel every 3 m.
  s.detail([rx, 0.012, rz], [rw, 0.02, rd], room.floor, { cover: true });
  s.detail([rx, CEILING + 0.02, rz], [rw, 0.04, rd], '#ece8de', { cover: true });
  for (const x of [a + 0.01, b - 0.01]) s.detail([x, CEILING / 2, rz], [0.02, CEILING, rd], room.wall, { cover: true });
  s.detail([rx, CEILING / 2, back + 0.01], [rw, CEILING, 0.02], room.wall, { cover: true });
  s.detail([rx, (HEAD + CEILING) / 2, front - 0.012], [rw, CEILING - HEAD, 0.02], room.wall, { cover: true });
  const panels = Math.max(2, Math.round(rd / 3));
  for (let k = 0; k < panels; k++) {
    const z = back + rd * (k + 0.5) / panels;
    s.lit([rx, CEILING - 0.01, z], [Math.min(2.6, rw - 1.6), 0.04, 0.55], '#fff6e4', light);
    // Faint: the panels overlap along a deep room, and a host's own interior light already lights the floor.
    s.pool([rx, 0.035, z], 2.7, '#fff1da', light, { level: 0.08 });
  }
  const ctx = { s, id: slotId, random, u, a, b, front, back, rx, rz, rw, light, signLight, room, x0, x1 };
  const dressed = (DRESS[u.type] ?? counterShop)(ctx);
  s.cell(slotId, [rx, CEILING / 2, rz], [rw, CEILING, rd], [doorId], { light });
  for (const staff of dressed.staff ?? []) s.spawn(`${slotId}:${staff.id}`, 'staff', staff.position, staff.yaw, { business: slotId });
  s.business(slot(u.id, id, u.type, u.name, {
    interior: { center: [rx, CEILING / 2, rz], size: [rw, CEILING, rd], yaw: 0 },
    entrances: [{ door: doorId, position: [u.door, 0, zf + 0.9], yaw: PI }],
    ...dressed,
    lights: [light, signLight, openLight],
    ...(u.hours ? { hours: u.hours } : {}),
    ...u.slot,
  }));
}

// ---- dressings (one per business type, a generic counter shop for the rest) --------------------------------------------

/** A row of stock faces on a shelf: `count` boxes across [x0, x1] at height y, depth z (facing +z). */
function stockRow({ s, random }, x0, x1, y, z, { count = Math.round((x1 - x0) / 0.32), h = 0.26, face = 0.05, colors = STOCK } = {}) {
  const w = (x1 - x0) / count;
  for (let k = 0; k < count; k++) {
    const tall = h * (0.75 + random() * 0.3);
    s.detail([x0 + w * (k + 0.5), y + tall / 2, z], [w * 0.82, tall, face], pick(random, colors));
  }
}

/** A wall shelving unit against the back wall, its shelves stocked. */
function backShelves(ctx, x0, x1, { height = 2.1, rows = 4, color = '#d1cec4' } = {}) {
  const { s, back } = ctx;
  s.detail([(x0 + x1) / 2, height / 2, back + 0.26], [x1 - x0, height, 0.48], color, { solid: true });
  for (let r = 0; r < rows; r++) {
    const y = 0.3 + r * (height - 0.4) / rows;
    s.detail([(x0 + x1) / 2, y - 0.02, back + 0.51], [x1 - x0 - 0.04, 0.03, 0.06], '#eeebe3');
    stockRow(ctx, x0 + 0.08, x1 - 0.08, y, back + 0.52);
  }
}

function market(ctx) {
  const { s, random, u, a, b, front, back, light } = ctx;
  const cz = u.anchor ?? back + 2.6, cw = Math.min(4.0, b - a - 2.8), x = u.door;
  // The till counter across the shop, its register at the clerk's side, an impulse rack on the customer face.
  s.detail([x, 0.5, cz], [cw, 1.0, 0.7], '#7a5a44', { solid: true });
  s.detail([x, 1.03, cz], [cw + 0.1, 0.06, 0.8], '#2f3638');
  register(s, [x + cw * 0.28, 1.21, cz - 0.08], [0.45, 0.3, 0.35]);
  s.detail([x + cw * 0.28, 1.47, cz - 0.2], [0.42, 0.26, 0.04], '#14191c');
  s.detail([x + cw * 0.28 + 0.45, 1.1, cz + 0.22], [0.12, 0.08, 0.18], '#3d4549');
  s.detail([x - cw * 0.25, 0.55, cz + 0.37], [1.3, 0.8, 0.04], '#c8c2b4');
  for (let r = 0; r < 3; r++) stockRow(ctx, x - cw * 0.25 - 0.6, x - cw * 0.25 + 0.6, 0.22 + r * 0.25, cz + 0.4, { h: 0.18, face: 0.04 });
  // Behind the clerk: stocked wall shelving under a lit menu board, and in a deep shop an island gondola between them.
  backShelves(ctx, a + 1.0, b - 1.1);
  s.lit([x, 2.78, back + 0.04], [2.6, 0.55, 0.04], '#f4e2b8', light, { level: 0.7 });
  const iz0 = back + 1.6, iz1 = cz - 2.0;
  if (iz1 - iz0 >= 1.2) {
    const ix = (a + b) / 2;
    s.detail([ix, 0.75, (iz0 + iz1) / 2], [0.9, 1.5, iz1 - iz0], '#d1cec4', { solid: true });
    for (const side of [-1, 1]) for (const y of [0.45, 0.9, 1.3]) {
      for (let z = iz0 + 0.3; z < iz1 - 0.2; z += 0.6) s.detail([ix + side * 0.47, y - 0.14 + 0.12, z], [0.05, 0.24, 0.5], pick(random, STOCK));
    }
  }
  // A lit fridge wall on one side, a stocked gondola on the other, low displays under the glazing.
  const fz0 = back + 0.1, fz1 = front - 1.2, fm = (fz0 + fz1) / 2;
  s.detail([a + 0.35, 1.15, fm], [0.7, 2.3, fz1 - fz0], '#c9ccd0', { solid: true });
  s.lit([a + 0.715, 1.2, fm], [0.03, 1.9, fz1 - fz0 - 0.3], '#cfe8f6', light, { level: 0.8 });
  for (let z = fz0 + 0.25; z < fz1; z += 1.2) s.detail([a + 0.735, 1.2, z], [0.04, 1.95, 0.06], '#8d969b');
  const gx = b - 0.85, gz0 = back + 0.9, gz1 = front - 1.1;
  s.detail([gx, 0.8, (gz0 + gz1) / 2], [0.9, 1.6, gz1 - gz0], '#d1cec4', { solid: true });
  for (const side of [-1, 1]) for (const y of [0.45, 0.9, 1.35]) {
    s.detail([gx + side * 0.46, y - 0.16, (gz0 + gz1) / 2], [0.06, 0.03, gz1 - gz0 - 0.1], '#eeebe3');
    for (let z = gz0 + 0.35; z < gz1 - 0.2; z += 0.7) {
      const tall = 0.2 + random() * 0.08;
      s.detail([gx + side * 0.47, y - 0.14 + tall / 2, z], [0.05, tall, 0.6], pick(random, STOCK));
    }
  }
  for (const [p, q] of u.glazing) {
    const lo = Math.max(p, a + 0.8), hi = q - 0.15;
    if (hi - lo < 0.6) continue;
    s.detail([(lo + hi) / 2, 0.42, front - 0.28], [hi - lo, 0.84, 0.4], '#d1cec4', { solid: true });
    stockRow(ctx, lo + 0.05, hi - 0.05, 0.84, front - 0.28, { h: 0.2, face: 0.3 });
  }
  const staff = [x, 0, cz - 0.85];
  return {
    counters: [{ id: 'till', position: [x, 0, cz + 0.75], yaw: PI, staff }],
    queue: [[x, 0, cz + 0.75], [x - 0.9, 0, cz + 1.4], [x - 1.6, 0, cz + 2.0]],
    staff: [{ id: 'clerk', role: 'clerk', position: staff, yaw: 0 }],
    customers: [[gx - 0.9, 0, (gz0 + gz1) / 2], [a + 1.1, 0, fm], [x, 0, back + 0.9]],
    stock: [{ id: 'shelves', kind: 'shelf', position: [(a + b) / 2, 0, back + 0.26], size: [b - a - 2.1, 2.1, 0.48], yaw: 0 },
      { id: 'fridges', kind: 'fridge', position: [a + 0.35, 0, fm], size: [0.7, 2.3, fz1 - fz0], yaw: PI / 2 },
      { id: 'gondola', kind: 'shelf', position: [gx, 0, (gz0 + gz1) / 2], size: [0.9, 1.6, gz1 - gz0], yaw: 0 }],
    robbery: { anchor: [x, 0, cz + 0.75], register: [x + cw * 0.28, 1.21, cz - 0.08], safe: [b - 0.5, 0.4, back + 0.9], alarm: [b - 0.2, 2.6, back + 0.4] },
  };
}

function armory(ctx) {
  const { s, random, u, a, b, front, light, rx, room } = ctx;
  const cz = u.anchor ?? ctx.back + 2.2, cw = Math.min(5.6, b - a - 1.2), x = u.door;
  // A deep shop keeps its sales floor and puts a stock room behind a partition 2.4 m behind the counter (staff door).
  let back = ctx.back, stockRoom = false;
  if (cz - 2.4 - back > 1.5) {
    stockRoom = true;
    back = cz - 2.4;
    s.detail([rx, CEILING / 2, back - 0.06], [ctx.rw, CEILING, 0.12], room.wall, { solid: true, cover: true });
    s.detail([a + 0.75, 1.05, back + 0.015], [0.9, 2.1, 0.03], '#5b4a3c');
    s.detail([a + 1.05, 1.0, back + 0.04], [0.04, 0.12, 0.04], METAL);
  }
  // A glass display counter: a dark cabinet, a glass case on it (posts, rails, top and front panes) over burgundy felt
  // with handguns laid out under a strip light. One collider for the case, so the glass is as solid as the cabinet.
  s.detail([x, 0.275, cz], [cw, 0.55, 0.8], '#3d322b', { solid: true });
  s.collider([x, 0.78, cz], [cw, 0.46, 0.8]);
  s.detail([x, 0.565, cz], [cw - 0.06, 0.02, 0.74], '#5a2430');
  s.lit([x, 0.975, cz - 0.3], [cw - 0.2, 0.02, 0.05], '#fff6e4', light, { level: 0.9 });
  for (const [px, pz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) s.detail([x + px * (cw / 2 - 0.015), 0.78, cz + pz * 0.385], [0.03, 0.46, 0.03], METAL);
  for (const pz of [-0.385, 0.385]) s.detail([x, 1.0, cz + pz], [cw, 0.03, 0.03], METAL);
  for (const px of [-1, 1]) s.detail([x + px * (cw / 2 - 0.015), 1.0, cz], [0.03, 0.03, 0.8], METAL);
  const caseGlass = { light, level: 0.05, smashable: false };
  s.pane(`${ctx.id}-case-top`, [x, 1.0, cz], [cw - 0.04, 0.012, 0.76], caseGlass);
  // The front glass sits 4.5 cm inside the cabinet's face: a host that thickens panes into colliders (8 cm) then keeps
  // them within the counter's own box, out of the customer zone.
  s.pane(`${ctx.id}-case-front`, [x, 0.78, cz + 0.355], [cw - 0.04, 0.42, 0.012], caseGlass);
  for (let k = 0, n = Math.max(4, Math.floor((cw - 0.4) / 0.5)); k < n; k++) {
    // A pistol lying flat: slide along the case, grip back toward the customer, a trigger guard between.
    const gx = x - cw / 2 + 0.35 + k * (cw - 0.7) / (n - 1), gz = cz + (k % 2 ? 0.14 : -0.12);
    s.detail([gx, 0.59, gz], [0.2, 0.03, 0.04], '#22262a');
    s.detail([gx - 0.07, 0.59, gz + 0.06], [0.05, 0.03, 0.09], k % 3 ? '#22262a' : '#5a3d2a');
    s.detail([gx - 0.02, 0.585, gz + 0.04], [0.05, 0.02, 0.03], '#22262a');
    s.detail([gx + (k % 2 ? 0.2 : -0.2), 0.58, gz - 0.02], [0.07, 0.01, 0.045], '#e8e0cc');   // price tag
  }
  s.detail([x + cw / 2 - 0.5, 1.03, cz - 0.1], [0.5, 0.02, 0.38], '#2a2724');
  register(s, [x + cw / 2 - 0.5, 1.19, cz - 0.1], [0.42, 0.3, 0.3]);
  // Long guns stood in a rack on a pale board under a picture light, ammunition crates stacked beside them: each gun
  // a butt stock, grip, receiver, fore-end and barrel, so the row reads as rifles and shotguns, not sticks.
  // The rack keeps clear of the stock-room door (left) and the crates (right).
  const rl = a + (stockRoom ? 1.45 : 0.9), rr = b - 1.0, rw = Math.min(4.6, rr - rl), rx0 = (rl + rr) / 2;
  s.detail([rx0, 1.85, back + 0.04], [rw, 1.75, 0.05], '#cbbd9f');
  s.detail([rx0, 1.0, back + 0.16], [rw, 0.05, 0.22], '#3a302a');
  s.detail([rx0, 2.2, back + 0.1], [rw, 0.06, 0.07], '#3a302a');
  for (let k = 0, n = Math.floor((rw - 0.3) / 0.36); k < n; k++) {
    const gx = rx0 - rw / 2 + 0.33 + k * 0.36, gz = back + 0.14, black = k % 3 === 1, wood = black ? '#2b2d2f' : '#6a4a30';
    s.detail([gx, 1.2, gz], [0.11, 0.36, 0.05], wood);
    s.detail([gx, 1.43, gz], [0.06, 0.12, 0.05], wood);
    s.detail([gx, 1.63, gz], [0.075, 0.3, 0.06], '#22262a');
    if (black) s.detail([gx + 0.055, 1.6, gz], [0.05, 0.15, 0.04], '#22262a');
    s.detail([gx, 1.92, gz], [0.06, 0.28, 0.055], wood);
    s.detail([gx, 2.27, gz], [0.025, 0.42, 0.025], '#1d2124');
  }
  s.lit([rx0, 2.82, back + 0.08], [rw, 0.06, 0.05], '#fff2d8', light, { level: 0.9 });
  for (let k = 0; k < 3; k++) s.detail([b - 0.55, 0.22 + k * 0.42, back + 0.5], [0.7, 0.4, 0.5], k === 2 ? '#56603f' : '#4e5b3a', { solid: true });
  // Ammunition shelving down both side walls, past the counter's customer zone (a host's hit zone, kept clear of
  // solids): boxes in runs of one brand colour, two high, on four boards. Posters hang beside the counter instead.
  for (const [x0, side] of [[a, 1], [b, -1]]) {
    const pz0 = cz + CUSTOMER_ZONE + 0.05, pz1 = front - 0.9, len = pz1 - pz0, mid = (pz0 + pz1) / 2;
    prints(s, random, x0, side, cz + 0.7, Math.min(pz1, pz0 - 0.15), 2.0, { w: 0.7, h: 0.95 });
    if (len < 0.8) continue;
    s.collider([x0 + side * 0.2, 1.05, mid], [0.4, 2.1, len]);
    s.detail([x0 + side * 0.02, 1.05, mid], [0.03, 2.1, len], '#d9d1c0');
    for (const z of [pz0 + 0.02, pz1 - 0.02]) s.detail([x0 + side * 0.2, 1.05, z], [0.4, 2.1, 0.04], '#8a7a62');
    for (const y of [0.1, 0.55, 1.0, 1.45, 1.9]) s.detail([x0 + side * 0.2, y, mid], [0.38, 0.03, len - 0.04], '#a8987e');
    for (const y of [0.1, 0.55, 1.0, 1.45]) {
      let colour = pick(random, AMMO);
      for (let z = pz0 + 0.17; z < pz1 - 0.12; z += 0.26) {
        if (random() < 0.3) colour = pick(random, AMMO);
        const stack = random() < 0.25 ? 1 : 2;
        for (let k = 0; k < stack; k++) s.detail([x0 + side * 0.17, y + 0.065 + k * 0.1, z], [0.26, 0.095, 0.24], colour);
      }
    }
  }
  // Window displays: a paper target on a stand and a vest on a form.
  u.glazing.forEach(([p, q], i) => {
    const wx = (p + q) / 2, wz = front - 0.45;
    s.detail([wx, 0.3, wz], [Math.min(1.4, q - p - 0.3), 0.6, 0.5], '#3d322b', { solid: true });
    if (i === 0) {
      s.detail([wx, 1.25, wz], [0.6, 0.85, 0.03], '#e8e0cc');
      for (const [r, c] of [[0.24, '#1d1d1d'], [0.15, '#e8e0cc'], [0.07, '#c0392b']]) s.detail([wx, 1.3, wz + 0.02 + r * 0.01], [r * 2, r * 2, 0.01], c);
      s.detail([wx, 0.7, wz], [0.04, 0.2, 0.04], DARK_METAL);
    } else {
      s.detail([wx, 0.8, wz], [0.05, 0.4, 0.05], DARK_METAL);
      s.detail([wx, 1.3, wz], [0.46, 0.62, 0.26], '#4b5a3a');
      s.detail([wx, 1.68, wz], [0.16, 0.12, 0.16], DARK_METAL);
    }
  });
  const staff = [x, 0, cz - 0.85];
  return {
    counters: [{ id: 'counter', position: [x, 0, cz + 0.9], yaw: PI, staff }],
    queue: [[x, 0, cz + 0.9], [x - 1.0, 0, cz + 1.6]],
    staff: [{ id: 'clerk', role: 'clerk', position: staff, yaw: 0 }],
    customers: [[a + 0.9, 0, cz + 1.6], [b - 0.9, 0, cz + 1.6]],
    stock: [{ id: 'case', kind: 'display', position: [x, 0, cz], size: [cw, 1.05, 0.8], yaw: 0 },
      { id: 'rack', kind: 'rack', position: [rx0, 0, back + 0.1], size: [rw, 2.65, 0.2], yaw: 0 }],
    robbery: { anchor: [x, 0, cz + 0.9], register: [x + cw / 2 - 0.5, 1.2, cz - 0.1], safe: [b - 0.55, 0.4, back + 0.5], alarm: [a + 0.2, 2.6, back + 0.4] },
  };
}

/** The partition a fitting spot faces: a mirror per station on its face, nothing nearer than `mirror`. */
function mirrorWall(ctx, mirror, stations, { shelf = false } = {}) {
  const { s, a, b, rx, rw, light, room, random } = ctx;
  const pz = mirror - 0.33;
  s.detail([rx, CEILING / 2, pz], [rw, CEILING, 0.1], room.wall, { solid: true, cover: true });
  for (const x of stations) {
    s.detail([x, 1.5, pz + 0.055], [1.3, 2.1, 0.015], '#2c2a2e');
    // The glass shows the room, not daylight: the shop's far wall in a soft darker tone, the floor in its lower part,
    // and one narrow sheen, so it reads as a mirror and never as a window.
    s.detail([x, 1.5, pz + 0.065], [1.14, 1.94, 0.015], '#8f918c');
    s.detail([x, 0.78, pz + 0.075], [1.14, 0.5, 0.004], '#6e6052');
    s.detail([x + 0.36, 1.5, pz + 0.078], [0.06, 1.94, 0.004], '#c9d0d0');
    s.lit([x, 2.62, pz + 0.08], [1.2, 0.07, 0.04], '#fff6e4', light, { level: 0.9 });
  }
  if (!shelf) return pz;
  s.detail([rx, 0.44, pz + 0.15], [rw - 0.3, 0.88, 0.2], '#5a4638', { solid: true });
  s.detail([rx, 0.9, pz + 0.17], [rw - 0.2, 0.05, 0.24], '#e8e2d4');
  for (let k = 0, n = Math.floor((b - a - 0.6) / 0.22); k < n; k++) {
    if (random() < 0.35) continue;
    s.detail([a + 0.4 + k * 0.22, 1.0, pz + 0.15], [0.07, 0.16 + random() * 0.08, 0.07], pick(random, ['#2e4a73', '#c0392b', '#e8e2d4', '#3a9a8f', '#1d2a36']));
  }
  return pz;
}

function outfitter(ctx) {
  const { s, random, u, a, b, front, back } = ctx;
  const spot = u.anchor ?? back + 3.3, mirror = u.mirror ?? spot - 1.95, x = u.door;
  // The fitting mirror faces the customer's spot; a second one stands toward the till when the wall has room beside it.
  const two = x - 2.1 > a + 1.25, pz = mirrorWall(ctx, mirror, two ? [x, x - 1.45] : [x]);
  // A fitting cubicle against the partition, off to the side of the mirror: two side panels a metre deep, a rail across
  // the front and a curtain drawn half across in folds, a stool and a hook inside.
  const fx = b - 0.6, cubicle = fx - 0.55 >= x + 0.8, cd = 1.0;
  if (cubicle) {
    for (const side of [-1, 1]) s.detail([fx + side * 0.52, 1.05, pz + 0.05 + cd / 2], [0.04, 2.1, cd], '#e6dccb', { solid: true });
    s.detail([fx, 2.12, pz + 0.05 + cd - 0.03], [1.08, 0.04, 0.04], METAL);
    // The folds alternate two shades, so the pleats read under flat light as well as shadowed light.
    for (let k = 0; k < 6; k++) s.detail([fx - 0.42 + k * 0.08, 1.12, pz + 0.05 + cd - 0.06 + (k % 2) * 0.04], [0.09, 1.95, 0.03], k % 2 ? '#5f2b47' : '#7a3a5a');
    // A lettered header board across the cubicle's front.
    s.detail([fx, 2.28, pz + 0.05 + cd - 0.02], [1.08, 0.3, 0.04], '#e6dccb');
    s.sign(`${ctx.id}-fitting`, 'FITTING ROOM', [fx, 2.28, pz + 0.05 + cd + 0.01], [1.0, 0.22, 0.02], { light: ctx.light, background: NAVY, color: '#f3ead6' });
    s.detail([fx + 0.2, 0.22, pz + 0.35], [0.32, 0.04, 0.32], '#b8a990');
    for (const dx of [-0.12, 0.12]) s.detail([fx + 0.2 + dx, 0.1, pz + 0.35], [0.03, 0.2, 0.25], METAL);
    s.detail([fx + 0.3, 1.75, pz + 0.12], [0.04, 0.04, 0.1], METAL);
  }
  // A slatwall bay on the partition between the mirror and the cubicle: two short face-out arms of hung shirts. They
  // stand no more than 0.3 m proud of the partition, behind the mirror's plane, so the view from the spot stays clear.
  const g0 = x + 0.75, g1 = (cubicle ? fx - 0.54 : b - 0.3) - 0.1;
  if (g1 - g0 >= 0.6) {
    const gx = (g0 + g1) / 2, gw = g1 - g0;
    s.detail([gx, 1.46, pz + 0.06], [gw, 2.0, 0.02], '#d3c8b2');
    for (let k = 0; k < 12; k++) s.detail([gx, 0.56 + k * 0.165, pz + 0.072], [gw, 0.014, 0.006], '#a99e88');
    for (const y of [2.25, 1.35]) {
      s.detail([gx, y, pz + 0.18], [0.02, 0.02, 0.22], METAL);
      for (let k = 0; k < 3; k++) garment(s, [gx, y, pz + 0.25 - k * 0.07], 0.6, pick(random, RAIL));
    }
  }
  // The till at the back on the rail side, its clerk between it and the partition facing the shop; a clothes rail runs
  // from in front of it toward the windows, folded stock on wall shelves on the other side.
  const till = [a + 0.65, pz + 1.1];
  const rz0 = till[1] + 1.15, rz1 = front - 1.0, rxx = a + 0.55;
  if (rz1 - rz0 > 0.8) {
    for (const z of [rz0, rz1]) s.detail([rxx, 0.8, z], [0.05, 1.6, 0.05], METAL, { solid: true });
    s.detail([rxx, 1.58, (rz0 + rz1) / 2], [0.04, 0.04, rz1 - rz0], METAL);
    for (let z = rz0 + 0.15; z < rz1 - 0.1; z += 0.2) garment(s, [rxx, 1.58, z], pick(random, [0.6, 0.7, 0.95, 1.1]), pick(random, RAIL));
  }
  // Open wall shelving: a back panel, uprights and boards, stacks of folded stock standing proud of the panel (one
  // collider for the whole unit, so the shelf is as solid as before).
  const sz0 = pz + (cubicle ? 1.15 : 0.3), sz1 = front - 1.0, sm = (sz0 + sz1) / 2, sd = 0.45, sx = b - sd / 2;
  s.collider([sx, 1.1, sm], [sd, 2.2, sz1 - sz0]);
  s.detail([b - 0.02, 1.1, sm], [0.03, 2.2, sz1 - sz0], '#e6dccb');
  const bays = Math.max(1, Math.round((sz1 - sz0) / 1.2));
  for (let k = 0; k <= bays; k++) s.detail([sx, 1.1, sz0 + 0.02 + k * (sz1 - sz0 - 0.04) / bays], [sd, 2.2, 0.04], '#b8a990');
  for (let r = 0; r < 5; r++) {
    const y = 0.12 + r * 0.48;
    s.detail([sx, y, sm], [sd, 0.03, sz1 - sz0 - 0.04], '#c9b99d');
    if (r === 4) break;
    for (let z = sz0 + 0.32; z < sz1 - 0.25; z += 0.46) {
      const n = 2 + Math.floor(random() * 3);
      for (let k = 0; k < n; k++) s.detail([b - 0.24, y + 0.06 + k * 0.085, z], [0.34, 0.08, 0.36], pick(random, CLOTHES));
    }
  }
  s.detail([till[0], 0.5, till[1]], [1.1, 1.0, 0.55], '#4a3a4e', { solid: true });
  s.detail([till[0], 1.03, till[1]], [1.16, 0.05, 0.6], '#e8e2d4');
  register(s, [till[0] + 0.2, 1.17, till[1] - 0.05], [0.36, 0.22, 0.3]);
  // Look-book prints over the rail, the till and the stock wall, a banner over the mirrors, a rug at the mirror.
  prints(s, random, a, 1, rz0, rz1, 2.65, { w: 0.8, h: 1.1 });
  prints(s, random, a, 1, pz + 0.3, rz0 - 0.3, 2.45, { w: 0.7, h: 0.9 });
  banner(s, ctx.id, ctx.light, [two ? x - 0.725 : x, 3.1, pz + 0.06], two ? 2.75 : 1.3);
  prints(s, random, b, -1, sz0, sz1, 2.9, { w: 0.8, h: 0.8 });
  s.detail([x, 0.026, spot - 0.1], [1.8, 0.004, 1.3], '#6a5040', { cover: true });
  // Mannequins in the windows.
  for (const [p, q] of u.glazing) {
    const mx = (p + q) / 2, mz = front - 0.35;
    s.detail([mx, 0.03, mz], [0.45, 0.06, 0.45], DARK_METAL);
    s.detail([mx, 0.5, mz], [0.3, 0.84, 0.18], pick(random, ['#23304a', '#4f5634', '#2c2a2e']));
    s.detail([mx, 1.24, mz], [0.44, 0.64, 0.22], pick(random, CLOTHES));
    s.detail([mx, 1.7, mz], [0.2, 0.24, 0.2], '#e8e4dc');
  }
  const staff = [till[0], 0, till[1] - 0.6];
  return {
    counters: [{ id: 'till', position: [till[0], 0, till[1] + 0.6], yaw: PI, staff }],
    service: [{ id: 'fitting', kind: 'mirror', position: [x, 0, spot], yaw: PI, radius: 1.2 }],
    staff: [{ id: 'clerk', role: 'clerk', position: staff, yaw: 0 }],
    customers: [[b - 1.0, 0, sm], [rxx + 0.8, 0, (rz0 + rz1) / 2]],
    stock: [{ id: 'rail', kind: 'rack', position: [rxx, 0, (rz0 + rz1) / 2], size: [0.5, 1.6, rz1 - rz0], yaw: 0 },
      { id: 'shelves', kind: 'shelf', position: [b - 0.25, 0, sm], size: [0.45, 2.2, sz1 - sz0], yaw: 0 }],
    robbery: { anchor: [till[0], 0, till[1] + 0.6], register: [till[0] + 0.2, 1.17, till[1] - 0.05], safe: null, alarm: [a + 0.2, 2.6, front - 0.4] },
  };
}

function barber(ctx) {
  const { s, u, a, b, front, back, signLight } = ctx;
  const spot = u.anchor ?? back + 3.3, mirror = u.mirror ?? spot - 1.8, x = u.door;
  // The other station sits as far from the customer's spot as the room allows.
  const other = b - x > x - a ? b - 1.1 : a + 1.1;
  const pz = mirrorWall(ctx, mirror, [x, other], { shelf: true });
  // Checkerboard floor in front of the partition.
  for (let i = 0, nx = Math.floor((b - a) / 0.6); i < nx; i++) for (let j = 0, nz = Math.floor((front - pz) / 0.6); j < nz; j++) {
    if ((i + j) % 2) s.detail([a + 0.3 + i * 0.6, 0.024, pz + 0.35 + j * 0.6], [0.6, 0.004, 0.6], '#3c4046', { cover: true });
  }
  // A barber's chair at the other station, facing its mirror: a round chrome foot and pump column, a padded seat on a
  // chrome pan, a back reclined a little with a headrest on a stem, padded arms on chrome posts, a footrest in front.
  const cz = pz + 1.45, red = '#7a2a2a', chrome = '#c9ced2';
  s.detail([other, 0.02, cz], [0.62, 0.04, 0.62], chrome, { solid: true });
  s.detail([other, 0.22, cz], [0.15, 0.36, 0.15], chrome, { solid: true });
  s.detail([other, 0.42, cz], [0.6, 0.04, 0.56], chrome);
  s.detail([other, 0.51, cz], [0.56, 0.14, 0.52], red, { solid: true });
  s.detail([other, 0.9, cz + 0.33], [0.52, 0.66, 0.1], red, { pitch: 0.2 });
  s.detail([other, 1.26, cz + 0.43], [0.03, 0.1, 0.03], chrome, { pitch: 0.2 });
  s.detail([other, 1.36, cz + 0.45], [0.3, 0.15, 0.1], red, { pitch: 0.2 });
  for (const side of [-1, 1]) {
    s.detail([other + side * 0.3, 0.63, cz - 0.12], [0.03, 0.18, 0.03], chrome);
    s.detail([other + side * 0.3, 0.74, cz], [0.08, 0.06, 0.48], red);
  }
  s.detail([other, 0.36, cz - 0.3], [0.04, 0.04, 0.12], chrome);
  s.detail([other, 0.3, cz - 0.42], [0.04, 0.12, 0.04], chrome);
  s.detail([other, 0.24, cz - 0.46], [0.44, 0.03, 0.18], chrome);
  // A waiting bench under the widest window, coat hooks by the door.
  const [p, q] = u.glazing.reduce((best, g) => (g[1] - g[0] > best[1] - best[0] ? g : best), u.glazing[0] ?? [a + 0.4, a + 2.4]);
  const bx = (p + q) / 2, bw = Math.min(2.4, q - p - 0.3);
  s.detail([bx, 0.42, front - 0.35], [bw, 0.08, 0.45], '#7a2a2a', { solid: true });
  for (const side of [-1, 1]) s.detail([bx + side * (bw / 2 - 0.1), 0.2, front - 0.35], [0.06, 0.4, 0.4], METAL);
  // The pole on the front, lit with the sign.
  // It hangs off the pilaster at the unit line, clear of the glazing, its white body the lit part.
  const px = u.to === ctx.x1 ? u.to - 0.085 : u.to, pzz = zfOf(front) + 0.33;
  s.lit([px, 2.1, pzz], [0.17, 0.82, 0.17], '#f4f1ea', signLight, { level: 0.5 });
  for (let k = 0; k < 5; k++) s.lit([px, 1.78 + k * 0.16, pzz], [0.18, 0.05, 0.18], k % 2 ? '#2e4a73' : '#c0392b', signLight, { level: 0.5, pitch: 0.38 });
  for (const y of [1.65, 2.55]) s.detail([px, y, pzz], [0.22, 0.08, 0.22], METAL);
  s.detail([px, 2.1, pzz - 0.17], [0.05, 0.05, 0.2], METAL);
  // A lettered price board over the mirrors, framed prints down both side walls.
  const mx = (x + other) / 2, board = { light: ctx.light, background: '#1f3b30', color: '#f3ead6' };
  s.detail([mx, 3.2, pz + 0.06], [1.6, 0.8, 0.03], '#c9b99d');
  s.sign(`${ctx.id}-prices`, 'PRICE LIST', [mx, 3.45, pz + 0.085], [1.5, 0.2, 0.02], board);
  s.sign(`${ctx.id}-price-cut`, 'HAIRCUT $18', [mx, 3.2, pz + 0.085], [1.5, 0.26, 0.02], board);
  s.sign(`${ctx.id}-price-shave`, 'SHAVE $14 · BEARD $12', [mx, 2.95, pz + 0.085], [1.5, 0.2, 0.02], board);
  for (const [wx, dir] of [[a, 1], [b, -1]]) prints(s, ctx.random, wx, dir, pz + 0.6, front - 0.9, 2.05);
  const staff = [other - 0.75, 0, cz + 0.2];
  return {
    service: [{ id: 'fitting', kind: 'mirror', position: [x, 0, spot], yaw: PI, radius: 1.2 }],
    seats: [{ id: 'chair', position: [other, 0, cz], yaw: PI }, { id: 'bench', position: [bx, 0, front - 0.35], yaw: PI }],
    staff: [{ id: 'barber', role: 'barber', position: staff, yaw: PI / 2 }],
    customers: [[bx, 0, front - 0.3]],
    stock: [{ id: 'shelf', kind: 'shelf', position: [(a + b) / 2, 0, pz + 0.15], size: [b - a - 0.3, 0.9, 0.2], yaw: 0 }],
    robbery: null,
  };
}

/** The front wall's centre line from the room's inner front face. */
const zfOf = front => front + 0.125;

/** The generic unit: a counter across the room, stocked wall shelves behind it, a display under the glazing. */
function counterShop(ctx) {
  const { s, u, a, b, front, back } = ctx;
  const palette = { cafe: '#6d4b3b', bakery: '#c9a26b', laundromat: '#d9dde0', pharmacy: '#e8eef2' }[u.type] ?? '#7a6a58';
  const cz = u.anchor ?? back + 2.4, cw = Math.min(3.6, b - a - 1.6), x = u.door;
  s.detail([x, 0.5, cz], [cw, 1.0, 0.65], palette, { solid: true });
  s.detail([x, 1.03, cz], [cw + 0.1, 0.06, 0.75], '#2f3638');
  register(s, [x + cw * 0.3, 1.2, cz - 0.08], [0.4, 0.28, 0.32]);
  backShelves(ctx, a + 0.4, b - 0.4, { color: palette === '#d9dde0' ? '#c9ccd0' : '#d1cec4' });
  for (const [p, q] of u.glazing) {
    const lo = Math.max(p, a + 0.3), hi = Math.min(q, b - 0.3);
    if (hi - lo < 0.6) continue;
    s.detail([(lo + hi) / 2, 0.4, front - 0.28], [hi - lo - 0.1, 0.8, 0.4], palette, { solid: true });
    stockRow(ctx, lo + 0.05, hi - 0.15, 0.8, front - 0.28, { h: 0.22, face: 0.3 });
  }
  const staff = [x, 0, cz - 0.8];
  return {
    counters: [{ id: 'counter', position: [x, 0, cz + 0.75], yaw: PI, staff }],
    queue: [[x, 0, cz + 0.75], [x - 0.9, 0, cz + 1.4]],
    staff: [{ id: 'clerk', role: 'clerk', position: staff, yaw: 0 }],
    customers: [[a + 1.0, 0, front - 1.2]],
    stock: [{ id: 'shelves', kind: 'shelf', position: [(a + b) / 2, 0, back + 0.26], size: [b - a - 0.8, 2.1, 0.48], yaw: 0 }],
    robbery: { anchor: [x, 0, cz + 0.75], register: [x + cw * 0.3, 1.2, cz - 0.08], safe: [b - 0.5, 0.4, back + 0.9], alarm: [b - 0.2, 2.6, back + 0.4] },
  };
}

const DRESS = { convenience: market, 'gun-store': armory, clothing: outfitter, barber };
