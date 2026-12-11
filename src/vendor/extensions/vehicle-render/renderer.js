import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createVehicleVisualLOD, vehicleModelFile } from '../vehicle/visuals.js';
import { createDamageDebris, createDamageVisual } from '../vehicle-damage/visuals.js';
import { createScratchSystem } from '../vehicle-damage/scratch-gpu.js';
import { DEFAULT_RENDER_FLAGS } from './flags.js';
import { createVehicleBatches } from './batches.js';
import { createDentBacklog, createDentQueue } from './dent-queue.js';
import { prepareVehicleSource } from './glass.js';
import { crackGlass, crackedGlassStage, scratchStage } from './warm.js';
import { measureDents } from './dents.js';
import { simplifierReady } from '../lod/index.js';
import { WHEEL_NAMES, WHEEL_NODES } from './wheel-nodes.js';

// Legacy (schema 1, the Aster) lamps are written in place by the binding, so each car needs its own copy of those materials.
const legacyLamp = material => material.name.startsWith('Lamp_LED');

/**
 * The vehicle renderer: loads each model file once, clones it per car, batches the static parts, owns the damage visuals (dents,
 * glass, parts, scratches, debris) and the per-frame dent queue. One renderer serves a whole city; `create` returns one car's visual.
 *
 * @param baseURL Folder URL the model files are relative to (`vehicleModelFile(definition, lod)`).
 * @param onLOD `(modelId, previousLod, lod)` after a car's visual changed level of detail.
 * @param options.scene Scene for batches and debris. Everything else in `options` (physics, group, mask, ...) goes to `createDamageDebris`.
 * @param options.emit `(name, detail)` for damage events raised by a visual (`damage:glass`, `damage:part-detached`, ...).
 * @param options.compile `async (root) => void` pre-links the programs of a staged root off the main thread.
 * @param options.resolveModel `(modelId) => { definition }` The vehicle definition for a model id (required).
 * @param options.warmModelIds `() => string[]` Models `warmRoots` stages, in warm-up order.
 * @param options.rigs `{ [modelId]: rig }` Per-model damage part descriptors (see `partRig`); a model without one still crumples.
 * @param options.serviceKit `(modelId, paint, definition) => kit | null` Optional extras for a car (emergency light bars); `kit` is
 *   `{ root, lamps(active, now), dispose() }`.
 * @param options.simplifyFarWheels `(modelId, lod) => boolean` Models whose far LOD still carries the detailed wheel cavity.
 * @param options.loader `{ loadAsync(url) => Promise<{ scene }> }` replacing the default GLTFLoader (tests, a host with its own cache).
 * @param options.flags Switches (flags.js); defaults are the shipped behaviour.
 * @param options.materialHooks Optional extension points for material work, all no-ops by default:
 *   `onSourceLoaded(scene, { file, distant, lod })` once per loaded GLB after the default preparation and before batching reads it;
 *   `onVisualCreated(root, ctx)` / `onVisualDisposed(root, ctx)` per loaded car root (`ctx = { id, modelId, paint, quality, lod }`);
 *   `warm(assetRoot, { quality, id })` an iterable of extra staged roots yielded after the kit's own warm-up of that asset;
 *   `scratches(THREE)` a factory returning the scratch system (same interface as `createScratchSystem`), replacing the default;
 *   `paint(root, tint, ctx)` runs after the paint tint is set; returning `false` skips the default tint.
 */
export function createVehicleRenderer(baseURL, onLOD, { emit, compile, resolveModel, warmModelIds = () => [], rigs = {}, serviceKit,
  simplifyFarWheels = () => false, flags: flagOptions, materialHooks = {}, loader = new GLTFLoader(), ...options }) {
  if (typeof resolveModel !== 'function') throw new TypeError('createVehicleRenderer needs resolveModel(modelId) => { definition }');
  const flags = { ...DEFAULT_RENDER_FLAGS, ...flagOptions };
  const CAR_VISUAL = flags.carVisual;
  const RIGS = flags.damageRigs ? rigs : {};
  const debrisRoot = new THREE.Group();
  options.scene.add(debrisRoot);
  const debris = createDamageDebris({ ...options, scene: debrisRoot });
  const batches = flags.batches && !CAR_VISUAL ? createVehicleBatches(options.scene, { enabled: flags.batches, sharedPivots: flags.mergePivots, sharedLamps: flags.mergeLamps,
    multiDraw: flags.multiDraw }) : null;
  const sources = new Map(), resources = new Set(), instanceMaterials = new WeakMap(), compiled = new Set();
  const sourceRoots = new WeakMap();
  const warmedDamage = [];
  const dentQueue = createDentQueue();
  // One mask pool and one shader variant for every car's paint scratches (vehicle-damage scratch-gpu.js); a car allocates nothing
  // until its first scratch. `?scratches=off` skips the system for before/after comparisons.
  const scratches = flags.scratches ? (materialHooks.scratches?.(THREE) ?? createScratchSystem({ THREE })) : undefined;
  let disposed = false;
  // Mesh levels from `flags.mergeFar` on draw each car's opaque parts as one merged, re-simplified geometry (batches.js).
  const mergedLevel = lod => Boolean(batches) && flags.mergeFar != null && lod > 0 && lod >= flags.mergeFar;

  function source(file) {
    if (!sources.has(file)) {
      sources.set(file, loader.loadAsync(new URL(file, baseURL).href).then(({ scene }) => {
        const distant = /_(?:low|lod[12])\.glb$/.test(file);
        const owned = prepareVehicleSource(scene, { distant, flags, batched: Boolean(batches), cabin: !/_lod2\.glb$/.test(file) });
        // A hook that replaces materials returns the GPU resources it created so the renderer disposes them with the rest.
        for (const resource of materialHooks.onSourceLoaded?.(scene, { file, distant, lod: /_lod2\.glb$/.test(file) ? 2 : distant ? 1 : 0 }) ?? []) owned.add(resource);
        for (const resource of owned) {
          if (disposed) resource.dispose();
          else resources.add(resource);
        }
        return scene;
      }).then(async scene => {
        // A merged far level is simplified as it is batched: the simplifier's WebAssembly is ready before its source is.
        if (flags.mergeFar != null && /_(?:low|lod[12])\.glb$/.test(file)) await simplifierReady().catch(() => {});
        return scene;
      }));
    }
    return sources.get(file);
  }

  return {
    /** The prepared (shared, never modified) source scene of a model's LOD file; clone it before changing anything. */
    loadSource(modelId, lod = 1) {
      return source(vehicleModelFile(resolveModel(modelId).definition, lod));
    },
    pumpDamage: dentQueue.pump,
    get dentsPending() { return dentQueue.owners; },
    stepDebris: debris.step,
    clearDebris: debris.clear,
    debrisRoot,
    get debrisCount() { return debris.active; },
    get scratchPool() { return scratches?.stats; },
    /**
     * Async iterable of staged roots, one per program variant to compile. By default each batch-warm root is cleared as soon as
     * the consumer asks for the next one, so the consumer compiles (and draws) one root at a time.
     * `{ retain: true }` keeps those roots alive until the iterable's `release()` is called, so a consumer can start the compile
     * of every root as it arrives (three queues a program's link synchronously in compileAsync) and draw them afterwards:
     * the links then run in parallel instead of one after another. Always call `release()` when done, also on abort.
     * `{ phase }` splits the stream: 'base' stages what any car on screen needs (each LOD's source and batched variants), 'damage' only the
     * scratch and cracked-glass variants the first crash needs; 'all' (default) is both, in one pass. A game can hold its loading screen
     * for 'base' and run 'damage' gently once play has started.
     */
    warmRoots(quality, signal, { retain = false, phase = 'all' } = {}) {
      const wantBase = phase !== 'damage', wantDamage = phase !== 'base';
      const held = [];
      const files = new Map();
      for (const id of warmModelIds()) {
        const { definition } = resolveModel(id);
        const lods = quality === 'MINIMAL' ? [2, 1] : [2, 1, 0];
        for (const lod of lods) {
          const file = vehicleModelFile(definition, lod);
          if (!files.has(file)) files.set(file, { id, variants: new Map() });
          const simplified = lod > 0 && simplifyFarWheels(id, lod), merged = mergedLevel(lod);
          files.get(file).variants.set(`${simplified}|${merged}`, [simplified, merged]);
          if (lod === 0) files.get(file).fullDetail = true;
        }
      }
      // Start fetching while actor buffers are warmed. The caller uploads one source at a time.
      const pending = Array.from(files, ([file, entry]) => source(file).then(root => ({ root, ...entry })).catch(() => {
        // Leave normal LOD selection free to retry a failed speculative load.
        if (!disposed) sources.delete(file);
        return null;
      }));
      const stream = (async function* () {
        for (const next of pending) {
          signal.throwIfAborted();
          const asset = await next;
          if (!asset) continue;
          if (wantBase) yield asset.root;
          if (wantBase && batches) for (const [simplified, merged] of asset.variants.values()) {
            const staged = batches.warm(asset.root, simplified, asset.fullDetail && !simplified && !merged, merged);
            try { yield staged; }
            finally { if (retain) held.push(staged); else staged.clear(); }
          }
          if (wantDamage && flags.warmDamage && scratches) {
            // A staged copy of the car with the scratch shader patched in: compiles the shared variant before the first scratch.
            const staged = scratchStage(asset.root, scratches, quality);
            if (staged) {
              warmedDamage.push(staged.skin);
              yield staged.root;
              // Then the same copy with its glass cracked: the scratch-patched cracked variants.
              const cracked = quality !== 'MINIMAL' && crackGlass(staged.root, RIGS[asset.id], quality, staged.skin);
              if (cracked) {
                warmedDamage.push(cracked.damage);
                yield staged.root;
              }
            }
          }
          if (wantDamage && flags.warmDamage && quality !== 'MINIMAL') {
            const cracked = crackedGlassStage(asset.root, RIGS[asset.id], quality, scratches);
            if (cracked) {
              // Keep a material reference so Three retains the compiled programs.
              warmedDamage.push(cracked.damage);
              yield cracked.root;
              // A scratched car's cracked glass is the scratch variant with the crack map: draw the same panes again on it, so the first
              // crash on a scratched car does not compile it.
              if (cracked.damage.scratch?.warm()) yield cracked.root;
            }
          }
          // Extra staged roots a material extension wants compiled for this asset (finish, wear and glass variants).
          if (wantBase && materialHooks.warm) yield* materialHooks.warm(asset.root, { quality, id: asset.id }) ?? [];
        }
      })();
      stream.release = () => { for (const staged of held.splice(0)) staged.clear(); };
      return stream;
    },
    create(modelId, paint, parent, onReady, quality = 'MEDIUM', impacts, replay = false, id) {
      const { definition } = resolveModel(modelId);
      const inverse = new THREE.Quaternion();
      const kit = serviceKit?.(modelId, paint, definition) ?? null;
      let damage, damageRoot;
      // Live dents wait here and run a few milliseconds per frame (see dent-queue.js); replay mode dents at once.
      const backlog = createDentBacklog();
      // The vendor splits the work by mesh. Apply the optional part effects once the dent is visible.
      let jobs = [];
      const dentJob = {
        runDent() {
          while (!jobs.length) {
            const detail = backlog.shift();
            if (!detail) return false;
            if (!damage) continue;
            jobs = damage.dentJobs({ ...detail, zone: undefined });
            if (jobs.length) jobs.push(() => damage.apply({ ...detail, health: state.health }, state.zones, true, state.tires, { deform: false }));
            jobs.reverse();
          }
          jobs.pop()();
          return true;
        },
        reset() { backlog.clear(); jobs = []; dentQueue.delete(dentJob); },
      };
      function flushDents() {
        while (dentJob.runDent());
        dentQueue.delete(dentJob);
      }
      function queueDent(detail) {
        backlog.push(detail);
        if (backlog.size) dentQueue.add(dentJob);
      }
      const hookContext = lod => ({ id, modelId, paint, quality, lod });
      const visual = createVehicleVisualLOD({
        definition, THREE, parent,
        async load(file, lod) {
          const pristine = await source(CAR_VISUAL === 'raw' ? `../raw-vehicles/${definition.id}.glb` : file);
          const root = pristine.clone(true);
          sourceRoots.set(root, pristine);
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
          // The first car shown from a model file and wheel variant waits until its programs (the batched instances
          // included) have linked off the main thread and its buffers are uploaded in slices. A car the activation
          // warm-up had not reached yet otherwise did both inside a frame (0.1-0.6 s at 4 stars in A7g).
          const simplified = simplifyFarWheels(modelId, lod), merged = mergedLevel(lod);
          const variant = `${file}|${simplified}|${merged}`;
          if (compile && !compiled.has(variant)) {
            const staged = !replay && batches ? batches.warm(pristine, simplified, lod === 0, merged) : null;
            try { await compile(staged ? new THREE.Group().add(root, staged) : root); }
            finally {
              staged?.clear();
              root.removeFromParent();
            }
            compiled.add(variant);
          }
          materialHooks.onVisualCreated?.(root, hookContext(lod));
          return root;
        },
        release(root) {
          if (root === batchedRoot) {
            batch(false);
            setBatched = batchedRoot = undefined;
          }
          if (kit?.root.parent === root) kit.root.removeFromParent();
          if (root === damageRoot) clearDamage();
          for (const material of instanceMaterials.get(root)?.values() ?? []) material.dispose();
          materialHooks.onVisualDisposed?.(root, hookContext(visual.lod));
        },
      });
      let requested, state, coreState, destroyed, wheelPivots = [], batchedRoot, setBatched, replayDamage;
      // A batched car is only updated when it changes (a parked car once): each update lets its root be walked by the next scene
      // update, after which the batches stop the walk again (a parked city has ~150 such roots, each walked every frame).
      let batchedOn = false;
      function batch(on) {
        setBatched?.(on);
        batchedOn = Boolean(setBatched) && on;
      }
      // A car settles only while its pose stays what its last update set: a moving car (the player's own, a pushed or towed one)
      // keeps its root walked, or its batched parts would stay drawn where the walk stopped (the car vanished from under the
      // driver). A car's first pose counts as still, so a parked car settles on its one update.
      const settledPose = new Float64Array(7).fill(NaN);
      let moving = false;
      function settle(still = true) {
        const root = visual.root;
        if (root && batches) batches.settle(root, still && batchedOn && !kit && root === batchedRoot);
      }
      function poseChanged() {
        if (!state?.position || !state.quaternion) return false;
        const { position, quaternion } = state;
        const first = Number.isNaN(settledPose[0]);
        let changed = false;
        for (let i = 0; i < 7; i++) {
          const value = i < 3 ? position[i] : quaternion[i - 3];
          if (settledPose[i] !== value) changed = true;
          settledPose[i] = value;
        }
        return changed && !first;
      }

      function makeDamage() {
        damageRoot = visual.root;
        damage = createDamageVisual({ THREE, root: damageRoot, rig: RIGS[modelId], quality, wheels: WHEEL_NODES, scratches,
          debris: replay ? undefined : debris,
          emit: replay ? undefined : (name, detail) => emit?.(name, { ...detail, id }),
        });
        // Paint scratches come with the car's state (a live car, a save) or the replay's recorded damage; none allocates nothing.
        damage.scratch?.set(replay ? replayDamage?.scratches : state?.scratches);
      }

      function clearDamage() {
        dentJob.reset();
        damage?.dispose();
        damage = damageRoot = null;
      }

      function syncDamage() {
        pose();
        if (!visual.root || !state) return;
        if (replay) {
          if (!damage && (replayDamage?.impacts?.length || replayDamage?.scratches?.length || state.health < 1 || WHEEL_NAMES.some(wheel => state.tires[wheel].state === 'detached'))) {
            makeDamage();
            for (const impact of replayDamage?.impacts ?? []) damage.dent({ ...impact, zone: undefined });
            damage.apply({ health: state.health }, state.zones, false, state.tires);
          }
          damage?.enforce();
          return;
        }
        // A crash can crumple the body while costing no health (the crush starts at a far lower delta-v than damage does).
        const damaged = state.health < 1 || impacts?.()?.size > 0 || state.scratches?.length > 0;
        if (!damaged) {
          clearDamage();
          batch(Boolean(coreState) && !state.destroyed &&
            Object.values(coreState.parts).every(part => part.fraction === 0) &&
            (!state.tires || WHEEL_NAMES.every(wheel => state.tires[wheel].radiusScale === 1)));
          return;
        }
        batch(false);
        if (!damage) {
          makeDamage();
          for (const impact of impacts?.()?.values() ?? []) queueDent(impact);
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
        get replayPose() { return state; },
        get replayCore() { return coreState; },
        modelId,
        paint,
        id,
        setReplayDamage(next) {
          if (next === replayDamage) return;
          replayDamage = next;
          clearDamage();
        },
        emergencyLights(active, now) { kit?.lamps(active, now); },
        resetDamage: clearDamage,
        setQuality(next) {
          if (quality === next) return;
          quality = next;
          clearDamage();
          syncDamage();
        },
        impact(detail, next) {
          batch(false);
          settle();
          state = next;
          pose();
          if (!damage && visual.root) {
            makeDamage();
            // Earlier hits first (a rebuilt visual has none of them yet). The host records this hit before calling impact(), so it is
            // the last entry: skip it here and let apply() below dent it once (a shot without a crash id would otherwise land twice).
            const earlier = [...impacts?.()?.values() ?? []];
            earlier.pop();
            for (const impact of earlier) queueDent(impact);
          }
          if (damage) {
            // Apply damage and tire states now. The queue handles mesh deformation.
            damage.apply(detail, state.zones, true, state.tires, { deform: false });
            queueDent(detail);
          }
        },
        get damageStats() {
          flushDents();
          return damage?.stats;
        },
        flushDamage: flushDents,
        // New or grown scratch strokes (vehicle:scratch). A car with no damage visual yet builds one on its next update.
        scratched(strokes) { damage?.scratch?.add(strokes); },
        get scratchStats() { return damage?.scratch && { strokes: damage.scratch.strokes.length, masked: damage.scratch.masked, active: damage.scratch.active }; },
        // Test probe: where the body mesh vertices moved, in model space (the dent's centre and push direction).
        partCentres(names) {
          const { root } = visual;
          if (!root) return {};
          flushDents();
          root.updateWorldMatrix(true, true);
          const toModel = root.matrixWorld.clone().invert(), box = new THREE.Box3(), at = new THREE.Vector3();
          return Object.fromEntries(names.flatMap(name => {
            const node = root.getObjectByName(name);
            return node ? [[name, box.setFromObject(node).getCenter(at).applyMatrix4(toModel).toArray().map(v => Math.round(v * 100) / 100)]] : [];
          }));
        },
        dentField() {
          flushDents();
          const pristine = sourceRoots.get(visual.root);
          return pristine && measureDents(THREE, visual.root, pristine);
        },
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
              if (!replay && batches && batchedRoot !== visual.root) {
                batchedRoot = visual.root;
                setBatched = batches.bind(batchedRoot, sourceRoots.get(batchedRoot), paint, simplifyFarWheels(modelId, visual.lod), visual.lod === 0,
                  mergedLevel(visual.lod));
              }
              syncDamage();
              if (kit) {
                visual.root.add(kit.root);
                kit.lamps(false, 0);
              }
              settle(!moving);
              if (!replay && previous !== visual.lod) onLOD?.(modelId, previous, visual.lod);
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
          coreState = nextCore;
          visual.update(nextCore, { tires: state.tires ?? null, tireRideDropM: state.tireRideDropM, steerRad: state.steerRad });
          if (destroyed !== state.destroyed) {
            destroyed = state.destroyed;
            const tint = destroyed ? '#282726' : paint;
            if (materialHooks.paint?.(visual.root, tint, hookContext(visual.lod)) !== false) visual.setPaintTint(tint);
          }
          moving = poseChanged();
          syncDamage();
          settle(!moving);
        },
        dispose() {
          requested = undefined;
          dentJob.reset();
          visual.dispose();
          kit?.dispose();
        },
      };
    },
    dispose() {
      disposed = true;
      debris.dispose();
      debrisRoot.removeFromParent();
      batches?.dispose();
      for (const damage of warmedDamage) damage.dispose();
      scratches?.dispose();
      warmedDamage.length = 0;
      for (const resource of resources) resource.dispose();
      resources.clear();
      sources.clear();
    },
  };
}
