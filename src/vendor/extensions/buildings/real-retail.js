// Real-size generators (R7-3), part 4: supermarket and strip centre. Lot space, metres, +z = street.
import { createShell, emptyDescriptor } from './grammar.js';
import { DOORS, PARKING, STOREY } from './real-scale.js';
import { bay, evenBays, face, facadeSpec, row } from './real-facade.js';
import { envelope } from './real-envelope.js';
import { C, PI, STOCK, STUCCO, TRIM, ceilingLight, driveways, paved, pick, realDescriptor, slot } from './real-parts.js';

/** Parking stalls (2.7 x 5.5 m, 90 degrees) in rows whose near edge is at z; rows `face` +z when dir = 1. */
function stallRows(s, x0, x1, zs, dir = 1) {
  for (const z of zs) {
    for (let x = x0; x <= x1 + 0.001; x += PARKING.stall[0]) paved(s, [x, 0.016, z + dir * PARKING.stall[1] / 2], [0.12, 0.012, PARKING.stall[1]], C.PAINT);
    paved(s, [(x0 + x1) / 2, 0.016, z], [x1 - x0, 0.012, 0.12], C.PAINT);
  }
}
function lamps(s, xs, zs, light) {
  for (const x of xs) for (const z of zs) {
    s.box([x, 4.5, z], [0.25, 9, 0.25], C.METAL); s.lit([x, 9.0, z], [1.4, 0.12, 0.5], '#f4f1ea', light, { level: 0.8 });
    for (const [r, lv] of [[13, 0.07], [9.5, 0.08], [6, 0.09], [3, 0.1]]) s.pool([x, 0.03, z], r, '#e4ecff', light, { level: lv });   // stacked discs: a soft falloff, not one hard disc
  }
}

/**
 * The supermarket building itself, at the rectangle [x0, x1] x [zb, zf]: used stand-alone and as the anchor of the strip centre.
 * `H` 5.5 m floor to floor, glazed entrance front with an in and an out slider pair, aisles 2.4 m between gondolas, six
 * checkouts, a cooler wall, a back-of-house wall. Tier A: one cell, staff and customers.
 */
function supermarketBuilding(s, d, id, [x0, x1, zb, zf], { random, name, wall, accent, L, lit = true }) {
  const H = 5.5, W = x1 - x0, D = zf - zb, CEIL = H - 0.6;
  const SL = DOORS.slider.size[0] + 0.06, side = (W - 4 - 2 * SL - 2.0 - 4) / 2;
  const glazed = w => evenBays(w, 2.8, (i, bw) => bay('storefront', bw, { card: 'shop', glazing: { inset: 0.04, sill: 0.45, head: 3.4 } }));
  const slider = (n) => bay('entrance', SL, { use: 'slider', door: `${id}:door-${n}`, doorKind: 'slide', glazing: { head: 2.9 } });
  const street = [bay('blank', 4), ...glazed(side), slider('in'), bay('storefront', 2.0, { card: 'shop', glazing: { inset: 0.04, sill: 0.45, head: 3.4 } }), slider('out'), ...glazed(side), bay('blank', 4)];
  const one = (fid, origin, yaw, n, bays) => face(fid, { origin, yaw, length: n, height: H }, [row('ground', { y0: 0, y1: H, storeys: [0, 1] }, bays)]);
  const faces = [
    one('street', [x0, zf], 0, W, street),
    one('east', [x1, zf], PI / 2, D, [bay('blank', D - 6.2), bay('entrance', 1.2, { use: 'personal', color: '#5b6670' }), bay('blank', 5)]),
    one('back', [x1, zb], PI, W, [bay('blank', 8), bay('loading-door', 4.6, { use: 'loading', color: '#9aa3a7' }), bay('blank', 6), bay('entrance', 1.2, { use: 'personal', door: `${id}:staff-door`, glazing: { head: 2.3 } }), bay('blank', W - 8 - 4.6 - 6 - 1.2)]),
    one('west', [x0, zb], -PI / 2, D, [bay('blank', D)]),
  ];
  envelope(s, id, faces, { wall, thick: 0.3, light: lit ? L.store : null, litBand: 0.42, doorExtra: b => (b.door === `${id}:staff-door` ? { lock: 'always', auto: false, color: '#5d6266' } : { lock: 'hours', business: `${id}:store`, radius: 3.2, glass: true, leaves: 2 }) });
  s.slab(x0 - 0.15, x1 + 0.15, zb - 0.15, zf + 0.15, H + 0.3, 0.3, C.CONCRETE);
  for (const [a, b, c, e] of [[x0, zb, x1, zb], [x0, zf, x1, zf], [x0, zb, x0, zf], [x1, zb, x1, zf]]) s.rail(a, b, c, e, H + 0.3, 1.0, wall, 0.25);
  s.trim([(x0 + x1) / 2, H + 0.8, zf + 0.17], [W + 0.2, 1.0, 0.08], accent);   // the sign sits on the parapet, above the canopy
  s.sign(`${id}:name`, name, [x0 + W * 0.5, H + 0.8, zf + 0.23], [Math.min(W * 0.5, 16), 0.85, 0.05], { light: L.sign, background: C.PLAQUE });
  s.trim([(x0 + x1) / 2, H - 0.45, zf + 0.14], [W + 0.2, 0.5, 0.08], accent);
  s.slab(x0 + 4, x1 - 4, zf, zf + 2.6, 4.1, 0.25, '#d5d2cb'); for (let x = x0 + 5; x < x1 - 4; x += 8) s.box([x, 2.05, zf + 2.4], [0.3, 4.1, 0.3], '#b7b3a8');
  for (let k = 0; k < 6; k++) s.box([x0 + 12 + k * ((W - 24) / 5), H + 0.3 + 1.0, zb + 12 + (k % 3) * 9], [4.2, 2.0, 3.0], '#aeb5ba');
  // Interior.
  s.detail([(x0 + x1) / 2, 0.012, (zb + zf) / 2], [W - 0.7, 0.02, D - 0.7], '#d8d4c8', { cover: true });
  s.detail([(x0 + x1) / 2, CEIL - 0.012, (zb + zf) / 2], [W - 0.7, 0.02, D - 0.7], '#f3efe6', { cover: true });
  for (let x = x0 + 6; x < x1 - 4; x += 8) for (let z = zb + 8; z < zf - 3; z += 8) ceilingLight(s, x, CEIL, z, L.store, { width: 2.4, depth: 0.6, pool: 4.6, level: 0.3 });
  const aisleZ0 = zb + 12, aisleZ1 = zf - 14, len = aisleZ1 - aisleZ0;
  let rows = 0; const stock = [];
  for (let x = x0 + 5; x < x1 - 4; x += 3.3) {
    rows++;
    s.detail([x, 0.8, (aisleZ0 + aisleZ1) / 2], [0.9, 1.6, len], '#d1cec4', { solid: true });
    for (const sd of [-1, 1]) for (const y of [0.55, 1.15]) for (let k = 0; k < 4; k++) s.detail([x + sd * 0.47, y, aisleZ0 + (k + 0.5) * len / 4], [0.05, 0.4, len / 4 - 0.1], pick(random, STOCK), { tag: `stock-${rows}` });
    if (rows <= 4) stock.push({ id: `aisle-${rows}`, kind: 'shelf', position: [x, 0, (aisleZ0 + aisleZ1) / 2], size: [0.9, 1.6, len], yaw: 0 });
  }
  s.detail([(x0 + x1) / 2, 1.15, zb + 9.6], [W - 12, 2.3, 0.7], '#c9ccd0', { solid: true }); s.lit([(x0 + x1) / 2, 1.2, zb + 9.95], [W - 12.4, 1.9, 0.04], '#cfe8f6', L.store, { level: 0.8 });
  s.wall(x0 + 0.2, zb + 8.2, x1 - 0.2, zb + 8.2, 0, CEIL, 0.2, '#e6e0d2', [{ from: 6, to: 7.6, bottom: 0, top: 2.13 }, { from: W / 2, to: W / 2 + 3.2, bottom: 0, top: 2.5 }]);
  const lanes = [], till = zf - 5.5;
  for (let k = 0; k < 6; k++) { const x = x0 + 8 + k * 3.8; s.detail([x, 0.5, till], [0.8, 1.0, 3.2], '#7a5a44', { solid: true }); s.detail([x, 1.02, till], [0.9, 0.05, 3.3], '#2f3638'); s.detail([x + 0.9, 0.6, till], [0.1, 1.2, 3.2], '#9aa3a7');
    lanes.push({ id: `lane-${k + 1}`, position: [x, 0, till + 2.1], yaw: PI, staff: [x - 0.9, 0, till] }); }
  s.cell(`${id}:store`, [(x0 + x1) / 2, H / 2, (zb + zf) / 2], [W - 0.7, H, D - 0.7], [`${id}:door-in`, `${id}:door-out`, `${id}:staff-door`]);
  s.business(slot('store', id, 'supermarket', name, {
    interior: { center: [(x0 + x1) / 2, H / 2, (zb + zf) / 2], size: [W - 0.7, H, D - 0.7], yaw: 0 },
    entrances: [{ door: `${id}:door-in`, position: [x0 + 4 + side + SL / 2, 0, zf + 3], yaw: PI }, { door: `${id}:door-out`, position: [x0 + 4 + side + SL + 2.0 + SL / 2, 0, zf + 3], yaw: PI }],
    counters: lanes.slice(0, 3).map(l => ({ id: l.id, position: l.position, yaw: l.yaw, staff: l.staff })), queue: lanes.slice(0, 3).map(l => l.position),
    staff: lanes.slice(0, 3).map((l, i) => ({ id: `cashier-${i + 1}`, role: 'clerk', position: l.staff, yaw: 0 })),
    customers: [[x0 + 13.25, 0, zb + 18], [x0 + 19.85, 0, zb + 24], [x0 + 26.45, 0, zb + 20], [x0 + 36.35, 0, zb + 28]], stock,
    robbery: { anchor: lanes[0].position, register: [lanes[0].staff[0], 1.1, lanes[0].staff[2]], safe: [x0 + 3, 0.4, zb + 5], alarm: [x1 - 3, 2.6, zb + 3] }, lights: [L.store, L.sign] }));
  for (let k = 0; k < 3; k++) s.spawn(`${id}:cashier-${k + 1}`, 'staff', lanes[k].staff, 0, { business: `${id}:store` });
  s.spawn(`${id}:customer-1`, 'customer', [x0 + 13.25, 0, zb + 20], PI / 2, { business: `${id}:store` });
  return { faces, storeys: [{ use: 'retail', height: H }], H, area: Math.round(W * D) };
}

/**
 * Supermarket on a 100 x 110 m lot: a 60 x 60 m = 3,600 m2 store at the back (z -50..10), 38 m of car park in front on the
 * 18.3 m module (two double-loaded bays), lamp poles, a cart corral. Tier A (enterable full).
 */
export function supermarketReal(id, { random, name, kerb = 0.16, edge = 58 }) {
  const d = emptyDescriptor(id, 'supermarket-real');
  const s = createShell(d);
  const wall = pick(random, STUCCO), accent = pick(random, TRIM);
  const L = { sign: `${id}:sign`, store: `${id}:store`, lot: `${id}:lot` };
  s.light(L.sign, 'sign', { business: `${id}:store` }); s.light(L.store, 'interior', { business: `${id}:store` }); s.light(L.lot, 'canopy');
  paved(s, [0, 0.006, 0], [100, 0.012, 110], C.ASPHALT); paved(s, [0, 0.012, 12.2], [60, 0.01, 4.4], '#b7b3a8');
  driveways(s, [-30, 30], edge, kerb, 9);
  const b = supermarketBuilding(s, d, id, [-30, 30, -50, 10], { random, name, wall, accent, L });
  stallRows(s, -36, 36, [14.5, 33.5], 1); stallRows(s, -36, 36, [31, 52], -1);
  lamps(s, [-30, 0, 30], [22, 44], L.lot);
  d.name = name;
  const facade = facadeSpec({ style: 'stucco-band', palette: { wall, trim: accent, accent, glass: '#41575f', roof: '#9a978f' }, storeys: b.storeys, faces: b.faces,
    trims: { parapet: { height: 1.0 }, band: { y: 4.8, height: 1.4, color: accent } }, night: { windowLit: { retail: 1 } } });
  return realDescriptor(d, { enterable: 'full', lot: [100, 110], building: [60, 60], storeys: b.storeys, facade, plan: { entrance: [-30 + 4 + 22.57 + 1.25, 10], store: { width: 60, depth: 60, area: 3600 }, checkouts: 6, aisles: 'gondolas 0.9 m, 2.4 m apart' } });
}

const SUITES = [['cafe', 'CAFE'], ['pharmacy', 'PHARMACY'], ['nail-salon', 'NAILS'], ['laundromat', 'LAUNDRY'], ['pizza', 'PIZZA'], ['barber', 'BARBER'], ['dry-cleaner', 'CLEANERS'], ['convenience', 'MINI MART'], ['liquor', 'LIQUOR'], ['phone', 'PHONES']];

/**
 * Strip centre on a 150 x 96 m lot: a 60 x 58 m = 3,480 m2 supermarket anchor and a wing of ten 8.4 x 18 m inline suites
 * (5.0 m ground floor), one continuous frontage, 38 m of car park in front. Tier A: the anchor and two suites (cafe, pharmacy)
 * are interiors; the other suites are exterior with flat doors.
 */
export function stripCentreReal(id, { random, name, kerb = 0.16, edge = 51 }) {
  const d = emptyDescriptor(id, 'strip-centre-real');
  const s = createShell(d);
  const wall = pick(random, STUCCO), accent = pick(random, TRIM), SH = STOREY.retailGround;
  const L = { sign: `${id}:sign`, store: `${id}:market`, lot: `${id}:lot`, suites: `${id}:suites`, win: `${id}:windows` };
  s.light(L.sign, 'sign'); s.light(L.store, 'interior', { business: `${id}:market:store` }); s.light(L.lot, 'canopy'); s.light(L.win, 'window');
  paved(s, [0, 0.006, 0], [150, 0.012, 96], C.ASPHALT); paved(s, [0, 0.012, 12.2], [144, 0.01, 4.4], '#b7b3a8');
  driveways(s, [-48, 12, 62], edge, kerb, 9);
  // The anchor, built by the same code as the stand-alone store, ids under `${id}:market`.
  const market = `${id}:market`;
  const b = supermarketBuilding(s, d, market, [-72, -12, -48, 10], { random, name: `${name} Market`, wall, accent, L: { sign: L.sign, store: L.store } });
  // Wing: x -12..72, z -8..10, ten suites of 8.4 m.
  const [wx0, wz0, wz1, SW, N] = [-12, -8, 10, 8.4, 10];
  const suiteBays = i => {
    const [type] = SUITES[i], full = i === 0 || i === 1, door = full ? `${id}:suite-${i + 1}-door` : null;
    return [bay('blank', 0.4), bay('storefront', 3.4, { card: 'shop', glazing: { inset: 0.04, sill: 0.45, head: 3.2 } }),
      bay('entrance', 2.2, { use: 'storefront', ...(door ? { door } : {}), glazing: { head: 3.0 } }), bay('storefront', 2.0, { card: 'shop', glazing: { inset: 0.04, sill: 0.45, head: 3.2 } }), bay('blank', 0.4)];
  };
  const wingFaces = [
    face('wing-street', { origin: [wx0, wz1], yaw: 0, length: N * SW, height: SH }, [row('ground', { y0: 0, y1: SH, storeys: [0, 1] }, Array.from({ length: N }, (_, i) => suiteBays(i)).flat())]),
    face('wing-east', { origin: [wx0 + N * SW, wz1], yaw: PI / 2, length: wz1 - wz0, height: SH }, [row('ground', { y0: 0, y1: SH, storeys: [0, 1] }, [bay('blank', wz1 - wz0)])]),
    face('wing-back', { origin: [wx0 + N * SW, wz0], yaw: PI, length: N * SW, height: SH }, [row('ground', { y0: 0, y1: SH, storeys: [0, 1] },
      Array.from({ length: N }, () => [bay('blank', 3.0), bay('entrance', 1.2, { use: 'personal', color: '#5b6670' }), bay('blank', SW - 4.2)]).flat())]),
  ];
  envelope(s, id, wingFaces, { wall, thick: 0.3, light: L.win, random, lit: 0.6, litBand: 0.42, doorExtra: b2 => ({ lock: 'hours', business: b2.door.replace('-door', ''), radius: 2.6, glass: true, color: '#9fc0cc' }) });
  s.slab(wx0, wx0 + N * SW + 0.15, wz0 - 0.15, wz1 + 0.15, SH + 0.3, 0.3, C.CONCRETE);
  for (const [a, c, e, f] of [[wx0, wz0, wx0 + N * SW, wz0], [wx0, wz1, wx0 + N * SW, wz1], [wx0 + N * SW, wz0, wx0 + N * SW, wz1]]) s.rail(a, c, e, f, SH + 0.3, 1.0, wall, 0.25);
  s.slab(wx0, wx0 + N * SW, wz1, wz1 + 2.6, 3.9, 0.25, '#d5d2cb');           // the shared canopy over the walk
  for (let x = wx0 + 4.2; x < wx0 + N * SW; x += SW) s.box([x, 1.95, wz1 + 2.4], [0.3, 3.9, 0.3], '#b7b3a8');
  for (let i = 0; i < N; i++) {
    const [type, label] = SUITES[i], cx = wx0 + (i + 0.5) * SW;
    s.trim([cx, SH + 0.8, wz1 + 0.17], [SW - 0.3, 0.95, 0.08], i % 2 ? accent : '#2e4a73');
    s.sign(`${id}:suite-${i + 1}-sign`, label, [cx, SH + 0.8, wz1 + 0.23], [SW - 1.0, 0.7, 0.05], { light: L.sign, background: i % 2 ? accent : '#2e4a73' });
  }
  for (let i = 0; i < 2; i++) {      // two enterable suites: a bare room with a counter, ceiling and a till
    const [type, label] = SUITES[i], x0 = wx0 + i * SW, cx = x0 + SW / 2, sid = `${id}:suite-${i + 1}`, ceil = SH - 0.6;
    s.light(sid, 'interior', { business: sid });
    s.detail([cx, 0.012, (wz0 + wz1) / 2], [SW - 0.7, 0.02, wz1 - wz0 - 0.7], '#d8d4c8', { cover: true });
    s.detail([cx, ceil - 0.012, (wz0 + wz1) / 2], [SW - 0.7, 0.02, wz1 - wz0 - 0.7], '#f3efe6', { cover: true });
    s.detail([cx - 1.0, 0.55, wz1 - 6.0], [3.0, 1.1, 0.8], '#7a5a44', { solid: true }); s.detail([cx - 1.0, 1.13, wz1 - 6.0], [3.1, 0.05, 0.9], '#2f3638');
    for (const z of [wz0 + 4, wz0 + 9, wz1 - 3]) ceilingLight(s, cx, ceil, z, sid, { width: 1.6, depth: 0.5, pool: 3.4, level: 0.3 });
    s.wall(x0 + SW, wz0, x0 + SW, wz1, 0, SH, 0.2, '#e6e0d2'); if (i === 0) s.wall(x0, wz0, x0, wz1, 0, SH, 0.2, '#e6e0d2');
    s.cell(sid, [cx, SH / 2, (wz0 + wz1) / 2], [SW - 0.7, SH, wz1 - wz0 - 0.7], [`${sid}-door`]);
    s.business(slot('suite', id, type, `${name} ${label}`, { id: `${sid}`, interior: { center: [cx, SH / 2, (wz0 + wz1) / 2], size: [SW - 0.7, SH, wz1 - wz0 - 0.7], yaw: 0 },
      entrances: [{ door: `${sid}-door`, position: [cx - 0.6, 0, wz1 + 2.4], yaw: PI }], counters: [{ id: 'till', position: [cx - 1.0, 0, wz1 - 4.9], yaw: PI, staff: [cx - 1.0, 0, wz1 - 7.2] }], queue: [[cx - 1.0, 0, wz1 - 3.9]],
      staff: [{ id: 'clerk', role: 'clerk', position: [cx - 1.0, 0, wz1 - 7.2], yaw: 0 }], lights: [sid, L.sign] }));
    s.spawn(`${sid}-clerk`, 'staff', [cx - 1.0, 0, wz1 - 7.2], 0, { business: sid });
  }
  stallRows(s, -72, 72, [14.5, 33.5], 1); stallRows(s, -72, 72, [31, 52], -1);
  lamps(s, [-60, -30, 0, 30, 60], [22, 44], L.lot);
  // Pylon with the centre name and a tenant panel per suite.
  const px = 66;
  for (const dx of [-1, 1]) s.box([px + dx * 1.2, 4, 46], [0.35, 8, 0.35], C.METAL);
  s.trim([px, 9.2, 46], [5.4, 4.4, 0.5], accent);
  s.sign(`${id}:pylon`, name, [px, 10.8, 46.3], [5.0, 1.1, 0.05], { light: L.sign, background: accent });
  for (let i = 0; i < 3; i++) s.sign(`${id}:pylon-t${i + 1}`, SUITES[i][1], [px, 9.5 - i * 0.9, 46.3], [4.8, 0.7, 0.05], { light: L.sign, background: '#1d2a36', color: '#ffd27a' });
  d.name = name;
  const faces = [...b.faces.map(f => ({ ...f, id: `market-${f.id}` })), ...wingFaces];
  const storeys = [{ use: 'retail', height: 5.5 }];
  const facade = facadeSpec({ style: 'stucco-band', palette: { wall, trim: accent, accent, glass: '#41575f', roof: '#9a978f' }, storeys, faces,
    trims: { parapet: { height: 1.0 }, band: { y: 3.8, height: 1.2, color: accent }, canopy: { y: 3.9, depth: 2.6 } }, night: { windowLit: { retail: 1 } },
    notes: 'The market faces are 5.5 m high (anchor); the wing faces 5.0 m (inline suites 8.4 x 18 m).' });
  return realDescriptor(d, { enterable: 'full', lot: [150, 96], building: [144, 58], storeys, facade,
    plan: { entrance: [wx0 + 0.4 + 3.4 + 1.1, wz1], anchor: { width: 60, depth: 58, area: 3480 }, wing: { suites: N, suite: [SW, wz1 - wz0], depth: wz1 - wz0 }, enterableSuites: 2, stall: PARKING.stall, suiteTypes: SUITES.map(x => x[0]) } });
}
