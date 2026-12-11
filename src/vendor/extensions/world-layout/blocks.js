// Blocks: a district polygon is cut into a street lattice, blocks and lots by a district profile (profiles.js). Pure,
// engine-free and deterministic. Every random choice is keyed by integers, so
//   - the same polygon, profile and seed always give the same layout (byte for byte);
//   - the street lattice depends on the district alone, never on which tile asks for it;
//   - a block's lots depend only on the district seed and the block's lattice index, so a tile generates exactly the
//     blocks whose centre falls inside it and the union over all tiles equals the whole district.
//
// Frame: the lattice is a grid in a rotated frame, u along the blocks' long side and v across them. Streets of class
// `profile.street` run along both axes. A block face is the land inside the right-of-way; lots sit on the face with their
// front edge on the property line of the street they front. Cells that would stick out of the polygon are left out.
import { hashParts } from './hash.js';
import { mulberry32, pointInPolygon, polygonArea } from './geometry.js';
import { DISTRICT_PROFILES } from './profiles.js';
import { rightOfWay, resolveSection } from './streets.js';

const r3 = v => Math.round(v * 1000) / 1000;
const mid = ([lo, hi]) => (lo + hi) / 2;

/** A district profile by name or as given. */
export function resolveProfile(spec) {
  if (typeof spec === 'string') {
    const found = DISTRICT_PROFILES[spec];
    if (!found) throw new RangeError(`unknown district profile '${spec}' (${Object.keys(DISTRICT_PROFILES).join(', ')})`);
    return { id: spec, ...found };
  }
  if (!spec?.block?.short || !spec.block.long || !spec.lot?.frontage || !spec.street) throw new TypeError('a district profile needs street, block.short, block.long and lot.frontage');
  return { id: spec.id ?? 'custom', rows: 1, alley: 0, ...spec };
}

/**
 * The ranges a profile promises, in metres: block faces, lot depth (follows from the block: `(short - alley) / rows`),
 * lot frontage (a corner lot may add `lot.corner.extra`) and the right-of-way of its street.
 */
export function profileRanges(spec) {
  const p = resolveProfile(spec), alley = p.alley ?? 0, rows = p.rows ?? 1, extra = p.lot.corner?.extra ?? 0;
  return {
    short: [...p.block.short], long: [...p.block.long], rows, alley,
    depth: [(p.block.short[0] - alley) / rows, (p.block.short[1] - alley) / rows],
    frontage: [...p.lot.frontage], cornerFrontage: [p.lot.frontage[0] + extra, p.lot.frontage[1] + extra],
    row: rightOfWay(resolveSection(p.street)),
  };
}

// --- helpers ---------------------------------------------------------------------------------------------------------

/** Split `total` into parts with `los[i] <= part <= his[i]` (needs sum(los) <= total <= sum(his)), randomly but exactly. */
function splitBounded(total, los, his, rand) {
  const n = los.length, out = los.slice();
  let rem = total - los.reduce((a, b) => a + b, 0), open = out.map((_, i) => i);
  for (let pass = 0; pass < 16 && rem > 1e-9 && open.length; pass++) {
    const weights = open.map(() => 0.4 + rand());
    const sum = weights.reduce((a, b) => a + b, 0);
    let used = 0;
    open.forEach((i, k) => {
      const give = Math.min(rem * weights[k] / sum, his[i] - out[i]);
      out[i] += give; used += give;
    });
    rem -= used;
    open = open.filter(i => his[i] - out[i] > 1e-9);
  }
  if (rem > 0 && open.length) out[open[open.length - 1]] += Math.min(rem, his[open[open.length - 1]] - out[open[open.length - 1]]);
  // Float residue: make the parts add up exactly by adjusting the last part that has room.
  let residue = total - out.reduce((a, b) => a + b, 0);
  for (let i = n - 1; i >= 0 && Math.abs(residue) > 1e-12; i--) {
    const move = Math.max(los[i] - out[i], Math.min(his[i] - out[i], residue));
    out[i] += move; residue -= move;
  }
  return out;
}

/** Counts n for which n parts fit `[lo, hi]` over `len` (parts at the two ends may be wider by `extraEnds`). */
function feasibleCounts(len, [lo, hi], extraEnds, [cmin, cmax] = [1, Infinity]) {
  const out = [];
  for (let n = Math.max(1, cmin); n <= Math.min(cmax, Math.ceil(len / lo)); n++) {
    const ends = n === 1 ? 1 : 2;
    if (n * lo + ends * extraEnds <= len + 1e-9 && len <= n * hi + ends * extraEnds + 1e-9) out.push(n);
  }
  return out;
}

/** Street centre positions along one axis between `lo` and `hi`: faces in `range`, `row` apart, centred in any slack. */
function axisLattice(lo, hi, range, row, rand) {
  const L = hi - lo, partLo = range[0] + row, partHi = range[1] + row;
  const nMax = Math.floor((L + 1e-9) / partLo);
  if (nMax < 1) return [];
  const nMin = Math.ceil((L - 1e-9) / partHi);
  let n, total;
  if (nMin <= nMax) {
    const target = mid([partLo, partHi]);
    n = nMin;
    for (let k = nMin; k <= nMax; k++) if (Math.abs(L / k - target) < Math.abs(L / n - target)) n = k;
    total = L;
  } else { n = nMax; total = n * partHi; }
  const parts = splitBounded(total, Array(n).fill(partLo), Array(n).fill(partHi), rand);
  const out = [lo + (L - total) / 2];
  for (const p of parts) out.push(out[out.length - 1] + p);
  return out;
}

/** True when the rectangle lies inside the polygon (both in frame coordinates); touching the boundary is fine. */
function rectInPolygon(poly, [u0, v0, u1, v1]) {
  const e = 0.05;
  u0 += e; v0 += e; u1 -= e; v1 -= e;
  for (const [u, v] of [[u0, v0], [u1, v0], [u1, v1], [u0, v1], [(u0 + u1) / 2, v0], [(u0 + u1) / 2, v1], [u0, (v0 + v1) / 2], [u1, (v0 + v1) / 2]]) {
    if (!pointInPolygon(poly, u, v)) return false;
  }
  for (const [u, v] of poly) if (u > u0 && u < u1 && v > v0 && v < v1) return false;
  const rect = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    for (let k = 0; k < 4; k++) if (segmentsCross(a, b, rect[k], rect[(k + 1) % 4])) return false;
  }
  return true;
}

function segmentsCross(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(a, b, c), d2 = o(a, b, d), d3 = o(c, d, a), d4 = o(c, d, b);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}

// --- the layout ------------------------------------------------------------------------------------------------------

/**
 * Seed of a district: `hashParts(worldSeed, sectionId, districtId, stage)`. Use it as `layoutDistrict`'s `seed` so
 * editing one district can never change another (the same rule `tileSeed` follows for tiles).
 */
export function districtSeed(worldSeed, sectionId, districtId, stage = 0) {
  return hashParts(worldSeed, `${sectionId}`, `${districtId}`, stage);
}

/**
 * Cut a district into streets, blocks and lots.
 *
 * `layoutDistrict({ polygon, profile, seed, angle, tile })`
 * - `polygon`: `[[x, z], ...]`; `profile`: a name from `DISTRICT_PROFILES` or a profile object; `seed`: an integer.
 * - `angle`: degrees of the u axis from +x (default 0), or `'auto'` to follow the polygon's longest edge.
 * - `tile`: optional `{ minX, maxX, minZ, maxZ }`. Blocks and lots are made only for blocks whose centre lies in the
 *   half-open tile `[min, max)`, and `streets` lists the streets that touch the tile (whole runs, with stable ids). The
 *   lattice is always worked out for the whole district, so tiles agree.
 *
 * Returns `{ profile, seed, frame, streets, blocks, lots, alleys, stats }`:
 * - `streets`: `{ id, class, axis, line: [[x, z], [x, z]] }`, ready for `buildStreet({ section: class, line })`;
 * - `blocks`: `{ id, i, j, poly, centre, long, short, area, uv, lots, alley? }`;
 * - `lots`: `{ id, block, row, index, poly, centre, width, depth, area, uv, front: { street, edge, facing }, sides,
 *   corner, rear? }`, `front.edge` lying on the property line of street `front.street`, `facing` the unit vector from
 *   the lot to that street and `yaw = atan2(facing.x, facing.z)`; a corner lot has one or two `sides` the same way;
 * - `alleys`: `{ id, block, width, line, poly }` through the middle of a block (midrise);
 * - `stats`: cells, blocks, lots, areas and `streetShare` (ROW area over all land of the kept cells, alleys not counted),
 *   `alleyShare`, `junctionsPerKm2`, `outOfRange` (lots that could not meet their ranges, 0 for the shipped profiles).
 */
export function layoutDistrict({ polygon, profile, seed, angle = 0, tile = null }) {
  if (!Number.isInteger(seed)) throw new TypeError('layoutDistrict: seed must be an integer (use districtSeed or tileSeed)');
  const prof = resolveProfile(profile);
  const section = resolveSection(prof.street);
  const row = rightOfWay(section), half = row / 2;
  const rows = prof.rows ?? 1, alleyW = prof.alley ?? 0;
  const extra = prof.lot.corner?.extra ?? 0;

  let deg = angle;
  if (angle === 'auto') {
    let best = -1;
    deg = 0;
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l > best + 1e-9) { best = l; deg = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI; }
    }
    deg = ((deg % 180) + 180) % 180;
  }
  const rad = deg * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
  const toFrame = ([x, z]) => [x * c + z * s, -x * s + z * c];
  const toWorld = (u, v) => [r3(u * c - v * s), r3(u * s + v * c)];
  const dirWorld = (du, dv) => ({ x: r3(du * c - dv * s), z: r3(du * s + dv * c) });
  const yawOf = f => r3(Math.atan2(f.x, f.z));

  const fp = polygon.map(toFrame);
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const [u, v] of fp) { u0 = Math.min(u0, u); v0 = Math.min(v0, v); u1 = Math.max(u1, u); v1 = Math.max(v1, v); }

  // Lattice: street centre positions on each axis, from streams keyed by the district seed alone.
  const su = axisLattice(u0, u1, prof.block.long, row, mulberry32(hashParts(seed, 'lattice', 0)));
  const sv = axisLattice(v0, v1, prof.block.short, row, mulberry32(hashParts(seed, 'lattice', 1)));
  const nu = Math.max(0, su.length - 1), nv = Math.max(0, sv.length - 1);

  const kept = new Map();                                    // `${i},${j}` -> cell
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      if (rectInPolygon(fp, [su[i], sv[j], su[i + 1], sv[j + 1]])) kept.set(`${i},${j}`, { i, j });
    }
  }

  // Streets: one straight run per stretch of consecutive kept cells along a lattice line.
  const streets = [], streetOf = new Map();
  const run = (axis, line, from, to, uvA, uvB) => {
    const id = `${axis}${line}.${from}`;
    streets.push({ id, class: prof.street, axis, line: [toWorld(...uvA), toWorld(...uvB)] });
    for (let k = from; k <= to; k++) streetOf.set(`${axis}${line}:${k}`, id);
  };
  for (let j = 0; j <= nv; j++) {                           // lines along u at v = sv[j]; cell i sits between them in j
    let start = -1;
    for (let i = 0; i <= nu; i++) {
      const on = i < nu && (kept.has(`${i},${j}`) || kept.has(`${i},${j - 1}`));
      if (on && start < 0) start = i;
      if (!on && start >= 0) { run('u', j, start, i - 1, [su[start], sv[j]], [su[i], sv[j]]); start = -1; }
    }
  }
  for (let i = 0; i <= nu; i++) {                           // lines along v at u = su[i]
    let start = -1;
    for (let j = 0; j <= nv; j++) {
      const on = j < nv && (kept.has(`${i},${j}`) || kept.has(`${i - 1},${j}`));
      if (on && start < 0) start = j;
      if (!on && start >= 0) { run('v', i, start, j - 1, [su[i], sv[start]], [su[i], sv[j]]); start = -1; }
    }
  }

  const inTile = (x, z) => !tile || (x >= tile.minX && x < tile.maxX && z >= tile.minZ && z < tile.maxZ);
  const blocks = [], lots = [], alleys = [];
  const stats = { cells: 0, blocks: 0, lots: 0, blockArea: 0, streetArea: 0, alleyArea: 0, lotArea: 0, corners: 0, outOfRange: 0 };
  const junctions = new Set();
  const owned = [];
  for (const { i, j } of kept.values()) {
    const [cx, cz] = toWorld((su[i] + su[i + 1]) / 2, (sv[j] + sv[j + 1]) / 2);
    if (inTile(cx, cz)) owned.push({ i, j, cx, cz });
  }
  owned.sort((a, b) => a.j - b.j || a.i - b.i);

  for (const { i, j, cx, cz } of owned) {
    const bu0 = su[i] + half, bu1 = su[i + 1] - half, bv0 = sv[j] + half, bv1 = sv[j + 1] - half;
    const blockId = `b${i}_${j}`;
    const faceU = bu1 - bu0, faceV = bv1 - bv0;
    const rand = mulberry32(hashParts(seed, 'block', i, j));
    const block = {
      id: blockId, i, j, centre: [cx, cz], long: r3(faceU), short: r3(faceV), area: r3(faceU * faceV), uv: [r3(bu0), r3(bv0), r3(bu1), r3(bv1)],
      poly: [toWorld(bu0, bv0), toWorld(bu1, bv0), toWorld(bu1, bv1), toWorld(bu0, bv1)], lots: [],
    };
    stats.cells++; stats.blocks++;
    stats.blockArea += faceU * faceV;
    stats.streetArea += (su[i + 1] - su[i]) * (sv[j + 1] - sv[j]) - faceU * faceV;
    for (const key of [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]]) junctions.add(key.join(','));

    // Rows across the block: each fronts the street on its own side; an alley, when there is one, runs between them.
    const depth = (faceV - alleyW) / rows;
    const rowDefs = [];
    if (rows === 2) {
      rowDefs.push({ v: [bv0, bv0 + depth], front: 'low' }, { v: [bv1 - depth, bv1], front: 'high' });
    } else {
      rowDefs.push({ v: [bv0, bv1], front: rand() < 0.5 ? 'low' : 'high' });
    }
    if (alleyW > 0) {
      const av0 = bv0 + depth, av1 = av0 + alleyW;
      const alley = {
        id: `${blockId}.a`, block: blockId, width: alleyW,
        line: [toWorld(bu0, (av0 + av1) / 2), toWorld(bu1, (av0 + av1) / 2)],
        poly: [toWorld(bu0, av0), toWorld(bu1, av0), toWorld(bu1, av1), toWorld(bu0, av1)],
      };
      block.alley = alley.id;
      alleys.push(alley);
      stats.alleyArea += faceU * alleyW;
    }

    rowDefs.forEach((rd, r) => {
      const lineStreet = streetOf.get(`u${rd.front === 'low' ? j : j + 1}:${i}`);
      const [lv0, lv1] = rd.v;
      const frontV = rd.front === 'low' ? lv0 : lv1;
      const facing = rd.front === 'low' ? dirWorld(0, -1) : dirWorld(0, 1);
      // Lot count and widths along the long side. Each row is split independently, corner lots get their extra metres.
      const [flo, fhi] = prof.lot.frontage;
      const counts = feasibleCounts(faceU, [flo, fhi], extra, prof.lot.count);
      const wanted = faceU / (flo + (fhi - flo) * rand());      // the lot count a random target frontage asks for
      let n;
      let outOfRange = false;
      if (counts.length) { n = counts[0]; for (const k of counts) if (Math.abs(k - wanted) < Math.abs(n - wanted)) n = k; }
      else { n = Math.max(prof.lot.count?.[0] ?? 1, Math.min(prof.lot.count?.[1] ?? Infinity, Math.round(faceU / mid([flo, fhi])) || 1)); outOfRange = true; }
      const los = Array.from({ length: n }, (_, k) => flo + (k === 0 || k === n - 1 ? extra : 0));
      const his = Array.from({ length: n }, (_, k) => fhi + (k === 0 || k === n - 1 ? extra : 0));
      if (n === 1) { los[0] = flo + extra; his[0] = fhi + extra; }
      const widths = outOfRange ? Array(n).fill(faceU / n) : splitBounded(faceU, los, his, rand);
      let at = bu0;
      widths.forEach((w, k) => {
        const lu0 = at, lu1 = k === n - 1 ? bu1 : at + w;
        at = lu1;
        const sides = [];
        if (k === 0) sides.push({ street: streetOf.get(`v${i}:${j}`), edge: [toWorld(lu0, lv0), toWorld(lu0, lv1)], facing: dirWorld(-1, 0) });
        if (k === n - 1) sides.push({ street: streetOf.get(`v${i + 1}:${j}`), edge: [toWorld(lu1, lv0), toWorld(lu1, lv1)], facing: dirWorld(1, 0) });
        for (const side of sides) side.yaw = yawOf(side.facing);
        const lot = {
          id: `${blockId}.${r}.${k}`, block: blockId, row: r, index: k,
          poly: [toWorld(lu0, lv0), toWorld(lu1, lv0), toWorld(lu1, lv1), toWorld(lu0, lv1)],
          centre: toWorld((lu0 + lu1) / 2, (lv0 + lv1) / 2), width: r3(lu1 - lu0), depth: r3(lv1 - lv0), area: r3((lu1 - lu0) * (lv1 - lv0)),
          uv: [r3(lu0), r3(lv0), r3(lu1), r3(lv1)],
          front: { street: lineStreet, edge: [toWorld(lu0, frontV), toWorld(lu1, frontV)], facing, yaw: yawOf(facing) },
          sides, corner: sides.length > 0,
        };
        if (alleyW > 0) lot.rear = { alley: block.alley, edge: [toWorld(lu0, rd.front === 'low' ? lv1 : lv0), toWorld(lu1, rd.front === 'low' ? lv1 : lv0)] };
        if (outOfRange) { lot.outOfRange = true; stats.outOfRange++; }
        if (lot.corner) stats.corners++;
        stats.lotArea += lot.area;
        block.lots.push(lot); lots.push(lot);
      });
    });
    blocks.push(block);
  }
  stats.lots = lots.length;
  const land = stats.blockArea + stats.streetArea;
  stats.streetShare = land ? r3(stats.streetArea / land) : 0;
  stats.alleyShare = land ? r3(stats.alleyArea / land) : 0;
  stats.junctionsPerKm2 = stats.cells ? Math.round(1e6 / (land / stats.cells) * 10) / 10 : 0;
  stats.junctions = junctions.size;
  for (const key of ['blockArea', 'streetArea', 'alleyArea', 'lotArea']) stats[key] = r3(stats[key]);

  const frame = { angle: r3(deg), u: [r3(c), r3(s)], v: [r3(-s), r3(c)], origin: [r3(su[0] ?? u0), r3(sv[0] ?? v0)], lattice: { u: su.map(r3), v: sv.map(r3) }, row };
  let outStreets = streets;
  if (tile) {
    outStreets = streets.filter(st => {
      const [a, b] = st.line;
      const x0 = Math.min(a[0], b[0]) - half, x1 = Math.max(a[0], b[0]) + half, z0 = Math.min(a[1], b[1]) - half, z1 = Math.max(a[1], b[1]) + half;
      return x1 >= tile.minX && x0 < tile.maxX && z1 >= tile.minZ && z0 < tile.maxZ;
    });
  }
  return { profile: prof.id, seed, frame, streets: outStreets, blocks, lots, alleys, stats, polygonArea: r3(polygonArea(polygon)) };
}
