// Shapes and beds (bathymetry). Pure functions over plain data; no engine.
//
// Shapes (world metres, x/z plane):
//   { type: 'rect', min: [x, z], max: [x, z] }
//   { type: 'ellipse', center: [x, z], radius: [rx, rz] }
//   { type: 'polygon', points: [[x, z], ...] }   (simple polygon, either winding)
// Beds give the bed height (world y) everywhere inside a body:
//   { type: 'flat', depth }                                   level - depth
//   { type: 'plane', origin: [x, z], height, slope: [sx, sz] } a sloping plane (beaches, ramps, pool floors)
//   { type: 'bowl', depth, edge = 0, power = 1 }              deepest in the middle of the body's shape, `edge` deep at its rim
//   { type: 'grid', origin: [x, z], cell, heights: [[...]] }  heights[row z][column x]; triangles match a physics
//                                                              heightfield (host physics-shapes terrainMesh), so a bed
//                                                              collider built from the same grid agrees exactly
//   { type: 'regions', regions: [{ shape, bed }], fallback }  first region that contains the point
//   { type: 'custom', height: (x, z) => y }                   anything else (must be deterministic)

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function createShape(def) {
  if (!def || typeof def !== 'object') throw new TypeError('shape must be an object');
  if (def.type === 'rect') {
    const [x0, z0] = def.min, [x1, z1] = def.max;
    if (![x0, z0, x1, z1].every(Number.isFinite) || !(x1 > x0) || !(z1 > z0)) throw new RangeError('rect needs min < max');
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, hx = (x1 - x0) / 2, hz = (z1 - z0) / 2;
    return {
      type: 'rect', def, bounds: [x0, z0, x1, z1], center: [cx, cz],
      contains: (x, z) => x >= x0 && x <= x1 && z >= z0 && z <= z1,
      inside: (x, z) => Math.min(x - x0, x1 - x, z - z0, z1 - z),
      radius: (x, z) => Math.max(Math.abs(x - cx) / hx, Math.abs(z - cz) / hz),
    };
  }
  if (def.type === 'ellipse') {
    const [cx, cz] = def.center, [rx, rz] = def.radius;
    if (![cx, cz].every(Number.isFinite) || !(rx > 0) || !(rz > 0)) throw new RangeError('ellipse needs a centre and positive radii');
    const r = (x, z) => Math.hypot((x - cx) / rx, (z - cz) / rz);
    return {
      type: 'ellipse', def, bounds: [cx - rx, cz - rz, cx + rx, cz + rz], center: [cx, cz],
      contains: (x, z) => r(x, z) <= 1,
      inside: (x, z) => (1 - r(x, z)) * Math.min(rx, rz),
      radius: r,
    };
  }
  if (def.type === 'polygon') {
    const pts = def.points;
    if (!Array.isArray(pts) || pts.length < 3 || !pts.every(p => Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
      throw new RangeError('polygon needs at least three [x, z] points');
    }
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, ax = 0, az = 0;
    for (const [x, z] of pts) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); ax += x; az += z; }
    const cx = ax / pts.length, cz = az / pts.length;
    const contains = (x, z) => {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, zi] = pts[i], [xj, zj] = pts[j];
        if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
      }
      return inside;
    };
    const edge = (x, z) => {
      let best = Infinity;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, zi] = pts[i], [xj, zj] = pts[j];
        const ex = xj - xi, ez = zj - zi, l = ex * ex + ez * ez || 1;
        const t = clamp(((x - xi) * ex + (z - zi) * ez) / l, 0, 1);
        best = Math.min(best, Math.hypot(x - xi - t * ex, z - zi - t * ez));
      }
      return best;
    };
    const reach = Math.max(1e-6, edge(cx, cz));
    return {
      type: 'polygon', def, bounds: [x0, z0, x1, z1], center: [cx, cz], contains,
      inside: (x, z) => (contains(x, z) ? 1 : -1) * edge(x, z),
      radius: (x, z) => contains(x, z) ? clamp(1 - edge(x, z) / reach, 0, 1) : 1 + edge(x, z) / reach,
    };
  }
  throw new RangeError(`Unknown shape type: ${def.type}`);
}

/** Height of a physics-heightfield grid at a point, on the same two triangles per cell as host terrainMesh. */
export function gridHeight(heights, origin, cell, x, z) {
  const rows = heights.length, cols = heights[0].length;
  const gx = clamp((x - origin[0]) / cell, 0, cols - 1), gz = clamp((z - origin[1]) / cell, 0, rows - 1);
  const ix = Math.min(cols - 2, Math.floor(gx)), iz = Math.min(rows - 2, Math.floor(gz));
  const fx = gx - ix, fz = gz - iz;
  const h00 = heights[iz][ix], h10 = heights[iz][ix + 1], h01 = heights[iz + 1][ix], h11 = heights[iz + 1][ix + 1];
  // terrainMesh splits each cell along the (x+1, z) - (x, z+1) diagonal.
  if (fx + fz <= 1) return h00 + fx * (h10 - h00) + fz * (h01 - h00);
  return h11 + (1 - fx) * (h01 - h11) + (1 - fz) * (h10 - h11);
}

/** Compiles a bed definition for a body with the given shape and still level into { height(x, z) }. */
export function createBed(def, shape, level) {
  if (!def) return { type: 'flat', height: () => level - 2 };
  switch (def.type) {
    case 'flat': {
      const y = level - Number(def.depth);
      if (!Number.isFinite(y)) throw new RangeError('flat bed needs a finite depth');
      return { type: 'flat', height: () => y };
    }
    case 'plane': {
      const [ox, oz] = def.origin ?? [0, 0], [sx, sz] = def.slope ?? [0, 0], h = Number(def.height);
      if (![ox, oz, sx, sz, h].every(Number.isFinite)) throw new RangeError('plane bed needs origin, height and slope');
      return { type: 'plane', height: (x, z) => h + sx * (x - ox) + sz * (z - oz) };
    }
    case 'bowl': {
      const depth = Number(def.depth), edge = Number(def.edge ?? 0), power = Number(def.power ?? 1);
      if (![depth, edge, power].every(Number.isFinite)) throw new RangeError('bowl bed needs depth, edge and power');
      return { type: 'bowl', height: (x, z) => {
        const r = Math.min(1, shape.radius(x, z));
        return level - (edge + (depth - edge) * (1 - r * r) ** power);
      } };
    }
    case 'grid': {
      const { heights, origin, cell } = def;
      if (!Array.isArray(heights) || heights.length < 2 || !(heights[0]?.length >= 2) || !(cell > 0)) {
        throw new RangeError('grid bed needs heights[rows][cols] (at least 2 x 2) and a positive cell');
      }
      return { type: 'grid', heights, origin, cell, height: (x, z) => gridHeight(heights, origin, cell, x, z) };
    }
    case 'regions': {
      const regions = (def.regions ?? []).map(r => ({ shape: createShape(r.shape), bed: createBed(r.bed, createShape(r.shape), level) }));
      const fallback = createBed(def.fallback ?? { type: 'flat', depth: 2 }, shape, level);
      return { type: 'regions', regions, height: (x, z) => {
        for (const r of regions) if (r.shape.contains(x, z)) return r.bed.height(x, z);
        return fallback.height(x, z);
      } };
    }
    case 'custom': {
      if (typeof def.height !== 'function') throw new TypeError('custom bed needs height(x, z)');
      return { type: 'custom', height: def.height };
    }
    default: throw new RangeError(`Unknown bed type: ${def.type}`);
  }
}

/**
 * Samples a bed onto a regular grid, heights[row z][column x], for a physics heightfield or a render mesh. A grid bed
 * returns its own grid when origin and cell match.
 */
export function bakeGrid(bed, origin, cell, cols, rows) {
  if (bed.type === 'grid' && bed.cell === cell && bed.origin[0] === origin[0] && bed.origin[1] === origin[1] &&
      bed.heights.length === rows && bed.heights[0].length === cols) return bed.heights;
  const heights = [];
  for (let r = 0; r < rows; r++) {
    const row = new Array(cols);
    for (let c = 0; c < cols; c++) row[c] = bed.height(origin[0] + c * cell, origin[1] + r * cell);
    heights.push(row);
  }
  return heights;
}
