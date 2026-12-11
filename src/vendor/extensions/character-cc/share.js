// GameSystems character-cc extension: parse once, instance many. Source of truth: GameSystems/extensions/character-cc.
// Every character used to run its own GLTFLoader over base_body.glb and every garment and hair GLB, so each rig held its own
// copy of the vertex data, the 92 slider morph targets (CPU) and, once drawn, three.js's morph texture (a float texture
// plus its CPU copy): about 110 MB per rig. Now:
//   - each GLB is parsed once per URL (loadTemplate) and stays cached as a template that is never drawn;
//   - a character's meshes are instances: their own BufferGeometry over the template's attribute objects (one GPU buffer
//     per attribute for every character), their own index (clothing coverage hides body zones per character), cloned
//     materials (colours are per character) sharing the template's textures;
//   - 'baked' instances (NPCs) get the slider morphs baked into their own position and normal; they carry no morph
//     targets, so three.js builds no morph texture for them. 'live' instances (the player: wardrobe and slider UI) keep
//     the template's morph targets.
//   - template textures are ref-counted (retainShared/releaseShared): the last character that lets go frees their GPU
//     copy; the template keeps the image, so a later character uploads it again.
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

const templates = new Map();
const sharedResources = new WeakSet(), sharedSources = new WeakSet(), counts = new WeakMap();
const sourceOf = new WeakMap(), bakedOf = new WeakMap();

/** Marks a template resource (texture) as shared: owners retain and release it instead of disposing it. */
export function markShared(resource) {
  if (!resource) return resource;
  sharedResources.add(resource);
  if (resource.source) sharedSources.add(resource.source);
  return resource;
}
export const isShared = resource => sharedResources.has(resource);
export const isSharedSource = source => sharedSources.has(source);
export function retainShared(resource) { counts.set(resource, (counts.get(resource) ?? 0) + 1); }
/** Drops one user; the last one frees the GPU copy (never the image: the template keeps it for the next character). */
export function releaseShared(resource) {
  const left = (counts.get(resource) ?? 0) - 1;
  counts.set(resource, Math.max(0, left));
  if (left <= 0) resource.dispose?.();
}
/** Characters currently holding a shared resource (tests, memory reports). */
export const sharedUsers = resource => counts.get(resource) ?? 0;

function markTextures(root) {
  root.traverse(object => {
    for (const material of [].concat(object.material ?? [])) {
      for (const value of Object.values(material ?? {})) if (value?.isTexture) markShared(value);
    }
  });
}

/**
 * The parsed glTF at `href`, parsed once (a failed load is not cached). `load(href)` resolves to a GLTFLoader result.
 * The template is never drawn and never changed by a character, except for prepareParts() (once).
 */
export function loadTemplate(href, load) {
  let entry = templates.get(href);
  if (!entry) {
    entry = Promise.resolve().then(() => load(href)).then(gltf => {
      markTextures(gltf.scene);
      const texture = gltf.parser?.getDependency?.bind(gltf.parser);
      // Textures the character fetches later (skin regions, cloth masks) are template textures too.
      return { gltf, texture: index => Promise.resolve(texture?.('texture', index)).then(markShared) };
    });
    templates.set(href, entry);
    entry.catch(() => { if (templates.get(href) === entry) templates.delete(href); });
  }
  return entry;
}
/** Forgets every cached template (tests; a game that changes its asset folder). Live characters keep theirs. */
export function clearTemplates() { templates.clear(); }

const prepared = new WeakMap();
/**
 * Once per template: remaps the skin indices of `meshes` to `skeleton`'s bone order by bone name (bindToSkeleton), so
 * every instance binds straight to its character's body skeleton. Returns the missing bone names of the first call.
 */
export function prepareParts(key, meshes, skeleton, bindMatrix, bindToSkeleton) {
  if (prepared.has(key)) return prepared.get(key);
  const missing = [];
  for (const mesh of meshes) {
    mesh.morphTargetInfluences?.fill(0);
    missing.push(...bindToSkeleton(mesh, skeleton, bindMatrix).missing);
  }
  prepared.set(key, missing);
  return missing;
}

/**
 * A character's own geometry over `source` (a template geometry): same attribute objects (shared CPU and GPU data), own
 * index and groups. With `influences` (morph index -> weight) the morph targets are baked into an own position and
 * normal and the geometry has none; without, it keeps the template's morph targets (live morphs).
 */
export function instanceGeometry(source, influences = null) {
  const geometry = new THREE.BufferGeometry();
  geometry.name = source.name;
  for (const [name, attribute] of Object.entries(source.attributes)) geometry.setAttribute(name, attribute);
  geometry.setIndex(source.index);
  for (const group of source.groups) geometry.addGroup(group.start, group.count, group.materialIndex);
  geometry.drawRange.start = source.drawRange.start; geometry.drawRange.count = source.drawRange.count;
  geometry.boundingBox = source.boundingBox?.clone() ?? null;
  geometry.boundingSphere = source.boundingSphere?.clone() ?? null;
  geometry.userData = { ...source.userData };
  sourceOf.set(geometry, source);
  if (influences) {
    const baked = bakeMorphs(source, influences);
    for (const [name, array] of Object.entries(baked)) {
      geometry.setAttribute(name, new THREE.BufferAttribute(array, source.attributes[name].itemSize));
    }
    bakedOf.set(geometry, influences.slice());
  } else {
    geometry.morphAttributes = source.morphAttributes;
    geometry.morphTargetsRelative = source.morphTargetsRelative;
  }
  return geometry;
}
/** True when `geometry` is an instance with baked morphs. */
export const isBaked = geometry => bakedOf.has(geometry);
/** The template geometry an instance geometry was made from (or null). */
export const templateOf = geometry => sourceOf.get(geometry) ?? null;

/** Re-bakes an instance geometry at new influences, in place (same attributes, so no new GPU buffers). */
export function rebake(geometry, influences) {
  const source = sourceOf.get(geometry), last = bakedOf.get(geometry);
  if (!source || !last) return false;
  if (last.length === influences.length && last.every((w, i) => w === influences[i])) return false;
  const baked = bakeMorphs(source, influences);
  for (const [name, array] of Object.entries(baked)) {
    const attribute = geometry.attributes[name];
    attribute.array.set(array); attribute.needsUpdate = true;
  }
  bakedOf.set(geometry, influences.slice());
  geometry.boundingSphere = null; geometry.boundingBox = null;
  return true;
}

/**
 * Frees an instance geometry without touching what it shares with its template: the shared attributes, index and morph
 * targets are taken off first, so three.js only deletes the GPU buffers this character owns.
 */
export function disposeInstanceGeometry(geometry) {
  const source = sourceOf.get(geometry);
  if (source) {
    for (const name of Object.keys(geometry.attributes)) if (geometry.attributes[name] === source.attributes[name]) geometry.deleteAttribute(name);
    if (geometry.index === source.index) geometry.index = null;
    if (geometry.morphAttributes === source.morphAttributes) geometry.morphAttributes = {};
  }
  geometry.dispose();
}

const floats = attribute => {
  if (!attribute.isInterleavedBufferAttribute && !attribute.normalized && attribute.array instanceof Float32Array) return attribute.array;
  const out = new Float32Array(attribute.count * attribute.itemSize);
  for (let i = 0; i < attribute.count; i++) for (let c = 0; c < attribute.itemSize; c++) out[i * attribute.itemSize + c] = attribute.getComponent(i, c);
  return out;
};

/**
 * Position and normal (Float32Arrays) of `geometry` with its morph targets applied at `influences` (morph index ->
 * weight; zero weights cost nothing). Relative (glTF) and absolute targets; baked normals are renormalised.
 * Returns {} when the geometry has no morph targets.
 */
export function bakeMorphs(geometry, influences) {
  const out = {};
  for (const name of ['position', 'normal']) {
    const base = geometry.attributes[name], list = geometry.morphAttributes?.[name];
    if (!base || !list?.length) continue;
    const rest = floats(base), values = rest.slice();
    list.forEach((target, t) => {
      const w = influences[t] ?? 0;
      if (!w) return;
      const delta = floats(target);
      if (geometry.morphTargetsRelative) for (let i = 0; i < values.length; i++) values[i] += w * delta[i];
      else for (let i = 0; i < values.length; i++) values[i] += w * (delta[i] - rest[i]);
    });
    if (name === 'normal') for (let i = 0; i < values.length; i += 3) {
      const l = Math.hypot(values[i], values[i + 1], values[i + 2]) || 1;
      values[i] /= l; values[i + 1] /= l; values[i + 2] /= l;
    }
    out[name] = values;
  }
  return out;
}

/** Influence array (morph index order) of a template mesh for { morphName: weight }. */
export function influencesFor(mesh, byName) {
  const dictionary = mesh.morphTargetDictionary ?? {}, out = new Array(mesh.morphTargetInfluences?.length ?? 0).fill(0);
  for (const [name, w] of Object.entries(byName)) { const i = dictionary[name]; if (i !== undefined) out[i] = w; }
  return out;
}

/** Materials of a template mesh, cloned for one character (textures stay shared). */
export const cloneMaterials = material => (Array.isArray(material) ? material.map(m => m.clone()) : material.clone());

/**
 * One character's copy of a template mesh: its own geometry (baked at `influences` or live), cloned materials, bound to
 * `skeleton`. A baked instance has no morph targets (morphTargetInfluences/Dictionary undefined).
 */
export function instanceMesh(template, skeleton, bindMatrix, influences = null) {
  const mesh = template.clone();
  mesh.geometry = instanceGeometry(template.geometry, influences);
  mesh.material = cloneMaterials(template.material);
  if (influences) { mesh.morphTargetInfluences = undefined; mesh.morphTargetDictionary = undefined; }
  else mesh.morphTargetInfluences?.fill(0);
  templateMeshOf.set(mesh, template);
  if (skeleton) mesh.bind(skeleton, bindMatrix ?? mesh.bindMatrix);
  return mesh;
}
const templateMeshOf = new WeakMap();
/** The template mesh an instance mesh was made from (or null). */
export const templateMesh = mesh => templateMeshOf.get(mesh) ?? null;

/**
 * One character's copy of a template scene with skinned meshes (the body GLB): SkeletonUtils.clone for the bones, then
 * every skinned mesh gets instance geometry and materials and is bound to ONE skeleton with its own bind inverses
 * (Skeleton.clone shares the boneInverses matrices, and applySkeleton rewrites them per character).
 * `influencesOf(templateMesh)` returns the bake influences or null (live). Returns { root, meshes } (meshes in template
 * traversal order, `body` the one whose skeleton they share).
 */
export function instanceScene(templateRoot, templateBody, influencesOf) {
  const root = cloneSkinned(templateRoot);
  const pairs = [];
  const sources = [], clones = [];
  templateRoot.traverse(o => sources.push(o));
  root.traverse(o => clones.push(o));
  sources.forEach((source, i) => { if (source.isSkinnedMesh) pairs.push([source, clones[i]]); });
  const bodyClone = pairs.find(([source]) => source === templateBody)?.[1];
  if (!bodyClone) throw new Error('instanceScene: the body mesh is not in the template');
  const skeleton = new THREE.Skeleton(bodyClone.skeleton.bones, templateBody.skeleton.boneInverses.map(m => m.clone()));
  const meshes = [];
  for (const [source, mesh] of pairs) {
    const influences = influencesOf(source);
    mesh.geometry = instanceGeometry(source.geometry, influences);
    mesh.material = cloneMaterials(source.material);
    if (influences) { mesh.morphTargetInfluences = undefined; mesh.morphTargetDictionary = undefined; }
    else mesh.morphTargetInfluences?.fill(0);
    templateMeshOf.set(mesh, source);
    mesh.bind(skeleton, bodyClone.bindMatrix);
    meshes.push(mesh);
  }
  return { root, meshes, body: bodyClone };
}
