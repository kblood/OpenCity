import * as THREE from 'three';
import { SERVICES } from '../emergency/config.js';
import { createServiceKit } from '../emergency/visuals.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createVehicleVisualLOD, vehicleModelFile, vehicleVisualNodes } from '../../vendor/extensions/vehicle/visuals.js';
import { WHEEL_NAMES } from '../../vendor/extensions/vehicle-dynamics/index.js';
import { PARKING_WEIGHTS, vehicleModel } from './catalog.js';

import { createDamageDebris, createDamageVisual } from '../../vendor/extensions/vehicle-damage/visuals.js';
import { classifyMesh } from '../../vendor/extensions/vehicle-damage/deformation.js';
import { createScratchSystem } from '../../vendor/extensions/vehicle-damage/scratch-gpu.js';
import { createContactShadows } from '../../vendor/extensions/vehicle/contact-shadows.js';
import { createCarPaint } from '../../vendor/extensions/vehicle/paint.js';
import { vehicleDamageRigs } from './damage-rigs.js';
import { batchVehicles, createVehicleBatches } from './vehicle-batches.js';
import { createDentBacklog, createDentQueue } from './dent-queue.js';

// `?damageRig=off` drops the per-model part descriptors: every car then crumples through the generic, model-agnostic path alone.
const visualParams = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
const RIGS = visualParams.get('damageRig') === 'off' ? {} : vehicleDamageRigs;
// Test switch for the generic-damage proof: `?carVisual=box` draws every car as a primitive box-car, `?carVisual=raw` loads the
// unsplit original GLB from `raw-vehicles/<id>.glb` (a model that was never prepared for damage). Physics is unchanged.
const CAR_VISUAL = visualParams.get('carVisual');
function primitiveCar(definition, lod) {
  const [width, height, length] = definition.dimensionsM;
  const root = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: '#b8452f', roughness: 0.45, metalness: 0.2 });
  const glass = new THREE.MeshStandardMaterial({ color: '#7fa3b0', transparent: true, opacity: 0.45 });
  const tire = new THREE.MeshStandardMaterial({ color: '#1c1c1c', roughness: 0.9 });
  const add = (geometry, material, [x, y, z], name) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.name = name;
    root.add(mesh);
    return mesh;
  };
  add(new THREE.BoxGeometry(width, height * 0.42, length, 14, 6, 34), paint, [0, height * 0.21 + 0.28, 0], 'Body');
  add(new THREE.BoxGeometry(width * 0.86, height * 0.34, length * 0.5, 12, 5, 16), paint, [0, height * 0.42 + 0.28 + height * 0.17, -length * 0.05], 'Box_Cabin');
  add(new THREE.BoxGeometry(width * 0.8, height * 0.26, 0.02, 6, 3, 1), glass, [0, height * 0.6 + 0.3, length * 0.2 + 0.012], 'Box_Pane');
  // The game's binding animates named pivots (steering, wheels, doors, lamps): give it the wheel hierarchy it steers and empty
  // placeholders for the rest. The crumple sees only the plain boxes above.
  for (const [label, x, z] of [['FL', 1, 1], ['FR', -1, 1], ['RL', 1, -1], ['RR', -1, -1]]) {
    const steer = new THREE.Group(), wheel = new THREE.Group();
    steer.name = `Steer_${label}`;
    wheel.name = `Wheel_${label}`;
    steer.position.set(x * (width / 2 - 0.1), 0.33, z * length * 0.32);
    const rubber = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 18), tire);
    rubber.name = `Tire_${label}`;
    rubber.rotation.z = Math.PI / 2;
    root.add(steer);
    steer.add(wheel);
    wheel.add(rubber);
  }
  for (const name of vehicleVisualNodes(definition, lod)) {
    if (root.getObjectByName(name)) continue;
    const placeholder = new THREE.Group();
    placeholder.name = name;
    root.add(placeholder);
  }
  return root;
}
const WHEEL_NODES = WHEEL_NAMES.flatMap(label => [`Steer_${label}`, `Wheel_${label}`, `Tire_${label}`]);
// `?farGlass=off` keeps the far-LOD windows opaque (the original look, for before/after comparisons of the hidden-driver bug).
const FAR_GLASS = visualParams.get('farGlass') !== 'off';
const NEAR_GLASS = visualParams.get('test') !== '1' || visualParams.get('nearGlass') !== 'off';
const WARM_DAMAGE = visualParams.get('test') !== '1' || visualParams.get('damageWarmup') !== 'off';
const SCRATCHES = visualParams.get('scratches') !== 'off';
// `?contactShadows=off` draws the cars without the ground occlusion under them.
const CONTACT_SHADOWS = visualParams.get('contactShadows') !== 'off';
const CONTACT_SHADOW_RANGE_M = 70;
// `?carPaint=off` draws the paint without its orange peel and flakes.
const CAR_PAINT = visualParams.get('carPaint') !== 'off';
const materialsOf = node => Array.isArray(node.material) ? node.material : node.material ? [node.material] : [];
const legacyLamp = material => material.name.startsWith('Lamp_LED');
const simplifyFarWheels = (modelId, lod) => modelId === 'aster_sedan' && lod === 2;

// Glass that faces the sky (a raked windshield or rear window, a glass roof) mirrors it: real glass at that angle reads as a pale,
// nearly opaque sheet from chase height, not as a hole onto the seats. Model-agnostic: it follows each pixel's surface normal, so a
// car with a short roof and a long, flat backlight (the Aster) no longer reads open-topped, while side windows keep the occupants
// visible. One shader variant shared by every pane.
const SKY_GLASS = { opacity: 0.84, from: 0.3, to: 0.8, sky: '0.50, 0.60, 0.68', mix: 0.42 };
function skyGlass(material) {
  if (!NEAR_GLASS || Object.hasOwn(material, 'clone')) return;
  // The scratch and damage layers clone each pane before patching it, and Material.copy drops shader hooks, so a clone re-applies them.
  material.clone = function () {
    const copy = Object.getPrototypeOf(this).clone.call(this);
    skyGlass(copy);
    return copy;
  };
  material.customProgramCacheKey = () => 'opencity-sky-glass';
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      float skyFacing = smoothstep(${SKY_GLASS.from.toFixed(2)}, ${SKY_GLASS.to.toFixed(2)},
        dot(normalize(normal), normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz)));
      outgoingLight = mix(outgoingLight, vec3(${SKY_GLASS.sky}), skyFacing * ${SKY_GLASS.mix.toFixed(2)});
      diffuseColor.a = mix(diffuseColor.a, ${SKY_GLASS.opacity.toFixed(2)}, skyFacing);
      #include <opaque_fragment>`);
  };
}

function scratchStage(source, scratches, quality) {
  const root = source.clone(true);
  const skin = scratches.attach(root, { quality, wheels: WHEEL_NODES });
  return skin.warm() ? { root, skin } : null;
}

// Cracks every pane of a staged car copy in place, through the real damage path, so the map, projected UVs and
// material flags match gameplay. Returns the damage visual and the cracked meshes, or null without glass.
function crackGlass(root, rig, quality, skin) {
  const parts = [], zones = {}, staged = new Set();
  for (const part of rig?.parts ?? []) {
    const pane = part.kind === 'glass' && root.getObjectByName(part.node);
    if (!pane) continue;
    parts.push(part);
    pane.traverse(node => staged.add(node));
    for (const zone of [part.zone].flat()) zones[zone] = part.open;
  }
  // The crumple's model-agnostic breakage cracks every mesh it classifies as glass, lamp lenses and unnamed panes
  // included. Crack those too; a first crash otherwise linked their programs inside the frame (0.2-1.6 s in A7g).
  // They stay in place in the car copy: a mirrored lens needs its flipSided variant.
  const wheels = [...WHEEL_NODES, ...(rig?.wheels ?? [])];
  root.updateMatrixWorld(true);
  root.traverse(node => {
    if (staged.has(node) || classifyMesh(node, root, { wheels }) !== 'glass') return;
    node.name = `crack-stage-${parts.length}`;
    staged.add(node);
    parts.push({ node: node.name, zone: 'crumple', kind: 'glass', open: 0, detach: Infinity });
    zones.crumple = 1;
  });
  if (!parts.length) return null;
  // A car scratched before its glass breaks cracks scratch-patched materials: hand the damage visual the stage's skin.
  const damage = createDamageVisual({ THREE, root, rig: { parts }, quality, scratches: skin && { attach: () => skin } });
  damage.apply({ health: 1 }, zones);
  return { damage, staged };
}

function crackedGlassStage(source, rig, quality, scratches) {
  const root = source.clone(true);
  const skin = scratches?.attach(root, { quality, wheels: WHEEL_NODES });
  const cracked = crackGlass(root, rig, quality, skin);
  if (!cracked) return null;
  const drop = [];
  root.traverse(node => { if (node.isMesh && !cracked.staged.has(node)) drop.push(node); });
  for (const node of drop) node.removeFromParent();
  return { root, damage: cracked.damage };
}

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

export function cacheVehicleModels(baseURL, onLOD, { emit, compile, reflections, ...options }) {
  const debrisRoot = new THREE.Group();
  options.scene.add(debrisRoot);
  const debris = createDamageDebris({ ...options, scene: debrisRoot });
  const batches = batchVehicles && !CAR_VISUAL ? createVehicleBatches(options.scene) : null;
  const loader = new GLTFLoader();
  const sources = new Map(), resources = new Set(), instanceMaterials = new WeakMap(), compiled = new Set();
  const sourceRoots = new WeakMap();
  const warmedDamage = [];
  const dentQueue = createDentQueue();
  // One mask pool and one shader variant for every car's paint scratches (vehicle-damage scratch-gpu.js); a car allocates nothing
  // until its first scratch. `?scratches=off` skips the system for before/after comparisons.
  const scratches = SCRATCHES ? createScratchSystem({ THREE }) : undefined;
  // The sky each car hides from the road (vehicle/contact-shadows.js): one instanced draw for the cars near the camera.
  const contactShadows = CONTACT_SHADOWS ? createContactShadows({ THREE, capacity: 48 }) : undefined;
  if (contactShadows) options.scene.add(contactShadows.mesh);
  const shadowed = new Set(), nearby = [];
  // Paint detail for close views: one shared variant, on MEDIUM and HIGH (paintDetail below; off costs nothing and recompiles nothing).
  const carPaint = CAR_PAINT ? createCarPaint({ THREE }) : undefined;
  let disposed = false;

  function source(file) {
    if (!sources.has(file)) {
      sources.set(file, loader.loadAsync(new URL(file, baseURL).href).then(({ scene }) => {
        const owned = new Set();
        const distant = /_(?:low|lod[12])\.glb$/.test(file);
        let farGlass;
        scene.traverse(node => {
          if (!node.isMesh) return;
          if (batches && distant) node.castShadow = false;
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
              // Without the surround to reflect, metallic paint draws near black: cap it then. With it, the model's own value stands.
              if (!reflections) material.metalness = Math.min(0.52, material.metalness);
              // A factory clear coat is close to a mirror (0.02-0.04): the street reflects in it, the strongest cue that it is paint.
              if (material.clearcoat > 0) material.clearcoatRoughness = Math.min(0.04, material.clearcoatRoughness);
            }
            if (!material.transmission) continue;
            material.transmission = 0;
            material.transparent = true;
            material.opacity = 0.28;
            material.depthWrite = false;
            material.metalness = 0;
            if (NEAR_GLASS && !distant && /^Glass(?:_|$)/.test(material.name)) {
              // Keep the dielectric highlight while alpha blending leaves the occupants readable.
              material.color.set('#263b4a');
              material.opacity = 0.55;
              material.roughness = 0.15;
              material.specularColor.set('#d0e3f0');
            }
            // Mid-distance LODs (the Aster's `_low`, a `_lod1`) still show the cabin, so their raked panes mirror the sky too.
            if (/^Glass(?:_|$)/.test(material.name)) skyGlass(material);
          }
          // The surround's reflections on everything outside the cabin, on every LOD (car-light.js), before the first compile.
          if (reflections) for (const material of materialsOf(node)) if (reflections.wants(material)) reflections.apply(material);
          // Orange peel and metal flakes on the paint for close views (vehicle/paint.js), before any scratch or damage clone of it.
          if (carPaint) for (const material of materialsOf(node)) if (carPaint.wants(material)) carPaint.apply(material);
        });
        for (const resource of owned) {
          if (disposed) resource.dispose();
          else resources.add(resource);
        }
        // Where the tyres meet the road in the model's frame, for its contact shadow (clones copy userData).
        scene.userData.groundY = new THREE.Box3().setFromObject(scene).min.y;
        return scene;
      }));
    }
    return sources.get(file);
  }

  return {
    pumpDamage: dentQueue.pump,
    get dentsPending() { return dentQueue.owners; },
    stepDebris: debris.step,
    clearDebris: debris.clear,
    debrisRoot,
    get debrisCount() { return debris.active; },
    get scratchPool() { return scratches?.stats; },
    warmRoots(quality, signal) {
      const files = new Map();
      for (const [id] of PARKING_WEIGHTS) {
        const { definition } = vehicleModel(id);
        const lods = quality === 'MINIMAL' ? [2, 1] : [2, 1, 0];
        for (const lod of lods) {
          const file = vehicleModelFile(definition, lod);
          if (!files.has(file)) files.set(file, { id, variants: new Set() });
          if (lod > 0) files.get(file).variants.add(simplifyFarWheels(id, lod));
          else { files.get(file).variants.add(false); files.get(file).fullDetail = true; }
        }
      }
      // Start fetching while actor buffers are warmed. The caller uploads one source at a time.
      const pending = Array.from(files, ([file, entry]) => source(file).then(root => ({ root, ...entry })).catch(() => {
        // Leave normal LOD selection free to retry a failed speculative load.
        if (!disposed) sources.delete(file);
        return null;
      }));
      return (async function* () {
        for (const next of pending) {
          signal.throwIfAborted();
          const asset = await next;
          if (!asset) continue;
          yield asset.root;
          if (batches) for (const simplified of asset.variants) {
            const staged = batches.warm(asset.root, simplified, asset.fullDetail);
            try { yield staged; }
            finally { staged.clear(); }
          }
          if (WARM_DAMAGE && scratches) {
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
          if (WARM_DAMAGE && quality !== 'MINIMAL') {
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
        }
      })();
    },
    create(modelId, paint, parent, onReady, quality = 'MEDIUM', impacts, replay = false, id) {
      const { definition } = vehicleModel(modelId);
      const inverse = new THREE.Quaternion();
      const service = Object.keys(SERVICES).find(role => SERVICES[role].modelId === modelId && SERVICES[role].paint === paint);
      const kit = service ? createServiceKit(service, definition.dimensionsM) : null;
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
      const visual = createVehicleVisualLOD({
        definition, THREE, parent,
        async load(file, lod) {
          if (CAR_VISUAL === 'box') {
            const pristine = primitiveCar(definition, lod);
            const root = pristine.clone(true);
            sourceRoots.set(root, pristine);
            return root;
          }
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
          const simplified = simplifyFarWheels(modelId, lod);
          const variant = `${file}|${simplified}`;
          if (compile && !compiled.has(variant)) {
            const staged = !replay && batches ? batches.warm(pristine, simplified, lod === 0) : null;
            try { await compile(staged ? new THREE.Group().add(root, staged) : root); }
            finally {
              staged?.clear();
              root.removeFromParent();
            }
            compiled.add(variant);
          }
          return root;
        },
        release(root) {
          if (root === batchedRoot) {
            setBatched?.(false);
            setBatched = batchedRoot = undefined;
          }
          if (kit?.root.parent === root) kit.root.removeFromParent();
          if (root === damageRoot) clearDamage();
          for (const material of instanceMaterials.get(root)?.values() ?? []) material.dispose();
        },
      });
      let requested, state, coreState, destroyed, wheelPivots = [], batchedRoot, setBatched, replayDamage;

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
          setBatched?.(Boolean(coreState) && !state.destroyed &&
            Object.values(coreState.parts).every(part => part.fraction === 0) &&
            (!state.tires || WHEEL_NAMES.every(wheel => state.tires[wheel].radiusScale === 1)));
          return;
        }
        setBatched?.(false);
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

      // Its contact shadow: the body's footprint (a little inside the mirrors and bumpers' extremes).
      const [shadowWidth, , shadowLength] = definition.dimensionsM;
      const shadowEntry = { visual, width: shadowWidth * 0.92, length: shadowLength * 0.96, parent };
      shadowed.add(shadowEntry);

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
          setBatched?.(false);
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
                setBatched = batches.bind(batchedRoot, sourceRoots.get(batchedRoot), paint, simplifyFarWheels(modelId, visual.lod), visual.lod === 0);
              }
              syncDamage();
              if (kit) {
                visual.root.add(kit.root);
                kit.lamps(false, 0);
              }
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
            visual.setPaintTint(destroyed ? '#282726' : paint);
          }
          syncDamage();
        },
        dispose() {
          requested = undefined;
          shadowed.delete(shadowEntry);
          dentJob.reset();
          visual.dispose();
          kit?.dispose();
        },
      };
    },
    // The scene's quality tier: the paint's peel and flakes on MEDIUM and HIGH only.
    paintDetail(quality) {
      if (carPaint) carPaint.detail = quality === 'MEDIUM' || quality === 'HIGH' ? 1 : 0;
    },
    // Once a frame after every car is posed: the contact shadows of the shown cars nearest the camera.
    drawContactShadows(camera) {
      if (!contactShadows) return;
      nearby.length = 0;
      for (const entry of shadowed) {
        const root = entry.visual.root;
        if (!root?.visible || root.parent !== entry.parent || entry.parent !== options.scene) continue;
        const distance = root.position.distanceTo(camera.position);
        if (distance < CONTACT_SHADOW_RANGE_M) nearby.push({ entry, root, distance });
      }
      if (nearby.length > 48) nearby.sort((a, b) => a.distance - b.distance);
      contactShadows.begin();
      for (const { entry, root } of nearby) {
        contactShadows.add({ position: root.position, quaternion: root.quaternion, width: entry.width, length: entry.length,
          ground: root.position.y + (root.userData.groundY ?? 0) });
      }
      contactShadows.end();
    },
    dispose() {
      disposed = true;
      contactShadows?.mesh.removeFromParent();
      contactShadows?.dispose();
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
