// R7-7b: the world systems of the real-scale core that are plain geometry on top of R7-5's streets, blocks and sites:
//
//   edgeSlabs     sidewalk slabs for the outer sides of the boundary streets (R7-5 left them at ground level, so a walker spawned
//                 there stood at y 0.16 over a floor at y 0)
//   alleyGap      the service alley between the two rows of a mid-rise block, as a gap in the block's slab
//   streetTrees   street trees and grass verges at real spacing (CC0-free: the legacy canopy kit, scaled)
//   stationPlan   which blocks hold police stations and rescue depots, and the boxes that make the building
//   realZones     habitat and sound zones from the real blocks (read by animals/real-sites.js and sound/city.js)
//
// Pure and deterministic. Nothing here runs for the legacy city.
import { hashParts, mulberry32 } from '../../vendor/extensions/world-layout/index.js';
import { REAL_SCALE, kerbToKerb, rightOfWay } from './scale.js';
import { CURB } from './real-tiles.js';

const STREETS = REAL_SCALE.streets;
export const VERGE = '#6f8a52', TREE_PIT = '#4a4d4d';

const covers = (rect, x, z) => x >= rect[0] - 1e-6 && x <= rect[2] + 1e-6 && z >= rect[1] - 1e-6 && z <= rect[3] + 1e-6;

/** Rectangle minus rectangles, as non-overlapping rectangles (the legacy water subtractRects, over plain arrays). */
export function subtractAll(area, cuts) {
  let pieces = [area];
  for (const [hx0, hz0, hx1, hz1] of cuts) {
    const next = [];
    for (const p of pieces) {
      const [x0, z0, x1, z1] = p;
      if (hx0 >= x1 || hx1 <= x0 || hz0 >= z1 || hz1 <= z0) { next.push(p); continue; }
      const cx0 = Math.max(x0, hx0), cx1 = Math.min(x1, hx1);
      if (hx0 > x0) next.push([x0, z0, hx0, z1]);
      if (hx1 < x1) next.push([hx1, z0, x1, z1]);
      if (hz0 > z0) next.push([cx0, z0, cx1, hz0]);
      if (hz1 < z1) next.push([cx0, hz1, cx1, z1]);
    }
    pieces = next;
  }
  return pieces.filter(([x0, z0, x1, z1]) => x1 - x0 > 0.05 && z1 - z0 > 0.05);
}

const classKerb = cls => kerbToKerb(STREETS[cls]) / 2;
const classInset = cls => Math.round(((rightOfWay(STREETS[cls]) - kerbToKerb(STREETS[cls])) / 2) * 100) / 100;
const classVerge = cls => STREETS[cls].strips.find(s => s.kind === 'verge')?.width ?? 0;

/**
 * Slab pieces for every sidewalk band no block slab covers. A band is the strip from a street's kerb out to its right-of-way edge,
 * on each side, along the whole street; the block slabs, the roads (junction boxes) and the alley gaps are cut out of it.
 */
export function edgeSlabs({ streets, slabs, roads, alleys = [] }) {
  const cuts = [...slabs, ...roads, ...alleys];
  const out = [];
  for (const street of streets) {
    const [a, b] = street.line, alongX = a[1] === b[1];
    const k = classKerb(street.class), ins = classInset(street.class);
    const lo = alongX ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]), hi = alongX ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]);
    const c = alongX ? a[1] : a[0];
    for (const side of [-1, 1]) {
      const near = c + side * k, far = c + side * (k + ins);
      const band = alongX ? [lo, Math.min(near, far), hi, Math.max(near, far)] : [Math.min(near, far), lo, Math.max(near, far), hi];
      out.push(...subtractAll(band, cuts));
    }
  }
  return out;
}

/**
 * The alley gap of a mid-rise block: the clear strip between its two rows of buildings, full block width (kerb to kerb), or null
 * when there is no room for a vehicle (under 3 m). `rows` are the placements' lot rectangles `[x0, z0, x1, z1]` with their side.
 */
export function alleyGap(slab, plans, minWidth = 3) {
  const north = plans.filter(p => p.lot.side === 'N').map(p => p.lot.rect[3]);
  const south = plans.filter(p => p.lot.side === 'S').map(p => p.lot.rect[1]);
  if (!north.length || !south.length) return null;
  const z0 = Math.max(...north), z1 = Math.min(...south);
  if (z1 - z0 < minWidth) return null;
  return [slab[0], z0, slab[2], z1];
}

/** AABB of a yawed box, `{ at, size, yaw }` (kit box). */
function boxBounds(box) {
  const [x, , z] = box.at, [w, , d] = box.size, c = Math.abs(Math.cos(box.yaw ?? 0)), s = Math.abs(Math.sin(box.yaw ?? 0));
  const hx = (w * c + d * s) / 2, hz = (w * s + d * c) / 2;
  return [x - hx, z - hz, x + hx, z + hz];
}

/** A grid of the low solid boxes of every site (building bodies, ramps, fences), so a tree is not planted in a doorway. */
export function siteKeepouts(sites, margin = 1.1) {
  const cell = 24, grid = new Map();
  const put = (rect, key) => { for (let i = Math.floor(rect[0] / cell); i <= Math.floor(rect[2] / cell); i++) for (let j = Math.floor(rect[1] / cell); j <= Math.floor(rect[3] / cell); j++) {
    const id = `${i},${j}`; if (!grid.has(id)) grid.set(id, []); grid.get(id).push(key); } };
  for (const site of sites) for (const box of [...site.boxes, ...site.details]) {
    if (box.at[1] - box.size[1] / 2 > 3) continue;                        // the top of a tower never reaches a tree
    const r = boxBounds(box), grown = [r[0] - margin, r[1] - margin, r[2] + margin, r[3] + margin];
    put(grown, grown);
  }
  return (x, z) => (grid.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`) ?? []).some(r => covers(r, x, z));
}

const TREE_SPACING = { arterial: 12, downtown: 10, collector: 12, local: 11 };   // real street-tree spacing is 8 to 12 m
const TINTS = ['#ffffff', '#f4f7e6', '#eaf1d8', '#f7f1de', '#e0eacf'];
const CROWNS = ['#4d724d', '#55794f', '#5b7f4a', '#486b46', '#62804f'];   // the box-and-icosphere fallback crowns

/**
 * Street trees, grass verges and tree pits along every link. Returns `{ trees: [{ x, z, s, crown }], verges: [rect], pits: [rect] }`;
 * a tree stands on a slab (`onSlab`), clear of lamps and street furniture (`props`) and of every site's low boxes (`blocked`).
 */
export function streetTrees({ network, props, blocked, onSlab, seed }) {
  const trees = [], verges = [], pits = [];
  const spatial = new Map();
  const cell = 8;
  for (const p of props) { const id = `${Math.floor(p.x / cell)},${Math.floor(p.z / cell)}`; if (!spatial.has(id)) spatial.set(id, []); spatial.get(id).push(p); }
  const nearProp = (x, z, r) => {
    for (let i = Math.floor((x - r) / cell); i <= Math.floor((x + r) / cell); i++) for (let j = Math.floor((z - r) / cell); j <= Math.floor((z + r) / cell); j++) {
      for (const p of spatial.get(`${i},${j}`) ?? []) if (Math.hypot(p.x - x, p.z - z) < r) return true;
    }
    return false;
  };
  for (const link of network.links) {
    const [a, b] = [link.line[0], link.line.at(-1)];
    const alongX = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 24) continue;
    const dir = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const k = classKerb(link.class), verge = classVerge(link.class);
    const from = link.standStart + 6, to = length - link.standEnd - 6;
    if (to - from < 8) continue;
    const point = (d, offset) => [a[0] + dir[0] * d + (alongX ? 0 : offset), a[1] + dir[1] * d + (alongX ? offset : 0)];
    // Verge: a grass strip between the kerb and the sidewalk, on both sides, where the section has one.
    if (verge > 0) for (const side of [-1, 1]) {
      const [p, q] = [point(from, side * (k + verge / 2)), point(to, side * (k + verge / 2))];
      const rect = alongX ? [Math.min(p[0], q[0]), p[1] - verge / 2, Math.max(p[0], q[0]), p[1] + verge / 2]
        : [p[0] - verge / 2, Math.min(p[1], q[1]), p[0] + verge / 2, Math.max(p[1], q[1])];
      if (onSlab(rect[0] + 0.1, rect[1] + 0.1) && onSlab(rect[2] - 0.1, rect[3] - 0.1)) verges.push(rect);
    }
    const spacing = TREE_SPACING[link.class] ?? 12;
    const random = mulberry32(hashParts(seed, 'tree', link.id));
    for (const side of [-1, 1]) {
      const offset = side * (k + (verge > 0 ? verge / 2 : 0.95));
      let d = from + 4 + random() * spacing * 0.5;
      for (; d <= to; d += spacing * (0.88 + random() * 0.24)) {
        const [x, z] = point(d, offset);
        // A limbed-up street tree: 8.4 to 10.7 m tall (4.5 m per unit of `s`), crown from 3 m, a 0.34 m trunk; an oak, with the odd conifer on local streets.
        const s = 1.87 + random() * 0.5;
        const species = link.class === 'local' && random() < 0.16 ? 'conifer' : 'oak';
        if (!onSlab(x, z) || blocked(x, z) || nearProp(x, z, 2.1)) continue;
        trees.push({ x, z, s, crown: CROWNS[Math.floor(random() * CROWNS.length)], kit: true, species, yaw: random() * Math.PI * 2, wide: 0.85 + random() * 0.3,
          tint: TINTS[Math.floor(random() * TINTS.length)], trunk: 0.34, trunkH: 3.2 });
        if (!(verge > 0)) pits.push([x - 0.6, z - 0.6, x + 0.6, z + 0.6]);
      }
    }
  }
  return { trees, verges, pits };
}

// --- police stations and rescue depots -------------------------------------------------------------------------------------

const KINDS = {
  police: { band: '#1d3f7a', trim: '#e9edf0', body: '#c8ccd0', door: '#27323d', name: 'Brindle City Police' },
  rescue: { band: '#9e2931', trim: '#efe9db', body: '#c9c3b6', door: '#2c2f33', name: 'Slate Fire & Rescue' },
};

/** The stations: [district, kind, target the nearest block to]. Three police stations and two rescue depots. */
export const STATION_PLAN = Object.freeze([
  { id: 'police-central', district: 'downtown', kind: 'police', near: [240, 230] },
  { id: 'police-midrise', district: 'midrise', kind: 'police', near: [-300, 270] },
  { id: 'police-east', district: 'suburb', kind: 'police', near: [280, -300] },
  { id: 'rescue-central', district: 'downtown', kind: 'rescue', near: [420, 360] },
  { id: 'rescue-corridor', district: 'corridor', kind: 'rescue', near: [-300, -300] },
]);

/**
 * The boxes of a station on a block face `[x0, z0, x1, z1]`: a three-storey body fronting `side`, a flat roof with a coping band and
 * a mast, an entrance canopy, glazing, vehicle bays on the back, and an apron. World coordinates; `solid` boxes collide.
 * Returns `{ boxes, apron, door, bay, bounds, yaw }`: `door` is the entrance on the sidewalk side, `bay` the vehicle exit.
 */
export function stationBoxes(face, side, kind) {
  const style = KINDS[kind], [x0, z0, x1, z1] = face, vertical = side === 'W' || side === 'E';
  const long = vertical ? z1 - z0 : x1 - x0, deep = vertical ? x1 - x0 : z1 - z0;
  const W = Math.min(52, long - 12), D = Math.min(24, deep - 40), H = 10.8;
  const sign = side === 'S' || side === 'E' ? 1 : -1;
  const frontLine = vertical ? (sign > 0 ? x1 : x0) : (sign > 0 ? z1 : z0);
  const centreAlong = vertical ? (z0 + z1) / 2 : (x0 + x1) / 2;
  const setback = 4;
  // local (u along the street, v out from the front toward the street, y up) to world
  const at = (u, v, y, w, h, d) => {
    const cv = frontLine - sign * (setback + D / 2) + sign * v;
    const cx = vertical ? cv : centreAlong + u, cz = vertical ? centreAlong + u : cv;
    return { at: [cx, y, cz], size: vertical ? [d, h, w] : [w, h, d] };
  };
  const boxes = [];
  const add = (u, v, y0, y1, w, d, color, extra = {}) => boxes.push({ ...at(u, v, (y0 + y1) / 2, w, y1 - y0, d), color, ...extra });
  const g = CURB;
  add(0, 0, g, g + H, W, D, style.body, { solid: true });                                       // the body
  add(0, 0, g + H, g + H + 0.5, W + 0.5, D + 0.5, style.trim, { solid: true });                 // roof coping
  add(0, D / 2 + 0.02, g + 8.4, g + 9.6, W, 0.12, style.band, {});                             // the colour band across the front
  add(0, D / 2 + 0.03, g + 9.6, g + 10.5, W, 0.1, style.trim, {});
  for (const row of [2.4, 5.4]) {                                                              // glazing rows (dark, drawn only)
    for (let u = -W / 2 + 4; u <= W / 2 - 4; u += 4.2) if (Math.abs(u) > 3.4) add(u, D / 2 + 0.03, g + row, g + row + 1.7, 3, 0.1, '#2b3a46', {});
  }
  add(0, D / 2 + 1.7, g, g + 0.18, 8, 3.4, '#bdb9ae', {});                                       // entrance step and apron
  add(0, D / 2 + 1.9, g + 3.45, g + 3.8, 8.4, 3.8, style.band, {});                              // entrance canopy
  for (const u of [-3.6, 3.6]) add(u, D / 2 + 3.3, g, g + 3.45, 0.3, 0.3, style.trim, { solid: true });
  add(0, D / 2 + 0.03, g, g + 2.6, 3.4, 0.12, style.door, {});                                   // glass doors
  add(0, D / 2 + 0.05, g + 2.65, g + 3.35, 3.4, 0.12, style.trim, {});
  for (const u of [-17, -11.5, 11.5, 17]) add(u, -D / 2 - 0.03, g, g + 4.2, 4.6, 0.12, style.door, {});   // vehicle bays, rear
  add(0, -D / 2 - 0.03, g + 4.2, g + 4.6, W - 14, 0.12, style.trim, {});
  add(W / 2 - 4, 0, g + H + 0.5, g + H + 8, 0.35, 0.35, '#6b7178', {});                          // mast
  add(-W / 2 + 6, 0, g + H + 0.5, g + H + 2.2, 4, 3, '#8c9298', {});                             // plant on the roof
  add(0, D / 2 + 2.5, g + 3.8, g + 5.6, 3.6, 0.2, style.band, {});                               // sign board over the canopy
  add(0, D / 2 + 2.6, g + 4.1, g + 4.4, 3.0, 0.1, style.trim, {});
  // apron paving in front and behind (paint at kerb height)
  const apronDepth = deep - D - setback - 2;
  const apron = { side, rect: vertical
    ? (sign > 0 ? [x0 + 1, z0 + 1, x1 - setback - D - 1, z1 - 1] : [x0 + setback + D + 1, z0 + 1, x1 - 1, z1 - 1])
    : (sign > 0 ? [x0 + 1, z0 + 1, x1 - 1, z1 - setback - D - 1] : [x0 + 1, z0 + setback + D + 1, x1 - 1, z1 - 1]), depth: apronDepth };
  const front = at(0, D / 2 + 4.6, g, 1, 1, 1).at;
  const bay = at(0, -D / 2 - 6, g, 1, 1, 1).at;
  const bounds = [Math.min(...boxes.map(b => b.at[0] - b.size[0] / 2)), Math.min(...boxes.map(b => b.at[2] - b.size[2] / 2)),
    Math.max(...boxes.map(b => b.at[0] + b.size[0] / 2)), Math.max(...boxes.map(b => b.at[2] + b.size[2] / 2))];
  return { boxes, apron, door: [front[0], front[2]], bay: [bay[0], bay[2]], bounds, name: style.name, kind };
}

/** Habitat, sound and prop zones of the real blocks. Rectangles `[x0, z0, x1, z1]`, tagged. */
export function realZones({ districts, lake, quay, edge, alleys }) {
  const zones = [];
  for (const d of districts) zones.push({ id: `district:${d.id}`, kind: d.id, rect: [d.polygon[0][0], d.polygon[0][1], d.polygon[2][0], d.polygon[2][1]] });
  if (lake) {
    const [cx, cz] = lake.centre, [rx, rz] = lake.radius;
    zones.push({ id: 'park:mallowmere', kind: 'park', rect: [cx - rx - 22, cz - rz - 22, cx + rx + 22, Math.min(cz + rz + 24, edge - 4)], lake: true });
  }
  if (quay !== undefined) {
    zones.push({ id: 'shore:harbour', kind: 'shore', rect: [quay - 30, -150, quay, 612] });
    zones.push({ id: 'shore:beach', kind: 'beach', rect: [quay, -edge, quay + 44, -150] });
  }
  for (const alley of alleys) zones.push({ id: `alley:${alley.id}`, kind: 'alley', rect: alley.rect });
  return zones;
}
