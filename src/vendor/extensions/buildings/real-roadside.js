// Real-size roadside generator (R7-3): the gas station. Lot space, metres, +z faces the street; see real-scale.js for
// the sourced dimensions and real-facade.js for the facade spec each descriptor carries.
import { createShell, emptyDescriptor } from './grammar.js';
import { DOORS, STOREY } from './real-scale.js';
import { bay, boxFaces, evenBays, face, facadeSpec, row } from './real-facade.js';
import { C, PI, STOCK, STUCCO, TRIM, ceilingLight, driveways, glaze, leaf, paved, pick, realDescriptor, slot, wallPack } from './real-parts.js';

/**
 * Gas station on a 50 x 45 m lot (R7 §3.3): a 20 x 14 m = 280 m2 convenience store (NACS average 283 m2) at the back, a
 * 24 x 14 m canopy of three islands (12 fuelling positions) at 5.0 m clear, two 9 m driveways, a price pylon and a
 * stall row. Tier A: the store is a full interior with a business slot; the pumps are service points.
 */
export function gasStationReal(id, { random, name, kerb = 0.16, edge = 25.5 }) {
  const d = emptyDescriptor(id, 'gas-station-real');
  const s = createShell(d);
  const brand = pick(random, TRIM), wall = pick(random, STUCCO);
  const H = STOREY.store;                       // 4.5 m floor to floor (parapet 0.9 m above the roof slab)
  const [x0, x1, zb, zf] = [-23, -3, -20, -6];  // 20 x 14 m store
  const L = { sign: `${id}:sign`, canopy: `${id}:canopy`, store: `${id}:store` };
  s.light(L.sign, 'sign', { business: `${id}:store` });
  s.light(L.canopy, 'canopy');
  s.light(L.store, 'interior', { business: `${id}:store` });
  paved(s, [0, 0.006, 0], [50, 0.012, 45], C.ASPHALT);
  paved(s, [10, 0.012, 7.75], [24, 0.012, 14], C.CONCRETE);                       // fuelling apron
  paved(s, [0, 0.01, -3.0], [50, 0.01, 1.5], '#b7b3a8');                           // walk along the store front
  driveways(s, [-9, 16], edge, kerb, 9);
  // Store walls (0.25 m): the street face has a glazed run, a sliding pair (2.44 m) and a short glazed run.
  const doorX = -8.5, slider = DOORS.slider.size;
  const aFrom = 1, aTo = 12.6, dFrom = doorX - slider[0] / 2 - x0, bFrom = 16.4, bTo = 19.2;
  s.wall(x0, zf, x1, zf, 0, H, 0.25, wall, [
    { from: aFrom, to: aTo, bottom: 0.45, top: 3.2 }, { from: dFrom, to: dFrom + slider[0], bottom: 0, top: slider[1] },
    { from: bFrom, to: bTo, bottom: 0.45, top: 3.2 }]);
  glaze(s, `${id}:front-a`, x0 + aFrom, x0 + aTo, zf, 0.45, 3.2, L.store, 4);
  glaze(s, `${id}:front-b`, x0 + bFrom, x0 + bTo, zf, 0.45, 3.2, L.store, 2);
  s.wall(x0, zb, x1, zb, 0, H, 0.25, wall, [{ from: -5 - 0.455 - x0, to: -5 + 0.455 - x0, bottom: 0, top: DOORS.personal.size[1] }]);
  s.wall(x0, zb, x0, zf, 0, H, 0.25, wall);
  s.wall(x1, zb, x1, zf, 0, H, 0.25, wall);
  s.slab(x0 - 0.15, x1 + 0.15, zb - 0.15, zf + 0.15, H + 0.3, 0.3, C.CONCRETE);
  for (const [a, b, c, e] of [[x0, zb, x1, zb], [x0, zf, x1, zf], [x0, zb, x0, zf], [x1, zb, x1, zf]]) s.rail(a, b, c, e, H + 0.3, 0.9, wall, 0.22);
  // Fascia band over the glazing, the box sign on it, and a wall pack either side of the door.
  s.trim([(x0 + x1) / 2, 3.85, zf + 0.14], [x1 - x0 + 0.2, 1.3, 0.08], brand);
  s.sign(`${id}:name`, name, [-12.5, 3.85, zf + 0.2], [9, 1.0, 0.06], { light: L.sign, background: C.PLAQUE });
  for (const x of [-10.4, -6.6]) wallPack(s, x, 2.95, zf + 0.125, L.canopy);
  leaf(s, `${id}:store-door`, 'slider', [doorX, 0, zf], { kind: 'slide', leaves: 2, lock: 'hours', business: `${id}:store`, radius: 2.8, color: '#9fc0cc', glass: true });
  s.trim([doorX, 2.5, zf + 0.1], [slider[0] + 0.16, 0.12, 0.1], C.FRAME);
  // Entrance frame: aluminium jambs and head, a threshold, a kick rail and tall push bars on the stiles (they stay put when the leaves slide).
  for (const sgn of [-1, 1]) {
    s.trim([doorX + sgn * (slider[0] / 2 + 0.05), 1.25, zf + 0.14], [0.1, 2.5, 0.16], C.FRAME);
    s.trim([doorX + sgn * (slider[0] / 2 - 0.1), 1.1, zf + 0.22], [0.04, 0.9, 0.05], '#d7dbde');
    s.trim([doorX + sgn * (slider[0] / 2 - 0.04), 1.1, zf + 0.15], [0.08, 2.3, 0.05], C.FRAME);
  }
  s.trim([doorX, 0.03, zf + 0.12], [slider[0], 0.06, 0.3], '#6f777d');
  s.trim([doorX, 2.28, zf + 0.15], [slider[0] - 0.1, 0.1, 0.05], C.FRAME);
  s.sign(`${id}:slider-decal`, 'AUTOMATIC', [doorX, 2.15, zf + 0.17], [1.2, 0.12, 0.02], { background: '#e9e5da', color: '#1d2a36' });
  leaf(s, `${id}:staff-door`, 'personal', [-5, 0, zb], { hinge: -1, lock: 'always', auto: false, color: '#5d6266', yaw: PI });
  // Interior: ceiling panels, a till counter by the door, gondola aisles (1.9 m between), a cooler wall and two restrooms.
  s.detail([(x0 + x1) / 2, 0.012, (zb + zf) / 2], [19.6, 0.02, 13.6], C.FLOOR, { cover: true });
  const CEIL = H - 0.6;                          // suspended ceiling, a 0.6 m service plenum above it
  s.detail([(x0 + x1) / 2, CEIL - 0.012, (zb + zf) / 2], [19.6, 0.02, 13.6], '#f3efe6', { cover: true });
  for (const x of [-20, -14, -8]) for (const z of [-17, -12.5, -8]) ceilingLight(s, x, CEIL, z, L.store, { width: 2.4, depth: 0.5, pool: 3.6, level: 0.3 });
  s.detail([-5.0, 0.5, -8.2], [3.4, 1.0, 0.8], '#7a5a44', { solid: true });
  s.detail([-5.0, 1.03, -8.2], [3.5, 0.06, 0.9], '#2f3638');
  s.detail([-5.9, 1.2, -8.3], [0.45, 0.3, 0.35], '#20262a', { tag: 'register' });
  s.detail([-4.4, 1.45, -9.6], [2.8, 1.8, 0.4], '#5a4b43', { solid: true });
  s.lit([-4.4, 3.0, -9.55], [2.4, 0.6, 0.06], '#f4e2b8', L.store, { level: 0.7 });
  let shelf = 0;
  for (const x of [-19.2, -16.4, -13.6]) {
    shelf++;
    s.detail([x, 0.8, -13.0], [0.9, 1.6, 7.6], '#d1cec4', { solid: true });
    for (const side of [-1, 1]) for (const y of [0.45, 0.9, 1.35]) {
      s.detail([x + side * 0.46, y - 0.16, -13.0], [0.06, 0.03, 7.5], '#eeebe3');
      for (let k = 0; k < 10; k++) s.detail([x + side * 0.47, y - 0.14 + (0.2 + random() * 0.08) / 2, -16.4 + k * 0.72], [0.05, 0.22, 0.6], pick(random, STOCK), { tag: `stock-${shelf}` });
    }
  }
  s.detail([-14.5, 1.15, zb + 0.55], [13, 2.3, 0.7], '#c9ccd0', { solid: true });
  s.lit([-14.5, 1.2, zb + 0.93], [12.6, 1.9, 0.04], '#cfe8f6', L.store, { level: 0.8 });
  for (let k = 0; k <= 8; k++) s.detail([-20.9 + k * 1.625, 1.2, zb + 0.9], [0.06, 1.95, 0.04], '#8d969b');
  s.detail([-21.9, 0.5, -9.0], [1.0, 1.0, 1.6], '#6d4b3b', { solid: true, tag: 'coffee' });
  s.detail([-22.2, 0.45, -7.0], [0.5, 0.9, 1.0], '#d1cec4', { solid: true });
  // Restrooms behind the counter, x -8..-3.1: two single rooms, doors on the aisle side.
  s.wall(-7.8, -14.5, -3.2, -14.5, 0, 3.2, 0.12, '#efe8da', [{ from: 0.6, to: 1.51, bottom: 0, top: 2.13 }, { from: 2.9, to: 3.81, bottom: 0, top: 2.13 }]);
  s.wall(-5.5, -19.9, -5.5, -14.5, 0, 3.2, 0.12, '#efe8da');
  s.cell(`${id}:store`, [(x0 + x1) / 2, H / 2, (zb + zf) / 2], [19.6, H, 13.6], [`${id}:store-door`]);
  // Canopy: 24 x 14 m on six columns, 5.0 m clear, a fascia in the brand colour over a lit band, downlights in a 3 x 3 grid.
  const [cx0, cx1, cz0, cz1, clear] = [-2, 22, 1, 15, 5.0];
  s.box([10, clear + 0.25, 8], [cx1 - cx0, 0.5, cz1 - cz0], '#eeeeea');
  s.detail([10, clear - 0.01, 8], [cx1 - cx0 - 0.1, 0.02, cz1 - cz0 - 0.1], '#e2dfd6', { cover: true });
  for (const [cx, cz, w, dd] of [[10, cz1 + 0.05, cx1 - cx0 + 0.2, 0.12], [10, cz0 - 0.05, cx1 - cx0 + 0.2, 0.12], [cx1 + 0.05, 8, 0.12, cz1 - cz0 + 0.2], [cx0 - 0.05, 8, 0.12, cz1 - cz0 + 0.2]]) {
    s.trim([cx, clear + 0.1, cz], [w, 0.7, dd], brand);
    s.lit([cx, clear + 0.6, cz], [w, 0.4, dd], '#f4f1ea', L.canopy, { level: 0.35 });
    s.lit([cx, clear - 0.16, cz], [w + 0.02, 0.04, dd + 0.02], '#fff8ea', L.canopy, { level: 0.9 });
  }
  s.sign(`${id}:canopy-name`, name, [10, clear + 0.15, cz1 + 0.14], [10, 0.9, 0.06], { light: L.sign, background: brand });
  const islands = [4, 10, 16];
  for (const x of islands) for (const z of [3.6, 12.2]) {
    s.box([x, clear / 2, z], [0.5, clear, 0.5], '#d9d9d4');
    s.trim([x, 0.4, z], [0.62, 0.8, 0.62], brand);
  }
  for (const x of [1, 7, 13, 19]) for (const z of [3.5, 8, 12.5]) {
    s.lit([x, clear - 0.05, z], [1.8, 0.04, 1.0], '#fff8ea', L.canopy);
    s.pool([x, clear - 0.025, z], [2.4, 2.0], '#fff4e2', L.canopy, { level: 0.3, surface: 'ceiling' });
    s.pool([x, 0.03, z], 4.2, '#e4ecff', L.canopy, { level: 0.26 });
  }
  let pump = 0;
  for (const x of islands) {
    s.box([x, 0.09, 7.9], [1.2, 0.18, 8.8], C.CONCRETE);
    for (const z of [5.2, 10.6]) {
      s.box([x, 1.0, z], [0.75, 1.6, 0.55], '#e4e2dc');
      s.trim([x, 1.65, z], [0.78, 0.3, 0.58], brand);
      for (const side of [-1, 1]) {
        s.lit([x + side * 0.385, 1.25, z], [0.02, 0.32, 0.3], '#bfe3c8', L.canopy, { level: 0.7 });
        s.trim([x + side * 0.43, 0.95, z + 0.14], [0.09, 0.26, 0.11], '#2b2f33');
        s.trim([x + side * 0.43, 0.5, z - 0.1], [0.045, 0.6, 0.045], '#1f2326');
        pump++;
        d.slots.push({ id: `${id}:pump-${pump}`, kind: 'service', at: [x + side * 2.4, 0, z], yaw: side < 0 ? -PI / 2 : PI / 2 });
      }
    }
    for (const z of [3.4, 12.4]) s.box([x, 0.55, z + (z < 8 ? -0.7 : 0.7)], [0.22, 0.8, 0.22], '#e0b13f');
  }
  // Price pylon (9.2 m tall, two legs): name, three prices and the hours, on the street side by the left driveway.
  const [px, pz] = [-19.5, 20.2];
  for (const dx of [-1, 1]) s.box([px + dx * 1.0, 3.2, pz], [0.3, 6.4, 0.3], C.METAL);
  s.trim([px, 8.0, pz], [4.0, 4.4, 0.5], brand);
  s.sign(`${id}:pylon`, name, [px, 9.35, pz + 0.27], [3.7, 0.95, 0.04], { light: L.sign, background: brand });
  [['REGULAR 3.29', 8.4], ['PLUS 3.49', 7.65], ['DIESEL 3.89', 6.9]].forEach(([text, y], i) =>
    s.sign(`${id}:price-${i + 1}`, text, [px, y, pz + 0.27], [3.6, 0.65, 0.04], { light: L.sign, background: '#1d2a36', color: '#ffd27a' }));
  s.sign(`${id}:pylon-fuel`, 'OPEN 24 HRS', [px, 6.0, pz + 0.27], [3.6, 0.5, 0.04], { light: L.sign, background: C.PLAQUE });
  // Lot furniture: ice chest, air stand, trash enclosure at the back right, stalls along the store front.
  s.box([-22.3, 0.55, -4.4], [1.6, 1.1, 0.8], '#e8eef2');
  s.sign(`${id}:ice`, 'ICE', [-22.3, 0.7, -3.98], [1.2, 0.45, 0.02], { background: '#2d6fa6', light: L.sign });
  s.box([-3.8, 0.7, -4.4], [0.7, 1.4, 0.6], '#c0433b');
  s.box([20, 0.9, -18.5], [3.6, 1.8, 3.0], '#3e6b52');
  for (let k = 0; k < 4; k++) paved(s, [-22.0 + k * 2.7, 0.016, -0.2], [0.12, 0.012, 5], C.PAINT);
  s.ladder(`${id}:roof-ladder`, [-21, 0, zb - 0.35], [-21, H + 0.3, zb - 0.35], PI);
  for (const dx of [-0.28, 0.28]) s.trim([-21 + dx, (H + 1.2) / 2, zb - 0.2], [0.06, H + 1.2, 0.06], '#59606a');
  for (let y = 0.3; y < H + 1; y += 0.3) s.trim([-21, y, zb - 0.2], [0.56, 0.04, 0.04], '#59606a');
  for (const x of [-18, -9]) s.box([x, H + 0.3 + 0.55, -14], [2.4, 1.1, 1.8], '#aeb5ba');
  // Hooks (B10 binds): the store and the pumps, a clerk and customers.
  s.business(slot('store', id, 'convenience', name, {
    interior: { center: [(x0 + x1) / 2, H / 2, (zb + zf) / 2], size: [19.6, H, 13.6], yaw: 0 },
    entrances: [{ door: `${id}:store-door`, position: [doorX, 0, zf + 2.6], yaw: PI }],
    counters: [{ id: 'till', position: [-5.0, 0, -7.2], yaw: PI, staff: [-5.0, 0, -9.0] }],
    queue: [[-5.0, 0, -7.2], [-6.4, 0, -6.8], [-7.6, 0, -6.6]],
    staff: [{ id: 'clerk', role: 'clerk', position: [-5.0, 0, -9.0], yaw: 0 }],
    customers: [[-18, 0, -9.5], [-15, 0, -9.5], [-11, 0, -17], [-21, 0, -13]],
    stock: [{ id: 'aisle-1', kind: 'shelf', position: [-19.2, 0, -13], size: [0.9, 1.6, 7.6], yaw: 0 },
      { id: 'aisle-2', kind: 'shelf', position: [-16.4, 0, -13], size: [0.9, 1.6, 7.6], yaw: 0 },
      { id: 'aisle-3', kind: 'shelf', position: [-13.6, 0, -13], size: [0.9, 1.6, 7.6], yaw: 0 },
      { id: 'fridges', kind: 'fridge', position: [-14.5, 0, zb + 0.55], size: [13, 2.3, 0.7], yaw: 0 },
      { id: 'coffee', kind: 'display', position: [-21.9, 0, -9], size: [1, 1, 1.6], yaw: 0 }],
    robbery: { anchor: [-5.0, 0, -7.2], register: [-5.9, 1.2, -8.3], safe: [-3.7, 0.4, -9.5], alarm: [-3.5, 2.6, -19.5] },
    lights: [L.store, L.sign],
  }));
  s.business(slot('fuel', id, 'fuel', name, {
    interior: null,
    service: d.slots.filter(item => item.kind === 'service').map((item, i) => ({ id: `pump-${i + 1}`, kind: 'pump', position: item.at, yaw: item.yaw, radius: 2.6, vehicle: true })),
    stock: islands.flatMap((x, i) => [5.2, 10.6].map((z, j) => ({ id: `pump-${i * 2 + j + 1}`, kind: 'pump', position: [x, 0, z], size: [0.75, 1.6, 0.55], yaw: 0 }))),
    lights: [L.canopy],
  }));
  s.spawn(`${id}:clerk`, 'staff', [-5.0, 0, -9.0], 0, { business: `${id}:store` });
  s.spawn(`${id}:customer-1`, 'customer', [-18, 0, -9.5], PI / 2, { business: `${id}:store` });
  s.spawn(`${id}:customer-2`, 'customer', [4.8, 0, 7], -PI / 2, { business: `${id}:fuel` });
  // Facade spec (store only): a glazed ground storey with the sliding entrance, solid sides.
  const ground = { use: 'retail', height: H };
  const faces = boxFaces(x0, x1, zb, zf).map(f => {
    if (f.id !== 'street') return face(f.id, { ...f, height: H }, [row('ground', { y0: 0, y1: H, storeys: [0, 1] }, [bay('blank', f.length, { card: 'none' })])]);
    return face(f.id, { ...f, height: H }, [row('ground', { y0: 0, y1: H, storeys: [0, 1] }, [
      bay('blank', aFrom), ...evenBays(aTo - aFrom, 2.9, (i, w) => bay('storefront', w, { card: 'shop', glazing: { sill: 0.45, head: 3.2 } })),
      bay('blank', dFrom - aTo), bay('entrance', slider[0], { door: `${id}:store-door`, use: 'slider' }), bay('blank', bFrom - dFrom - slider[0]),
      ...evenBays(bTo - bFrom, 1.4, (i, w) => bay('storefront', w, { card: 'shop', glazing: { sill: 0.45, head: 3.2 } })),
      bay('blank', x1 - x0 - bTo)])]);
  });
  const facade = facadeSpec({ style: 'stucco-band', palette: { wall, trim: brand, accent: brand, glass: '#41575f', roof: '#9a978f' },
    storeys: [ground], faces, trims: { parapet: { height: 0.9 }, band: { y: 3.2, height: 1.3, color: brand }, plinth: { height: 0.3 } },
    roof: { kind: 'flat', parapet: 0.9 }, night: { windowLit: { retail: 1 } } });
  d.name = name;
  return realDescriptor(d, { enterable: 'full', lot: [50, 45], building: [20, 14], storeys: [ground], facade,
    plan: { entrance: [doorX, zf], store: { width: 20, depth: 14, area: 280 }, canopy: { width: 24, depth: 14, clear }, pumps: pump / 2, positions: pump } });
}
