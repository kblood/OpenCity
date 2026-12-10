import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { instancedLampMaterial, lampChannel } from './lamp-batches.js';
import { MeshoptSimplifier, simplifyTriangles } from '../lod/index.js';
import { createVehiclePivots } from './pivots.js';

// Instanced rendering of the static and rigid-pivot parts of every visible vehicle (one draw per material instead of one per mesh).
// The batching rules below are a contract with the model exports: paint is tinted per instance, lamp channels share one emission
// per car, wheels and steering knuckles ride the pivot texture, glass keeps its own transparent material.
export const PAINT_MATERIALS = Object.freeze(['Paint', 'Paint_DeepPetrol_MetallicClearcoat']);
const paint = material => PAINT_MATERIALS.includes(material.name);
const housing = material => !paint(material) && !material.name.startsWith('Lamp_') && !material.emissiveMap &&
  (!material.emissive || material.emissive.getHex() === 0);
const wheel = name => /^(?:Wheel|Steer)_(?:FL|FR|RL|RR)$/.test(name);
const cargo = name => name === 'Cargo' || name === 'CargoVolume';
const RESERVE = 8;
const layout = geometry => JSON.stringify([Boolean(geometry.index), Object.entries(geometry.attributes)
  .map(([name, attribute]) => [name, attribute.itemSize, attribute.normalized,
    (attribute.array ?? attribute.data.array).constructor.name]).sort()]);

// A mirrored node renders with flipped winding. Bake the mirror into the vertices and reverse each triangle to match.
function bake(geometry, transform) {
  const baked = geometry.clone().applyMatrix4(transform);
  if (transform.determinant() >= 0) return baked;
  const { index } = baked;
  if (index) {
    const array = index.array;
    for (let i = 0; i < array.length; i += 3) [array[i + 1], array[i + 2]] = [array[i + 2], array[i + 1]];
    index.needsUpdate = true;
  } else {
    for (const attribute of Object.values(baked.attributes)) {
      const { array, itemSize } = attribute;
      for (let i = 0; i + 2 < attribute.count; i += 3) {
        for (let k = 0; k < itemSize; k++) {
          const a = (i + 1) * itemSize + k, b = (i + 2) * itemSize + k;
          [array[a], array[b]] = [array[b], array[a]];
        }
      }
    }
  }
  return baked;
}

// L1-perf merged far level: every opaque, rigid or wheel-borne part of a car's far mesh level (not the lamp channels, not the
// glass) in ONE geometry and one draw per model, with each part's material look carried per vertex (base colour, roughness,
// metalness, paint mask, clearcoat). One shared physical material reads them back, so a far car keeps the colours, sheen and
// clearcoat of its parts and the paint tint of its instance; what it drops is what a far level cannot show (normal, AO and
// colour maps). The parts are simplified again on the way in (`MERGED_TRIANGLES` per car, `MERGED_ERROR` metres at most).
export const MERGED_TRIANGLES = 8000;
export const MERGED_ERROR = 0.025;
const white = new THREE.Color(1, 1, 1);

function floatAttribute(attribute) {
  const { count, itemSize } = attribute;
  const out = new Float32Array(count * itemSize);
  const get = [attribute.getX, attribute.getY, attribute.getZ, attribute.getW].slice(0, itemSize).map(fn => fn.bind(attribute));
  for (let i = 0; i < count; i++) for (let c = 0; c < itemSize; c++) out[i * itemSize + c] = get[c](i);
  return new THREE.BufferAttribute(out, itemSize);
}

// One part as the merged layout: float position and normal, a 32-bit index, the look of `material` in every vertex.
function surfaceGeometry(geometry, material, slot, ratio) {
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  const position = floatAttribute(geometry.attributes.position), normal = floatAttribute(geometry.attributes.normal);
  const count = position.count;
  let indices = geometry.index ? Uint32Array.from({ length: geometry.index.count }, (_, i) => geometry.index.getX(i))
    : Uint32Array.from({ length: count }, (_, i) => i);
  if (ratio < 1 && MeshoptSimplifier.supported !== false) {
    try {
      indices = simplifyTriangles(MeshoptSimplifier, { positions: position.array, normals: normal.array, indices, ratio,
        error: MERGED_ERROR, normalWeight: 0.4, keepBelow: 24, weldPositions: true, flags: ['Permissive', 'Prune', 'ErrorAbsolute'] }).indices;
    } catch { /* the simplifier is not ready: the part goes in at its file's level */ }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', position);
  out.setAttribute('normal', normal);
  out.setIndex(new THREE.BufferAttribute(indices, 1));
  const tinted = paint(material);
  const base = tinted ? white : material.color ?? white;
  const colors = new Float32Array(count * 3), surface = new Float32Array(count * 3), coat = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = base.r; colors[i * 3 + 1] = base.g; colors[i * 3 + 2] = base.b;
    surface[i * 3] = material.roughness ?? 1; surface[i * 3 + 1] = material.metalness ?? 0; surface[i * 3 + 2] = tinted ? 1 : 0;
    coat[i * 2] = material.clearcoat ?? 0; coat[i * 2 + 1] = material.clearcoatRoughness ?? 0;
  }
  out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  out.setAttribute('carSurface', new THREE.BufferAttribute(surface, 3));
  out.setAttribute('carCoat', new THREE.BufferAttribute(coat, 2));
  out.setAttribute('vehiclePivot', new THREE.BufferAttribute(new Uint8Array(count).fill(slot), 1));
  geometry.dispose();
  return out;
}

// The merged level's shared look: per-vertex colour (times the instance's paint where the paint mask is set), roughness,
// metalness and clearcoat. `pivotPool` (the model's wheel anchors) moves the wheel-borne vertices.
function mergedMaterial(base, pivotPool) {
  const material = pivotPool ? pivotPool.material(base) : base.clone();
  const pivots = pivotPool ? material.onBeforeCompile : null;
  material.customProgramCacheKey = () => (pivotPool ? 'vehicle-merged-pivots' : 'vehicle-merged');
  material.onBeforeCompile = (shader, renderer) => {
    pivots?.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 carSurface;
        attribute vec2 carCoat;
        varying vec3 vCarSurface;
        varying vec2 vCarCoat;
      `)
      .replace('#include <color_vertex>', `
        ${THREE.ShaderChunk.color_vertex.replace('vColor.xyz *= instanceColor.xyz;', 'vColor.xyz *= mix(vec3(1.0), instanceColor.xyz, carSurface.z);')}
        vCarSurface = carSurface;
        vCarCoat = carCoat;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vCarSurface;
        varying vec2 vCarCoat;
      `)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = vCarSurface.x;
      `)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        metalnessFactor = vCarSurface.y;
      `)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat = vCarCoat.x;
          material.clearcoatRoughness = clamp(vCarCoat.y, 0.0525, 1.0);
        #endif
      `);
  };
  return material;
}

// The base of a model's merged material: the scene lighting of its paint (environment map and intensity), clearcoat on.
function mergedBase(materials) {
  const lit = materials.find(material => material.envMap) ?? materials.find(paint) ?? materials[0];
  return new THREE.MeshPhysicalMaterial({ name: 'Vehicle merged', vertexColors: true, color: 0xffffff, roughness: 1, metalness: 1,
    clearcoat: 1, clearcoatRoughness: 0, envMap: lit?.envMap ?? null, envMapIntensity: lit?.envMapIntensity ?? 1 });
}

const matrix = new Float32Array(16);
const color = new Float32Array(3);

function writeInstance(attribute, index, values) {
  const { array, itemSize } = attribute;
  const offset = index * itemSize;
  for (let i = 0; i < itemSize; i++) {
    if (array[offset + i] === values[i]) continue;
    array.set(values, offset);
    attribute.addUpdateRange(offset, itemSize);
    return true;
  }
  return false;
}

function makeInstances({ geometry, material, tinted, lamp }, capacity) {
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = 'Vehicle batches';
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldAutoUpdate = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceMatrix.onUpload(() => mesh.instanceMatrix.clearUpdateRanges());
  if (tinted || lamp) {
    mesh.setColorAt(0, new THREE.Color());
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor.onUpload(() => mesh.instanceColor.clearUpdateRanges());
  }
  return mesh;
}

// L1-perf multi-draw: parts of different models and mesh levels whose materials look the same draw as one BatchedMesh (one
// multi-draw per look) instead of one instanced draw per model, level and material. A material joins a pool only when it is
// plain data (no shader hook of its own), so pooling can never change how a part shades.
const POOLED = ['color', 'emissive', 'emissiveIntensity', 'roughness', 'metalness', 'opacity', 'transparent', 'side', 'alphaTest',
  'depthWrite', 'depthTest', 'vertexColors', 'flatShading', 'envMapIntensity', 'clearcoat', 'clearcoatRoughness', 'sheen', 'ior',
  'specularIntensity', 'specularColor', 'transmission', 'map', 'normalMap', 'normalScale', 'roughnessMap', 'metalnessMap', 'aoMap',
  'aoMapIntensity', 'emissiveMap', 'alphaMap', 'bumpMap', 'bumpScale', 'lightMap', 'polygonOffset', 'polygonOffsetFactor',
  'polygonOffsetUnits', 'blending', 'forceSinglePass'];
// MEM-1: a pool starts at the size its first part needs (rounded up to a power of two, at least POOL_MIN_VERTICES) and doubles
// as parts join. A fixed 64 K-vertex start cost every look ~2.5 MB of CPU arrays plus the same again on the GPU, mostly empty:
// ~80 looks held ~230 MB of reserve on the JS heap alone.
const POOL_MIN_VERTICES = 1 << 12;
const POOL_INSTANCES = 64;
const poolSize = count => 2 ** Math.ceil(Math.log2(Math.max(POOL_MIN_VERTICES, count)));

function poolKey(material, tinted, geometry) {
  if (Object.hasOwn(material, 'onBeforeCompile') || Object.hasOwn(material, 'customProgramCacheKey')) return null;
  if (!material.isMeshStandardMaterial) return null;
  const values = POOLED.map(key => {
    const value = material[key];
    return value?.isTexture ? value.uuid : value?.isColor ? value.getHex() : value?.isVector2 ? value.toArray() : value ?? null;
  });
  return JSON.stringify([material.type, tinted, values, layout(geometry)]);
}

function makePool(material, tinted, geometry) {
  // Its own copy of the material (same look, same program): a material shared with an InstancedMesh or a plain mesh would
  // flip its program between the batching and instancing variants on every draw (three re-derives the program each time).
  const maxVertices = poolSize(geometry.attributes.position.count);
  const maxIndices = poolSize(Math.max(maxVertices * 2, geometry.index?.count ?? 0));
  const mesh = new THREE.BatchedMesh(POOL_INSTANCES, maxVertices, maxIndices, material.clone());
  mesh.name = 'Vehicle batches';
  mesh.frustumCulled = false;
  mesh.perObjectFrustumCulled = false; // the cars are culled before they reach the pool
  mesh.sortObjects = false;
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldAutoUpdate = false;
  return { mesh, tinted, vertices: 0, indices: 0, maxVertices, maxIndices, instances: 0,
    shown: 0, geometryAt: [], used: [] };
}

// Adds `geometry` to the pool's buffers (growing them as needed) and returns its id in the BatchedMesh.
function poolGeometry(pool, geometry) {
  const vertices = geometry.attributes.position.count, indices = geometry.index?.count ?? 0;
  if (pool.vertices + vertices > pool.maxVertices || pool.indices + indices > pool.maxIndices) {
    while (pool.vertices + vertices > pool.maxVertices) pool.maxVertices *= 2;
    while (pool.indices + indices > pool.maxIndices) pool.maxIndices *= 2;
    pool.mesh.setGeometrySize(pool.maxVertices, pool.maxIndices);
  }
  pool.vertices += vertices;
  pool.indices += indices;
  return pool.mesh.addGeometry(geometry);
}

const poolMatrix = new THREE.Matrix4(), poolColor = new THREE.Color();

function sameValues(a, b) {
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * @param scene The scene whose `onBeforeRender` collects the visible vehicles and writes the instance buffers.
 * @param options `enabled` false installs no hook (the per-mesh path draws everything); `sharedPivots` merges the moving pivots of
 *   several parts into one draw; `sharedLamps` shares the lamp channels. All three default on. `multiDraw` (off by default) draws
 *   the rigid parts of every model and mesh level that share a material look as one BatchedMesh multi-draw.
 */
export function createVehicleBatches(scene, { enabled = true, sharedPivots = true, sharedLamps = true, multiDraw = false } = {}) {
  const templates = new WeakMap(), batches = new Set(), cars = new Set(), visibleBatches = new Set();
  const pools = new Map(), activePools = new Set(); // multiDraw: pool key -> pool
  const pivotPools = new Set(), activePivots = new Set();
  const frustum = new THREE.Frustum(), projection = new THREE.Matrix4(), sphere = new THREE.Sphere();
  const batchMaterials = new Map(), lampMaterials = new Map(), glassGeometries = new Set();
  // Roots that may stop their matrix walk once this frame's scene update has walked them (see `settle`).
  const settling = new Set();
  const beforeRender = scene.onBeforeRender;

  // The renderer has updated both the scene and camera matrices at this point.
  function render(renderer, targetScene, camera, target) {
    beforeRender.call(this, renderer, targetScene, camera, target);
    for (const root of settling) root.matrixWorldAutoUpdate = false;
    settling.clear();
    if (!cars.size) return;
    for (const batch of visibleBatches) batch.instances.length = 0;
    frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const car of cars) {
      if (!car.root.visible || !frustum.intersectsSphere(sphere.copy(car.bounds).applyMatrix4(car.root.matrixWorld))) continue;
      if (car.pivotPool) {
        car.pivotPool.cars.push(car);
        activePivots.add(car.pivotPool);
      }
      for (const part of car.parts) {
        part.batch.instances.push(part);
        visibleBatches.add(part.batch);
      }
    }
    for (const pivots of activePivots) pivots.update();
    activePivots.clear();
    for (const batch of visibleBatches) {
      const { instances, tinted, lamp } = batch;
      if (batch.pool) {
        if (instances.length) activePools.add(batch.pool);
        else visibleBatches.delete(batch);
        continue;
      }
      let mesh = batch.mesh;
      if (!instances.length) {
        if (mesh) mesh.visible = false;
        visibleBatches.delete(batch);
        continue;
      }
      if (!mesh || instances.length > mesh.instanceMatrix.count) {
        if (mesh) { mesh.removeFromParent(); mesh.dispose(); }
        const capacity = Math.max(instances.length, (mesh?.instanceMatrix.count ?? RESERVE / 2) * 2);
        mesh = batch.mesh = makeInstances(batch, capacity);
      }
      if (mesh.parent !== scene) scene.add(mesh);
      mesh.count = instances.length;
      mesh.visible = true;
      let matricesChanged = false, colorsChanged = false;
      for (let i = 0; i < instances.length; i++) {
        const instance = instances[i];
        matrix.set(instance.anchor.matrixWorld.elements);
        matricesChanged = writeInstance(mesh.instanceMatrix, i, matrix) || matricesChanged;
        if (tinted) {
          instance.color.toArray(color);
          colorsChanged = writeInstance(mesh.instanceColor, i, color) || colorsChanged;
        }
        if (lamp) {
          const { emissive, emissiveIntensity } = instance.lamp;
          color[0] = emissive.r * emissiveIntensity;
          color[1] = emissive.g * emissiveIntensity;
          color[2] = emissive.b * emissiveIntensity;
          colorsChanged = writeInstance(mesh.instanceColor, i, color) || colorsChanged;
        }
      }
      if (matricesChanged) mesh.instanceMatrix.needsUpdate = true;
      if (colorsChanged) mesh.instanceColor.needsUpdate = true;
    }
    for (const pool of pools.values()) if (!activePools.has(pool) && pool.shown) drawPool(pool);
    for (const pool of activePools) drawPool(pool);
    activePools.clear();
  }

  // Writes one pool's instances for this frame: instance i draws the i-th visible part of any of the pool's batches.
  function drawPool(pool) {
    const { mesh, geometryAt } = pool;
    let count = 0;
    for (const batch of pool.batches) for (const instance of batch.instances) {
      if (count >= pool.instances) {
        if (pool.instances >= mesh.maxInstanceCount) mesh.setInstanceCount(mesh.maxInstanceCount * 2);
        mesh.addInstance(batch.geometryId);
        if (pool.tinted) mesh.setColorAt(pool.instances, instance.color); // creates the colour texture with the first instance
        geometryAt[pool.instances] = batch.geometryId;
        pool.used[pool.instances] = false;
        pool.instances++;
      }
      if (geometryAt[count] !== batch.geometryId) {
        mesh.setGeometryIdAt(count, batch.geometryId);
        mesh._visibilityChanged = true; // three r170's setGeometryIdAt leaves the multi-draw list stale
        geometryAt[count] = batch.geometryId;
      }
      // Write only what moved (compared at the texture's float precision), so a parked street uploads nothing.
      matrix.set(instance.anchor.matrixWorld.elements);
      if (!sameValues(mesh.getMatrixAt(count, poolMatrix).elements, matrix)) mesh.setMatrixAt(count, poolMatrix.fromArray(matrix));
      if (pool.tinted) {
        instance.color.toArray(color);
        const { r, g, b } = mesh.getColorAt(count, poolColor);
        if (r !== color[0] || g !== color[1] || b !== color[2]) mesh.setColorAt(count, poolColor.fromArray(color));
      }
      if (!pool.used[count]) { mesh.setVisibleAt(count, true); pool.used[count] = true; }
      count++;
    }
    for (let i = count; i < pool.shown; i++) if (pool.used[i]) { mesh.setVisibleAt(i, false); pool.used[i] = false; }
    pool.shown = count;
    mesh.visible = count > 0;
    if (count && mesh.parent !== scene) scene.add(mesh);
  }

  // Full-detail lamp materials outside the shared channels keep their own meshes for per-car emission changes.
  function template(source, simplified, fullDetail = false, merged = false) {
    if (!templates.has(source)) templates.set(source, new Map());
    const variants = templates.get(source);
    merged &&= !fullDetail;
    const variant = fullDetail ? 'full' : `${simplified ? 'simplified' : 'standard'}${merged ? '+merged' : ''}`;
    if (variants.has(variant)) return variants.get(variant);
    source.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(source).getBoundingSphere(new THREE.Sphere());
    bounds.radius += 0.6; // Allow for steering and suspension at the edge of the frustum.
    const byAnchor = new Map(), lamps = new Map(), glassGroups = new Map(), omitted = [], mergedParts = [];
    const inverse = new THREE.Matrix4(), transform = new THREE.Matrix4();
    source.traverseVisible(node => {
      const { geometry, material } = node;
      if (!node.isMesh || node.isSkinnedMesh || node.morphTargetInfluences || node.children.length ||
        !material?.isMaterial || material.transmission || node.castShadow || node.receiveShadow ||
        !geometry.attributes.position || geometry.groups.length || geometry.drawRange.count !== Infinity) return;
      const clear = material.transparent;
      let anchor = source, channel = null, inLamp = false;
      for (let parent = node; parent !== source; parent = parent.parent) {
        if (cargo(parent.name) || parent.layers.mask !== 1) return;
        if (parent.name.startsWith('Lamp_')) {
          if (clear) return;
          inLamp = true;
          // The channel is named by the lamp node, which for a multi-primitive lamp (lens plus housing) is the parent group
          // of the primitive meshes (`Lamp_Tail_L` over `Lamp_Tail_L_1`, `Lamp_Tail_L_2`).
          channel ||= sharedLamps && material.isMeshStandardMaterial && lampChannel(parent.name);
        }
        if (anchor === source && wheel(parent.name)) anchor = parent;
      }
      // A dull housing inside a lamp assembly (trim, rubber) never changes with the lamp state.
      if (inLamp && !channel && !housing(material)) return;
      channel ||= null;
      if (material.name.startsWith('Lamp_LED') && node.name.startsWith('Aster_')) {
        if (!sharedLamps || !material.isMeshStandardMaterial) return;
        channel ??= 'legacy';
      }
      if (channel && anchor !== source) return;
      if (clear && !fullDetail && anchor !== source) return;
      // Near (full-detail) panes keep their own transparent material, but one mesh per car and material replaces one draw per
      // pane. Further out they are instanced like the rest of the body: one draw per model, level and material for every car
      // instead of one per car, and far panes of different cars seldom overlap enough for their order to show.
      if (clear && fullDetail) {
        if (anchor !== source) return;
        transform.multiplyMatrices(inverse.copy(source.matrixWorld).invert(), node.matrixWorld);
        const determinant = transform.determinant();
        if (!determinant || determinant < 0 && geometry.attributes.tangent) return;
        const key = `${material.id}:${node.renderOrder}:${layout(geometry)}`;
        if (!glassGroups.has(key)) glassGroups.set(key, { material, renderOrder: node.renderOrder, nodes: [], geometries: [] });
        const group = glassGroups.get(key);
        group.nodes.push(node.name);
        group.geometries.push(bake(geometry, transform));
        return;
      }
      if (fullDetail && !channel && material.name.startsWith('Lamp_')) return;
      if (simplified && /^Wheel_[FR][LR]__Cavity_Black$/.test(node.name)) {
        // The released Aster low export still contains the detailed wheel cavity assembly.
        // At long range the separate tire, wheel barrel, rotor and rim fill this silhouette.
        omitted.push(node.name);
        return;
      }
      transform.multiplyMatrices(inverse.copy(anchor.matrixWorld).invert(), node.matrixWorld);
      const determinant = transform.determinant();
      if (!determinant || determinant < 0 && geometry.attributes.tangent) return;
      if (merged && !channel && !clear) {
        mergedParts.push({ anchor, name: node.name, material, geometry: bake(geometry, transform) });
        return;
      }
      const key = `${material.id}:${layout(geometry)}${channel ? ':' + channel : ''}`;
      if (!channel && !byAnchor.has(anchor)) byAnchor.set(anchor, new Map());
      const groups = channel ? lamps : byAnchor.get(anchor);
      if (!groups.has(key)) groups.set(key, { material, nodes: [], geometries: [] });
      const group = groups.get(key);
      group.nodes.push(node.name);
      group.geometries.push(bake(geometry, transform));
    });
    const sharedGroups = new Map(), anchors = new Map();
    if (sharedPivots) for (const [anchor, groups] of byAnchor) {
      for (const [key, group] of groups) {
        if (!group.material.isMeshStandardMaterial || group.material.displacementMap) continue;
        if (!sharedGroups.has(key)) sharedGroups.set(key, []);
        sharedGroups.get(key).push({ anchor, groups, group });
      }
    }
    const combined = [...sharedGroups].filter(([, groups]) => groups.length > 1);
    for (const [, groups] of combined) for (const { anchor } of groups) {
      if (anchor !== source && !anchors.has(anchor)) anchors.set(anchor, anchors.size + 1);
    }
    for (const { anchor } of mergedParts) if (anchor !== source && !anchors.has(anchor)) anchors.set(anchor, anchors.size + 1);
    const pivotPool = anchors.size ? createVehiclePivots([...anchors.keys()].map(anchor => anchor.name)) : null;
    if (pivotPool) pivotPools.add(pivotPool);
    const parts = [], pivotMaterials = new Map();
    function addPart(anchor, material, nodes, geometries, { movesPivots = false, lamp = false, merge = false } = {}) {
      const geometry = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries);
      if (geometries.length > 1) for (const part of geometries) part.dispose();
      if (!geometry) return;
      const tinted = merge || !lamp && paint(material);
      const materials = lamp ? lampMaterials : movesPivots ? pivotMaterials : batchMaterials;
      if (!materials.has(material)) {
        // Keep ordinary, rigid-instance and moving-pivot shader state independent.
        const instanced = merge ? mergedMaterial(material, movesPivots ? pivotPool : null) : lamp ? instancedLampMaterial(material)
          : movesPivots ? pivotPool.material(material) : material.clone();
        if (merge) material.dispose(); // the base was made for this template alone
        if (tinted) instanced.color.set(0xffffff);
        materials.set(material, instanced);
      }
      const batch = { geometry, material: materials.get(material), tinted, instances: [], lamp };
      // Rigid, unlit-hook parts pool across models and levels (a moving-pivot part reads its own car's row by instance, a lamp
      // its emission from the instance colour: both stay instanced).
      const key = multiDraw && !lamp && !movesPivots ? poolKey(batch.material, tinted, geometry) : null;
      if (key) {
        if (!pools.has(key)) pools.set(key, Object.assign(makePool(batch.material, tinted, geometry), { batches: new Set() }));
        batch.pool = pools.get(key);
        batch.pool.batches.add(batch);
        batch.geometryId = poolGeometry(batch.pool, geometry);
      }
      batches.add(batch);
      parts.push({ anchor: anchor === source ? null : anchor.name, nodes, batch });
    }
    if (mergedParts.length) {
      // One car's far level in about MERGED_TRIANGLES: every part keeps the same share of its triangles.
      const triangles = mergedParts.reduce((sum, { geometry }) => sum + (geometry.index?.count ?? geometry.attributes.position.count) / 3, 0);
      const ratio = Math.min(1, MERGED_TRIANGLES / triangles);
      const geometries = mergedParts.map(({ anchor, material, geometry }) => surfaceGeometry(geometry, material, anchors.get(anchor) ?? 0, ratio));
      addPart(source, mergedBase(mergedParts.map(({ material }) => material)), mergedParts.map(({ name }) => name), geometries,
        { movesPivots: Boolean(pivotPool), merge: true });
    }
    for (const [key, groups] of combined) {
      const nodes = [], geometries = [];
      for (const { anchor, groups: original, group } of groups) {
        original.delete(key);
        nodes.push(...group.nodes);
        for (const geometry of group.geometries) {
          const slots = new Uint8Array(geometry.attributes.position.count).fill(anchors.get(anchor) ?? 0);
          geometry.setAttribute('vehiclePivot', new THREE.BufferAttribute(slots, 1));
          geometries.push(geometry);
        }
      }
      addPart(source, groups[0].group.material, nodes, geometries, { movesPivots: true });
    }
    for (const [anchor, groups] of byAnchor) {
      for (const { material, nodes, geometries } of groups.values()) addPart(anchor, material, nodes, geometries);
    }
    for (const { material, nodes, geometries } of lamps.values()) addPart(source, material, nodes, geometries, { lamp: true });
    const glass = [];
    for (const { renderOrder, nodes, geometries } of glassGroups.values()) {
      const geometry = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries);
      if (geometries.length > 1) for (const part of geometries) part.dispose();
      if (!geometry) continue;
      geometry.computeBoundingSphere();
      glassGeometries.add(geometry);
      glass.push({ renderOrder, nodes, geometry });
    }
    const result = { bounds, parts, omitted, pivotPool, glass };
    variants.set(variant, result);
    return result;
  }

  if (enabled) scene.onBeforeRender = render;
  return {
    bind(root, source, paintColor, simplified, fullDetail, merged = false) {
      const { parts, omitted, bounds, pivotPool, glass } = template(source, simplified, fullDetail, merged);
      const tint = new THREE.Color(paintColor);
      const car = { root, bounds, pivotPool, pivots: pivotPool?.anchors.map(name => root.getObjectByName(name)), parts: [] };
      const hidden = omitted.map(name => ({ node: root.getObjectByName(name), freeze: true }));
      for (const { anchor, batch, nodes } of parts) {
        const leaves = nodes.map(name => root.getObjectByName(name));
        const lamp = batch.lamp ? leaves[0].material : null;
        // A custom binding can split a channel. Keep those original meshes and
        // their colours if the live materials cannot share one instance slot.
        if (lamp && leaves.some(node => node.material !== lamp)) continue;
        car.parts.push({ anchor: anchor ? root.getObjectByName(anchor) : root, batch, color: tint, lamp });
        // Headlight beams still read the world transforms of the authored lenses.
        hidden.push(...leaves.map(node => ({ node, freeze: !lamp })));
      }
      const panes = [];
      for (const { nodes: names, geometry, renderOrder } of glass) {
        const leaves = names.map(name => root.getObjectByName(name));
        const material = leaves[0]?.material;
        // A custom binding can retarget single panes. Keep those original meshes.
        if (!material || leaves.some(node => node?.material !== material)) continue;
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = 'Vehicle glass';
        mesh.renderOrder = renderOrder;
        panes.push(mesh);
        hidden.push(...leaves.map(node => ({ node, freeze: true })));
      }
      // A frozen leaf (drawn by its batch, never moving on its own) leaves the scene graph while the car is batched: a parked
      // car has ~120 of them, and every one was still visited by updateMatrixWorld and by each render pass's projection
      // (the camera's and the shadow map's), which with ~200 parked cars cost more CPU than drawing the city.
      const nodes = hidden.map(({ node, freeze }) => {
        return { node, freeze, parent: null, matrixAutoUpdate: node.matrixAutoUpdate, matrixWorldAutoUpdate: node.matrixWorldAutoUpdate };
      });
      // The groups that held only frozen leaves (a multi-primitive glTF mesh is a group of primitive meshes) leave the graph too:
      // what stays is the root, the wheel anchors and pivots, the lamps the beams read, and anything still drawn on its own.
      const frozen = new Set(nodes.filter(({ node, freeze }) => freeze && !node.children.length).map(({ node }) => node));
      const keep = new Set([root, ...car.parts.map(part => part.anchor), ...(car.pivots ?? [])].filter(Boolean));
      const emptied = node => {
        if (keep.has(node) || wheel(node.name) || node.isMesh || node.isLight || node.isLine || node.isPoints || node.isSprite ||
          !node.children.length) return false;
        return node.children.every(child => frozen.has(child) || emptied(child));
      };
      const shells = [];
      root.traverse(node => { if (node !== root && !emptied(node.parent ?? root) && emptied(node)) shells.push({ node, parent: null }); });
      let active = false;
      return enabled => {
        if (active === enabled) return;
        active = enabled;
        if (enabled) {
          for (const entry of nodes) {
            const { node, freeze } = entry;
            node.layers.disable(0);
            if (freeze) {
              node.matrixAutoUpdate = node.matrixWorldAutoUpdate = false;
              if (!node.children.length && node.parent) {
                entry.parent = node.parent;
                node.parent.remove(node);
              }
            }
          }
          for (const shell of shells) {
            shell.parent = shell.node.parent;
            shell.parent?.remove(shell.node);
          }
          for (const mesh of panes) root.add(mesh);
          cars.add(car);
        } else {
          for (const shell of shells) {
            shell.parent?.add(shell.node);
            shell.parent = null;
          }
          for (const entry of nodes) {
            const { node, matrixAutoUpdate, matrixWorldAutoUpdate } = entry;
            if (entry.parent) {
              entry.parent.add(node);
              entry.parent = null;
            }
            node.layers.enable(0);
            node.matrixAutoUpdate = matrixAutoUpdate;
            node.matrixWorldAutoUpdate = matrixWorldAutoUpdate;
          }
          for (const mesh of panes) mesh.removeFromParent();
          cars.delete(car);
          if (!cars.size) {
            for (const batch of visibleBatches) {
              batch.instances.length = 0;
              if (batch.mesh) batch.mesh.visible = false;
            }
            visibleBatches.clear();
            for (const pool of pools.values()) drawPool(pool);
          }
        }
      };
    },
    /**
     * A batched car that does not move: its root is walked by this frame's scene update, then skipped until `settle(root, false)`
     * (its parts are drawn from matrices that cannot change while it stands still).
     */
    settle(root, still) {
      if (still && enabled) settling.add(root);
      else {
        settling.delete(root);
        root.matrixWorldAutoUpdate = true;
      }
    },
    warm(source, simplified, fullDetail, merged = false) {
      const root = new THREE.Group();
      const identity = new THREE.Matrix4();
      const { parts, pivotPool } = template(source, simplified, fullDetail, merged);
      pivotPool?.reserve(RESERVE);
      for (const { batch } of parts) {
        if (batch.pool) {
          // The pool's program is the same for every batch in it: link it once, through a stand-in with this batch's geometry
          // (the shared pool mesh stays in the scene).
          if (batch.pool.warmed) continue;
          batch.pool.warmed = true;
          const stand = new THREE.BatchedMesh(1, batch.geometry.attributes.position.count, batch.geometry.index?.count ?? 0,
            batch.pool.mesh.material);
          stand.addInstance(stand.addGeometry(batch.geometry));
          if (batch.tinted) stand.setColorAt(0, poolColor.set(0xffffff));
          stand.frustumCulled = false;
          stand.addEventListener('removed', () => stand.dispose());
          root.add(stand);
          continue;
        }
        if (batch.mesh) continue;
        const mesh = batch.mesh = makeInstances(batch, RESERVE);
        mesh.count = 1;
        mesh.setMatrixAt(0, identity);
        root.add(mesh);
      }
      return root;
    },
    dispose() {
      if (scene.onBeforeRender === render) scene.onBeforeRender = beforeRender;
      const materials = new Set();
      for (const batch of batches) {
        batch.mesh?.removeFromParent();
        batch.mesh?.dispose();
        batch.geometry.dispose();
        materials.add(batch.material);
      }
      for (const pool of pools.values()) {
        pool.mesh.removeFromParent();
        pool.mesh.dispose();
        pool.mesh.material.dispose();
      }
      pools.clear();
      for (const material of materials) material.dispose();
      for (const geometry of glassGeometries) geometry.dispose();
      glassGeometries.clear();
      for (const pivots of pivotPools) pivots.dispose();
      batches.clear();
      pivotPools.clear();
      cars.clear();
      settling.clear();
      visibleBatches.clear();
      batchMaterials.clear();
      lampMaterials.clear();
    },
  };
}
