// UV1: the second texture coordinate set every vehicle LOD carries for its livery, its wear field and its AO bake (VEHICLE_SYSTEM_
// DIRECTION section 8). Pure: plain typed arrays in, typed arrays out, no three.js, so it runs in Node, a worker or the loader.
//
// The contract an authored model meets (and what `analyseUV1` measures):
//   - one atlas per LOD file across every mesh that takes paint, livery or wear (body panels, bumpers, trim), in [0, 1]^2;
//   - no overlap: two surfaces never share a texel (overlap ratio under 2 %, measured at 256^2);
//   - near-uniform texel density (area-weighted coefficient of variation under 0.35), so a scratch is as wide everywhere;
//   - charts split at panel gaps and hard creases, at least 4 texels of gutter at 1024^2;
//   - its scale is metric: metresPerUV = sqrt(sum of 3D area / sum of UV area), which the shader uses to draw lines in metres;
//   - the wear surfaces cover at least 30 % of the atlas (`minCoverage`, checked on authored atlases): the Mote's UV1, laid out
//     for something else, held its paint in 16 % of the square, so its wear field and livery ran at 15 m per UV where a generated
//     atlas (22-26 % covered, its gutters round ~1000 small charts) gives ~9.
// Glass, lamps, wheels, tyres and the interior do not need UV1 (glass and lamps draw their cracks in their own frame).
//
// A model without a usable UV1 (every car before A8's P1 sedan) gets a generated one: `generateBoxUV1` cuts its triangles into
// charts by dominant axis and connectivity (a cube projection that never overlaps), packs them at one metric density and returns
// the split vertex layout. The UV1 is computed once per model from its rest pose, so the crumple deformer, which moves positions
// and normals only, never moves a mark: wear painted into UV1 stays on the metal it was painted on and follows every dent.

export const UV1_REFERENCE = 512;          // texels the gutters are sized for
export const UV1_OVERLAP_LIMIT = 0.02;
export const UV1_DENSITY_CV_LIMIT = 0.35;
export const UV1_COVERAGE_MIN = 0.3;

// A part: { positions: Float32Array (xyz, the mesh's own frame), index: Uint32Array | Uint16Array | null, matrix: 16 numbers
// (column-major, mesh frame -> model frame) | null, uv1?: Float32Array }.
const transformPoint = (m, x, y, z, out, at) => {
  if (!m) { out[at] = x; out[at + 1] = y; out[at + 2] = z; return; }
  out[at] = m[0] * x + m[4] * y + m[8] * z + m[12];
  out[at + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
  out[at + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
};

// Model-frame positions of a part (a copy).
export function modelPositions(part) {
  const { positions, matrix } = part;
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) transformPoint(matrix, positions[i], positions[i + 1], positions[i + 2], out, i);
  return out;
}

const triangleCount = part => (part.index ? part.index.length : part.positions.length / 3) / 3 | 0;
const corner = (part, t, k) => part.index ? part.index[t * 3 + k] : t * 3 + k;

// ---- analysis -------------------------------------------------------------------------------------------------------------------
// Rasterise every triangle's UV1 at `resolution` and count texel centres claimed twice. Returns null when a part has no UV1.
export function analyseUV1(parts, { resolution = UV1_REFERENCE, minCoverage = 0 } = {}) {
  if (!parts.length || parts.some(part => !part.uv1)) return null;
  const owner = new Int32Array(resolution * resolution).fill(-1);
  let claimed = 0, doubled = 0, outside = 0, area3 = 0, areaUV = 0, triangles = 0;
  const densities = [], weights = [];
  let serial = 0;
  for (const part of parts) {
    const p = modelPositions(part), uv = part.uv1;
    const count = triangleCount(part);
    for (let t = 0; t < count; t++, serial++) {
      const a = corner(part, t, 0), b = corner(part, t, 1), c = corner(part, t, 2);
      const ux = uv[a * 2], uy = uv[a * 2 + 1], vx = uv[b * 2], vy = uv[b * 2 + 1], wx = uv[c * 2], wy = uv[c * 2 + 1];
      if ([ux, uy, vx, vy, wx, wy].some(value => value < -1e-4 || value > 1 + 1e-4)) outside++;
      const e1 = [p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]];
      const e2 = [p[c * 3] - p[a * 3], p[c * 3 + 1] - p[a * 3 + 1], p[c * 3 + 2] - p[a * 3 + 2]];
      const cross = Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2;
      const flat = Math.abs((vx - ux) * (wy - uy) - (wx - ux) * (vy - uy)) / 2;
      triangles++;
      area3 += cross;
      areaUV += flat;
      if (cross > 1e-10 && flat > 1e-14) { densities.push(Math.sqrt(cross / flat)); weights.push(cross); }
      // Texel centres inside the triangle, half-open edges so neighbours never both claim one.
      const X = [ux * resolution, vx * resolution, wx * resolution], Y = [uy * resolution, vy * resolution, wy * resolution];
      const x0 = Math.max(0, Math.floor(Math.min(...X) - 0.5)), x1 = Math.min(resolution - 1, Math.ceil(Math.max(...X) + 0.5));
      const y0 = Math.max(0, Math.floor(Math.min(...Y) - 0.5)), y1 = Math.min(resolution - 1, Math.ceil(Math.max(...Y) + 0.5));
      const det = (X[1] - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (Y[1] - Y[0]);
      if (Math.abs(det) < 1e-12) continue;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const l1 = ((px - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (py - Y[0])) / det;
        const l2 = ((X[1] - X[0]) * (py - Y[0]) - (px - X[0]) * (Y[1] - Y[0])) / det;
        if (l1 < 0 || l2 < 0 || l1 + l2 >= 1) continue;
        const at = y * resolution + x;
        if (owner[at] === -1) { owner[at] = serial; claimed++; }
        else if (owner[at] !== serial) doubled++;
      }
    }
  }
  const total = weights.reduce((sum, w) => sum + w, 0) || 1;
  const mean = densities.reduce((sum, d, i) => sum + d * weights[i], 0) / total;
  const variance = densities.reduce((sum, d, i) => sum + weights[i] * (d - mean) ** 2, 0) / total;
  const overlap = claimed ? doubled / claimed : 0;
  const densityCV = mean ? Math.sqrt(variance) / mean : Infinity;
  const metresPerUV = areaUV > 0 ? Math.sqrt(area3 / areaUV) : 0;
  const coverage = claimed / (resolution * resolution);
  const errors = [];
  if (overlap > UV1_OVERLAP_LIMIT) errors.push(`overlap ${(overlap * 100).toFixed(1)} % > ${UV1_OVERLAP_LIMIT * 100} %`);
  if (densityCV > UV1_DENSITY_CV_LIMIT) errors.push(`texel density CV ${densityCV.toFixed(2)} > ${UV1_DENSITY_CV_LIMIT}`);
  if (outside / Math.max(1, triangles) > 0.001) errors.push(`${outside} triangles outside [0, 1]`);
  if (coverage < minCoverage) errors.push(`covers ${(coverage * 100).toFixed(0)} % of the atlas < ${minCoverage * 100} %`);
  return { ok: errors.length === 0, errors, overlap, densityCV, metresPerUV, coverage, triangles, outside };
}

// ---- generation -----------------------------------------------------------------------------------------------------------------
// Dominant axis of a face normal: 0 +x, 1 -x, 2 +y, 3 -y, 4 +z, 5 -z. A chart's plane: x faces project to (z, y), y faces to (x, z),
// z faces to (x, y), mirrored for the negative faces so every chart keeps its winding.
const AXIS_UV = [[2, 1, -1], [2, 1, 1], [0, 2, -1], [0, 2, 1], [0, 1, 1], [0, 1, -1]];

function find(parent, i) {
  while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
  return i;
}

// Shelf-pack rectangles { w, h } (metres) into the unit square at the largest density (UV per metre) that fits, with `gutter` UV of
// padding round each. Sets x, y (UV of the chart's min corner) on each and returns the density. (A skyline packer gained 3-11 %
// density on the five cars at 3-9 times the time, so the shelf packer stays.)
function pack(rects, gutter) {
  const order = rects.map((_, i) => i).sort((a, b) => rects[b].h - rects[a].h || rects[b].w - rects[a].w);
  const place = density => {
    let x = 0, y = 0, row = 0;
    for (const i of order) {
      const w = rects[i].w * density + gutter * 2, h = rects[i].h * density + gutter * 2;
      if (w > 1) return false;
      if (x + w > 1) { x = 0; y += row; row = 0; }
      if (y + h > 1) return false;
      rects[i].x = x + gutter;
      rects[i].y = y + gutter;
      x += w;
      row = Math.max(row, h);
    }
    return true;
  };
  let area = 0, longest = 0;
  for (const rect of rects) { area += rect.w * rect.h; longest = Math.max(longest, rect.w, rect.h); }
  let low = 0, high = Math.min(1 / Math.max(longest, 1e-6), 1 / Math.sqrt(Math.max(area, 1e-12)));
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2;
    if (place(mid)) low = mid; else high = mid;
  }
  place(low);
  return low;
}

// Cut `parts` into box charts and pack them into one atlas. Returns, per part, the new vertex layout { index (Uint32Array), remap
// (new vertex -> old vertex, Uint32Array), uv1 (Float32Array) } and the atlas's { metresPerUV, charts, dust }. Triangle order is
// unchanged (material groups stay valid); vertices shared by two charts are duplicated. Charts smaller than `dustTexels` at the
// reference resolution (bolts, lettering, grille slats) share one small dust tile instead of each taking a padded slot. A part may
// carry `density` (0..1]: its charts pack at that share of the atlas's linear density (metresPerUV is the full density's). Unpainted
// plastic takes no wear lines, only the AO and grime bake, and was 15-55 % of the five cars' wear surface; at a third of the density
// it gives the paint 1.1-1.4 times more texels per metre.
export function generateBoxUV1(parts, { reference = UV1_REFERENCE, gutterTexels = 2, dustTexels = 1.5, weldM = 2e-4 } = {}) {
  const charts = [];         // { part, axis, triangles: [] }
  const chartOf = [];        // per part: Int32Array triangle -> chart
  const model = parts.map(modelPositions);
  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi], p = model[pi];
    const count = triangleCount(part);
    const axis = new Uint8Array(count);
    for (let t = 0; t < count; t++) {
      const a = corner(part, t, 0) * 3, b = corner(part, t, 1) * 3, c = corner(part, t, 2) * 3;
      const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
      const e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
      axis[t] = ax >= ay && ax >= az ? (nx >= 0 ? 0 : 1) : ay >= az ? (ny >= 0 ? 2 : 3) : (nz >= 0 ? 4 : 5);
    }
    // Weld by position (exporters split vertices at UV0 and normal seams), then join triangles of one axis that share a corner.
    const vertices = p.length / 3;
    const weld = new Int32Array(vertices);
    const ids = new Map();
    const inv = 1 / weldM;
    for (let v = 0; v < vertices; v++) {
      const qx = Math.round(p[v * 3] * inv) & 0xffff, qy = Math.round(p[v * 3 + 1] * inv) & 0xffff, qz = Math.round(p[v * 3 + 2] * inv) & 0xffff;
      const key = (qx * 65536 + qy) * 65536 + qz;
      let id = ids.get(key);
      if (id === undefined) { id = ids.size; ids.set(key, id); }
      weld[v] = id;
    }
    const parent = new Int32Array(count);
    for (let t = 0; t < count; t++) parent[t] = t;
    const first = new Map();
    for (let t = 0; t < count; t++) {
      for (let k = 0; k < 3; k++) {
        const key = axis[t] * ids.size + weld[corner(part, t, k)];
        const other = first.get(key);
        if (other === undefined) first.set(key, t);
        else {
          const ra = find(parent, t), rb = find(parent, other);
          if (ra !== rb) parent[ra] = rb;
        }
      }
    }
    const local = new Map();
    const owner = new Int32Array(count);
    for (let t = 0; t < count; t++) {
      const root = find(parent, t);
      let chart = local.get(root);
      if (chart === undefined) {
        chart = charts.length;
        local.set(root, chart);
        charts.push({ part: pi, axis: axis[t], triangles: [] });
      }
      charts[chart].triangles.push(t);
      owner[t] = chart;
    }
    chartOf.push(owner);
  }
  // Chart bounds in its plane (metres).
  for (const chart of charts) {
    const part = parts[chart.part], p = model[chart.part];
    const [ua, va] = AXIS_UV[chart.axis];
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const t of chart.triangles) for (let k = 0; k < 3; k++) {
      const at = corner(part, t, k) * 3;
      const u = p[at + ua] * AXIS_UV[chart.axis][2], v = p[at + va];
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const w = Math.max(u1 - u0, 1e-5), h = Math.max(v1 - v0, 1e-5);
    // A chart taller than wide is turned a quarter (packs tighter); the turn keeps its winding. w and h are what it packs as: its
    // metres times its part's share of the density.
    const k = Math.min(1, Math.max(0.05, part.density ?? 1));
    Object.assign(chart, { u0, v0, cw: w, ch: h, rot: h > w, k, w: Math.max(w, h) * k, h: Math.min(w, h) * k });
  }
  // First pass at a provisional density to find dust, then the real pack without it.
  const gutter = gutterTexels / reference;
  const probe = charts.map(chart => ({ w: chart.w, h: chart.h }));
  const provisional = pack(probe, gutter);
  const dustLimit = dustTexels / reference;
  const big = [], dust = [];
  charts.forEach((chart, i) => (Math.max(chart.w, chart.h) * provisional < dustLimit ? dust : big).push(i));
  // The dust tile is a fixed square of 4 texels reserved as one more rectangle; every dust chart is squashed into it.
  const DUST_UV = 4 / reference;
  const rects = big.map(i => ({ w: charts[i].w, h: charts[i].h }));
  const dustRect = { w: 0, h: 0, dust: true };
  if (dust.length) rects.push(dustRect);
  // Pack with the dust tile sized in UV: give it a metric size after the density is known, so pack twice.
  let density = pack(rects, gutter);
  if (dust.length) {
    dustRect.w = dustRect.h = DUST_UV / density;
    density = pack(rects, gutter);
  }
  big.forEach((i, k) => Object.assign(charts[i], { x: rects[k].x, y: rects[k].y, scale: density * charts[i].k }));
  for (const i of dust) {
    const chart = charts[i];
    const fit = DUST_UV / Math.max(chart.w, chart.h, 1e-6);
    Object.assign(chart, { x: dustRect.x, y: dustRect.y, scale: Math.min(density, fit) * chart.k });
  }
  // Emit split vertices: one copy of a vertex per chart that uses it.
  const out = parts.map((part, pi) => {
    const count = triangleCount(part);
    const index = new Uint32Array(count * 3);
    const remap = [], uv1 = [];
    const copies = new Map(); // chart * vertices + vertex -> new vertex
    const vertices = part.positions.length / 3;
    const p = model[pi];
    for (let t = 0; t < count; t++) {
      const chartId = chartOf[pi][t], chart = charts[chartId];
      const [ua, va, flip] = AXIS_UV[chart.axis];
      for (let k = 0; k < 3; k++) {
        const old = corner(part, t, k);
        const key = chartId * vertices + old;
        let next = copies.get(key);
        if (next === undefined) {
          next = remap.length;
          copies.set(key, next);
          remap.push(old);
          const lu = p[old * 3 + ua] * flip - chart.u0, lv = p[old * 3 + va] - chart.v0;
          const u = chart.rot ? lv : lu, v = chart.rot ? chart.cw - lu : lv;
          uv1.push(chart.x + u * chart.scale, chart.y + v * chart.scale);
        }
        index[t * 3 + k] = next;
      }
    }
    return { index, remap: Uint32Array.from(remap), uv1: Float32Array.from(uv1) };
  });
  // Where the atlas goes (diagnostics): the charts' rectangles, the same with their gutters, and the triangles themselves.
  let rectArea = 0, padded = 0, small = 0;
  for (const i of big) {
    const w = charts[i].w * density, h = charts[i].h * density;
    rectArea += w * h;
    padded += (w + gutter * 2) * (h + gutter * 2);
    if (Math.max(w, h) < 8 / reference) small++;
  }
  return { parts: out, metresPerUV: 1 / density, charts: big.length, dust: dust.length, use: { rectArea, padded, small } };
}
