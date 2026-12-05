// Archetype generators. Each returns a descriptor in lot space: metres, y = 0 at the lot's ground (a host adds its
// kerb height), the lot centred on the origin, +z facing the street. Pure and deterministic for a given `random`.
import { createShell, emptyDescriptor } from './grammar.js';
import { hoursFor } from './catalog.js';

const pick = (random, list) => list[Math.floor(random() * list.length)];
const PI = Math.PI;
const STUCCO = ['#e8d9c0', '#d9e4de', '#efd2c4', '#e4dcc2', '#cfdde6', '#f0e3cf'];
const TRIM = ['#2f6f7a', '#b7543f', '#3d5f8a', '#c9873d', '#4f7d5a', '#8a4f6d'];
const CONCRETE = '#a9a69d', ASPHALT = '#3a4044', PAINT = '#e8e2cf', GLASS_FRAME = '#3c464b';

function slot(id, building, type, name, extra) {
  return { schema: 'gamesystems.business-slot.v1', id: `${building}:${id}`, building, type, name, entrances: [], counters: [],
    service: [], queue: [], staff: [], customers: [], stock: [], seats: [], robbery: null, hours: hoursFor(type), lights: [], ...extra };
}

/** Storefront glazing in a wall opening: a framed pane per bay. */
function glaze(s, prefix, x0, x1, z, bottom, top, light, frames = 3) {
  const width = (x1 - x0) / frames;
  for (let i = 0; i < frames; i++) {
    const cx = x0 + width * (i + 0.5);
    s.pane(`${prefix}-${i}`, [cx, (bottom + top) / 2, z], [width - 0.08, top - bottom - 0.08, 0.05], { light, level: 0.45 });
    s.trim([x0 + width * i, (bottom + top) / 2, z], [0.08, top - bottom, 0.12], GLASS_FRAME);
  }
  s.trim([x1, (bottom + top) / 2, z], [0.08, top - bottom, 0.12], GLASS_FRAME);
}

/** Kerb ramps from the road (y = -kerb) up to the lot edge at `edge` on the +z side, for driveways. */
function driveways(s, xs, edge, kerb, width = 7) {
  for (const x of xs) s.ramp(x, width, edge, 0, edge + kerb * 9, -kerb, 0.12, CONCRETE, { driveway: true });
}

export function gasStation(id, { random, name, kerb = 0.16, edge = 18 }) {
  const d = emptyDescriptor(id, 'gas-station');
  const s = createShell(d);
  const brand = pick(random, TRIM), wall = pick(random, STUCCO);
  d.name = name; d.footprint = { width: 30, depth: 30 }; d.height = 6;
  const L = { sign: `${id}:sign`, canopy: `${id}:canopy`, store: `${id}:store` };
  s.light(L.sign, 'sign', { business: `${id}:store` });
  s.light(L.canopy, 'canopy');
  s.light(L.store, 'interior', { business: `${id}:store` });
  s.trim([0, 0.006, 0], [30, 0.012, 30], ASPHALT);
  driveways(s, [-8, 8], edge, kerb);
  // Store: x -13..3, z -14..-5, 4.2 m, front glazing and an automatic sliding door.
  const [x0, x1, zb, zf, h] = [-13, 3, -14, -5, 4.2];
  s.wall(x0, zf, x1, zf, 0, h, 0.25, wall, [
    { from: 1, to: 7, bottom: 0.55, top: 2.85 }, { from: 8.6, to: 11, bottom: 0, top: 2.6 }, { from: 12, to: 15, bottom: 0.55, top: 2.85 }]);
  glaze(s, `${id}:front-a`, x0 + 1, x0 + 7, zf, 0.55, 2.85, L.store, 4);
  glaze(s, `${id}:front-b`, x0 + 12, x0 + 15, zf, 0.55, 2.85, L.store, 2);
  s.wall(x0, zb, x1, zb, 0, h, 0.25, wall, [{ from: 13, to: 14.1, bottom: 0, top: 2.2 }]);
  s.wall(x0, zb, x0, zf, 0, h, 0.25, wall);
  s.wall(x1, zb, x1, zf, 0, h, 0.25, wall);
  s.slab(x0 - 0.15, x1 + 0.15, zb - 0.15, zf + 0.15, h + 0.3, 0.3, CONCRETE);
  for (const [a, b, c, e] of [[x0, zb, x1, zb], [x0, zf, x1, zf], [x0, zb, x0, zf], [x1, zb, x1, zf]]) s.rail(a, b, c, e, h + 0.3, 0.8, wall, 0.22);
  s.trim([(x0 + x1) / 2, h - 0.25, zf + 0.16], [x1 - x0 + 0.1, 0.5, 0.06], brand);
  s.sign(`${id}:name`, name, [-5, h + 0.75, zf + 0.2], [9, 1.05, 0.1], { light: L.sign, background: brand });
  s.door(`${id}:store-door`, { kind: 'slide', leaves: 2, at: [-3.2, 1.3, zf], size: [2.4, 2.6, 0.06], lock: 'hours',
    business: `${id}:store`, radius: 2.6, color: '#9fb4bb' });
  s.door(`${id}:staff-door`, { kind: 'hinge', at: [x0 + 13.55, 1.1, zb], size: [1.0, 2.2, 0.06], hinge: -1, lock: 'always', auto: false, color: '#5d6266' });
  // Interior.
  s.detail([-5, 0.012, -9.5], [15.6, 0.02, 8.6], '#d8d4c8');
  for (const x of [-10, -5, 0]) s.lit([x, h - 0.04, -9.5], [2.4, 0.05, 0.6], '#fff6e4', L.store);
  s.detail([0.9, 0.52, -8], [3.2, 1.04, 0.75], '#7a5a44', { solid: true });
  s.detail([0.9, 1.07, -8], [3.3, 0.06, 0.85], '#2f3638');
  s.detail([0.4, 1.25, -8.1], [0.45, 0.3, 0.35], '#20262a', { tag: 'register' });
  s.detail([0.9, 1.3, -9.75], [3.0, 1.8, 0.4], '#5a4b43', { solid: true });
  for (const [i, x] of [-9.5, -6.5].entries()) {
    s.detail([x, 0.8, -9.25], [0.9, 1.6, 4.5], '#d1cec4', { solid: true });
    for (const side of [-1, 1]) for (const y of [0.45, 0.9, 1.35]) {
      s.detail([x + side * 0.47, y, -9.25], [0.04, 0.3, 4.3], pick(random, ['#c0433b', '#3d77b0', '#e0b13f', '#4f9a5b', '#e07a37']), { tag: `stock-${i}` });
    }
  }
  s.detail([-7.7, 1.15, -13.45], [10.4, 2.3, 0.7], '#c9ccd0', { solid: true });
  s.lit([-7.7, 1.2, -13.08], [10, 1.9, 0.04], '#cfe8f6', L.store, { level: 0.8 });
  s.detail([-12, 0.5, -6.1], [1.2, 1.0, 0.7], '#6d4b3b', { solid: true, tag: 'coffee' });
  s.cell(`${id}:store`, [-5, h / 2, -9.5], [15.6, h, 8.6], [`${id}:store-door`]);
  // Canopy and pumps.
  s.box([0, 5.25, 5], [20, 0.5, 12], '#eeeeea');
  for (const [cx, cz, w, dd] of [[0, 11.05, 20.2, 0.12], [0, -1.05, 20.2, 0.12], [10.05, 5, 0.12, 12.2], [-10.05, 5, 0.12, 12.2]]) {
    s.trim([cx, 5.3, cz], [w, 0.95, dd], brand);
  }
  s.sign(`${id}:canopy-name`, name, [0, 5.3, 11.14], [7.5, 0.7, 0.06], { light: L.sign, background: brand });
  for (const x of [-9, 9]) for (const z of [0.5, 9.5]) s.box([x, 2.5, z], [0.5, 5, 0.5], '#d9d9d4');
  for (const x of [-5, 0, 5]) for (const z of [2.5, 7.5]) s.lit([x, 4.97, z], [1.6, 0.04, 1.0], '#fff8ea', L.canopy);
  let pump = 0;
  for (const x of [-4.5, 4.5]) {
    s.box([x, 0.09, 5], [1.3, 0.18, 6.4], CONCRETE);
    for (const z of [3.3, 6.7]) {
      s.box([x, 1.03, z], [0.75, 1.7, 0.55], '#e4e2dc');
      s.trim([x, 1.7, z], [0.78, 0.3, 0.58], brand);
      for (const side of [-1, 1]) s.lit([x + side * 0.385, 1.3, z], [0.02, 0.32, 0.3], '#bfe3c8', L.canopy, { level: 0.7 });
    }
    for (const z of [1.6, 8.4]) s.box([x, 0.6, z], [0.22, 0.85, 0.22], '#e0b13f');
    for (const side of [-1, 1]) {
      pump++;
      d.slots.push({ id: `${id}:pump-${pump}`, kind: 'service', at: [x + side * 2.15, 0, 5], yaw: 0 });
    }
  }
  // Price pylon, ice chest, air machine, dumpster and a roof ladder at the back.
  s.box([12.6, 3, 13.4], [0.45, 6, 0.45], '#5d6266');
  s.trim([12.6, 6.2, 13.4], [2.8, 2.4, 0.45], brand);
  s.sign(`${id}:pylon`, name, [12.6, 6.85, 13.64], [2.5, 0.75, 0.04], { light: L.sign, background: brand });
  s.sign(`${id}:pylon-fuel`, 'FUEL · 24 HRS', [12.6, 5.75, 13.64], [2.5, 0.9, 0.04], { light: L.sign, background: '#1f2a30', color: '#ffd27a' });
  s.box([-12.2, 0.55, -4.3], [1.6, 1.1, 0.8], '#e8eef2');
  s.sign(`${id}:ice`, 'ICE', [-12.2, 0.7, -3.88], [1.2, 0.45, 0.02], { background: '#2d6fa6', light: L.sign });
  s.box([4.2, 0.7, -4.4], [0.7, 1.4, 0.6], '#c0433b');
  s.box([8, 0.75, -13.2], [2.2, 1.5, 1.4], '#3e6b52');
  for (const x of [4.5, 7.5, 10.5, 13.5]) s.trim([x, 0.016, -9.5], [0.12, 0.012, 5], PAINT);
  s.ladder(`${id}:roof-ladder`, [-11, 0, zb - 0.35], [-11, h + 0.3, zb - 0.35], PI);
  for (const side of [-0.28, 0.28]) s.trim([-11 + side, (h + 1.2) / 2, zb - 0.2], [0.06, h + 1.2, 0.06], '#59606a');
  for (let y = 0.3; y < h + 1; y += 0.3) s.trim([-11, y, zb - 0.2], [0.56, 0.04, 0.04], '#59606a');
  // Business slots (B10 binds) and spawn points.
  s.business(slot('store', id, 'convenience', name, {
    interior: { center: [-5, h / 2, -9.5], size: [15.6, h, 8.6], yaw: 0 },
    entrances: [{ door: `${id}:store-door`, position: [-3.2, 0, -3.4], yaw: PI }],
    counters: [{ id: 'till', position: [0.9, 0, -7.05], yaw: PI, staff: [0.9, 0, -8.95] }],
    queue: [[0.9, 0, -7.05], [-0.4, 0, -6.6], [-1.7, 0, -6.4]],
    staff: [{ id: 'clerk', role: 'clerk', position: [0.9, 0, -8.95], yaw: 0 }],
    customers: [[-8, 0, -8.5], [-8, 0, -12.4], [-4.5, 0, -12.4], [-11.6, 0, -9.5]],
    stock: [{ id: 'aisle-1', kind: 'shelf', position: [-9.5, 0, -9.25], size: [0.9, 1.6, 4.5], yaw: 0 },
      { id: 'aisle-2', kind: 'shelf', position: [-6.5, 0, -9.25], size: [0.9, 1.6, 4.5], yaw: 0 },
      { id: 'fridges', kind: 'fridge', position: [-7.7, 0, -13.45], size: [10.4, 2.3, 0.7], yaw: 0 },
      { id: 'coffee', kind: 'display', position: [-12, 0, -6.1], size: [1.2, 1, 0.7], yaw: 0 }],
    robbery: { anchor: [0.9, 0, -7.05], register: [0.4, 1.25, -8.1], safe: [2.2, 0.4, -9.6], alarm: [2.6, 2.4, -13.8] },
    lights: [L.store, L.sign],
  }));
  s.business(slot('fuel', id, 'fuel', name, {
    interior: null,
    service: d.slots.filter(item => item.kind === 'service').map((item, i) => ({ id: `pump-${i + 1}`, kind: 'pump', position: item.at, yaw: 0, radius: 2.4, vehicle: true })),
    stock: [-4.5, 4.5].flatMap((x, i) => [3.3, 6.7].map((z, j) => ({ id: `pump-${i * 2 + j + 1}`, kind: 'pump', position: [x, 0, z], size: [0.75, 1.7, 0.55], yaw: 0 }))),
    lights: [L.canopy],
  }));
  s.spawn(`${id}:clerk`, 'staff', [0.9, 0, -8.95], 0, { business: `${id}:store` });
  s.spawn(`${id}:customer-1`, 'customer', [-8, 0, -12.4], PI / 2, { business: `${id}:store` });
  s.spawn(`${id}:customer-2`, 'customer', [2.4, 0, 3.3], -PI / 2, { business: `${id}:fuel` });
  return d;
}

export function motel(id, { random, name, kerb = 0.16, edge = 18 }) {
  const d = emptyDescriptor(id, 'motel');
  const s = createShell(d);
  const wall = pick(random, STUCCO), accent = pick(random, TRIM), doorColor = pick(random, TRIM);
  d.name = name; d.footprint = { width: 30, depth: 30 }; d.height = 6.4;
  const L = { sign: `${id}:sign`, office: `${id}:office`, walk: `${id}:walkway`, rooms: `${id}:rooms`, pool: `${id}:pool`, room: `${id}:room-1` };
  s.light(L.sign, 'sign', { business: `${id}:office` });
  s.light(L.office, 'interior', { business: `${id}:office` });
  s.light(L.walk, 'walkway');
  s.light(L.rooms, 'window');
  s.light(L.pool, 'pool');
  s.light(L.room, 'interior', { property: `${id}:room-1` });
  s.trim([0, 0.006, 0], [30, 0.012, 30], ASPHALT);
  driveways(s, [11.5], edge, kerb, 6.5);
  // Room wing: x -14..10, z -14..-6, two storeys of 3 m, six 4 m rooms per floor.
  const [x0, x1, zb, zf, storey] = [-14, 10, -14, -6, 3];
  s.wall(x0, zb, x1, zb, 0, storey * 2, 0.25, wall);
  s.wall(x0, zb, x0, zf, 0, storey * 2, 0.25, wall);
  s.wall(x1, zb, x1, zf, 0, storey * 2, 0.25, wall);
  for (let floor = 0; floor < 2; floor++) {
    const y = floor * storey;
    const openings = [];
    for (let room = 0; room < 6; room++) {
      const rx = x0 + room * 4;
      const enterable = floor === 0 && room === 0;
      if (enterable) openings.push({ from: room * 4 + 0.6, to: room * 4 + 1.6, bottom: 0, top: 2.15 });
      openings.push({ from: room * 4 + 2.2, to: room * 4 + 3.6, bottom: 0.95, top: 2.25 });
      const z = zf + 0.08;
      if (!enterable) s.trim([rx + 1.1, y + 1.07, z + 0.05], [0.95, 2.12, 0.06], doorColor);
      s.trim([rx + 1.1, y + 2.3, z + 0.06], [0.5, 0.18, 0.04], '#d8c58f');
      s.pane(`${id}:window-${floor}-${room}`, [rx + 2.9, y + 1.6, zf], [1.32, 1.22, 0.05],
        { light: enterable ? L.room : L.rooms, level: 0.5 + 0.5 * random() });
      s.lit([rx + 2, y + 2.75, zf + 0.12], [0.3, 0.12, 0.12], '#ffe2b0', L.walk);
    }
    s.wall(x0, zf, x1, zf, y, storey, 0.25, wall, openings);
  }
  s.slab(x0 - 0.2, x1 + 2.2, zb - 0.2, -4.2, storey + 0.25, 0.25, CONCRETE);
  s.slab(x0 - 0.3, x1 + 0.3, zb - 0.3, -3.9, storey * 2 + 0.3, 0.3, '#d9d2c3');
  s.trim([(x0 + x1) / 2, storey * 2 + 0.15, -3.85], [x1 - x0 + 0.6, 0.55, 0.12], accent);
  s.rail(x0 - 0.2, -4.25, x1 + 2.2, -4.25, storey + 0.25, 1.0, accent, 0.08);
  for (let x = x0; x <= x1 + 2; x += 4) s.box([x, storey / 2, -4.35], [0.25, storey, 0.25], '#e7e1d3');
  s.box([(x0 + x1) / 2 + 1, 0.075, -5.1], [x1 - x0 + 2, 0.15, 1.8], CONCRETE);
  s.stairs(11.2, 1.5, 1.2, 0, -4.2, storey + 0.25, CONCRETE, '#8f8b82');
  s.rail(12, 1.2, 12, -4.2, 0, storey + 1.2, accent, 0.06);
  // The enterable room: ground floor, x -14..-10.
  s.wall(-10, zb, -10, zf, 0, storey, 0.2, wall);
  s.slab(x0, -10, zb, zf, storey, 0.12, '#f3efe6');
  s.detail([-12, 0.012, -10], [3.8, 0.02, 7.8], '#6f5a62');
  s.wall(x0, -11.6, -10, -11.6, 0, 2.6, 0.12, '#efe8da', [{ from: 2.6, to: 3.5, bottom: 0, top: 2.1 }]);
  s.detail([-12.9, 0.3, -8.9], [1.9, 0.6, 2.1], '#e9e4dc', { solid: true, tag: 'bed' });
  s.detail([-12.9, 0.7, -9.85], [1.9, 0.7, 0.12], '#7b5a45');
  s.detail([-11.5, 0.3, -10.35], [0.5, 0.6, 0.45], '#7b5a45', { solid: true });
  s.detail([-10.4, 0.42, -8.4], [0.45, 0.85, 1.4], '#7b5a45', { solid: true });
  s.detail([-10.45, 1.2, -8.4], [0.12, 0.5, 0.8], '#1c2226', { tag: 'tv' });
  s.detail([-13.4, 0.45, -12.9], [0.8, 0.9, 0.55], '#e8eef0', { solid: true });
  s.detail([-11.1, 0.4, -13.3], [0.5, 0.8, 0.6], '#e8eef0', { solid: true });
  s.lit([-12, storey - 0.08, -8.5], [0.8, 0.05, 0.8], '#ffe9c8', L.room);
  s.door(`${id}:room-1-door`, { kind: 'hinge', at: [x0 + 1.1, 1.07, zf], size: [0.95, 2.12, 0.05], hinge: -1, lock: 'owner',
    property: `${id}:room-1`, radius: 1.8, color: doorColor });
  s.cell(`${id}:room-1`, [-12, storey / 2, -10], [3.8, storey, 7.8], [`${id}:room-1-door`]);
  s.sign(`${id}:room-1-number`, '1', [x0 + 1.1, 2.35, zf + 0.1], [0.4, 0.22, 0.02], { background: '#d8c58f', color: '#2a2a2a' });
  // Office: x -14..-7, z 4..11, glass front with a door.
  const [ox0, ox1, oz0, oz1, oh] = [-14, -7, 4, 11, 3.6];
  s.wall(ox0, oz1, ox1, oz1, 0, oh, 0.22, wall, [{ from: 0.8, to: 4.4, bottom: 0.6, top: 2.7 }, { from: 5, to: 6.3, bottom: 0, top: 2.3 }]);
  glaze(s, `${id}:office-front`, ox0 + 0.8, ox0 + 4.4, oz1, 0.6, 2.7, L.office, 3);
  s.wall(ox0, oz0, ox1, oz0, 0, oh, 0.22, wall);
  s.wall(ox0, oz0, ox0, oz1, 0, oh, 0.22, wall);
  s.wall(ox1, oz0, ox1, oz1, 0, oh, 0.22, wall, [{ from: 2, to: 5, bottom: 0.9, top: 2.5 }]);
  s.pane(`${id}:office-side`, [ox1, 1.7, oz0 + 3.5], [0.05, 1.5, 2.9], { light: L.office, level: 0.45 });
  s.slab(ox0 - 0.4, ox1 + 0.4, oz0 - 0.4, oz1 + 1.2, oh + 0.3, 0.3, '#d9d2c3');
  s.trim([(ox0 + ox1) / 2, oh + 0.15, oz1 + 1.25], [ox1 - ox0 + 0.8, 0.5, 0.1], accent);
  s.sign(`${id}:office-sign`, 'OFFICE', [(ox0 + ox1) / 2, oh + 0.75, oz1 + 0.6], [2.6, 0.6, 0.08], { light: L.sign, background: accent });
  s.door(`${id}:office-door`, { kind: 'hinge', at: [ox0 + 5.65, 1.15, oz1], size: [1.2, 2.3, 0.05], hinge: 1, lock: 'hours',
    business: `${id}:office`, radius: 2.2, color: '#8fb0ba' });
  s.detail([-10.5, 0.012, 7.5], [6.6, 0.02, 6.6], '#b9a68c');
  s.detail([-10.5, 0.55, 7], [3.4, 1.1, 0.7], '#6b4b3a', { solid: true });
  s.detail([-10.5, 1.13, 7], [3.5, 0.06, 0.8], '#2f3638');
  s.detail([-12.8, 0.45, 9.6], [1.6, 0.9, 0.7], '#4c6b78', { solid: true, tag: 'sofa' });
  s.detail([-10.5, 1.4, 4.4], [2.6, 1.5, 0.3], '#5a4b43', { tag: 'key-board' });
  s.lit([-10.5, oh - 0.04, 7.5], [1.6, 0.05, 0.6], '#fff1d8', L.office);
  s.cell(`${id}:office`, [-10.5, oh / 2, 7.5], [6.6, oh, 6.6], [`${id}:office-door`]);
  // Pool courtyard.
  s.trim([1.5, 0.03, 10.2], [12, 0.04, 7.6], '#d9d3c4');
  s.trim([1.5, 0.055, 10.2], [8.4, 0.03, 4.4], '#e9e6dd');
  s.lit([1.5, 0.07, 10.2], [7.8, 0.02, 3.8], '#5fb6c9', L.pool, { level: 0.75, water: true });
  for (const [cx, cz, w, dd] of [[1.5, 6.35, 12, 0.08], [1.5, 14.05, 12, 0.08], [-4.5, 10.2, 0.08, 7.8], [7.5, 10.2, 0.08, 7.8]]) {
    const gate = cz === 6.35;
    if (gate) { s.trim([-1.5, 0.55, cz], [6, 1.1, dd], '#ffffff'); s.trim([5.25, 0.55, cz], [4.5, 1.1, dd], '#ffffff'); }
    else s.trim([cx, 0.55, cz], [w, 1.1, dd], '#ffffff');
  }
  for (const x of [-2.5, -0.6]) s.detail([x, 0.25, 13], [0.7, 0.35, 1.9], '#ffffff', { tag: 'lounger' });
  s.detail([5.8, 1.2, 13], [0.08, 2.4, 0.08], '#ffffff');
  s.detail([5.8, 2.35, 13], [2.2, 0.12, 2.2], pick(random, TRIM));
  // Parking stalls in front of the rooms, and the tall pylon sign by the street.
  for (let x = x0; x <= x1; x += 4) s.trim([x, 0.016, -1.7], [0.12, 0.012, 5], PAINT);
  s.box([-5.6, 4, 14.2], [0.45, 8, 0.45], '#5d6266');
  s.trim([-5.6, 7.6, 14.2], [4.4, 2.4, 0.5], accent);
  s.sign(`${id}:pylon`, name, [-5.6, 8.1, 14.47], [4.1, 1.0, 0.04], { light: L.sign, background: accent, style: 'neon' });
  s.sign(`${id}:pylon-vacancy`, 'VACANCY', [-5.6, 6.95, 14.47], [2.6, 0.7, 0.04], { light: L.sign, background: '#1f2a30', color: '#ff7a8a', style: 'neon' });
  // Hooks.
  s.business(slot('office', id, 'motel-office', name, {
    interior: { center: [-10.5, oh / 2, 7.5], size: [6.6, oh, 6.6], yaw: 0 },
    entrances: [{ door: `${id}:office-door`, position: [-8.35, 0, 12.4], yaw: PI }],
    counters: [{ id: 'desk', position: [-10.5, 0, 7.9], yaw: PI, staff: [-10.5, 0, 6.1] }],
    queue: [[-10.5, 0, 7.9], [-10.5, 0, 9.0]],
    staff: [{ id: 'desk-clerk', role: 'clerk', position: [-10.5, 0, 6.1], yaw: 0 }],
    seats: [{ id: 'sofa', position: [-12.8, 0, 9.6], yaw: PI }],
    robbery: { anchor: [-10.5, 0, 7.9], register: [-10.9, 1.2, 7], safe: null, alarm: [-13.7, 2.2, 4.3] },
    lights: [L.office, L.sign],
  }));
  d.properties.push({ id: `${id}:room-1`, kind: 'rent', label: `${name}, room 1`, rentPerDay: 120, safehouse: true,
    bed: [-12.9, 0, -8.9], door: `${id}:room-1-door`, garage: `${id}:room-1`, cell: `${id}:room-1` });
  d.garages.push({ id: `${id}:room-1`, kind: 'lot', label: `${name}, room 1 parking`, property: `${id}:room-1`,
    slots: [{ id: 'stall-1', kind: 'car', at: [-12, 0, -1.7], yaw: PI }], tiers: [{ slots: 1, price: 0 }], entry: [-12, 0, 2.5] });
  s.spawn(`${id}:desk-clerk`, 'staff', [-10.5, 0, 6.1], 0, { business: `${id}:office` });
  for (let room = 1; room < 6; room += 2) s.spawn(`${id}:resident-${room}`, 'resident', [x0 + room * 4 + 1.1, 0, -4.8], 0);
  s.spawn(`${id}:guest-upper`, 'resident', [x0 + 9.1, storey + 0.25, -5.1], 0);
  return d;
}

export function parkingGarage(id, { random, name, kerb = 0.16, edge = 18 }) {
  const d = emptyDescriptor(id, 'parking-garage');
  const s = createShell(d);
  const accent = pick(random, ['#2f5f8a', '#2f7a6b', '#7a3d5f']);
  d.name = name; d.footprint = { width: 30, depth: 30 }; d.height = 10.6;
  const L = { deck: `${id}:decks`, sign: `${id}:sign` };
  s.light(L.deck, 'canopy');
  s.light(L.sign, 'sign', { business: `${id}:parking` });
  const levels = [0, 3.2, 6.4, 9.6];
  const [rampW, rampX, rz0, rz1] = [5.6, 12.1, -7, 9];
  s.trim([0, 0.006, 0], [30, 0.012, 30], '#4a5054');
  driveways(s, [12.1, 0], edge, kerb, 6);
  const wells = [null, { x0: 9.3, x1: 14.9, z0: rz0, z1: rz1 }, { x0: -14.9, x1: -9.3, z0: rz0, z1: rz1 }, { x0: 9.3, x1: 14.9, z0: rz0, z1: rz1 }];
  for (let i = 1; i < levels.length; i++) {
    const y = levels[i];
    s.slab(-15, 15, -15, 15, y, 0.3, '#b9b6ad', [wells[i]]);
    // Parapets with the ramp wells left open on the inside edge only.
    s.rail(-15, -15, 15, -15, y, 1.05, CONCRETE, 0.2);
    s.rail(-15, 15, 15, 15, y, 1.05, CONCRETE, 0.2);
    s.rail(-15, -15, -15, 15, y, 1.05, CONCRETE, 0.2);
    s.rail(15, -15, 15, 15, y, 1.05, CONCRETE, 0.2);
    // Stall lines either side of the centre aisle and the level marker on a column.
    for (const side of [-1, 1]) for (let z = rz0; z <= rz1 + 0.01; z += 2.6) s.trim([side * 6, y + 0.006, z], [6, 0.012, 0.1], PAINT);
    s.sign(`${id}:level-${i}`, i === 3 ? 'ROOF' : `LEVEL ${i}`, [-9, y + 1.9, -15 + 0.36], [1.6, 0.5, 0.02], { background: accent });
    if (i < 3) for (const z of [-11, -3, 5, 12]) s.lit([0, levels[i + 1] - 0.33, z], [0.25, 0.05, 2.4], '#e8f2ff', L.deck);
  }
  for (const side of [-1, 1]) for (let z = rz0; z <= rz1 + 0.01; z += 2.6) s.trim([side * 6, 0.016, z], [6, 0.012, 0.1], PAINT);
  for (const z of [-11, -3, 5, 12]) s.lit([0, 3.2 - 0.33, z], [0.25, 0.05, 2.4], '#e8f2ff', L.deck);
  // Ramps: up the east band northbound, the west band southbound, the east band again to the roof.
  s.ramp(rampX, rampW, rz1, levels[0], rz0, levels[1], 0.3, '#a9a59b');
  s.ramp(-rampX, rampW, rz0, levels[1], rz1, levels[2], 0.3, '#a9a59b');
  s.ramp(rampX, rampW, rz1, levels[2], rz0, levels[3], 0.3, '#a9a59b');
  for (const [x, yA, yB, z0, z1] of [[9.15, 0, 3.2, rz1, rz0], [-9.15, 3.2, 6.4, rz0, rz1], [9.15, 6.4, 9.6, rz1, rz0]]) {
    s.ramp(x, 0.2, z0, yA + 0.9, z1, yB + 0.9, 0.9, CONCRETE, { kerbWall: true });
  }
  // Columns between levels (not in the ramp lanes).
  for (let i = 0; i < 3; i++) {
    const y = levels[i], h = levels[i + 1] - levels[i] - 0.3;
    for (const x of [-14.7, -9, 9, 14.7]) for (const z of [-14.7, -7, 1, 9, 14.7]) {
      if (Math.abs(x) > 14 && z > -7.5 && z < 9.5) continue;
      s.box([x, y + h / 2, z], [0.5, h, 0.5], '#c5c1b6');
    }
  }
  // Ground floor: a low wall with the entry open in the east band and the centre aisle; a pay booth; facade fins.
  s.rail(-15, -15, 15, -15, 0, 0.9, CONCRETE, 0.2);
  s.rail(-15, -15, -15, 15, 0, 0.9, CONCRETE, 0.2);
  s.rail(15, -15, 15, 15, 0, 0.9, CONCRETE, 0.2);
  s.rail(-15, 15, -3.2, 15, 0, 0.9, CONCRETE, 0.2);
  s.rail(3.2, 15, 9.2, 15, 0, 0.9, CONCRETE, 0.2);
  s.box([6.2, 1.2, 13.6], [1.6, 2.4, 1.6], '#e4e0d4');
  s.pane(`${id}:booth`, [6.2, 1.5, 14.42], [1.3, 0.9, 0.04], { light: L.deck, level: 0.5 });
  s.trim([12.1, 2.7, 14.6], [5.8, 0.25, 0.25], '#e0b13f', { tag: 'clearance-bar' });
  s.sign(`${id}:clearance`, 'CLEARANCE 2.6 M', [12.1, 2.95, 14.75], [3, 0.3, 0.02], { background: '#e0b13f', color: '#1d1d1d' });
  for (let x = -14.25; x < 9; x += 1.5) {
    if (Math.abs(x) < 3.4) continue;
    s.trim([x, 5.3, 15.18], [0.16, 10.6, 0.16], accent);
  }
  s.trim([0, 10.75, 15.2], [30.4, 0.35, 0.3], accent);
  s.sign(`${id}:name`, name, [-7.5, 8.4, 15.32], [7.5, 1.1, 0.04], { light: L.sign, background: accent });
  s.trim([-12.5, 6.4, 15.3], [2.4, 2.4, 0.2], '#2f5f8a');
  s.sign(`${id}:p`, 'P', [-12.5, 6.4, 15.42], [2.1, 2.1, 0.02], { light: L.sign, background: '#2f5f8a', style: 'glyph' });
  for (const [x, z] of [[-8, -13], [8, -13], [-8, 13], [8, 13]]) {
    s.box([x, levels[3] + 2.5, z], [0.18, 5, 0.18], '#5d6266');
    s.lit([x, levels[3] + 5.05, z], [0.7, 0.12, 0.35], '#fff1d8', L.deck);
  }
  // Hooks: parking slots per level for parked cars, cells per level, the attendant.
  const stalls = [];
  for (let i = 0; i < levels.length; i++) for (const side of [-1, 1]) for (let z = rz0 + 1.3; z < rz1; z += 2.6) {
    stalls.push(s.slot(`${id}:stall-${i}-${side < 0 ? 'w' : 'e'}-${Math.round(z * 10)}`, 'car', [side * 6, levels[i], z], side < 0 ? -PI / 2 : PI / 2, { level: i }));
  }
  for (let i = 0; i < levels.length; i++) s.cell(`${id}:level-${i}`, [0, levels[i] + 1.4, 0], [30, 2.8, 30], []);
  s.business(slot('parking', id, 'parking', name, {
    interior: { center: [0, 4.8, 0], size: [30, 9.6, 30], yaw: 0 },
    entrances: [{ door: null, position: [12.1, 0, 16.5], yaw: PI }],
    service: [{ id: 'booth', kind: 'window', position: [7.3, 0, 14.6], yaw: 0, radius: 2, vehicle: true }],
    staff: [{ id: 'attendant', role: 'attendant', position: [6.2, 0, 13.6], yaw: 0 }],
    stock: [], lights: [L.sign, L.deck],
  }));
  s.spawn(`${id}:attendant`, 'staff', [6.2, 0, 13.6], 0, { business: `${id}:parking` });
  d.parking = stalls.map(item => item.id);
  return d;
}

/** A row of lock-up units, each its own garage of `slotsPerUnit` cars behind a roller door. */
export function lockupGarage(id, { random, name, units = 2, slotsPerUnit = 2, price = 12000 }) {
  const d = emptyDescriptor(id, 'lockup-garage');
  const s = createShell(d);
  const wall = pick(random, ['#b7ad9c', '#a6aab0', '#c2b59b']), doorColor = pick(random, ['#6f7b84', '#8a6a4f', '#5c7363']);
  const unitW = 6.75, depth = 7.5, h = 3.2, zf = 3, zb = zf - depth;
  const width = unitW * units, xStart = -width / 2;
  d.name = name; d.footprint = { width, depth: 9 }; d.height = h + 0.3;
  s.trim([0, 0.006, 0], [width + 0.6, 0.012, 9.2], '#4a5054');
  s.wall(xStart, zb, xStart + width, zb, 0, h, 0.25, wall);
  s.wall(xStart, zb, xStart, zf, 0, h, 0.25, wall);
  s.wall(xStart + width, zb, xStart + width, zf, 0, h, 0.25, wall);
  const openings = [];
  for (let u = 0; u < units; u++) {
    const ux = xStart + u * unitW, cx = ux + unitW / 2, unit = `${id}:unit-${u + 1}`;
    openings.push({ from: u * unitW + 0.7, to: u * unitW + unitW - 0.7, bottom: 0, top: 2.55 });
    if (u > 0) s.wall(ux, zb, ux, zf, 0, h, 0.2, wall);
    s.light(unit, 'interior', { property: unit });
    s.lit([cx, h - 0.05, zb + depth / 2], [2.6, 0.05, 0.3], '#f3f7ff', unit);
    s.detail([cx, 0.012, zb + depth / 2], [unitW - 0.4, 0.02, depth - 0.3], '#7c7f80');
    s.detail([ux + 0.45, 1.0, zb + 2.5], [0.5, 2.0, 3.6], '#6b6f72', { solid: true, tag: 'shelving' });
    for (const y of [0.5, 1.1, 1.7]) s.detail([ux + 0.45, y, zb + 2.5], [0.55, 0.05, 3.6], '#9a9da0');
    s.detail([ux + unitW - 1.0, 0.45, zb + 0.6], [1.6, 0.9, 0.7], '#7a5a44', { solid: true, tag: 'workbench' });
    s.door(`${unit}-door`, { kind: 'roller', at: [cx, 1.275, zf], size: [unitW - 1.4, 2.55, 0.08], lock: 'owner', property: unit,
      radius: 7, vehicle: true, color: doorColor });
    s.sign(`${unit}-number`, String(u + 1), [cx, 2.85, zf + 0.15], [0.7, 0.4, 0.02], { background: '#e8e2cf', color: '#2a2a2a' });
    s.cell(unit, [cx, h / 2, zb + depth / 2], [unitW - 0.3, h, depth - 0.3], [`${unit}-door`]);
    const slots = [];
    for (let k = 0; k < slotsPerUnit; k++) {
      const sx = cx + (k - (slotsPerUnit - 1) / 2) * (unitW - 0.6) / slotsPerUnit;
      slots.push({ id: `bay-${k + 1}`, kind: 'car', at: [sx, 0, zb + depth / 2 + 0.3], yaw: 0 }); // nose to the door: get in, drive out
    }
    d.garages.push({ id: unit, kind: 'lockup', label: `${name}, unit ${u + 1}`, slots, tiers: [{ slots: slotsPerUnit, price }],
      door: `${unit}-door`, entry: [cx, 0, zf + 2], cell: unit });
  }
  s.wall(xStart, zf, xStart + width, zf, 0, h, 0.25, wall, openings);
  s.slab(xStart - 0.3, xStart + width + 0.3, zb - 0.3, zf + 0.5, h + 0.3, 0.3, '#8d9196');
  s.trim([0, h + 0.15, zf + 0.52], [width + 0.6, 0.35, 0.06], pick(random, TRIM));
  s.sign(`${id}:name`, name, [0, h + 0.75, zf + 0.25], [Math.min(6, width - 1), 0.6, 0.04], { background: '#2f3d44' });
  return d;
}

/** A large display garage: one roller door, slots along both walls, capacity tiers opening more of them. */
export function garageWarehouse(id, { random, name, tiers = [{ slots: 4, price: 45000 }, { slots: 8, price: 30000 }] }) {
  const d = emptyDescriptor(id, 'garage-warehouse');
  const s = createShell(d);
  const cladding = pick(random, ['#7f8b8f', '#8f8676', '#6f7f74']), accent = pick(random, TRIM);
  const [x0, x1, zb, zf, h] = [-8, 8, -7.5, 6, 6];
  d.name = name; d.footprint = { width: 16, depth: 15 }; d.height = h;
  const L = `${id}:hall`;
  s.light(L, 'interior', { property: id });
  s.trim([0, 0.006, 0], [16.6, 0.012, 15.4], '#4a5054');
  s.wall(x0, zf, x1, zf, 0, h, 0.3, cladding, [{ from: 5.3, to: 10.7, bottom: 0, top: 4.2 }]);
  s.wall(x0, zb, x1, zb, 0, h, 0.3, cladding);
  s.wall(x0, zb, x0, zf, 0, h, 0.3, cladding, [{ from: 2, to: 11, bottom: 4.3, top: 5.3 }]);
  s.wall(x1, zb, x1, zf, 0, h, 0.3, cladding, [{ from: 2, to: 11, bottom: 4.3, top: 5.3 }]);
  for (const x of [x0, x1]) s.pane(`${id}:clerestory-${x < 0 ? 'w' : 'e'}`, [x, 4.8, (zb + zf) / 2], [0.05, 0.92, 8.9], { light: L, level: 0.6 });
  s.slab(x0 - 0.3, x1 + 0.3, zb - 0.3, zf + 0.3, h + 0.3, 0.3, '#5f666b');
  for (let x = x0 + 0.4; x < x1; x += 0.8) if (Math.abs(x) > 2.9) s.trim([x, h / 2, zf + 0.17], [0.08, h, 0.06], '#6c777b');
  s.trim([0, 4.55, zf + 0.2], [6.2, 0.6, 0.1], accent);
  s.sign(`${id}:name`, name, [0, 5.3, zf + 0.22], [6, 0.7, 0.04], { background: accent, light: L });
  s.door(`${id}:door`, { kind: 'roller', at: [0, 2.1, zf], size: [5.4, 4.2, 0.1], lock: 'owner', property: id, radius: 8, vehicle: true, color: '#9aa3a7' });
  s.detail([0, 0.012, (zb + zf) / 2], [15.4, 0.02, 13.2], '#5b6266');
  const order = [];
  for (let k = 0; k < 4; k++) for (const side of [-1, 1]) {
    const z = -6.05 + k * 2.75;
    const at = [side * 5.15, 0, z];
    order.push({ id: `bay-${side < 0 ? 'w' : 'e'}${k + 1}`, kind: 'car', at, yaw: side < 0 ? -PI / 2 : PI / 2 });
    s.detail([side * 5.15, 0.024, z], [5.2, 0.012, 2.5], '#6a7276');
    s.detail([side * 2.6, 0.03, z], [0.08, 0.012, 2.5], '#e0b13f');
  }
  for (const z of [-5, -1, 3]) s.lit([0, h - 0.06, z], [6, 0.06, 0.25], '#f3f7ff', L);
  s.detail([6.6, 1.1, -6.9], [2.2, 2.2, 0.8], '#3a4044', { solid: true, tag: 'tool-wall' });
  s.cell(id, [0, h / 2, (zb + zf) / 2], [15.4, h, 13.2], [`${id}:door`]);
  d.garages.push({ id, kind: 'warehouse', label: name, slots: order, tiers, door: `${id}:door`, entry: [0, 0, zf + 2.5], cell: id });
  return d;
}

/** A two-storey safehouse flat over a two-car garage. */
export function safehouseGarage(id, { random, name, label = name }) {
  const d = emptyDescriptor(id, 'safehouse-garage');
  const s = createShell(d);
  const wall = pick(random, STUCCO), accent = pick(random, TRIM);
  const [x0, x1, zb, zf, storey] = [-6.8, 6.8, -6.5, 6.5, 3.2];
  d.name = name; d.footprint = { width: 14, depth: 14 }; d.height = storey * 2 + 0.6;
  const L = { garage: `${id}:garage`, flat: `${id}:flat` };
  s.light(L.garage, 'interior', { property: id });
  s.light(L.flat, 'window');
  s.wall(x0, zf, x1, zf, 0, storey, 0.25, wall, [{ from: 0.7, to: 6.1, bottom: 0, top: 2.5 }, { from: 8.2, to: 9.2, bottom: 0, top: 2.15 },
    { from: 10.2, to: 12.6, bottom: 0.9, top: 2.3 }]);
  s.pane(`${id}:hall-window`, [x0 + 11.4, 1.6, zf], [2.3, 1.3, 0.05], { light: L.flat, level: 0.6 });
  s.trim([x0 + 8.7, 1.07, zf + 0.08], [0.95, 2.12, 0.06], accent);
  s.sign(`${id}:plaque`, label.toUpperCase(), [x0 + 8.7, 2.5, zf + 0.15], [1.4, 0.3, 0.02], { background: accent });
  s.wall(x0, zb, x1, zb, 0, storey * 2, 0.25, wall);
  s.wall(x0, zb, x0, zf, 0, storey * 2, 0.25, wall);
  s.wall(x1, zb, x1, zf, 0, storey * 2, 0.25, wall, [{ from: 4, to: 6, bottom: storey + 0.9, top: storey + 2.3 }]);
  s.pane(`${id}:side-window`, [x1, storey + 1.6, zb + 5], [0.05, 1.3, 1.9], { light: L.flat, level: 0.7 });
  s.wall(-0.2, zb, -0.2, zf, 0, storey, 0.2, wall);
  s.slab(x0, x1, zb, zf, storey, 0.25, '#e9e3d6');
  const upper = [];
  for (let i = 0; i < 4; i++) upper.push({ from: 0.9 + i * 3.25, to: 2.6 + i * 3.25, bottom: 0.9, top: 2.4 });
  s.wall(x0, zf, x1, zf, storey, storey, 0.25, wall, upper);
  for (let i = 0; i < 4; i++) s.pane(`${id}:upper-${i}`, [x0 + 1.75 + i * 3.25, storey + 1.65, zf], [1.62, 1.42, 0.05], { light: L.flat, level: 0.4 + 0.6 * random() });
  s.slab(x0 - 0.3, x1 + 0.3, zb - 0.3, zf + 1.6, storey * 2 + 0.3, 0.3, '#d6cfc0');
  s.rail(x0 - 0.3, zf + 1.6, x1 + 0.3, zf + 1.6, storey * 2 + 0.3, 0.9, wall, 0.18);
  s.box([0, storey + 0.06, zf + 0.75], [x1 - x0, 0.12, 1.5], '#d6cfc0');
  s.rail(x0, zf + 1.5, x1, zf + 1.5, storey + 0.12, 1.0, accent, 0.06);
  s.trim([(x0 - 0.2) / 2 + 0.05, 2.75, zf + 0.15], [6.4, 0.3, 0.06], accent);
  s.door(`${id}:garage-door`, { kind: 'roller', at: [x0 + 3.4, 1.25, zf], size: [5.4, 2.5, 0.08], lock: 'owner', property: id, radius: 7,
    vehicle: true, color: '#e4e1d8' });
  s.detail([x0 + 3.3, 0.012, 0], [6.5, 0.02, 12.6], '#8a8d8e');
  s.detail([x0 + 0.45, 1, -3.5], [0.5, 2, 4], '#6b6f72', { solid: true, tag: 'shelving' });
  s.lit([x0 + 3.3, storey - 0.06, 0], [2.4, 0.05, 0.3], '#f3f7ff', L.garage);
  s.cell(`${id}:garage`, [x0 + 3.3, storey / 2, 0], [6.5, storey, 12.6], [`${id}:garage-door`]);
  // Stored cars stand nose to the door (yaw 0 faces the street), so a retrieved car drives straight out.
  d.garages.push({ id, kind: 'safehouse', label, slots: [
    { id: 'bay-1', kind: 'car', at: [x0 + 1.85, 0, 1.6], yaw: 0 }, { id: 'bay-2', kind: 'car', at: [x0 + 4.9, 0, 1.6], yaw: 0 }],
  tiers: [{ slots: 2, price: 0 }], owned: true, door: `${id}:garage-door`, entry: [x0 + 3.4, 0, zf + 3], cell: `${id}:garage` });
  return d;
}

export const GENERATORS = Object.freeze({
  'gas-station': gasStation, motel, 'parking-garage': parkingGarage, 'lockup-garage': lockupGarage,
  'garage-warehouse': garageWarehouse, 'safehouse-garage': safehouseGarage,
});

export function generate(archetype, id, options) {
  const make = GENERATORS[archetype];
  if (!make) throw new RangeError(`No generator for archetype ${archetype}`);
  return make(id, options);
}
