// B10 provisional business lots. B9 owns the real shells and interiors; until its OpenCity adapter lands, this module reserves a few
// downtown plots, builds plain box shells on them (they ride the city's own `structures`, so they get collision, tile streaming and
// batching for free) and emits slots in B9's contract format (`gamesystems.business-slot.v1`, docs/B9_BUILDINGS_PLAN.md §6) so the
// business layer binds to the contract, not to these boxes. When B9's buildings.businesses() exists the layer prefers it.
//
// Local frame of a lot: +z is the front (the street side), +x to the right of a visitor facing +z. A lot is one plot quadrant, or two
// side by side for a gas station. `frame.yaw` is 0 or PI so the front always faces the street the quadrant borders.
import { SLOT_SCHEMA } from '../../vendor/extensions/business/index.js';
import { dressUnit } from './storefront.js';
import { makeLocal } from './decor.js';

const HALF = 7.775;            // half a plot quadrant: the building footprint reaches this far from its lot centre
const WALL = 0.25, HEIGHT = 3.4, DOOR = 2.2, DOOR_HEIGHT = 2.4;
const FLOOR = 0.16;            // block surface height (the curb)

/** What goes where. block = [row, column] of the 6x6 downtown; quads = [[ox, oz]] plot quadrants of that block. */
export const LOT_PLAN = Object.freeze([
  { id: 'gas-1', type: 'fuel', archetype: 'gas', block: [3, 4], quads: [[-1, -1], [1, -1]], name: 'Brindle Fuel', color: '#c8553d', district: 'downtown' },
  { id: 'burger-1', type: 'fast-food', archetype: 'drive-thru', block: [3, 4], quads: [[-1, 1]], name: 'Gullet Burger', color: '#e0a23a', district: 'downtown' },
  { id: 'diner-1', type: 'diner', archetype: 'shop', block: [3, 4], quads: [[1, 1]], name: 'Marrow Diner', color: '#4a8f86', district: 'downtown' },
  { id: 'bank-1', type: 'bank', archetype: 'bank', block: [2, 3], quads: [[-1, 1]], name: 'Quay Credit Bank', color: '#2f5f8f', district: 'downtown' },
  { id: 'pharmacy-1', type: 'pharmacy', archetype: 'shop', block: [2, 3], quads: [[1, 1]], name: 'Lantern Pharmacy', color: '#4aa57a', district: 'downtown' },
  { id: 'liquor-1', type: 'liquor', archetype: 'shop', block: [2, 3], quads: [[-1, -1]], name: 'Cask & Crown Liquor', color: '#7a4a68', district: 'downtown' },
  { id: 'pawn-1', type: 'pawn', archetype: 'shop', block: [2, 3], quads: [[1, -1]], name: 'Three Rings Pawn', color: '#8a7338', district: 'downtown' },
  { id: 'corner-1', type: 'convenience', archetype: 'shop', block: [4, 3], quads: [[-1, -1]], name: 'Kettle Corner Shop', color: '#3f7f4f', district: 'downtown' },
  { id: 'grocer-1', type: 'supermarket', archetype: 'shop', block: [4, 3], quads: [[1, -1]], name: 'Fennel Grocer', color: '#6f9a3c', district: 'downtown' },
  { id: 'volt-1', type: 'electronics', archetype: 'shop', block: [4, 3], quads: [[-1, 1]], name: 'Volt & Wire', color: '#4a5f9a', district: 'downtown' },
  { id: 'pizza-1', type: 'pizza', archetype: 'shop', block: [4, 3], quads: [[1, 1]], name: 'Slice Cellar', color: '#b8452f', district: 'downtown' },
]);

export function makeFrame(block, quads, plot) {
  const half = plot / 2;
  const oz = quads[0][1];
  const cx = quads.reduce((sum, [ox]) => sum + block.x + ox * half, 0) / quads.length;
  const cz = block.z + oz * half;
  return { cx, cz, yaw: oz > 0 ? 0 : Math.PI, width: quads.length * plot };
}
export const toWorld = (frame, [x, y, z]) => frame.yaw === 0 ? [frame.cx + x, y, frame.cz + z] : [frame.cx - x, y, frame.cz - z];
const yawWorld = (frame, yaw = 0) => yaw + frame.yaw;

/** A box in lot space -> a city structure (world centre, same size: the frame only rotates by 0 or PI, a box is symmetric). */
export function box(frame, [x, y, z], [width, height, depth], color, solid = true, extra = {}) {
  const [wx, wy, wz] = toWorld(frame, [x, y, z]);
  return { x: wx, y: wy, z: wz, width, height, depth, color, solid, ...extra };
}

/** Wall run along a lot x range at depth z, with an optional opening [from, to, sill, head]. */
function wallX(frame, out, z, x0, x1, color, openings = []) {
  const cuts = [...openings].sort((a, b) => a.from - b.from);
  let at = x0;
  const piece = (from, to, y0, y1) => {
    if (to - from < 0.02 || y1 - y0 < 0.02) return;
    out.push(box(frame, [(from + to) / 2, FLOOR + (y0 + y1) / 2, z], [to - from, y1 - y0, WALL], color, true, { shell: 'wall' }));
  };
  for (const cut of cuts) {
    piece(at, cut.from, 0, HEIGHT);
    piece(cut.from, cut.to, 0, cut.sill);
    piece(cut.from, cut.to, cut.head, HEIGHT);
    at = cut.to;
  }
  piece(at, x1, 0, HEIGHT);
}

export function shell(frame, structures, { x0 = -HALF + 0.3, x1 = HALF - 0.3, back = -HALF + 0.3, front = 0.8, color, doorX = 0, openings = [], windows = [] }) {
  const mid = (back + front) / 2, depth = front - back;
  openings = [...openings, ...windows.map(([from, to]) => ({ from, to, sill: 0.85, head: 2.6 }))];
  wallX(frame, structures, back, x0, x1, color);
  wallX(frame, structures, front, x0, x1, color, [{ from: doorX - DOOR / 2, to: doorX + DOOR / 2, sill: 0, head: DOOR_HEIGHT }, ...openings]);
  for (const x of [x0, x1]) structures.push(box(frame, [x, FLOOR + HEIGHT / 2, mid], [WALL, HEIGHT, depth], color, true, { shell: 'wall' }));
  structures.push(box(frame, [(x0 + x1) / 2, FLOOR + HEIGHT + 0.15, mid], [x1 - x0 + 0.4, 0.3, depth + 0.4], '#51565d', true, { shell: 'roof' }));
  structures.push(box(frame, [(x0 + x1) / 2, FLOOR + 0.02, mid], [x1 - x0 - 0.3, 0.04, depth - 0.3], '#cdbf9e', false));
}

const wallColor = base => base;
const SHELF_X = 6.0;

const hash = text => { let h = 2166136261; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619); return h >>> 0; };
function seeded(seed) {
  let state = seed >>> 0;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let v = Math.imul(state ^ state >>> 15, 1 | state); v ^= v + Math.imul(v ^ v >>> 7, 61 | v); return ((v ^ v >>> 14) >>> 0) / 4294967296; };
}

/** Dress a lot: counters, shelves and glass colliders go into the structures; the rest is decor for decor.js. */
export function dressLot(id, type, color, frame, structures, room) {
  const { decor, solids } = dressUnit({ type, room: { height: HEIGHT, ...room }, color, rng: seeded(hash(id)) });
  for (const solid of solids) structures.push(box(frame, [solid.at[0], FLOOR + solid.at[1], solid.at[2]], solid.size, solid.color, true, solid.hidden ? { hidden: true } : {}));
  return { id, local: makeLocal({ cx: frame.cx, cz: frame.cz, yaw: frame.yaw, y: FLOOR }), boxes: decor };
}

function standardSlot(plan, frame, structures, extra = {}) {
  const front = extra.front ?? 0.8;
  const back = -HALF + 0.3;
  const counterZ = Math.max(back + 3.2, front - 5.4);
  const id = plan.id;
  const stand = counterZ + 0.8 + 0.3;       // where a customer stands in front of the counter
  const w = p => toWorld(frame, p);
  const staffAt = w([extra.staffX ?? 0, FLOOR, counterZ - 0.95]);
  const doorX = extra.doorX ?? 0;
  return {
    schema: SLOT_SCHEMA, id: `${id}:main`, building: id, type: plan.type, name: plan.name, district: plan.district,
    interior: { center: w([(extra.x0 ?? -HALF + 0.3) / 2 + (extra.x1 ?? HALF - 0.3) / 2, FLOOR, (back + front) / 2]),
      size: [(extra.x1 ?? HALF - 0.3) - (extra.x0 ?? -HALF + 0.3), HEIGHT, front - back], yaw: yawWorld(frame) },
    entrances: [{ door: `${id}-door`, position: w([doorX, FLOOR, front + 0.5]), yaw: yawWorld(frame) }],
    counters: [{ id: 'till', position: w([extra.counterX ?? 0, FLOOR + 1.1, counterZ]), yaw: yawWorld(frame, Math.PI), staff: staffAt }],
    service: [], queue: [0, 1, 2].map(i => w([extra.counterX ?? 0, FLOOR, stand + 0.2 + i * 1.0])),
    staff: [{ id: 'clerk', role: extra.role ?? 'clerk', position: staffAt, yaw: yawWorld(frame) }],
    customers: [[-4.6, 1.6], [4.6, 1.6], [-4.6, -2.2], [4.6, -2.2]].map(([x, z]) => w([x, FLOOR, z])),
    stock: [{ id: 'shelf-l', kind: 'shelf', position: w([-SHELF_X, FLOOR, (back + counterZ) / 2]), size: [0.5, 1.8, Math.abs(counterZ - back) - 1.2], yaw: yawWorld(frame) },
      { id: 'shelf-r', kind: 'shelf', position: w([SHELF_X, FLOOR, (back + counterZ) / 2]), size: [0.5, 1.8, Math.abs(counterZ - back) - 1.2], yaw: yawWorld(frame) }],
    seats: [],
    robbery: { anchor: w([extra.counterX ?? 0, FLOOR, stand + 0.4]), register: w([(extra.counterX ?? 0) + 0.8, FLOOR + 1.15, counterZ]), safe: null,
      alarm: w([-HALF + 0.8, FLOOR + 2.8, back + 0.4]) },
    hours: null,
    lights: [w([0, FLOOR + HEIGHT - 0.2, (back + front) / 2])],
  };
}

function signFor(plan, frame, x = 0, z = 0.93, y = 3.0, width = 4.6) {
  const [wx, wy, wz] = toWorld(frame, [x, FLOOR + y, z]);
  return { text: plan.name.toUpperCase(), at: [wx, wy, wz], yaw: frame.yaw, width, height: 0.7, background: plan.color };
}

const roomOf = (frame, extra = {}) => {
  const front = extra.front ?? 0.8, back = -HALF + 0.3;
  return { x0: extra.x0 ?? -HALF + 0.3, x1: extra.x1 ?? HALF - 0.3, back, front, counterX: extra.counterX ?? 0, counterZ: Math.max(back + 3.2, front - 5.4),
    counterW: extra.counterW ?? 5.2, doorX: extra.doorX ?? 0, doorW: DOOR, windows: extra.windows ?? [[-6.7, -1.9], [1.9, 6.7]] };
};

function buildShop(plan, frame) {
  const structures = [];
  const room = roomOf(frame);
  shell(frame, structures, { color: wallColor('#bdb7a8'), windows: room.windows });
  const decor = dressLot(plan.id, plan.type, plan.color, frame, structures, room);
  const slot = standardSlot(plan, frame, structures);
  if (plan.type === 'diner' || plan.type === 'pizza') slot.seats = [[-5.2, -2.0], [-5.2, 0.0], [5.2, -2.0], [5.2, 0.0]].flatMap(([x, z]) => [[x - 0.95, z], [x + 0.95, z]].map(([sx, sz]) => toWorld(frame, [sx, FLOOR, sz])));
  if (plan.type === 'convenience' || plan.type === 'liquor' || plan.type === 'bank') {
    // an ATM on the outside of the front wall
    structures.push(box(frame, [5.4, FLOOR + 0.9, 1.15], [0.8, 1.8, 0.5], '#244743'));
    slot.service.push({ id: 'atm', kind: 'atm', position: toWorld(frame, [5.4, FLOOR, 2.1]), yaw: yawWorld(frame), radius: 1.6, vehicle: false });
  }
  return { slot, structures, signs: [signFor(plan, frame)], decor };
}

function buildBank(plan, frame) {
  const structures = [];
  const back = -HALF + 0.3;
  const room = roomOf(frame, { counterX: -2.2, counterW: 4.4 });
  shell(frame, structures, { color: '#a9b5bf', windows: room.windows });
  const decor = dressLot(plan.id, 'bank', plan.color, frame, structures, room);
  // the vault door on the back wall and the ATM outside
  structures.push(box(frame, [4.6, FLOOR + 1.3, back + 0.3], [2.3, 2.6, 0.25], '#5a6068'));
  structures.push(box(frame, [4.6, FLOOR + 1.3, back + 0.12], [1.5, 1.5, 0.12], '#c9b46a', false));
  structures.push(box(frame, [5.4, FLOOR + 0.9, 1.15], [0.8, 1.8, 0.5], '#244743'));
  const slot = standardSlot(plan, frame, structures, { counterX: -2.2, staffX: -2.2, role: 'teller' });
  slot.service.push({ id: 'atm', kind: 'atm', position: toWorld(frame, [5.4, FLOOR, 2.1]), yaw: yawWorld(frame), radius: 1.6, vehicle: false });
  slot.service.push({ id: 'desk', kind: 'desk', position: toWorld(frame, [-2.2, FLOOR, -1.6]), yaw: yawWorld(frame), radius: 2.4, vehicle: false });
  slot.staff.push({ id: 'guard', role: 'guard', position: toWorld(frame, [2.6, FLOOR, -0.3]), yaw: yawWorld(frame) });
  slot.robbery.safe = toWorld(frame, [4.6, FLOOR + 1.2, back + 1.0]);
  slot.robbery.alarm = toWorld(frame, [-HALF + 0.8, FLOOR + 2.8, back + 0.4]);
  return { slot, structures, signs: [signFor(plan, frame)], decor };
}

function buildDriveThru(plan, frame) {
  const structures = [];
  const front = 1.8;
  const windowX = 3.6;
  const windows = [[-6.8, -4.1], [-1.1, 1.9], [windowX - 0.9, windowX + 0.9]];
  const room = { ...roomOf(frame, { front, doorX: -2.6, counterX: -2.6, counterW: 5.6, windows }), counterZ: -2.4 };
  shell(frame, structures, { front, color: '#d8b36a', doorX: -2.6, windows });
  const decor = dressLot(plan.id, 'fast-food', plan.color, frame, structures, room);
  // order post and menu board, outside in the lane
  structures.push(box(frame, [-3.8, FLOOR + 0.6, 3.5], [0.18, 1.2, 0.18], '#555b63'));
  structures.push(box(frame, [-3.8, FLOOR + 1.4, 3.5], [0.9, 0.9, 0.12], plan.color, false));
  const slot = standardSlot(plan, frame, structures, { front, doorX: -2.6, counterX: -2.6, staffX: -2.6 });
  slot.counters[0].position = toWorld(frame, [-2.6, FLOOR + 1.1, -2.4]);
  slot.counters[0].staff = toWorld(frame, [-2.6, FLOOR, -3.3]);
  slot.staff = [{ id: 'cashier', role: 'cashier', position: toWorld(frame, [-2.6, FLOOR, -3.3]), yaw: yawWorld(frame) },
    { id: 'cook', role: 'cook', position: toWorld(frame, [2.2, FLOOR, -4.6]), yaw: yawWorld(frame) }];
  slot.queue = [0, 1, 2].map(i => toWorld(frame, [-2.6, FLOOR, -1.2 + i * 0.95]));
  slot.robbery.anchor = toWorld(frame, [-2.6, FLOOR, -1.0]);
  slot.robbery.register = toWorld(frame, [-1.8, FLOOR + 1.15, -2.4]);
  slot.service.push({ id: 'order', kind: 'drive-thru', position: toWorld(frame, [-3.8, FLOOR, 5.2]), yaw: yawWorld(frame, Math.PI / 2), radius: 3.2, vehicle: true },
    { id: 'window', kind: 'window', position: toWorld(frame, [windowX, FLOOR, 5.2]), yaw: yawWorld(frame, Math.PI / 2), radius: 3.6, vehicle: true });
  return { slot, structures, signs: [signFor(plan, frame, -2.6, 1.93, 3.0, 4.2)], decor };
}

function buildGas(plan, frame) {
  const structures = [];
  const left = -frame.width / 2 + 0.3;
  const storeRight = left + 9.2;
  const front = 0.8;
  const doorX = (left + storeRight) / 2;
  const windows = [[left + 0.7, doorX - 1.7], [doorX + 1.7, storeRight - 2.2]];
  const room = { ...roomOf(frame, { x0: left, x1: storeRight, doorX, counterX: doorX, counterW: 4.4, windows }) };
  shell(frame, structures, { x0: left, x1: storeRight, front, color: '#d4cbb5', doorX, windows });
  const decor = dressLot(plan.id, 'fuel', plan.color, frame, structures, room);
  // canopy, four posts and two pump islands with two pumps each
  const canopyX = 5.6, canopyW = 16, canopyZ = 3.9, canopyD = 7.6;
  structures.push(box(frame, [canopyX, FLOOR + 4.9, canopyZ], [canopyW, 0.4, canopyD], plan.color, false));
  for (const x of [canopyX - canopyW / 2 + 0.6, canopyX + canopyW / 2 - 0.6]) for (const z of [canopyZ - 3.2, canopyZ + 3.2]) {
    structures.push(box(frame, [x, FLOOR + 2.4, z], [0.35, 4.8, 0.35], '#d9d9d6'));
  }
  const pumps = [];
  for (const [i, x] of [1.6, 3.6, 7.6, 9.6].entries()) {
    structures.push(box(frame, [x, FLOOR + 0.8, 3.4], [0.62, 1.6, 0.5], i % 2 ? '#bd3b32' : '#cf4a3b'));
    pumps.push({ id: `pump-${i + 1}`, kind: 'pump', position: toWorld(frame, [x, FLOOR, 3.4]), yaw: yawWorld(frame), radius: 4.2, vehicle: true,
      fuels: ['petrol_regular', 'petrol_premium', 'diesel'] });
  }
  for (const x of [2.6, 8.6]) structures.push(box(frame, [x, FLOOR + 0.12, 3.4], [2.9, 0.24, 1.0], '#8d8a84', false));
  const slot = standardSlot({ ...plan, id: plan.id }, frame, structures, { front, x0: left, x1: storeRight, doorX, counterX: doorX, staffX: doorX });
  slot.id = `${plan.id}:store`;
  slot.service = pumps;
  slot.service.push({ id: 'wash', kind: 'wash-bay', position: toWorld(frame, [frame.width / 2 - 3.0, FLOOR, -2.0]), yaw: yawWorld(frame, Math.PI / 2), radius: 3, vehicle: true });
  structures.push(box(frame, [frame.width / 2 - 2.9, FLOOR + 3.2, -2.0], [5.2, 0.3, 6.2], '#7f8c8f', false));
  structures.push(box(frame, [frame.width / 2 - 0.5, FLOOR + 1.6, -2.0], [0.3, 3.2, 6.2], '#7f8c8f'));
  structures.push(box(frame, [frame.width / 2 - 5.3, FLOOR + 1.6, -5.0], [0.3, 3.2, 0.3], '#7f8c8f'));
  slot.service.push({ id: 'atm', kind: 'atm', position: toWorld(frame, [storeRight - 1.2, FLOOR, 2.0]), yaw: yawWorld(frame), radius: 1.6, vehicle: false });
  structures.push(box(frame, [storeRight - 1.2, FLOOR + 0.9, 1.15], [0.8, 1.8, 0.5], '#244743'));
  return { slot, structures, signs: [signFor(plan, frame, doorX, 0.93, 3.0, 4.6),
    { ...signFor(plan, frame, canopyX, canopyZ + canopyD / 2 + 0.07, 4.9, 7.5), height: 0.8 }], decor };
}

const BUILDERS = { shop: buildShop, bank: buildBank, 'drive-thru': buildDriveThru, gas: buildGas };

/**
 * Reserve the plan's quadrants on a generated city: drop their buildings and add the shells as structures (collision + render).
 * Returns { lots: [{ plan, frame, slot, signs }], structures }. Idempotent per city (a second call returns the first result).
 */
export function reserveBusinessLots(city, plan = LOT_PLAN) {
  if (city.businessLots) return city.businessLots;
  const { pitch, roadWidth, sidewalk, chunkSize } = city.grid;
  const plot = (pitch - roadWidth - 2 * sidewalk) / 2;
  const lots = [];
  for (const entry of plan) {
    const block = city.blocks.find(b => b.row === entry.block[0] && b.column === entry.block[1]);
    if (!block || block.plaza) continue;
    const tileId = `${Math.floor(block.column / chunkSize)}:${Math.floor(block.row / chunkSize)}`;
    const tile = city.tiles?.get ? city.tiles.get(tileId) : city.tiles?.find?.(candidate => candidate.id === tileId); // a Map while expanding, an array once built
    if (!tile) continue; // the 6x6 core test map has no tiles; business lots exist on the streamed city only
    const frame = makeFrame(block, entry.quads, plot);
    for (const [ox, oz] of entry.quads) {
      const x = block.x + ox * plot / 2, z = block.z + oz * plot / 2;
      const index = block.buildings.findIndex(b => Math.hypot(b.x - x, b.z - z) < 1.5);
      if (index >= 0) block.buildings.splice(index, 1);
    }
    const built = BUILDERS[entry.archetype](entry, frame);
    built.slot.hours ??= null;
    lots.push({ plan: entry, frame, slot: built.slot, structures: built.structures, signs: built.signs, decor: built.decor, block });
    tile.structures.push(...built.structures);
  }
  city.businessLots = { lots, slots: lots.map(lot => lot.slot) };
  return city.businessLots;
}

export { HALF as LOT_HALF, FLOOR as LOT_FLOOR };
