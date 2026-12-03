import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createVehicleVisualLOD, vehicleModelFile } from '../../vendor/extensions/vehicle/visuals.js';
import { WHEEL_NAMES } from '../../vendor/extensions/vehicle-dynamics/index.js';
import { PARKING_WEIGHTS, vehicleModel } from './catalog.js';

import { createDamageDebris, createDamageVisual } from '../../vendor/extensions/vehicle-damage/visuals.js';
import { vehicleDamageRigs } from './damage-rigs.js';

// `?farGlass=off` keeps the far-LOD windows opaque (the original look, for before/after comparisons of the hidden-driver bug).
const FAR_GLASS = typeof location === 'undefined' || new URLSearchParams(location.search).get('farGlass') !== 'off';
const materialsOf = node => Array.isArray(node.material) ? node.material : node.material ? [node.material] : [];
const legacyLamp = material => material.name.startsWith('Lamp_LED');

// Compares a dented clone with its pristine source node by node. Returns the displaced vertices' centroid and mean
// displacement in the clone's own (model) space; dents leave untouched geometry shared with the source.
function measureDents(THREE, root, pristine) {
  root.updateWorldMatrix(true, true);
  const toModel = root.matrixWorld.clone().invert();
  const normal = new THREE.Matrix3();
  const sum = [0, 0, 0], push = [0, 0, 0], at = new THREE.Vector3(), delta = new THREE.Vector3();
  let vertices = 0, peak = 0;
  const meshes = [];
  root.traverse(node => {
    if (!node.isMesh) return;
    const original = pristine.getObjectByName(node.name);
    if (!original?.isMesh || original.geometry === node.geometry) return;
    const after = node.geometry.attributes.position, before = original.geometry.attributes.position;
    if (after.count !== before.count) return;
    const matrix = toModel.clone().multiply(node.matrixWorld);
    normal.setFromMatrix4(matrix);
    let count = 0;
    for (let i = 0; i < after.count; i++) {
      delta.set(after.getX(i) - before.getX(i), after.getY(i) - before.getY(i), after.getZ(i) - before.getZ(i));
      if (delta.lengthSq() < 1e-10) continue;
      at.fromBufferAttribute(before, i).applyMatrix4(matrix);
      delta.applyMatrix3(normal);
      for (let k = 0; k < 3; k++) { sum[k] += at.getComponent(k); push[k] += delta.getComponent(k); }
      peak = Math.max(peak, delta.length());
      count++;
    }
    vertices += count;
    if (count) meshes.push(node.name);
  });
  const round = (value, scale = 1000) => Math.round(value * scale) / scale;
  return { vertices, peak: round(peak, 1e6), meshes,
    centroid: vertices ? sum.map(value => round(value / vertices)) : null,
    push: vertices ? push.map(value => round(value / vertices, 1e6)) : null };
}

export function cacheVehicleModels(baseURL, onLOD, { emit, ...options }) {
  const debris = createDamageDebris(options);
  const loader = new GLTFLoader();
  const sources = new Map(), resources = new Set(), instanceMaterials = new WeakMap();
  let disposed = false;

  function source(file) {
    if (!sources.has(file)) {
      sources.set(file, loader.loadAsync(new URL(file, baseURL).href).then(({ scene }) => {
        const owned = new Set();
        let farGlass;
        scene.traverse(node => {
          if (!node.isMesh) return;
          owned.add(node.geometry);
          // The far LOD bakes its windows as opaque dark panes (a shared atlas or a flat Glass_Dark), which hides the driver and
          // passengers seated behind them. A dark see-through pane keeps the look at a distance and lets the occupants show.
          if (FAR_GLASS && /^Glass_/.test(node.name) && !materialsOf(node).some(material => material.transparent || material.transmission)) {
            farGlass ??= new THREE.MeshStandardMaterial({ name: 'Glass_Far', color: '#10171c', roughness: 0.12, metalness: 0,
              transparent: true, opacity: 0.38, depthWrite: false });
            node.material = farGlass;
          }
          for (const material of materialsOf(node)) {
            owned.add(material);
            for (const value of Object.values(material)) if (value?.isTexture) owned.add(value);
            if (material.name === 'Paint' || material.name.startsWith('Paint_DeepPetrol')) {
              material.metalness = Math.min(0.52, material.metalness);
            }
            if (!material.transmission) continue;
            material.transmission = 0;
            material.transparent = true;
            material.opacity = 0.28;
            material.depthWrite = false;
            material.metalness = 0;
          }
        });
        for (const resource of owned) {
          if (disposed) resource.dispose();
          else resources.add(resource);
        }
        return scene;
      }));
    }
    return sources.get(file);
  }

  return {
    stepDebris: debris.step,
    clearDebris: debris.clear,
    get debrisCount() { return debris.active; },
    warmRoots(quality, signal) {
      const files = new Set(PARKING_WEIGHTS.flatMap(([id]) => {
        const { definition } = vehicleModel(id);
        const lods = quality === 'MINIMAL' ? [2, 1] : [2, 1, 0];
        return lods.map(lod => vehicleModelFile(definition, lod));
      }));
      // Start fetching while actor buffers are warmed. The caller uploads one source at a time.
      const pending = Array.from(files, file => source(file).catch(() => {
        // Leave normal LOD selection free to retry a failed speculative load.
        if (!disposed) sources.delete(file);
        return null;
      }));
      return (async function* () {
        for (const next of pending) {
          signal.throwIfAborted();
          const root = await next;
          if (root) yield root;
        }
      })();
    },
    create(modelId, paint, parent, onReady, quality = 'MEDIUM', impacts) {
      const { definition } = vehicleModel(modelId);
      const inverse = new THREE.Quaternion();
      let damage;
      const visual = createVehicleVisualLOD({
        definition, THREE, parent,
        async load(file) {
          pristine = await source(file);
          const root = pristine.clone(true);
          if (definition.schema === 1) {
            // Legacy lamps are written in place by the binding.
            const copies = new Map();
            root.traverse(node => {
              if (!node.isMesh || !legacyLamp(node.material)) return;
              if (!copies.has(node.material)) copies.set(node.material, node.material.clone());
              node.material = copies.get(node.material);
            });
            instanceMaterials.set(root, copies);
          }
          return root;
        },
        release(root) {
          damage?.dispose();
          damage = null;
          for (const material of instanceMaterials.get(root)?.values() ?? []) material.dispose();
        },
      });
      let requested, state, destroyed, wheelPivots = [], pristine;

      function syncDamage() {
        pose();
        if (!visual.root || !state || quality === 'MINIMAL') return;
        const damaged = state.health < 1;
        if (!damaged) {
          damage?.dispose();
          damage = null;
          return;
        }
        if (!damage) {
          damage = createDamageVisual({ THREE, root: visual.root, rig: vehicleDamageRigs[modelId], quality, debris, emit });
          for (const impact of impacts?.()?.values() ?? []) damage.dent(impact);
          damage.apply({ health: state.health }, state.zones, false, state.tires);
        }
        damage.enforce();
      }

      function pose() {
        const { root } = visual;
        if (!root || !state) return;
        root.position.fromArray(state.position);
        root.quaternion.fromArray(state.quaternion);
        inverse.copy(root.quaternion).invert();
        for (const [i, pivot] of wheelPivots.entries()) {
          const wheel = state.wheels[i];
          if (pivot && wheel) pivot.position.fromArray(wheel.position).sub(root.position).applyQuaternion(inverse);
        }
      }

      return {
        get root() { return visual.root; },
        resetDamage() {
          damage?.dispose();
          damage = null;
        },
        setQuality(next) {
          if (quality === next) return;
          quality = next;
          damage?.dispose();
          damage = null;
          syncDamage();
        },
        impact(detail, next) {
          if (quality === 'MINIMAL') return;
          state = next;
          pose();
          if (!damage && visual.root) damage = createDamageVisual({ THREE, root: visual.root, rig: vehicleDamageRigs[modelId], quality, debris, emit });
          damage?.apply(detail, state.zones, true, state.tires);
        },
        get damageStats() { return damage?.stats; },
        // Test probe: where the body mesh vertices moved, in model space (the dent's centre and push direction).
        partCentres(names) {
          const { root } = visual;
          if (!root) return {};
          root.updateWorldMatrix(true, true);
          const toModel = root.matrixWorld.clone().invert(), box = new THREE.Box3(), at = new THREE.Vector3();
          return Object.fromEntries(names.flatMap(name => {
            const node = root.getObjectByName(name);
            return node ? [[name, box.setFromObject(node).getCenter(at).applyMatrix4(toModel).toArray().map(v => Math.round(v * 100) / 100)]] : [];
          }));
        },
        dentField() { return pristine && visual.root && measureDents(THREE, visual.root, pristine); },
        get lod() { return visual.lod; },
        async setLOD(lod) {
          if (requested === lod) return;
          requested = lod;
          for (let candidate = lod; candidate <= 2; candidate++) {
            try {
              const previous = visual.lod;
              const changed = await visual.setLOD(candidate);
              if (!changed || requested !== lod) return;
              wheelPivots = WHEEL_NAMES.map(label => visual.root.getObjectByName(`Steer_${label}`));
              syncDamage();
              if (previous !== visual.lod) onLOD?.(modelId, previous, visual.lod);
              onReady();
              return;
            } catch (error) {
              if (requested !== lod) return;
              console.error(`Could not load ${definition.id} LOD ${candidate}`, error);
              if (visual.root) return;
            }
          }
        },
        update(next, nextCore) {
          state = next;
          visual.update(nextCore, { tires: state.tires ?? null, tireRideDropM: state.tireRideDropM, steerRad: state.steerRad });
          if (destroyed !== state.destroyed) {
            destroyed = state.destroyed;
            visual.setPaintTint(destroyed ? '#282726' : paint);
          }
          syncDamage();
        },
        dispose() {
          requested = undefined;
          visual.dispose();
        },
      };
    },
    dispose() {
      disposed = true;
      debris.dispose();
      for (const resource of resources) resource.dispose();
      resources.clear();
      sources.clear();
    },
  };
}
