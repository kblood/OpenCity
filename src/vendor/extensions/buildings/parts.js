// Shared parts for the generators: palettes, the business-slot factory and facade pieces (glazing, wall packs, roller
// frames, hollow windows, breeze-block screens) every archetype builds with. Lot space, pure.
import { hoursFor } from './catalog.js';

export const pick = (random, list) => list[Math.floor(random() * list.length)];
export const PI = Math.PI;
export const STUCCO = ['#e8d9c0', '#d9e4de', '#efd2c4', '#e4dcc2', '#cfdde6', '#f0e3cf'];
// Saturated trim from the look target: teal, coral, sun-yellow and navy.
export const TRIM = ['#2f7f86', '#d9664f', '#e3a23a', '#2e4a73', '#3a9a8f', '#c4553f'];
export const MOTEL_TRIM = ['#2f8f8a', '#e07a5f', '#e8a93a', '#2b4a72'];
export const CONCRETE = '#a9a69d', ASPHALT = '#3a4044', PAINT = '#e8e2cf', GLASS_FRAME = '#3c464b';
export const OFF_WHITE = '#efe8d8', METAL = '#7f8c94', DARK_METAL = '#4a5258', LENS = '#f1f5ff', COOL = '#e6eeff';
export const CURTAIN = '#b4896a', ROOM_DARK = '#2b2826', PLAQUE = '#efe6cf';
/** A till: a dark grey body (never a black block), a pale keypad top and a lit-looking display at its back edge. */
export function register(s, [x, y, z], [w, h, d]) {
  s.detail([x, y, z], [w, h, d], '#4a5056', { tag: 'register' });
  s.detail([x, y + h / 2 + 0.005, z + d * 0.1], [w * 0.8, 0.01, d * 0.6], '#c9c4b8');
  s.detail([x, y + h / 2 + 0.07, z - d / 2 + 0.03], [w * 0.7, 0.13, 0.03], '#8fc4b4');
}

/** Sign plaque navy: deep enough for cream letters to carry at night, never a black hole by day. */
export const NAVY = '#2a4566';
export const STOCK = ['#c9584a', '#d9a441', '#4f86b8', '#6f9e72', '#e0d2b0', '#8a6fb0', '#d07a4a', '#3f6f7a', '#b9b3a4'];

export function slot(id, building, type, name, extra) {
  return { schema: 'gamesystems.business-slot.v1', id: `${building}:${id}`, building, type, name, entrances: [], counters: [],
    service: [], queue: [], staff: [], customers: [], stock: [], seats: [], robbery: null, hours: hoursFor(type), lights: [], ...extra };
}

/**
 * Storefront glazing in a wall opening: a framed pane per bay. `level` is the glass's own glow share: low in front of a
 * lit room (a host lights the room behind, so the glass should stay clear), higher where nothing is behind it.
 */
export function glaze(s, prefix, x0, x1, z, bottom, top, light, frames = 3, level = 0.45) {
  const width = (x1 - x0) / frames;
  for (let i = 0; i < frames; i++) {
    const cx = x0 + width * (i + 0.5);
    s.pane(`${prefix}-${i}`, [cx, (bottom + top) / 2, z], [width - 0.08, top - bottom - 0.08, 0.05], { light, level });
    s.trim([x0 + width * i, (bottom + top) / 2, z], [0.08, top - bottom, 0.12], GLASS_FRAME);
  }
  s.trim([x1, (bottom + top) / 2, z], [0.08, top - bottom, 0.12], GLASS_FRAME);
}

/**
 * Lot paving, paint and decks laid on the ground: `at` and `size` give the visible top, and the box runs down to 0.2 m
 * below grade. A host renders shadow maps from back faces, and a slab only a centimetre thick puts its own back face
 * inside the shadow bias of its sunlit top: concentric acne rings across the whole lot.
 */
export function paved(s, [x, y, z], [w, h, d], color) {
  const top = y + h / 2, bottom = -0.2;
  return s.trim([x, (top + bottom) / 2, z], [w, top - bottom, d], color);
}

/** Kerb ramps from the road (y = -kerb) up to the lot edge at `edge` on the +z side, for driveways. */
export function driveways(s, xs, edge, kerb, width = 7) {
  for (const x of xs) s.ramp(x, width, edge, 0, edge + kerb * 9, -kerb, 0.12, CONCRETE, { driveway: true });
}

/**
 * A wall-mounted downlight on a +z face: a dark housing with a lens under it and a lit face to the street, the faint
 * scallop it throws on the wall just under the lamp (`wash` across, `washLevel` of the group; a wash the height of the
 * wall reads as a lit egg, so it stays short and dim) and the pool on the apron, which starts at the wall base.
 */
export function wallPack(s, x, y, face, light, { pool = 2.2, level = 0.35, reach = 1.1, wash = 0.42, washLevel = 0.12 } = {}) {
  s.trim([x, y, face + 0.15], [0.46, 0.16, 0.3], DARK_METAL);
  s.lit([x, y - 0.09, face + 0.17], [0.38, 0.03, 0.2], LENS, light);
  s.lit([x, y - 0.02, face + 0.305], [0.36, 0.08, 0.02], LENS, light, { level: 0.8 });
  // The core sits half a metre under the lens so the scallop hangs from the lamp; centred lower it reads as a lit disc
  // floating free of it.
  const along = Math.min(0.8, (y - 0.1) / 2.5);
  if (wash > 0) s.pool([x, y - 0.25 - along * 0.35, face + 0.02], [wash, along], COOL, light, { level: washLevel, surface: 'wall' });
  s.pool([x, 0.03, face + reach], pool, COOL, light, { level });
}

/** A roller door's opening dressed on the wall's street face (`face`): jambs and a header box over the roll. */
export function rollerFrame(s, cx, width, top, face, color) {
  for (const side of [-1, 1]) s.trim([cx + side * (width / 2 + 0.06), top / 2, face + 0.04], [0.12, top, 0.08], color);
  s.trim([cx, top + 0.16, face + 0.1], [width + 0.36, 0.32, 0.2], color);
}

/**
 * A wall face: `at(u, y, out)` and `size(w, h, d)` in lot space for a wall on `axis` ('z': the wall's plane is z = `plane`,
 * u runs along x; 'x': the plane is x = `plane`, u runs along z), `out` measured from the plane towards the face that
 * looks along `facing` (+1 or -1). Lets one facade helper dress a wall whichever way it faces.
 */
export function faceFrame(axis, plane, facing = 1) {
  return axis === 'z'
    ? { at: (u, y, out) => [u, y, plane + facing * out], size: (w, h, d) => [w, h, d], yaw: facing > 0 ? 0 : Math.PI }
    : { at: (u, y, out) => [plane + facing * out, y, u], size: (w, h, d) => [d, h, w], yaw: facing > 0 ? Math.PI / 2 : -Math.PI / 2 };
}

/**
 * A window into a room you cannot enter, in a wall centred on `wallZ` and facing +z: a frame and sill on the street
 * face, half-drawn curtains and a dark room behind, so the opening reads as a lived-in room by day (and the glass glows
 * at night). `face` (a `faceFrame`) dresses a wall facing another way: `cx` is then the position along that wall and
 * `wallZ` is ignored.
 */
export function hollowWindow(s, cx, cy, wallZ, w, h, { thickness = 0.25, frame = OFF_WHITE, sill = frame, curtains = true, face = null } = {}) {
  const f = face ?? faceFrame('z', wallZ, 1), out = thickness / 2 + 0.025;
  const at = (du, y, o) => f.at(cx + du, y, o);
  s.trim(at(0, cy + h / 2 + 0.04, out), f.size(w + 0.16, 0.08, 0.05), frame);
  s.trim(at(0, cy - h / 2 - 0.04, out), f.size(w + 0.16, 0.08, 0.05), frame);
  for (const side of [-1, 1]) s.trim(at(side * (w / 2 + 0.04), cy, out), f.size(0.08, h, 0.05), frame);
  s.trim(at(0, cy - h / 2 - 0.11, out + 0.06), f.size(w + 0.3, 0.07, 0.18), sill);
  if (!curtains) return;
  for (const side of [-1, 1]) s.trim(at(side * w * 0.33, cy, -0.4), f.size(w * 0.36, h, 0.04), CURTAIN);
  s.trim(at(0, cy, -0.46), f.size(w + 0.1, h + 0.1, 0.04), ROOM_DARK);
}

/**
 * A breeze-block screen between two points on one axis: a frame and a lattice of `cell`-metre openings. Visual only
 * (trims); pair it with `s.collider` where people must not pass.
 */
export function breezeScreen(s, x0, z0, x1, z1, bottom, height, color, cell = 0.45) {
  const alongX = Math.abs(z1 - z0) < 1e-6;
  const length = alongX ? Math.abs(x1 - x0) : Math.abs(z1 - z0);
  const point = t => alongX ? [x0 + Math.sign(x1 - x0) * t, z0] : [x0, z0 + Math.sign(z1 - z0) * t];
  const bar = (t, y, along, tall) => {
    const [x, z] = point(t);
    s.trim([x, y, z], alongX ? [along, tall, 0.14] : [0.14, tall, along], color);
  };
  const columns = Math.max(1, Math.round(length / cell)), rows = Math.max(1, Math.round(height / cell));
  for (let i = 0; i <= columns; i++) bar(length * i / columns, bottom + height / 2, i % columns === 0 ? 0.14 : 0.08, height);
  for (let j = 0; j <= rows; j++) bar(length / 2, bottom + height * j / rows, length, j % rows === 0 ? 0.14 : 0.08);
}
