// Real-size generators (R7-3), part 3: office tower and apartment block. Exterior massing and openings; the only interior
// is a lobby behind the street door (tier B), everything above is the facade renderer's interior-mapped cards.
import { createShell, emptyDescriptor } from './grammar.js';
import { PARKING, STOREY } from './real-scale.js';
import { bay, evenBays, face, facadeSpec, row, windowBay } from './real-facade.js';
import { envelope, roofEdge } from './real-envelope.js';
import { C, PI, TRIM, ceilingLight, driveways, paved, pick, realDescriptor } from './real-parts.js';

const slotRows = (s, x0, x1, zFace, rowsZ, depth = 5.5) => {
  for (const z of rowsZ) for (let x = x0; x <= x1 + 0.001; x += 2.7) paved(s, [x, 0.016, z], [0.12, 0.012, depth], C.PAINT);
};

/**
 * Office tower on a 64 x 76 m lot: a 60 x 56 m podium (5.5 m lobby floor, two 3.9 m floors), a 52 x 46 m = 2,392 m2 shaft
 * of twenty-two 3.9 m office floors, and a 36 x 30 m mechanical crown of two floors: 106.9 m. Tier B: a 24 x 14 m
 * lobby behind the street entrance; the rest is sealed.
 */
export function towerReal(id, { random, name, kerb = 0.16, edge = 41 }) {
  const d = emptyDescriptor(id, 'tower-real');
  const s = createShell(d);
  const glass = pick(random, ['#3f6275', '#4a6f7c', '#3d5568']), stone = pick(random, ['#cfc8b8', '#bdb7ab', '#d6d0c2']), accent = pick(random, TRIM);
  const [LB, OF] = [STOREY.lobby, STOREY.office], pod = [-30, 30, -32, 24], shaft = [-26, 26, -30, 16], crown = [-18, 18, -22, 8];
  const NS = 22, y1 = LB + 2 * OF, y2 = y1 + NS * OF, top = y2 + 2 * OF;
  const L = { sign: `${id}:sign`, lobby: `${id}:lobby`, plaza: `${id}:plaza`, win: `${id}:windows` };
  s.light(L.sign, 'sign'); s.light(L.lobby, 'interior'); s.light(L.plaza, 'walkway'); s.light(L.win, 'window');
  paved(s, [0, 0.006, 0], [64, 0.012, 76], C.ASPHALT);
  paved(s, [0, 0.012, 31], [64, 0.012, 14], '#b7b3a8');
  driveways(s, [-24, 24], edge, kerb, 9);
  const len = r => r[1] - r[0], dep = r => r[3] - r[2];
  const cw = (n, sill, head, extra = {}) => evenBays(n, 1.5, (i, w) => bay('curtain', w, { card: 'office', glazing: { inset: 0.02, sill, head }, paneGroup: 2, ...extra }));
  const podUpper = n => row('floors', { y0: LB, y1: LB + OF, storeys: [1, 3], repeat: 2 }, cw(n, 0.9, 3.5));
  const blankRows = n => [row('ground', { y0: 0, y1: LB, storeys: [0, 1] }, [bay('blank', n, { panel: 'precast' })])];
  const lobbyBays = [bay('curtain', 25, { card: 'lobby', glow: true, paneGroup: 1, glazing: { inset: 0.02, sill: 0.0, head: 4.6 } }), bay('lobby', 6.2, { use: 'lobby', door: `${id}:lobby-door`, glow: true, glazing: { head: 4.6 } }),
    bay('curtain', 25, { card: 'lobby', glow: true, paneGroup: 1, glazing: { inset: 0.02, sill: 0.0, head: 4.6 } }), bay('blank', 3.8, { panel: 'precast' })];
  const shaftFace = (fid, origin, yaw, n) => face(fid, { origin, yaw, length: n, height: top }, [row('floors', { y0: y1, y1: y1 + OF, storeys: [3, 3 + NS], repeat: NS }, cw(n, 0.9, 3.5))]);
  const crownFace = (fid, origin, yaw, n) => face(fid, { origin, yaw, length: n, height: top }, [row('crown', { y0: y2, y1: y2 + OF, storeys: [3 + NS, 5 + NS], repeat: 2 }, [bay('blank', n, { panel: 'metal-panel' })])]);
  const faces = [
    face('podium-street', { origin: [pod[0], pod[3]], yaw: 0, length: len(pod), height: y1 }, [row('ground', { y0: 0, y1: LB, storeys: [0, 1] }, lobbyBays), podUpper(len(pod))]),
    face('podium-east', { origin: [pod[1], pod[3]], yaw: PI / 2, length: dep(pod), height: y1 }, [...blankRows(dep(pod)), podUpper(dep(pod))]),
    face('podium-back', { origin: [pod[1], pod[2]], yaw: PI, length: len(pod), height: y1 }, [...blankRows(len(pod)), podUpper(len(pod))]),
    face('podium-west', { origin: [pod[0], pod[2]], yaw: -PI / 2, length: dep(pod), height: y1 }, [...blankRows(dep(pod)), podUpper(dep(pod))]),
    shaftFace('shaft-street', [shaft[0], shaft[3]], 0, len(shaft)), shaftFace('shaft-east', [shaft[1], shaft[3]], PI / 2, dep(shaft)),
    shaftFace('shaft-back', [shaft[1], shaft[2]], PI, len(shaft)), shaftFace('shaft-west', [shaft[0], shaft[2]], -PI / 2, dep(shaft)),
    crownFace('crown-street', [crown[0], crown[3]], 0, len(crown)), crownFace('crown-east', [crown[1], crown[3]], PI / 2, dep(crown)),
    crownFace('crown-back', [crown[1], crown[2]], PI, len(crown)), crownFace('crown-west', [crown[0], crown[2]], -PI / 2, dep(crown)),
  ];
  // Podium walls are stone panels with glass runs; the shaft and crown walls start where the face rows say (y0 above 0), the
  // solid core below them is one box so nothing floats.
  envelope(s, id, faces.filter(f => f.id.startsWith('podium')), { wall: stone, thick: 0.4, light: L.win, random, lit: 0.4, litBand: 0.4, doorExtra: () => ({ lock: 'hours', radius: 3, color: '#9fc0cc', glass: true, leaves: 2 }) });
  envelope(s, id, faces.filter(f => f.id.startsWith('shaft')), { wall: glass, thick: 0.5, light: L.win, random, lit: 0.45, litBand: 0.45 });
  envelope(s, id, faces.filter(f => f.id.startsWith('crown')), { wall: '#9ba3a8', thick: 0.4 });
  const box = ([a, b, c, e], y, h, color) => s.box([(a + b) / 2, y + h / 2, (c + e) / 2], [b - a - 0.5, h, e - c - 0.5], color);
  box(shaft, y1 - 0.01, NS * OF + 0.02, '#4a5a64'); box(crown, y2 - 0.01, 2 * OF, '#9ba3a8');
  s.slab(pod[0] - 0.1, pod[1] + 0.1, pod[2] - 0.1, pod[3] + 0.1, y1 + 0.3, 0.3, '#9a978f');
  s.slab(shaft[0], shaft[1], shaft[2], shaft[3], y2 + 0.3, 0.3, '#9a978f'); s.slab(crown[0], crown[1], crown[2], crown[3], top + 0.3, 0.3, '#9a978f');
  for (const r of [pod, shaft, crown]) { const y = r === pod ? y1 : r === shaft ? y2 : top; for (const [a, b, c, e] of [[r[0], r[2], r[1], r[2]], [r[0], r[3], r[1], r[3]], [r[0], r[2], r[0], r[3]], [r[1], r[2], r[1], r[3]]]) s.rail(a, b, c, e, y + 0.3, 1.1, '#9a978f', 0.25); }
  // Podium roof terrace planters and the crown's mechanical units; a canopy over the entrance.
  for (const [x, z] of [[-22, 20], [22, 20], [-22, -26], [22, -26]]) s.box([x, y1 + 0.3 + 0.4, z], [6, 0.8, 2], '#7d8b6a');
  for (let k = 0; k < 4; k++) s.box([-12 + k * 8, top + 0.3 + 1.1, -8 + (k % 2) * 8], [4, 2.2, 3], '#aeb5ba');
  s.slab(-9, 5.2, 24, 28.6, 4.9, 0.3, '#d5d2cb'); s.trim([-1.9, 4.45, 28.65], [14.3, 1.0, 0.12], accent);
  s.lit([-1.9, 4.55, 27.0], [12, 0.04, 0.3], '#fff6e4', L.lobby); s.pool([-1.9, 0.03, 26.6], [6.5, 2.2], '#ffe9c0', L.lobby, { level: 0.4 });
  for (const x of [-8.6, 4.8]) s.box([x, 2.4, 28.2], [0.4, 4.8, 0.4], '#b7b3a8');
  s.sign(`${id}:name`, name, [-1.9, 4.45, 28.74], [11, 0.7, 0.05], { light: L.sign, background: '#1d2a36', color: '#ffe6b0' });
  s.sign(`${id}:crown-name`, name, [0, top - 1.2, crown[3] + 0.3], [22, 1.6, 0.1], { light: L.sign, background: '#1d2a36', color: '#ffe6b0', style: 'neon' });
  slotRows(s, -27, 27, 0, [32.5, 38.0, ...[]]);
  // Lobby (24 x 14 m x 5.5): stone floor, reception desk, seating, lift doors on the back wall. Sealed apart from the street door.
  const [lx0, lx1, lz0, lz1] = [-14, 10, 10, 24];
  s.wall(lx0, lz0, lx1, lz0, 0, LB, 0.3, '#d9d4c7'); s.wall(lx0, lz0, lx0, lz1, 0, LB, 0.3, '#d9d4c7'); s.wall(lx1, lz0, lx1, lz1, 0, LB, 0.3, '#d9d4c7');
  s.detail([-2, 0.012, 17], [23.4, 0.02, 13.4], '#c4bfb0', { cover: true }); s.detail([-2, LB - 0.012, 17], [23.4, 0.02, 13.4], '#f3efe6', { cover: true });
  s.detail([-2, 0.55, 15.0], [5.0, 1.1, 1.1], '#5a4b43', { solid: true }); s.detail([-2, 1.13, 15.0], [5.1, 0.06, 1.2], '#2f3638');
  for (const x of [-12.7, -9.5, -6.3, -3.1, 0.1]) { s.detail([x + 5, 1.15, lz0 + 0.2], [1.9, 2.3, 0.1], '#b3bcc2', { tag: 'lift' }); }
  for (const x of [-9, 6]) s.detail([x, 0.4, 20.5], [2.4, 0.8, 0.9], '#4c6b78', { solid: true, tag: 'sofa' });
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) ceilingLight(s, -11 + i * 6, LB - 0.1, 13.5 + j * 6, L.lobby, { width: 2.0, depth: 0.6, pool: 4.2, level: 0.32 });
  s.cell(`${id}:lobby`, [(lx0 + lx1) / 2, LB / 2, (lz0 + lz1) / 2], [lx1 - lx0 - 0.3, LB, lz1 - lz0 - 0.3], [`${id}:lobby-door`]);
  s.spawn(`${id}:guard`, 'staff', [-2, 0, 13.3], 0); s.spawn(`${id}:visitor`, 'resident', [-8, 0, 20], 0);
  const storeys = [{ use: 'lobby', height: LB }, { use: 'office', height: OF }, { use: 'office', height: OF },
    ...Array.from({ length: NS }, () => ({ use: 'office', height: OF })), { use: 'mechanical', height: OF }, { use: 'mechanical', height: OF }];
  const facade = facadeSpec({ style: 'curtain-wall', palette: { wall: stone, trim: '#9a978f', accent, glass, roof: '#9a978f' }, storeys, faces,
    trims: { parapet: { height: 1.1 }, setbacks: { podium: [60, 56], shaft: [52, 46], crown: [36, 30] } }, roof: { kind: 'flat', parapet: 1.1 }, night: { windowLit: { office: 0.45 }, crown: 'sign' },
    notes: 'Shaft floor plate 52 x 46 m = 2,392 m2; core to glass 12.8-14.3 m; curtain module 1.5 m with a 0.9 m spandrel.' });
  d.name = name;
  return realDescriptor(d, { enterable: 'lobby', lot: [64, 76], building: [60, 56], storeys, facade,
    plan: { entrance: [-1.9, 24], podium: [60, 56], shaft: { width: 52, depth: 46, area: 2392, storeys: NS }, crown: [36, 30], lobby: [24, 14], floors: NS + 5, storeyHeights: { lobby: LB, office: OF } } });
}

/**
 * Apartment block on a 56 x 40 m lot: a 48 x 20 m double-loaded block (960 m2 a floor), a 4.5 m lobby floor and five 3.1 m
 * residential floors (20 m), balconies on the car-park side, a front car park on the 18.3 m module. Tier B: a 12 x 8 m lobby.
 */
export function apartmentReal(id, { random, name, kerb = 0.16, edge = 23 }) {
  const d = emptyDescriptor(id, 'apartment-real');
  const s = createShell(d);
  const wall = pick(random, ['#e8d9c0', '#d9e4de', '#efd2c4', '#e4dcc2']), accent = pick(random, TRIM);
  const [LB, RS, NF] = [4.5, STOREY.residential, 5], [x0, x1, zb, zf] = [-24, 24, -18, 2], top = LB + NF * RS;
  const L = { sign: `${id}:sign`, lobby: `${id}:lobby`, win: `${id}:windows`, yard: `${id}:yard` };
  s.light(L.sign, 'sign'); s.light(L.lobby, 'interior'); s.light(L.win, 'window'); s.light(L.yard, 'walkway');
  paved(s, [0, 0.006, 0], [56, 0.012, 40], C.ASPHALT); paved(s, [0, 0.012, -0.0], [52, 0.01, 36], '#b3ae9f');
  paved(s, [0, 0.014, -18.1], [56, 0.01, 3.8], C.GRASS);
  driveways(s, [-20], edge, kerb, 7.3);
  slotRows(s, -24, 24, 0, [7.2, 17.8]);
  const win = (w, card = 'apartment') => (card === 'lobby' ? bay('storefront', w, { card, glow: true, glazing: { inset: 0.15, sill: 0.5, head: 3.4 } }) : windowBay(w, { win: 1.6, sill: 0.9, head: 2.3, card }));
  const groundStreet = [...Array.from({ length: 7 }, () => win(3.0, 'lobby')), bay('lobby', 6.0, { use: 'lobby', door: `${id}:lobby-door`, glow: true, glazing: { head: 3.4 } }), ...Array.from({ length: 7 }, () => win(3.0, 'lobby'))];
  const upperStreet = Array.from({ length: 16 }, (_, i) => (i % 4 === 1 ? bay('balcony', 3.0, { card: 'apartment', balcony: 1.6 }) : win(3.0)));
  const upperBack = Array.from({ length: 16 }, () => win(3.0));
  const sideRows = n => [row('ground', { y0: 0, y1: LB, storeys: [0, 1] }, [bay('blank', n)]), row('floors', { y0: LB, y1: LB + RS, storeys: [1, 1 + NF], repeat: NF }, [bay('blank', 2.5), windowBay(3.5, { win: 1.2 }), bay('blank', n - 6.0)])];
  const faces = [
    face('street', { origin: [x0, zf], yaw: 0, length: 48, height: top }, [row('ground', { y0: 0, y1: LB, storeys: [0, 1] }, groundStreet), row('floors', { y0: LB, y1: LB + RS, storeys: [1, 1 + NF], repeat: NF }, upperStreet)]),
    face('east', { origin: [x1, zf], yaw: PI / 2, length: 20, height: top }, sideRows(20)),
    face('back', { origin: [x1, zb], yaw: PI, length: 48, height: top }, [row('ground', { y0: 0, y1: LB, storeys: [0, 1] }, Array.from({ length: 16 }, () => win(3.0, 'storage'))), row('floors', { y0: LB, y1: LB + RS, storeys: [1, 1 + NF], repeat: NF }, upperBack)]),
    face('west', { origin: [x0, zb], yaw: -PI / 2, length: 20, height: top }, sideRows(20)),
  ];
  envelope(s, id, faces, { wall, thick: 0.3, light: L.win, random, lit: 0.5, litBand: 0.5, frame: '#3c464b', backing: { depth: 1.1, color: '#bfb39e' }, doorExtra: () => ({ lock: 'never', radius: 2.6, color: '#9fc0cc', glass: true, leaves: 2 }) });
  roofEdge(s, [x0, x1, zb, zf], top, 1.0, wall);
  s.trim([0, LB + 0.1, zf + 0.12], [48.4, 0.4, 0.08], accent);
  for (let k = 1; k < NF; k++) s.trim([0, LB + k * RS - 0.05, zf + 0.1], [48.2, 0.16, 0.06], '#e9e5da');
  s.slab(-6.5, 6.5, zf, zf + 2.8, 3.9, 0.4, '#d5d2cb'); s.trim([0, 3.55, zf + 2.82], [13.2, 0.8, 0.12], accent); s.lit([0, 3.45, zf + 1.6], [10, 0.04, 0.3], '#fff6e4', L.lobby); s.pool([0, 0.03, zf + 1.6], [5.5, 1.8], '#ffe9c0', L.lobby, { level: 0.4 }); for (const x of [-6.2, 6.2]) s.box([x, 1.95, zf + 2.6], [0.3, 3.9, 0.3], '#b7b3a8');
  s.sign(`${id}:name`, name, [0, top + 0.7, zf + 0.2], [10, 1.1, 0.1], { light: L.sign, background: accent });
  s.sign(`${id}:lobby-sign`, 'RESIDENTS LOBBY', [0, 3.55, zf + 2.9], [6.4, 0.55, 0.05], { light: L.lobby, background: '#1f2b36', color: '#f6efe0' });
  for (let k = 0; k < 4; k++) s.box([-16 + k * 10, top + 0.3 + 0.8, -8], [3, 1.6, 2.4], '#aeb5ba');
  s.box([22, 0.9, -20.0 + 0.5], [3.6, 1.8, 3.0], '#3e6b52');
  // Lobby: 12 x 8 m x 4.5 m behind the entrance, mailboxes on one wall, a desk; sealed apart from the street door.
  const [lx0, lx1, lz0, lz1] = [-6, 6, -6, zf];
  s.wall(lx0, lz0, lx1, lz0, 0, LB, 0.25, '#e6e0d2'); s.wall(lx0, lz0, lx0, lz1, 0, LB, 0.25, '#e6e0d2'); s.wall(lx1, lz0, lx1, lz1, 0, LB, 0.25, '#e6e0d2');
  s.detail([0, 0.012, -2], [11.6, 0.02, 7.6], '#c9c2b2', { cover: true }); s.detail([0, LB - 0.012, -2], [11.6, 0.02, 7.6], '#f3efe6', { cover: true });
  s.detail([-3.6, 1.2, lz0 + 0.25], [3.6, 1.6, 0.15], '#8d969b', { tag: 'mailboxes' }); s.detail([2.5, 0.55, -3.5], [3.0, 1.1, 0.9], '#6b4b3a', { solid: true });
  for (const x of [-3, 3]) ceilingLight(s, x, LB - 0.1, -2, L.lobby, { width: 1.8, depth: 0.5, pool: 3.2, level: 0.32 });
  s.cell(`${id}:lobby`, [0, LB / 2, -2], [11.7, LB, 7.7], [`${id}:lobby-door`]);
  s.spawn(`${id}:resident-1`, 'resident', [-3, 0, 1.0], 0);
  const storeys = [{ use: 'lobby', height: LB }, ...Array.from({ length: NF }, () => ({ use: 'residential', height: RS }))];
  const facade = facadeSpec({ style: 'stucco-band', palette: { wall, trim: accent, accent, glass: '#41575f', roof: '#9a978f' }, storeys, faces,
    trims: { parapet: { height: 1.0 }, band: { y: LB, height: 0.4, color: accent }, balcony: { depth: 1.6, guard: 1.0 } }, night: { windowLit: { residential: 0.5 } } });
  d.name = name;
  return realDescriptor(d, { enterable: 'lobby', lot: [56, 40], building: [48, 20], storeys, facade, plan: { entrance: [0, zf], floors: NF + 1, floorPlate: 960, apartmentDepth: 20, lobby: [12, 8], units: NF * 8, stall: PARKING.stall } });
}
