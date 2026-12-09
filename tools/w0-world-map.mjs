#!/usr/bin/env node
// W0: render the authored macro layout (docs/evidence/w0/world-macro.v0.json) to an SVG map and a metrics file.
// `--png` also screenshots the SVG with headless Chrome (software raster, no GPU lock needed).
// Usage: node tools/w0-world-map.mjs [--png]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'docs/evidence/w0');
const world = JSON.parse(readFileSync(join(dir, 'world-macro.v0.json'), 'utf8'));
const { minX, maxX, minZ, maxZ } = world.bounds;

// ---------- geometry ----------
function ellipse([cx, cz, rx, rz, rot = 0], n = 48) {
  const a = rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return Array.from({ length: n }, (_, i) => {
    const t = i / n * Math.PI * 2;
    // a little deterministic wobble so islands do not read as perfect ellipses
    const w = 1 + 0.06 * Math.sin(t * 3 + cx) + 0.04 * Math.sin(t * 5 + cz);
    const x = Math.cos(t) * rx * w, z = Math.sin(t) * rz * w;
    return [cx + x * c - z * s, cz + x * s + z * c];
  });
}
const shape = item => item.poly ?? (item.ellipse ? ellipse(item.ellipse) : null);
function area(poly) {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % poly.length];
    sum += x1 * z2 - x2 * z1;
  }
  return Math.abs(sum) / 2;
}
const length = (line, closed = false) => line.reduce((sum, p, i) => {
  const q = line[i + 1] ?? (closed ? line[0] : null);
  return q ? sum + Math.hypot(q[0] - p[0], q[1] - p[1]) : sum;
}, 0);
function centroid(poly) {
  let x = 0, z = 0, a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % poly.length];
    const f = x1 * z2 - x2 * z1;
    a += f; x += (x1 + x2) * f; z += (z1 + z2) * f;
  }
  return [x / (3 * a), z / (3 * a)];
}

// ---------- metrics ----------
const km2 = m2 => +(m2 / 1e6).toFixed(2);
const landArea = world.land.reduce((s, l) => s + area(shape(l)), 0);
const inland = world.water.filter(w => ['lake', 'quarry', 'marsh'].includes(w.kind)).reduce((s, w) => s + area(shape(w)), 0);
const riverArea = (() => {
  const r = world.water.find(w => w.id === 'brindle-river');
  return r.line.reduce((s, p, i) => (r.line[i + 1] ? s + Math.hypot(r.line[i + 1][0] - p[0], r.line[i + 1][1] - p[1]) * r.widths[i] : s), 0);
})();
const canalArea = world.water.filter(w => w.lines).reduce((s, w) => s + w.lines.reduce((t, l) => t + length(l) * w.width, 0), 0);
const boxArea = (maxX - minX) * (maxZ - minZ);
const districts = world.districts.map(d => ({ id: d.id, name: d.name, region: d.region, phase: d.phase, km2: km2(area(d.poly)) }));
const roadsByClass = {};
for (const r of world.roads) roadsByClass[r.class] = +((roadsByClass[r.class] ?? 0) + length(r.line, r.closed) / 1000).toFixed(2);
const rail = Object.fromEntries(world.rail.map(r => [r.id, +((length(r.line) + (r.branch ? length(r.branch) : 0)) / 1000).toFixed(2)]));
const tiles = { x: (maxX - minX) / world.tile, z: (maxZ - minZ) / world.tile };

// Reference trips: legs of [polyline, average speed m/s, mode]. Averages include junction and light delays.
const SPEED = { street: 9, arterial: 13, highway: 28, causeway: 19, rural: 20, dirt: 11, metro: 14, walk: 1.4, sprint: 5.5 };
const TRIPS = [
  ['Ledger Needle → Tern Flats terminal (car)', [[[[24, -24], [0, -100], [0, -336]], 'street'], [[[0, -336], [0, -1750]], 'highway'], [world.roads.find(r => r.id === 'airport-expressway').line.slice(0, 4), 'highway']]],
  ['Ledger Needle → Deco Row (car, causeway)', [[[[24, -24], [24, 0], [240, 0]], 'street'], [[[240, 0], [1790, 0]], 'causeway'], [[[1790, 0], [1775, 500], [1745, 700]], 'arterial']]],
  ['Ledger Needle → Kettle Springs (car)', [[[[24, -24], [0, -336]], 'street'], [[[0, -336], [0, -1750], [-1600, -1750], [-1800, -1600]], 'highway'], [[[-1800, -1600], [-2050, -1950], [-2350, -2200]], 'highway']]],
  ['Ledger Needle → Lantern Key light (car)', [[[[24, -24], [24, 0], [240, 0]], 'street'], [[[240, 0], [1790, 0]], 'causeway'], [[[1790, 0], [1775, 500], [1745, 950], [1700, 1180]], 'arterial'], [world.roads.find(r => r.id === 'lantern-span').line.slice(1), 'causeway']]],
  ['Larkspur Galleria → Strand Central (car, Ledger Avenue)', [[[[-2200, -150], [-1800, 0], [-336, 0]], 'arterial'], [[[-336, 0], [240, 0]], 'street'], [[[240, 0], [1790, 0]], 'causeway']]],
  ['Airboat landing → Tern Flats terminal (car)', [[[[-2780, -180], [-1800, -200]], 'rural'], [[[-1800, -200], [-1800, -1600], [-1600, -1750], [0, -1750]], 'highway'], [world.roads.find(r => r.id === 'airport-expressway').line.slice(0, 4), 'highway']]],
  ['Tallow crest → Lantern Key light (car, far corners)', [[[[-2700, -2700], [-2350, -2200]], 'dirt'], [[[-2350, -2200], [-2050, -1950], [-1800, -1600], [-1600, -1750], [0, -1750], [0, -336]], 'highway'], [[[0, -336], [0, 0], [240, 0]], 'street'], [[[240, 0], [1790, 0]], 'causeway'], [[[1790, 0], [1700, 1180]], 'arterial'], [world.roads.find(r => r.id === 'lantern-span').line.slice(1), 'causeway']]],
  ['Metro A: Tern Flats Airport → Larkspur Lakes', [[world.rail.find(r => r.id === 'metro-a').line, 'metro']]],
  ['Metro B: Ledger Central → Deco Row', [[world.rail.find(r => r.id === 'metro-b').line.slice(0, 13), 'metro'], [world.rail.find(r => r.id === 'metro-b').branch, 'metro']]],
  ['Walk across legacy downtown (Ledger Heights core, 288 m)', [[[[-144, 0], [144, 0]], 'walk']]],
  ['Sprint the Strand causeway', [[[[420, 0], [1650, 0]], 'sprint']]],
];
const trips = TRIPS.map(([name, legs]) => {
  const metres = legs.reduce((s, [line]) => s + length(line), 0);
  const seconds = legs.reduce((s, [line, mode]) => s + length(line) / SPEED[mode], 0);
  return { name, km: +(metres / 1000).toFixed(2), minutes: +(seconds / 60).toFixed(1) };
});
const metrics = {
  version: world.version,
  box: { km: [(maxX - minX) / 1000, (maxZ - minZ) / 1000], km2: km2(boxArea), tiles: tiles.x * tiles.z, tileGrid: [tiles.x, tiles.z] },
  landKm2: km2(landArea), waterKm2: km2(boxArea - landArea + inland + riverArea + canalArea),
  inlandWaterKm2: km2(inland + riverArea + canalArea),
  legacyCoreKm2: km2((world.legacyCore.maxX - world.legacyCore.minX) * (world.legacyCore.maxZ - world.legacyCore.minZ)),
  districts, roadsKm: roadsByClass, railKm: rail, stations: world.stations.length, busRoutes: world.bus.length,
  speeds: SPEED, trips,
};
writeFileSync(join(dir, 'world-metrics.v0.json'), JSON.stringify(metrics, null, 2) + '\n');

// ---------- SVG ----------
const S = 0.25, PAD = 40, TOP = 76, LEGEND = 470;
const MW = (maxX - minX) * S, MH = (maxZ - minZ) * S;
const W = PAD + MW + PAD + LEGEND, H = TOP + MH + PAD + 34;
const X = x => +(PAD + (x - minX) * S).toFixed(1);
const Y = z => +(TOP + (z - minZ) * S).toFixed(1);
const pts = poly => poly.map(([x, z]) => `${X(x)},${Y(z)}`).join(' ');
const path = (line, closed) => 'M' + line.map(([x, z]) => `${X(x)} ${Y(z)}`).join(' L') + (closed ? ' Z' : '');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

const REGION_TINT = {
  'brindle-city': '#d9cdb8', bayside: '#d6d0bd', coast: '#efe2bf', westlands: '#d3d8b6', wildlands: '#9fb38e', ridge: '#c9c79a', keys: '#ece0b8',
};
const DISTRICT_TINT = {
  'ledger-heights': '#b9b4b0', 'ledger-bayfront': '#c4c2c4', 'brindle-quay': '#bfb2a6', cinderworks: '#b9ab98', 'cinderworks-north': '#b8a994',
  'cinder-junction': '#b4aa9c', 'mallowmere-park': '#a9c48f', alderbank: '#dccfb2', 'vesper-row': '#dcbfb5', saltgrass: '#cdb9a3',
  'gannet-island': '#b3aca6', 'heron-isles': '#cfe0b0', ribbonwater: '#e2d8b8', 'coralline-strand': '#f1dfc0', 'tern-flats': '#cfcab6',
  southshore: '#e2d6b0', 'larkspur-lakes': '#d6dbb4', 'drowned-pines': '#90a882', 'tallow-ridge': '#cfc898', 'lantern-keys': '#ece0b8',
};
const ROAD = {
  highway: { w: 9, casing: '#7a3c12', fill: '#f2a03d' },
  causeway: { w: 7, casing: '#6d4a1c', fill: '#f6c25a' },
  arterial: { w: 4.2, casing: '#7d7262', fill: '#fffaf0' },
  rural: { w: 3.6, casing: '#7a6a4a', fill: '#f4e3b2' },
  local: { w: 2.6, casing: '#857a6a', fill: '#f8f3e6' },
  dirt: { w: 2.4, casing: null, fill: '#8a6a3a', dash: '6 4' },
};

const out = [];
const add = s => out.push(s);
add(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Segoe UI, Helvetica, Arial, sans-serif">`);
add(`<defs>
  <linearGradient id="sea" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3f86a8"/><stop offset="0.55" stop-color="#2d6f93"/><stop offset="1" stop-color="#1f557a"/></linearGradient>
  <pattern id="swamp" width="14" height="14" patternUnits="userSpaceOnUse"><rect width="14" height="14" fill="none"/><path d="M2 11 l3 -5 l3 5 M8 5 h5" stroke="#4f6f4a" stroke-width="1.1" fill="none" opacity="0.65"/></pattern>
  <pattern id="farm" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(28)"><rect width="22" height="22" fill="none"/><path d="M0 4 h22 M0 11 h22 M0 18 h22" stroke="#9b9355" stroke-width="1" opacity="0.45"/></pattern>
  <pattern id="marsh" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M1 8 l2 -4 l2 4" stroke="#6b8a6a" stroke-width="1" fill="none" opacity="0.7"/></pattern>
  <pattern id="park" width="12" height="12" patternUnits="userSpaceOnUse"><circle cx="4" cy="4" r="2" fill="#6f9a5a" opacity="0.55"/><circle cx="10" cy="10" r="1.6" fill="#6f9a5a" opacity="0.45"/></pattern>
  <pattern id="urban" width="8" height="8" patternUnits="userSpaceOnUse"><rect x="1" y="1" width="5" height="5" fill="#8c8580" opacity="0.28"/></pattern>
  <pattern id="dense" width="6" height="6" patternUnits="userSpaceOnUse"><rect x="0.5" y="0.5" width="4.5" height="4.5" fill="#5d5a5c" opacity="0.4"/></pattern>
  <clipPath id="landclip">${world.land.map(l => `<polygon points="${pts(shape(l))}"/>`).join('')}</clipPath>
  <clipPath id="mapclip"><rect x="${PAD}" y="${TOP}" width="${MW}" height="${MH}"/></clipPath>
</defs>`);
add(`<rect width="${W}" height="${H}" fill="#f3efe6"/>`);
add(`<text x="${PAD}" y="34" font-size="26" font-weight="700" fill="#2b2b2b">Solvarra · Brindle Bay metro — W0 world design (macro layout ${esc(world.version)})</text>`);
add(`<text x="${PAD}" y="58" font-size="14" fill="#555">Original fictional subtropical coastal state for OpenCity. ${metrics.box.km[0]} × ${metrics.box.km[1]} km box (${metrics.box.tileGrid[0]} × ${metrics.box.tileGrid[1]} tiles of 96 m), ${metrics.landKm2} km² land. North is up; x east, z south. The dashed square is today's C2 city, kept in place.</text>`);
add(`<g clip-path="url(#mapclip)">`);
add(`<rect x="${PAD}" y="${TOP}" width="${MW}" height="${MH}" fill="url(#sea)"/>`);
// shelf: land outlines with wide light strokes under the land
for (const l of world.land) {
  add(`<polygon points="${pts(shape(l))}" fill="#5aa3bd" stroke="#5aa3bd" stroke-width="${600 * S}" stroke-linejoin="round" opacity="0.55"/>`);
}
for (const l of world.land) {
  add(`<polygon points="${pts(shape(l))}" fill="#7cc0cf" stroke="#7cc0cf" stroke-width="${200 * S}" stroke-linejoin="round" opacity="0.8"/>`);
}
const bay = world.water.find(w => w.id === 'brindle-bay');
const sound = world.water.find(w => w.id === 'lantern-sound');
add(`<polygon points="${pts(bay.poly)}" fill="#6db3c6"/>`);
add(`<polygon points="${pts(sound.poly)}" fill="#8fd6d2" opacity="0.95"/>`);
const channel = world.water.find(w => w.id === 'ship-channel');
add(`<path d="${path(channel.line)}" stroke="#2f7896" stroke-width="${channel.width * S}" fill="none" stroke-linecap="round" opacity="0.8"/>`);
add(`<path d="${path(channel.line)}" stroke="#e8f4f7" stroke-width="1" stroke-dasharray="8 8" fill="none" opacity="0.8"/>`);
// land: beach rim then fill
for (const l of world.land) add(`<polygon points="${pts(shape(l))}" fill="#eadcb2" stroke="#e9d7a2" stroke-width="${40 * S}" stroke-linejoin="round"/>`);
// districts (clipped to land, so macro polygons may overlap water freely)
add('<g clip-path="url(#landclip)">');
for (const d of world.districts) {
  const tint = DISTRICT_TINT[d.id] ?? REGION_TINT[d.region];
  add(`<polygon points="${pts(d.poly)}" fill="${tint}" stroke="none"/>`);
}
add('</g>');
// re-draw island fills over districts that only cover part of them
for (const l of world.land.filter(l => l.kind !== 'mainland')) {
  const tint = l.id.startsWith('heron') ? DISTRICT_TINT['heron-isles'] : l.id === 'gannet-island' ? DISTRICT_TINT['gannet-island'] : l.kind === 'islet' ? '#7fa36d' : DISTRICT_TINT['lantern-keys'];
  add(`<polygon points="${pts(shape(l))}" fill="${tint}"/>`);
}
// texture overlays
const overlay = (id, pattern) => { const d = world.districts.find(x => x.id === id); if (d) add(`<polygon points="${pts(d.poly)}" fill="url(#${pattern})" clip-path="url(#landclip)"/>`); };
overlay('drowned-pines', 'swamp'); overlay('tallow-ridge', 'farm'); overlay('mallowmere-park', 'park');
for (const id of ['ledger-heights', 'ledger-bayfront']) overlay(id, 'dense');
for (const id of ['brindle-quay', 'cinderworks', 'cinderworks-north', 'saltgrass', 'vesper-row', 'cinder-junction', 'gannet-island']) overlay(id, 'urban');
// hills
for (const h of world.terrain.hills) {
  for (let level = 10; level < h.height; level += 10) {
    const r = h.radius * Math.sqrt(1 - level / h.height) * S;
    add(`<ellipse cx="${X(h.at[0])}" cy="${Y(h.at[1])}" rx="${r.toFixed(1)}" ry="${(r * 0.78).toFixed(1)}" fill="none" stroke="#8a7a4a" stroke-width="1" opacity="0.6"/>`);
  }
  add(`<text x="${X(h.at[0])}" y="${Y(h.at[1]) + 4}" font-size="11" fill="#6b5a2a" text-anchor="middle">▲ ${h.height} m</text>`);
}
// inland water
const marsh = world.water.find(w => w.id === 'tern-marsh');
add(`<polygon points="${pts(marsh.poly)}" fill="#9fc6b5"/><polygon points="${pts(marsh.poly)}" fill="url(#marsh)"/>`);
for (const w of world.water.filter(w => w.ellipse)) add(`<polygon points="${pts(ellipse(w.ellipse))}" fill="${w.kind === 'quarry' ? '#3f8fae' : '#68aec4'}" stroke="#4f97b0" stroke-width="1"/>`);
const river = world.water.find(w => w.id === 'brindle-river');
river.line.forEach((p, i) => {
  const q = river.line[i + 1];
  if (q) add(`<line x1="${X(p[0])}" y1="${Y(p[1])}" x2="${X(q[0])}" y2="${Y(q[1])}" stroke="#5ea8c0" stroke-width="${(river.widths[i] * S).toFixed(1)}" stroke-linecap="round"/>`);
});
for (const w of world.water.filter(w => w.lines)) {
  for (const l of w.lines) add(`<path d="${path(l)}" stroke="${w.kind === 'canal' ? '#5ea8c0' : '#6a9fa4'}" stroke-width="${(w.width * S).toFixed(1)}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
}
// airfields
for (const a of world.airfields) {
  for (const r of a.runways) {
    add(`<line x1="${X(r.from[0])}" y1="${Y(r.from[1])}" x2="${X(r.to[0])}" y2="${Y(r.to[1])}" stroke="${a.kind === 'airport' ? '#55585c' : '#6f8a4a'}" stroke-width="${Math.max(4, r.width * S * 1.6)}" stroke-linecap="butt"/>`);
    add(`<line x1="${X(r.from[0])}" y1="${Y(r.from[1])}" x2="${X(r.to[0])}" y2="${Y(r.to[1])}" stroke="#f4f4f4" stroke-width="1" stroke-dasharray="10 8"/>`);
  }
  if (a.terminal) add(`<polygon points="${pts(a.terminal)}" fill="#8b8f98" stroke="#555" stroke-width="1"/>`);
}
// legacy core outline
const lc = world.legacyCore;
add(`<rect x="${X(lc.minX)}" y="${Y(lc.minZ)}" width="${(lc.maxX - lc.minX) * S}" height="${(lc.maxZ - lc.minZ) * S}" fill="none" stroke="#b23a48" stroke-width="2" stroke-dasharray="6 4"/>`);
// legacy street grid (C2: 10 × 10 blocks, 48 m pitch)
for (let i = 0; i <= 10; i++) {
  const v = -240 + i * 48;
  add(`<line x1="${X(v)}" y1="${Y(-240)}" x2="${X(v)}" y2="${Y(240)}" stroke="#fffaf0" stroke-width="1.2" opacity="0.9"/>`);
  add(`<line x1="${X(-240)}" y1="${Y(v)}" x2="${X(240)}" y2="${Y(v)}" stroke="#fffaf0" stroke-width="1.2" opacity="0.9"/>`);
}
// roads: casings then fills, lowest class first
const order = ['dirt', 'local', 'rural', 'arterial', 'causeway', 'highway'];
const roads = [...world.roads].sort((a, b) => order.indexOf(a.class) - order.indexOf(b.class));
for (const r of roads) {
  const st = ROAD[r.class];
  if (st.casing) add(`<path d="${path(r.line, r.closed)}" stroke="${st.casing}" stroke-width="${st.w + 2.4}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
}
for (const r of roads) {
  const st = ROAD[r.class];
  add(`<path d="${path(r.line, r.closed)}" stroke="${st.fill}" stroke-width="${st.w}" fill="none" stroke-linecap="round" stroke-linejoin="round"${st.dash ? ` stroke-dasharray="${st.dash}"` : ''}/>`);
}
// bus corridors
for (const b of world.bus) add(`<path d="${path(b.line)}" stroke="#7b4fa0" stroke-width="${b.corridor === 'brt' ? 2.6 : 1.8}" fill="none" stroke-dasharray="2 5" stroke-linecap="round" stroke-linejoin="round" transform="translate(4,4)" opacity="0.95"/>`);
// rail
for (const r of world.rail) {
  const lines = [r.line, ...(r.branch ? [r.branch] : [])];
  for (const l of lines) {
    if (r.kind === 'metro') {
      add(`<path d="${path(l)}" stroke="#ffffff" stroke-width="6" fill="none" stroke-linejoin="round"/>`);
      add(`<path d="${path(l)}" stroke="${r.color}" stroke-width="3.6" fill="none" stroke-linejoin="round"/>`);
    } else {
      add(`<path d="${path(l)}" stroke="#2b2b2b" stroke-width="3.4" fill="none" stroke-linejoin="round"/>`);
      add(`<path d="${path(l)}" stroke="#f3efe6" stroke-width="1.8" fill="none" stroke-dasharray="6 6" stroke-linejoin="round"/>`);
    }
  }
}
for (const s of world.stations) {
  add(`<circle cx="${X(s.at[0])}" cy="${Y(s.at[1])}" r="${s.hub ? 7.5 : 5}" fill="#fff" stroke="#222" stroke-width="2.2"/>`);
}
// POIs and services
const ICON = { landmark: '★', industry: '⚙', venue: '◆', mall: '▣', park: '♣', pier: '┃', marina: '⚓', 'boat-ramp': '⚓', attraction: '✦', camp: '⛺', civic: '■', housing: '▤', town: '●', farm: '❀', construction: '⚒' };
for (const p of world.pois) {
  add(`<text x="${X(p.at[0])}" y="${Y(p.at[1]) + 5}" font-size="${p.kind === 'landmark' ? 16 : 13}" text-anchor="middle" fill="${p.kind === 'landmark' ? '#8a1f2d' : '#3a3a3a'}" stroke="#fff" stroke-width="0.6" paint-order="stroke">${ICON[p.kind] ?? '•'}</text>`);
}
const SERVICE = { hospital: ['H', '#c0392b'], police: ['P', '#1f4e9a'], fire: ['F', '#d35400'], marine: ['M', '#1f4e9a'], heliport: ['⊕', '#333'] };
for (const s of world.services) {
  const [glyph, color] = SERVICE[s.kind];
  add(`<g transform="translate(${X(s.at[0])},${Y(s.at[1])})"><rect x="-6" y="-6" width="12" height="12" rx="2" fill="${color}"/><text y="4.2" font-size="10" font-weight="700" fill="#fff" text-anchor="middle">${glyph}</text></g>`);
}
// macro cell grid
for (let x = minX; x <= maxX; x += world.macroCell) add(`<line x1="${X(x)}" y1="${TOP}" x2="${X(x)}" y2="${TOP + MH}" stroke="#000" stroke-width="0.5" opacity="0.12"/>`);
for (let z = minZ; z <= maxZ; z += world.macroCell) add(`<line x1="${PAD}" y1="${Y(z)}" x2="${PAD + MW}" y2="${Y(z)}" stroke="#000" stroke-width="0.5" opacity="0.12"/>`);
// labels
const label = (text, x, z, size, color = '#222', weight = 700, extra = '') =>
  add(`<text x="${X(x)}" y="${Y(z)}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="middle" ${extra.includes('stroke=') ? '' : 'stroke="#ffffffcc" stroke-width="3" paint-order="stroke"'} ${extra}>${esc(text)}</text>`);
const LABEL_AT = {
  'ledger-heights': [0, 60], 'ledger-bayfront': [720, 650], 'brindle-quay': [600, -300], cinderworks: [0, -196], 'cinderworks-north': [-60, -800],
  'cinder-junction': [-560, -1590], 'mallowmere-park': [-130, 860], alderbank: [-1000, 420], 'vesper-row': [-1240, -330], saltgrass: [-1100, -1000],
  'gannet-island': [990, -1010], 'heron-isles': [960, 190], ribbonwater: [850, 1380], 'coralline-strand': [2150, -700], 'tern-flats': [1100, -2600],
  southshore: [-1000, 1200], 'larkspur-lakes': [-2150, -500], 'drowned-pines': [-3050, -900], 'tallow-ridge': [-1100, -2900], 'lantern-keys': [1600, 2180],
};
for (const d of world.districts) {
  const at = LABEL_AT[d.id] ?? centroid(d.poly);
  label(d.name, at[0], at[1], d.id === 'ledger-heights' || d.id === 'coralline-strand' ? 15 : 14, '#1d1d1d', 700,
    d.id === 'coralline-strand' ? `transform="rotate(-88 ${X(at[0])} ${Y(at[1])})"` : '');
  label(`${d.phase}`, at[0], at[1] + 52, 10, '#6a5a4a', 600);
}
label('Brindle Bay', 1150, 500, 17, '#0f3d55', 600, 'font-style="italic"');
label('Solvarra Sea', 2350, 200, 20, '#e8f3f7', 600, 'font-style="italic" stroke="none"');
label('Lantern Sound', 300, 1950, 15, '#0f3d55', 600, 'font-style="italic"');
label('Brindle River', -2000, -820, 12, '#0f3d55', 600, 'font-style="italic"');
label('Ship channel', 1480, 1000, 10, '#0f3d55', 600, 'font-style="italic" transform="rotate(-86 ' + X(1480) + ' ' + Y(1000) + ')"');
label('Tern Flats International', 1180, -2320, 12, '#333', 600);
label('Ridgeback Airstrip', -1600, -2470, 10, '#333', 600);
label('Heron High Span', 1390, -40, 10, '#5b1a22', 600);
label('Lantern Key Light', 720, 2165, 10, '#5b1a22', 600);
label('Beltway SR 9', -1880, 300, 10, '#7a3c12', 700, `transform="rotate(-90 ${X(-1880)} ${Y(300)})"`);
label('Ledger Spine SR 1', 60, -1300, 10, '#7a3c12', 700, `transform="rotate(-90 ${X(60)} ${Y(-1300)})"`);
label('Ridge Turnpike', -2700, -2400, 10, '#7a3c12', 700, `transform="rotate(37 ${X(-2700)} ${Y(-2400)})"`);
label('Strand Causeway', 560, 95, 10, '#6d4a1c', 700);
label('Lantern Span', 1950, 1800, 10, '#6d4a1c', 700);
label('Slough Trail', -3050, -330, 10, '#5a4a2a', 700);
label('→ interior (off-map)', -3200, -2980, 10, '#555', 600);
label('↑ to the capital (off-map)', 250, -3060, 10, '#555', 600);
label('Gannet Bridge', 560, -1060, 9, '#6d4a1c', 700);
for (const s of world.stations) label(s.name, s.at[0], s.at[1] - 40, 9.5, '#222', 600);
add('</g>');
add(`<rect x="${PAD}" y="${TOP}" width="${MW}" height="${MH}" fill="none" stroke="#333" stroke-width="1.5"/>`);
// scale bar and north arrow
const sbY = TOP + MH + 22;
for (let i = 0; i < 4; i++) add(`<rect x="${PAD + i * 500 * S}" y="${sbY - 6}" width="${500 * S}" height="6" fill="${i % 2 ? '#fff' : '#333'}" stroke="#333" stroke-width="1"/>`);
add(`<text x="${PAD}" y="${sbY + 12}" font-size="11" fill="#333">0</text><text x="${PAD + 1000 * S}" y="${sbY + 12}" font-size="11" fill="#333" text-anchor="middle">1 km</text><text x="${PAD + 2000 * S}" y="${sbY + 12}" font-size="11" fill="#333" text-anchor="middle">2 km</text>`);
add(`<text x="${PAD + 2000 * S + 30}" y="${sbY + 2}" font-size="11" fill="#555">Grid: 768 m macro cells (8 × 8 tiles). Phase tags W2 / W3 / W4 under each district name.</text>`);
add(`<g transform="translate(${PAD + MW - 40},${TOP + 46})"><polygon points="0,-28 9,6 0,0 -9,6" fill="#222"/><text y="22" font-size="14" font-weight="700" text-anchor="middle" fill="#222">N</text></g>`);

// legend
const LX = PAD + MW + PAD, sw = (y, svg, text) => { add(`<g transform="translate(${LX},${y})">${svg}<text x="46" y="5" font-size="12.5" fill="#222">${esc(text)}</text></g>`); };
let ly = TOP + 6;
add(`<text x="${LX}" y="${ly}" font-size="16" font-weight="700" fill="#222">Legend</text>`); ly += 24;
sw(ly, `<line x1="0" y1="0" x2="36" y2="0" stroke="#7a3c12" stroke-width="11.4"/><line x1="0" y1="0" x2="36" y2="0" stroke="#f2a03d" stroke-width="9"/>`, 'Highway (Beltway, Spine, Turnpike, Outer Reach)'); ly += 22;
sw(ly, `<line x1="0" y1="0" x2="36" y2="0" stroke="#6d4a1c" stroke-width="9.4"/><line x1="0" y1="0" x2="36" y2="0" stroke="#f6c25a" stroke-width="7"/>`, 'Causeway / bridge road'); ly += 22;
sw(ly, `<line x1="0" y1="0" x2="36" y2="0" stroke="#7d7262" stroke-width="6.6"/><line x1="0" y1="0" x2="36" y2="0" stroke="#fffaf0" stroke-width="4.2"/>`, 'Arterial (local grid filled by generators)'); ly += 22;
sw(ly, `<line x1="0" y1="0" x2="36" y2="0" stroke="#7a6a4a" stroke-width="6"/><line x1="0" y1="0" x2="36" y2="0" stroke="#f4e3b2" stroke-width="3.6"/>`, 'Rural two-lane'); ly += 22;
sw(ly, `<line x1="0" y1="0" x2="36" y2="0" stroke="#8a6a3a" stroke-width="2.4" stroke-dasharray="6 4"/>`, 'Dirt road / levee / farm track'); ly += 22;
sw(ly, `<line x1="0" y1="0" x2="36" y2="0" stroke="#fff" stroke-width="6"/><line x1="0" y1="0" x2="36" y2="0" stroke="#d1495b" stroke-width="3.6"/>`, 'Metro A · Harbour Line (elevated)'); ly += 22;
sw(ly, `<line x1="0" y1="0" x2="36" y2="0" stroke="#fff" stroke-width="6"/><line x1="0" y1="0" x2="36" y2="0" stroke="#2a9d8f" stroke-width="3.6"/>`, 'Metro B · Bay Line (elevated / causeway / street)'); ly += 22;
sw(ly, `<line x1="0" y1="0" x2="36" y2="0" stroke="#2b2b2b" stroke-width="3.4"/><line x1="0" y1="0" x2="36" y2="0" stroke="#f3efe6" stroke-width="1.8" stroke-dasharray="6 6"/>`, 'Freight main + Ridge Line regional rail'); ly += 22;
sw(ly, `<circle cx="18" cy="0" r="5" fill="#fff" stroke="#222" stroke-width="2.2"/>`, `Station (${world.stations.length}); large = Ledger Central hub`); ly += 22;
sw(ly, `<line x1="0" y1="0" x2="36" y2="0" stroke="#7b4fa0" stroke-width="2.6" stroke-dasharray="2 5"/>`, `Bus corridor (${world.bus.length} routes; thick = BRT)`); ly += 22;
sw(ly, `<line x1="0" y1="0" x2="36" y2="0" stroke="#55585c" stroke-width="8"/>`, 'Runway (airport 1.6 km; grass strip 0.6 km)'); ly += 22;
sw(ly, `<rect x="0" y="-7" width="36" height="14" fill="#6db3c6"/>`, 'Bay 1.5–4.5 m'); ly += 22;
sw(ly, `<rect x="0" y="-7" width="36" height="14" fill="#8fd6d2"/>`, 'Sound flats 0.4–2.5 m (keys)'); ly += 22;
sw(ly, `<rect x="0" y="-7" width="36" height="14" fill="#2f7896"/>`, 'Dredged ship channel 12–13 m'); ly += 22;
sw(ly, `<rect x="0" y="-7" width="36" height="14" fill="url(#sea)"/>`, 'Sea: 2–6 m shelf → 32 m at the edge'); ly += 22;
sw(ly, `<rect x="0" y="-7" width="36" height="14" fill="#90a882"/><rect x="0" y="-7" width="36" height="14" fill="url(#swamp)"/>`, 'Swamp / wetland'); ly += 22;
sw(ly, `<rect x="0" y="-7" width="36" height="14" fill="#cfc898"/><rect x="0" y="-7" width="36" height="14" fill="url(#farm)"/>`, 'Farmland, groves, ranches'); ly += 22;
sw(ly, `<ellipse cx="18" cy="0" rx="16" ry="6" fill="none" stroke="#8a7a4a"/>`, 'Hill contours every 10 m'); ly += 22;
sw(ly, `<rect x="2" y="-7" width="32" height="14" fill="none" stroke="#b23a48" stroke-width="2" stroke-dasharray="6 4"/>`, 'Legacy C2 city (kept, same coordinates)'); ly += 22;
sw(ly, `<g transform="translate(9,0)"><rect x="-6" y="-6" width="12" height="12" rx="2" fill="#c0392b"/><text y="4" font-size="10" font-weight="700" fill="#fff" text-anchor="middle">H</text></g><g transform="translate(25,0)"><rect x="-6" y="-6" width="12" height="12" rx="2" fill="#1f4e9a"/><text y="4" font-size="10" font-weight="700" fill="#fff" text-anchor="middle">P</text></g>`, 'Hospital · police (M marine)'); ly += 22;
sw(ly, `<g transform="translate(9,0)"><rect x="-6" y="-6" width="12" height="12" rx="2" fill="#d35400"/><text y="4" font-size="10" font-weight="700" fill="#fff" text-anchor="middle">F</text></g><text x="25" y="5" font-size="13" text-anchor="middle">★</text>`, 'Fire station · landmark'); ly += 22;
sw(ly, `<text x="18" y="5" font-size="10" text-anchor="middle">⚓⚙◆❀</text>`, 'Marina · industry · venue · farm'); ly += 32;

add(`<text x="${LX}" y="${ly}" font-size="16" font-weight="700" fill="#222">Districts (km², phase)</text>`); ly += 20;
const byRegion = {};
for (const d of districts) (byRegion[d.region] ??= []).push(d);
for (const r of world.regions) {
  const list = byRegion[r.id] ?? [];
  add(`<text x="${LX}" y="${ly}" font-size="12" font-weight="700" fill="#555">${esc(r.name)} · weather: ${esc(r.weather)}</text>`); ly += 16;
  for (const d of list) {
    add(`<rect x="${LX}" y="${ly - 10}" width="12" height="12" fill="${DISTRICT_TINT[d.id]}" stroke="#777" stroke-width="0.6"/>`);
    add(`<text x="${LX + 18}" y="${ly}" font-size="12" fill="#222">${esc(d.name)}  <tspan fill="#666">${d.km2} km² · ${d.phase}</tspan></text>`); ly += 16;
  }
  ly += 4;
}
ly += 8;
add(`<text x="${LX}" y="${ly}" font-size="16" font-weight="700" fill="#222">Reference trips</text>`); ly += 18;
for (const t of trips) {
  add(`<text x="${LX}" y="${ly}" font-size="11.5" fill="#222">${esc(t.name)}</text>`); ly += 14;
  add(`<text x="${LX + 12}" y="${ly}" font-size="11.5" fill="#666">${t.km} km · ${t.minutes} min</text>`); ly += 16;
}
add('</svg>');
const svg = out.join('\n');
writeFileSync(join(dir, 'world-map.svg'), svg);
console.log(JSON.stringify({ svg: 'docs/evidence/w0/world-map.svg', size: [W, H], landKm2: metrics.landKm2, legendBottom: ly }, null, 0));

if (process.argv.includes('--png')) {
  const { default: puppeteer } = await import('puppeteer-core');
  const executablePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--disable-gpu'], defaultViewport: { width: Math.ceil(W), height: Math.ceil(Math.max(H, ly + 20)), deviceScaleFactor: 1 } });
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(join(dir, 'world-map.svg')).href);
    await page.screenshot({ path: join(dir, 'world-map.png'), clip: { x: 0, y: 0, width: Math.ceil(W), height: Math.ceil(H) } });
  } finally { await browser.close(); }
  console.log('png: docs/evidence/w0/world-map.png');
}
