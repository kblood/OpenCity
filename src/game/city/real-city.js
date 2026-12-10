// R7-5: the real-scale core (`?world=real`). It builds a whole `city` object (the shape generate.js and expanded.js produce
// for the legacy world) from the R7 pieces:
//
//   frame      two section-line arterials crossing at the origin, four district polygons in the quadrants (R7 §3.3)
//   R7-1       layoutDistrict cuts each polygon into streets, blocks and lots
//   R7-2       buildLaneNetwork lays the multi-lane graph, parking runs and the walker graph on those streets
//   R7-3       buildSite puts a real-size archetype on each block region or lot (towers, apartments, strip centres, houses ...)
//
// Everything is axis-aligned (the district layouts use angle 0), so a block is a rectangle and a slab is one box. The
// legacy 96 m tiles become 192 m tiles anchored at the same cell corner ((-432 + 48) / 192 = -2, R7 §4). Nothing here
// touches the legacy generator: `generateCity` stays byte-identical, this file only runs for `?world=real`.
import {
  analyseSection, buildLaneNetwork, districtSeed, hashParts, layoutDistrict, mulberry32,
} from '../../vendor/extensions/world-layout/index.js';
import { buildSite, createNamer, hashId, seeded } from '../../vendor/extensions/buildings/index.js';
import { ALL_ARCHETYPES } from '../../vendor/extensions/buildings/real-catalog.js';
import { kitSite } from '../../vendor/extensions/facades/kit.js';
import { lotTransform } from '../../vendor/extensions/buildings/index.js';
import { plazaRowUnits } from '../buildings/sites.js';
import { atmUnits } from '../business/plaza.js';
import { buildAnchors } from './anchors.js';
import { REAL_SCALE, kerbToKerb, rightOfWay } from './scale.js';
import { realTransitData } from '../transit/real-routes.js';
import { insideRects, shelterFootprints, transitStructures } from '../transit/structures.js';
import { HIGH_STREET, ORIGIN_BEHIND_FACE, PLAZA, SERVICE_ROW, SITE_REQUESTS, registrableSlots, resolveBusinessRequests, resolveSiteRequests, rowLines } from './real-slots.js';
import { CURB, REAL_TILE, REAL_TILE_ANCHOR, tileIndex } from './real-tiles.js';
import { realStreetProps } from './real-props.js';
import { STATION_PLAN, TREE_PIT, VERGE, alleyGap, edgeSlabs, realZones, siteKeepouts, stationBoxes, streetTrees, subtractAll } from './real-world.js';
import { realWaterLayout, waterEdge } from '../water/real-layout.js';

export const REAL_SEED = 1704;
export { CURB, REAL_TILE, REAL_TILE_ANCHOR, tileIndex };

const STREETS = REAL_SCALE.streets;
const ARTERIAL_HALF = rightOfWay(STREETS.arterial) / 2;
const halfRow = cls => rightOfWay(STREETS[cls]) / 2;
/** Metres from a block face (the property line) to the kerb: sidewalk plus verge, so the slab ends where the road begins. */
export const kerbInset = cls => Math.round(((rightOfWay(STREETS[cls]) - kerbToKerb(STREETS[cls])) / 2) * 100) / 100;

/**
 * The frame. Each district polygon starts `ARTERIAL_HALF - halfRow(its street)` from the arterial axis, so the district's
 * edge street (which the layout puts on the polygon edge) is dropped and the arterial's own right-of-way is the first
 * block face's street. Sizes are chosen so the lattice fills the polygon exactly (a whole number of cells, no slack).
 */
export const REAL_FRAME = Object.freeze({
  arterialReach: 612,
  districts: Object.freeze([
    { id: 'downtown', profile: 'downtown', street: 'downtown', sx: 1, sz: 1, size: [592, 500] },
    { id: 'midrise', profile: 'midrise', street: 'downtown', sx: -1, sz: 1, size: [592, 520] },
    { id: 'corridor', profile: 'corridor', street: 'collector', sx: -1, sz: -1, size: [588, 592] },
    { id: 'suburb', profile: 'suburb', street: 'local', sx: 1, sz: -1, size: [520, 592] },
  ].map(d => {
    const inset = Math.round((ARTERIAL_HALF - halfRow(d.street)) * 100) / 100;
    const [w, h] = d.size;
    const x0 = d.sx > 0 ? inset : -(inset + w), x1 = d.sx > 0 ? inset + w : -inset;
    const z0 = d.sz > 0 ? inset : -(inset + h), z1 = d.sz > 0 ? inset + h : -inset;
    return Object.freeze({ ...d, inset, polygon: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]],
      near: { x: d.sx > 0 ? x0 : x1, z: d.sz > 0 ? z0 : z1 } });
  })),
});

const near = (a, b, tol = 0.5) => Math.abs(a - b) <= tol;

/** The streets of the frame: the two arterials plus every district street, with edge streets dropped and the rest snapped onto the arterial axis. */
export function realStreets({ seed = REAL_SEED, frame = REAL_FRAME } = {}) {
  const reach = frame.arterialReach;
  const streets = [{ id: 'arterial.ew', class: 'arterial', line: [[-reach, 0], [reach, 0]] },
    { id: 'arterial.ns', class: 'arterial', line: [[0, -reach], [0, reach]] }];
  const districts = frame.districts.map(d => {
    const layout = layoutDistrict({ polygon: d.polygon, profile: d.profile, seed: districtSeed(seed, 'real', d.id) });
    for (const street of layout.streets) {
      const [a, b] = street.line;
      if ((near(a[0], d.near.x) && near(b[0], d.near.x)) || (near(a[1], d.near.z) && near(b[1], d.near.z))) continue;   // the arterial is this edge
      const snap = ([x, z]) => [near(x, d.near.x) ? 0 : x, near(z, d.near.z) ? 0 : z];
      streets.push({ id: `${d.id}.${street.id}`, class: street.class, line: [snap(a), snap(b)] });
    }
    return { ...d, layout };
  });
  return { streets, districts };
}

// --- block geometry ----------------------------------------------------------------------------------------------------

/** The kerb inset of each side of a block, looking at which street is there: the arterial on the district's near edge, else the district's own street. */
function sideInsets(block, district) {
  const [x0, z0, x1, z1] = block.uv;
  const h = halfRow(district.street), own = kerbInset(district.street), art = kerbInset('arterial');
  const onArterial = (axisCoord, near_) => near(axisCoord, near_);
  return {
    W: onArterial(x0 - h, district.near.x) ? art : own, E: onArterial(x1 + h, district.near.x) ? art : own,
    N: onArterial(z0 - h, district.near.z) ? art : own, S: onArterial(z1 + h, district.near.z) ? art : own,
  };
}

const FACING = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] };

/**
 * A building lot flush against the street side of a region. `lot` is [width along the street, depth]; the lot centre, the yaw
 * (lot +z faces the street) and `edge`, the lot-space distance from the lot centre to the kerb (the driveway ramp starts there).
 */
function lotInRegion(region, side, [lotW, lotD], inset, along = 0.5) {
  const [x0, z0, x1, z1] = region, [fx, fz] = FACING[side];
  const vertical = fx !== 0;                              // facing east or west: the lot's width runs along z
  const spanAlong = vertical ? z1 - z0 : x1 - x0;
  const centreAlong = (vertical ? z0 : x0) + lotW / 2 + (spanAlong - lotW) * along;
  const front = side === 'N' ? z0 : side === 'S' ? z1 : side === 'W' ? x0 : x1;
  const sign = fx + fz;                                   // +1 for S and E, -1 for N and W
  const centreDepth = front - sign * lotD / 2;
  const x = vertical ? centreDepth : centreAlong, z = vertical ? centreAlong : centreDepth;
  return { x, z, yaw: Math.atan2(fx, fz), edge: lotD / 2 + inset, side,
    rect: vertical ? [x - lotD / 2, z - lotW / 2, x + lotD / 2, z + lotW / 2] : [x - lotW / 2, z - lotD / 2, x + lotW / 2, z + lotD / 2] };
}

const fits = (region, side, [lotW, lotD]) => {
  const [x0, z0, x1, z1] = region, vertical = side === 'E' || side === 'W';
  return (vertical ? z1 - z0 : x1 - x0) >= lotW - 1e-6 && (vertical ? x1 - x0 : z1 - z0) >= lotD - 1e-6;
};

const LOT = { tower: [64, 76], apartment: [56, 40], garage: [42, 62], strip: [150, 96], supermarket: [100, 110], gas: [50, 45], motel: [60, 45], house: [21, 37.5], lockup: [28, 12], warehouse: [16, 15], flat: [14, 14] };

/** What stands on a block: placements `{ archetype, lot }` chosen per district profile from the block's regions (R7 §3.3). */
function planBlock(block, district, random, insets, role = null) {
  const [x0, z0, x1, z1] = block.uv, plans = [];
  const width = x1 - x0, depth = z1 - z0;
  const put = (archetype, region, side, key, along = 0.5) => {
    const size = LOT[key];
    if (!fits(region, side, size)) return false;
    plans.push({ archetype, lot: lotInRegion(region, side, size, insets[side], along) });
    return true;
  };
  // A row block is laid out by planRow, not by the profile. The service block also holds the Wren Flat shell (R7-6b), on the
  // north face with its garage door to world -z, the axis the economy's home bay runs along.
  if (role === 'service' && put('safehouse-garage', [x0, z0, x1, z1], 'N', 'flat', 0.5)) Object.assign(plans.at(-1), { name: 'Wren Flat Garage', options: { label: 'Wren Flat' } });
  if (role) return plans;
  if (district.id === 'downtown') {
    // Two cells along the long side; a tower where 64 x 76 fits, otherwise a pair of apartment blocks or a parking structure.
    const cells = 2, w = width / cells;
    for (let k = 0; k < cells; k++) {
      const cell = [x0 + k * w, z0, x0 + (k + 1) * w, z1], roll = random(), side = random() < 0.5 ? 'N' : 'S';
      if (roll < 0.62 && put('tower-real', cell, side, 'tower', random())) continue;
      if (roll < 0.74 && put('parking-garage-real', cell, side, 'garage', random())) continue;
      put('apartment-real', cell, 'N', 'apartment', random()); put('apartment-real', cell, 'S', 'apartment', random());
    }
  } else if (district.id === 'midrise') {
    // Two rows split by the alley; each row holds apartment blocks fronting its street. The back of a block may reach into the alley.
    const alley = 6.1, row = (depth - alley) / 2, n = Math.max(1, Math.floor(width / 58));
    for (const side of ['N', 'S']) {
      const region = side === 'N' ? [x0, z0, x1, z0 + row + alley / 2] : [x0, z1 - row - alley / 2, x1, z1];
      for (let k = 0; k < n; k++) {
        const cell = [x0 + k * width / n, region[1], x0 + (k + 1) * width / n, region[3]];
        put('apartment-real', cell, side, 'apartment', 0.5);
      }
    }
  } else if (district.id === 'corridor') {
    // A wide pad (strip centre or supermarket) at one end of the long side, gas station over motel in the remainder.
    const strip = random() < 0.55, wide = strip ? LOT.strip[0] : LOT.supermarket[0];
    const left = random() < 0.5, side = random() < 0.5 ? 'N' : 'S';
    const pad = left ? [x0, z0, x0 + wide, z1] : [x1 - wide, z0, x1, z1];
    const rest = left ? [x0 + wide, z0, x1, z1] : [x0, z0, x1 - wide, z1];
    put(strip ? 'strip-centre-real' : 'supermarket-real', pad, side, strip ? 'strip' : 'supermarket');
    put('gas-station-real', rest, 'N', 'gas', random());
    if (random() < 0.5) put('motel-real', rest, 'S', 'motel', random()); else put('gas-station-real', rest, 'S', 'gas', random());
    // A lock-up yard on the block's far end, in the band the gas station and the motel leave between them (R7-6: B9's lock-ups).
    if (block.i % 2 === 0) {
      const band = [rest[0], z0 + LOT.gas[1], rest[2], z1 - LOT.motel[1]];
      put('lockup-row-real', band, left ? 'E' : 'W', 'lockup', 0.5);
      put('garage-warehouse', band, left ? 'W' : 'E', 'warehouse', 0.5);     // R7-6b: B9's warehouse garage, at the yard's other end
    }
  } else {
    for (const lot of block.lots) {
      const side = lot.front.facing.z < 0 ? 'N' : 'S';
      const [lx0, lz0, lx1, lz1] = lot.uv, region = [lx0, lz0, lx1, lz1];
      const size = [Math.min(lot.width, LOT.house[0]), Math.min(lot.depth, LOT.house[1])];
      if (fits(region, side, size)) plans.push({ archetype: 'house-real', lot: lotInRegion(region, side, size, insets[side]) });
    }
  }
  return plans;
}

// --- slot requests (R7-6) ---------------------------------------------------------------------------------------------------

/** Which blocks carry the plaza row and the high-street row: the two downtown blocks nearest the arterial crossing. */
function blockRoles(districts) {
  const downtown = districts.find(d => d.id === 'downtown');
  const away = b => Math.hypot(b.centre[0] - downtown.near.x, b.centre[1] - downtown.near.z);
  const ordered = [...downtown.layout.blocks].sort((a, b) => away(a) - away(b) || (a.id < b.id ? -1 : 1));
  return new Map([[`downtown.${ordered[0].id}`, 'plaza'], [`downtown.${ordered[1].id}`, 'high-street'], [`downtown.${ordered[2].id}`, 'service']]);
}

/**
 * The storefront row a role asks for, as a plan entry. The plaza row stands on the block's south face and looks north over the
 * plaza paving (C8's shops all face world -z); its economy origins come from where its units are, by unit id. The high-street
 * row holds the LOT_PLAN shops no real family builds (diner, bank, liquor, pawn, electronics, pizza).
 */
function planRow(role, block, insets, plaza) {
  const [x0, z0, x1, z1] = block.uv;
  if (role === 'plaza') {
    const widths = PLAZA.units.map(u => u.width), lines = rowLines(widths);
    const width = lines.at(-1) - lines[0] + 0.6, depth = PLAZA.depth + PLAZA.canopy + 0.3;
    const lot = { x: (x0 + x1) / 2, y: CURB, z: z1 - depth / 2 - 1.5, yaw: Math.PI, edge: depth / 2 + insets.S };
    const t = lotTransform(lot), zf = (PLAZA.depth - PLAZA.canopy) / 2;
    const locations = {};
    PLAZA.units.forEach((u, i) => {
      const [wx, , wz] = t.point([(lines[i] + lines[i + 1]) / 2, 0, zf - ORIGIN_BEHIND_FACE]);
      locations[u.id] = [wx, CURB, wz];
    });
    Object.assign(plaza, { block: block.id, face: block.uv, locations, lines, lot, width, depth, frontZ: lot.z - zf });
    return { archetype: 'storefront-row', lot, name: 'Wren Plaza Row',
      options: { units: plazaRowUnits(null, lot, { locations, lines }), depth: PLAZA.depth, canopy: PLAZA.canopy } };
  }
  const service = role === 'service', spec = service ? SERVICE_ROW : HIGH_STREET;
  const units = spec.units, lines = rowLines(units.map(() => spec.unitWidth));
  const width = lines.at(-1) - lines[0] + 0.6, depth = spec.depth + spec.canopy + 0.3;
  const side = service ? 'S' : 'N';
  const placed = lotInRegion([x0, z0, x1, z1], side, [width, depth], insets[side]);
  if (service) {
    // The economy's origins for the respray bay and the police station: on the street side of their units, outside the canopy.
    const t = lotTransform({ x: placed.x, y: CURB, z: placed.z, yaw: placed.yaw }), zf = (spec.depth - spec.canopy) / 2, locations = {};
    units.forEach((u, i) => {
      const [wx, , wz] = t.point([(lines[i] + lines[i + 1]) / 2, 0, zf + spec.canopy + spec.out]);
      locations[u.id] = { position: [wx, CURB, wz], yaw: placed.yaw };
    });
    Object.assign(plaza, { service: locations });
  }
  return { archetype: 'storefront-row', lot: placed, name: service ? 'Wren Service Row' : 'Ledger High Street',
    options: { units: units.map((u, i) => ({ id: u.id, type: u.type, name: u.name, accent: u.accent, from: lines[i], to: lines[i + 1] })),
      depth: spec.depth, canopy: spec.canopy } };
}

/** The site and business requests, answered. Marks each claimed site `site.request`. */
function resolveRequests(sites, plaza) {
  const site = resolveSiteRequests(sites);
  for (const request of SITE_REQUESTS) {
    if (!request.role) continue;
    const placed = sites.find(s => s.site.role === request.role);
    if (placed) site.resolved[request.id] = placed.id; else site.unresolved.push(request.id);
  }
  const owner = Object.fromEntries(Object.entries(site.resolved).map(([request, id]) => [id, request]));
  for (const s of sites) if (owner[s.id]) s.site.request = owner[s.id];
  // Requested sites first, so a LOT_PLAN gas station is the one B9's heron-fuel names.
  const ordered = [...sites].sort((a, b) => (owner[b.id] ? 1 : 0) - (owner[a.id] ? 1 : 0));
  return { sites: site, businesses: resolveBusinessRequests(ordered), plaza: Boolean(plaza.locations) };
}

/**
 * The economy's world (C8, C16): the shop origins by unit id, from the plaza row; the ATM booths, the respray bay, the Wren Flat
 * car-sales bay and desk and the police station on the plaza's east and west sides. Replaces legacy `economyLocations`.
 */
function economyOf(plaza, tileAt, requests, sites) {
  const [x0, z0, x1, z1] = plaza.face, { locations } = plaza;
  const cx = (x0 + x1) / 2, front = plaza.frontZ - 8;
  const atms = [[cx - 26, CURB, front], [cx + 26, CURB, front]];
  const booths = atmUnits(atms);
  for (const item of booths.structures) tileAt(item.x, item.z).structures.push(item);
  // R7-6b: the respray bay and the police station stand in the service row, the home bay in front of the Wren Flat shell.
  const { service } = plaza, flat = sites.find(s => s.site.archetype === 'safehouse-garage');
  const replaced = new Set(Object.keys(locations));
  let respray = [x1 - 22, CURB + 0.01, z0 + 26], station = { position: [x0 + 16, CURB, z0 + 16], yaw: Math.PI };
  let bay = [x1 - 22, CURB, z0 + 52], desk = [bay[0] + 0.95, CURB, bay[2] - 4.5];
  // The Wren Flat save phone and its cot (the missions' safehouse): legacy keeps them 12.5 m and 7.5 m past the car-sales desk.
  let safehouse = [desk[0], CURB, desk[2] + 12.5], bed = [desk[0], CURB, desk[2] + 7.5];
  if (service) { respray = [service.respray.position[0], CURB + 0.01, service.respray.position[2]]; station = service.station; replaced.add('respray').add('station'); }
  if (flat) {
    // The flat's garage door is 3.4 m left of the lot's centre (lot space), facing world -z: the bay is out in front of it.
    const t = lotTransform(flat.lot), [wx, , wz] = t.point([-3.4, 0, 6.5]);
    bay = [wx, CURB, wz - 2.6]; desk = [wx + 3.3, CURB, wz - 1.8]; replaced.add('home');
    // The phone stands on the pavement in front of the flat's own door (the WREN FLAT plaque, 2.9 m right of the lot's centre), the
    // cot 3.6 m further along the frontage: both well clear of the desk's 2 m prompt.
    const [px, , pz] = t.point([2.9, 0, 6.5]), [bx, , bz] = t.point([6.5, 0, 6.5]);
    safehouse = [px, CURB, pz - 1.8]; bed = [bx, CURB, bz - 1.8];
  }
  return { unitIds: Object.keys(locations), requests,
    locations: { ...locations, atms, respray, homeBay: bay, homeDesk: desk, safehouse, bed, station },
    atmUnits: booths.units, replaced };
}

// --- sites to structures ------------------------------------------------------------------------------------------------

/** One kit box (world space) as a city structure: the format view.js batches and physics collides (sites.js `structure`). */
const structureOf = (box, solid, hidden, facade) => ({
  x: box.at[0], y: box.at[1], z: box.at[2], width: box.size[0], height: box.size[1], depth: box.size[2], color: box.color,
  yaw: box.yaw ?? 0, pitch: box.pitch ?? 0, solid, hidden, b9: true, ...(facade !== undefined ? { facade } : {}),
});

const tileId = (column, row) => `${column}:${row}`;

// --- markings -----------------------------------------------------------------------------------------------------------

const YELLOW = '#deba64', WHITE = '#e4dfcb';

/** Paint on the asphalt as thin unrotated boxes (view.js draws a flat prop of height <= 0.08 as a marking plane). */
function marking(x, z, width, depth, color) { return { x, y: 0.004, z, width, height: 0.01, depth, color }; }

function linkMarkings(link, info, out) {
  const [a, b] = [link.line[0], link.line.at(-1)];
  const alongX = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 12) return;
  const dir = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const from = link.standStart + 0.5, to = len - link.standEnd - 0.5;
  if (to - from < 4) return;
  // `at(distance along, offset to the left)` in world coordinates; offsets are measured from the axis (left positive, x east / z south: left of travel is (dz, -dx)).
  const at = (d, off) => [a[0] + dir[0] * d + dir[1] * off, a[1] + dir[1] * d - dir[0] * off];
  const strip = (d0, d1, off, width, color) => {
    const [p, q] = [at(d0, off), at(d1, off)];
    const cx = (p[0] + q[0]) / 2, cz = (p[1] + q[1]) / 2;
    out.push(marking(cx, cz, alongX ? Math.abs(d1 - d0) : width, alongX ? width : Math.abs(d1 - d0), color));
  };
  const dashed = (off, color, width = 0.13, dash = 3, gap = 6) => { for (let d = from; d + dash <= to; d += dash + gap) strip(d, d + dash, off, width, color); };
  const solid = (off, color, width = 0.13) => strip(from, to, off, width, color);
  const lanes = info.strips.filter(s => s.kind === 'lane');
  for (const s of info.strips) {
    if (s.kind === 'parking' || s.kind === 'bike') solid(s.side === 'left' ? s.to : s.from, WHITE, 0.12);
    if (s.kind === 'turn') { dashed(s.from, YELLOW, 0.12, 3, 4.5); dashed(s.to, YELLOW, 0.12, 3, 4.5); }
  }
  const leftLanes = lanes.filter(s => s.side === 'left').sort((p, q) => p.mid - q.mid);
  const rightLanes = lanes.filter(s => s.side === 'right').sort((p, q) => q.mid - p.mid);
  for (const group of [leftLanes, rightLanes]) for (let i = 1; i < group.length; i++) dashed((group[i - 1].mid + group[i].mid) / 2, WHITE);
  const hasMedian = info.strips.some(s => s.kind === 'median'), hasTurn = info.strips.some(s => s.kind === 'turn');
  if (!hasMedian && !hasTurn && leftLanes.length && rightLanes.length) { solid(0.12, YELLOW); solid(-0.12, YELLOW); }
  if (hasMedian) for (const s of info.strips.filter(p => p.kind === 'median')) { solid(s.from - 0.1, YELLOW, 0.12); solid(s.to + 0.1, YELLOW, 0.12); }
}

function crosswalks(link, info, out) {
  const [a, b] = [link.line[0], link.line.at(-1)];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const alongX = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
  const dir = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const at = (d, off) => [a[0] + dir[0] * d + dir[1] * off, a[1] + dir[1] * d - dir[0] * off];
  const lo = info.kerb.right, hi = info.kerb.left;
  for (const [d, arrives] of [[link.standStart, 'left'], [len - link.standEnd, 'right']]) {
    if (d < 1.5 || len - d < 1.5) continue;
    const bar = arrives === 'left' ? 1 : -1;
    const zebra = d - bar * 1.0;                                 // two metres of crosswalk between the junction box and the stop bar
    for (let off = lo + 0.6; off < hi - 0.3; off += 0.9) {
      const [x, z] = at(zebra, off);
      out.push(marking(x, z, alongX ? 1.7 : 0.4, alongX ? 0.4 : 1.7, WHITE));
    }
    // Stop bar across the arriving lanes (the lanes on `arrives` side of the axis).
    const stripsIn = info.strips.filter(s => s.kind === 'lane' && s.side === arrives);
    for (const s of stripsIn) {
      const [x, z] = at(d + bar * 0.45, s.mid);
      out.push(marking(x, z, alongX ? 0.35 : s.width - 0.3, alongX ? s.width - 0.3 : 0.35, WHITE));
    }
  }
}

// --- the city ---------------------------------------------------------------------------------------------------------

/**
 * Builds the real-scale core. Returns a city the view, physics, traffic and world adapter read like the legacy one:
 * `tiles` (192 m, each with `blocks` and `structures`), `laneGraph`, `spawns`, `cityEdge`, and the real extras
 * (`real: true`, `network`, `sites`, `roadSurfaces`, `parkingRuns`, `layout`).
 */
export function generateRealCity({ seed = REAL_SEED, frame = REAL_FRAME, buildings = true, world = true, water = true } = {}) {
  const { streets, districts } = realStreets({ seed, frame });
  const inside = ({ x, z }) => districts.find(d => x >= d.polygon[0][0] && x <= d.polygon[1][0] && z >= d.polygon[0][1] && z <= d.polygon[2][1])?.id ?? 'arterial';
  const network = buildLaneNetwork({ streets, profiles: STREETS, district: inside, turnSpeed: 5 });
  const laneGraph = { ...network.graph, walk: network.walk };

  const tiles = new Map();
  const getTile = (column, row) => {
    const id = tileId(column, row);
    if (!tiles.has(id)) tiles.set(id, {
      id, column, row, blocks: [], structures: [],
      minX: REAL_TILE_ANCHOR + column * REAL_TILE, maxX: REAL_TILE_ANCHOR + (column + 1) * REAL_TILE,
      minZ: REAL_TILE_ANCHOR + row * REAL_TILE, maxZ: REAL_TILE_ANCHOR + (row + 1) * REAL_TILE,
    });
    return tiles.get(id);
  };
  const tileAt = (x, z) => getTile(tileIndex(x), tileIndex(z));

  // Roads: one asphalt rectangle per street, kerb to kerb (junction boxes are where two of them cross).
  const roadSurfaces = [];
  const reachX = [Infinity, -Infinity], reachZ = [Infinity, -Infinity];
  for (const street of streets) {
    const w = kerbToKerb(STREETS[street.class]), [a, b] = street.line;
    const rect = a[1] === b[1] ? [Math.min(a[0], b[0]), a[1] - w / 2, Math.max(a[0], b[0]), a[1] + w / 2]
      : [a[0] - w / 2, Math.min(a[1], b[1]), a[0] + w / 2, Math.max(a[1], b[1])];
    roadSurfaces.push(rect);
    reachX[0] = Math.min(reachX[0], rect[0]); reachX[1] = Math.max(reachX[1], rect[2]);
    reachZ[0] = Math.min(reachZ[0], rect[1]); reachZ[1] = Math.max(reachZ[1], rect[3]);
  }

  // Blocks: a raised slab per block (face plus sidewalk to the kerb) and the buildings of the plan.
  const sites = [], blocks = [];
  // R7-7b: the blocks that hold a police station or a rescue depot instead of the district's usual buildings.
  const stationBlocks = new Map(), stations = [], alleys = [];
  if (world && buildings) {
    for (const entry of STATION_PLAN) {
      const district = districts.find(d => d.id === entry.district);
      const free = district.layout.blocks.filter(b => ![...stationBlocks.keys()].includes(b));
      const pick = free.reduce((best, b) => Math.hypot(b.centre[0] - entry.near[0], b.centre[1] - entry.near[1]) < Math.hypot(best.centre[0] - entry.near[0], best.centre[1] - entry.near[1]) ? b : best);
      stationBlocks.set(pick, entry);
    }
  }
  const namer = createNamer(seeded(hashId('r75-names') ^ seed));
  const siteSeed = seed;
  const roles = blockRoles(districts), plaza = {};
  for (const district of districts) {
    for (const block of district.layout.blocks) {
      const [bx0, bz0, bx1, bz1] = block.uv;
      const ins = sideInsets(block, district);
      const slab = [bx0 - ins.W, bz0 - ins.N, bx1 + ins.E, bz1 + ins.S];
      const [cx, cz] = block.centre;
      const record = { x: cx, z: cz, row: block.j, column: block.i, district: district.id === 'downtown' || district.id === 'midrise' ? 'downtown'
        : district.id === 'suburb' ? 'suburbs' : 'industrial', realDistrict: district.id, id: `${district.id}.${block.id}`,
      real: true, buildings: [], trees: [], props: [], islandPieces: [slab], extent: slab, face: [bx0, bz0, bx1, bz1], insets: ins };
      const target = tileAt(cx, cz);
      target.blocks.push(record);
      blocks.push(record);
      if (!buildings) continue;
      const entry = stationBlocks.get(block);
      if (entry) {
        const side = cz > 0 ? 'N' : 'S';
        const st = stationBoxes(block.uv, side, entry.kind);
        for (const box of st.boxes) target.structures.push(structureOf(box, box.solid === true, false));
        record.station = true;
        stations.push({ id: entry.id, kind: entry.kind, name: st.name, district: district.id, x: cx, z: cz, door: st.door, bay: st.bay, bounds: st.bounds, side, block: record.id,
          apron: st.apron.rect, road: [st.door[0], st.door[1] + (side === 'N' ? -1 : 1) * (ins[side] + 2.4)], yaw: side === 'N' ? Math.PI / 2 : -Math.PI / 2 });
        continue;
      }
      const random = mulberry32(hashParts(seed, 'plan', district.id, block.i, block.j));
      const role = roles.get(record.id) ?? null;
      const plans = planBlock(block, district, random, ins, role);
      if (role) plans.push(planRow(role, block, ins, plaza));
      if (world && district.id === 'midrise') {
        const gap = alleyGap(slab, plans);
        if (gap) {
          record.islandPieces = subtractAll(slab, [gap]);
          record.alley = { id: `${record.id}.a`, rect: gap };
          alleys.push(record.alley);
        }
      }
      for (const [index, plan] of plans.entries()) {
        const id = `${block.id}.${index}`;
        const lot = { x: plan.lot.x, y: CURB, z: plan.lot.z, yaw: plan.lot.yaw };
        const options = { edge: plan.lot.edge, kerb: CURB, ...(plan.archetype === 'house-real' ? { vegetation: false } : {}), ...plan.options };
        // The kit namer runs out of fixed-size lists (apartment blocks); past that a site is numbered, never unnamed.
        let name = plan.name;
        if (!name) try { name = namer.name(ALL_ARCHETYPES[plan.archetype]?.naming ?? plan.archetype); }
        catch { name = `${plan.archetype.replace(/-real$/, '')} ${district.id} ${id}`; }
        const site = buildSite({ archetype: plan.archetype, id: `${district.id}:${id}`, lot, seed: siteSeed, name, options });
        site.site = { id: site.id, district: district.id, archetype: plan.archetype, block: block.id, ...(role && plan.archetype === 'storefront-row' ? { role } : {}) };
        const owner = tileAt(site.lot.x, site.lot.z);
        const facades = site.facade ? kitSite({ ...site, glass: [] }).boxes : null;
        site.boxes.forEach((box, i) => owner.structures.push(structureOf(box, box.solid !== false, box.hidden === true, facades ? facades[i] : undefined)));
        for (const detail of site.details) if (detail.solid) owner.structures.push(structureOf(detail, true, true));
        for (const pane of site.glass) owner.structures.push(structureOf({ ...pane, size: [pane.size[0], pane.size[1], Math.max(pane.size[2], 0.08)] }, true, true));
        sites.push(site);
      }
    }
  }

  // R7-6: the slot requests, resolved against what was built. B9 sites claim a placed site, LOT_PLAN entries a business slot, and
  // the economy's shops find their counters by unit id (`city.economy.locations`).
  const requests = resolveRequests(sites, plaza);
  const economy = buildings && plaza.locations ? economyOf(plaza, tileAt, requests, sites) : null;

  // Arterial medians: a raised island between the two carriageways, cut back at every junction by the stand-off.
  const medians = network.links.filter(l => l.class === 'arterial').flatMap(link => {
    const [a, b] = [link.line[0], link.line.at(-1)], half = STREETS.arterial.strips.find(s => s.kind === 'median').width / 2;
    const alongX = a[1] === b[1];
    const d0 = link.standStart + 3, d1 = link.length - link.standEnd - 3;
    if (d1 - d0 < 6) return [];
    const sign = Math.sign(alongX ? b[0] - a[0] : b[1] - a[1]);
    const p = d => (alongX ? [a[0] + sign * d, a[1]] : [a[0], a[1] + sign * d]);
    const [s, e] = [p(d0), p(d1)];
    return [alongX ? [Math.min(s[0], e[0]), a[1] - half, Math.max(s[0], e[0]), a[1] + half] : [a[0] - half, Math.min(s[1], e[1]), a[0] + half, Math.max(s[1], e[1])]];
  });
  const medianBlocks = new Map();
  for (const rect of medians) {
    const owner = tileAt((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2);
    if (!medianBlocks.has(owner)) {
      const record = { x: (rect[0] + rect[2]) / 2, z: (rect[1] + rect[3]) / 2, row: -1, column: -1, district: 'downtown', real: true, id: `median.${owner.id}`,
        buildings: [], trees: [], props: [], islandPieces: [], extent: rect };
      owner.blocks.push(record);
      medianBlocks.set(owner, record);
    }
    medianBlocks.get(owner).islandPieces.push(rect);
  }

  // Paint: lane lines and crosswalks for every link, in a road block of the tile that holds them.
  const paint = new Map();
  for (const link of network.links) {
    const info = analyseSection(link.class);
    const marks = [];
    linkMarkings(link, info, marks);
    crosswalks(link, info, marks);
    for (const mark of marks) {
      const owner = tileAt(mark.x, mark.z);
      if (!paint.has(owner)) {
        const record = { x: owner.minX, z: owner.minZ, row: -2, column: -2, district: 'downtown', real: true, id: `paint.${owner.id}`,
          buildings: [], trees: [], props: [], islandPieces: [], extent: [owner.minX, owner.minZ, owner.minX + 1, owner.minZ + 1] };
        owner.blocks.push(record);
        paint.set(owner, record);
      }
      paint.get(owner).props.push(mark);
    }
  }

  // ---- R7-7b: the world on top of the streets (edge slabs, street trees, stations, water, zones). Off for `world: false`.
  const tileRecord = (owner, kind, extent, extra = {}) => {
    const key = `${kind}.${owner.id}`;
    let record = owner.blocks.find(b => b.id === key);
    if (!record) {
      record = { x: (extent[0] + extent[2]) / 2, z: (extent[1] + extent[3]) / 2, row: -3, column: -3, district: 'downtown', real: true, id: key,
        buildings: [], trees: [], props: [], islandPieces: [], extent: [...extent], ...extra };
      owner.blocks.push(record);
      blocks.push(record);
    } else {
      record.extent = [Math.min(record.extent[0], extent[0]), Math.min(record.extent[1], extent[1]), Math.max(record.extent[2], extent[2]), Math.max(record.extent[3], extent[3])];
    }
    return record;
  };
  /** A long rectangle as pieces of at most `max` metres, so each lands in the tile that holds it. */
  const pieces = (rect, max = 64) => {
    const [x0, z0, x1, z1] = rect, alongX = x1 - x0 >= z1 - z0, len = alongX ? x1 - x0 : z1 - z0, n = Math.max(1, Math.ceil(len / max));
    return Array.from({ length: n }, (_, i) => alongX ? [x0 + len * i / n, z0, x0 + len * (i + 1) / n, z1] : [x0, z0 + len * i / n, x1, z0 + len * (i + 1) / n]);
  };
  const slabRects = blocks.flatMap(b => b.islandPieces ?? []);
  // T1 transit (R7-7a): bus routes and stops generated from the lane graph (here, before the street furniture and trees keep out of
  // the shelters).
  const transitData = realTransitData(laneGraph, network.links);
  if (world) {
    const edgePieces = edgeSlabs({ streets, slabs: blocks.map(b => b.extent), roads: roadSurfaces, alleys: alleys.map(a => a.rect) });
    for (const rect of edgePieces.flatMap(r => pieces(r))) {
      const owner = tileAt((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2);
      tileRecord(owner, 'edge', rect).islandPieces.push(rect);
      slabRects.push(rect);
    }
    // Station aprons: paving over the block's slab in front of and behind the building.
    for (const st of stations) {
      const owner = tileAt(st.x, st.z), [x0, z0, x1, z1] = st.apron;
      owner.blocks.find(b => b.id === st.block).props.push({ x: (x0 + x1) / 2, y: CURB + 0.006, z: (z0 + z1) / 2, width: x1 - x0, height: 0.01, depth: z1 - z0, color: '#5d6063' });
    }
    // Street trees and verges, at real spacing, only on slab and clear of lamps, furniture and the sites' low boxes.
    const slabIndex = new Map();
    const cell = 64;
    slabRects.forEach(r => { for (let i = Math.floor(r[0] / cell); i <= Math.floor(r[2] / cell); i++) for (let j = Math.floor(r[1] / cell); j <= Math.floor(r[3] / cell); j++) {
      const k = `${i},${j}`; (slabIndex.get(k) ?? slabIndex.set(k, []).get(k)).push(r); } });
    const onSlab = (x, z) => (slabIndex.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`) ?? []).some(r => x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3]);
    const props = realStreetProps({ network, transitData }).props;
    const keepout = siteKeepouts(sites), sheltered = insideRects(shelterFootprints(transitData, { pad: 0.6 }));
    const { trees, verges, pits } = streetTrees({ network, props, blocked: (x, z) => keepout(x, z) || sheltered(x, z), onSlab, seed });
    for (const tree of trees) tileRecord(tileAt(tree.x, tree.z), 'street', [tree.x - 2, tree.z - 2, tree.x + 2, tree.z + 2]).trees.push(tree);
    for (const rect of verges.flatMap(r => pieces(r, 48))) {
      const owner = tileAt((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2);
      tileRecord(owner, 'street', rect).props.push({ x: (rect[0] + rect[2]) / 2, y: CURB + 0.004, z: (rect[1] + rect[3]) / 2, width: rect[2] - rect[0], height: 0.01, depth: rect[3] - rect[1], color: VERGE });
    }
    for (const rect of pits) tileRecord(tileAt(rect[0], rect[1]), 'street', rect).props.push({ x: (rect[0] + rect[2]) / 2, y: CURB + 0.008, z: (rect[1] + rect[3]) / 2, width: rect[2] - rect[0], height: 0.01, depth: rect[3] - rect[1], color: TREE_PIT });
  }

  // Spawns. Walkers start on the sidewalk strips; cars on the lane network; the player on a downtown sidewalk.
  const sidewalkSpawns = [];
  for (const walk of network.sidewalks) {
    const pts = walk.points;
    for (let i = 1; i < pts.length; i++) {
      const [p, q] = [pts[i - 1], pts[i]], l = Math.hypot(q[0] - p[0], q[1] - p[1]);
      for (let d = 25; d < l - 25; d += 70) {
        const t = d / l;
        sidewalkSpawns.push({ position: [p[0] + (q[0] - p[0]) * t, CURB, p[1] + (q[1] - p[1]) * t], yaw: Math.atan2(q[0] - p[0], q[1] - p[1]) });
      }
    }
  }
  const downtownWalk = network.sidewalks.find(w => w.class === 'downtown' && w.side === 'right' && w.points.length >= 2
    && Math.hypot(w.points[0][0] - w.points.at(-1)[0], w.points[0][1] - w.points.at(-1)[1]) > 100 && w.points[0][0] > 150 && w.points[0][1] > 150);
  const mid = downtownWalk ? downtownWalk.points[0].map((v, i) => (v + downtownWalk.points.at(-1)[i]) / 2) : [150, 150];
  const player = { position: [mid[0], CURB, mid[1]], yaw: 0 };
  const pick = id => sidewalkSpawns.find(s => (id === 'downtown' ? s.position[0] > 0 && s.position[2] > 0 : id === 'suburb' ? s.position[0] > 0 && s.position[2] < 0
    : id === 'midrise' ? s.position[0] < 0 && s.position[2] > 0 : s.position[0] < 0 && s.position[2] < 0));
  const hospitals = ['downtown', 'midrise', 'corridor', 'suburb'].map(pick).filter(Boolean).map((s, i) => ({ ...s, id: `hospital-${i + 1}` }));

  // T1 transit (R7-7a): the stop furniture on the pavements (transitData, the bus routes and stops, is generated further up).
  for (const item of transitStructures(transitData, { curb: CURB })) tileAt(item.x, item.z).structures.push(item);

  let edge = Math.ceil(Math.max(...[reachX, reachZ].flat().map(Math.abs)) + 2);
  const tileList = [...tiles.values()].filter(t => t.blocks.length || t.structures.length);
  const city = {
    seed, real: true, expanded: true, profile: 'real',
    // The legacy fields other systems destructure. The pitch and road width mean nothing here; the real numbers live in
    // `kerbToKerb`, `insets` and the lane graph.
    grid: { blocks: 0, pitch: 0, roadWidth: 0, sidewalk: 0, curb: CURB, chunkSize: 1, tile: REAL_TILE },
    coordinates: [], roadCoordinates: { x: [], z: [] }, roadBounds: { minX: reachX[0], maxX: reachX[1], minZ: reachZ[0], maxZ: reachZ[1] },
    cityEdge: edge, streetEdge: edge,
    tiles: tileList, chunks: tileList, blocks, districtBlocks: [], landmarks: [], rampEnds: [], parkPaths: [],
    laneGraph, spawns: { player, sidewalks: sidewalkSpawns, vehicles: network.spawns, hospitals },
    districtVehicleSpawns: [],
    streets, districts: districts.map(({ layout, ...d }) => ({ ...d, stats: layout.stats })), network, parkingRuns: network.parking,
    sites, buildingSites: sites, roadSurfaces, transitData,
    requests, economy, plaza: plaza.locations ? plaza : null,
    ...(economy ? { replacedKiosks: economy.replaced, plazaUnits: { units: economy.atmUnits, replaced: economy.replaced } } : {}),
    businessLots: buildings ? { lots: [], slots: registrableSlots(sites), requests: requests.businesses } : null,
    bounds: { minX: reachX[0], maxX: reachX[1], minZ: reachZ[0], maxZ: reachZ[1] },
  };
  if (world) {
    Object.assign(city, { policeStations: stations, alleys, alleySurfaces: alleys.map(a => a.rect) });
    // Wanted ranges and the dispatch windows were tuned for 48 m blocks; a real block is ~200 m, so they stretch with it.
    city.policeScale = 2.2;
    city.dispatch = { min: 40, max: 190, ideal: 96, roadblock: 118, response: { near: 24, far: 170 } };
  }
  if (world && water) {
    city.water = realWaterLayout(city);
    city.cityEdge = city.streetEdge = Math.max(edge, Math.ceil(waterEdge(city)));
    const addStructure = item => {
      const [wx, wz] = [item.width, item.depth];
      for (const part of pieces([item.x - wx / 2, item.z - wz / 2, item.x + wx / 2, item.z + wz / 2], 64)) {
        const owner = tileAt((part[0] + part[2]) / 2, (part[1] + part[3]) / 2);
        const piece = { ...item, x: (part[0] + part[2]) / 2, z: (part[1] + part[3]) / 2, width: part[2] - part[0], depth: part[3] - part[1] };
        if (!tiles.has(owner.id)) tiles.set(owner.id, owner);
        owner.structures.push({ yaw: 0, pitch: 0, solid: false, hidden: false, b9: true, ...piece });
      }
    };
    for (const item of city.water.structures) addStructure(item);
    city.tiles = city.chunks = [...tiles.values()].filter(t => t.blocks.length || t.structures.length);
    city.spawns.sidewalks = city.spawns.sidewalks.filter(({ position: [x, , z] }) => !city.water.inHole(x, z, 0.6));
  }
  if (world) {
    const quay = city.water ? city.water.quay : undefined;
    city.zones = realZones({ districts: city.districts, lake: city.water?.lake, quay, edge: city.cityEdge, alleys });
  }
  if (buildings) city.anchors = buildAnchors(city);   // R7-8: the named points the smokes and the city loop use, the same names as the legacy world
  return city;
}

/** Counts for the evidence and the tests. */
export function realCityStats(city) {
  const structures = city.tiles.reduce((n, t) => n + t.structures.length, 0);
  const solid = city.tiles.reduce((n, t) => n + t.structures.filter(s => s.solid).length, 0);
  const byArchetype = {};
  for (const site of city.sites) byArchetype[site.site.archetype] = (byArchetype[site.site.archetype] ?? 0) + 1;
  const area = ((city.bounds.maxX - city.bounds.minX) * (city.bounds.maxZ - city.bounds.minZ)) / 1e6;
  return { tiles: city.tiles.length, blocks: city.blocks.filter(b => b.face).length, sites: city.sites.length, byArchetype, structures, solid,
    junctions: city.network.stats.junctions, lanes: city.network.stats.lanes, connectors: city.network.stats.connectors, areaKm2: Math.round(area * 100) / 100,
    extent: [city.bounds.maxX - city.bounds.minX, city.bounds.maxZ - city.bounds.minZ] };
}
