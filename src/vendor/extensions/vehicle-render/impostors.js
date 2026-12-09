// Far cars as octahedral impostors (extensions/impostors) baked from the car's own LOD1 model: one bake per model, the paint
// is a per-instance tint of the Paint parts and the lamps glow by night. Replaces box and silhouette stand-ins: past the
// generated mesh LODs a car is a photograph of the same car, cross-faded in and out with a dither.
//
//   const impostors = createVehicleImpostors({ renderer, scene, loadSource: (id, lod) => models.loadSource(id, lod),
//     resolveModel });
//   await impostors.prepare(['aster_sedan', ...]);
//   impostors.show(key, modelId, paint, position, yaw, { lamp, now });  // fades in; impostors.opaque(key) once it covers
//   impostors.hide(key, { now, fade: true });                          // fades out, then frees the instance
//   impostors.update(now);                                             // advances the fades, once per frame
//
// Bakes stay off the start-up path: with `held: true` none starts until `hold(false)` (call it after the first frames), and
// then they run one at a time, at most one per animation frame and `bakeGap` seconds apart, each after its capture
// programs have linked off the main thread. Until its model is baked a car keeps its mesh (`show` returns false).
import { bakeOctahedral, compileCapture, createOctahedralImpostors, PART } from '../impostors/index.js';
import { VEHICLE_LAMPS, VEHICLE_LAMPS_OPTIONAL } from '../vehicle/visuals.js';

/** Atlas per tier: sprites per side and pixels per sprite (bytes per model: two RGBA8 textures with mips). */
export const VEHICLE_IMPOSTOR_TIERS = Object.freeze({
  HIGH: { sprites: 12, spriteSize: 64 },
  MEDIUM: { sprites: 12, spriteSize: 56 },
  LOW: { sprites: 10, spriteSize: 48 },
  MINIMAL: { sprites: 8, spriteSize: 48 },
});
export const IMPOSTOR_FADE_SECONDS = 0.35;
const LAMP_NODES = new Set([...Object.values(VEHICLE_LAMPS), ...Object.values(VEHICLE_LAMPS_OPTIONAL)].flat());
const HIDDEN = new Set(['CargoVolume']);

/** Part classes of a car: its paint takes the tint, its lamp lenses glow. */
export function vehicleImpostorClassifier(definition) {
  const paint = definition.schema === 1 ? 'Paint_DeepPetrol_MetallicClearcoat' : 'Paint';
  return (material, mesh) => {
    for (let node = mesh; node; node = node.parent) {
      if (HIDDEN.has(node.name)) return null;
      if (LAMP_NODES.has(node.name)) return material.emissive ? PART.LAMP : PART.PLAIN;
    }
    if (material.name === paint) return PART.TINT;
    if (definition.schema === 1 && material.name?.startsWith('Lamp_LED')) return PART.LAMP;
    return PART.PLAIN;
  };
}

export function createVehicleImpostors({ renderer, scene, loadSource, resolveModel, quality = 'HIGH', capacity = 160, lod = 1,
  held = false, bakeGap = 0.12 }) {
  let tier = VEHICLE_IMPOSTOR_TIERS[quality] ? quality : 'HIGH';
  const models = new Map();   // modelId -> { bake, batch } | Promise
  const shown = new Map();    // key -> { modelId, fade, target, from, at }
  let generation = 0;
  // Bakes waiting for their turn (FIFO); a turn is handed out by `pump`, one per animation frame, `bakeGap` apart.
  const turns = [];
  let lastBake = -Infinity, pumping = false;
  const clock = () => (globalThis.performance?.now() ?? Date.now()) / 1000;
  const nextFrame = callback => (globalThis.requestAnimationFrame ? requestAnimationFrame(callback) : setTimeout(callback, 16));
  function pump() {
    if (pumping || held || !turns.length) return;
    pumping = true;
    nextFrame(() => {
      pumping = false;
      if (held || !turns.length) return;
      if (clock() - lastBake < bakeGap) { pump(); return; }
      lastBake = clock();
      turns.shift()();
      pump();
    });
  }
  const turn = () => new Promise(resolve => { turns.push(resolve); pump(); });

  async function bakeModel(modelId) {
    const own = generation;
    const source = await loadSource(modelId, lod);
    if (own !== generation) return null;
    const { definition } = resolveModel(modelId);
    const root = source.clone(true);
    root.name = modelId;
    const options = { ...VEHICLE_IMPOSTOR_TIERS[tier], classify: vehicleImpostorClassifier(definition), name: modelId };
    await turn();
    if (own !== generation) return null;
    // Link the capture programs off the main thread, then wait for another turn to draw the atlas.
    await compileCapture(renderer, root, { classify: options.classify, frameMatrix: null });
    if (own !== generation) return null;
    await turn();
    if (own !== generation) return null;
    const bake = bakeOctahedral(renderer, root, options);
    const batch = createOctahedralImpostors({ scene, bake, capacity, name: `Far cars ${modelId}` });
    const entry = { bake, batch };
    models.set(modelId, entry);
    return entry;
  }

  function model(modelId) {
    const entry = models.get(modelId);
    if (entry && !(entry instanceof Promise)) return entry;
    if (!entry) {
      const pending = bakeModel(modelId).catch(error => { models.delete(modelId); console.warn('impostor bake', modelId, error); return null; });
      models.set(modelId, pending);
    }
    return null;
  }

  function write(key, item) {
    const entry = models.get(item.modelId);
    if (!entry || entry instanceof Promise) return false;
    return entry.batch.set(key, item.x, item.y, item.z, item.yaw, item.paint, item.fade, item.lamp);
  }

  function drop(key, item) {
    const entry = models.get(item.modelId);
    if (entry && !(entry instanceof Promise)) entry.batch.remove(key);
    shown.delete(key);
  }

  function clear() {
    generation++;
    // Every turn still queued is an old generation's bake: hand them all out now (each ends at its generation check) instead
    // of one per `bakeGap`. A run of tier switches queued one per model per switch, and the new tier's bakes waited seconds
    // behind them (24 switches: about 11 s with no far cars).
    for (const resolve of turns.splice(0)) resolve();
    for (const entry of models.values()) {
      if (entry instanceof Promise) continue;
      entry.batch.dispose();
      entry.bake.dispose();
    }
    models.clear();
    for (const item of shown.values()) item.fade = 0;
  }

  return {
    /** Holds (true) or releases (false) the bakes; a held model's `show` keeps returning false. */
    hold(on = true) { held = Boolean(on); pump(); },
    get held() { return held; },
    /** Bakes the given models (resolves when all are baked; held bakes wait for `hold(false)`). */
    async prepare(modelIds) {
      await Promise.all(modelIds.map(id => (model(id), models.get(id))));
    },
    /** Rebakes at the atlas size of a quality tier. */
    setTier(next) {
      if (!VEHICLE_IMPOSTOR_TIERS[next] || next === tier) return;
      tier = next;
      const keep = [...shown];
      clear();
      shown.clear();
      for (const [key, item] of keep) shown.set(key, item);
    },
    ready: modelId => Boolean(model(modelId)),
    /**
     * Shows (or moves) car `key` as an impostor. A new one fades in over IMPOSTOR_FADE_SECONDS; until `opaque(key)` the
     * caller keeps drawing its model. Returns false while the model's bake is not ready (keep the model then).
     */
    show(key, modelId, paint, [x, y, z], yaw, { lamp = 0, now = 0, fade = true } = {}) {
      if (!model(modelId)) return false;
      let item = shown.get(key);
      if (item && item.modelId !== modelId) { drop(key, item); item = null; }
      if (!item) {
        item = { modelId, fade: fade ? 0 : 1, target: 1, from: fade ? 0 : 1, at: now };
        shown.set(key, item);
      } else if (item.target !== 1) {
        item.from = item.fade; item.target = 1; item.at = now;
      }
      Object.assign(item, { paint, x, y, z, yaw, lamp });
      if (!write(key, item)) { shown.delete(key); return false; }
      return true;
    },
    /** True once car `key`'s impostor covers its model (the model may be dropped). */
    opaque: key => (shown.get(key)?.fade ?? 0) >= 1,
    has: key => shown.has(key),
    /** Hides car `key`: fades out (its model should be showing) or, with `fade: false`, at once. */
    hide(key, { now = 0, fade = true } = {}) {
      const item = shown.get(key);
      if (!item) return false;
      if (!fade || item.fade <= 0) { drop(key, item); return true; }
      if (item.target !== 0) { item.from = item.fade; item.target = 0; item.at = now; }
      return true;
    },
    /** Advances the fades; true while any is still running (keep drawing frames). */
    update(now) {
      let busy = false;
      for (const [key, item] of shown) {
        if (item.fade === item.target) continue;
        busy = true;
        const t = Math.min(1, Math.max(0, (now - item.at) / IMPOSTOR_FADE_SECONDS));
        item.fade = item.from + (item.target - item.from) * t;
        if (t >= 1) item.fade = item.target;
        if (item.fade <= 0 && item.target === 0) { drop(key, item); continue; }
        const entry = models.get(item.modelId);
        if (entry && !(entry instanceof Promise)) entry.batch.fade(key, item.fade);
      }
      return busy;
    },
    /** Every instance's key (for a caller to drop the ones it no longer reports). */
    keys: () => shown.keys(),
    /** One instanced draw per model with any instance. */
    stats() {
      let instances = 0, draws = 0, bytes = 0, baked = 0;
      for (const entry of models.values()) {
        if (entry instanceof Promise) continue;
        baked++;
        bytes += entry.bake.bytes;
        instances += entry.batch.count;
        if (entry.batch.count) draws++;
      }
      return { tier, baked, instances, draws, bytes };
    },
    /** Roots for a warm-up pass (one instance per baked model compiles the program). */
    get meshes() { return [...models.values()].filter(entry => !(entry instanceof Promise)).map(entry => entry.batch.mesh); },
    dispose() { clear(); shown.clear(); },
  };
}
