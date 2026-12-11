// vehicle-materials: car paint finishes, wear (scratches, dirt, mud) and AO in a UV1 atlas, glass that cracks, crazes and bursts,
// and liveries, for any three.js vehicle. One system per renderer:
//
//   const materials = createVehicleMaterials({ THREE, scene, quality: 'MEDIUM' });
//   createVehicleRenderer(baseURL, onLOD, { ..., materialHooks: materials.hooks });   // vehicle-render
//   each frame: materials.update(renderer, dt);
//
// Every switch here (finish, tier, crack, dirt, livery) is a uniform or a texture: the programs are compiled by `warm` and the bake
// prewarm, so play never links a shader. See docs/vehicle_materials.md.
import { applyFinish, createPaintShared, isPaintPatched, markCarMaterial, paintUniformsOf, PAINT_KINDS, syncFollowers } from './paint-material.js';
import { createWearSystem, isBodyPaintName, takesLivery, wearKind } from './wear.js';
import { createGrimeBaker, wheelSpheres } from './ao-bake.js';
import { createGlassBursts, createGlassSkin, installGlass, isGlassPatched, GLASS_KINDS } from './glass.js';
import { createFrameBudget, materialTier } from './tiers.js';
import { FINISHES, FINISH_PROGRAMS, resolveFinish, resolvePaint } from './finishes.js';
import { createLiveryTexture, paintLivery } from './livery.js';
import { classifyMesh } from '../vehicle-damage/crumple.js';

export * from './finishes.js';
export * from './tiers.js';
export { analyseUV1, generateBoxUV1, UV1_REFERENCE, UV1_OVERLAP_LIMIT, UV1_DENSITY_CV_LIMIT } from './uv1.js';
export { applyFinish, retierFinish, syncFollowers, markCarMaterial, installPaint, paintUniformsOf, isPaintPatched, createPaintShared, PAINT_KINDS, PAINT_PROGRAM_KEY } from './paint-material.js';
export { createWearSystem, isWearMaterial, isBodyPaintName, takesLivery, wearKind, relayoutGeometry } from './wear.js';
// A source material (or a copy of one) that takes the car's finish and colour (marked by `prepare`).
export const isBodyPaint = material => material?.userData?.ocBodyPaint === true;
export { createSurfaceIndex, createField, paintStroke, startStroke, strokeReach } from './wear-paint.js';
export { createGrimeBaker, bakeDirections, wheelSpheres } from './ao-bake.js';
export { installGlass, crackGlass, clearGlass, applyTint, glassKind, createGlassBursts, createGlassSkin, GLASS_KINDS, GLASS_PROGRAM_KEY } from './glass.js';
export { createLiveryTexture, paintLivery, compileLivery, makeDecalImage } from './livery.js';

const materialsOf = node => Array.isArray(node.material) ? node.material : node.material ? [node.material] : [];
const GLAZING = /glass|lens|window|windshield|windscreen/i;
const LAMP_SURFACE = /lamp|light|indicator|beacon|led/i;
const WHEEL_NAMES = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR', 'Tire_FL', 'Tire_FR', 'Tire_RL', 'Tire_RR'];
// Bake view directions drawn per frame: each is a depth pass of the car plus one atlas pass, GPU work the CPU budget cannot see.
const BAKE_STEPS_PER_FRAME = 2;

// The finish a model's own paint gets when nothing names one: the authored material decides (a metallic base reads as metallic).
export function authoredFinish(material) {
  const name = (material.metalness ?? 0) > 0.3 ? 'metallic' : 'solid';
  return { ...resolveFinish({ finish: name }), color: null };
}

export function createVehicleMaterials({ THREE, scene, quality = 'MEDIUM', now = () => performance.now(), wheels = WHEEL_NAMES,
  groundY, finishFor = authoredFinish, finishVariants = false, bake = true } = {}) {
  if (!THREE) throw new TypeError('createVehicleMaterials needs THREE');
  let tier = materialTier(quality), tierName = quality;
  const shared = createPaintShared(THREE);
  const budget = createFrameBudget({ now, ms: tier.uploadMs });
  let frame = 0;
  const wear = createWearSystem({ THREE, shared, quality, budget, now, frame: () => frame });
  const baker = createGrimeBaker({ THREE });
  const bursts = createGlassBursts({ THREE, parent: scene, capacity: Math.max(1, materialTier('HIGH').shards * 3), groundY });
  const bakes = [];            // model records waiting for a grime bake
  let baking = null, bakingRecord = null;
  const baked = new Map();     // model record -> its finished bake job (the job owns the grime map's render target)
  const glassSkins = new Set();
  const carSkins = new Set();  // { skin, run, hostFrame }: every attached car, for the catch-up tick in update()
  const warmedPrograms = new Set();
  const warmedMaterials = [];
  let warmedBursts = false, bakerWarming = null, bakerWarm = false;
  const stats = { bakes: 0, bakeMs: 0, glassPanes: 0, catchUpTicks: 0 };
  const sourceMaterials = new WeakSet();

  // ---- sources ------------------------------------------------------------------------------------------------------------------
  // Once per loaded GLB (every LOD), before any car is cloned from it and before batching reads it.
  function prepare(root, { distant = false, file } = {}) {
    const record = wear.prepare(root, { distant, wheels });
    for (const material of record.materials) sourceMaterials.add(material);
    // The body colour: the paint-kind wear materials named as paint (a model with none named so uses all of them). The rest keep
    // their authored look; Material.copy keeps the mark in userData, so every car's copy carries it.
    const paints = [...record.materials].filter(material => wearKind(material) === PAINT_KINDS.paint);
    const named = paints.filter(isBodyPaintName);
    for (const material of named.length ? named : paints) {
      material.userData.ocBodyPaint = true;
      const finish = finishFor(material, { file, distant });
      if (finish) applyFinish(material, finish, { THREE, tier });
    }
    root.traverse(node => {
      if (!node.isMesh || node.isInstancedMesh) return;
      const kind = classifyMesh(node, root, { wheels });
      if (kind !== 'glass' && kind !== 'lamp') return;
      for (const material of materialsOf(node)) {
        if (!material.isMeshStandardMaterial) continue;
        // A pane, a lamp's cover, or a lamp with no cover (an opaque emissive surface: it breaks with a dark hole).
        const name = material.name ?? '';
        if (!material.transparent && !GLAZING.test(name) && !(kind === 'lamp' && LAMP_SURFACE.test(name))) continue;
        installGlass(material, { THREE, kind: kind === 'lamp' ? GLASS_KINDS.acrylic : GLASS_KINDS.tempered });
      }
    });
    // The crash marks' attribute (vehicle-damage crumple.js fills it when a dent lands): on every mesh a paint program draws, all zero
    // until then. One byte a component, shared by every car of the model until the crumple clones a struck mesh.
    root.traverse(node => {
      if (!node.isMesh || node.isInstancedMesh || !materialsOf(node).some(isPaintPatched)) return;
      const geometry = node.geometry;
      if (!geometry.attributes.crumple) {
        geometry.setAttribute('crumple', new THREE.BufferAttribute(new Uint8Array(geometry.attributes.position.count * 2), 2, true));
      }
    });
    // Queued on every tier: MINIMAL holds the queue and bakes it if the tier rises.
    if (bake && !distant && record.index) bakes.push(record);
    return [];
  }

  // ---- cars ---------------------------------------------------------------------------------------------------------------------
  // The skin the damage layer drives (the scratch-system interface of vehicle-damage scratch-gpu.js, plus paintPart for glass).
  function attach(root, options = {}) {
    const skin = wear.attach(root, options);
    const carTier = options.quality ? materialTier(options.quality) : tier;
    const glass = createGlassSkin({ THREE, root, tier: carTier, bursts, now, groundY });
    glassSkins.add(glass);
    const { tick, dispose } = skin;
    const entry = { skin, run: () => { tick(); glass.tick(); }, hostFrame: frame };
    carSkins.add(entry);
    skin.paintPart = (mesh, detail) => {
      const painted = glass.paint(mesh, detail);
      if (painted) stats.glassPanes++;
      return painted;
    };
    skin.tick = () => { entry.hostFrame = frame; entry.run(); };
    skin.dispose = () => {
      carSkins.delete(entry);
      glass.dispose();
      glassSkins.delete(glass);
      dispose();
    };
    Object.defineProperty(skin, 'glass', { get: () => glass });
    return skin;
  }
  const scratchSystem = {
    attach,
    get pool() { return wear.pool; },
    get skins() { return wear.skins; },
    get stats() { return wear.stats; },
    dispose() {},              // the materials system owns it
  };

  // The paint materials of one car root (its own copies where it has them), for a per-car finish.
  function paintMaterialsOf(root) {
    const out = new Set();
    root.traverse(node => {
      if (!node.isMesh) return;
      for (const material of materialsOf(node)) if (isPaintPatched(material) && isBodyPaint(material)) out.add(material);
    });
    return [...out];
  }
  // A build record's paint block on one car (finishes.js resolvePaint). Batched cars draw their model's source material, so a
  // per-car finish shows once the car is drawn on its own (damaged, or a host that does not batch it).
  function setCarPaint(root, paint, { colour = true } = {}) {
    const resolved = resolvePaint(paint);
    for (const material of paintMaterialsOf(root)) {
      applyFinish(material, colour ? resolved.primary : { ...resolved.primary, color: null }, { THREE, tier });
      // The car's own copy keeps its finish when the fleet's grime or tier changes; a source is the model's.
      if (sourceMaterials.has(material)) syncFollowers(material);
      else markCarMaterial(material);
    }
    return resolved;
  }
  // A livery for every car of a model (works with batches) or one car (`skin.setLivery`). Returns the paint job; the texture fills
  // in over the next frames through `update`.
  const liveryJobs = new Set();
  function paintLiveryFor(record, design, { size = tier.livery } = {}) {
    if (!record?.index) return null;
    const target = createLiveryTexture(THREE, size);
    const job = paintLivery(target, record.index, design, { metresPerUV: record.metresPerUV });
    const entry = { job, target };
    liveryJobs.add(entry);
    return entry;
  }
  function setModelLivery(sourceRoot, texture, { on = 1 } = {}) {
    const record = wear.modelOf(sourceRoot);
    for (const material of record?.materials ?? []) {
      const uniforms = paintUniformsOf(material);
      const takes = Boolean(texture) && takesLivery(material);
      uniforms.uOcLivery.value = takes ? texture : shared.blankLivery;
      uniforms.uOcFinish.value.w = takes ? on : 0;
      syncFollowers(material);
    }
  }

  // ---- warm-up ------------------------------------------------------------------------------------------------------------------
  // Staged roots to compile for one loaded asset: the burst cubes once, and with `finishVariants` the other finish programs of its
  // paint materials, so a per-car finish never links in a frame. The pristine programs compile with the asset itself.
  function* warm(assetRoot) {
    if (!warmedBursts && tier.shards > 0) {
      warmedBursts = true;
      yield bursts.stage();
    }
    if (!finishVariants) return;
    const group = new THREE.Group();
    const staged = [];
    assetRoot.traverse(node => {
      if (!node.isMesh || node.isInstancedMesh) return;
      for (const material of materialsOf(node)) {
        if (!isPaintPatched(material) || !isBodyPaint(material) || !material.isMeshPhysicalMaterial) continue;
        for (const program of FINISH_PROGRAMS) {
          const key = `${material.uuid}|${program}`;
          if (warmedPrograms.has(key)) continue;
          warmedPrograms.add(key);
          const name = Object.keys(FINISHES).find(finish => FINISHES[finish].program === program);
          const copy = material.clone();
          applyFinish(copy, { ...resolveFinish({ finish: name }), color: null }, { THREE, tier });
          const mesh = new THREE.Mesh(node.geometry, copy);
          mesh.frustumCulled = false;
          group.add(mesh);
          staged.push(copy);
        }
      }
    });
    if (!staged.length) return;
    // The staged copies stay alive. three frees a program when its last material is disposed, so disposing them here would
    // throw the prewarmed variants away, and the first finish switch would link in a frame (the lab caught it: pearl and satin).
    warmedMaterials.push(...staged);
    yield group;
  }
  // The bake programs, off the frame (call once at load with the renderer).
  // The bake programs compile with compileAsync, never in a frame. update() starts this itself before a first bake, so a host
  // that skips prewarm (or starts on MINIMAL and raises the tier) still never links in play; it only bakes a few frames later.
  function warmBaker(renderer) {
    bakerWarming ??= Promise.resolve().then(() => baker.prewarm(renderer))
      .catch(error => console.warn('vehicle-materials: bake prewarm failed', error))
      .finally(() => { bakerWarm = true; });
    return bakerWarming;
  }
  function prewarm(renderer) {
    return bake && renderer ? warmBaker(renderer) : Promise.resolve();
  }
  const bakeable = () => bake && tier.ao > 0;

  // ---- per frame ----------------------------------------------------------------------------------------------------------------
  function update(renderer, dt = 1 / 60) {
    frame++;
    budget.begin(frame);
    if (!baking && renderer && bakeable()) {
      // A model with a map is done, unless its map is MINIMAL's affinity-only one and this tier draws AO.
      while (bakes.length && bakes[0].grime && (bakes[0].grimeAo || !tier.aoDirections)) bakes.shift();
      if (bakes.length && !bakerWarm) warmBaker(renderer);
      else if (bakes.length) {
        bakingRecord = bakes.shift();
        baking = baker.start(bakingRecord, { size: tier.ao, directions: tier.aoDirections,
          wheels: wheelSpheres(THREE, bakingRecord.scene) });
        baking.startFrame = frame;
      }
    }
    if (baking) {
      const start = now();
      let steps = 0;
      baking.step(renderer, () => ++steps < BAKE_STEPS_PER_FRAME && budget.allows(0.5));
      stats.bakeMs += now() - start;
      if (baking.done) {
        const replaced = baked.get(bakingRecord);
        baked.set(bakingRecord, baking);
        wear.setModelGrime(bakingRecord.scene, baking.texture, { ao: baking.ao });
        replaced?.dispose();
        stats.bakes++;
        stats.lastBakeFrames = frame - baking.startFrame;
        baking = bakingRecord = null;
      }
    }
    for (const entry of liveryJobs) {
      if (!budget.allows(1)) break;
      budget.run(() => entry.job.step(() => budget.allows(1)));
      if (entry.job.done) liveryJobs.delete(entry);
    }
    // A host may tick a car's skin only while the car moves or its damage changes (OpenCity updates a car's visual only when it is
    // dirty). A car that came to rest with a stroke half painted, a field not uploaded or a pane still to burst would then hold
    // `busy` for good, and the mark would never show. Such a car is ticked here once the host has skipped it for a whole frame. Its
    // own ticks are not counted as the host's, so it keeps being caught up until it is idle; an idle car costs one check.
    for (const car of carSkins) {
      if (car.hostFrame >= frame - 1 || !(car.skin.busy || car.skin.glass.pending)) continue;
      car.run();
      stats.catchUpTicks++;
    }
    bursts.update(dt);
  }

  const hooks = {
    onSourceLoaded: (root, { file, distant }) => prepare(root, { file, distant }),
    warm: assetRoot => warm(assetRoot),
    scratches: () => scratchSystem,
  };

  return {
    THREE,
    shared,
    wear,
    baker,
    bursts,
    budget,
    hooks,
    prepare,
    attach,
    warm,
    prewarm,
    update,
    setCarPaint,
    paintMaterialsOf,
    paintLivery: paintLiveryFor,
    setModelLivery,
    // Forget a source the host unloaded (no car may still draw it).
    release(root) {
      const record = wear.modelOf(root);
      if (!record) return;
      if (bakingRecord === record) { baking.dispose(); baking = bakingRecord = null; }
      baked.get(record)?.dispose();
      baked.delete(record);
      const at = bakes.indexOf(record);
      if (at >= 0) bakes.splice(at, 1);
      wear.release(root);
    },
    setFleetGrime: options => wear.setFleetGrime(options),
    setSky: options => shared.setSky(options),
    setSkyFromHemisphere: (light, options) => shared.setSkyFromHemisphere(light, options),
    get quality() { return tierName; },
    setQuality(next) {
      tierName = next;
      tier = materialTier(next);
      budget.setLimit(tier.uploadMs);
      wear.setQuality(next);
      // Up from MINIMAL: the models it baked without AO bake again with it (their affinity map serves until then).
      if (tier.aoDirections > 0) for (const record of baked.keys()) if (!record.grimeAo && !bakes.includes(record)) bakes.push(record);
    },
    get baking() { return baking ? { progress: baking.progress, queued: bakes.length } : bakeable() && bakes.length ? { progress: 0, queued: bakes.length } : null; },
    // True while a bake, a livery paint, a queued scratch, an upload or a glass burst still needs frames. Hosts that draw on
    // demand keep drawing while it holds; it is false at rest, so a parked city costs nothing.
    get busy() {
      if (baking || (bakeable() && bakes.length) || liveryJobs.size || bursts.alive || wear.busy) return true;
      for (const glass of glassSkins) if (glass.pending) return true;
      return false;
    },
    get stats() { return { ...stats, wear: wear.stats, budget: budget.stats, bursts: bursts.alive, glassSkins: glassSkins.size, bakesQueued: bakes.length }; },
    dispose() {
      baking?.dispose();
      baking = null;
      for (const job of baked.values()) job.dispose();
      baked.clear();
      for (const entry of liveryJobs) entry.target.texture.dispose();
      liveryJobs.clear();
      for (const material of warmedMaterials) material.dispose();
      warmedMaterials.length = 0;
      bursts.dispose();
      baker.dispose();
      wear.dispose();
      shared.dispose();
    },
  };
}
