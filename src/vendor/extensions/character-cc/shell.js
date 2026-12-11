// GameSystems character-cc extension: skinned shells over part of the CharacterCreator body (facial hair, makeup).
// Source of truth: GameSystems/extensions/character-cc.
// A shell copies the selected body vertices with their normals, uvs, skin weights and EVERY morph target, pushed out
// along the normal. It is bound to the body's skeleton, so it follows sliders, blinks, skinning and LOD exactly like the
// skin under it and never clips into it. One draw call per shell; programs are shared by every character.
import * as THREE from 'three';

const GETTERS = ['getX', 'getY', 'getZ', 'getW'];
/** Component j of vertex v; works for plain and interleaved attributes and denormalises normalised ones. */
const component = (attribute, v, j) => attribute[GETTERS[j]](v);
/** A flat Float32Array copy of an attribute (interleaved or not). */
export function flatArray(attribute) {
  const out = new Float32Array(attribute.count * attribute.itemSize);
  for (let v = 0; v < attribute.count; v++) for (let j = 0; j < attribute.itemSize; j++) out[v * attribute.itemSize + j] = component(attribute, v, j);
  return out;
}

/**
 * Builds the geometry of a layered shell.
 * body: the skinned body mesh; index: the full (unfiltered) body index array.
 * selection: { indices: Uint32Array (body vertices), weights: Float32Array (0..1), lengths?: Float32Array (metres) }.
 * layers: number of copies, layer k at clearance + length * (k + 1) / layers along the normal.
 * alpha(k, weight) -> per-vertex alpha of layer k; uvScale scales the body uvs (strand texture density).
 */
export function buildShellGeometry(body, index, selection, { layers = 1, clearance = 0.0003, alpha = (k, w) => w, uvScale = 1 } = {}) {
  const geo = body.geometry, { indices, weights } = selection;
  const lengths = selection.lengths ?? new Float32Array(indices.length);
  const local = new Int32Array(geo.attributes.position.count).fill(-1);
  indices.forEach((v, i) => { local[v] = i; });
  const tris = [];
  for (let t = 0; t < index.length; t += 3) {
    const a = local[index[t]], b = local[index[t + 1]], c = local[index[t + 2]];
    if (a >= 0 && b >= 0 && c >= 0) tris.push(a, b, c);
  }
  const n = indices.length, total = n * layers;
  const src = name => geo.attributes[name];
  const position = new Float32Array(total * 3), normal = new Float32Array(total * 3), uv = new Float32Array(total * 2);
  const color = new Float32Array(total * 4);
  const skinIndex = new Uint16Array(total * 4), skinWeight = new Float32Array(total * 4);
  const P = src('position'), N = src('normal'), UV = src('uv'), SI = src('skinIndex'), SW = src('skinWeight');
  for (let k = 0; k < layers; k++) {
    for (let i = 0; i < n; i++) {
      const v = indices[i], o = k * n + i;
      const lift = clearance + lengths[i] * (k + 1) / layers;
      const nx = N.getX(v), ny = N.getY(v), nz = N.getZ(v);
      position[o * 3] = P.getX(v) + nx * lift; position[o * 3 + 1] = P.getY(v) + ny * lift; position[o * 3 + 2] = P.getZ(v) + nz * lift;
      normal[o * 3] = nx; normal[o * 3 + 1] = ny; normal[o * 3 + 2] = nz;
      if (UV) { uv[o * 2] = UV.getX(v) * uvScale; uv[o * 2 + 1] = UV.getY(v) * uvScale; }
      color[o * 4] = color[o * 4 + 1] = color[o * 4 + 2] = 1; color[o * 4 + 3] = alpha(k, weights[i]);
      for (let j = 0; j < 4; j++) {
        skinIndex[o * 4 + j] = component(SI, v, j);
        skinWeight[o * 4 + j] = component(SW, v, j);
      }
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(position, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setAttribute('color', new THREE.BufferAttribute(color, 4));
  out.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4));
  out.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
  const allTris = [];
  for (let k = 0; k < layers; k++) for (const t of tris) allTris.push(t + k * n);
  out.setIndex(allTris);
  // Morphs: same targets, same order, deltas of the selected vertices (layers share them).
  out.morphTargetsRelative = geo.morphTargetsRelative;
  for (const name of ['position', 'normal']) {
    const targets = geo.morphAttributes[name];
    if (!targets?.length) continue;
    out.morphAttributes[name] = targets.map(target => {
      const array = new Float32Array(total * 3);
      for (let k = 0; k < layers; k++) for (let i = 0; i < n; i++) {
        const v = indices[i], o = (k * n + i) * 3;
        array[o] = target.getX(v); array[o + 1] = target.getY(v); array[o + 2] = target.getZ(v);
      }
      return new THREE.BufferAttribute(array, 3);
    });
  }
  out.computeBoundingSphere();
  out.userData.shell = { vertices: n, layers, triangles: tris.length / 3 };
  return out;
}

/** A shell mesh on the body's skeleton, with the body's morph dictionary and current influences. */
export function shellMesh(body, geometry, material, name) {
  const mesh = new THREE.SkinnedMesh(geometry, material);
  mesh.name = name;
  mesh.morphTargetDictionary = { ...body.morphTargetDictionary };
  mesh.morphTargetInfluences = [...(body.morphTargetInfluences ?? [])];
  mesh.position.copy(body.position); mesh.quaternion.copy(body.quaternion); mesh.scale.copy(body.scale);
  mesh.bind(body.skeleton, body.bindMatrix);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.userData.ccHead = true;
  return mesh;
}

/** Average uv units per metre over the shell's source triangles (strand density does not depend on the uv layout). */
export function uvDensity(body, index, indices) {
  const P = body.geometry.attributes.position, UV = body.geometry.attributes.uv;
  if (!UV) return 1;
  const inside = new Uint8Array(P.count);
  for (const v of indices) inside[v] = 1;
  let uvSum = 0, posSum = 0;
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], b = index[t + 1];
    if (!inside[a] || !inside[b]) continue;
    posSum += Math.hypot(P.getX(a) - P.getX(b), P.getY(a) - P.getY(b), P.getZ(a) - P.getZ(b));
    uvSum += Math.hypot(UV.getX(a) - UV.getX(b), UV.getY(a) - UV.getY(b));
  }
  return posSum > 0 ? uvSum / posSum : 1;
}

/**
 * The RGBA pixels of the strand texture: alpha = strand height (0..1) in small round tufts, rgb = per-strand brightness.
 * Seeded, so every run (and the asset tool's PNG export) gives the same image; tiles seamlessly.
 */
export function strandPixels(size = 128) {
  const data = new Uint8Array(size * size * 4);
  let seed = 0x2f6e2b1;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  // A low floor of alpha everywhere: dense styles (density near 1) fill the gaps between tufts in their first layer.
  for (let i = 0; i < size * size; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 200; data[i * 4 + 3] = 51; }
  for (let s = 0; s < 2600; s++) {
    const cx = random() * size, cy = random() * size, r = 0.9 + random() * 1.1;
    const height = 0.25 + 0.75 * random(), shade = 150 + Math.floor(105 * random());
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const d = Math.hypot(dx + 0.5 - (cx % 1), dy + 0.5 - (cy % 1));
      if (d > r) continue;
      const x = (Math.floor(cx) + dx + size) % size, y = (Math.floor(cy) + dy + size) % size, o = (y * size + x) * 4;
      const a = Math.round(255 * height * (1 - 0.35 * d / r));
      if (a > data[o + 3]) { data[o + 3] = a; data[o] = data[o + 1] = data[o + 2] = shade; }
    }
  }
  return data;
}

let strands = null;
/** The strand texture every facial-hair shell shares (strandPixels, 128 px), generated once. */
export function strandTexture() {
  if (strands) return strands;
  const size = 128;
  strands = new THREE.DataTexture(strandPixels(size), size, size, THREE.RGBAFormat);
  strands.wrapS = strands.wrapT = THREE.RepeatWrapping;
  strands.magFilter = THREE.LinearFilter;
  strands.minFilter = THREE.LinearMipmapLinearFilter;
  strands.generateMipmaps = true;
  strands.colorSpace = THREE.SRGBColorSpace;
  strands.name = 'cc-strands';
  strands.needsUpdate = true;
  return strands;
}
