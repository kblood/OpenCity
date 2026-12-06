// Real-size generators (R7-3), part 2: motel, parking structure, lock-up row, warehouse. Lot space, metres, +z = street.
// Every wall, opening, pane and door comes from the facade spec through envelope() (real-envelope.js).
import { createShell, emptyDescriptor } from './grammar.js';
import { DOORS, PARKING, STOREY } from './real-scale.js';
import { bay, evenBays, face, facadeSpec, row, windowBay } from './real-facade.js';
import { envelope, roofEdge } from './real-envelope.js';
import { C, PI, STOCK, STUCCO, TRIM, ceilingLight, driveways, leaf, paved, pick, realDescriptor, slot, wallPack, shutterGlow } from './real-parts.js';

const F = 0.001;
const stripes = (s, x0, x1, step, z, len, y = 0.016) => { for (let x = x0; x <= x1 + F; x += step) paved(s, [x, y, z], [0.12, 0.012, len], C.PAINT); };

/**
 * Motel on a 60 x 45 m lot (R7 §3.3): an L of two-storey room wings (4.0 x 8.2 m rooms, 3.1 m floors, galleries 1.5 m deep)
 * round a car court, a 14 x 9.5 m office at the street corner, a fenced pool and a blade pylon. Tier A: the office and room 1
 * are full interiors; the other rooms are exterior, their doors flat leaves.
 */
export function motelReal(id, { random, name, kerb = 0.16, edge = 25.5 }) {
  const d = emptyDescriptor(id, 'motel-real');
  const s = createShell(d);
  const wall = pick(random, STUCCO), accent = pick(random, TRIM), doorColor = pick(random, TRIM.filter(c => c !== accent));
  const H = STOREY.residential, OH = STOREY.mixed;
  const L = { sign: `${id}:sign`, office: `${id}:office`, walk: `${id}:walkway`, rooms: `${id}:rooms`, pool: `${id}:pool`, room: `${id}:room-1` };
  s.light(L.sign, 'sign', { business: L.office }); s.light(L.office, 'interior', { business: L.office }); s.light(L.walk, 'walkway');
  s.light(L.rooms, 'window'); s.light(L.pool, 'pool'); s.light(L.room, 'interior', { property: L.room });
  paved(s, [0, 0.006, 0], [60, 0.012, 45], C.ASPHALT);
  driveways(s, [-5, 21], edge, kerb, 9);
  // Room bays, 4.0 m: door and window alternate side to side, so doors stand in pairs as on a real motel.
  const roomBays = (i, floor, wingId) => {
    const door = bay('entrance', 0.95, { use: 'residential', color: doorColor, ...(wingId === 'a' && floor === 0 && i === 0 ? { door: `${id}:room-1-door` } : {}) });
    const win = windowBay(3.05, { win: 1.8, sill: 0.9, head: 2.3, card: 'hotel' });
    return i % 2 ? [win, door] : [door, win];
  };
  const wingRows = wingId => count => [0, 1].map(floor => row(floor ? 'upper' : 'ground', { y0: floor * H, y1: (floor + 1) * H, storeys: [floor, floor + 1] },
    Array.from({ length: count }, (_, i) => roomBays(i, floor, wingId)).flat()));
  const back = (len, x, z, yaw, win = 0.9) => face('back', { origin: [x, z], yaw, length: len, height: 2 * H }, [row('floors', { y0: 0, y1: H, storeys: [0, 2], repeat: 2 },
    evenBays(len, 4, (i, w) => windowBay(w, { win, sill: 1.5, head: 2.3, card: 'dark' })))]);
  const blank = (fid, len, x, z, yaw) => face(fid, { origin: [x, z], yaw, length: len, height: 2 * H }, [row('floors', { y0: 0, y1: H, storeys: [0, 2], repeat: 2 }, [bay('blank', len)])]);
  const officeWin = w => windowBay(w, { win: w - 0.4, sill: 0.9, head: 2.4, card: 'lobby', glow: true });
  const faces = [
    face('a-court', { origin: [-20, -11], yaw: 0, length: 48, height: 2 * H }, wingRows('a')(12)),
    { ...back(56, 28, -19.2, PI), id: 'a-back' }, { ...blank('a-west', 8.2, -28, -19.2, -PI / 2) }, { ...blank('a-east', 8.2, 28, -11, PI / 2) },
    face('b-court', { origin: [-20, 9], yaw: PI / 2, length: 20, height: 2 * H }, wingRows('b')(5)),
    { ...back(20, -28, -11, -PI / 2), id: 'b-west' },
    face('office-street', { origin: [-28, 18.5], yaw: 0, length: 14, height: OH }, [row('ground', { y0: 0, y1: OH, storeys: [0, 1] }, [bay('blank', 1.0),
      officeWin(2.4), bay('blank', 0.45), officeWin(2.4), bay('entrance', 1.9, { use: 'storefront', door: `${id}:office-door`, glazing: { head: 2.2 } }),
      officeWin(2.2), bay('blank', 0.45), officeWin(2.2), bay('blank', 1.0)])]),
    face('office-east', { origin: [-14, 18.5], yaw: PI / 2, length: 9.5, height: OH }, [row('ground', { y0: 0, y1: OH, storeys: [0, 1] },
      [bay('blank', 2), windowBay(3.5, { win: 2.4, sill: 0.9, head: 2.4, card: 'lobby', glow: true }), bay('blank', 4)])]),
    face('office-west', { origin: [-28, 9], yaw: -PI / 2, length: 9.5, height: OH }, [row('ground', { y0: 0, y1: OH, storeys: [0, 1] }, [bay('blank', 9.5)])]),
    face('office-back', { origin: [-14, 9], yaw: PI, length: 14, height: OH }, [row('ground', { y0: 0, y1: OH, storeys: [0, 1] }, [bay('blank', 14)])]),
  ];
  // The first two faces of wing A's court side start at x -20: the corner block (x -28..-20) is service and has no court door.
  envelope(s, id, faces, { wall, light: L.rooms, random, lit: 0.7, litBand: 0.6,
    doorExtra: b => (b.door === `${id}:room-1-door` ? { hinge: -1, lock: 'owner', property: L.room, radius: 1.8, color: doorColor }
      : { lock: 'hours', business: L.office, radius: 2.2, color: '#8fb0ba', glass: true }) });
  s.wall(-28, -11, -20, -11, 0, 2 * H, 0.25, wall);
  // Floors and roofs (one L slab) with parapets only on the outside edges.
  for (const [a, b, c, e] of [[-28, -19.2, 28, -11], [-28, -11, -20, 9]]) { s.slab(a + 0.1, c - 0.1, b + 0.1, e - 0.1, H, 0.3, C.CONCRETE); s.slab(a - 0.1, c + 0.1, b - 0.1, e + 0.1, 2 * H + 0.3, 0.3, C.CONCRETE); }
  for (const [a, b, c, e] of [[-28, -19.2, 28, -19.2], [-28, -19.2, -28, 9], [28, -19.2, 28, -11], [-20, -11, 28, -11], [-20, -11, -20, 9], [-28, 9, -20, 9]]) s.rail(a, b, c, e, 2 * H + 0.3, 0.9, wall, 0.25);
  // Galleries along both court faces (1.5 m deep, guard 1.07 m), posts every 4 m, one stair at the east end.
  const gal = [[-20, 29.7, -11, -9.5], [-20, -18.5, -9.5, 9]];
  for (const [a, c, b, e] of gal) { s.slab(a, c, b, e, H, 0.25, '#d8d3c6'); s.trim([(a + c) / 2, 2 * H + 0.05, (b + e) / 2], [c - a + 0.2, 0.3, e - b + 0.2], accent); }
  // Guard: 50 mm posts every 1.1 m, a top rail at 1.07 m and a mid rail, with an invisible collider so it blocks the way.
  for (const [a, b, c, e] of [[-20, -9.5, 29.7, -9.5], [-18.5, -9.5, -18.5, 9]]) {
    const len = Math.hypot(c - a, e - b), n = Math.round(len / 1.1);
    for (let i = 0; i <= n; i++) s.trim([a + (c - a) * i / n, H + 0.535, b + (e - b) * i / n], [0.05, 1.07, 0.05], '#7f8c94');
    for (const y of [1.07, 0.55]) s.trim([(a + c) / 2, H + y, (b + e) / 2], [Math.abs(c - a) + 0.05, 0.05, Math.abs(e - b) + 0.05], '#7f8c94');
    s.collider([(a + c) / 2, H + 0.55, (b + e) / 2], [Math.abs(c - a) + 0.1, 1.1, Math.abs(e - b) + 0.1]);
  }
  for (let x = -16; x <= 28; x += 4) s.box([x, H / 2, -9.6], [0.22, H, 0.22], '#e7e1d3');
  for (let z = -6; z <= 8; z += 4) s.box([-18.6, H / 2, z], [0.22, H, 0.22], '#e7e1d3');
  s.stairs(29.0, 1.2, -1.6, 0, -9.5, H, C.CONCRETE, '#8f8b82');
  s.collider([29.7, H / 2 + 0.6, -5.6], [0.1, H + 1.2, 8]);
  const sp = -Math.atan2(H, 7.9);
  for (const x of [28.35, 29.65]) { s.trim([x, H / 2 + 0.95, -5.55], [0.06, 0.06, Math.hypot(7.9, H)], '#9aa3a7', { pitch: sp }); s.trim([x, H / 2 + 0.2, -5.55], [0.14, 0.3, Math.hypot(7.9, H)], '#7f8c94', { pitch: sp }); s.box([x, 0.55, -1.7], [0.08, 1.1, 0.08], '#9aa3a7'); s.box([x, H + 0.55, -9.6], [0.08, 1.1, 0.08], '#9aa3a7'); }
  for (const x of [28.35, 29.65]) for (let i = 1; i < 6; i++) {   // stair guard: 50 mm posts every 1.3 m up the flight, a mid rail
    const t = i / 6;
    s.trim([x, H * t + 0.5, -1.6 + (-9.5 + 1.6) * t], [0.05, 1.0, 0.05], '#7f8c94');
  }
  for (const x of [28.35, 29.65]) s.trim([x, H / 2 + 0.55, -5.55], [0.05, 0.05, Math.hypot(7.9, H)], '#7f8c94', { pitch: sp });
  s.slab(27.7, 30.0, -10.0, -9.4, H, 0.25, '#d8d3c6');
  for (let x = -16; x < 28; x += 4) { s.lit([x + 2, H - 0.14, -10.3], [0.6, 0.1, 0.16], '#ffe2b0', L.walk); s.pool([x + 2, 0.04, -10.3], 1.9, '#ffe2b0', L.walk, { level: 0.6 }); s.pool([x + 2, 0.04, -7.2], 2.8, '#ffe2b0', L.walk, { level: 0.35 }); }
  // Wall units under the windows of every third room, on both floors.
  for (let i = 0; i < 12; i++) if (i % 3 === 0) for (let f = 0; f < 2; f++) s.trim([-20 + i * 4 + (i % 2 ? 1.525 : 2.475), f * H + 0.5, -10.93], [0.95, 0.42, 0.2], '#d7d0c0');
  // Partitions between rooms (the interiors behind them are R7-4's interior-mapped cards).
  for (let x = -16; x < 28; x += 4) s.wall(x, -19.2, x, -11, 0, 2 * H, 0.18, '#efe8da');
  for (let z = -7; z < 9; z += 4) s.wall(-28, z, -20, z, 0, 2 * H, 0.18, '#efe8da');
  // Room 1 (x -20..-16, z -19.2..-11): bed, desk, bathroom; the property a safehouse can rent.
  s.detail([-18, 0.012, -15.1], [3.7, 0.02, 7.8], '#6f5a62', { cover: true });
  s.detail([-18, H - 0.012, -15.1], [3.7, 0.02, 7.8], '#f3efe6', { cover: true });
  s.wall(-20, -17.0, -16, -17.0, 0, 2.6, 0.12, '#efe8da', [{ from: 2.6, to: 3.5, bottom: 0, top: 2.1 }]);
  s.detail([-18.6, 0.3, -14.5], [1.9, 0.6, 2.1], '#e9e4dc', { solid: true, tag: 'bed' });
  s.detail([-18.6, 0.62, -15.3], [1.7, 0.1, 0.5], '#f4f0e8'); s.detail([-18.6, 0.61, -14.0], [1.95, 0.06, 1.2], doorColor);
  s.detail([-16.4, 0.42, -14.0], [0.45, 0.85, 1.4], '#7b5a45', { solid: true }); s.detail([-16.45, 1.2, -14.0], [0.12, 0.5, 0.8], '#1c2226', { tag: 'tv' });
  s.detail([-19.4, 0.45, -18.4], [0.8, 0.9, 0.55], '#e8eef0', { solid: true });
  ceilingLight(s, -18, H - 0.1, -13.2, L.room, { width: 0.8, depth: 0.8, pool: 2.4, level: 0.4 });
  s.cell(L.room, [-18, H / 2, -15.1], [3.7, H, 7.8], [`${id}:room-1-door`]);
  // Office: counter, key board, sofa, ceiling.
  s.detail([-21.0, 0.012, 13.75], [13.5, 0.02, 9.0], '#b9a68c', { cover: true });
  s.detail([-21.0, OH - 0.012, 13.75], [13.5, 0.02, 9.0], '#f3efe6', { cover: true });
  s.detail([-17.0, 0.55, 13.0], [4.0, 1.1, 0.8], '#6b4b3a', { solid: true }); s.detail([-17.0, 1.13, 13.0], [4.1, 0.06, 0.9], '#2f3638');
  s.detail([-26.2, 0.45, 16.4], [1.8, 0.9, 0.8], '#4c6b78', { solid: true, tag: 'sofa' });
  s.detail([-17.0, 1.5, 9.4], [3.0, 1.5, 0.3], '#5a4b43', { tag: 'key-board' });
  for (const x of [-25, -21, -17]) ceilingLight(s, x, OH, 13.5, L.office, { width: 1.8, depth: 0.5, pool: 3.2, level: 0.32 });
  s.slab(-28.4, -13.6, 9, 20.2, OH + 0.3, 0.3, '#d5d2cb'); s.trim([-21, OH + 0.15, 20.25], [14.8, 0.55, 0.1], accent);
  s.sign(`${id}:office-sign`, 'OFFICE', [-20.8, OH + 0.8, 18.9], [2.6, 0.6, 0.08], { light: L.sign, background: accent });
  s.cell(L.office, [-21.0, OH / 2, 13.75], [13.5, OH, 9.0], [`${id}:office-door`]);
  // Pool court: 11 x 5.5 m pool set flush in a 15 x 9 m deck, picket fence with a gate gap on the car side, loungers and an umbrella.
  paved(s, [8, 0.03, 8], [15, 0.04, 9], '#d9d3c4');
  s.lit([8, 0.056, 8], [11, 0.02, 5.5], '#5fc9e0', L.pool, { level: 1, water: true });
  s.pool([8, 0.08, 8], [6.4, 3.6], '#7fe0f0', L.pool, { level: 0.55 });
  for (const [x, z, w, dd] of [[8, 5.15, 11.5, 0.22], [8, 10.85, 11.5, 0.22], [2.35, 8, 0.22, 5.7], [13.65, 8, 0.22, 5.7]]) s.trim([x, 0.062, z], [w, 0.03, dd], '#f2eee2');
  const fence = [[0.5, 3.5, 15.5, 3.5], [0.5, 12.5, 7.0, 12.5], [9.0, 12.5, 15.5, 12.5], [0.5, 3.5, 0.5, 12.5], [15.5, 3.5, 15.5, 12.5]];
  for (const [a, b, c, e] of fence) {
    const len = Math.hypot(c - a, e - b), n = Math.max(1, Math.round(len / 1.6));
    for (let i = 0; i <= n; i++) s.trim([a + (c - a) * i / n, 0.6, b + (e - b) * i / n], [0.06, 1.2, 0.06], '#d5d9dc');
    for (const y of [0.25, 1.1]) s.trim([(a + c) / 2, y, (b + e) / 2], [Math.abs(c - a) + 0.06, 0.05, Math.abs(e - b) + 0.06], '#d5d9dc');
    s.collider([(a + c) / 2, 0.6, (b + e) / 2], [Math.abs(c - a) + 0.1, 1.2, Math.abs(e - b) + 0.1]);
  }
  for (const x of [3, 5]) s.trim([x, 0.22, 11.8], [0.7, 0.35, 1.9], '#efe9dc', { tag: 'lounger' });
  s.trim([12, 1.2, 11.5], [0.07, 2.4, 0.07], '#d5d2cb'); s.trim([12, 2.4, 11.5], [2.4, 0.06, 2.4], accent, { yaw: PI / 4 });
  for (const [lx, lz] of [[-5, -2], [10, -2], [24, -2]]) { s.box([lx, 3.0, lz], [0.16, 6, 0.16], '#4a5258'); s.lit([lx, 6.05, lz], [0.8, 0.12, 0.4], '#fff6e4', L.walk); s.pool([lx, 0.03, lz], 7, '#ffe2b0', L.walk, { level: 0.3 }); }
  stripes(s, -28, 28, 2.7, -6.75, 5.5);
  // Blade pylon (9 m): name over VACANCY, turned a little to the road.
  const [px, pz] = [-13, 20.6];
  s.box([px, 4.5, pz], [0.4, 9, 0.4], C.METAL); s.trim([px, 7.9, pz], [5.6, 3.6, 0.5], accent);
  s.sign(`${id}:pylon`, name, [px, 8.7, pz + 0.27], [5.2, 1.5, 0.04], { light: L.sign, background: '#22436a', color: '#ffe6b0', style: 'neon' });
  s.sign(`${id}:pylon-vacancy`, 'VACANCY', [px, 7.0, pz + 0.27], [4.0, 1.1, 0.04], { light: L.sign, background: '#22436a', color: '#ff7a8a', style: 'neon' });
  // Hooks (B10 binds): the office business and a rentable room.
  s.business(slot('office', id, 'motel-office', name, {
    interior: { center: [-21.0, OH / 2, 13.75], size: [13.5, OH, 9.0], yaw: 0 },
    entrances: [{ door: `${id}:office-door`, position: [-20.8, 0, 20.6], yaw: PI }],
    counters: [{ id: 'desk', position: [-17.0, 0, 14.3], yaw: PI, staff: [-17.0, 0, 12.0] }],
    queue: [[-17.0, 0, 15.2], [-17.0, 0, 16.1]], staff: [{ id: 'desk-clerk', role: 'clerk', position: [-17.0, 0, 12.0], yaw: 0 }],
    seats: [{ id: 'sofa', position: [-26.2, 0, 16.4], yaw: PI }],
    robbery: { anchor: [-17.0, 0, 14.4], register: [-18.0, 1.2, 13.0], safe: null, alarm: [-27.5, 2.4, 9.4] }, lights: [L.office, L.sign] }));
  d.properties.push({ id: L.room, kind: 'rent', label: `${name}, room 1`, rentPerDay: 120, safehouse: true, bed: [-18.6, 0, -14.5], door: `${id}:room-1-door`, garage: L.room, cell: L.room });
  d.garages.push({ id: L.room, kind: 'lot', label: `${name}, room 1 parking`, property: L.room, slots: [{ id: 'stall-1', kind: 'car', at: [-18, 0, -6.75], yaw: PI }], tiers: [{ slots: 1, price: 0 }], entry: [-18, 0, -2] });
  s.spawn(`${id}:desk-clerk`, 'staff', [-17.0, 0, 12.0], 0, { business: L.office });
  for (const x of [-10, 6, 18]) s.spawn(`${id}:resident-${x}`, 'resident', [x, 0, -10.4], 0);
  const storeys = [{ use: 'room', height: H }, { use: 'room', height: H }];
  const facade = facadeSpec({ style: 'stucco-band', palette: { wall, trim: accent, accent: doorColor, glass: '#41575f', roof: '#9a978f' }, storeys, faces,
    trims: { parapet: { height: 0.9 }, gallery: { y: H, depth: 1.5, guard: 1.07 }, plinth: { height: 0.3 } }, night: { windowLit: { room: 0.45 } },
    notes: 'Wing A faces: a-court a-back a-west a-east; wing B: b-court b-west; the office is one storey of 3.5 m.' });
  d.name = name;
  return realDescriptor(d, { enterable: 'full', lot: [60, 45], building: [56, 8.2], storeys, facade,
    plan: { entrance: [-20.8, 18.5], shape: 'L', rooms: 17 * 2 - 2, roomSize: [4.0, 8.2], office: [14, 9.5], wings: { a: [56, 8.2], b: [8, 20] }, pool: [11, 5.5] } });
}

/**
 * Parking structure on a 36.6 m module: two 18.3 m bays (5.5 stall + 7.3 aisle + 5.5 stall), seven 8.1 m column bays long,
 * a 3.6 m ground storey and three 3.2 m decks under a roof deck. Every deck is flat; one 7.3 m ramp stack (15 % grades, 21 m
 * long) climbs through holes in the east bay's aisle, the stairs through the west bay. Tier A: the ground deck is a cell.
 */
export function parkingGarageReal(id, { random, name, kerb = 0.16, edge = 33 }) {
  const d = emptyDescriptor(id, 'parking-garage-real');
  const s = createShell(d);
  const accent = pick(random, ['#2e4a73', '#2f7f86', '#d9664f']), wall = '#c9c5bb', conc = '#bdb9ae';
  const H = STOREY.parking, G = 3.6, N = 4, W = PARKING.structureModule, LEN = 56.7, hw = W / 2, hl = LEN / 2;
  const Y = Array.from({ length: N + 1 }, (_, k) => (k === 0 ? 0 : G + (k - 1) * H));   // deck tops: ground, three decks, roof deck
  const TOP = Y[N];
  const L = { sign: `${id}:sign`, deck: `${id}:deck`, stair: `${id}:stair` };
  s.light(L.sign, 'sign', { business: `${id}:parking` }); s.light(L.deck, 'canopy'); s.light(L.stair, 'walkway');
  paved(s, [0, 0.006, 0], [42, 0.012, 62], C.ASPHALT);
  const xi = -hw + W / 4, lanes = [xi - 2.25, xi + 2.25];   // entry lane, exit lane: 3.3 m lanes either side of the ticket island
  driveways(s, lanes, edge - 2, kerb, 4.4);
  const pier = 0.25;
  const open = (len, sill = 1.07) => evenBays(len, len === W ? W / 4 : 8.1, (i, w) => bay('open', w, { sill, pier, beam: 0.4 }));
  const groundStreet = [bay('open', W / 4, { sill: 0, pier, beam: 0.4 }), bay('open', W / 4, { sill: 0, pier, beam: 0.4 }), bay('open', W / 4, { sill: 0, pier, beam: 0.4 }), bay('open', W / 4, { sill: 0, pier, beam: 0.4 })];
  const upper = len => row('deck', { y0: G, y1: G + H, storeys: [1, N], repeat: N - 1 }, open(len));
  const groundRow = bays => row('ground', { y0: 0, y1: G, storeys: [0, 1] }, bays);
  const faces = [
    face('street', { origin: [-hw, hl], yaw: 0, length: W, height: TOP }, [groundRow(groundStreet), upper(W)]),
    face('east', { origin: [hw, hl], yaw: PI / 2, length: LEN, height: TOP }, [groundRow(open(LEN)), upper(LEN)]),
    face('back', { origin: [hw, -hl], yaw: PI, length: W, height: TOP }, [groundRow(open(W)), upper(W)]),
    face('west', { origin: [-hw, -hl], yaw: -PI / 2, length: LEN, height: TOP }, [groundRow([bay('entrance', 1.4, { use: 'personal', door: `${id}:ped-door`, color: accent }), bay('blank', 2.2),
      ...evenBays(LEN - 3.6, 8.1, (i, w) => bay('open', w, { sill: 1.07, pier, beam: 0.4 }))]), upper(LEN)]),
  ];
  envelope(s, id, faces, { wall, thick: 0.3, doorExtra: () => ({ lock: 'never', radius: 2.2, color: '#8fb0ba', glass: true }) });
  // Decks: one slab per level, holes for the stairs (west bay, back end) and for the ramp stack (east bay aisle).
  const zA = hl - 2.0, zB = zA - 21,   // the ramp starts at the street end (low) and climbs away from it; the open ground bay shows it
     rx0 = hw / 2 - PARKING.aisle / 2, rx1 = hw / 2 + PARKING.aisle / 2;
  const stair = { x0: -hw + 0.4, x1: -hw + 1.6, z0: -hl + 2.2, z1: -hl + 7.7 };
  const rampHole = { x0: rx0, x1: rx1, z0: zB, z1: zA - 3.4 };
  const aisleW = -hw + PARKING.stall[1] + PARKING.aisle / 2;   // west aisle centre line
  for (let k = 1; k <= N; k++) {
    const y = Y[k];
    s.slab(-hw + 0.1, hw - 0.1, -hl + 0.1, hl - 0.1, y, 0.3, conc, [stair, rampHole]);
    // Stall stripes: 5.5 m deep, every 2.7 m, either side of both aisles (the ramp's zone stays clear).
    for (let z = -hl + 1.5; z < hl - 1; z += 2.7) {
      const clearOfRamp = z < zB - 0.3;
      for (const x of [-hw + 2.75, -2.75]) s.trim([x, y + 0.008, z], [5.5, 0.012, 0.1], C.PAINT);
      if (clearOfRamp) for (const x of [2.75, hw - 2.75]) s.trim([x, y + 0.008, z], [5.5, 0.012, 0.1], C.PAINT);
    }
    s.trim([aisleW, y + 0.008, 0], [0.12, 0.012, LEN - 0.4], '#d9b640');   // yellow aisle centre line
  }
  for (let k = 0; k < N; k++) {
    s.ramp(hw / 2, PARKING.aisle, zA, Y[k], zB, Y[k + 1], 0.35, conc);
    for (const x of [rx0 + 0.1, rx1 - 0.1]) s.trim([x, (Y[k] + Y[k + 1]) / 2 + 0.06, (zA + zB) / 2], [0.14, 0.12, Math.hypot(zB - zA, Y[k + 1] - Y[k])], '#ffffff', { pitch: Math.atan2(Y[k + 1] - Y[k], zA - zB) });
  }
  s.slab(-hw + 0.1, hw - 0.1, -hl + 0.1, hl - 0.1, 0.01, 0.2, '#a9a69d');
  for (let k = 0; k < N; k++) s.stairs(-hw + 1.0, 1.2, -hl + 2.2, Y[k], -hl + 7.7, Y[k + 1], C.CONCRETE, '#8f8b82');
  // Columns on stall boundaries (the 8.1 m grid, 2.7 m stalls in threes), full height; the ramp zone stays clear.
  for (const x of [-hw + 5.5, -5.5, 5.5, hw - 5.5]) for (let j = 0; j <= 6; j++) {
    const z = -hl + 1.5 + j * 8.1 + 2.7 * 0;
    if (x > 0 && z > zB - 0.8) continue;
    s.box([x, TOP / 2, z], [0.45, TOP, 0.45], '#aaa69b');
  }
  // Guard walls round every deck's edge come from the facade (1.07 m spandrel); the roof deck gets its own 1.1 m parapet.
  s.rail(-hw, hl, hw, hl, TOP, 1.1, wall, 0.25); s.rail(hw, hl, hw, -hl, TOP, 1.1, wall, 0.25); s.rail(hw, -hl, -hw, -hl, TOP, 1.1, wall, 0.25); s.rail(-hw, -hl, -hw, hl, TOP, 1.1, wall, 0.25);
  // Street facade screening: accent fins every 1.2 m, each running from the deck slab below to the soffit above.
  for (let x = -hw + 0.6; x < hw; x += 1.2) for (let k = 1; k < N; k++) s.trim([x, Y[k] + (H - 0.3) / 2, hl + 0.2], [0.1, H - 0.3, 0.22], accent);
  // Soffits: a cool light-grey plate under every slab (the game's ground-bounce light would turn bare concrete brown).
  for (let k = 1; k <= N; k++) s.slab(-hw + 0.1, hw - 0.1, -hl + 0.1, hl - 0.1, Y[k] - 0.3, 0.02, '#98accb', [stair, rampHole], { solid: false });
  // Lighting. The ground deck keeps its soft pooled strips. Every upper deck gets long linear bar fixtures and a broad, even wash
  // made of thin emissive plates on its soffit and floor (no radial halo decals, so no round blobs on the underside).
  for (const x of [-hw + 4.5, -hw + 13.6, hw - 4.5]) for (let z = -hl + 4; z < hl; z += 8.1) {
    if (x > 0 && z > zB - 1) continue;
    ceilingLight(s, x, Y[1] - 0.4, z, L.deck, { width: 2.4, depth: 0.3, level: 0.2, strip: 0.5, wash: [7.2, 4.6], floor: Y[0], halo: [3.4, 3.4], ceiling: Y[1] - 0.3 });
  }
  for (let i = 0; i < 4; i++) {
    const x = -hw + (i + 0.5) * W / 4;
    ceilingLight(s, x, Y[1] - 0.4, hl - 1.6, L.deck, { width: 2.8, depth: 0.3, level: 0.2, strip: 0.5, wash: [6.5, 3.4], floor: Y[0], halo: [3.2, 2.6], ceiling: Y[1] - 0.3 });
  }
  const washBlocks = [   // regions of a deck clear of the stair and ramp holes: [x0, x1, z0, z1]
    [-hw + 1.7, rx0, -hl + 0.1, hl - 0.1], [rx1, hw - 0.1, -hl + 0.1, hl - 0.1], [rx0, rx1, zA - 3.4, hl - 0.1], [rx0, rx1, -hl + 0.1, zB],
    [-hw + 0.1, -hw + 1.7, -hl + 7.7, hl - 0.1], [-hw + 0.1, -hw + 1.7, -hl + 0.1, -hl + 2.2],
  ];
  const plate = (b, y, color, level) => s.lit([(b[0] + b[1]) / 2, y, (b[2] + b[3]) / 2], [b[1] - b[0], 0.006, b[3] - b[2]], color, L.deck, { level });
  const lines = [-hw + 4.5, -hw + 13.6, hw - 4.5];
  for (let k = 1; k < N; k++) {   // deck k: floor Y[k], ceiling Y[k + 1]
    const cy = Y[k + 1];
    for (const b of washBlocks) { plate(b, cy - 0.325, '#98accb', 0.07); plate(b, Y[k] + 0.003, conc, 0.045); }
    for (const x of lines) {   // a brighter band down each fixture line: the wash is strongest under the bars and fades to the sides
      s.lit([x, cy - 0.335, 0], [3.6, 0.006, LEN - 0.4], '#98accb', L.deck, { level: 0.1 });
      s.lit([x, Y[k] + 0.0035, 0], [3.2, 0.006, LEN - 0.4], conc, L.deck, { level: 0.07 });
    }
    for (let z = -hl + 4; z < hl; z += 8.1) for (const x of lines) {   // 6 m bar fixtures end to end with a gap at every column bay
      if ((x > 0 && z > zB - 1) || z > hl - 5) continue;   // the last bay is the street-edge row's, so the bars do not cross in a T
      s.trim([x, cy - 0.36, z], [0.34, 0.05, 6.2], '#3b4349');
      s.lit([x, cy - 0.395, z], [0.2, 0.03, 6.0], '#fff6e4', L.deck, { level: 0.7 });
    }
    for (let i = 0; i < 4; i++) {   // the street-edge row: four 5.6 m bars across the front
      const x = -hw + (i + 0.5) * W / 4;
      s.trim([x, cy - 0.36, hl - 1.6], [5.8, 0.05, 0.34], '#3b4349');
      s.lit([x, cy - 0.395, hl - 1.6], [5.6, 0.03, 0.2], '#fff6e4', L.deck, { level: 0.7 });
    }
  }
  // Roof deck: four 6 m pole lights at the edges, each with a visible lamp head, and two broad soft washes that overlap mid-deck.
  for (const x of [-15.5, 15.5]) for (const z of [-20, 20]) {
    s.box([x, TOP + 3, z], [0.16, 6, 0.16], '#4a5258');
    s.trim([x - Math.sign(x) * 0.6, TOP + 6.0, z], [1.2, 0.08, 0.1], '#4a5258');
    s.lit([x - Math.sign(x) * 1.1, TOP + 5.95, z], [1.0, 0.1, 0.3], '#fff6e4', L.deck, { level: 1 });
  }
  for (const z of [-14.5, 14.5]) for (const [r, lv] of [[[16.5, 13.5], 0.09], [[12.5, 10], 0.1], [[8, 6.5], 0.1]]) s.pool([0, TOP + 0.04, z], r, C.WARM, L.deck, { level: lv });
  // Entry plaza: ticket kiosk on an island between the two 3.3 m lanes, a 3 m barrier arm over each lane, painted arrows, the clearance sign.
  const zk = hl - 5;
  paved(s, [xi, 0.08, zk], [1.5, 0.16, 7.0], '#a9a69d');
  s.box([xi, 1.15, zk], [1.2, 2.3, 1.6], '#e8e2cf'); s.trim([xi, 2.35, zk], [1.6, 0.12, 2.0], accent);
  s.lit([xi, 1.55, zk + 0.82], [0.9, 0.6, 0.02], '#cfe6ff', L.sign, { level: 0.6 });
  for (const sgn of [-1, 1]) {
    const cx = xi + sgn * (0.75 + 1.5);
    s.trim([cx, 1.05, zk + 0.5], [3.0, 0.1, 0.1], '#c93d31');
    for (const o of [-1.0, 0, 1.0]) s.trim([cx + o, 1.05, zk + 0.5], [0.4, 0.105, 0.105], '#f4f0e6');
    s.box([xi + sgn * 0.8, 0.55, zk + 0.5], [0.16, 1.1, 0.16], '#c93d31');
  }
  for (const x of lanes) { paved(s, [x, 0.016, zk + 3.2], [0.3, 0.012, 2.2], C.PAINT); paved(s, [x, 0.016, zk + 4.5], [1.0, 0.012, 0.35], C.PAINT); }
  s.trim([0, TOP + 0.9, hl + 0.3], [W, 1.0, 0.3], accent);
  s.sign(`${id}:name`, name, [0, TOP + 0.9, hl + 0.5], [14, 0.9, 0.06], { light: L.sign, background: accent });
  s.sign(`${id}:entry`, 'ENTRY', [lanes[0], G - 0.35, hl + 0.2], [2.4, 0.5, 0.05], { light: L.sign, background: '#1f6b3c' });
  s.sign(`${id}:exit`, 'EXIT', [lanes[1], G - 0.35, hl + 0.2], [2.4, 0.5, 0.05], { light: L.sign, background: '#8f2a22' });
  s.sign(`${id}:clearance`, 'CLEARANCE 2.4 M', [xi, G - 0.9, hl + 0.2], [2.2, 0.4, 0.05], { light: L.sign, background: '#d9b640', color: '#1d2a36' });
  s.sign(`${id}:ramp-sign`, 'UPPER DECKS', [hw / 2, G - 0.35, hl + 0.2], [3.2, 0.5, 0.05], { light: L.sign, background: '#1f4e8c', color: '#ffffff' });
  s.cell(`${id}:ground`, [-hw / 2, G / 2, 0], [hw - 0.4, G, LEN - 0.4], [`${id}:ped-door`]);
  s.business(slot('parking', id, 'parking', name, { interior: { center: [-hw / 2, G / 2, 0], size: [hw - 0.4, G, LEN - 0.4], yaw: 0 },
    entrances: [{ door: `${id}:ped-door`, position: [-hw - 2.0, 0, -hl + 0.7], yaw: -PI / 2 }], lights: [L.deck, L.sign] }));
  for (let k = 0; k < 6; k++) d.slots.push({ id: `${id}:stall-${k}`, kind: 'car', at: [-hw + 2.75, 0, -hl + 5 + k * 2.7 * 2], yaw: PI / 2 });
  s.spawn(`${id}:guest`, 'resident', [-hw + 8, 0, 6], 0);
  const storeys = [{ use: 'parking', height: G }, ...Array.from({ length: N - 1 }, () => ({ use: 'parking', height: H }))];
  const facade = facadeSpec({ style: 'concrete-open', palette: { wall, trim: accent, accent, glass: '#41575f', roof: '#a9a69d' }, storeys, faces,
    trims: { parapet: { height: 1.1 }, band: { y: TOP, height: 1.0, color: accent }, fins: { spacing: 1.2, side: 'street' } }, night: { deckLit: 1 } });
  d.name = name;
  return realDescriptor(d, { enterable: 'full', lot: [42, 62], building: [W, LEN], storeys, facade,
    plan: { entrance: [lanes[0], hl], module: W, bays: [18.3, 18.3], columnGrid: [W / 4, 8.1], decks: N, stall: PARKING.stall, aisle: PARKING.aisle, stalls: N * 42, ramp: { width: PARKING.aisle, length: 21, grade: Math.round(H / 21 * 1000) / 1000 } } });
}

/**
 * A row of eight lock-up garages on a 28 x 12 m lot: 3.3 x 6.5 m units (self-storage and single-garage sizes), 2.9 m high
 * under a flat roof, a 2.9 x 2.4 m roll-up door each, a 5.5 m apron in front. Tier A: every unit is a rentable cell.
 */
export function lockupRowReal(id, { random, name, kerb = 0.16, edge = 11.5 }) {
  const d = emptyDescriptor(id, 'lockup-row-real');
  const s = createShell(d);
  const wall = pick(random, ['#cfc9bb', '#d9d2c0', '#c4cbc8']), accent = pick(random, TRIM);
  const N = 8, UW = 3.3, UD = 6.5, H = 2.9, x0 = -N * UW / 2, zb = -5.9, zf = zb + UD;
  const yard = `${id}:yard`;
  s.light(yard, 'walkway');
  paved(s, [0, 0.006, 0], [28, 0.012, 12], C.ASPHALT);
  paved(s, [0, 0.012, (zf + 6) / 2 + 0.2], [N * UW + 1, 0.01, 6 - zf], '#b7b3a8');
  driveways(s, [0], edge, kerb, 6);
  const unitOf = i => `${id}:unit-${i + 1}`;
  const doorBays = Array.from({ length: N }, (_, i) => bay('garage-door', UW, { use: 'lockup', door: `${unitOf(i)}-door`, doorKind: 'roller' }));
  const faces = [
    face('street', { origin: [x0, zf], yaw: 0, length: N * UW, height: H }, [row('ground', { y0: 0, y1: H, storeys: [0, 1] }, doorBays)]),
    face('east', { origin: [-x0, zf], yaw: PI / 2, length: UD, height: H }, [row('ground', { y0: 0, y1: H, storeys: [0, 1] }, [bay('blank', UD)])]),
    face('back', { origin: [-x0, zb], yaw: PI, length: N * UW, height: H }, [row('ground', { y0: 0, y1: H, storeys: [0, 1] }, [bay('blank', N * UW)])]),
    face('west', { origin: [x0, zb], yaw: -PI / 2, length: UD, height: H }, [row('ground', { y0: 0, y1: H, storeys: [0, 1] }, [bay('blank', UD)])]),
  ];
  envelope(s, id, faces, { wall, thick: 0.2, doorExtra: b => ({ lock: 'owner', property: b.door.replace('-door', ''), radius: 4, vehicle: true, color: '#9aa3a7' }) });
  for (let i = 1; i < N; i++) s.wall(x0 + i * UW, zb, x0 + i * UW, zf, 0, H, 0.15, wall);
  s.slab(x0 - 0.2, -x0 + 0.2, zb - 0.2, zf + 0.5, H + 0.2, 0.2, '#8f8b82');
  s.trim([0, H + 0.1, zf + 0.5], [N * UW + 0.4, 0.4, 0.1], accent);
  for (let i = 0; i < N; i++) {
    const cx = x0 + (i + 0.5) * UW, unit = unitOf(i);
    s.light(unit, 'interior', { property: unit });
    s.detail([cx, 0.012, (zb + zf) / 2], [UW - 0.3, 0.02, UD - 0.3], '#8d8a82', { cover: true });
    ceilingLight(s, cx, H - 0.1, (zb + zf) / 2, unit, { width: 1.2, depth: 0.2, pool: 2.4, level: 0.35 });
    s.sign(`${unit}-number`, String(i + 1), [cx, H - 0.18, zf + 0.12], [0.5, 0.3, 0.02], { background: C.PLAQUE, color: '#1d2a36' });
    s.cell(unit, [cx, H / 2, (zb + zf) / 2], [UW - 0.3, H, UD - 0.3], [`${unit}-door`]);
    d.properties.push({ id: unit, kind: 'rent', label: `${name}, unit ${i + 1}`, rentPerDay: 40, safehouse: false, bed: null, door: `${unit}-door`, garage: unit, cell: unit });
    d.garages.push({ id: unit, kind: 'lock-up', label: `${name}, unit ${i + 1}`, property: unit, slots: [{ id: 'bay', kind: 'car', at: [cx, 0, (zb + zf) / 2], yaw: PI }], tiers: [{ slots: 1, price: 0 }], entry: [cx, 0, zf + 3] });
    s.spawn(`${id}:tenant-${i + 1}`, 'resident', [cx, 0, zf + 2.2], PI);
  }
  for (let i = 0; i < N; i++) {   // one wall pack over every door; the shutter below it is built as lit grey slats, no wall decal
    const cx = x0 + (i + 0.5) * UW;
    wallPack(s, cx, H - 0.2, zf + 0.1, yard, { pool: 1.9, level: 0.36, reach: 1.7 });
    shutterGlow(s, cx, 0, DOORS.lockup.size[1], zf + 0.115, DOORS.lockup.size[0] - 0.1, yard, { top: 0.2 });
  }
  const storeys = [{ use: 'storage', height: H }];
  const facade = facadeSpec({ style: 'block-cmu', palette: { wall, trim: accent, accent, glass: '#41575f', roof: '#8f8b82' }, storeys, faces, trims: { parapet: { height: 0.2 } } });
  d.name = name;
  return realDescriptor(d, { enterable: 'full', lot: [28, 12], building: [N * UW, UD], storeys, facade, plan: { entrance: [x0 + UW / 2, zf], units: N, unit: [UW, UD], door: DOORS.lockup.size } });
}

/**
 * Distribution warehouse on a 104 x 190 m lot: a 96 x 150 m tilt-up shed (14,400 m2), 10.5 m eave with 9.75 m clear, a 12 m
 * two-bay office corner, twenty drive-in dock doors on the street side, a 37 m truck court with trailers backed to the doors.
 * Tier C: exterior only; the doors are flat leaves.
 */
export function warehouseReal(id, { random, name, kerb = 0.16, edge = 98 }) {
  const d = emptyDescriptor(id, 'warehouse-real');
  const s = createShell(d);
  const wall = pick(random, ['#cfcabf', '#c8cfcf', '#d6cfbd']), accent = pick(random, TRIM);
  const H = 10.5, BW = 96, BD = 150, [x0, x1, zb, zf] = [-BW / 2, BW / 2, -92, -92 + BD];
  const light = `${id}:yard`;
  s.light(light, 'walkway'); s.light(`${id}:sign`, 'sign'); s.light(`${id}:windows`, 'window');
  paved(s, [0, 0.006, 0], [104, 0.012, 190], C.ASPHALT);
  paved(s, [0, 0.01, zf + 18], [BW + 8, 0.01, 36], '#aaa79e');
  driveways(s, [-34, 34], edge, kerb, 12);
  const OFF = 12, dock = evenBays(BW - OFF - 1.0, 4.5, (i, w) => bay('loading-door', w, { use: 'loading', size: [3.05, 3.05], raise: 1.2, color: '#59636a' }));
  const glassOffice = { card: 'office', glazing: { inset: 0.04, sill: 0.45, head: 3.4 } };
  const streetGround = [bay('storefront', 4.8, glassOffice), bay('entrance', 2.4, { use: 'lobby', glazing: { head: 3.4 } }), bay('storefront', 4.8, glassOffice), ...dock, bay('blank', 1.0)];
  const faces = [
    face('street', { origin: [x0, zf], yaw: 0, length: BW, height: H }, [row('ground', { y0: 0, y1: 4.5, storeys: [0, 1] }, streetGround),
      row('upper', { y0: 4.5, y1: H, storeys: [0, 1] }, [...evenBays(OFF, 1.5, (i, w) => bay('ribbon', w, { card: 'office', mull: true, glazing: { inset: 0.04, sill: 0.4, head: 3.6 } })), bay('blank', BW - OFF)])]),
    face('east', { origin: [x1, zf], yaw: PI / 2, length: BD, height: H }, [row('ground', { y0: 0, y1: 4.5, storeys: [0, 1] }, [bay('blank', 30), bay('entrance', 1.2, { use: 'personal', color: '#5b6670' }), bay('blank', BD - 31.2)]),
      row('upper', { y0: 4.5, y1: H, storeys: [0, 1] }, [bay('blank', BD)])]),
    face('back', { origin: [x1, zb], yaw: PI, length: BW, height: H }, [row('ground', { y0: 0, y1: 4.5, storeys: [0, 1] }, [bay('blank', BW)]), row('upper', { y0: 4.5, y1: H, storeys: [0, 1] }, [bay('blank', BW)])]),
    face('west', { origin: [x0, zb], yaw: -PI / 2, length: BD, height: H }, [row('ground', { y0: 0, y1: 4.5, storeys: [0, 1] }, [bay('blank', 60), bay('entrance', 1.2, { use: 'personal', color: '#5b6670' }), bay('blank', BD - 61.2)]),
      row('upper', { y0: 4.5, y1: H, storeys: [0, 1] }, [bay('blank', BD)])]),
  ];
  envelope(s, id, faces, { wall, thick: 0.3, light: `${id}:windows`, lit: 0.3, litBand: 0.3 });
  s.slab(x0 - 0.1, x1 + 0.1, zb - 0.1, zf + 0.1, H + 0.3, 0.3, '#8f8b82');
  for (const [a, b, c, e] of [[x0, zb, x1, zb], [x0, zf, x1, zf], [x0, zb, x0, zf], [x1, zb, x1, zf]]) s.rail(a, b, c, e, H + 0.3, 1.2, wall, 0.3);
  // The 7.3 m tilt-up panel joints are R7-4's (facade.trims.panelJoint); only the painted cap band is geometry.
  s.trim([0, H - 0.5, zf + 0.17], [BW, 1.0, 0.04], accent);
  s.light(`${id}:dock`, 'walkway');
  for (let i = 0; i < dock.length; i++) {
    const cx = x0 + OFF + dock[0].width * (i + 0.5);
    for (const sx of [-1, 1]) s.trim([cx + sx * 1.8, 1.25, zf + 0.35], [0.4, 0.8, 0.3], '#1d2124');          // dock bumpers either side of the leveller
    s.trim([cx, 1.15, zf + 0.5], [2.4, 0.08, 0.7], '#6f777d');                                                // dock leveller lip
    s.trim([cx, 0.6, zf + 0.17], [3.4, 1.2, 0.05], '#a9a69d');                                                // dock-high apron wall (1.2 m)
    wallPack(s, cx, 4.6, zf + 0.16, `${id}:dock`, { pool: 3.6, level: 0.34, reach: 2.6 });
    shutterGlow(s, cx, 1.2, 4.25, zf + 0.225, 2.95, `${id}:dock`, { color: '#8a949b', top: 0.22, bands: 6 });
    s.sign(`${id}:dock-${i + 1}`, String(i + 1), [cx, 5.3, zf + 0.2], [0.7, 0.45, 0.03], { background: '#f1ecdc', color: '#1d2a36' });
  }
  for (const [x, z] of [[-22.5, zf + 12], [4.5, zf + 12], [31.5, zf + 12], [-9, zf + 28], [18, zf + 28], [45, zf + 28]]) {   // yard pole lights, stacked pools for a soft falloff
    s.box([x, 5, z], [0.22, 10, 0.22], C.METAL); s.trim([x, 0.3, z], [0.5, 0.6, 0.5], '#9aa3a7'); s.trim([x, 10.0, z + 0.45], [0.12, 0.12, 0.9], C.METAL);
    s.trim([x, 10.1, z + 0.9], [1.5, 0.16, 0.5], C.DARK_METAL); s.lit([x, 10.0, z + 0.9], [1.4, 0.04, 0.42], '#f4f1ea', `${id}:dock`, { level: 0.9 });
    for (const [r, lv] of [[15, 0.08], [10, 0.09], [6, 0.1], [3, 0.1]]) s.pool([x, 0.03, z], r, '#e4ecff', `${id}:dock`, { level: lv });
  }
  // Rooftop units, a canopy over the office door, trailers backed to the doors, a guard shack at the gate.
  for (let k = 0; k < 8; k++) s.box([x0 + 14 + k * 10, H + 0.3 + 0.9, zf - 10 - (k % 2) * 6], [3.2, 1.8, 2.2], '#aeb5ba');
  s.slab(x0 + 5, x0 + 9, zf, zf + 2.4, 3.6, 0.2, '#8f8b82');
  const dw = dock[0].width;
  const bodies = ['#e9ebe8', '#dfe3e6', '#cfd8de', '#e6e0d0'], cabs = ['#b83a30', '#2f5d8c', '#e8e8e8'];
  for (let k = 0; k < 6; k++) {
    const x = x0 + OFF + dw * (1.5 + k * 3), z0 = zf + 1.0, len = 16.2, body = pick(random, bodies);
    s.box([x, 2.6, z0 + len / 2], [2.6, 2.75, len], body);                                     // box 2.75 m on a 1.25 m bed = 4.0 m overall
    s.trim([x, 1.4, z0 + len / 2], [2.64, 0.12, len + 0.02], '#8b9399');                       // lower rail
    s.trim([x, 3.9, z0 + len / 2], [2.64, 0.1, len + 0.02], '#b3bac0');                        // top rail
    s.box([x, 1.1, z0 + len / 2], [2.0, 0.25, len - 0.4], '#2b2f33');                          // frame
    s.trim([x, 2.7, z0 + 0.03], [2.4, 2.4, 0.06], '#c3c9ce');                                  // rear doors
    s.trim([x, 2.7, z0 + 0.04], [0.05, 2.4, 0.05], '#7b838a');
    s.trim([x, 0.8, z0 + 0.15], [2.3, 0.18, 0.2], '#2b2f33');                                  // rear bumper
    for (const sx of [-1, 1]) {
      for (const dz of [3.2, 4.5]) s.box([x + sx * 1.15, 0.5, z0 + dz], [0.28, 1.0, 1.0], '#1d2124');   // tandem axle wheels
      s.box([x + sx * 0.9, 0.55, z0 + 12.4], [0.14, 1.1, 0.14], '#4a5258');                   // landing legs
    }
    s.trim([x, 1.3, z0 + len / 2], [2.62, 0.9, 6.0], pick(random, ['#2f5d8c', '#b83a30', '#2f7f86', '#d9a441']), { tag: 'logo' });
    if (k % 3 === 1) {   // a tractor hitched to this one: cab, windscreen, fuel tank, wheels
      const cz = z0 + len + 1.6, cab = pick(random, cabs);
      s.box([x, 1.9, cz], [2.5, 2.7, 3.0], cab); s.trim([x, 2.55, cz + 1.52], [2.2, 1.0, 0.04], '#26343b'); s.trim([x, 3.0, cz - 0.4], [2.52, 0.1, 2.3], '#3c464b');
      s.box([x, 0.85, cz], [1.8, 0.4, 5.0], '#2b2f33');
      for (const sx of [-1, 1]) for (const dz of [-1.3, 0.9, 2.2]) s.box([x + sx * 1.15, 0.5, cz + dz], [0.34, 1.0, 1.0], '#1d2124');
      s.box([x + 1.45, 0.9, cz + 0.2], [0.5, 0.8, 1.2], '#9aa3a7');
    }
  }
  // Guard shack beside the inbound lane: 3 x 3 m, a glazed front and side, a flat roof with an overhang, a barrier arm.
  const [gx, gz] = [-25.4, zf + 36.5];
  s.box([gx, 1.4, gz], [3, 2.8, 3], '#d2cfc4'); s.slab(gx - 1.8, gx + 1.8, gz - 1.8, gz + 2.0, 3.1, 0.15, '#6f7a82');
  s.trim([gx, 1.6, gz + 1.52], [2.2, 1.2, 0.05], '#26343b'); s.trim([gx + 1.52, 1.6, gz], [0.05, 1.2, 2.0], '#26343b'); s.trim([gx - 0.8, 1.05, gz + 1.54], [0.7, 2.1, 0.05], '#4a5258');
  s.trim([gx - 3.6, 1.0, gz + 1.9], [4.6, 0.1, 0.1], '#c93d31'); s.trim([gx - 3.6, 1.0, gz + 1.9], [0.8, 0.105, 0.105], '#f4f0e6');
  for (let x = -44; x <= 44; x += 2.7) paved(s, [x, 0.016, zf + 30], [0.12, 0.012, 5.5], C.PAINT);
  s.pool([0, 0.03, zf + 6], [40, 3], '#e4ecff', light, { level: 0.3 });
  const storeys = [{ use: 'warehouse', height: H }];
  const facade = facadeSpec({ style: 'tilt-up', palette: { wall, trim: accent, accent, glass: '#41575f', roof: '#8f8b82' }, storeys, faces,
    trims: { parapet: { height: 1.2 }, band: { y: H - 1, height: 1.0, color: accent }, panelJoint: { spacing: 7.3 } }, roof: { kind: 'flat', parapet: 1.2 }, night: { dockLit: 1 },
    notes: 'Clear height 9.75 m under the roof structure; dock doors are drive-in leaves 3.66 x 4.27.' });
  d.name = name;
  return realDescriptor(d, { enterable: 'exterior', lot: [104, 190], building: [BW, BD], storeys, facade, plan: { entrance: [x0 + 4.8 + 1.2, zf], clear: 9.75, docks: dock.length, court: 36 } });
}
