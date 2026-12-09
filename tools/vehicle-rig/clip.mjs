// Splits triangles that straddle the planes of a convex region so every output triangle lies fully
// inside or outside. Attributes are interpolated linearly (normals/tangents re-normalised).
// Plane: { n: [x, y, z], d } with inside meaning n . p >= d, p in the primitive's local space.
export function clipTriangles(attributes, indices, planes) {
  const names = Object.keys(attributes);
  const widths = names.map(name => attributes[name].width);
  const stride = widths.reduce((a, b) => a + b, 0);
  const offsets = widths.map((_, i) => widths.slice(0, i).reduce((a, b) => a + b, 0));
  const count = attributes.POSITION.data.length / 3;
  const verts = [];
  for (let v = 0; v < count; v++) {
    const rec = new Float64Array(stride);
    names.forEach((name, i) => { for (let c = 0; c < widths[i]; c++) rec[offsets[i] + c] = attributes[name].data[v * widths[i] + c]; });
    verts.push(rec);
  }
  const position = id => verts[id].subarray(offsets[names.indexOf('POSITION')], offsets[names.indexOf('POSITION')] + 3);
  const cache = new Map();
  const mix = (a, b, plane, t) => {
    const key = a < b ? `${a}|${b}|${plane}` : `${b}|${a}|${plane}`;
    if (cache.has(key)) return cache.get(key);
    const [lo, hi, u] = a < b ? [a, b, t] : [b, a, 1 - t];
    const rec = new Float64Array(stride);
    for (let k = 0; k < stride; k++) rec[k] = verts[lo][k] + (verts[hi][k] - verts[lo][k]) * u;
    names.forEach((name, i) => {
      if (name !== 'NORMAL' && name !== 'TANGENT') return;
      const o = offsets[i], length = Math.hypot(rec[o], rec[o + 1], rec[o + 2]) || 1;
      for (let c = 0; c < 3; c++) rec[o + c] /= length;
    });
    verts.push(rec);
    cache.set(key, verts.length - 1);
    return verts.length - 1;
  };
  const dist = (id, { n, d }) => {
    const p = position(id);
    return n[0] * p[0] + n[1] * p[1] + n[2] * p[2] - d;
  };
  const out = [];
  const emit = poly => {
    for (let i = 1; i + 1 < poly.length; i++) {
      const [a, b, c] = [position(poly[0]), position(poly[i]), position(poly[i + 1])];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      if (cx * cx + cy * cy + cz * cz < 1e-18) continue;
      out.push(poly[0], poly[i], poly[i + 1]);
    }
  };
  for (let t = 0; t < indices.length; t += 3) {
    let inside = [indices[t], indices[t + 1], indices[t + 2]];
    // A triangle wholly outside any plane cannot overlap the region: keep it intact.
    if (planes.some(plane => inside.every(id => dist(id, plane) < 0))) { emit(inside); continue; }
    for (let p = 0; p < planes.length && inside.length >= 3; p++) {
      const d = inside.map(id => dist(id, planes[p]));
      if (d.every(v => v >= 0)) continue;
      const kept = [], dropped = [];
      for (let i = 0; i < inside.length; i++) {
        const j = (i + 1) % inside.length;
        (d[i] >= 0 ? kept : dropped).push(inside[i]);
        if ((d[i] >= 0) !== (d[j] >= 0)) {
          const v = mix(inside[i], inside[j], p, d[i] / (d[i] - d[j]));
          kept.push(v); dropped.push(v);
        }
      }
      emit(dropped);
      inside = kept;
    }
    emit(inside);
  }
  const next = {};
  names.forEach((name, i) => {
    const source = attributes[name];
    const data = new source.data.constructor(verts.length * widths[i]);
    for (let v = 0; v < verts.length; v++) for (let c = 0; c < widths[i]; c++) data[v * widths[i] + c] = verts[v][offsets[i] + c];
    next[name] = { ...source, data };
  });
  return { attributes: next, indices: Uint32Array.from(out) };
}
