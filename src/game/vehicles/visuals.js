import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createVehicleVisualLOD, vehicleModelFile } from '../../vendor/extensions/vehicle/visuals.js';
import { WHEEL_NAMES } from '../../vendor/extensions/vehicle-dynamics/index.js';
import { PARKING_WEIGHTS, vehicleModel } from './catalog.js';

import { createDamageDebris, createDamageVisual } from '../../vendor/extensions/vehicle-damage/visuals.js';
import { vehicleDamageRigs } from './damage-rigs.js';

const materialsOf = node => Array.isArray(node.material) ? node.material : node.material ? [node.material] : [];
const legacyLamp = material => material.name.startsWith('Lamp_LED');

export function cacheVehicleModels(baseURL, onLOD, { emit, ...options }) {
  const debris = createDamageDebris(options);
  const loader = new GLTFLoader();
  const sources = new Map(), resources = new Set(), instanceMaterials = new WeakMap();
  let disposed = false;

  function source(file) {
    if (!sources.has(file)) {
      sources.set(file, loader.loadAsync(new URL(file, baseURL).href).then(({ scene }) => {
        const owned = new Set();
        scene.traverse(node => {
          if (!node.isMesh) return;
          owned.add(node.geometry);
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
          const root = (await source(file)).clone(true);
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
      let requested, state, destroyed, wheelPivots = [];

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
