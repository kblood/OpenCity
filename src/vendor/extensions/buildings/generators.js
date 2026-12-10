// Archetype generators. Each returns a descriptor in lot space: metres, y = 0 at the lot's ground (a host adds its
// kerb height), the lot centred on the origin, +z facing the street. Pure and deterministic for a given `random`.
//
// Detail flags a host reads: `cover: true` marks a floor or wall lining under a roof. A host keeps those drawn past the
// detail radius (they are what makes an opening read as a room) and lights them as indoors, so a floor under a slab
// does not take full sun on a tier without shadow maps.
import { createShell, emptyDescriptor } from './grammar.js';
import {
  ASPHALT, CONCRETE, COOL, DARK_METAL, GLASS_FRAME, LENS, METAL, MOTEL_TRIM, NAVY, OFF_WHITE, PAINT, PI, PLAQUE, ROOM_DARK, STOCK, STUCCO,
  TRIM, breezeScreen, driveways, faceFrame, glaze, hollowWindow, paved, pick, register, rollerFrame, slot, wallPack,
} from './parts.js';
import { storefrontRow } from './storefronts.js';

export function gasStation(id, { random, name, kerb = 0.16, edge = 18 }) {
  const d = emptyDescriptor(id, 'gas-station');
  const s = createShell(d);
  const brand = pick(random, TRIM), wall = pick(random, STUCCO);
  d.name = name; d.footprint = { width: 30, depth: 30 }; d.height = 10;
  const L = { sign: `${id}:sign`, canopy: `${id}:canopy`, store: `${id}:store` };
  s.light(L.sign, 'sign', { business: `${id}:store` });
  s.light(L.canopy, 'canopy');
  s.light(L.store, 'interior', { business: `${id}:store` });
  paved(s, [0, 0.006, 0], [30, 0.012, 30], ASPHALT);
  driveways(s, [-8, 8], edge, kerb);
  // Store: x -13..3, z -14..-5, 4.2 m, front glazing and automatic glass sliding doors.
  const [x0, x1, zb, zf, h] = [-13, 3, -14, -5, 4.2];
  s.wall(x0, zf, x1, zf, 0, h, 0.25, wall, [
    { from: 1, to: 7, bottom: 0.55, top: 2.85 }, { from: 8.6, to: 11, bottom: 0, top: 2.6 }, { from: 12, to: 15, bottom: 0.55, top: 2.85 }]);
  glaze(s, `${id}:front-a`, x0 + 1, x0 + 7, zf, 0.55, 2.85, L.store, 4, 0.15);
  glaze(s, `${id}:front-b`, x0 + 12, x0 + 15, zf, 0.55, 2.85, L.store, 2, 0.15);
  s.wall(x0, zb, x1, zb, 0, h, 0.25, wall, [{ from: 13, to: 14.1, bottom: 0, top: 2.2 }]);
  s.wall(x0, zb, x0, zf, 0, h, 0.25, wall);
  s.wall(x1, zb, x1, zf, 0, h, 0.25, wall);
  s.slab(x0 - 0.15, x1 + 0.15, zb - 0.15, zf + 0.15, h + 0.3, 0.3, CONCRETE);
  for (const [a, b, c, e] of [[x0, zb, x1, zb], [x0, zf, x1, zf], [x0, zb, x0, zf], [x1, zb, x1, zf]]) s.rail(a, b, c, e, h + 0.3, 0.8, wall, 0.22);
  // The box sign sits on the fascia band under the canopy line, so it reads from the road between the canopy columns.
  s.trim([(x0 + x1) / 2, 3.6, zf + 0.16], [x1 - x0 + 0.1, 1.2, 0.06], brand);
  s.sign(`${id}:name`, name, [-4.2, 3.6, zf + 0.21], [7.6, 0.9, 0.06], { light: L.sign, background: NAVY, color: '#f3ead6' });
  s.door(`${id}:store-door`, { kind: 'slide', leaves: 2, at: [-3.2, 1.3, zf], size: [2.4, 2.6, 0.06], lock: 'hours',
    business: `${id}:store`, radius: 2.6, color: '#9fc0cc', glass: true });
  for (const side of [-1, 1]) s.trim([-3.2 + side * 1.24, 1.3, zf + 0.1], [0.08, 2.6, 0.1], GLASS_FRAME);
  s.trim([-3.2, 2.64, zf + 0.1], [2.56, 0.1, 0.1], GLASS_FRAME);
  s.door(`${id}:staff-door`, { kind: 'hinge', at: [x0 + 13.55, 1.1, zb], size: [1.0, 2.2, 0.06], hinge: -1, lock: 'always', auto: false, color: '#5d6266' });
  // Interior: aisles of mixed stock, a till under a lit menu board, a lit fridge wall with door mullions.
  s.detail([-5, 0.012, -9.5], [15.6, 0.02, 8.6], '#d8d4c8', { cover: true });
  for (const x of [-10, -5, 0]) {
    s.lit([x, h - 0.04, -9.5], [2.4, 0.05, 0.6], '#fff6e4', L.store);
    s.pool([x, 0.035, -9.5], 3.2, '#fff1da', L.store, { level: 0.32 });
  }
  s.detail([0.9, 0.52, -8], [3.2, 1.04, 0.75], '#7a5a44', { solid: true });
  s.detail([0.9, 1.07, -8], [3.3, 0.06, 0.85], '#2f3638');
  register(s, [0.4, 1.25, -8.1], [0.45, 0.3, 0.35]);
  s.detail([0.4, 1.52, -8.22], [0.42, 0.28, 0.04], '#14191c');
  s.detail([1.6, 1.16, -7.9], [0.22, 0.12, 0.3], '#3d4549');
  s.detail([0.9, 1.3, -9.75], [3.0, 1.8, 0.4], '#5a4b43', { solid: true });
  for (let row = 0; row < 3; row++) for (let k = 0; k < 6; k++) {
    s.detail([-0.4 + k * 0.52, 0.75 + row * 0.5, -9.53], [0.42, 0.3, 0.05], pick(random, STOCK));
  }
  s.lit([0.9, 2.5, -9.7], [2.6, 0.6, 0.06], '#f4e2b8', L.store, { level: 0.7 });
  for (const [i, x] of [-9.5, -6.5].entries()) {
    s.detail([x, 0.8, -9.25], [0.9, 1.6, 4.5], '#d1cec4', { solid: true });
    for (const side of [-1, 1]) for (const y of [0.45, 0.9, 1.35]) {
      s.detail([x + side * 0.46, y - 0.16, -9.25], [0.06, 0.03, 4.4], '#eeebe3');
      for (let k = 0; k < 6; k++) {
        const tall = 0.2 + random() * 0.08;
        s.detail([x + side * 0.47, y - 0.14 + tall / 2, -11.4 + k * 0.72], [0.05, tall, 0.6], pick(random, STOCK), { tag: `stock-${i}` });
      }
    }
  }
  s.detail([-7.7, 1.15, -13.45], [10.4, 2.3, 0.7], '#c9ccd0', { solid: true });
  s.lit([-7.7, 1.2, -13.08], [10, 1.9, 0.04], '#cfe8f6', L.store, { level: 0.8 });
  for (let k = 0; k <= 8; k++) s.detail([-12.7 + k * 1.25, 1.2, -13.05], [0.06, 1.95, 0.04], '#8d969b');
  s.detail([-12, 0.5, -6.1], [1.2, 1.0, 0.7], '#6d4b3b', { solid: true, tag: 'coffee' });
  // The left glazing shows stock: a low display under the sills and stocked end caps on the aisles facing the street.
  s.detail([-8.9, 0.45, -5.45], [4.2, 0.9, 0.4], '#d1cec4', { solid: true });
  for (let k = 0; k < 7; k++) s.detail([-10.7 + k * 0.6, 1.04, -5.45], [0.42, 0.18 + 0.1 * random(), 0.3], pick(random, STOCK));
  for (const x of [-9.5, -6.5]) for (let row = 0; row < 3; row++) for (const dx of [-0.22, 0.22]) {
    s.detail([x + dx, 0.32 + row * 0.45, -6.98], [0.36, 0.3, 0.05], pick(random, STOCK));
  }
  s.cell(`${id}:store`, [-5, h / 2, -9.5], [15.6, h, 8.6], [`${id}:store-door`], { light: L.store });
  // Canopy on slim columns, its fascia band carrying the name, and pumps.
  s.box([0, 5.25, 5], [20, 0.5, 12], '#eeeeea');
  // Its underside: a light lining lit as a soffit (a host lights covered parts as indoors, so it is not tinted by the
  // ground), with a halo round each light panel at night.
  s.detail([0, 4.99, 5], [19.9, 0.02, 11.9], '#e2dfd6', { cover: true });
  // Fascia: a brand band under a white capping band (unlit, so it stays a painted panel at night rather than a glowing
  // slab), and a lit edge strip along the soffit, so the canopy's outline reads against a night sky. The roof behind the
  // capping is a grey membrane.
  for (const [cx, cz, w, dd] of [[0, 11.05, 20.2, 0.12], [0, -1.05, 20.2, 0.12], [10.05, 5, 0.12, 12.2], [-10.05, 5, 0.12, 12.2]]) {
    s.trim([cx, 5.1, cz], [w, 0.55, dd], brand);
    s.trim([cx, 5.575, cz], [w, 0.4, dd], '#d9d6cc');
    s.lit([cx, 4.84, cz], [w + 0.02, 0.04, dd + 0.02], '#fff8ea', L.canopy, { level: 0.9 });
  }
  s.trim([0, 5.51, 5], [19.9, 0.02, 11.9], '#8e8f8c');
  s.sign(`${id}:canopy-name`, name, [0, 5.3, 11.14], [13, 0.92, 0.06], { light: L.sign, background: brand });
  for (const x of [-9, 9]) for (const z of [0.5, 9.5]) {
    s.box([x, 2.5, z], [0.32, 5, 0.32], '#d9d9d4');
    s.trim([x, 0.35, z], [0.46, 0.7, 0.46], brand);
  }
  for (const x of [-5, 0, 5]) for (const z of [2.5, 7.5]) {
    s.lit([x, 4.97, z], [1.6, 0.04, 1.0], '#fff8ea', L.canopy);
    s.pool([x, 4.975, z], [2.3, 2.0], '#fff4e2', L.canopy, { level: 0.2, surface: 'ceiling' });
    s.pool([x, 0.03, z], 3.8, '#e4ecff', L.canopy, { level: 0.26 });
  }
  let pump = 0;
  for (const x of [-4.5, 4.5]) {
    s.box([x, 0.09, 5], [1.3, 0.18, 6.4], CONCRETE);
    for (const z of [3.3, 6.7]) {
      s.box([x, 1.03, z], [0.75, 1.7, 0.55], '#e4e2dc');
      s.trim([x, 1.7, z], [0.78, 0.3, 0.58], brand);
      for (const side of [-1, 1]) {
        s.lit([x + side * 0.385, 1.3, z], [0.02, 0.32, 0.3], '#bfe3c8', L.canopy, { level: 0.7 });
        // A nozzle in its holster and the hose looping down to it.
        s.trim([x + side * 0.43, 1.0, z + 0.14], [0.09, 0.26, 0.11], '#2b2f33');
        s.trim([x + side * 0.43, 0.82, z - 0.12], [0.045, 0.62, 0.045], '#1f2326');
        s.trim([x + side * 0.43, 0.52, z + 0.01], [0.045, 0.045, 0.3], '#1f2326');
      }
    }
    for (const z of [1.6, 8.4]) s.box([x, 0.6, z], [0.22, 0.85, 0.22], '#e0b13f');
    for (const side of [-1, 1]) {
      pump++;
      d.slots.push({ id: `${id}:pump-${pump}`, kind: 'service', at: [x + side * 2.15, 0, 5], yaw: 0 });
    }
  }
  // Price pylon on two legs at road-sign scale (a 4.4 x 5 m panel, 10 m to the top): the name, three price rows with
  // 0.5 m figures and the hours, readable from the road at speed.
  const [px, pz] = [12.6, 13.4];
  for (const dx of [-1, 1]) s.box([px + dx * 1.25, 2.5, pz], [0.32, 5.0, 0.32], METAL);
  s.trim([px, 7.5, pz], [4.4, 5.0, 0.5], brand);
  s.sign(`${id}:pylon`, name, [px, 9.3, pz + 0.27], [4.1, 1.1, 0.04], { light: L.sign, background: brand });
  [['REGULAR 3.29', 8.3], ['PLUS 3.49', 7.4], ['DIESEL 3.89', 6.5]].forEach(([text, y], i) =>
    s.sign(`${id}:price-${i + 1}`, text, [px, y, pz + 0.27], [4.0, 0.8, 0.04], { light: L.sign, background: NAVY, color: '#ffd27a' }));
  s.sign(`${id}:pylon-fuel`, 'OPEN 24 HRS', [px, 5.6, pz + 0.27], [4.0, 0.55, 0.04], { light: L.sign, background: NAVY, color: '#ff6a5a' });
  s.box([-12.2, 0.55, -4.3], [1.6, 1.1, 0.8], '#e8eef2');
  s.sign(`${id}:ice`, 'ICE', [-12.2, 0.7, -3.88], [1.2, 0.45, 0.02], { background: '#2d6fa6', light: L.sign });
  s.box([4.2, 0.7, -4.4], [0.7, 1.4, 0.6], '#c0433b');
  s.box([8, 0.75, -13.2], [2.2, 1.5, 1.4], '#3e6b52');
  for (const x of [4.5, 7.5, 10.5, 13.5]) paved(s, [x, 0.016, -9.5], [0.12, 0.012, 5], PAINT);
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
  const wall = pick(random, STUCCO), accent = pick(random, MOTEL_TRIM);
  const doorColor = pick(random, MOTEL_TRIM.filter(color => color !== accent));
  d.name = name; d.footprint = { width: 30, depth: 30 }; d.height = 6.4;
  const L = { sign: `${id}:sign`, office: `${id}:office`, walk: `${id}:walkway`, rooms: `${id}:rooms`, pool: `${id}:pool`, room: `${id}:room-1` };
  s.light(L.sign, 'sign', { business: `${id}:office` });
  s.light(L.office, 'interior', { business: `${id}:office` });
  s.light(L.walk, 'walkway');
  s.light(L.rooms, 'window');
  s.light(L.pool, 'pool');
  s.light(L.room, 'interior', { property: `${id}:room-1` });
  paved(s, [0, 0.006, 0], [30, 0.012, 30], ASPHALT);
  driveways(s, [11.5], edge, kerb, 6.5);
  // Room wing: x -14..10, z -14..-6, two storeys of 3 m, six 4 m rooms per floor, numbered 1-6 and 9-14. An east wing
  // (x 10..14.6, up to z 2) turns the block into an L round the lot: two rooms a floor facing west, numbered 7-8 and
  // 15-16, its walkway along x 8.2..10, the stair in the inner corner.
  const [x0, x1, zb, zf, storey] = [-14, 10, -14, -6, 3];
  const [wx0, wx1, wz1, walkX] = [10, 14.6, 2, 8.2];
  s.wall(x0, zb, wx1, zb, 0, storey * 2, 0.25, wall);
  s.wall(x0, zb, x0, zf, 0, storey * 2, 0.25, wall);
  s.wall(x1, zb, x1, zf, 0, storey * 2, 0.25, wall);
  s.wall(wx1, zb, wx1, wz1, 0, storey * 2, 0.25, wall);
  s.wall(wx0, wz1, wx1, wz1, 0, storey * 2, 0.25, wall);
  for (let floor = 0; floor < 2; floor++) {
    const y = floor * storey;
    const openings = [];
    for (let room = 0; room < 6; room++) {
      const rx = x0 + room * 4, number = floor * 8 + room + 1;
      const enterable = floor === 0 && room === 0;
      if (enterable) openings.push({ from: room * 4 + 0.6, to: room * 4 + 1.6, bottom: 0, top: 2.15 });
      openings.push({ from: room * 4 + 2.2, to: room * 4 + 3.6, bottom: 0.95, top: 2.25 });
      const z = zf + 0.08;
      if (!enterable) s.trim([rx + 1.1, y + 1.07, z + 0.05], [0.95, 2.12, 0.06], doorColor);
      s.sign(`${id}:room-${number}-number`, String(number), [rx + 1.1, y + 2.4, zf + 0.15], [0.44, 0.28, 0.02],
        { background: PLAQUE, color: '#1d2a36' });
      // Warm glass; about half the rooms are taken, so the wing reads lived in at night, not as a lit grid.
      const taken = enterable || random() < 0.55;
      s.pane(`${id}:window-${floor}-${room}`, [rx + 2.9, y + 1.6, zf], [1.32, 1.22, 0.05],
        { light: enterable ? L.room : L.rooms, level: taken ? 0.55 + 0.45 * random() : 0.04 });
      // Rooms you cannot enter show half-drawn curtains over a dark room; every window has a frame, a sill and a wall unit.
      hollowWindow(s, rx + 2.9, y + 1.6, zf, 1.4, 1.3, { curtains: !enterable });
      s.trim([rx + 2.9, y + 0.6, zf + 0.2], [0.86, 0.42, 0.15], '#c9ccc6');
      s.trim([rx + 2.9, y + 0.6, zf + 0.28], [0.7, 0.24, 0.02], '#9ea4a0');
      s.lit([rx + 2, y + 2.75, zf + 0.12], [0.3, 0.12, 0.12], '#ffe2b0', L.walk);
      s.pool([rx + 2, floor === 0 ? 0.17 : storey + 0.27, -5.15], 0.9, '#ffe2b0', L.walk, { level: 0.5 });
    }
    s.wall(x0, zf, x1, zf, y, storey, 0.25, wall, openings);
    // The east wing's front (facing -x): door, number, window and wall unit per room, as on the bar.
    const face = faceFrame('x', wx0, -1), wingOpenings = [];
    for (let room = 0; room < 2; room++) {
      const rz = zf + room * 4, number = floor * 8 + 7 + room;
      wingOpenings.push({ from: room * 4 + 2.2, to: room * 4 + 3.6, bottom: 0.95, top: 2.25 });
      s.trim(face.at(rz + 1.1, y + 1.07, 0.13), face.size(0.95, 2.12, 0.06), doorColor);
      s.sign(`${id}:room-${number}-number`, String(number), face.at(rz + 1.1, y + 2.4, 0.15), [0.44, 0.28, 0.02],
        { background: PLAQUE, color: '#1d2a36', facing: face.yaw });
      const taken = random() < 0.55;
      s.pane(`${id}:window-${floor}-${6 + room}`, [wx0, y + 1.6, rz + 2.9], [0.05, 1.22, 1.32],
        { light: L.rooms, level: taken ? 0.55 + 0.45 * random() : 0.04 });
      hollowWindow(s, rz + 2.9, y + 1.6, null, 1.4, 1.3, { face });
      s.trim(face.at(rz + 2.9, y + 0.6, 0.2), face.size(0.86, 0.42, 0.15), '#c9ccc6');
      s.trim(face.at(rz + 2.9, y + 0.6, 0.28), face.size(0.7, 0.24, 0.02), '#9ea4a0');
      s.lit(face.at(rz + 2, y + 2.75, 0.12), face.size(0.3, 0.12, 0.12), '#ffe2b0', L.walk);
      s.pool([9.15, floor === 0 ? 0.17 : storey + 0.27, rz + 2], 0.9, '#ffe2b0', L.walk, { level: 0.5 });
    }
    s.wall(wx0, zf, wx0, wz1, y, storey, 0.25, wall, wingOpenings);
  }
  // The wing's street end carries the name down its side.
  s.trim([(wx0 + wx1) / 2, storey, wz1 + 0.14], [wx1 - wx0 - 0.6, storey * 1.6, 0.04], accent);
  s.sign(`${id}:wing-name`, 'MOTEL', [(wx0 + wx1) / 2, storey + 0.2, wz1 + 0.18], [3.4, 1.3, 0.04],
    { light: L.sign, background: '#22436a', color: '#ffe6b0', style: 'neon' });
  s.slab(x0 - 0.2, walkX, zb - 0.2, -4.2, storey + 0.25, 0.25, CONCRETE);
  s.slab(walkX, wx1 + 0.2, zb - 0.2, wz1, storey + 0.25, 0.25, CONCRETE);
  s.slab(x0 - 0.3, walkX - 0.3, zb - 0.3, -3.9, storey * 2 + 0.3, 0.3, '#d5d2cb');
  s.slab(walkX - 0.3, wx1 + 0.3, zb - 0.3, wz1 + 0.3, storey * 2 + 0.3, 0.3, '#d5d2cb');
  s.trim([(x0 + walkX) / 2 - 0.3, storey * 2 + 0.15, -3.85], [walkX - x0, 0.55, 0.12], accent);
  s.trim([walkX - 0.35, storey * 2 + 0.15, (-3.9 + wz1 + 0.3) / 2], [0.12, 0.55, wz1 + 4.2], accent);
  s.trim([(walkX + wx1) / 2, storey * 2 + 0.15, wz1 + 0.35], [wx1 - walkX + 0.6, 0.55, 0.12], accent);
  // The upper walkways' guard: an open rail (top and bottom rails, pickets) over one hidden collider per run, with a
  // gap where the stair lands.
  const ry = storey + 0.25, stairX = 7.4;
  const guard = (ax, az, bx, bz) => {
    const alongX = az === bz, length = alongX ? bx - ax : bz - az, mid = [(ax + bx) / 2, (az + bz) / 2];
    const size = (w, h, dd) => alongX ? [w, h, dd] : [dd, h, w];
    s.collider([mid[0], ry + 0.5, mid[1]], size(length, 1.0, 0.08));
    s.trim([mid[0], ry + 0.97, mid[1]], size(length, 0.07, 0.1), accent);
    s.trim([mid[0], ry + 0.12, mid[1]], size(length, 0.05, 0.05), accent);
    for (let t = 0.15; t < length - 0.05; t += 0.3) s.trim(alongX ? [ax + t, ry + 0.54, az] : [ax, ry + 0.54, az + t], [0.035, 0.84, 0.035], accent);
  };
  guard(x0 - 0.2, -4.25, stairX - 0.8, -4.25);
  guard(walkX + 0.05, -4.25, walkX + 0.05, wz1 - 0.05);
  guard(walkX + 0.05, wz1 - 0.05, wx0 - 0.1, wz1 - 0.05);
  for (let x = x0; x < walkX - 1; x += 4) s.box([x, storey / 2, -4.35], [0.25, storey, 0.25], '#e7e1d3');
  for (const z of [-4.35, -1.2, 1.8]) s.box([walkX + 0.15, storey / 2, z], [0.25, storey, 0.25], '#e7e1d3');
  // The ground-floor walkways are under the upper slabs: covered floors and a light soffit lining over them.
  s.detail([(x0 + walkX) / 2, 0.075, -5.1], [walkX - x0, 0.15, 1.8], CONCRETE, { solid: true, cover: true });
  s.detail([(walkX + wx0) / 2, 0.075, (zf + wz1) / 2], [wx0 - walkX, 0.15, wz1 - zf], CONCRETE, { solid: true, cover: true });
  s.detail([(x0 + walkX) / 2 - 0.1, storey - 0.012, (zf + 0.125 - 4.2) / 2], [walkX - x0 + 0.2, 0.02, -4.2 - zf - 0.13], '#e4ded1', { cover: true });
  s.detail([(walkX + wx0 - 0.125) / 2, storey - 0.012, (zf + wz1) / 2], [wx0 - 0.125 - walkX, 0.02, wz1 - zf], '#e4ded1', { cover: true });
  // The stair in the inner corner, up to the bar's walkway; a breeze-block screen closes its open side and colliders
  // keep people on it.
  s.stairs(stairX, 1.5, 1.5, 0, -4.2, storey + 0.25, CONCRETE, '#8f8b82');
  breezeScreen(s, stairX - 0.8, 1.5, stairX - 0.8, -4.2, 0, storey + 1.2, OFF_WHITE);
  s.collider([stairX - 0.8, (storey + 1.2) / 2, -1.35], [0.12, storey + 1.2, 5.7]);
  s.collider([stairX + 0.8, (storey + 1.2) / 2, -1.35], [0.08, storey + 1.2, 5.7]);
  // The enterable room: ground floor, x -14..-10.
  s.wall(-10, zb, -10, zf, 0, storey, 0.2, wall);
  s.slab(x0, -10, zb, zf, storey, 0.12, '#f3efe6');
  s.detail([-12, 0.012, -10], [3.8, 0.02, 7.8], '#6f5a62', { cover: true });
  s.detail([-12, storey - 0.132, -10], [3.75, 0.02, 7.75], '#f3efe6', { cover: true });
  s.wall(x0, -11.6, -10, -11.6, 0, 2.6, 0.12, '#efe8da', [{ from: 2.6, to: 3.5, bottom: 0, top: 2.1 }]);
  s.detail([-12.9, 0.3, -8.9], [1.9, 0.6, 2.1], '#e9e4dc', { solid: true, tag: 'bed' });
  s.detail([-12.9, 0.62, -9.6], [1.7, 0.1, 0.5], '#f4f0e8');
  s.detail([-12.9, 0.61, -8.4], [1.95, 0.06, 1.2], doorColor);
  s.detail([-12.9, 0.7, -9.85], [1.9, 0.7, 0.12], '#7b5a45');
  s.detail([-11.5, 0.3, -10.35], [0.5, 0.6, 0.45], '#7b5a45', { solid: true });
  s.detail([-10.4, 0.42, -8.4], [0.45, 0.85, 1.4], '#7b5a45', { solid: true });
  s.detail([-10.45, 1.2, -8.4], [0.12, 0.5, 0.8], '#1c2226', { tag: 'tv' });
  s.detail([-13.4, 0.45, -12.9], [0.8, 0.9, 0.55], '#e8eef0', { solid: true });
  s.detail([-11.1, 0.4, -13.3], [0.5, 0.8, 0.6], '#e8eef0', { solid: true });
  s.lit([-12, storey - 0.15, -8.5], [0.8, 0.05, 0.8], '#ffe9c8', L.room);
  s.pool([-12, 0.035, -8.8], 2.2, '#ffe2bc', L.room, { level: 0.4 });
  s.door(`${id}:room-1-door`, { kind: 'hinge', at: [x0 + 1.1, 1.07, zf], size: [0.95, 2.12, 0.05], hinge: -1, lock: 'owner',
    property: `${id}:room-1`, radius: 1.8, color: doorColor });
  s.cell(`${id}:room-1`, [-12, storey / 2, -10], [3.8, storey, 7.8], [`${id}:room-1-door`], { light: L.room });
  // Office: x -14..-7, z 4..11, glass front with a door under an eyebrow canopy.
  const [ox0, ox1, oz0, oz1, oh] = [-14, -7, 4, 11, 3.6];
  s.wall(ox0, oz1, ox1, oz1, 0, oh, 0.22, wall, [{ from: 0.8, to: 4.4, bottom: 0.6, top: 2.7 }, { from: 5, to: 6.3, bottom: 0, top: 2.3 }]);
  glaze(s, `${id}:office-front`, ox0 + 0.8, ox0 + 4.4, oz1, 0.6, 2.7, L.office, 3, 0.2);
  s.wall(ox0, oz0, ox1, oz0, 0, oh, 0.22, wall);
  s.wall(ox0, oz0, ox0, oz1, 0, oh, 0.22, wall);
  s.wall(ox1, oz0, ox1, oz1, 0, oh, 0.22, wall, [{ from: 2, to: 5, bottom: 0.9, top: 2.5 }]);
  s.pane(`${id}:office-side`, [ox1, 1.7, oz0 + 3.5], [0.05, 1.5, 2.9], { light: L.office, level: 0.2 });
  s.slab(ox0 - 0.4, ox1 + 0.4, oz0 - 0.4, oz1 + 1.2, oh + 0.3, 0.3, '#d5d2cb');
  s.trim([(ox0 + ox1) / 2, oh + 0.15, oz1 + 1.25], [ox1 - ox0 + 0.8, 0.5, 0.1], accent);
  s.sign(`${id}:office-sign`, 'OFFICE', [(ox0 + ox1) / 2, oh + 0.75, oz1 + 0.6], [2.6, 0.6, 0.08], { light: L.sign, background: accent });
  // The sign stands on the roof: a base channel and two posts behind the panel.
  s.trim([(ox0 + ox1) / 2, oh + 0.34, oz1 + 0.5], [2.8, 0.08, 0.16], DARK_METAL);
  for (const dx of [-0.95, 0.95]) s.trim([(ox0 + ox1) / 2 + dx, oh + 0.65, oz1 + 0.5], [0.07, 0.62, 0.07], DARK_METAL);
  s.door(`${id}:office-door`, { kind: 'hinge', at: [ox0 + 5.65, 1.15, oz1], size: [1.2, 2.3, 0.05], hinge: 1, lock: 'hours',
    business: `${id}:office`, radius: 2.2, color: '#8fb0ba' });
  s.detail([-10.5, 0.012, 7.5], [6.6, 0.02, 6.6], '#b9a68c', { cover: true });
  s.detail([-10.5, 0.55, 7], [3.4, 1.1, 0.7], '#6b4b3a', { solid: true });
  s.detail([-10.5, 1.13, 7], [3.5, 0.06, 0.8], '#2f3638');
  s.detail([-12.8, 0.45, 9.6], [1.6, 0.9, 0.7], '#4c6b78', { solid: true, tag: 'sofa' });
  s.detail([-10.5, 1.4, 4.4], [2.6, 1.5, 0.3], '#5a4b43', { tag: 'key-board' });
  for (let k = 0; k < 12; k++) s.detail([-11.6 + (k % 6) * 0.44, 1.65 - Math.floor(k / 6) * 0.45, 4.58], [0.08, 0.16, 0.04], '#d8b45a');
  s.lit([-10.5, oh - 0.04, 7.5], [1.6, 0.05, 0.6], '#fff1d8', L.office);
  s.pool([-10.5, 0.035, 7.6], 3.0, '#fff1d8', L.office, { level: 0.35 });
  s.cell(`${id}:office`, [-10.5, oh / 2, 7.5], [6.6, oh, 6.6], [`${id}:office-door`], { light: L.office });
  // Pool court: a low stucco wall with a breeze-block top, a gate gap on the walkway side.
  paved(s, [1.5, 0.03, 10.2], [12, 0.04, 7.6], '#d9d3c4');
  paved(s, [1.5, 0.055, 10.2], [8.4, 0.03, 4.4], '#e9e6dd');
  s.lit([1.5, 0.07, 10.2], [7.8, 0.02, 3.8], '#5fb6c9', L.pool, { level: 0.75, water: true });
  const fence = [[-4.5, 6.35, 1.5, 6.35], [3, 6.35, 7.5, 6.35], [-4.5, 14.05, 7.5, 14.05], [-4.5, 6.35, -4.5, 14.05], [7.5, 6.35, 7.5, 14.05]];
  for (const [a, b, c, e] of fence) {
    const alongX = b === e, length = alongX ? c - a : e - b, mid = [(a + c) / 2, (b + e) / 2];
    s.trim([mid[0], 0.2, mid[1]], alongX ? [length, 0.4, 0.16] : [0.16, 0.4, length], wall);
    breezeScreen(s, a, b, c, e, 0.4, 0.5, OFF_WHITE, 0.42);
    s.trim([mid[0], 0.94, mid[1]], alongX ? [length + 0.1, 0.06, 0.22] : [0.22, 0.06, length + 0.1], '#d5d2cb');
  }
  for (const x of [-2.5, -0.6]) s.trim([x, 0.25, 13], [0.7, 0.35, 1.9], '#efe9dc', { tag: 'lounger' });
  s.trim([5.8, 1.2, 13], [0.07, 2.4, 0.07], '#d5d2cb');
  s.trim([5.8, 2.36, 13], [2.2, 0.06, 2.2], accent, { yaw: PI / 4 });
  s.trim([5.8, 2.43, 13], [1.2, 0.1, 1.2], OFF_WHITE, { yaw: PI / 4 });
  s.trim([5.8, 0.06, 13], [0.45, 0.12, 0.45], '#8f8b82');
  // Parking stalls in front of the rooms.
  for (let x = x0; x <= stairX - 1; x += 4) paved(s, [x, 0.016, -1.7], [0.12, 0.012, 5], PAINT);
  // Pylon by the street: a two-faced cabinet turned towards the corner approach, a canted blade and a starburst on top.
  // The panels are deep navy (never black) and big enough that VACANCY reads at chase distance.
  // `on(x, y, out)`: a point on the turned cabinet, x along its width and `out` along its facing.
  const [px, pz, turn] = [-5.6, 14.2, -0.45];
  const on = (x, y, out) => [px + Math.cos(turn) * x + Math.sin(turn) * out, y, pz - Math.sin(turn) * x + Math.cos(turn) * out];
  const inPlane = turn + PI / 2; // a box with this yaw pitches within the cabinet's face
  s.box([px, 4.5, pz], [0.4, 9, 0.4], METAL, { yaw: turn });
  s.trim([px, 7.9, pz], [6.8, 3.8, 0.5], accent, { yaw: turn });
  s.trim(on(3.15, 10.4, 0), [0.28, 2.2, 0.55], accent, { yaw: inPlane, pitch: 0.38 });
  s.trim([px, 10.5, pz], [0.2, 1.4, 0.2], METAL, { yaw: turn });
  for (const [out, facing] of [[0.27, turn], [-0.27, turn + PI]]) {
    s.sign(`${id}:pylon${out < 0 ? '-back' : ''}`, name, on(0, 8.85, out), [6.4, 1.7, 0.04],
      { light: L.sign, background: '#22436a', color: '#ffe6b0', style: 'neon', facing });
    s.sign(`${id}:pylon-vacancy${out < 0 ? '-back' : ''}`, 'VACANCY', on(0, 6.85, out), [4.4, 1.2, 0.04],
      { light: L.sign, background: '#22436a', color: '#ff7a8a', style: 'neon', facing });
  }
  s.trim([px, 11.3, pz], [0.36, 0.36, 0.36], accent, { yaw: turn });
  for (const tilt of [0, PI / 4, -PI / 4, PI / 2]) s.lit([px, 11.3, pz], [0.12, 1.7, 0.12], '#ffb347', L.sign, { yaw: inPlane, pitch: tilt });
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
  const accent = pick(random, ['#2e4a73', '#2f7f86', '#d9664f']);
  d.name = name; d.footprint = { width: 30, depth: 30 }; d.height = 13.3;
  const L = { deck: `${id}:decks`, sign: `${id}:sign`, stair: `${id}:stair` };
  s.light(L.deck, 'canopy');
  s.light(L.sign, 'sign', { business: `${id}:parking` });
  s.light(L.stair, 'walkway');
  const levels = [0, 3.2, 6.4, 9.6];
  const [rampW, rampX, rz0, rz1] = [5.6, 12.1, -7, 9];
  paved(s, [0, 0.006, 0], [30, 0.012, 30], '#8e8b84');
  driveways(s, [12.1, 0], edge, kerb, 6);
  const wells = [null, { x0: 9.3, x1: 14.9, z0: rz0, z1: rz1 }, { x0: -14.9, x1: -9.3, z0: rz0, z1: rz1 }, { x0: 9.3, x1: 14.9, z0: rz0, z1: rz1 }];
  // Bay lines either side of the centre aisle: a line per stall and a line along each stall row's ends.
  const bays = y => {
    for (const side of [-1, 1]) {
      for (let z = rz0; z <= rz1 + 0.01; z += 2.6) s.trim([side * 6, y + 0.008, z], [6, 0.012, 0.15], PAINT);
      for (const x of [3.05, 8.95]) s.trim([side * x, y + 0.008, (rz0 + rz1) / 2], [0.15, 0.012, rz1 - rz0], PAINT);
    }
  };
  for (let i = 1; i < levels.length; i++) {
    const y = levels[i];
    s.slab(-15, 15, -15, 15, y, 0.3, '#b9b6ad', [wells[i]]);
    // Parapets with the ramp wells left open on the inside edge only.
    s.rail(-15, -15, 15, -15, y, 1.05, CONCRETE, 0.2);
    s.rail(-15, 15, 15, 15, y, 1.05, CONCRETE, 0.2);
    s.rail(-15, -15, -15, 15, y, 1.05, CONCRETE, 0.2);
    s.rail(15, -15, 15, 15, y, 1.05, CONCRETE, 0.2);
    bays(y);
    s.sign(`${id}:level-${i}`, i === 3 ? 'ROOF' : `LEVEL ${i}`, [-9, y + 1.9, -15 + 0.36], [1.6, 0.5, 0.02], { background: accent });
    // Pools stay inside the slab edge: an elevated pool past the edge reads as a streak from the street.
    if (i < 3) for (const z of [-10.5, -3.5, 3.5, 10.5]) {
      s.lit([0, levels[i + 1] - 0.33, z], [0.25, 0.05, 2.4], '#e8f2ff', L.deck);
      s.pool([0, y + 0.03, z], 4.2, '#e8f2ff', L.deck, { level: 0.3 });
    }
  }
  // Deck soffits: a covered lining under every deck (lit as indoors, so an underside reads as pale concrete and not as
  // the ground's brown bounce light), leaving the ramp wells open and the entry band to its own lit soffit.
  for (let i = 1; i < levels.length; i++) {
    const w = wells[i], y = levels[i] - 0.306;
    const pieces = [[-14.9, w.x0, -14.9, 14.9], [w.x1, 14.9, -14.9, 14.9], [w.x0, w.x1, -14.9, w.z0]];
    if (i !== 1) pieces.push([w.x0, w.x1, w.z1, 14.9]);
    for (const [x0, x1, z0, z1] of pieces) {
      if (x1 - x0 > 0.05 && z1 - z0 > 0.05) s.detail([(x0 + x1) / 2, y, (z0 + z1) / 2], [x1 - x0, 0.008, z1 - z0], '#cfccc4', { cover: true });
    }
  }
  bays(0.008);
  for (const z of [-10.5, -3.5, 3.5, 10.5]) {
    s.lit([0, 3.2 - 0.33, z], [0.25, 0.05, 2.4], '#e8f2ff', L.deck);
    s.pool([0, 0.035, z], 4.2, '#e8f2ff', L.deck, { level: 0.3 });
  }
  // Ramps: up the east band northbound, the west band southbound, the east band again to the roof. Dark asphalt with
  // painted lane edges and centre dashes, so the first ramp seen through the entry reads as a drive and not a wall.
  const runs = [[rampX, rz1, levels[0], rz0, levels[1]], [-rampX, rz0, levels[1], rz1, levels[2]], [rampX, rz1, levels[2], rz0, levels[3]]];
  for (const [x, za, ya, zb, yb] of runs) {
    s.ramp(x, rampW, za, ya, zb, yb, 0.3, '#565b5e');
    const at = f => [za + (zb - za) * f, ya + (yb - ya) * f + 0.012];
    for (const side of [-1, 1]) s.ramp(x + side * (rampW / 2 - 0.3), 0.12, ...at(0), ...at(1), 0.15, '#e0b13f', { solid: false });
    for (let k = 0; k < 6; k++) s.ramp(x, 0.14, ...at((k + 0.2) / 6), ...at((k + 0.65) / 6), 0.15, PAINT, { solid: false });
  }
  // The ground floor under the first deck is a covered floor lining (lit as indoors, like the soffit above it), so it
  // reads as shade under the deck on every tier, shadow maps or not; the ramp's well is left to the ramp.
  for (const [x0, x1, z0, z1] of [[-14.9, 9.3, -14.9, 14.9], [9.3, 14.9, rz1, 14.9], [9.3, 14.9, -14.9, rz0]]) {
    s.detail([(x0 + x1) / 2, 0.01, (z0 + z1) / 2], [x1 - x0, 0.008, z1 - z0], '#86847e', { cover: true });
  }
  // The entry band under the first deck: a lit soffit, light on the drive and bollard lamps up the first ramp's kerb.
  s.detail([rampX, levels[1] - 0.305, 12.05], [rampW + 0.2, 0.01, 5.9], '#e2dfd6', { cover: true });
  for (const z of [10.8, 13.4]) {
    s.lit([rampX, levels[1] - 0.33, z], [0.25, 0.05, 2.0], '#e8f2ff', L.deck);
    s.pool([rampX, levels[1] - 0.315, z], [1.1, 1.7], '#e8f2ff', L.deck, { level: 0.25, surface: 'ceiling' });
    s.pool([rampX, 0.035, z], 3.0, '#e8f2ff', L.deck, { level: 0.12 });
  }
  for (const z of [6.5, 2.5, -1.5, -5]) {
    const y = levels[0] + (rz1 - z) / (rz1 - rz0) * (levels[1] - levels[0]);
    s.lit([9.26, y + 0.55, z], [0.02, 0.1, 0.35], LENS, L.deck, { level: 0.8 });
  }
  // An arrow painted on the drive points in.
  paved(s, [rampX, 0.016, 12.9], [0.26, 0.012, 2.0], PAINT);
  for (const side of [-1, 1]) s.trim([rampX + side * 0.3, -0.089, 11.6], [0.24, 0.222, 0.92], PAINT, { yaw: side * 0.709 });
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
  // Stair core at the street corner: up from the ground to a roof-access head house, a lit stair slot on its face,
  // a stair door onto every deck and the P blade above the roof.
  const [cx, cz, cw, ch] = [-13.25, 13.25, 3.8, 13];
  s.box([cx, ch / 2, cz], [cw, ch, cw], '#d3cec2');
  s.trim([cx, ch + 0.15, cz], [cw + 0.3, 0.3, cw + 0.3], accent);
  s.lit([-12.2, 6.3, cz + cw / 2 + 0.02], [0.8, 11.6, 0.04], '#a9bccb', L.stair, { level: 0.4 });
  for (const y of levels) s.trim([cx + cw / 2 + 0.03, y + 1.05, 12.3], [0.06, 2.1, 1.0], METAL);
  s.sign(`${id}:stairs`, 'STAIRS', [cx + cw / 2 + 0.02, 2.4, 12.3], [0.9, 0.26, 0.02], { background: '#2e4a73', facing: PI / 2 });
  s.trim([-13.85, 11.2, cz + cw / 2 + 0.1], [2.3, 2.3, 0.2], '#2f5f8a');
  s.sign(`${id}:p`, 'P', [-13.85, 11.2, cz + cw / 2 + 0.21], [2.0, 2.0, 0.02], { light: L.sign, background: '#2f5f8a', style: 'glyph' });
  // Ground floor: a low wall with the entry open in the east band and the centre aisle; a pay booth; facade fins.
  s.rail(-15, -15, 15, -15, 0, 0.9, CONCRETE, 0.2);
  s.rail(-15, -15, -15, 15, 0, 0.9, CONCRETE, 0.2);
  s.rail(15, -15, 15, 15, 0, 0.9, CONCRETE, 0.2);
  s.rail(-11.3, 15, -3.2, 15, 0, 0.9, CONCRETE, 0.2);
  s.rail(3.2, 15, 9.2, 15, 0, 0.9, CONCRETE, 0.2);
  s.box([6.2, 1.2, 13.6], [1.6, 2.4, 1.6], '#e4e0d4');
  s.pane(`${id}:booth`, [6.2, 1.5, 14.42], [1.3, 0.9, 0.04], { light: L.deck, level: 0.5 });
  s.trim([12.1, 2.7, 14.6], [5.8, 0.25, 0.25], '#e0b13f', { tag: 'clearance-bar' });
  // The clearance plate is lettered on the bar's own face, so the lintel above never hides it from the street.
  s.sign(`${id}:clearance`, 'CLEARANCE 2.6 M', [12.1, 2.7, 14.74], [3.2, 0.21, 0.02], { light: L.sign, background: '#e0b13f', color: '#1d2a36' });
  s.sign(`${id}:enter`, 'ENTER', [12.1, 3.72, 15.14], [3.2, 0.72, 0.04], { light: L.sign, background: '#2f5f8a', color: '#f3ead6' });
  // Fins: deep vertical blades, clear of the stair core and the centre aisle, under a name band at the roof line. Each
  // blade is one box standing in front of the parapets (back face 2 cm proud of them), so no deck edge pokes through
  // between blades, and the blades close up into one surface seen along the street.
  const [finZ, finD] = [15.52, 0.8];
  for (let x = -10.5; x < 9; x += 1.2) {
    if (Math.abs(x) < 3.4) continue;
    s.trim([x, 5.2, finZ], [0.12, 10.4, finD], accent);
  }
  // A planter plinth grounds the fins; open louvres screen the ramp bands on both sides, so the sloping ramps read as
  // behind a facade instead of cutting across the spandrels. The louvres are shallow and a metre apart so the decks
  // show through them, and stand on a straight concrete sill under a matching head.
  for (const [a, b] of [[-11, -3.6], [3.6, 9.2]]) s.trim([(a + b) / 2, 0.3, finZ], [b - a, 0.6, finD + 0.1], CONCRETE);
  const [lz0, lz1] = [rz0 - 0.5, rz1 + 0.5];
  for (const side of [-1, 1]) {
    for (let z = lz0; z <= lz1 + 0.01; z += 1) s.trim([side * 15.22, 5.85, z], [0.2, 9.5, 0.1], accent);
    s.trim([side * 15.25, 1, (lz0 + lz1) / 2], [0.5, 0.2, lz1 - lz0 + 0.4], CONCRETE);
    s.trim([side * 15.25, 10.725, (lz0 + lz1) / 2], [0.5, 0.25, lz1 - lz0 + 0.4], CONCRETE);
  }
  // The name band runs as deep as the fins; the name is cream on a navy panel, readable whatever the accent.
  s.trim([2, 11.2, finZ], [26.5, 1.6, finD], accent);
  s.sign(`${id}:name`, name, [2, 11.2, finZ + finD / 2 + 0.02], [19.5, 1.32, 0.04], { light: L.sign, background: NAVY, color: '#f3ead6' });
  for (const [x, z] of [[-8, -11], [8, -11], [-8, 11], [8, 11]]) {
    s.box([x, levels[3] + 2.5, z], [0.18, 5, 0.18], '#5d6266');
    s.lit([x, levels[3] + 5.05, z], [0.7, 0.12, 0.35], '#fff1d8', L.deck);
    s.pool([x, levels[3] + 0.03, z], 3.6, '#fff1d8', L.deck, { level: 0.35 });
  }
  // Hooks: parking slots per level for parked cars, cells per level, the attendant.
  const stalls = [];
  for (let i = 0; i < levels.length; i++) for (const side of [-1, 1]) for (let z = rz0 + 1.3; z < rz1; z += 2.6) {
    stalls.push(s.slot(`${id}:stall-${i}-${side < 0 ? 'w' : 'e'}-${Math.round(z * 10)}`, 'car', [side * 6, levels[i], z], side < 0 ? -PI / 2 : PI / 2, { level: i }));
  }
  for (let i = 0; i < levels.length; i++) s.cell(`${id}:level-${i}`, [0, levels[i] + 1.4, 0], [30, 2.8, 30], [], { light: L.deck });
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

/**
 * A row of lock-up units, each its own garage of `slotsPerUnit` cars behind a numbered roller door. Single-car units
 * are 3.4 m wide, two-car units 6.75 m, so a row of four singles reads as a storage row on a city lot.
 */
/**
 * A lock-up's inside, dressed so it reads as a working garage through the open door even with a car parked in front:
 * two-tone painted block linings, a batten light washing the back wall, open steel shelving of boxes and tubs, a
 * workbench with a vice under a pegboard of tools, and a red tool chest. The car bay down the middle stays clear.
 */
function lockupInside(s, random, unit, { cx, unitW, zb, zf, h, depth, left, right }) {
  const back = zb + 0.125, front = zf - 0.125, mid = (back + front) / 2, w = right - left;
  s.detail([cx, 0.012, zb + depth / 2], [unitW - 0.4, 0.02, depth - 0.3], '#7c7f80', { cover: true });
  s.detail([cx, h / 2, back + 0.01], [w, h, 0.02], '#b9bdb9', { cover: true });
  s.detail([cx, 0.6, back + 0.025], [w, 1.2, 0.01], '#8d9599');
  for (const x of [left + 0.01, right - 0.01]) {
    s.detail([x, h / 2, mid], [0.02, h, front - back], '#b9bdb9', { cover: true });
    s.detail([x + (x < cx ? 0.015 : -0.015), 0.6, mid], [0.01, 1.2, front - back], '#8d9599');
  }
  s.detail([cx, h - 0.02, mid], [w, 0.02, front - back], '#c9ccc9', { cover: true });
  // Light: a ceiling strip over the car, a batten on the back wall over the bench and its wash on the wall.
  s.lit([cx, h - 0.05, zb + depth / 2], [Math.min(2.6, unitW - 0.8), 0.05, 0.3], '#f3f7ff', unit);
  s.pool([cx, 0.035, zb + depth / 2], 2.8, '#eef3ff', unit, { level: 0.3 });
  s.detail([cx, 2.52, back + 0.07], [1.3, 0.08, 0.1], '#dfe3e6');
  s.lit([cx, 2.47, back + 0.1], [1.2, 0.035, 0.05], '#f3f7ff', unit);
  s.pool([cx, 1.75, back + 0.035], [w / 2 - 0.1, 0.9], '#eef3ff', unit, { level: 0.12, surface: 'wall' });
  // Open steel shelving down the left wall: uprights, five boards, boxes and tubs (one collider for the unit).
  const sx = left + 0.27, sz0 = back + 0.9, sz1 = back + 3.3;
  s.collider([sx, 1.1, (sz0 + sz1) / 2], [0.5, 2.2, sz1 - sz0]);
  for (const z of [sz0 + 0.02, (sz0 + sz1) / 2, sz1 - 0.02]) for (const dx of [-0.22, 0.22]) s.detail([sx + dx, 1.1, z], [0.04, 2.2, 0.04], '#5a6066');
  for (const y of [0.15, 0.6, 1.05, 1.5, 1.95]) s.detail([sx, y, (sz0 + sz1) / 2], [0.5, 0.03, sz1 - sz0], '#9a9da0');
  for (const y of [0.15, 0.6, 1.05, 1.5]) for (let z = sz0 + 0.3; z < sz1 - 0.25; z += 0.55) {
    if (random() < 0.2) continue;
    const kind = pick(random, [['#b08a5a', 0.4, 0.3, 0.45], ['#b08a5a', 0.38, 0.38, 0.4], ['#3d6f9a', 0.42, 0.28, 0.5], ['#c94a3a', 0.36, 0.24, 0.42], ['#d8d8d0', 0.2, 0.24, 0.2]]);
    s.detail([sx, y + 0.015 + kind[2] / 2, z], [kind[1], kind[2], kind[3]], kind[0]);
  }
  // Workbench on the right of the back wall: a steel frame, a timber top, a vice, a pegboard of tools above it.
  const bx = right - 0.8, bz = back + 0.36;
  s.detail([bx, 0.44, bz], [1.4, 0.88, 0.6], '#5d6468', { solid: true, tag: 'workbench' });
  s.detail([bx, 0.9, bz], [1.48, 0.05, 0.66], '#9a7a54');
  s.detail([bx + 0.55, 1.0, bz + 0.2], [0.14, 0.12, 0.2], '#2f5d8a');
  s.detail([bx, 1.5, back + 0.035], [1.4, 0.85, 0.02], '#c9a77a');
  for (let k = 0; k < 7; k++) {
    const tx = bx - 0.55 + k * 0.18, [tw, th] = pick(random, [[0.04, 0.3], [0.05, 0.24], [0.12, 0.05], [0.03, 0.36], [0.16, 0.12]]);
    s.detail([tx, 1.55 + (random() - 0.5) * 0.25, back + 0.055], [tw, th, 0.02], pick(random, ['#2b2d2f', '#7a2a2a', '#4a5056', '#c39a35']));
  }
  // A red rolling tool chest beside the bench, its drawer lines picked out.
  const tx = right - 1.95, tz = back + 0.3;
  s.detail([tx, 0.52, tz], [0.68, 0.96, 0.46], '#a8302a', { solid: true, tag: 'tool-chest' });
  for (const y of [0.3, 0.55, 0.75, 0.9]) s.detail([tx, y, tz + 0.235], [0.6, 0.015, 0.01], '#4a1a18');
  // The back-left corner: a stack of spare tyres, two jerry cans and a steel wall cabinet over them.
  for (let k = 0; k < 4; k++) {
    const y = 0.105 + k * 0.21, jitter = (random() - 0.5) * 0.06;
    s.detail([left + 0.36 + jitter, y, back + 0.42], [0.62, 0.2, 0.62], '#232527', k ? {} : { solid: true, tag: 'tyres' });
    s.detail([left + 0.36 + jitter, y + 0.101, back + 0.42], [0.3, 0.004, 0.3], '#6b6f72');
  }
  for (const dz of [0.25, 0.5]) s.detail([left + 0.8, 0.23, back + dz], [0.16, 0.46, 0.22], '#b8322a');
  s.detail([left + 0.55, 2.05, back + 0.17], [0.9, 0.6, 0.3], '#7f8c94');
  s.detail([left + 0.55, 2.05, back + 0.325], [0.004, 0.56, 0.01], '#4a5056');
  // An aluminium ladder hung flat on the right wall above the bay.
  for (const y of [1.85, 2.25]) s.detail([right - 0.07, y, back + 2.4], [0.04, 0.05, 2.6], '#b8bec3');
  for (let k = 0; k < 8; k++) s.detail([right - 0.07, 2.05, back + 1.25 + k * 0.33], [0.03, 0.4, 0.03], '#a5abb0');
}

export function lockupGarage(id, { random, name, units = 4, slotsPerUnit = 1, price = 7500 }) {
  const d = emptyDescriptor(id, 'lockup-garage');
  const s = createShell(d);
  const wall = pick(random, ['#e4dcc2', '#d9e4de', '#efd2c4']), doorColor = pick(random, ['#7f8c94', '#8f9aa1', '#6f8a8f']);
  const fascia = pick(random, TRIM);
  const unitW = slotsPerUnit > 1 ? 6.75 : 3.4, doorW = slotsPerUnit > 1 ? 5.35 : 2.7;
  const depth = 7.5, h = 3.7, top = 2.55, zf = 3, zb = zf - depth, face = zf + 0.125;
  const width = unitW * units, xStart = -width / 2;
  d.name = name; d.footprint = { width, depth: 9 }; d.height = h + 0.7;
  const yard = `${id}:yard`;
  s.light(yard, 'walkway');
  paved(s, [0, 0.006, 0], [width + 0.2, 0.012, 9.2], '#4a5054');
  s.wall(xStart, zb, xStart + width, zb, 0, h, 0.25, wall);
  s.wall(xStart, zb, xStart, zf, 0, h, 0.25, wall);
  s.wall(xStart + width, zb, xStart + width, zf, 0, h, 0.25, wall);
  const openings = [];
  for (let u = 0; u < units; u++) {
    const ux = xStart + u * unitW, cx = ux + unitW / 2, unit = `${id}:unit-${u + 1}`;
    const margin = (unitW - doorW) / 2;
    openings.push({ from: u * unitW + margin, to: u * unitW + unitW - margin, bottom: 0, top });
    if (u > 0) s.wall(ux, zb, ux, zf, 0, h, 0.2, wall);
    s.light(unit, 'interior', { property: unit });
    lockupInside(s, random, unit, { ux, cx, unitW, zb, zf, h, depth, left: ux + (u === 0 ? 0.125 : 0.1), right: ux + unitW - (u === units - 1 ? 0.125 : 0.1) });
    s.door(`${unit}-door`, { kind: 'roller', at: [cx, top / 2, zf], size: [doorW, top, 0.08], lock: 'owner', property: unit,
      radius: 7, vehicle: true, color: doorColor });
    rollerFrame(s, cx, doorW, top, face, '#5f6b73');
    s.sign(`${unit}-number`, String(u + 1), [cx, top + 0.63, face + 0.03], [1.0, 0.58, 0.02], { background: PLAQUE, color: '#1d2a36' });
    // Wall packs on the piers between doors (and at the row's ends, over the jambs: no wash there, it would light the
    // opening), clear of the numbers.
    wallPack(s, ux + (u === 0 ? 0.3 : 0), 3.2, face, yard, u === 0 ? { wash: 0 } : {});
    if (u === units - 1) wallPack(s, ux + unitW - 0.3, 3.2, face, yard, { wash: 0 });
    s.cell(unit, [cx, h / 2, zb + depth / 2], [unitW - 0.3, h, depth - 0.3], [`${unit}-door`], { light: unit });
    const slots = [];
    for (let k = 0; k < slotsPerUnit; k++) {
      const sx = cx + (k - (slotsPerUnit - 1) / 2) * (unitW - 0.6) / slotsPerUnit;
      slots.push({ id: `bay-${k + 1}`, kind: 'car', at: [sx, 0, zb + depth / 2 + 0.3], yaw: 0 }); // nose to the door: get in, drive out
    }
    d.garages.push({ id: unit, kind: 'lockup', label: `${name}, unit ${u + 1}`, slots, tiers: [{ slots: slotsPerUnit, price }],
      door: `${unit}-door`, entry: [cx, 0, zf + 2], cell: unit });
  }
  s.wall(xStart, zf, xStart + width, zf, 0, h, 0.25, wall, openings);
  s.slab(xStart - 0.15, xStart + width + 0.15, zb - 0.15, zf + 0.3, h + 0.3, 0.3, '#8d9196');
  // A deep parapet fascia carries the name across the row.
  s.trim([0, h + 0.25, zf + 0.2], [width + 0.3, 0.9, 0.5], fascia);
  s.trim([0, h + 0.73, zf + 0.15], [width + 0.4, 0.08, 0.66], OFF_WHITE);
  const signW = Math.min(8, width - 2);
  s.sign(`${id}:name`, name, [0, h + 0.25, zf + 0.47], [signW, 0.76, 0.04], { background: NAVY, color: '#f3ead6', light: yard });
  // Two gooseneck lamps on the coping light the name panel: a post, an arm out over the panel and a shade with a lens.
  for (const side of [-1, 1]) {
    const gx = side * signW * 0.3;
    s.trim([gx, h + 0.95, zf + 0.25], [0.05, 0.36, 0.05], DARK_METAL);
    s.trim([gx, h + 1.12, zf + 0.5], [0.05, 0.05, 0.5], DARK_METAL);
    s.trim([gx, h + 1.08, zf + 0.78], [0.24, 0.12, 0.18], DARK_METAL);
    s.lit([gx, h + 1.015, zf + 0.78], [0.2, 0.02, 0.14], '#fff1d8', yard);
  }
  return d;
}

/** A large display garage: one roller door, slots along both walls, capacity tiers opening more of them. */
export function garageWarehouse(id, { random, name, tiers = [{ slots: 4, price: 45000 }, { slots: 8, price: 30000 }] }) {
  const d = emptyDescriptor(id, 'garage-warehouse');
  const s = createShell(d);
  // Tilt-up concrete panels in a sun-faded tone, with darker pilasters and an accent band.
  const [cladding, pilaster] = pick(random, [['#d9d2c1', '#c2baa6'], ['#cdd7d1', '#b2beb7'], ['#e0d0bb', '#c9b79f']]);
  const accent = pick(random, TRIM);
  const [x0, x1, zb, zf, h] = [-8, 8, -7.5, 6, 6];
  const face = zf + 0.15;
  d.name = name; d.footprint = { width: 16, depth: 15 }; d.height = h;
  const L = `${id}:hall`, yard = `${id}:yard`;
  s.light(L, 'interior', { property: id });
  s.light(yard, 'walkway');
  paved(s, [0, 0.006, 0], [16.6, 0.012, 15.4], '#4a5054');
  // Front: the door in the middle and a clerestory band either side of the sign.
  s.wall(x0, zf, x1, zf, 0, h, 0.3, cladding, [{ from: 0.8, to: 4.6, bottom: 4.4, top: 5.4 }, { from: 5.3, to: 10.7, bottom: 0, top: 4.2 },
    { from: 11.4, to: 15.2, bottom: 4.4, top: 5.4 }]);
  glaze(s, `${id}:clerestory-front-w`, x0 + 0.8, x0 + 4.6, zf, 4.4, 5.4, L, 3);
  glaze(s, `${id}:clerestory-front-e`, x0 + 11.4, x0 + 15.2, zf, 4.4, 5.4, L, 3);
  s.wall(x0, zb, x1, zb, 0, h, 0.3, cladding);
  s.wall(x0, zb, x0, zf, 0, h, 0.3, cladding, [{ from: 2, to: 11, bottom: 4.3, top: 5.3 }]);
  s.wall(x1, zb, x1, zf, 0, h, 0.3, cladding, [{ from: 2, to: 11, bottom: 4.3, top: 5.3 }]);
  for (const x of [x0, x1]) s.pane(`${id}:clerestory-${x < 0 ? 'w' : 'e'}`, [x, 4.8, (zb + zf) / 2], [0.05, 0.92, 8.9], { light: L, level: 0.6 });
  s.slab(x0 - 0.3, x1 + 0.3, zb - 0.3, zf + 0.3, h + 0.3, 0.3, '#8d9196');
  for (const x of [-7.85, -3.1, 3.1, 7.85]) s.trim([x, h / 2, face + 0.05], [0.3, h, 0.1], pilaster);
  for (const side of [-1, 1]) s.trim([side * 5.41, 3.55, face + 0.02], [5.18, 0.1, 0.04], pilaster);
  s.trim([0, h + 0.15, face + 0.1], [x1 - x0 + 0.6, 0.3, 0.2], accent);
  rollerFrame(s, 0, 5.4, 4.2, face, '#5f6b73');
  s.sign(`${id}:name`, name, [0, 5.05, face + 0.08], [5.6, 0.8, 0.04], { background: accent, light: yard });
  s.door(`${id}:door`, { kind: 'roller', at: [0, 2.1, zf], size: [5.4, 4.2, 0.1], lock: 'owner', property: id, radius: 8, vehicle: true, color: '#9aa3a7' });
  for (const x of [-3.6, 3.6]) wallPack(s, x, 3.9, face, yard, { pool: 2.6, reach: 1.2, wash: 0.9, washLevel: 0.1 });
  s.detail([0, 0.012, (zb + zf) / 2], [15.4, 0.02, 13.2], '#5b6266', { cover: true });
  const order = [];
  for (let k = 0; k < 4; k++) for (const side of [-1, 1]) {
    const z = -6.05 + k * 2.75;
    const at = [side * 5.15, 0, z];
    order.push({ id: `bay-${side < 0 ? 'w' : 'e'}${k + 1}`, kind: 'car', at, yaw: side < 0 ? -PI / 2 : PI / 2 });
    s.detail([side * 5.15, 0.024, z], [5.2, 0.012, 2.5], '#6a7276');
    s.detail([side * 2.6, 0.03, z], [0.08, 0.012, 2.5], '#e0b13f');
  }
  for (const z of [-5, -1, 3]) {
    s.lit([0, h - 0.06, z], [6, 0.06, 0.25], '#f3f7ff', L);
    s.pool([0, 0.045, z], 4.2, '#eef3ff', L, { level: 0.28 });
  }
  s.detail([6.6, 1.1, -6.9], [2.2, 2.2, 0.8], '#3a4044', { solid: true, tag: 'tool-wall' });
  s.cell(id, [0, h / 2, (zb + zf) / 2], [15.4, h, 13.2], [`${id}:door`], { light: L });
  d.garages.push({ id, kind: 'warehouse', label: name, slots: order, tiers, door: `${id}:door`, entry: [0, 0, zf + 2.5], cell: id });
  return d;
}

/** A two-storey safehouse flat over a two-car garage. */
export function safehouseGarage(id, { random, name, label = name }) {
  const d = emptyDescriptor(id, 'safehouse-garage');
  const s = createShell(d);
  const wall = pick(random, STUCCO), accent = pick(random, TRIM);
  const [x0, x1, zb, zf, storey] = [-6.8, 6.8, -6.5, 6.5, 3.2];
  const face = zf + 0.125;
  d.name = name; d.footprint = { width: 14, depth: 14 }; d.height = storey * 2 + 0.6;
  const L = { garage: `${id}:garage`, flat: `${id}:flat`, porch: `${id}:porch` };
  s.light(L.garage, 'interior', { property: id });
  s.light(L.flat, 'window');
  s.light(L.porch, 'walkway');
  s.wall(x0, zf, x1, zf, 0, storey, 0.25, wall, [{ from: 0.7, to: 6.1, bottom: 0, top: 2.5 }, { from: 8.2, to: 9.2, bottom: 0, top: 2.15 },
    { from: 10.2, to: 12.6, bottom: 0.9, top: 2.3 }]);
  s.pane(`${id}:hall-window`, [x0 + 11.4, 1.6, zf], [2.3, 1.3, 0.05], { light: L.flat, level: 0.6 });
  hollowWindow(s, x0 + 11.4, 1.6, zf, 2.4, 1.4, { frame: accent });
  // The flat's door: a contrasting leaf under an eyebrow canopy, the plaque beside it at eye height.
  s.trim([x0 + 8.7, 1.07, zf + 0.08], [0.95, 2.12, 0.06], accent);
  s.trim([x0 + 8.7, 2.36, face + 0.3], [1.5, 0.1, 0.6], accent);
  s.sign(`${id}:plaque`, label.toUpperCase(), [x0 + 9.7, 1.6, face + 0.02], [0.86, 0.3, 0.02], { background: PLAQUE, color: '#1d2a36' });
  s.wall(x0, zb, x1, zb, 0, storey * 2, 0.25, wall);
  s.wall(x0, zb, x0, zf, 0, storey * 2, 0.25, wall);
  // The side street face: two flat windows (dark glass on a dark backing, framed) and an eyebrow ledge at the floor line.
  const sx = x0 - 0.125;
  // The ledge runs past both corners and returns along the front to the balcony slab, so it wraps the corner.
  s.trim([sx - 0.05, storey + 0.05, 0], [0.1, 0.1, face - (zb - 0.125) + 0.2], accent);
  s.trim([(sx - 0.1 + x0) / 2, storey + 0.05, face + 0.05], [x0 - sx + 0.1, 0.1, 0.1], accent);
  for (const z of [-2.6, 2.6]) {
    s.trim([sx - 0.012, storey + 1.65, z], [0.02, 1.4, 1.6], ROOM_DARK);
    s.pane(`${id}:side-${z < 0 ? 'back' : 'front'}`, [sx - 0.03, storey + 1.65, z], [0.03, 1.32, 1.52], { light: L.flat, level: 0.5 + 0.4 * random() });
    for (const dz of [-0.84, 0.84]) s.trim([sx - 0.045, storey + 1.65, z + dz], [0.05, 1.48, 0.08], accent);
    for (const dy of [-0.74, 0.74]) s.trim([sx - 0.045, storey + 1.65 + dy, z], [0.05, 0.08, 1.76], accent);
    s.trim([sx - 0.1, storey + 0.86, z], [0.18, 0.07, 1.9], accent);
  }
  s.wall(x1, zb, x1, zf, 0, storey * 2, 0.25, wall, [{ from: 4, to: 6, bottom: storey + 0.9, top: storey + 2.3 }]);
  s.pane(`${id}:side-window`, [x1, storey + 1.6, zb + 5], [0.05, 1.3, 1.9], { light: L.flat, level: 0.7 });
  s.trim([x1 - 0.45, storey + 1.6, zb + 5], [0.04, 1.4, 2.0], ROOM_DARK);
  s.wall(-0.2, zb, -0.2, zf, 0, storey, 0.2, wall);
  s.slab(x0, x1, zb, zf, storey, 0.25, '#e9e3d6');
  const upper = [];
  for (let i = 0; i < 4; i++) upper.push({ from: 0.9 + i * 3.25, to: 2.6 + i * 3.25, bottom: 0.9, top: 2.4 });
  s.wall(x0, zf, x1, zf, storey, storey, 0.25, wall, upper);
  // The flat is not enterable: framed windows over half-drawn curtains; the warm glass glows when a resident is in.
  for (let i = 0; i < 4; i++) {
    s.pane(`${id}:upper-${i}`, [x0 + 1.75 + i * 3.25, storey + 1.65, zf], [1.62, 1.42, 0.05],
      { light: L.flat, level: 0.4 + 0.6 * random() });
    hollowWindow(s, x0 + 1.75 + i * 3.25, storey + 1.65, zf, 1.7, 1.5, { frame: accent });
  }
  s.slab(x0 - 0.3, x1 + 0.3, zb - 0.3, zf + 1.6, storey * 2 + 0.3, 0.3, '#d3d0c9');
  s.rail(x0 - 0.3, zf + 1.6, x1 + 0.3, zf + 1.6, storey * 2 + 0.3, 0.9, wall, 0.18);
  // Balcony: a slab on the garage front with an open rail (posts, top and mid rails, pickets).
  s.box([0, storey + 0.06, zf + 0.75], [x1 - x0, 0.12, 1.5], '#d3d0c9');
  const by = storey + 0.12, bz = zf + 1.46;
  s.trim([0, by + 1.0, bz], [x1 - x0, 0.07, 0.09], accent);
  s.trim([0, by + 0.12, bz], [x1 - x0, 0.05, 0.05], accent);
  for (let x = x0 + 0.05; x <= x1 - 0.04; x += 0.34) s.trim([x, by + 0.56, bz], [0.035, 0.88, 0.035], accent);
  for (let k = 0; k <= 8; k++) s.trim([x0 + 0.06 + k * (x1 - x0 - 0.12) / 8, by + 0.5, bz], [0.07, 1.0, 0.07], accent);
  // Garage front: the roller door in a frame, soffit downlights under the balcony throwing pools on the apron.
  s.door(`${id}:garage-door`, { kind: 'roller', at: [x0 + 3.4, 1.25, zf], size: [5.4, 2.5, 0.08], lock: 'owner', property: id, radius: 7,
    vehicle: true, color: '#8e9aa2' });
  rollerFrame(s, x0 + 3.4, 5.4, 2.5, face, '#5f6b73');
  for (const x of [x0 + 1.9, x0 + 4.9, x0 + 8.7]) {
    s.lit([x, storey - 0.005, zf + 0.75], [0.42, 0.03, 0.42], LENS, L.porch);
    s.pool([x, 0.03, zf + 1.4], 2.2, COOL, L.porch, { level: 0.3 });
  }
  // Garage cell: lined walls and ceiling, a concrete floor with bay marks and wheel stops, shelving with stock, a
  // pegboard of tools over the workbench, a tool chest, tyre stacks, the door's guide rails and drum, three fixtures.
  const [ix0, ix1, iz0, iz1, ceiling] = [x0 + 0.125, -0.3, zb + 0.125, zf - 0.125, storey - 0.25];
  const icx = (ix0 + ix1) / 2, iw = ix1 - ix0, idepth = iz1 - iz0;
  s.detail([x0 + 3.3, 0.012, 0], [6.5, 0.02, 12.6], '#8a8d8e', { cover: true });
  s.detail([icx, ceiling / 2, iz0 + 0.015], [iw, ceiling, 0.02], '#d4d0c4', { cover: true });
  s.detail([ix0 + 0.015, ceiling / 2, 0], [0.02, ceiling, idepth], '#d4d0c4', { cover: true });
  s.detail([ix1 - 0.015, ceiling / 2, 0], [0.02, ceiling, idepth], '#d4d0c4', { cover: true });
  s.detail([icx, 0.55, iz0 + 0.03], [iw, 1.1, 0.02], '#9ea19c', { cover: true });
  s.detail([ix0 + 0.03, 0.55, 0], [0.02, 1.1, idepth], '#9ea19c', { cover: true });
  s.detail([ix1 - 0.03, 0.55, 0], [0.02, 1.1, idepth], '#9ea19c', { cover: true });
  s.detail([icx, ceiling - 0.015, 0], [iw, 0.02, idepth], '#dedad0', { cover: true });
  for (const bx of [x0 + 1.85, x0 + 4.9]) {
    s.detail([bx, 0.025, 1.6], [1.0, 0.004, 1.4], '#77797a');
    s.detail([bx, 0.06, -0.95], [1.5, 0.12, 0.2], '#b9b3a6');
  }
  s.detail([x0 + 3.375, 0.028, 1.6], [0.1, 0.012, 5.2], '#d9d3c2');
  // Shelving: an open rack (uprights and boards) holding boxes and cans, one collider for the whole rack.
  const [rx, rz, rl] = [x0 + 0.45, -3.5, 4];
  for (const dz of [-rl / 2 + 0.03, 0, rl / 2 - 0.03]) for (const dx of [-0.22, 0.22]) s.detail([rx + dx, 1, rz + dz], [0.04, 2, 0.04], '#5d6266', { tag: 'shelving' });
  for (const y of [0.3, 0.9, 1.5, 1.98]) s.detail([rx, y, rz], [0.5, 0.03, rl], '#9a9da0');
  for (const y of [0.3, 0.9, 1.5]) for (let k = 0; k < 5; k++) {
    const tall = 0.2 + random() * 0.2;
    s.detail([rx + 0.02, y + 0.015 + tall / 2, rz - 1.6 + k * 0.8], [0.4, tall, 0.45 + random() * 0.2],
      pick(random, ['#b08a5a', '#c9c9c4', '#b84a3a', '#3f6f9e', '#a37b4d', '#d9c39a']));
  }
  s.collider([rx, 1, rz], [0.5, 2, rl]);
  s.detail([x0 + 3.3, 0.45, zb + 0.55], [2.4, 0.9, 0.75], '#7a5a44', { solid: true, tag: 'workbench' });
  s.detail([x0 + 3.3, 1.65, zb + 0.16], [2.2, 1.0, 0.04], '#c4a77d', { tag: 'tool-board' });
  for (let k = 0; k < 7; k++) {
    const tx = x0 + 2.4 + k * 0.3, long = k % 3 === 1;
    s.detail([tx, long ? 1.6 : 1.72, zb + 0.19], [long ? 0.06 : 0.04, long ? 0.5 : 0.3, 0.025], k % 2 ? '#b8452f' : '#3a3f44');
  }
  s.detail([x0 + 3.3, 1.95, zb + 0.19], [0.6, 0.12, 0.025], '#3a3f44');
  s.detail([x0 + 1.3, 0.5, zb + 0.45], [0.75, 1.0, 0.5], '#b23b2e', { solid: true, tag: 'tool-chest' });
  for (const y of [0.3, 0.55, 0.8]) s.detail([x0 + 1.3, y, zb + 0.71], [0.68, 0.02, 0.02], '#5a1d17');
  for (const [tx, count] of [[x0 + 5.2, 4], [x0 + 5.95, 3]]) {
    for (let k = 0; k < count; k++) {
      s.detail([tx, 0.105 + k * 0.215, zb + 0.6], [0.66, 0.2, 0.66], '#4a4541', { yaw: k * 0.4, tag: 'tyres' });
      s.detail([tx, 0.105 + k * 0.215, zb + 0.6], [0.6, 0.212, 0.6], '#625c57', { yaw: k * 0.4 + 0.785 });
    }
    s.detail([tx, count * 0.215 + 0.005, zb + 0.6], [0.34, 0.02, 0.34], '#8b9096', { yaw: (count - 1) * 0.4 });
  }
  s.collider([x0 + 5.575, 0.45, zb + 0.6], [1.45, 0.9, 0.7]);
  for (const side of [-1, 1]) s.detail([x0 + 3.4 + side * 2.75, 1.25, zf - 0.2], [0.1, 2.5, 0.1], DARK_METAL);
  s.detail([x0 + 3.4, 2.7, zf - 0.36], [5.6, 0.42, 0.42], '#6f7a80');
  for (const z of [-4, 0, 4]) {
    s.detail([x0 + 3.3, ceiling - 0.05, z], [2.6, 0.06, 0.42], DARK_METAL);
    s.lit([x0 + 3.3, ceiling - 0.095, z], [2.4, 0.03, 0.26], '#f3f7ff', L.garage);
    s.pool([x0 + 3.3, 0.04, z], 3.4, '#eef3ff', L.garage, { level: 0.28 });
  }
  s.cell(`${id}:garage`, [x0 + 3.3, storey / 2, 0], [6.5, storey, 12.6], [`${id}:garage-door`], { light: L.garage });
  // Stored cars stand nose to the door (yaw 0 faces the street), so a retrieved car drives straight out.
  d.garages.push({ id, kind: 'safehouse', label, slots: [
    { id: 'bay-1', kind: 'car', at: [x0 + 1.85, 0, 1.6], yaw: 0 }, { id: 'bay-2', kind: 'car', at: [x0 + 4.9, 0, 1.6], yaw: 0 }],
  tiers: [{ slots: 2, price: 0 }], owned: true, door: `${id}:garage-door`, entry: [x0 + 3.4, 0, zf + 3], cell: `${id}:garage` });
  return d;
}

export const GENERATORS = Object.freeze({
  'storefront-row': storefrontRow,
  'gas-station': gasStation, motel, 'parking-garage': parkingGarage, 'lockup-garage': lockupGarage,
  'garage-warehouse': garageWarehouse, 'safehouse-garage': safehouseGarage,
});

export function generate(archetype, id, options) {
  const make = GENERATORS[archetype];
  if (!make) throw new RangeError(`No generator for archetype ${archetype}`);
  return make(id, options);
}
