// C15: where the city's water is. Pure: the expanded city plan in, everything the water needs out.
//
//   bodies / shelter   definitions for the GameSystems water world (vendor/extensions/water)
//   holes              rectangles cut out of the ground slab, the road plane and the block islands
//   beds               the bottom under each body: a render rectangle (bed geometry) and its collider
//   structures         tile structures the city already draws and collides with: quay and canal walls (draw only),
//                      bridges, the harbour mole, the lido's deck and loungers, the fen's reeds, the wall ladders
//   ladders            where a swimmer climbs out of the harbour, the canal and off the mole: { x, z, nx, nz, top }, the
//                      foot of the ladder on the wall face, the face's normal (towards the water) and the wall's top
//
// The world it describes: the docks' outer road edge is a harbour quay (sea level -2, 7 m of water); a mole separates the
// harbour from a sandy beach to the south; the open sea runs east to the horizon past two headlands. A canal leaves the
// harbour west through the docks, under two road bridges. Mallowmere Park has a pond, a lido pool and a reed fen.
// expanded.js applies it (applyWater); physics.js, city/view.js and water/index.js read `city.water`.
import { bakeGrid, createBed, createShape } from '../../vendor/extensions/water/bathymetry.js';

export const SEA_LEVEL = -2;
export const HARBOUR_BED = -9;          // dredged harbour: 7 m of water at the quay
export const BEACH_SLOPE = 0.05;        // sand falls 1 m in 20 m from the quay line (waterline 40 m out)
export const DROP_SLOPE = 0.2;          // past waist-deep water the sand drops away (a step beach): deep enough to dive
export const DROP_DEPTH = 0.6;
export const SHELF_SLOPE = 21 / 756;    // the open-sea floor: -9 at the headlands to -30 at the horizon
const CANAL_DEPTH = 3;
const FAR = 1100, WIDE = 516;    // the drawn sea reaches the horizon; the physics border stays at the city edge
export const STONE = '#77746b', COPING = '#a29d90', DECK = '#3c434a', PARAPET = '#9d998e';
export const WET_STONE = '#4f4d45';     // the band the tide and the waves keep wet on a wall
export const LAWN = '#718658';          // park lawn (districts.js): a park bed's bank above the water
export const LADDER = '#c8a43a';        // wall ladders: galvanised steel painted yellow, so a swimmer can find one
export const LADDER_STEP = 30;          // m between ladders along a wall, on a grid anchored at 40 (one at Brindle Quay, z = 40)

export const rect = (x0, z0, x1, z1) => ({ min: [x0, z0], max: [x1, z1] });
// A custom bed whose function is not enumerable: the layout stays plain data, so two cities from one seed are deep-equal.
export const customBed = height => Object.defineProperty({ type: 'custom' }, 'height', { value: height });

/** Rectangle [x0, z0, x1, z1] minus holes ({ min, max }), as non-overlapping rectangles. */
export function subtractRects(area, holes) {
  let pieces = [area];
  for (const { min: [hx0, hz0], max: [hx1, hz1] } of holes) {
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
  return pieces.filter(([x0, z0, x1, z1]) => x1 - x0 > 1e-3 && z1 - z0 > 1e-3);
}

/** Small deterministic value noise (the fen floor). */
export function valueNoise(seed) {
  const hash = (i, j) => {
    let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 2246822519);
    h = Math.imul(h ^ h >>> 13, 1274126177);
    return ((h ^ h >>> 16) >>> 0) / 4294967296;
  };
  return (x, z) => {
    const i = Math.floor(x), j = Math.floor(z), fx = x - i, fz = z - j;
    const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
    const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
    return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
  };
}

/** A box structure from world extents. */
export function slab([x0, y0, z0], [x1, y1, z1], color, extra = {}) {
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2, width: x1 - x0, height: y1 - y0, depth: z1 - z0, color, ...extra };
}

export function waterLayout(city) {
  if (!city.expanded || !city.highway || !city.roadBounds) return null;
  const { pitch, curb, roadWidth, sidewalk, blocks: n } = city.grid;
  const origin = city.coordinates[0];
  const center = (column, row) => [origin + (column + 0.5) * pitch, origin + (row + 0.5) * pitch];
  const island = pitch - roadWidth;
  const quay = city.roadBounds.maxX;           // the docks' outer road edge
  const north = city.roadBounds.maxZ;          // the north headland starts where the street grid ends
  const edge = city.cityEdge;                  // headlands' seaward face
  const border = edge + 0.5;                   // physics border walls (generate.js cityCollisionLayout)
  const moleZ = -150, moleX1 = edge - 14;

  // ---- The bay: harbour (north of the mole), beach (south), open sea (east). One body, so the surface is continuous;
  // shelter zones calm the harbour and the canal.
  const dropX = quay + (-SEA_LEVEL + DROP_DEPTH) / BEACH_SLOPE;   // where the water is DROP_DEPTH deep
  const beach = x => Math.min(-BEACH_SLOPE * (x - quay), SEA_LEVEL - DROP_DEPTH - DROP_SLOPE * (x - dropX));
  const shelf = x => HARBOUR_BED - SHELF_SLOPE * (x - edge);
  const inHarbour = (x, z) => x <= edge && z >= moleZ && z <= north;
  // The beach shelves out into the sea south of the mole only. In front of the harbour mouth and the headlands the
  // open sea keeps its shelf (with the sea 2 m down, the beach profile would put a 0.4 m sand bar just past the
  // headlands, which read as a bright stripe across the water from the quays); it fades out over 30 m north of the mole.
  const beachShare = z => { const t = Math.min(1, Math.max(0, (z - moleZ) / 30)); return 1 - t * t * (3 - 2 * t); };
  const bayBed = (x, z) => {
    if (inHarbour(x, z)) return HARBOUR_BED;
    const open = shelf(x), sand = Math.max(beach(x), open);
    return x <= edge ? sand : open + (sand - open) * beachShare(z);
  };
  const bayPoints = [[quay, -edge], [edge, -edge], [edge, -WIDE], [FAR, -WIDE], [FAR, WIDE], [edge, WIDE], [edge, north], [quay, north]];
  const bayShape = createShape({ type: 'polygon', points: bayPoints });

  // ---- The canal: from the harbour west into the docks' south row, under the x = 192 and x = 240 roads.
  const [canalBlockX, canalBlockZ] = center(n, n);
  const canal = rect(canalBlockX - island / 2 + 3, canalBlockZ - 4, quay, canalBlockZ + 6);

  // ---- Park water.
  const [pondX, pondZ] = center(Math.floor(n / 2), n);
  // The water sits a quarter metre under the lawn, so the bank rises clear of it on the bowl's smooth slope (with the
  // water 8 cm under, the wet band ran into the bowl's kink at the rim and traced the grid as a saw-tooth).
  const pondLevel = curb - 0.25;
  const pondShape = { type: 'ellipse', center: [pondX, pondZ], radius: [11.25, 8.2] };
  const pondHole = rect(pondX - 12, pondZ - 9, pondX + 12, pondZ + 9);
  const pondGrid = bakeGrid(createBed({ type: 'bowl', depth: 1.6, edge: pondLevel - curb }, createShape(pondShape), pondLevel),
    pondHole.min, 0.5, 49, 37);

  const [lidoX, lidoZ] = center(1, n + 1);
  const lidoLevel = 0;
  const lido = rect(lidoX - 10, lidoZ - 4.5, lidoX + 10, lidoZ + 4.5);
  const lidoBed = { origin: [lido.min[0], lidoZ], height: lidoLevel - 1.2, slope: [-0.05, 0] };

  const [fenX, fenZ] = center(-2, n + 1);
  const fenLevel = 0.05;
  const fenHalf = 14, fenRound = 7;
  const fen = rect(fenX - fenHalf, fenZ - fenHalf, fenX + fenHalf, fenZ + fenHalf);
  const fenCell = 1.4, fenCols = 21;
  const noise = valueNoise((city.seed ?? 1704) ^ 0x5f3e);
  const fenGrid = [];
  for (let r = 0; r < fenCols; r++) {
    const row = [];
    for (let c = 0; c < fenCols; c++) {
      const x = fen.min[0] + c * fenCell, z = fen.min[1] + r * fenCell;
      // Distance in from a rounded outline, over a bank whose width wanders (2.5-6.5 m): the waterline is irregular and
      // the cut-out's straight edges and corners stay dry lawn.
      const qx = Math.abs(x - fenX) - (fenHalf - fenRound), qz = Math.abs(z - fenZ) - (fenHalf - fenRound);
      const toEdge = fenRound - Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) - Math.min(Math.max(qx, qz), 0);
      const rim = Math.min(1, Math.max(0, toEdge) / (2.5 + 4 * noise(x / 5.5 - 20, z / 5.5 + 20)));
      const lump = noise(x / 4.2, z / 4.2), fine = noise(x / 1.6 + 40, z / 1.6 - 40);
      // 0.15-0.7 m of water, with a few hummocks just breaking the surface (reeds stand on them)
      let y = fenLevel - (0.15 + 0.55 * lump) + 0.16 * fine;
      if (lump < 0.16) y = fenLevel + 0.06 + 0.1 * fine;
      row.push(curb + (y - curb) * rim * rim * (3 - 2 * rim));
    }
    fenGrid.push(row);
  }

  const bodies = [
    { id: 'bay', kind: 'sea', style: 'sea', level: SEA_LEVEL, shape: { type: 'polygon', points: bayPoints },
      bed: customBed(bayBed), exposure: 1, shoreDepth: 3, shoreFloor: 0.22, tags: ['harbour', 'beach', 'sea'] },
    { id: 'canal', kind: 'river', style: 'canal', level: SEA_LEVEL, priority: 1, exposure: 1,
      shape: { type: 'rect', ...canal }, bed: { type: 'flat', depth: CANAL_DEPTH },
      flow: { velocity: [0.35, 0], profile: 'channel' } },
    { id: 'pond', kind: 'lake', style: 'pond', level: pondLevel, shape: pondShape,
      bed: { type: 'grid', origin: pondHole.min, cell: 0.5, heights: pondGrid }, shoreDepth: 0.6 },
    { id: 'lido', kind: 'pool', style: 'pool', level: lidoLevel, shape: { type: 'rect', ...lido }, bed: { type: 'plane', ...lidoBed } },
    { id: 'fen', kind: 'lake', style: 'swamp', level: fenLevel, exposure: 0.04, shoreDepth: 0.4, shape: { type: 'rect', ...fen },
      bed: { type: 'grid', origin: fen.min, cell: fenCell, heights: fenGrid } },
  ];
  const shelter = [
    // the harbour behind the mole and between the headlands: calm at the quays, open sea at the mouth
    // and murky (greener and cloudier than the sea outside)
    { shape: { type: 'rect', min: [quay - 50, moleZ - 20], max: [edge - 14, north + 40] }, factor: 0.22, feather: 40, murk: 0.85 },
    // the beach south of the mole: open to the waves, but a city beach's water is cloudy, not a clear turquoise lagoon
    // over pale sand (which read as a bright cyan patch beside the murky harbour, cut along the mole line)
    { shape: { type: 'rect', min: [quay - 50, -edge - 60], max: [edge + 40, moleZ] }, factor: 1, feather: 30, murk: 0.75 },
    // the canal is nearly still
    { shape: { type: 'rect', min: [canal.min[0] - 14, canal.min[1] - 14], max: [quay + 12, canal.max[1] + 14] }, factor: 0.12, feather: 10 },
  ];

  const holes = [
    { id: 'bay', min: [quay, -edge], max: [WIDE * 2, north] },
    { id: 'sea', min: [edge, -WIDE * 2], max: [WIDE * 2, WIDE * 2] },
    { id: 'canal', ...canal },
    { id: 'pond', ...pondHole },
    { id: 'lido', ...lido },
    { id: 'fen', ...fen },
  ];

  const tilt = (x0, x1, z0, z1, top, slope, thickness = 2) => {
    // a box whose top face is the plane y = top(x) along x (one slope), for beach and pool floors
    const angle = Math.atan(slope), cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const s = Math.sin(angle), c = Math.cos(angle);
    return { center: [cx + s * thickness / 2, top(cx) - c * thickness / 2, cz], size: [(x1 - x0) / c + 0.2, thickness, z1 - z0],
      orientation: [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)] };
  };
  const deepX = dropX + (SEA_LEVEL - DROP_DEPTH - HARBOUR_BED) / DROP_SLOPE;   // the drop-off meets the harbour depth
  const box = (x0, y0, z0, x1, y1, z1) => ({ center: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2], size: [x1 - x0, y1 - y0, z1 - z0] });
  const beds = [
    { body: 'bay', min: [quay, -edge], max: [edge, north], step: 4, color: ['#b9a57f', '#5f5d52'], split: moleZ,
      colliders: [box(quay, HARBOUR_BED - 3, moleZ, border, HARBOUR_BED, north),
        tilt(quay, dropX, -border, moleZ, beach, -BEACH_SLOPE, 12),
        tilt(dropX, deepX, -border, moleZ, beach, -DROP_SLOPE, 12),
        box(deepX, HARBOUR_BED - 3, -border, border, HARBOUR_BED, moleZ)], surface: 'sand' },
    { body: 'bay', min: [edge, -WIDE], max: [FAR, WIDE], step: 12, color: '#8c8770' },
    { body: 'canal', min: canal.min, max: canal.max, step: 6, color: '#5d5a4e',
      colliders: [box(canal.min[0], -12, canal.min[1], canal.max[0], SEA_LEVEL - CANAL_DEPTH, canal.max[1])],
      surface: 'concrete' },
    { body: 'pond', min: pondHole.min, max: pondHole.max, step: 0.5, color: '#6c7452', bank: LAWN,
      colliders: [{ heightfield: pondGrid, origin: pondHole.min, cell: 0.5 }], surface: 'grass' },
    { body: 'lido', min: lido.min, max: lido.max, step: 2, color: '#9fd3d6',
      colliders: [tilt(lido.min[0], lido.max[0], lido.min[1], lido.max[1], x => lidoBed.height + lidoBed.slope[0] * (x - lidoBed.origin[0]), -0.05, 0.6)],
      surface: 'tile' },
    { body: 'fen', min: fen.min, max: fen.max, step: fenCell, color: '#4f5034', bank: LAWN,
      colliders: [{ heightfield: fenGrid, origin: fen.min, cell: fenCell }], surface: 'mud' },
  ];

  // ---- Tile structures (drawn by the city tiles; `solid` ones also collide).
  const structures = [];
  const put = item => structures.push(item);
  // Quay faces (the ground slab is the collider; these only draw the stone).
  put(slab([quay - 0.45, HARBOUR_BED - 0.6, moleZ], [quay, -0.012, canal.min[1]], STONE));
  put(slab([quay - 0.45, HARBOUR_BED - 0.6, canal.max[1]], [quay, -0.012, north], STONE));
  put(slab([quay - 0.45, HARBOUR_BED - 0.6, canal.min[1]], [quay, SEA_LEVEL - CANAL_DEPTH, canal.max[1]], STONE));
  put(slab([quay, HARBOUR_BED - 0.6, north], [edge, -0.05, north + 0.45], STONE));
  put(slab([edge - 0.45, HARBOUR_BED - 0.6, north], [edge, -0.05, WIDE], STONE));
  put(slab([quay, -5.2, -edge - 0.45], [edge, -0.05, -edge], STONE));
  put(slab([edge - 0.45, -5.2, -WIDE], [edge, -0.05, -edge], STONE));
  // The mole: a stone breakwater from the quay most of the way across, with a light at its head.
  put(slab([quay, HARBOUR_BED - 0.5, moleZ - 3], [moleX1, 0.5, moleZ + 3], '#8b877b', { solid: true }));
  put(slab([quay, 0.5, moleZ - 3], [moleX1, 0.62, moleZ + 3], COPING));
  put(slab([moleX1 - 2.2, 0.62, moleZ - 1.1], [moleX1 - 0.2, 4.2, moleZ + 1.1], '#d8d2c2', { solid: true }));
  put(slab([moleX1 - 2.4, 4.2, moleZ - 1.3], [moleX1, 4.9, moleZ + 1.3], '#b9543f'));
  // Canal walls, the west end, and two road bridges.
  const [cx0, cz0] = canal.min, [cx1, cz1] = canal.max, canalBed = SEA_LEVEL - CANAL_DEPTH;
  put(slab([cx0, canalBed - 0.3, cz0 - 0.4], [cx1, -0.012, cz0], STONE));
  put(slab([cx0, canalBed - 0.3, cz1], [cx1, -0.012, cz1 + 0.4], STONE));
  put(slab([cx0 - 0.4, canalBed - 0.3, cz0 - 0.4], [cx0, -0.012, cz1 + 0.4], STONE));
  // Wet bands where the walls meet the water (2 cm proud of each face, from under the surface to the splash line), and
  // the same faces as obstacles: the water draws a foam lip along them.
  const wetLow = SEA_LEVEL - 0.6, wetHigh = SEA_LEVEL + 0.5, beachWater = quay + (-SEA_LEVEL - 0.5) / BEACH_SLOPE;
  const faces = [
    // [a, b, the face's outward normal]: quays (either side of the canal mouth), headlands, the canal's walls and end
    [[quay, moleZ + 3], [quay, canal.min[1]], [1, 0]], [[quay, canal.max[1]], [quay, north], [1, 0]],
    [[quay, north], [edge, north], [0, -1]], [[edge, north], [edge, WIDE], [1, 0]],
    [[beachWater, -edge], [edge, -edge], [0, 1]], [[edge, -WIDE], [edge, -edge], [1, 0]],
    [[cx0, cz0], [cx1, cz0], [0, 1]], [[cx0, cz1], [cx1, cz1], [0, -1]], [[cx0, cz0], [cx0, cz1], [1, 0]],
    // the mole's two long sides and its head
    [[quay, moleZ - 3], [moleX1, moleZ - 3], [0, -1]], [[quay, moleZ + 3], [moleX1, moleZ + 3], [0, 1]],
    [[moleX1, moleZ - 3], [moleX1, moleZ + 3], [1, 0]],
  ];
  const obstacles = [];
  for (const [[ax, az], [bx, bz], [nx, nz]] of faces) {
    const x0 = Math.min(ax, bx, ax + nx * 0.02), x1 = Math.max(ax, bx, ax + nx * 0.02);
    const z0 = Math.min(az, bz, az + nz * 0.02), z1 = Math.max(az, bz, az + nz * 0.02);
    put(slab([x0, wetLow, z0], [x1, wetHigh, z1], WET_STONE));
    obstacles.push({ type: 'segment', a: [ax, az], b: [bx, bz] });
  }
  const half = roadWidth / 2;
  const roads = city.roadCoordinates.x.filter(x => x - half < cx1 && x + half > cx0);
  for (const x of roads) {
    const west = x - half - sidewalk, east = Math.min(quay, x + half + sidewalk);
    const outer = x + half + sidewalk > quay; // the edge road has a verge, not a pavement, on its sea side
    // a thin deck (0.45 m) on beams, so from the canal the span shows a gap of daylight over the water
    put(slab([x - half, -0.45, cz0], [outer ? quay : x + half, 0, cz1], DECK, { solid: true, surface: true }));
    put(slab([west, -0.45, cz0], [x - half, curb, cz1], '#888d89', { solid: true, surface: true }));
    if (!outer) put(slab([x + half, -0.45, cz0], [east, curb, cz1], '#888d89', { solid: true, surface: true }));
    put(slab([west, curb, cz0], [west + 0.3, curb + 0.9, cz1], PARAPET, { solid: true }));
    put(slab(outer ? [quay - 0.3, 0, cz0] : [east - 0.3, curb, cz0], [outer ? quay : east, (outer ? 0 : curb) + 0.9, cz1], PARAPET, { solid: true }));
    // beams under the deck, so the bridge reads as a span from the water
    for (const z of [cz0 + 0.5, cz1 - 0.5]) put(slab([west, -0.7, z - 0.25], [outer ? quay : east, -0.45, z + 0.25], '#6a6a63'));
  }
  // Ladders down the quay, canal and mole walls (rails rising into a hoop over the edge, rungs every 0.3 m), none under a
  // bridge deck. Where a wall is taller than arm's reach a swimmer climbs out only at one (water/swim-player.js).
  const ladders = [];
  const ladderFaces = [
    // [a, b, the face's outward normal, the wall's top]
    [[quay, moleZ + 3], [quay, canal.min[1]], [1, 0], 0], [[quay, canal.max[1]], [quay, north], [1, 0], 0],
    [[quay, north], [edge, north], [0, -1], 0],
    [[cx0, cz0], [cx1, cz0], [0, 1], curb], [[cx0, cz1], [cx1, cz1], [0, -1], curb],
    [[quay, moleZ - 3], [moleX1, moleZ - 3], [0, -1], 0.62], [[quay, moleZ + 3], [moleX1, moleZ + 3], [0, 1], 0.62],
  ];
  const bridgeClear = half + sidewalk + 1.5;
  for (const [[ax, az], [bx, bz], [nx, nz], top] of ladderFaces) {
    const alongX = nz !== 0, lo = Math.min(alongX ? ax : az, alongX ? bx : bz) + 6, hi = Math.max(alongX ? ax : az, alongX ? bx : bz) - 6;
    for (let p = 40 + Math.ceil((lo - 40) / LADDER_STEP) * LADDER_STEP; p <= hi; p += LADDER_STEP) {
      if (alongX && roads.some(x => Math.abs(p - x) < bridgeClear)) continue;
      const x = alongX ? p : ax, z = alongX ? az : p;
      ladders.push({ x, z, nx, nz, top });
      const tx = -nz, tz = nx;   // along the wall
      const at = (side, out) => [x + tx * side + nx * out, z + tz * side + nz * out];
      const box = ([x0, z0], [x1, z1], y0, y1, t = 0.025) => put(slab(
        [Math.min(x0, x1) - t, y0, Math.min(z0, z1) - t], [Math.max(x0, x1) + t, y1, Math.max(z0, z1) + t], LADDER));
      for (const side of [-0.23, 0.23]) {
        box(at(side, 0.1), at(side, 0.1), SEA_LEVEL - 1.4, top + 0.85);               // rail
        box(at(side, 0.1), at(side, -0.35), top + 0.8, top + 0.85);                   // the hoop over the edge
        box(at(side, -0.35), at(side, -0.35), top, top + 0.85);                       // and down into the coping
      }
      for (let y = SEA_LEVEL - 1.1; y < top - 0.15; y += 0.3) box(at(-0.23, 0.1), at(0.23, 0.1), y - 0.02, y + 0.02, 0.02);
    }
  }
  // The lido: pool walls with coping, a pale deck, loungers and two umbrellas. The walls stand 3 cm into the pool, so
  // their inner faces cover the lawn slab's cut edge (on the same plane they z-fought into a green hatched strip).
  const [lx0, lz0] = lido.min, [lx1, lz1] = lido.max, deepest = lidoBed.height + lidoBed.slope[0] * (lx1 - lx0) - 0.3;
  const lin = 0.03;
  put(slab([lx0 - 0.35, deepest, lz0 - 0.35], [lx1 + 0.35, curb + 0.025, lz0 + lin], '#e9eef0'));
  put(slab([lx0 - 0.35, deepest, lz1 - lin], [lx1 + 0.35, curb + 0.025, lz1 + 0.35], '#e9eef0'));
  put(slab([lx0 - 0.35, deepest, lz0], [lx0 + lin, curb + 0.025, lz1], '#e9eef0'));
  put(slab([lx1 - lin, deepest, lz0], [lx1 + 0.35, curb + 0.025, lz1], '#e9eef0'));
  for (const [x0, z0, x1, z1] of subtractRects([lx0 - 4, lz0 - 4.5, lx1 + 4, lz1 + 4.5], [rect(lx0 - 0.35, lz0 - 0.35, lx1 + 0.35, lz1 + 0.35)])) {
    put(slab([x0, curb, z0], [x1, curb + 0.012, z1], '#d9d3c4'));
  }
  for (let i = 0; i < 6; i++) {
    const x = lx0 + 1.8 + i * 3.3, z = lz1 + 2.6;
    put(slab([x - 0.35, curb + 0.012, z - 0.95], [x + 0.35, curb + 0.34, z + 0.95], '#f1efe8', { solid: true }));
    put(slab([x - 0.33, curb + 0.34, z + 0.45], [x + 0.33, curb + 0.62, z + 0.95], '#3f8fa0'));
  }
  for (const x of [lx0 + 5, lx1 - 5]) {
    put(slab([x - 0.05, curb, lz0 - 2.65], [x + 0.05, curb + 2.3, lz0 - 2.55], '#d6d0c0'));
    put(slab([x - 1.3, curb + 2.3, lz0 - 3.9], [x + 1.3, curb + 2.42, lz0 - 1.3], '#c9603e'));
  }
  // Reeds on the fen's hummocks and margins: deterministic clumps of thin stems (draw only).
  for (let r = 1; r < fenCols - 1; r++) for (let c = 1; c < fenCols - 1; c++) {
    const y = fenGrid[r][c];
    if (y < fenLevel - 0.12 || y > curb + 0.02) continue;
    const x = fen.min[0] + c * fenCell, z = fen.min[1] + r * fenCell;
    const k = noise(x * 3.1 + 7, z * 3.1 - 3);
    if (k < 0.35) continue;
    for (let s = 0; s < 3; s++) {
      const jx = (noise(x * 5 + s, z * 5) - 0.5) * 1.2, jz = (noise(x * 5, z * 5 + s) - 0.5) * 1.2;
      const h = 0.9 + 0.9 * noise(x + s * 13, z - s * 7);
      put({ x: x + jx, y: y + h / 2, z: z + jz, width: 0.07, height: h, depth: 0.07, color: s ? '#7b8a4a' : '#9a9152', yaw: k * 6 });
    }
  }

  const water = {
    seaLevel: SEA_LEVEL, quay, north, edge, border, mole: { z: moleZ, x1: moleX1 },
    bodies, shelter, holes, beds, structures, obstacles, ladders,
    rects: { canal, pond: pondHole, lido, fen },
  };
  const queries = {
    /** Bed height of the body at a point, or null on land (no body): highway supports and props use it. */
    bedAt(x, z) {
      if (bayShape.contains(x, z)) return bayBed(x, z);
      if (x >= canal.min[0] && x <= canal.max[0] && z >= canal.min[1] && z <= canal.max[1]) return SEA_LEVEL - CANAL_DEPTH;
      return null;
    },
    /** True inside any cut-out (with a margin): props, trees and spawns there are dropped. */
    inHole(x, z, margin = 0) {
      for (const { min, max } of holes) {
        if (x > min[0] - margin && x < max[0] + margin && z > min[1] - margin && z < max[1] + margin) return true;
      }
      return false;
    },
    /** A block island's top slab as rectangles around the holes in it. */
    islandPieces(block) {
      const h = island / 2;
      return subtractRects([block.x - h, block.z - h, block.x + h, block.z + h], holes);
    },
  };
  // The queries are not enumerable, so two cities from one seed stay deep-equal (tests compare whole cities).
  for (const [name, value] of Object.entries(queries)) Object.defineProperty(water, name, { value });
  return water;
}

/** Applies the layout to an expanded city: drops what stands in the water, adds the structures, sinks highway supports. */
export function applyWater(city, add) {
  const water = waterLayout(city);
  if (!water) return null;
  city.water = water;
  const overlaps = (p, margin = 0) => {
    const hw = (p.width ?? 0) / 2 + margin, hd = (p.depth ?? 0) / 2 + margin;
    return water.holes.some(({ min, max }) => p.x + hw > min[0] && p.x - hw < max[0] && p.z + hd > min[1] && p.z - hd < max[1]);
  };
  for (const block of [...city.blocks, ...city.districtBlocks]) {
    const pieces = water.islandPieces(block);
    const h = (city.grid.pitch - city.grid.roadWidth) / 2;
    if (pieces.length === 1 && pieces[0][0] === block.x - h && pieces[0][2] === block.x + h &&
        pieces[0][1] === block.z - h && pieces[0][3] === block.z + h) continue;
    block.islandPieces = pieces;
    block.props = (block.props ?? []).filter(p => !overlaps(p, 0.05));
    block.trees = block.trees.filter(t => !water.inHole(t.x, t.z, 1.6));
    block.buildings = block.buildings.filter(b => !overlaps(b, 0.5));
  }
  const fen = water.rects.fen, lido = water.rects.lido;
  const inside = ([x, z], r) => x > r.min[0] - 1 && x < r.max[0] + 1 && z > r.min[1] - 1 && z < r.max[1] + 1;
  city.parkPaths = city.parkPaths.filter(path => !path.some(point => inside(point, fen) || inside(point, lido)));
  {
    // the lido keeps a loop of path around its deck (as the pond does)
    const x = (lido.min[0] + lido.max[0]) / 2, z = (lido.min[1] + lido.max[1]) / 2;
    city.parkPaths.push([[x, z - 16.8], [x - 15.2, z - 12.2], [x - 15.2, z + 12.2], [x, z + 16.8]]);
    city.parkPaths.push([[x, z - 16.8], [x + 15.2, z - 12.2], [x + 15.2, z + 12.2], [x, z + 16.8]]);
  }
  city.spawns.sidewalks = city.spawns.sidewalks.filter(({ position: [x, , z] }) => !water.inHole(x, z, 0.6));
  for (const item of water.structures) add(item);
  // Highway supports that stand in the bay reach down to its bed.
  for (const tile of city.tiles.values?.() ?? city.tiles) {
    for (const item of tile.structures) {
      if (!item.support) continue;
      const bed = water.bedAt(item.x, item.z);
      if (bed === null || bed >= 0) continue;
      const top = item.y + item.height / 2, bottom = bed - 0.4;
      item.y = (top + bottom) / 2;
      item.height = top - bottom;
      // standing in the water: a wet band at the waterline, graded (darker where the water keeps it wet, lighter above,
      // in the concrete's own tone: a dark stone band on a pale pillar read as a black skirt), and a foam ring round it
      if (bed < SEA_LEVEL) {
        const band = (y0, y1, grow, color) => add(slab([item.x - item.width / 2 - grow, y0, item.z - item.depth / 2 - grow],
          [item.x + item.width / 2 + grow, y1, item.z + item.depth / 2 + grow], color));
        band(SEA_LEVEL - 0.6, SEA_LEVEL + 0.3, 0.02, '#77736a');
        band(SEA_LEVEL + 0.3, SEA_LEVEL + 0.6, 0.012, '#8d897f');
        water.obstacles.push({ type: 'circle', center: [item.x, item.z], radius: 0.55 * Math.max(item.width, item.depth) });
      }
    }
  }
  return water;
}
