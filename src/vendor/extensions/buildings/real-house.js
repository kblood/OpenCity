// Real-size house (R7-3): a 17.4 x 12 m = 209 m2 single-storey house with a two-car garage, lanai and pool on a 21 x 37.5 m
// = 788 m2 lot (NAHB median new lot 780-794 m2, Census median new home 212 m2). Tier C: exterior only; its doors are flat leaves.
import { createShell, emptyDescriptor } from './grammar.js';
import { STOREY } from './real-scale.js';
import { bay, face, facadeSpec, row, windowBay } from './real-facade.js';
import { envelope } from './real-envelope.js';
import { C, PI, STUCCO, TRIM, driveways, paved, pick, realDescriptor } from './real-parts.js';

export function houseReal(id, { random, name, kerb = 0.16, edge = 21.75, vegetation = true }) {
  const d = emptyDescriptor(id, 'house-real');
  const s = createShell(d);
  const wall = pick(random, STUCCO), accent = pick(random, TRIM), roofColor = pick(random, ['#b5603f', '#8a5a44', '#7d7f84', '#a8553a']);
  const H = 3.2, OV = 0.9,  [x0, x1, zb, zf] = [-8.7, 8.7, -1, 11], W = x1 - x0, D = zf - zb;
  const L = { win: `${id}:windows`, porch: `${id}:porch`, pool: `${id}:pool` };
  s.light(L.win, 'window'); s.light(L.porch, 'walkway'); s.light(L.pool, 'pool');
  paved(s, [0, 0.006, 0], [21, 0.012, 37.5], C.GRASS);
  paved(s, [-5.8, 0.012, 15.0], [5.8, 0.012, 7.8], '#b7b3a8');                    // driveway to the road
  paved(s, [0.9, 0.012, 14.4], [1.4, 0.012, 7.0], '#cfc9bb');                     // front walk
  driveways(s, [-5.8], edge, kerb, 5.8);
  const w = (n, win, card = 'apartment') => windowBay(n, { win, sill: 0.9, head: 2.1, card });
  const faces = [
    face('street', { origin: [x0, zf], yaw: 0, length: W, height: H }, [row('ground', { y0: 0, y1: H, storeys: [0, 1] },
      [bay('garage-door', 5.8, { use: 'garageDouble' }), bay('blank', 0.6), w(2.2, 1.8), bay('entrance', 2.0, { use: 'residential', color: accent, sidelights: true }), w(2.2, 1.8), bay('blank', 0.6), w(4.0, 1.8)])]),
    face('east', { origin: [x1, zf], yaw: PI / 2, length: D, height: H }, [row('ground', { y0: 0, y1: H, storeys: [0, 1] }, [bay('blank', 2.0), w(2.4, 1.8), bay('blank', 3.0), w(2.4, 1.8), bay('blank', 2.2)])]),
    face('back', { origin: [x1, zb], yaw: PI, length: W, height: H }, [row('ground', { y0: 0, y1: H, storeys: [0, 1] }, [bay('blank', 1.4), w(3.0, 1.8), bay('storefront', 6.0, { card: 'apartment', glazing: { inset: 0.05, sill: 0.0, head: 2.2 } }), w(3.0, 1.8), w(3.0, 1.8), bay('blank', 1.0)])]),
    face('west', { origin: [x0, zb], yaw: -PI / 2, length: D, height: H }, [row('ground', { y0: 0, y1: H, storeys: [0, 1] }, [bay('blank', 2.2), w(2.4, 1.8), bay('blank', 3.0), w(2.4, 1.8), bay('blank', 2.0)])]),
  ];
  envelope(s, id, faces, { wall, thick: 0.25, light: L.win, random, lit: 0.4, litBand: 0.5, frame: '#e9e5da' });
  s.slab(x0, x1, zb, zf, H + 0.1, 0.2, '#e9e5da');                                 // ceiling plate under the roof
  // Gable roof (4:12), ridge along x at z = 5; eaves 0.9 m out; stucco gable ends stacked in six steps.
  const ridge = 5, rise = 2.7;
  for (const [ze, name] of [[zf + OV, 'front'], [zb - OV, 'back']]) s.ramp(0, W + 2 * OV, ze, H, ridge, H + rise, 0.2, roofColor);
  for (const sx of [x0, x1]) for (let i = 0; i < 6; i++) { const half = (D / 2) * (1 - i / 6), top = rise * (1 - half / (D / 2 + OV)) - 0.03; if (top > 0.05) s.box([sx, H + top / 2, ridge], [0.25, top, 2 * half], wall); }
  s.trim([0, H + rise + 0.05, ridge], [W + 2 * OV + 0.1, 0.2, 0.35], roofColor);
  s.trim([0, H + 0.12, zf + OV + 0.02], [W + 2 * OV + 0.1, 0.24, 0.1], '#e9e5da'); s.trim([0, H + 0.12, zb - OV - 0.02], [W + 2 * OV + 0.1, 0.24, 0.1], '#e9e5da');
  // Entry porch, garage door panels, mailbox.
  s.slab(-1.1, 2.9, zf, zf + 1.8, H - 0.1, 0.18, '#d5d2cb'); for (const x of [-0.9, 2.7]) s.box([x, (H - 0.1) / 2, zf + 1.65], [0.2, H - 0.1, 0.2], '#e9e5da');
  s.trim([-5.8, H - 0.45, zf + 0.07], [5.8, 0.1, 0.06], '#e9e5da');
  // Mailbox on a 1.05 m post: a 0.5 m long, 0.2 m wide arched box (long axis along the kerb), flag up.
  s.box([8.0, 0.525, 16.6], [0.1, 1.05, 0.1], '#59606a'); s.trim([8.0, 1.15, 16.6], [0.2, 0.2, 0.5], '#3c464b'); s.trim([8.0, 1.27, 16.6], [0.16, 0.05, 0.44], '#3c464b'); s.trim([8.12, 1.3, 16.45], [0.03, 0.18, 0.04], '#c93d31');
  // Porch: a wall lantern beside the door with its pool on the porch, a ceiling downlight, and a coach light either side of the garage door.
  const lantern = (x, y, pool) => {
    s.trim([x, y, zf + 0.15], [0.14, 0.34, 0.1], '#2f353a'); s.lit([x, y, zf + 0.21], [0.1, 0.24, 0.04], '#ffe2b0', L.porch);
    s.trim([x, y + 0.2, zf + 0.15], [0.18, 0.05, 0.14], '#2f353a');
    s.pool([x, 0.03, zf + pool.reach], pool.r, '#ffe2b0', L.porch, { level: 0.35 });
  };
  lantern(2.15, 1.9, { reach: 1.0, r: 1.7 });
  s.trim([0.9, H - 0.22, zf + 1.0], [0.34, 0.06, 0.34], '#2f353a'); s.lit([0.9, H - 0.26, zf + 1.0], [0.26, 0.02, 0.26], '#ffe2b0', L.porch);
  s.pool([0.9, 0.03, zf + 1.1], 1.9, '#ffe2b0', L.porch, { level: 0.35 });
  for (const x of [-8.35, -3.25]) lantern(x, 2.05, { reach: 1.4, r: 2.3 });
  // Lanai and pool behind: a 17.4 x 6 m deck, a 4.5 x 9 m pool, a screen cage (frame only) 3.4 m high.
  paved(s, [0, 0.03, -7.0], [17.4, 0.04, 12], '#d9d3c4');
  s.lit([0, 0.065, -8.0], [9, 0.02, 4.5], '#5fb6c9', L.pool, { level: 0.75, water: true });
  for (const [x, z, ww, dd] of [[0, -5.65, 9.4, 0.2], [0, -10.35, 9.4, 0.2], [-4.6, -8, 0.2, 4.7], [4.6, -8, 0.2, 4.7]]) s.trim([x, 0.08, z], [ww, 0.1, dd], '#efe9dc');
  // Screen enclosure: 100 mm aluminium posts every 2.9 m, a 0.5 m knee wall, a chair rail, a top beam, screen panels in every
  // bay and a screen roof of panels between beams that tie back to the house. (Screens are tinted panes; the pool reads through.)
  const [cx0, cx1, cz0, cz1, CH, nx, nz] = [-8.7, 8.7, -12.9, zb, 3.4, 6, 4];
  const sx = i => cx0 + (cx1 - cx0) * i / nx, sz = j => cz0 + (cz1 - cz0) * j / nz, ALU = '#e9e5da';
  for (let i = 0; i <= nx; i++) s.trim([sx(i), CH / 2, cz0], [0.1, CH, 0.1], ALU);
  for (let j = 1; j < nz; j++) for (const x of [cx0, cx1]) s.trim([x, CH / 2, sz(j)], [0.1, CH, 0.1], ALU);
  for (const x of [cx0, cx1]) s.trim([x, CH / 2, cz1 - 0.05], [0.1, CH, 0.1], ALU);
  s.trim([0, 0.25, cz0], [cx1 - cx0, 0.5, 0.08], '#d9d3c4'); for (const x of [cx0, cx1]) s.trim([x, 0.25, (cz0 + cz1) / 2], [0.08, 0.5, cz1 - cz0], '#d9d3c4');   // knee walls
  for (const y of [1.1, CH]) {   // chair rail and top beam round the three open sides
    s.trim([0, y, cz0], [cx1 - cx0 + 0.1, y === CH ? 0.14 : 0.07, 0.1], ALU);
    for (const x of [cx0, cx1]) s.trim([x, y, (cz0 + cz1) / 2], [0.1, y === CH ? 0.14 : 0.07, cz1 - cz0], ALU);
  }
  for (let i = 0; i < nx; i++) {
    s.pane(`${id}:cage-far-${i}`, [(sx(i) + sx(i + 1)) / 2, (0.5 + CH) / 2, cz0], [sx(i + 1) - sx(i) - 0.1, CH - 0.55, 0.03], { smashable: false });
    s.trim([(sx(i) + sx(i + 1)) / 2, CH + 0.1, (cz0 + cz1) / 2], [0.08, 0.1, cz1 - cz0], ALU);   // roof beam between screen panels
    s.pane(`${id}:cage-roof-${i}`, [(sx(i) + sx(i + 1)) / 2, CH + 0.04, (cz0 + cz1) / 2], [sx(i + 1) - sx(i) - 0.14, 0.03, cz1 - cz0 - 0.1], { smashable: false });
  }
  s.trim([cx1, CH + 0.1, (cz0 + cz1) / 2], [0.08, 0.1, cz1 - cz0], ALU);
  for (let j = 0; j < nz; j++) for (const x of [cx0, cx1]) s.pane(`${id}:cage-${x < 0 ? 'w' : 'e'}-${j}`, [x, (0.5 + CH) / 2, (sz(j) + sz(j + 1)) / 2], [0.03, CH - 0.55, sz(j + 1) - sz(j) - 0.1], { smashable: false });
  for (const x of [-2, 2]) s.trim([x, 0.22, -11.6], [0.7, 0.35, 1.9], '#efe9dc', { tag: 'lounger' });
  // Vegetation PLACEHOLDER (R7-8 places CC0 palms and shrubs as GLBs and passes vegetation: false): a few low, rounded, soft clumps, no palm.
  if (vegetation) {
    const SOFT = ['#7fa874', '#8bb47e', '#96bf88'];
    const clump = (x, z, r) => {
      s.box([x, r * 0.35, z], [r * 1.9, r * 0.7, r * 1.7], SOFT[0], { yaw: random() * PI });
      s.box([x, r * 0.35, z], [r * 1.7, r * 0.7, r * 1.9], SOFT[1], { yaw: random() * PI });
      s.box([x, r * 0.62, z], [r * 1.2, r * 0.5, r * 1.2], SOFT[2], { yaw: random() * PI });
    };
    for (const [x, z, r] of [[-2.0, 12.9, 0.7], [-0.9, 12.8, 0.5], [3.1, 12.9, 0.65], [4.4, 13.3, 0.45], [8.9, 17.6, 0.5]]) clump(x, z, r);
  }
  s.spawn(`${id}:resident`, 'resident', [0.9, 0, zf + 3], 0);
  const storeys = [{ use: 'dwelling', height: H }];
  const facade = facadeSpec({ style: 'stucco', palette: { wall, trim: '#e9e5da', accent, glass: '#41575f', roof: roofColor }, storeys, faces,
    trims: { plinth: { height: 0.3 }, eave: { overhang: OV } }, roof: { kind: 'gable', pitch: 5 / 12, ridge: 'x', rise, overhang: OV }, night: { windowLit: { dwelling: 0.4 } } });
  d.name = name;
  return realDescriptor(d, { enterable: 'exterior', lot: [21, 37.5], building: [W, D], storeys, facade, plan: { entrance: [0.9, zf], garage: [5.8, 6.0], pool: [9, 4.5], living: Math.round(W * D) - 36, roofPitch: '5:12' } });
}
