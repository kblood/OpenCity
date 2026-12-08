// R7-7b: C15 water for the real-scale core (`?world=real`). Pure: the real city in, the same `city.water` record the legacy
// layout produces out (water/layout.js), so the runtime (water/index.js), the swim controller, the physics ground and the city
// view read it unchanged. The bed, quay-wall, mole and ladder code is the legacy code; what changes is where it stands.
//
//   Brindle Bay   a harbour on the core's east edge. The quay is the arterial's end (x = roadBounds.maxX), a mole divides the
//                 harbour from a beach to its south, and the open sea runs east past two headlands. Depth is W0's authored 4.5 m.
//   Mallowmere    W0's lake, fitted to the strip of ground south of the mid-rise district: a bowl bed with a lawn bank you can
//                 walk into and out of, round a lawn park (paths, benches, trees).
//
// Everything is derived from `roadBounds`, so a change to the frame moves the water with it. The legacy canal, lido and fen are
// not re-placed (W0 has no body for them).
import { bakeGrid, createBed, createShape } from '../../vendor/extensions/water/bathymetry.js';
import {
  BEACH_SLOPE, COPING, DROP_DEPTH, DROP_SLOPE, LADDER, LADDER_STEP, LAWN, SEA_LEVEL, STONE, WET_STONE, customBed, rect, slab,
  subtractRects,
} from './layout.js';
import { W0_BODIES } from './w0-bodies.js';

export const REAL_HARBOUR_BED = SEA_LEVEL - W0_BODIES['brindle-bay'].depth[1];   // W0's deepest authored water: 4.5 m
const SHELF_SLOPE = 14 / 756;          // the open-sea floor drops 14 m between the headlands and the horizon
const HEADLAND = 47;                   // metres from the quay to the seaward face of the headlands (the legacy harbour width)
const FAR_OUT = 800, WIDE_OUT = 222;   // how far the drawn sea reaches past the headlands, and past the city's flanks
const LAKE_CELL = 1;
const LAKE_LEVEL = -0.25;              // a quarter metre under the lawn, so the bank rises clear of the water

/** The city edge the water needs: the headlands' seaward face. */
export const waterEdge = city => city.roadBounds.maxX + HEADLAND;

export function realWaterLayout(city, { groundY = 0 } = {}) {
  const quay = city.roadBounds.maxX, north = city.roadBounds.maxZ;
  const edge = quay + HEADLAND, border = edge + 0.5;
  const moleZ = -150, moleX1 = edge - 14;
  const FAR = edge + FAR_OUT, WIDE = edge + WIDE_OUT;
  const HARBOUR_BED = REAL_HARBOUR_BED;

  // ---- The bay: harbour (between the mole and the north headland), beach (south of the mole), open sea (east).
  const dropX = quay + (-SEA_LEVEL + DROP_DEPTH) / BEACH_SLOPE;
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

  // ---- Mallowmere Lake.
  const { centre: [lakeX, lakeZ], radius: [lakeRx, lakeRz] } = W0_BODIES['mallowmere-lake'].fitted;
  const lakeDepth = W0_BODIES['mallowmere-lake'].depth[1];
  const lakeShape = { type: 'ellipse', center: [lakeX, lakeZ], radius: [lakeRx, lakeRz] };
  const lakeHole = rect(lakeX - lakeRx - 1.5, lakeZ - lakeRz - 1.5, lakeX + lakeRx + 1.5, lakeZ + lakeRz + 1.5);
  const lakeCols = Math.round((lakeHole.max[0] - lakeHole.min[0]) / LAKE_CELL) + 1;
  const lakeRows = Math.round((lakeHole.max[1] - lakeHole.min[1]) / LAKE_CELL) + 1;
  const lakeGrid = bakeGrid(createBed({ type: 'bowl', depth: lakeDepth, edge: LAKE_LEVEL - groundY }, createShape(lakeShape), LAKE_LEVEL),
    lakeHole.min, LAKE_CELL, lakeCols, lakeRows);

  const bodies = [
    { id: 'bay', kind: 'sea', style: 'sea', level: SEA_LEVEL, shape: { type: 'polygon', points: bayPoints },
      bed: customBed(bayBed), exposure: 1, shoreDepth: 3, shoreFloor: 0.22, tags: ['harbour', 'beach', 'sea'] },
    { id: 'lake', kind: 'lake', style: 'pond', level: LAKE_LEVEL, shape: lakeShape,
      bed: { type: 'grid', origin: lakeHole.min, cell: LAKE_CELL, heights: lakeGrid }, shoreDepth: 0.6, exposure: 0.25 },
  ];
  const shelter = [
    { shape: { type: 'rect', min: [quay - 50, moleZ - 20], max: [edge - 14, north + 40] }, factor: 0.22, feather: 40, murk: 0.85 },
    // the beach south of the mole: open to the waves, but a city beach's water is cloudy, not a clear turquoise lagoon
    // over pale sand (which read as a bright cyan patch beside the murky harbour, cut along the mole line)
    { shape: { type: 'rect', min: [quay - 50, -edge - 60], max: [edge + 40, moleZ] }, factor: 1, feather: 30, murk: 0.5 },
  ];
  const holes = [
    { id: 'bay', min: [quay, -edge], max: [WIDE * 2, north] },
    { id: 'sea', min: [edge, -WIDE * 2], max: [WIDE * 2, WIDE * 2] },
    { id: 'lake', ...lakeHole },
  ];

  const tilt = (x0, x1, z0, z1, top, slope, thickness = 2) => {
    const angle = Math.atan(slope), cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const s = Math.sin(angle), c = Math.cos(angle);
    return { center: [cx + s * thickness / 2, top(cx) - c * thickness / 2, cz], size: [(x1 - x0) / c + 0.2, thickness, z1 - z0],
      orientation: [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)] };
  };
  const deepX = dropX + (SEA_LEVEL - DROP_DEPTH - HARBOUR_BED) / DROP_SLOPE;
  const box = (x0, y0, z0, x1, y1, z1) => ({ center: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2], size: [x1 - x0, y1 - y0, z1 - z0] });
  const beds = [
    { body: 'bay', min: [quay, -edge], max: [edge, north], step: 4, color: ['#b9a57f', '#5f5d52'], split: moleZ,
      colliders: [box(quay, HARBOUR_BED - 3, moleZ, border, HARBOUR_BED, north),
        tilt(quay, dropX, -border, moleZ, beach, -BEACH_SLOPE, 12),
        tilt(dropX, deepX, -border, moleZ, beach, -DROP_SLOPE, 12),
        box(deepX, HARBOUR_BED - 3, -border, border, HARBOUR_BED, moleZ)], surface: 'sand' },
    { body: 'bay', min: [edge, -WIDE], max: [FAR, WIDE], step: 12, color: '#8c8770' },
    { body: 'lake', min: lakeHole.min, max: lakeHole.max, step: LAKE_CELL, color: '#6c7452', bank: LAWN,
      colliders: [{ heightfield: lakeGrid, origin: lakeHole.min, cell: LAKE_CELL }], surface: 'grass' },
  ];

  // ---- Structures: quay and headland walls, the mole. (Drawn; the ground slab and the mole's solid box are the colliders.)
  const structures = [];
  const put = item => structures.push(item);
  put(slab([quay - 0.45, HARBOUR_BED - 0.6, moleZ], [quay, -0.012, north], STONE));
  put(slab([quay, HARBOUR_BED - 0.6, north], [edge, -0.05, north + 0.45], STONE));
  put(slab([edge - 0.45, HARBOUR_BED - 0.6, north], [edge, -0.05, WIDE], STONE));
  put(slab([quay, -5.2, -edge - 0.45], [edge, -0.05, -edge], STONE));
  put(slab([edge - 0.45, -5.2, -WIDE], [edge, -0.05, -edge], STONE));
  put(slab([quay, HARBOUR_BED - 0.5, moleZ - 3], [moleX1, 0.5, moleZ + 3], '#8b877b', { solid: true }));
  put(slab([quay, 0.5, moleZ - 3], [moleX1, 0.62, moleZ + 3], COPING));
  put(slab([moleX1 - 2.2, 0.62, moleZ - 1.1], [moleX1 - 0.2, 4.2, moleZ + 1.1], '#d8d2c2', { solid: true }));
  put(slab([moleX1 - 2.4, 4.2, moleZ - 1.3], [moleX1, 4.9, moleZ + 1.3], '#b9543f'));
  // Wet bands where the walls meet the water, and the same faces as obstacles (the water draws a foam lip along them).
  const wetLow = SEA_LEVEL - 0.6, wetHigh = SEA_LEVEL + 0.5, beachWater = quay + (-SEA_LEVEL - 0.5) / BEACH_SLOPE;
  const faces = [
    [[quay, moleZ + 3], [quay, north], [1, 0]],
    [[quay, north], [edge, north], [0, -1]], [[edge, north], [edge, WIDE], [1, 0]],
    [[beachWater, -edge], [edge, -edge], [0, 1]], [[edge, -WIDE], [edge, -edge], [1, 0]],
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
  // Ladders down the quay, the headland and the mole walls: rails rising into a hoop over the edge, rungs every 0.3 m.
  const ladders = [];
  const ladderFaces = [
    [[quay, moleZ + 3], [quay, north], [1, 0], 0], [[quay, north], [edge, north], [0, -1], 0],
    [[quay, moleZ - 3], [moleX1, moleZ - 3], [0, -1], 0.62], [[quay, moleZ + 3], [moleX1, moleZ + 3], [0, 1], 0.62],
  ];
  for (const [[ax, az], [bx, bz], [nx, nz], top] of ladderFaces) {
    const alongX = nz !== 0, lo = Math.min(alongX ? ax : az, alongX ? bx : bz) + 6, hi = Math.max(alongX ? ax : az, alongX ? bx : bz) - 6;
    for (let p = 40 + Math.ceil((lo - 40) / LADDER_STEP) * LADDER_STEP; p <= hi; p += LADDER_STEP) {
      const x = alongX ? p : ax, z = alongX ? az : p;
      ladders.push({ x, z, nx, nz, top });
      const tx = -nz, tz = nx;
      const at = (side, out) => [x + tx * side + nx * out, z + tz * side + nz * out];
      const lbox = ([x0, z0], [x1, z1], y0, y1, t = 0.025) => put(slab(
        [Math.min(x0, x1) - t, y0, Math.min(z0, z1) - t], [Math.max(x0, x1) + t, y1, Math.max(z0, z1) + t], LADDER));
      for (const side of [-0.23, 0.23]) {
        lbox(at(side, 0.1), at(side, 0.1), SEA_LEVEL - 1.4, top + 0.85);
        lbox(at(side, 0.1), at(side, -0.35), top + 0.8, top + 0.85);
        lbox(at(side, -0.35), at(side, -0.35), top, top + 0.85);
      }
      for (let y = SEA_LEVEL - 1.1; y < top - 0.15; y += 0.3) lbox(at(-0.23, 0.1), at(0.23, 0.1), y - 0.02, y + 0.02, 0.02);
    }
  }
  // A low parapet along the quay's top edge between the ladders is left off: the quay is a walkable promenade (R7 water gap).

  const water = {
    seaLevel: SEA_LEVEL, quay, north, edge, border, mole: { z: moleZ, x1: moleX1 }, real: true,
    bodies, shelter, holes, beds, structures, obstacles, ladders,
    rects: { lake: lakeHole }, lake: { centre: [lakeX, lakeZ], radius: [lakeRx, lakeRz], level: LAKE_LEVEL, hole: lakeHole },
  };
  const queries = {
    bedAt(x, z) { return bayShape.contains(x, z) ? bayBed(x, z) : null; },
    inHole(x, z, margin = 0) {
      for (const { min, max } of holes) if (x > min[0] - margin && x < max[0] + margin && z > min[1] - margin && z < max[1] + margin) return true;
      return false;
    },
    /** A rectangle minus the cut-outs (the real city draws its slabs itself; this is for callers that want a clipped area). */
    clip(area) { return subtractRects(area, holes); },
  };
  for (const [name, value] of Object.entries(queries)) Object.defineProperty(water, name, { value });
  return water;
}
