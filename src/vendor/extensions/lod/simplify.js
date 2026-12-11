// Generated LODs: the same mesh with fewer triangles. Every level keeps the source vertices (an index-only reduction), so
// the silhouette, parts, materials, UVs, skin weights and morph targets of the full model carry over unchanged; nothing is
// hand-modelled. The reduction is meshoptimizer's attribute-aware simplifier (normals and UVs weigh in, so creases, panel
// cuts and texture seams survive) with an error bound, so a level stops early rather than lose the shape.
//
// Used offline by tools/lod (GLB files, gltf-transform) and at run time by `geometryLODs` (three.js geometry built in the
// browser, e.g. CharacterCreator people). Both pass the same MeshoptSimplifier build (meshoptimizer 0.25.0).

/** Per asset class: triangle ratio per level, the error bound (fraction of the mesh extent) and attribute weights. */
export const LOD_PROFILES = Object.freeze({
  // Cars: panel borders locked so shut lines, glass edges and lamp lenses keep their outline; normals weigh most.
  // Exports split a vertex per face at every hard edge, so `Permissive` lets collapses cross those seams (the attribute
  // weights still price them) and `Prune` drops tiny isolated bits (bolts, clips) once they fall under the error bound.
  // `textureSize`: the longest texture side per level (a far level needs no more texels than its mip would sample).
  car: { levels: [1, 0.3, 0.08], error: [0, 0.008, 0.025], normal: 0.4, uv: 0.1, lockBorder: false, keepBelow: 48,
    flags: ['Permissive', 'Prune'], textureSize: [0, 1024, 512] },
  // People: skinned, normals and UVs (garment prints, face) weigh in; borders between garments are locked.
  person: { levels: [1, 0.42, 0.16], error: [0, 0.008, 0.024], normal: 0.5, uv: 0.4, lockBorder: true, keepBelow: 24,
    flags: ['Permissive'] },
  // Generic props.
  prop: { levels: [1, 0.5, 0.25], error: [0, 0.01, 0.03], normal: 0.4, uv: 0.2, lockBorder: false, keepBelow: 12, flags: [] },
});

/**
 * Simplify one indexed triangle list.
 * @param simplifier MeshoptSimplifier (await simplifier.ready first)
 * @param positions Float32Array xyz (stride 3)
 * @param normals Float32Array xyz or null
 * @param uvs Float32Array uv or null
 * @param indices Uint32Array / Uint16Array
 * @param vertexLock optional Uint8Array per vertex (1 = never moved or collapsed)
 * @returns { indices (same type), error } where error is relative to the mesh extent
 */
export function simplifyTriangles(simplifier, options) {
  const { positions, normals = null, indices, ratio, keepBelow = 0, weldPositions = false } = options;
  if (ratio >= 1 || indices.length / 3 <= keepBelow) return { indices, error: 0 };
  if (!weldPositions) return simplifyIndexed(simplifier, options);
  // Hard-surface exports split a vertex per face (custom split normals, UV seams), so to meshoptimizer every edge is a seam
  // it may not collapse. Simplify a shadow index over position-welded vertices instead, then give every output corner back
  // the original vertex at that position whose normal fits the new face best (and the nearest UV), which keeps hard edges.
  const count = positions.length / 3;
  const remap = new Uint32Array(count), first = new Map(), groups = new Map();
  const view = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  for (let v = 0; v < count; v++) {
    const key = `${view[v * 3]},${view[v * 3 + 1]},${view[v * 3 + 2]}`;
    let rep = first.get(key);
    if (rep === undefined) { rep = v; first.set(key, v); groups.set(v, []); }
    remap[v] = rep;
    groups.get(rep).push(v);
  }
  if (first.size === count) return simplifyIndexed(simplifier, options);
  const shadow = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) shadow[i] = remap[indices[i]];
  // A locked vertex locks every vertex at its position (the shadow index only references the first of them).
  let vertexLock = options.vertexLock ?? null;
  if (vertexLock) {
    const merged = new Uint8Array(count);
    for (let v = 0; v < count; v++) if (vertexLock[v]) merged[remap[v]] = 1;
    vertexLock = merged;
  }
  const result = simplifyIndexed(simplifier, { ...options, indices: shadow, vertexLock });
  if (result.indices.length === shadow.length) return { indices, error: 0 };
  const uvs = options.uvs;
  const out = new (indices.constructor)(result.indices.length);
  const p = i => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  for (let t = 0; t < result.indices.length; t += 3) {
    const reps = [result.indices[t], result.indices[t + 1], result.indices[t + 2]];
    const [a, b, c] = reps.map(p);
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const face = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    let anchorUV = null;
    for (let k = 0; k < 3; k++) {
      const candidates = groups.get(reps[k]);
      let best = candidates[0], score = -Infinity;
      if (candidates.length > 1) {
        for (const v of candidates) {
          let s = normals ? (normals[v * 3] * face[0] + normals[v * 3 + 1] * face[1] + normals[v * 3 + 2] * face[2]) /
            (Math.hypot(...face) || 1) : 0;
          if (uvs && anchorUV) s -= 0.25 * Math.hypot(uvs[v * 2] - anchorUV[0], uvs[v * 2 + 1] - anchorUV[1]);
          if (s > score + 1e-6) { score = s; best = v; }
        }
      }
      if (uvs && !anchorUV) anchorUV = [uvs[best * 2], uvs[best * 2 + 1]];
      out[t + k] = best;
    }
  }
  return { indices: out, error: result.error };
}

function simplifyIndexed(simplifier, { positions, normals = null, uvs = null, indices, ratio, error = 0.01,
  normalWeight = 0.5, uvWeight = 0.25, lockBorder = false, flags: extraFlags = [], vertexLock = null }) {
  const triangles = indices.length / 3;
  const target = Math.max(3, Math.floor(triangles * ratio) * 3);
  const vertices = positions.length / 3;
  const stride = (normals ? 3 : 0) + (uvs ? 2 : 0);
  const flags = [...(lockBorder ? ['LockBorder'] : []), ...extraFlags];
  if (!stride && !vertexLock) {
    const [result, err] = simplifier.simplify(indices, positions, 3, target, error, flags);
    return { indices: result, error: err };
  }
  const attributes = new Float32Array(vertices * stride);
  for (let v = 0; v < vertices; v++) {
    let o = v * stride;
    if (normals) { attributes[o++] = normals[v * 3]; attributes[o++] = normals[v * 3 + 1]; attributes[o++] = normals[v * 3 + 2]; }
    // UVs wrap and tile; meshoptimizer compares raw values, so a seam is a large difference and stays put.
    if (uvs) { attributes[o++] = uvs[v * 2]; attributes[o++] = uvs[v * 2 + 1]; }
  }
  const weights = [...(normals ? [normalWeight, normalWeight, normalWeight] : []), ...(uvs ? [uvWeight, uvWeight] : [])];
  // vertexLock (Uint8Array, 1 = keep in place): crease and UV-seam locks from tools/lod hints.
  const [result, err] = simplifier.simplifyWithAttributes(indices, positions, 3, attributes, stride, weights, vertexLock, target, error, flags);
  return { indices: result, error: err };
}

const floats = attribute => {
  if (!attribute) return null;
  const { itemSize, count } = attribute;
  if (!attribute.isInterleavedBufferAttribute && !attribute.normalized && attribute.array instanceof Float32Array) return attribute.array;
  const get = [attribute.getX, attribute.getY, attribute.getZ, attribute.getW].map(fn => fn.bind(attribute));
  const out = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) for (let c = 0; c < itemSize; c++) out[i * itemSize + c] = get[c](i);
  return out;
};

/** Position and normal with the morph targets applied at `influences` (null when the geometry has no morphs). */
function bakeMorphs(THREE, geometry, influences) {
  const targets = geometry.morphAttributes;
  if (!targets.position?.length && !targets.normal?.length) return null;
  const out = {};
  for (const name of ['position', 'normal']) {
    const base = geometry.attributes[name];
    if (!base) continue;
    const values = floats(base).slice();
    const list = targets[name] ?? [];
    list.forEach((target, t) => {
      const w = influences[t] ?? 0;
      if (!w) return;
      const delta = floats(target);
      // Relative targets (glTF) hold offsets; absolute ones whole positions.
      if (geometry.morphTargetsRelative) for (let i = 0; i < values.length; i++) values[i] += w * delta[i];
      else {
        const rest = floats(base);
        for (let i = 0; i < values.length; i++) values[i] += w * (delta[i] - rest[i]);
      }
    });
    if (name === 'normal' && list.length) {
      for (let i = 0; i < values.length; i += 3) {
        const l = Math.hypot(values[i], values[i + 1], values[i + 2]) || 1;
        values[i] /= l; values[i + 1] /= l; values[i + 2] /= l;
      }
    }
    out[name] = list.some((_, t) => influences[t]) ? new THREE.BufferAttribute(values, 3) : base;
  }
  return out;
}

/**
 * Run-time LODs of a three.js BufferGeometry: one geometry per level that SHARES every attribute (positions, normals, UVs,
 * skin indices and weights, morph targets) with the source and has its own index, so the GPU holds the vertex data once.
 * Groups (one per material) are simplified separately and rebuilt. Level 0 is the source geometry itself.
 *
 * `morphInfluences` (a mesh's morphTargetInfluences): the levels get the morphs applied at these weights instead of the morph
 * targets (one baked position / normal pair shared by every level). three.js builds a morph texture per geometry (all targets
 * x all vertices, a large upload), so levels that kept the targets would each cost another; a far level does not need them
 * to move (blinks, breathing) and keeps the body shape they set.
 */
export function geometryLODs(THREE, simplifier, geometry, { levels = LOD_PROFILES.person.levels, error = LOD_PROFILES.person.error,
  normal = LOD_PROFILES.person.normal, uv = LOD_PROFILES.person.uv, lockBorder = LOD_PROFILES.person.lockBorder,
  keepBelow = LOD_PROFILES.person.keepBelow, flags = LOD_PROFILES.person.flags, morphInfluences = null } = {}) {
  let position = geometry.attributes.position;
  if (!position) return [geometry];
  const baked = morphInfluences ? bakeMorphs(THREE, geometry, morphInfluences) : null;
  if (baked?.position) position = baked.position;
  const positions = floats(position);
  const normals = floats(baked?.normal ?? geometry.attributes.normal);
  const uvs = floats(geometry.attributes.uv);
  const source = geometry.index ? geometry.index.array : Uint32Array.from({ length: position.count }, (_, i) => i);
  const groups = geometry.groups.length ? geometry.groups : [{ start: 0, count: source.length, materialIndex: 0 }];
  const out = [geometry];
  for (let level = 1; level < levels.length; level++) {
    const parts = [];
    let total = 0;
    for (const group of groups) {
      const slice = Uint32Array.from(source.subarray(group.start, group.start + group.count));
      const { indices } = simplifyTriangles(simplifier, { positions, normals, uvs, indices: slice, ratio: levels[level],
        error: error[level] ?? error.at(-1), normalWeight: normal, uvWeight: uv, lockBorder, keepBelow, flags });
      parts.push({ indices, materialIndex: group.materialIndex });
      total += indices.length;
    }
    const index = position.count > 65535 ? new Uint32Array(total) : new Uint16Array(total);
    const lod = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geometry.attributes)) lod.setAttribute(name, baked?.[name] ?? attribute);
    if (!baked) for (const [name, list] of Object.entries(geometry.morphAttributes)) lod.morphAttributes[name] = list;
    lod.morphTargetsRelative = geometry.morphTargetsRelative;
    let at = 0;
    for (const part of parts) {
      index.set(part.indices, at);
      if (geometry.groups.length) lod.addGroup(at, part.indices.length, part.materialIndex);
      at += part.indices.length;
    }
    lod.setIndex(new THREE.BufferAttribute(index, 1));
    lod.boundingBox = geometry.boundingBox;
    lod.boundingSphere = geometry.boundingSphere;
    lod.name = `${geometry.name || 'geometry'}#lod${level}`;
    lod.userData.lodOf = geometry;
    out.push(lod);
  }
  return out;
}

/** Triangle count of a geometry (indexed or not). */
export const triangleCount = geometry => (geometry.index ? geometry.index.count : geometry.attributes.position?.count ?? 0) / 3;
