// Tall-building forms: the pieces a skyline is read by from kilometres away. A box of the right height is not yet a tower;
// what makes one readable at 2 km is its silhouette: a podium, a shaft that steps back, a crown or mechanical penthouse,
// plant on the roof, the odd spire. Engine-free; every piece is a massing.js box, so a form costs instances, not draws.
//
//   towerMasses(base, random)   one building as pieces: base = { x, z, y0, y1, width, depth, yaw, color, facade, type,
//                               group, form } (y1 = the main roof); returns masses, the topmost flagged `beacon` when tall
//   landmarkMasses(spec)        a named landmark (spire tower, church, mast, lighthouse, water tower, bridge pylons)
//
// Every piece carries `h`: the height of the whole building above its ground, so a tier that drops low buildings
// (tierMasses minRegionHeight) keeps a tall building's crown and spire with it. Roof plant is flagged `detail` (LOW and
// MINIMAL leave it out).
import { facadeSpec } from '../facades/params.js';
import { mass } from './massing.js';

/** Forms for tall buildings, in the order a pick draws them. */
export const FORMS = Object.freeze(['plain', 'setback', 'crown', 'stepped', 'spire', 'slab']);
/** Structures at least this tall above the ground get an aviation light (a red point sprite) on their top. */
export const BEACON_HEIGHT = 90;

const between = (random, lo, hi) => lo + (hi - lo) * random();
const pick = (random, list) => list[Math.floor(random() * list.length) % list.length];

const PLANT = '#a7a9a6';
const METAL = ['#8e969b', '#b4b8b8', '#6f777c', '#c9c7bf'];

/** A facade without windows (crowns, plant, masts): plain panel of `layer`. */
const blank = (seed, layer = 'concrete', wear = 0.4) => facadeSpec({ layer, scheme: 'none', seed: seed % 1, room: null, roof: 'membrane', lit: 0, wear });

/** The facade of an upper piece: the same walls and windows, no lobby storey (it starts on a typical floor). */
function upper(facade) {
  if (!facade) return null;
  return facadeSpec({ ...facade, window: { ...facade.window }, flags: facade.flags & ~(16 | 1 | 2 | 4 | 8), ground: facade.storey, parapet: Math.min(facade.parapet, 1.2) });
}

/**
 * One tall building as its silhouette pieces. `base.form` picks the form (else one is drawn from `random`), `base.y1` is
 * the top of the main mass. Pieces stay inside the base footprint, so a form never reaches over its lot.
 */
export function towerMasses(base, random, { beaconHeight = BEACON_HEIGHT, plant = true } = {}) {
  const ground = base.y0, H = base.y1 - base.y0;
  // A condominium is mostly a slab; some are terraced (wedding cake), set back or crowned with a penthouse block.
  const form = base.form ?? (base.type === 'condo' ? pick(random, ['slab', 'slab', 'slab', 'stepped', 'setback', 'crown'])
    : pick(random, ['plain', 'setback', 'setback', 'crown', 'crown', 'stepped', 'spire']));
  const out = [];
  const piece = (fx, fz, y0, y1, extra = {}) => mass({
    x: base.x + fx.dx, z: base.z + fz.dz, y0, y1, width: fx.w, depth: fz.d, yaw: base.yaw ?? 0, color: base.color, facade: base.facade,
    group: base.group ?? 'region', type: base.type, form, ...extra, h: H,
  });
  // Footprints relative to the base (dx along x, dz along z; offsets keep every piece inside the one below).
  const at = (w, d, dx = 0, dz = 0) => [{ w, dx }, { d, dz }];
  let top = base.y1, topW = base.width, topD = base.depth, cx = 0, cz = 0;
  const shaft = (y0, y1, w, d, dx = 0, dz = 0, facade = base.facade) => {
    const [fx, fz] = at(w, d, dx, dz);
    out.push(piece(fx, fz, y0, y1, { facade }));
    top = y1; topW = w; topD = d; cx = dx; cz = dz;
  };
  if (form === 'setback' && H > 45) {
    // One or two setbacks: the shaft steps in at 55-72 % and again near the top, as zoning envelopes shaped them.
    const h1 = ground + H * between(random, 0.55, 0.72), k1 = between(random, 0.74, 0.86);
    shaft(ground, h1, base.width, base.depth);
    const two = H > 90 && random() < 0.6;
    const h2 = two ? ground + H * between(random, 0.84, 0.92) : base.y1;
    shaft(h1, h2, base.width * k1, base.depth * k1, 0, 0, upper(base.facade));
    if (two) shaft(h2, base.y1, base.width * k1 * 0.72, base.depth * k1 * 0.72, 0, 0, upper(base.facade));
  } else if (form === 'stepped' && H > 50) {
    // Wedding cake: three or four tiers, each a little smaller and shorter.
    const tiers = random() < 0.5 ? 3 : 4;
    let y = ground, w = base.width, d = base.depth;
    const share = tiers === 3 ? [0.62, 0.24, 0.14] : [0.52, 0.24, 0.14, 0.1];
    for (let t = 0; t < tiers; t++) {
      const y1 = t === tiers - 1 ? base.y1 : y + H * share[t];
      shaft(y, y1, w, d, 0, 0, t ? upper(base.facade) : base.facade);
      y = y1; w *= 0.8; d *= 0.8;
    }
  } else if (form === 'slab') {
    // A condominium slab: long and thin, with a penthouse storey set back at one end.
    shaft(ground, base.y1, base.width, base.depth);
    if (H > 30 && random() < 0.7) {
      const pw = base.width * between(random, 0.35, 0.6), side = random() < 0.5 ? -1 : 1;
      const storey = base.facade?.storey ?? 3.1;
      shaft(base.y1, base.y1 + storey * (random() < 0.5 ? 1 : 2), pw, base.depth * 0.8, side * (base.width - pw) / 2 * 0.8, 0, upper(base.facade));
    }
  } else {
    shaft(ground, base.y1, base.width, base.depth);
  }
  if ((form === 'crown' || form === 'spire') && H > 40) {
    // A mechanical crown: a solid box of metal or precast over most of the top, a storey or three high.
    const k = between(random, 0.5, 0.72), ch = Math.max(6, H * between(random, 0.05, 0.09));
    shaft(top, top + ch, topW * k, topD * k, cx, cz, blank(base.facade?.seed ?? 0.3, random() < 0.5 ? 'metal-rib' : 'concrete', 0.3));
    out[out.length - 1].color = pick(random, METAL);
  }
  if (form === 'spire' && H > 60) {
    // A spire or a mast: a few metres square, a fifth of the tower again.
    const s = between(random, 2.4, 4.2), sh = H * between(random, 0.14, 0.26);
    shaft(top, top + sh, s, s, cx, cz, blank(0.7, 'metal-rib', 0.2));
    out[out.length - 1].color = '#c6c9ca';
  }
  if (plant && H > 18 && form !== 'spire') {
    // Roof plant: a lift overrun and a cooling-tower block or two, set in from the parapet.
    const n = H > 60 ? 2 + (random() < 0.5 ? 1 : 0) : 1;
    for (let i = 0; i < n; i++) {
      const pw = Math.min(topW * 0.4, between(random, 4, 9)), pd = Math.min(topD * 0.4, between(random, 4, 8));
      const dx = cx + (random() - 0.5) * (topW - pw) * 0.7, dz = cz + (random() - 0.5) * (topD - pd) * 0.7;
      const [fx, fz] = at(pw, pd, dx, dz);
      out.push(piece(fx, fz, top - 0.2, top + between(random, 2.6, 5), { facade: blank(0.2 + i * 0.3, 'concrete', 0.5), color: PLANT, detail: true }));
    }
  }
  const highest = out.reduce((best, m) => (m.y1 > best.y1 && !m.detail ? m : best), out[0]);
  if (highest.y1 - ground >= beaconHeight) highest.beacon = true;
  return out;
}

/**
 * A named landmark as masses. kind:
 *   'tower'      a tall office tower with setbacks, crown and spire (height = roof of the shaft)
 *   'church'     a nave with a bell tower and spire (height = spire tip)
 *   'mast'       a guyed radio mast (height = tip), with aviation lights up it
 *   'lighthouse' a white tower with a lantern
 *   'water'      a water tower: a tank on a column
 *   'pylons'     the two towers of a cable-stayed bridge over `line` ([[x, z], [x, z]] of the main span)
 * Returns { masses, beacons: [x, y, z, ...] }.
 */
export function landmarkMasses({ kind, x, z, ground = 0, height = 100, yaw = 0, color = null, seed = 0.5, line = null, deck = 0 }) {
  const masses = [], beacons = [];
  let s = Math.floor(seed * 2 ** 31) >>> 0;
  const random = () => ((s = Math.imul(s ^ (s >>> 15), 2246822519) + 0x6d2b79f5 >>> 0) / 4294967296);
  const box = (dx, dz, y0, y1, w, d, c, facade = blank(seed, 'concrete', 0.35), extra = {}) =>
    masses.push(mass({ x: x + dx, z: z + dz, y0, y1, width: w, depth: d, yaw, color: c, facade, group: 'region', type: 'landmark', h: y1 - ground, ...extra }));
  if (kind === 'tower') {
    const facade = facadeSpec({ layer: 'concrete', scheme: 'curtain', seed, bay: 1.5, storey: 4.0, ground: 6, parapet: 1.2,
      window: { width: 1.5, sill: 0, head: 4 }, room: 'office', lit: 0.5, wear: 0.25, trim: 0.8 });
    const w = Math.max(32, height * 0.17);
    masses.push(...towerMasses({ x, z, y0: ground, y1: ground + height, width: w, depth: w * 0.86, yaw, color: color ?? '#c9ccc9', facade,
      group: 'region', type: 'landmark', form: 'setback' }, random, { plant: false }));
    const top = masses.reduce((m, p) => Math.max(m, p.y1), 0);
    box(0, 0, top, top + height * 0.1, w * 0.3, w * 0.3, '#9aa1a5', blank(seed, 'metal-rib', 0.2));
    box(0, 0, top + height * 0.1, top + height * 0.32, 2.6, 2.6, '#d4d6d6', blank(seed, 'metal-rib', 0.1));
    for (const m of masses) m.beacon = false;
    beacons.push(x, top + height * 0.32 + 0.6, z);
  } else if (kind === 'church') {
    const stone = color ?? '#cbbf9f';
    const facade = facadeSpec({ layer: 'stucco', scheme: 'punched', seed, bay: 6, storey: 9, ground: 9, parapet: 1, window: { width: 2.2, sill: 2, head: 7.5 },
      room: 'dark', lit: 0.15, wear: 0.5 });
    box(0, 0, ground, ground + 22, 70, 28, stone, facade);
    masses.push({ x, z, y0: ground + 22, y1: ground + 33, width: 70.6, depth: 28.6, yaw, color: '#5d5f63', kind: 'gable', group: 'region', type: 'landmark', h: height,
      facade: facadeSpec({ layer: 'roof-tile', scheme: 'none', seed, roof: 'roof-tile', room: null, wear: 0.4 }) });
    const tx = -40;
    box(Math.cos(yaw) * tx, -Math.sin(yaw) * tx, ground, ground + height * 0.55, 12, 12, stone, facade);
    box(Math.cos(yaw) * tx, -Math.sin(yaw) * tx, ground + height * 0.55, ground + height * 0.68, 9, 9, stone, facade);
    box(Math.cos(yaw) * tx, -Math.sin(yaw) * tx, ground + height * 0.68, ground + height, 3.2, 3.2, '#6a6e70', blank(seed, 'metal-rib', 0.3));
  } else if (kind === 'mast') {
    // A lattice mast reads as a thin grey line; lights every ~80 m up it, as obstruction lighting has.
    box(0, 0, ground, ground + height, 2.2, 2.2, '#b9bcbd', blank(seed, 'metal-rib', 0.2));
    box(0, 0, ground, ground + 6, 14, 10, '#c8c4ba', blank(seed, 'concrete', 0.5));
    for (let y = height; y > 40; y -= 80) beacons.push(x, ground + y + 0.8, z);
  } else if (kind === 'lighthouse') {
    box(0, 0, ground, ground + height * 0.86, 7, 7, color ?? '#efece4', blank(seed, 'stucco', 0.3));
    box(0, 0, ground + height * 0.86, ground + height, 4.6, 4.6, '#3a3f42', blank(seed, 'metal-rib', 0.2));
    beacons.push(x, ground + height + 0.5, z);
  } else if (kind === 'water') {
    // A municipal water tower: a column and a wide tank (painted pale), as suburbs everywhere have.
    box(0, 0, ground, ground + height * 0.72, 3.4, 3.4, '#d0d2cf', blank(seed, 'concrete', 0.3));
    box(0, 0, ground + height * 0.68, ground + height, 13, 13, color ?? '#e6e8e4', blank(seed, 'metal-rib', 0.25));
  } else if (kind === 'pylons' && line) {
    // Cable-stayed main span: two concrete towers astride the deck, a deck between them; stays are under a pixel far off.
    const [[ax, az], [bx, bz]] = line;
    const len = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / len, uz = (bz - az) / len, ry = Math.atan2(-(bz - az), bx - ax);
    for (const t of [0.22, 0.78]) {
      const px = ax + (bx - ax) * t, pz = az + (bz - az) * t;
      for (const side of [-1, 1]) {
        masses.push(mass({ x: px - uz * side * 13, z: pz + ux * side * 13, y0: ground, y1: ground + height, width: 5, depth: 4, yaw: ry, color: '#d8d6cf',
          facade: blank(seed, 'concrete', 0.3), group: 'region', type: 'landmark', h: height }));
      }
      masses.push(mass({ x: px, z: pz, y0: ground + height * 0.82, y1: ground + height * 0.88, width: 5, depth: 30, yaw: ry, color: '#d8d6cf',
        facade: blank(seed, 'concrete', 0.3), group: 'region', type: 'landmark', h: height }));
      beacons.push(px - uz * 13, ground + height + 0.6, pz + ux * 13, px + uz * 13, ground + height + 0.6, pz - ux * 13);
    }
    masses.push(mass({ x: (ax + bx) / 2, z: (az + bz) / 2, y0: ground + deck - 2.5, y1: ground + deck, width: len, depth: 24, yaw: ry, color: '#bdbab2',
      facade: blank(seed, 'concrete', 0.4), group: 'region', type: 'deck', h: height }));
  }
  if (beacons.length === 0) {
    const highest = masses.reduce((best, m) => (m.kind !== 'gable' && m.y1 > best.y1 ? m : best), masses[0]);
    if (highest && highest.y1 - ground >= BEACON_HEIGHT) beacons.push(highest.x, highest.y1 + 0.6, highest.z);
  }
  return { masses, beacons };
}

/** Aviation-light points [x, y, z, ...] on the masses flagged `beacon` (towerMasses), into `out`. */
export function beaconsOf(masses, out = []) {
  for (const m of masses) if (m.beacon) out.push(m.x, m.y1 + 0.6, m.z);
  return out;
}
