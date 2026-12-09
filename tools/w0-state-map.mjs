#!/usr/bin/env node
// W0: render the full-state macro layout (docs/evidence/w0/world-macro.v1.json) as two maps and a metrics file:
//   world-state-map.svg     the whole State of Solvarra at 0.1 px/m
//   world-sections-map.svg  the same land coloured by build section, with the build order
//   world-metrics.v1.json   land/water/section areas (raster-sampled), roads, rail, POI density, reference trips
// `--png` also screenshots both SVGs with headless Chrome (software raster, no GPU lock needed).
// The metro-detail map of the first sections stays tools/w0-world-map.mjs (v0 data, same coordinates).
// Usage: node tools/w0-state-map.mjs [--png]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'docs/evidence/w0');
const world = JSON.parse(readFileSync(join(dir, 'world-macro.v1.json'), 'utf8'));
const { minX, maxX, minZ, maxZ } = world.bounds;

// ---------- geometry ----------
function ellipse([cx, cz, rx, rz, rot = 0], n = 48) {
  const a = rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return Array.from({ length: n }, (_, i) => {
    const t = i / n * Math.PI * 2;
    const w = 1 + 0.06 * Math.sin(t * 3 + cx) + 0.04 * Math.sin(t * 5 + cz);
    const x = Math.cos(t) * rx * w, z = Math.sin(t) * rz * w;
    return [cx + x * c - z * s, cz + x * s + z * c];
  });
}
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
// Clusters (mangrove holms) expand to deterministic small ellipses.
function cluster({ center, spread, count, size, seed }) {
  const rand = mulberry32(seed);
  return Array.from({ length: count }, () => {
    const r = Math.sqrt(rand()), t = rand() * Math.PI * 2;
    const rx = size[0] + rand() * (size[1] - size[0]);
    return ellipse([Math.round(center[0] + Math.cos(t) * r * spread[0]), Math.round(center[1] + Math.sin(t) * r * spread[1]), rx, rx * (0.45 + rand() * 0.4), Math.round(rand() * 180)], 20);
  });
}
const shapesOf = item => item.poly ? [item.poly] : item.ellipse ? [ellipse(item.ellipse)] : item.cluster ? cluster(item.cluster) : [];
function bbox(poly) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of poly) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
  return [x0, z0, x1, z1];
}
function inside(poly, x, z) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}
const shapeTest = poly => { const b = bbox(poly); return (x, z) => x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3] && inside(poly, x, z); };
function segDist(px, pz, [ax, az], [bx, bz]) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  return Math.hypot(px - ax - t * dx, pz - az - t * dz);
}
const length = (line, closed = false) => line.reduce((sum, p, i) => {
  const q = line[i + 1] ?? (closed ? line[0] : null);
  return q ? sum + Math.hypot(q[0] - p[0], q[1] - p[1]) : sum;
}, 0);

// ---------- raster sampling (areas, section membership) ----------
const STEP = 48;
const landShapes = world.land.flatMap(l => shapesOf(l).map(poly => ({ id: l.id, kind: l.kind, poly, test: shapeTest(poly) })));
const WATER_KINDS = new Set(['lake', 'quarry', 'marsh', 'reservoir', 'harbour']);
const waterShapes = world.water.filter(w => WATER_KINDS.has(w.kind)).flatMap(w => shapesOf(w).map(poly => shapeTest(poly)));
const waterLines = [];
for (const w of world.water) {
  if (w.line && w.kind !== 'channel') w.line.forEach((p, i) => { if (w.line[i + 1]) waterLines.push([p, w.line[i + 1], (w.widths?.[i] ?? w.width) / 2]); });
  if (w.lines) for (const l of w.lines) l.forEach((p, i) => { if (l[i + 1]) waterLines.push([p, l[i + 1], w.width / 2]); });
}
for (const s of waterLines) s.push(bbox([s[0], s[1]]).map((v, i) => v + (i < 2 ? -s[2] : s[2])));
const districtTests = world.districts.map(d => ({ d, test: shapeTest(d.poly) }));
const districtAt = (x, z) => districtTests.find(t => t.test(x, z))?.d ?? null;
const isLand = (x, z) => landShapes.some(s => s.test(x, z));
const isInlandWater = (x, z) => waterShapes.some(t => t(x, z)) ||
  waterLines.some(([a, b, hw, bb]) => x >= bb[0] && x <= bb[2] && z >= bb[1] && z <= bb[3] && segDist(x, z, a, b) <= hw);

const cell = STEP * STEP / 1e6;
const tally = { land: 0, inland: 0, unassigned: 0, district: {}, districtSum: {}, samples: [] };
for (let z = minZ + STEP / 2; z < maxZ; z += STEP) {
  for (let x = minX + STEP / 2; x < maxX; x += STEP) {
    if (!isLand(x, z)) continue;
    if (isInlandWater(x, z)) { tally.inland += cell; continue; }
    tally.land += cell;
    tally.samples.push([x, z]);
    const d = districtAt(x, z);
    if (!d) { tally.unassigned += cell; continue; }
    tally.district[d.id] = (tally.district[d.id] ?? 0) + cell;
    const sum = (tally.districtSum[d.id] ??= [0, 0, 0]);
    sum[0] += x; sum[1] += z; sum[2]++;
  }
}
const labelPoint = d => { const s = tally.districtSum[d.id]; return s ? [s[0] / s[2], s[1] / s[2]] : bbox(d.poly).reduce((a, v, i) => (a[i % 2] += v / 2, a), [0, 0]); };

// ---------- metrics ----------
const km2 = v => +v.toFixed(2);
const sectionOf = Object.fromEntries(world.districts.map(d => [d.id, d.section]));
const sectionAt = (x, z) => sectionOf[districtAt(x, z)?.id] ?? nearestSection(x, z);
function nearestSection(x, z) {
  let best = null, bd = Infinity;
  for (const d of world.districts) {
    const [lx, lz] = labelPoint(d), dist = Math.hypot(lx - x, lz - z);
    if (dist < bd) { bd = dist; best = d.section; }
  }
  return best;
}
const sections = world.sections.map(s => ({ ...s, landKm2: 0, districts: [], pois: 0, services: 0, stations: 0, roadKm: 0 }));
const sec = Object.fromEntries(sections.map(s => [s.id, s]));
for (const d of world.districts) { sec[d.section].landKm2 += tally.district[d.id] ?? 0; sec[d.section].districts.push(d.name); }
for (const [x, z] of tally.samples) if (!districtAt(x, z)) sec[nearestSection(x, z)].landKm2 += cell;
for (const p of world.pois) sec[sectionAt(...p.at)].pois++;
for (const p of world.services) sec[sectionAt(...p.at)].services++;
for (const p of world.stations) sec[sectionAt(...p.at)].stations++;
for (const r of world.roads) {
  const line = r.closed ? [...r.line, r.line[0]] : r.line;
  line.forEach((p, i) => {
    const q = line[i + 1]; if (!q) return;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.max(1, Math.round(len / 50));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      sec[sectionAt(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t)].roadKm += len / n / 1000;
    }
  });
}
// Coverage ("no empty filler" at macro level): distance from every land sample to the nearest macro road, rail,
// POI, service, station or navigable channel. Generators fill local streets, lots and minor sites below this; the macro gap should
// stay under ~1 km everywhere so no generator has to invent a whole region.
const anchors = [...world.pois, ...world.services, ...world.stations].map(p => p.at);
const segs = [];
for (const r of [...world.roads, ...world.rail]) {
  const line = r.closed ? [...r.line, r.line[0]] : r.line;
  for (const l of [line, ...(r.branch ? [r.branch] : [])]) l.forEach((p, i) => { if (l[i + 1]) segs.push([p, l[i + 1]]); });
}
// Navigable rivers and airboat channels count: in the wetland the airboat is the car.
for (const [p, q] of waterLines) segs.push([p, q]);
const GRID = 512, buckets = new Map(), key = (i, j) => i * 100003 + j;
const put = (x, z, item) => { const k = key(Math.floor(x / GRID), Math.floor(z / GRID)); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(item); };
for (const a of anchors) put(a[0], a[1], { p: a });
for (const sg of segs) {
  const len = Math.hypot(sg[1][0] - sg[0][0], sg[1][1] - sg[0][1]), n = Math.ceil(len / (GRID / 2));
  const seen = new Set();
  for (let k = 0; k <= n; k++) {
    const x = sg[0][0] + (sg[1][0] - sg[0][0]) * k / n, z = sg[0][1] + (sg[1][1] - sg[0][1]) * k / n;
    const kk = key(Math.floor(x / GRID), Math.floor(z / GRID));
    if (!seen.has(kk)) { seen.add(kk); put(x, z, { s: sg }); }
  }
}
function gap(x, z) {
  const ci = Math.floor(x / GRID), cj = Math.floor(z / GRID);
  for (let ring = 0; ring < 8; ring++) {
    let best = Infinity;
    for (let i = ci - ring; i <= ci + ring; i++) for (let j = cj - ring; j <= cj + ring; j++) {
      for (const it of buckets.get(key(i, j)) ?? []) best = Math.min(best, it.p ? Math.hypot(it.p[0] - x, it.p[1] - z) : segDist(x, z, it.s[0], it.s[1]));
    }
    if (best <= ring * GRID) return best;
  }
  return 8 * GRID;
}
const gaps = {};
for (const [x, z] of tally.samples) (gaps[sectionAt(x, z)] ??= []).push(gap(x, z));
for (const s of sections) {
  const g = (gaps[s.id] ?? [0]).sort((a, b) => a - b);
  s.gapP95m = Math.round(g[Math.floor(g.length * 0.95)]); s.gapMaxM = Math.round(g.at(-1));
}
for (const s of sections) {
  s.landKm2 = km2(s.landKm2); s.roadKm = +s.roadKm.toFixed(1);
  s.poisPerKm2 = +((s.pois + s.services) / Math.max(0.01, s.landKm2)).toFixed(1);
}
const roadsByClass = {};
for (const r of world.roads) roadsByClass[r.class] = +((roadsByClass[r.class] ?? 0) + length(r.line, r.closed) / 1000).toFixed(2);
const railKm = Object.fromEntries(world.rail.map(r => [r.id, +((length(r.line, r.closed) + (r.branch ? length(r.branch) : 0)) / 1000).toFixed(2)]));
const boxKm2 = (maxX - minX) * (maxZ - minZ) / 1e6;

const road = id => world.roads.find(r => r.id === id).line;
const SPEED = { street: 9, arterial: 13, highway: 28, causeway: 19, rural: 20, dirt: 11, regional: 24, helicopter: 60, boat: 16 };
const TRIPS = [
  ['Ledger Needle → Garrow Central (car, Spine SR 1)', [[[[24, -24], [0, -336]], 'street'], [road('spine-north').slice(0, 9), 'highway'], [[[-300, -6800], [0, -6900]], 'arterial']]],
  ['Ledger Central → Garrow Central (Coast Line train)', [[world.rail.find(r => r.id === 'coast-line').line, 'regional']]],
  ['Ledger Needle → Fathom Key (car, Lantern Spans)', [[[[24, -24], [24, 0], [240, 0]], 'street'], [[[240, 0], [1790, 0]], 'causeway'], [[[1790, 0], [1775, 500], [1745, 950], [1700, 1180]], 'arterial'], [road('lantern-span').slice(1), 'causeway'], [road('lantern-span-west').slice(0, 9), 'causeway']]],
  ['Ledger Needle → Thornback Peak (car, Turnpike + scenic road)', [[[[24, -24], [0, -336]], 'street'], [[[0, -336], [0, -1750], [-1600, -1750], [-1800, -1600]], 'highway'], [road('ridge-turnpike').slice(0, 11), 'highway'], [road('thornback-scenic').slice(0, 4), 'rural']]],
  ['Ledger Needle → Corwin Field (car, Sedge Trail)', [[[[24, -24], [0, 0], [-336, 0]], 'street'], [[[-336, 0], [-1800, 0]], 'arterial'], [[[-1800, 0], [-1800, -200]], 'highway'], [road('slough-trail').slice(0, 8), 'rural'], [[[-9500, -600], [-9300, -2300]], 'rural'], [road('corwin-gate').slice(0, 2), 'street']]],
  ['Port Garrow → Lake Orrin marina (car, Turnpike)', [[road('garrow-avenue').slice(0, 3).reverse(), 'arterial'], [[[-4800, -7000], [-5200, -6000]], 'rural'], [road('ridge-turnpike').slice(6, 9).reverse(), 'highway'], [[[-4300, -3800], [-4950, -4300]], 'street']]],
  ['Helicopter, corner to corner (Thornback Peak → Mistral Light)', [[[[-10500, -7250], [4000, -6150]], 'helicopter']]],
  ['Helicopter, diagonal (Thornback Peak → Fathom Key)', [[[[-10500, -7250], [-6150, 3260]], 'helicopter']]],
];
const trips = TRIPS.map(([name, legs]) => {
  const metres = legs.reduce((s, [line]) => s + length(line), 0);
  const seconds = legs.reduce((s, [line, mode]) => s + length(line) / SPEED[mode], 0);
  return { name, km: +(metres / 1000).toFixed(2), minutes: +(seconds / 60).toFixed(1) };
});
const metrics = {
  version: world.version,
  sampling: `raster ${STEP} m; inland water = lakes, reservoir, harbour, marsh, rivers, channels`,
  box: { km: [(maxX - minX) / 1000, (maxZ - minZ) / 1000], km2: km2(boxKm2), tiles: (maxX - minX) / world.tile * (maxZ - minZ) / world.tile, macroCells: [(maxX - minX) / world.macroCell, (maxZ - minZ) / world.macroCell] },
  landKm2: km2(tally.land), inlandWaterKm2: km2(tally.inland), seaKm2: km2(boxKm2 - tally.land - tally.inland), unassignedLandKm2: km2(tally.unassigned),
  sections: sections.map(({ color, ...s }) => s),
  districts: world.districts.map(d => ({ id: d.id, name: d.name, section: d.section, km2: km2(tally.district[d.id] ?? 0) })),
  roadsKm: roadsByClass, railKm, stations: world.stations.length, busRoutes: world.bus.length, pois: world.pois.length, services: world.services.length,
  speeds: SPEED, trips,
};
writeFileSync(join(dir, 'world-metrics.v1.json'), JSON.stringify(metrics, null, 2) + '\n');

// ---------- SVG ----------
const S = 0.1, PAD = 40, TOP = 76, LEGEND = 520;
const MW = (maxX - minX) * S, MH = (maxZ - minZ) * S;
const W = Math.ceil(PAD + MW + PAD + LEGEND), H = Math.ceil(TOP + MH + PAD + 40);
const X = x => +(PAD + (x - minX) * S).toFixed(1);
const Y = z => +(TOP + (z - minZ) * S).toFixed(1);
const pts = poly => poly.map(([x, z]) => `${X(x)},${Y(z)}`).join(' ');
const path = (line, closed) => 'M' + line.map(([x, z]) => `${X(x)} ${Y(z)}`).join(' L') + (closed ? ' Z' : '');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

const TINT = {
  'ledger-heights': '#b9b4b0', 'ledger-bayfront': '#c4c2c4', 'brindle-quay': '#bfb2a6', cinderworks: '#b9ab98', 'cinderworks-north': '#b8a994',
  'cinder-junction': '#b4aa9c', 'mallowmere-park': '#a9c48f', alderbank: '#dccfb2', 'vesper-row': '#dcbfb5', saltgrass: '#cdb9a3',
  'gannet-island': '#b3aca6', 'heron-isles': '#cfe0b0', ribbonwater: '#e2d8b8', 'coralline-strand': '#f1dfc0', 'tern-flats': '#cfcab6',
  southshore: '#e2d6b0', 'larkspur-lakes': '#d6dbb4', 'drowned-pines': '#90a882', 'tallow-ridge': '#cfc898', 'lantern-keys': '#ece0b8',
  northgate: '#dccfb2', 'fenwick-beach': '#f1dfc0', 'ashby-mills': '#c9d0ab', 'garrow-heights': '#d8cbb0', 'navy-yard': '#b4aa9c',
  'garrow-downtown': '#b9b4b0', 'casino-pier': '#e9c9b5', 'varsity-hill': '#d6cdb2', 'garrow-south': '#dccfb2', 'garrow-mills': '#b9ab98',
  'mistral-island': '#cfe0b0', 'dunmore-cross': '#d6c9a6', 'orrin-landing': '#d9d4b0', 'orrin-farmlands': '#cfc898', 'great-sedge': '#93ab84',
  'corwin-field': '#b9bba4', 'outer-keys': '#ece0b8', 'thornback-range': '#7f9a72', 'corran-valley': '#a2b58f', 'gallowglass-forest': '#86a37a',
};
const OVERLAY = {
  swamp: ['drowned-pines', 'great-sedge'], farm: ['tallow-ridge', 'orrin-farmlands'], forest: ['thornback-range', 'gallowglass-forest', 'corran-valley', 'ashby-mills'],
  park: ['mallowmere-park'], dense: ['ledger-heights', 'ledger-bayfront', 'garrow-downtown'],
  urban: ['brindle-quay', 'cinderworks', 'cinderworks-north', 'saltgrass', 'vesper-row', 'cinder-junction', 'gannet-island', 'navy-yard', 'garrow-mills', 'garrow-heights', 'varsity-hill', 'garrow-south', 'casino-pier', 'northgate', 'alderbank', 'ribbonwater', 'southshore', 'dunmore-cross'],
};
const ROAD = {
  highway: { w: 4.4, casing: '#7a3c12', fill: '#f2a03d' },
  causeway: { w: 3.6, casing: '#6d4a1c', fill: '#f6c25a' },
  arterial: { w: 2.4, casing: '#7d7262', fill: '#fffaf0' },
  rural: { w: 2.1, casing: '#7a6a4a', fill: '#f4e3b2' },
  local: { w: 1.6, casing: '#857a6a', fill: '#f8f3e6' },
  dirt: { w: 1.4, casing: null, fill: '#6f5428', dash: '4 3' },
};
const ICON = { landmark: '★', industry: '⚙', venue: '◆', mall: '▣', park: '♣', pier: '┃', marina: '⚓', 'boat-ramp': '⚓', attraction: '✦', camp: '⛺', civic: '■', housing: '▤', town: '●', farm: '❀', construction: '⚒' };
const SERVICE = { hospital: ['H', '#c0392b'], police: ['P', '#1f4e9a'], fire: ['F', '#d35400'], marine: ['M', '#1f4e9a'], heliport: ['⊕', '#333'] };

function render(mode) {
  const sectionsMode = mode === 'sections';
  const out = [];
  const add = s => out.push(s);
  add(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Segoe UI, Helvetica, Arial, sans-serif">`);
  add(`<defs>
  <linearGradient id="sea" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3f86a8"/><stop offset="0.55" stop-color="#2d6f93"/><stop offset="1" stop-color="#1f557a"/></linearGradient>
  <pattern id="swamp" width="9" height="9" patternUnits="userSpaceOnUse"><path d="M1 7 l2 -3.5 l2 3.5 M5 3 h3" stroke="#4f6f4a" stroke-width="0.8" fill="none" opacity="0.6"/></pattern>
  <pattern id="farm" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(28)"><path d="M0 3 h12 M0 9 h12" stroke="#9b9355" stroke-width="0.8" opacity="0.5"/></pattern>
  <pattern id="forest" width="9" height="9" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="1.6" fill="#3f6a3a" opacity="0.45"/><circle cx="7.5" cy="7" r="1.3" fill="#3f6a3a" opacity="0.4"/></pattern>
  <pattern id="marsh" width="7" height="7" patternUnits="userSpaceOnUse"><path d="M1 6 l1.5 -3 l1.5 3" stroke="#6b8a6a" stroke-width="0.8" fill="none" opacity="0.7"/></pattern>
  <pattern id="park" width="8" height="8" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="1.4" fill="#6f9a5a" opacity="0.55"/></pattern>
  <pattern id="urban" width="5" height="5" patternUnits="userSpaceOnUse"><rect x="0.6" y="0.6" width="3" height="3" fill="#8c8580" opacity="0.3"/></pattern>
  <pattern id="dense" width="4" height="4" patternUnits="userSpaceOnUse"><rect x="0.4" y="0.4" width="3" height="3" fill="#5d5a5c" opacity="0.45"/></pattern>
  <clipPath id="landclip">${landShapes.map(s => `<polygon points="${pts(s.poly)}"/>`).join('')}</clipPath>
  <clipPath id="mapclip"><rect x="${PAD}" y="${TOP}" width="${MW}" height="${MH}"/></clipPath>
</defs>`);
  add(`<rect width="${W}" height="${H}" fill="#f3efe6"/>`);
  const title = sectionsMode
    ? 'State of Solvarra — build sections and order (W0 macro layout v1)'
    : 'State of Solvarra — full-state map (W0 macro layout v1)';
  const sub = sectionsMode
    ? `Each colour is one shippable section; numbers give the build order. S1 Metro Core (W2) ships first as a complete city. ${metrics.landKm2} km² of land in total.`
    : `Original fictional subtropical state. ${metrics.box.km[0]} × ${metrics.box.km[1]} km box, ${metrics.landKm2} km² land, ${metrics.inlandWaterKm2} km² inland water. North is up; x east, z south. Brindle City keeps today's C2 coordinates.`;
  add(`<text x="${PAD}" y="34" font-size="26" font-weight="700" fill="#2b2b2b">${esc(title)}</text>`);
  add(`<text x="${PAD}" y="58" font-size="14" fill="#555">${esc(sub)}</text>`);
  add(`<g clip-path="url(#mapclip)">`);
  add(`<rect x="${PAD}" y="${TOP}" width="${MW}" height="${MH}" fill="url(#sea)"/>`);
  for (const s of landShapes) add(`<polygon points="${pts(s.poly)}" fill="#5aa3bd" stroke="#5aa3bd" stroke-width="${900 * S}" stroke-linejoin="round" opacity="0.5"/>`);
  for (const s of landShapes) add(`<polygon points="${pts(s.poly)}" fill="#7cc0cf" stroke="#7cc0cf" stroke-width="${280 * S}" stroke-linejoin="round" opacity="0.8"/>`);
  const water = id => world.water.find(w => w.id === id);
  add(`<polygon points="${pts(water('brindle-bay').poly)}" fill="#6db3c6"/>`);
  add(`<polygon points="${pts(water('lantern-sound').poly)}" fill="#8fd6d2" opacity="0.95"/>`);
  const channel = water('ship-channel');
  add(`<path d="${path(channel.line)}" stroke="#2f7896" stroke-width="${Math.max(1.5, channel.width * S)}" fill="none" stroke-linecap="round" opacity="0.8"/>`);
  for (const s of landShapes) add(`<polygon points="${pts(s.poly)}" fill="#eadcb2" stroke="#e9d7a2" stroke-width="${60 * S}" stroke-linejoin="round"/>`);
  add('<g clip-path="url(#landclip)">');
  for (const d of world.districts) {
    const fill = sectionsMode ? sec[d.section].color : TINT[d.id] ?? '#d9cdb8';
    add(`<polygon points="${pts(d.poly)}" fill="${fill}" stroke="${sectionsMode ? '#ffffff' : 'none'}" stroke-width="${sectionsMode ? 0.6 : 0}" opacity="${sectionsMode ? 0.82 : 1}"/>`);
  }
  add('</g>');
  if (!sectionsMode) {
    for (const s of landShapes.filter(s => s.kind !== 'mainland')) {
      const d = districtAt(...labelPoint({ id: '', poly: s.poly }));
      const tint = s.kind === 'islet' ? '#6f9a62' : d ? TINT[d.id] : '#ece0b8';
      add(`<polygon points="${pts(s.poly)}" fill="${tint}"/>`);
    }
    for (const [pattern, ids] of Object.entries(OVERLAY)) {
      for (const id of ids) { const d = world.districts.find(x => x.id === id); if (d) add(`<polygon points="${pts(d.poly)}" fill="url(#${pattern})" clip-path="url(#landclip)"/>`); }
    }
  } else {
    for (const s of landShapes.filter(s => s.kind !== 'mainland')) {
      const [cx, cz] = s.poly.reduce((a, [x, z]) => [a[0] + x / s.poly.length, a[1] + z / s.poly.length], [0, 0]);
      add(`<polygon points="${pts(s.poly)}" fill="${sec[sectionAt(cx, cz)].color}" opacity="0.82"/>`);
    }
  }
  // hills: 10 m contours for low hills, 50 m for mountains
  for (const h of world.terrain.hills) {
    const step = h.height >= 100 ? 50 : 10;
    for (let level = step; level < h.height; level += step) {
      const r = h.radius * Math.sqrt(1 - level / h.height) * S;
      add(`<ellipse cx="${X(h.at[0])}" cy="${Y(h.at[1])}" rx="${r.toFixed(1)}" ry="${(r * 0.8).toFixed(1)}" fill="none" stroke="#6b5a2a" stroke-width="${level % 100 ? 0.6 : 1}" opacity="${sectionsMode ? 0.35 : 0.55}"/>`);
    }
    if (!sectionsMode) add(`<text x="${X(h.at[0])}" y="${Y(h.at[1]) + 4}" font-size="9" fill="#4f4220" text-anchor="middle">▲ ${h.height} m</text>`);
  }
  // inland water
  for (const w of world.water.filter(w => w.kind === 'marsh' && w.poly)) add(`<polygon points="${pts(w.poly)}" fill="#9fc6b5"/><polygon points="${pts(w.poly)}" fill="url(#marsh)"/>`);
  add(`<polygon points="${pts(water('garrow-harbour').poly)}" fill="#6db3c6"/>`);
  for (const w of world.water.filter(w => w.ellipse)) add(`<polygon points="${pts(ellipse(w.ellipse))}" fill="${w.kind === 'quarry' || w.kind === 'reservoir' ? '#3f8fae' : '#68aec4'}" stroke="#4f97b0" stroke-width="0.8"/>`);
  for (const w of world.water.filter(w => w.line && w.widths)) {
    w.line.forEach((p, i) => {
      const q = w.line[i + 1];
      if (q) add(`<line x1="${X(p[0])}" y1="${Y(p[1])}" x2="${X(q[0])}" y2="${Y(q[1])}" stroke="#5ea8c0" stroke-width="${Math.max(1.6, w.widths[i] * S * 1.6).toFixed(1)}" stroke-linecap="round"/>`);
    });
  }
  for (const w of world.water.filter(w => w.lines)) {
    for (const l of w.lines) add(`<path d="${path(l)}" stroke="${w.kind === 'canal' ? '#5ea8c0' : '#6a9fa4'}" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
  }
  // airfields
  for (const a of world.airfields) {
    for (const r of a.runways) {
      add(`<line x1="${X(r.from[0])}" y1="${Y(r.from[1])}" x2="${X(r.to[0])}" y2="${Y(r.to[1])}" stroke="${a.kind === 'airport' || a.kind === 'military' ? '#55585c' : '#6f8a4a'}" stroke-width="${Math.max(2.5, r.width * S * 2)}"/>`);
    }
    if (a.terminal) add(`<polygon points="${pts(a.terminal)}" fill="#8b8f98" stroke="#555" stroke-width="0.6"/>`);
  }
  // legacy core
  const lc = world.legacyCore;
  add(`<rect x="${X(lc.minX)}" y="${Y(lc.minZ)}" width="${(lc.maxX - lc.minX) * S}" height="${(lc.maxZ - lc.minZ) * S}" fill="none" stroke="#b23a48" stroke-width="1.4" stroke-dasharray="3 2"/>`);
  // roads
  const order = ['dirt', 'local', 'rural', 'arterial', 'causeway', 'highway'];
  const roads = [...world.roads].sort((a, b) => order.indexOf(a.class) - order.indexOf(b.class));
  for (const r of roads) { const st = ROAD[r.class]; if (st.casing) add(`<path d="${path(r.line, r.closed)}" stroke="${st.casing}" stroke-width="${st.w + 1.4}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`); }
  for (const r of roads) { const st = ROAD[r.class]; add(`<path d="${path(r.line, r.closed)}" stroke="${st.fill}" stroke-width="${st.w}" fill="none" stroke-linecap="round" stroke-linejoin="round"${st.dash ? ` stroke-dasharray="${st.dash}"` : ''}/>`); }
  // rail
  for (const r of world.rail) {
    for (const l of [r.line, ...(r.branch ? [r.branch] : [])]) {
      if (r.kind === 'metro') {
        add(`<path d="${path(l, r.closed)}" stroke="#fff" stroke-width="3.6" fill="none" stroke-linejoin="round"/>`);
        add(`<path d="${path(l, r.closed)}" stroke="${r.color}" stroke-width="2.2" fill="none" stroke-linejoin="round"/>`);
      } else {
        add(`<path d="${path(l)}" stroke="${r.kind === 'regional' ? '#3b3b6b' : '#2b2b2b'}" stroke-width="2.4" fill="none" stroke-linejoin="round"/>`);
        add(`<path d="${path(l)}" stroke="#f3efe6" stroke-width="1.1" fill="none" stroke-dasharray="4 4" stroke-linejoin="round"/>`);
      }
    }
  }
  for (const s of world.stations) add(`<circle cx="${X(s.at[0])}" cy="${Y(s.at[1])}" r="${s.hub ? 4.2 : 2.8}" fill="#fff" stroke="#222" stroke-width="1.4"/>`);
  if (!sectionsMode) {
    for (const p of world.pois) add(`<text x="${X(p.at[0])}" y="${Y(p.at[1]) + 4}" font-size="${p.kind === 'landmark' ? 12 : 10}" text-anchor="middle" fill="${p.kind === 'landmark' ? '#8a1f2d' : '#2f2f2f'}" stroke="#fff" stroke-width="0.6" paint-order="stroke">${ICON[p.kind] ?? '•'}</text>`);
    for (const s of world.services) {
      const [glyph, color] = SERVICE[s.kind];
      add(`<g transform="translate(${X(s.at[0])},${Y(s.at[1])})"><rect x="-4.5" y="-4.5" width="9" height="9" rx="1.5" fill="${color}"/><text y="3.2" font-size="7.5" font-weight="700" fill="#fff" text-anchor="middle">${glyph}</text></g>`);
    }
  }
  // macro grid (every 2nd 768 m cell line, so 1.536 km squares)
  for (let x = minX; x <= maxX; x += world.macroCell * 2) add(`<line x1="${X(x)}" y1="${TOP}" x2="${X(x)}" y2="${TOP + MH}" stroke="#000" stroke-width="0.5" opacity="0.1"/>`);
  for (let z = minZ; z <= maxZ; z += world.macroCell * 2) add(`<line x1="${PAD}" y1="${Y(z)}" x2="${PAD + MW}" y2="${Y(z)}" stroke="#000" stroke-width="0.5" opacity="0.1"/>`);
  // labels
  const label = (text, x, z, size, color = '#222', weight = 700, extra = '') =>
    add(`<text x="${X(x)}" y="${Y(z)}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="middle" ${extra.includes('stroke=') ? '' : 'stroke="#ffffffcc" stroke-width="2.6" paint-order="stroke"'} ${extra}>${esc(text)}</text>`);
  const SKIP_SMALL = 0.45;
  if (!sectionsMode) {
    for (const d of world.districts) {
      const a = tally.district[d.id] ?? 0;
      if ((a < SKIP_SMALL && !['mistral-island', 'casino-pier'].includes(d.id)) || d.id === 'garrow-south') continue;
      const [x, z] = LABEL_AT[d.id] ?? labelPoint(d);
      label(d.name, x, z, a > 8 ? 13 : 10.5, '#1d1d1d', 700);
    }
    label('BRINDLE CITY', 0, -560, 17, '#5b1a22', 800, 'letter-spacing="2"');
    label('PORT GARROW', 700, -6100, 17, '#5b1a22', 800, 'letter-spacing="2"');
    label('Solvarra Sea', 3500, -2000, 18, '#e8f3f7', 600, 'font-style="italic" stroke="none"');
    label('Solvarra Sea', -2000, 3500, 18, '#e8f3f7', 600, 'font-style="italic" stroke="none"');
    label('Brindle Bay', 1150, 500, 11, '#0f3d55', 600, 'font-style="italic"');
    label('Lantern Sound', -3000, 2500, 13, '#0f3d55', 600, 'font-style="italic"');
    label('Lake Orrin', -6600, -4250, 14, '#0f3d55', 700, 'font-style="italic"');
    label('Lake Corran', -9350, -6640, 10, '#e8f3f7', 700, 'font-style="italic" stroke="none"');
    label('Garrow Harbour', 2000, -7230, 10, '#0f3d55', 700, 'font-style="italic"');
    label('Garrow River', -5200, -7470, 9.5, '#0f3d55', 600, 'font-style="italic"');
    label('Brindle River', -5300, -2050, 9.5, '#0f3d55', 600, 'font-style="italic"');
    label('Hundred Holms', -9800, 3400, 11, '#123', 700, 'font-style="italic"');
    label('Thornback Peak observatory', -10500, -7480, 9.5, '#5b1a22', 600);
    label('Corran Dam', -8450, -6300, 9, '#5b1a22', 600);
    label('Slatehollow', -7000, -7820, 9.5, '#333', 700);
    label('Port Sallow', -9900, 2040, 9.5, '#333', 700);
    label('Fathom', -6150, 3140, 9.5, '#333', 700);
    label('Wick Key', -600, 2760, 8.5, '#333', 600);
    label('Corbel Key', -2300, 3060, 8.5, '#333', 600);
    label('Ember Key', -4100, 3200, 8.5, '#333', 600);
    label('Kettle Springs', -2200, -2050, 8.5, '#333', 600);
    label('Ledger Spine SR 1', -460, -4900, 9, '#7a3c12', 700, `transform="rotate(-88 ${X(-460)} ${Y(-4900)})"`);
    label('Shoreline Road SR 3', 2150, -4600, 9, '#7a3c12', 700, `transform="rotate(-84 ${X(2150)} ${Y(-4600)})"`);
    label('Ridge Turnpike SR 40', -7300, -6060, 9, '#7a3c12', 700);
    label('Sedge Trail SR 41', -6600, -470, 9, '#5a4a2a', 700);
    label('Lantern Span West', -3200, 3420, 9, '#6d4a1c', 700);
    label('Coast Line', 900, -4650, 8.5, '#3b3b6b', 700);
    label('Corwin Field', -10200, -1820, 9.5, '#333', 700);
    label('Garrow Municipal', -2100, -8150, 8.5, '#333', 600);
    label('Tern Flats Intl', 1150, -2350, 8.5, '#333', 600);
    label('→ interior (off-map)', -11300, -5650, 9, '#333', 600);
    label('↑ the capital (off-map)', 500, -8380, 9, '#333', 600);
    label('← Sedge Trail west (off-map)', -11200, -350, 9, '#333', 600);
  } else {
    for (const s of sections) {
      const [x, z] = SECTION_AT[s.id];
      add(`<circle cx="${X(x)}" cy="${Y(z)}" r="19" fill="#ffffff" stroke="${s.color}" stroke-width="4"/>`);
      add(`<text x="${X(x)}" y="${Y(z) + 7}" font-size="20" font-weight="800" fill="#222" text-anchor="middle">${s.order}</text>`);
      label(s.name, x, z + 300, 12, '#1d1d1d', 700);
    }
  }
  add('</g>');
  add(`<rect x="${PAD}" y="${TOP}" width="${MW}" height="${MH}" fill="none" stroke="#333" stroke-width="1.5"/>`);
  const sbY = TOP + MH + 22;
  for (let i = 0; i < 5; i++) add(`<rect x="${PAD + i * 1000 * S}" y="${sbY - 6}" width="${1000 * S}" height="6" fill="${i % 2 ? '#fff' : '#333'}" stroke="#333" stroke-width="1"/>`);
  for (const k of [0, 1, 2, 3, 4, 5]) add(`<text x="${PAD + k * 1000 * S}" y="${sbY + 12}" font-size="11" fill="#333" text-anchor="middle">${k}${k === 5 ? ' km' : ''}</text>`);
  add(`<text x="${PAD + 5000 * S + 40}" y="${sbY + 2}" font-size="11" fill="#555">Grid: 1.536 km (2 × 2 macro cells of 768 m, 8 × 8 tiles of 96 m each). Dashed red square: today's C2 city.</text>`);
  add(`<g transform="translate(${PAD + MW - 30},${TOP + 40})"><polygon points="0,-24 8,5 0,0 -8,5" fill="#222"/><text y="20" font-size="13" font-weight="700" text-anchor="middle" fill="#222">N</text></g>`);

  // legend
  const LX = PAD + MW + PAD;
  let ly = TOP + 6;
  const sw = (svg, text) => { add(`<g transform="translate(${LX},${ly})">${svg}<text x="46" y="4.5" font-size="12" fill="#222">${esc(text)}</text></g>`); ly += 19; };
  const head = text => { add(`<text x="${LX}" y="${ly}" font-size="15" font-weight="700" fill="#222">${esc(text)}</text>`); ly += 20; };
  if (sectionsMode) {
    head('Build order (one section ships at a time)');
    for (const s of sections) {
      add(`<g transform="translate(${LX + 12},${ly})"><circle r="11" fill="#fff" stroke="${s.color}" stroke-width="3"/><text y="5" font-size="12" font-weight="800" text-anchor="middle" fill="#222">${s.order}</text></g>`);
      add(`<text x="${LX + 32}" y="${ly - 1}" font-size="12.5" font-weight="700" fill="#222">${esc(`${s.id} ${s.name}`)}</text>`);
      add(`<text x="${LX + 32}" y="${ly + 13}" font-size="11" fill="#555">${esc(`${s.landKm2} km² · ${s.roadKm} km roads · ${s.pois + s.services} anchors · gap p95 ${s.gapP95m} m`)}</text>`);
      add(`<text x="${LX + 32}" y="${ly + 26}" font-size="10.5" fill="#777">${esc(wrap(s.districts.join(', '), 78)[0])}</text>`);
      const rest = wrap(s.districts.join(', '), 78).slice(1);
      ly += 40;
      for (const line of rest) { add(`<text x="${LX + 32}" y="${ly - 1}" font-size="10.5" fill="#777">${esc(line)}</text>`); ly += 13; }
    }
    ly += 8;
    head('Rules');
    for (const t of ['S1 is a complete city before anything else ships (W2).', 'Unshipped sections still show as far-field terrain', 'and on the map, greyed; their roads end at closures.', 'Adding a section never moves or renames earlier content:', 'per-section seeds, ids and generator versions.']) {
      add(`<text x="${LX}" y="${ly}" font-size="11.5" fill="#333">${esc(t)}</text>`); ly += 15;
    }
  } else {
    head('Legend');
    sw(`<line x1="0" y1="0" x2="36" y2="0" stroke="#7a3c12" stroke-width="5.8"/><line x1="0" y1="0" x2="36" y2="0" stroke="#f2a03d" stroke-width="4.4"/>`, 'Highway (SR 1, SR 3, SR 9, SR 40, Outer Reach)');
    sw(`<line x1="0" y1="0" x2="36" y2="0" stroke="#6d4a1c" stroke-width="5"/><line x1="0" y1="0" x2="36" y2="0" stroke="#f6c25a" stroke-width="3.6"/>`, 'Causeway / bridge road');
    sw(`<line x1="0" y1="0" x2="36" y2="0" stroke="#7d7262" stroke-width="3.8"/><line x1="0" y1="0" x2="36" y2="0" stroke="#fffaf0" stroke-width="2.4"/>`, 'Arterial (street grids filled by generators)');
    sw(`<line x1="0" y1="0" x2="36" y2="0" stroke="#7a6a4a" stroke-width="3.5"/><line x1="0" y1="0" x2="36" y2="0" stroke="#f4e3b2" stroke-width="2.1"/>`, 'Rural two-lane');
    sw(`<line x1="0" y1="0" x2="36" y2="0" stroke="#6f5428" stroke-width="1.4" stroke-dasharray="4 3"/>`, 'Dirt road, logging trail, levee');
    sw(`<line x1="0" y1="0" x2="36" y2="0" stroke="#fff" stroke-width="3.6"/><line x1="0" y1="0" x2="36" y2="0" stroke="#d1495b" stroke-width="2.2"/>`, 'Metro A (elevated) · B (teal) · Garrow Elevated (orange)');
    sw(`<line x1="0" y1="0" x2="36" y2="0" stroke="#3b3b6b" stroke-width="2.4"/><line x1="0" y1="0" x2="36" y2="0" stroke="#f3efe6" stroke-width="1.1" stroke-dasharray="4 4"/>`, 'Coast Line intercity, Ridge Line regional');
    sw(`<line x1="0" y1="0" x2="36" y2="0" stroke="#2b2b2b" stroke-width="2.4"/><line x1="0" y1="0" x2="36" y2="0" stroke="#f3efe6" stroke-width="1.1" stroke-dasharray="4 4"/>`, 'Freight main (tunnel under the Thornback pass)');
    sw(`<circle cx="18" cy="0" r="3" fill="#fff" stroke="#222" stroke-width="1.4"/>`, `Station (${world.stations.length})`);
    sw(`<line x1="0" y1="0" x2="36" y2="0" stroke="#55585c" stroke-width="5"/>`, `Runway (${world.airfields.reduce((n, a) => n + a.runways.length, 0)} across ${world.airfields.length} airfields)`);
    sw(`<rect x="0" y="-7" width="36" height="14" fill="#6db3c6"/>`, 'Bay and harbour');
    sw(`<rect x="0" y="-7" width="36" height="14" fill="#8fd6d2"/>`, 'Sound flats 0.4–2.5 m (keys)');
    sw(`<rect x="0" y="-7" width="36" height="14" fill="#3f8fae"/>`, 'Reservoir, quarry, spring (deep)');
    sw(`<rect x="0" y="-7" width="36" height="14" fill="#93ab84"/><rect x="0" y="-7" width="36" height="14" fill="url(#swamp)"/>`, 'Sawgrass, cypress, mangrove');
    sw(`<rect x="0" y="-7" width="36" height="14" fill="#cfc898"/><rect x="0" y="-7" width="36" height="14" fill="url(#farm)"/>`, 'Farms, groves, ranches');
    sw(`<rect x="0" y="-7" width="36" height="14" fill="#7f9a72"/><rect x="0" y="-7" width="36" height="14" fill="url(#forest)"/>`, 'Forest, highlands, pine flatwoods');
    sw(`<rect x="0" y="-7" width="36" height="14" fill="#b9b4b0"/><rect x="0" y="-7" width="36" height="14" fill="url(#dense)"/>`, 'Downtown towers');
    sw(`<rect x="0" y="-7" width="36" height="14" fill="#dccfb2"/><rect x="0" y="-7" width="36" height="14" fill="url(#urban)"/>`, 'Neighbourhoods, industry');
    sw(`<ellipse cx="18" cy="0" rx="16" ry="6" fill="none" stroke="#6b5a2a"/>`, 'Contours: 10 m on hills, 50 m on mountains');
    sw(`<g transform="translate(9,0)"><rect x="-4.5" y="-4.5" width="9" height="9" rx="1.5" fill="#c0392b"/></g><g transform="translate(24,0)"><rect x="-4.5" y="-4.5" width="9" height="9" rx="1.5" fill="#1f4e9a"/></g>`, `Hospital · police (${world.services.length} services)`);
    sw(`<text x="18" y="4" font-size="10" text-anchor="middle">★⚙◆⚓❀●</text>`, `Landmark · industry · venue · marina · farm · town (${world.pois.length} POIs)`);
    ly += 8;
    head('Scale');
    for (const t of [
      `${metrics.landKm2} km² land (GTA V ≈ 50–80 km², GTA VI community estimates ≈ 85–170 km²)`,
      `${metrics.box.km[0]} × ${metrics.box.km[1]} km box · ${metrics.box.tiles.toLocaleString('en')} tiles of 96 m · ${metrics.box.macroCells.join(' × ')} macro cells`,
      `Roads: ${Object.entries(roadsByClass).map(([k, v]) => `${k} ${v}`).join(', ')} km (macro only)`,
      `Rail ${Object.values(railKm).reduce((a, b) => a + b, 0).toFixed(1)} km · ${world.stations.length} stations · ${world.bus.length} bus routes`,
    ]) { for (const line of wrap(t, 76)) { add(`<text x="${LX}" y="${ly}" font-size="11.5" fill="#333">${esc(line)}</text>`); ly += 15; } }
    ly += 8;
    head('Reference trips');
    for (const t of trips) {
      add(`<text x="${LX}" y="${ly}" font-size="11" fill="#222">${esc(t.name)}</text>`); ly += 13;
      add(`<text x="${LX + 12}" y="${ly}" font-size="11" fill="#666">${t.km} km · ${t.minutes} min</text>`); ly += 16;
    }
  }
  add('</svg>');
  return { svg: out.join('\n'), legendBottom: ly };
}
function wrap(text, n) {
  const words = text.split(' '), lines = [''];
  for (const w of words) { if ((lines.at(-1) + ' ' + w).trim().length > n) lines.push(w); else lines[lines.length - 1] = (lines.at(-1) + ' ' + w).trim(); }
  return lines;
}
const LABEL_AT = {
  'ledger-heights': [0, 40], alderbank: [-1000, 420], 'tern-flats': [1100, -2600], 'tallow-ridge': [-1700, -2600], 'coralline-strand': [2300, -900],
  'great-sedge': [-7600, 900], 'orrin-farmlands': [-7400, -3050], 'thornback-range': [-10200, -6300], 'gallowglass-forest': [-10400, -3200],
  'corran-valley': [-6600, -8150], 'garrow-heights': [-1000, -8100], 'garrow-mills': [-3900, -6400], 'outer-keys': [-4100, 3560],
  'corwin-field': [-10500, -2450], 'navy-yard': [1900, -7860], 'casino-pier': [2500, -6200], 'mistral-island': [3650, -5740],
  'drowned-pines': [-3000, -100], 'southshore': [-1000, 1250], 'larkspur-lakes': [-2100, -500], 'fenwick-beach': [1950, -4300],
};
const SECTION_AT = {
  S1: [-400, 300], S2: [1100, -2100], S3: [-1700, 600], S4: [-2600, -2000], S5: [-600, -4300], S6: [600, -6700],
  S7: [-6600, -5000], S8: [-7400, 400], S9: [-4100, 2950], S10: [-9800, -6900],
};

const outputs = [];
for (const [mode, file] of [['state', 'world-state-map'], ['sections', 'world-sections-map']]) {
  const { svg, legendBottom } = render(mode);
  writeFileSync(join(dir, `${file}.svg`), svg);
  outputs.push({ file, legendBottom });
}
console.log(JSON.stringify({ size: [W, H], landKm2: metrics.landKm2, inlandWaterKm2: metrics.inlandWaterKm2, unassigned: metrics.unassignedLandKm2, outputs }));
console.log(sections.map(s => `${s.id} ${s.landKm2} km² roads ${s.roadKm} km pois ${s.pois}+${s.services} (${s.poisPerKm2}/km²) gap p95 ${s.gapP95m} m max ${s.gapMaxM} m`).join('\n'));
console.log(trips.map(t => `${t.name}: ${t.km} km ${t.minutes} min`).join('\n'));

if (process.argv.includes('--png')) {
  const { default: puppeteer } = await import('puppeteer-core');
  const executablePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--disable-gpu'], defaultViewport: { width: W, height: H, deviceScaleFactor: 1 } });
  try {
    for (const { file } of outputs) {
      const page = await browser.newPage();
      await page.goto(pathToFileURL(join(dir, `${file}.svg`)).href);
      await page.screenshot({ path: join(dir, `${file}.png`), clip: { x: 0, y: 0, width: W, height: H } });
      await page.close();
      console.log(`png: docs/evidence/w0/${file}.png`);
    }
  } finally { await browser.close(); }
}
