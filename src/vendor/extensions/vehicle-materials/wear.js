// The wear system: per model, a UV1 atlas (authored, or generated at load) and a surface index of the rest pose; per car, a pooled
// wear field in UV1 that the paint patch draws (paint-material.js), plus the car's dirt and mud levels and its livery.
//
// It keeps the skin interface of vehicle-damage scratch-gpu.js (attach / set / add / tick / warm / inherit / original / dispose,
// strokes / masked / active), so it drops into createDamageVisual's `scratches` option and the vehicle kit's `scratches` hook as is.
// The strokes and the `vehicle:scratch` events are unchanged (VEHICLE_SYSTEM_DIRECTION section 13); only where they are painted
// changed: into UV1, which the crumple never moves, so a mark follows its dent.
//
// Costs (A7 rules): `prepare` runs at load (UV1 generation 80-130 ms per near-LOD model on the cars of 2026-12; once per model). A
// car allocates nothing until its first stroke, dirt or livery. Paints and uploads run inside a shared per-frame budget; a stroke
// that does not fit waits for the next frame, so a returning car's marks reappear over a few frames rather than in one long one.
import { classifyMesh } from '../vehicle-damage/crumple.js';
import { createMaskPool } from '../vehicle-damage/scratch-gpu.js';
import { pushStrokes, sanitizeStrokes } from '../vehicle-damage/scratch-model.js';
import { UV1_COVERAGE_MIN, analyseUV1, generateBoxUV1, modelPositions } from './uv1.js';
import { clearField, createSurfaceIndex, fieldPeriod, startStroke } from './wear-paint.js';
import { PAINT_KINDS, createPaintShared, installPaint, isPaintPatched, markCarMaterial, paintUniformsOf, retierFinish, syncFollowers }
  from './paint-material.js';
import { createFrameBudget, materialTier } from './tiers.js';

// Which body materials take wear, and which of them are plastic. Anything else on the body (cavities, chassis, chrome, lettering)
// keeps its own look. Black trim (a rub strip, an arch lip, a window surround) is plastic: it takes grime and AO but no scratches (a
// grey wash over a rub strip and a pale patch on an arch liner read as mask bleed in the blind review), and it still stands proud
// in the stroke's contact plane, so the paint behind a rub strip stays clean.
export const WEAR_MATERIAL = /paint|plastic|skin|bumper|body|panel|wrap|livery|trim/i;
export const NOT_WEAR_MATERIAL = /cavity|chassis|engine|lettering|plate|reservoir|chrome|glass|lamp|light|interior|tyre|tire|rubber|carpet/i;
export const PLASTIC_MATERIAL = /plastic|cladding|trim/i;
export const isWearMaterial = material => Boolean(material?.name) && WEAR_MATERIAL.test(material.name) && !NOT_WEAR_MATERIAL.test(material.name);
export const wearKind = material => PLASTIC_MATERIAL.test(material?.name ?? '') ? PAINT_KINDS.plastic : PAINT_KINDS.paint;
// The body colour by name: the paint a car's finish and colour go to. Other paint-kind wear materials (a box van's skin, a steel
// bumper, a caliper) keep their authored look and take only the wear.
export const BODY_PAINT = /paint|body_?colou?r/i;
export const NOT_BODY_PAINT = /caliper|brake|accent|stripe|trim|skin|bumper/i;
export const isBodyPaintName = material => isWearMaterial(material) && wearKind(material) === PAINT_KINDS.paint
  && BODY_PAINT.test(material.name) && !NOT_BODY_PAINT.test(material.name);
// A paint normal map that only carries flake grain (named for it), which the patch's own flakes replace.
export const FLAKE_MAP = /flake|sparkle|glitter/i;
// The materials a livery prints on: the body colour and a skin or panel (a box van's box). Plastic, trim, a steel bumper and a
// caliper keep their own look under a wrap.
export const LIVERY_MATERIAL = /skin|panel|wrap|livery/i;
export const takesLivery = material => isBodyPaintName(material) || (isWearMaterial(material)
  && wearKind(material) === PAINT_KINDS.paint && LIVERY_MATERIAL.test(material.name) && !/caliper|brake|bumper/i.test(material.name));
const supported = material => Boolean(material?.isMeshStandardMaterial);
const materialsOf = node => Array.isArray(node.material) ? node.material : node.material ? [node.material] : [];

const UPLOAD_INTERVAL_MS = 90;
const EVICT_RETRY_MS = 2500;
const STROKE_ESTIMATE_MS = 2;
const SLICE_ESTIMATE_MS = 0.3;   // a stroke that stopped for the frame goes on when this much room is left
const TRIANGLE_ESTIMATE_MS = 0.02;
const UPLOAD_ESTIMATE_MS = 0.4;  // a whole 512 x 512 field; it scales with the field's texels
// Unpainted plastic packs into the generated UV1 at this share of the paint's linear density (uv1.js `density`).
const PLASTIC_DENSITY = 1 / 3;
// The inside of a load box (a van's cargo bay) is wear-kind paint nobody sees from outside: it takes no UV1 (it was a sixth of the
// Tolvan's atlas) and keeps the facing-based grime.
const HIDDEN_PART = /cargo/i;
const hidden = (node, root) => { for (let at = node; at && at !== root; at = at.parent) if (HIDDEN_PART.test(at.name ?? '')) return true; return false; };

// Raw component of an attribute (no normalisation), for re-laying out a geometry without changing its stored values.
function rawReader(attribute) {
  if (attribute.isInterleavedBufferAttribute) {
    const { array, stride } = attribute.data, offset = attribute.offset;
    return (vertex, k) => array[vertex * stride + offset + k];
  }
  const { array, itemSize } = attribute;
  return (vertex, k) => array[vertex * itemSize + k];
}

// Rebuild a geometry on the generated vertex layout: every attribute gathered through `remap` (new -> old vertex), the new index and
// uv1. Triangle order is kept, so groups stay valid. An authored uv1 moves to uv2 (`keepAuthoredUV1` points its textures there).
export function relayoutGeometry(THREE, geometry, { index, remap, uv1 }) {
  const gather = (attribute) => {
    const read = rawReader(attribute);
    const Type = (attribute.isInterleavedBufferAttribute ? attribute.data.array : attribute.array).constructor;
    const { itemSize } = attribute;
    const array = new Type(remap.length * itemSize);
    for (let i = 0; i < remap.length; i++) for (let k = 0; k < itemSize; k++) array[i * itemSize + k] = read(remap[i], k);
    return new THREE.BufferAttribute(array, itemSize, attribute.normalized);
  };
  for (const [name, attribute] of Object.entries(geometry.attributes)) geometry.setAttribute(name, gather(attribute));
  for (const [name, list] of Object.entries(geometry.morphAttributes ?? {})) geometry.morphAttributes[name] = list.map(gather);
  if (geometry.attributes.uv1 && !geometry.attributes.uv2) geometry.setAttribute('uv2', geometry.attributes.uv1);
  geometry.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
  const vertices = remap.length;
  geometry.setIndex(new THREE.BufferAttribute(vertices > 65535 ? index : Uint16Array.from(index), 1));
  return geometry;
}

// A generated atlas takes UV1, but an authored model may bake its own maps into it (the Mote's occlusion map reads texCoord 1).
// Those textures move to channel 2, where relayoutGeometry left the authored UV1, as copies sharing the image (one upload). Any
// other mesh wearing such a material gets uv2 too, as the same attribute as its uv1. A mesh outside the atlas that wears a wear
// material (the Mote's wheel trim) loses its authored uv1 altogether: it would read the wear field and the grime bake at texels
// that belong to the body. Runs at load, before the programs compile. `relaid` maps each relaid geometry to its mesh's materials.
export function keepAuthoredUV1(scene, relaid, wearMaterials = new Set()) {
  const readsUV1 = material => Object.values(material).some(value => value?.isTexture && value.channel === 1);
  const follows = new Set();
  for (const list of relaid.values()) for (const material of list) if (readsUV1(material)) follows.add(material);
  scene.traverse(node => {
    const geometry = node.geometry;
    if (!node.isMesh || relaid.has(geometry) || !geometry.attributes.uv1) return;
    const list = materialsOf(node);
    const needs = list.some(material => follows.has(material));
    if (needs && !geometry.attributes.uv2) geometry.setAttribute('uv2', geometry.attributes.uv1);
    const stuck = list.some(material => !follows.has(material) && readsUV1(material));
    if (!stuck && list.some(material => wearMaterials.has(material))) geometry.deleteAttribute('uv1');
  });
  const moved = new Map();
  for (const material of follows) {
    for (const [key, value] of Object.entries(material)) {
      if (!value?.isTexture || value.channel !== 1) continue;
      if (!moved.has(value)) moved.set(value, Object.assign(value.clone(), { channel: 2 }));
      material[key] = moved.get(value);
    }
    material.needsUpdate = true;
  }
  return moved.size;
}

// Every mesh that wears a material of the atlas gets the UV attributes its charted meshes have. A part left out of the atlas (trim in
// a wheel arch, a caliper, the cargo bay) takes a constant uv1, and a constant uv2 where the material's charted meshes have one. It
// reads (0, 0) as it did with no attribute (a missing attribute reads 0, and the paint draws UV1 features only where the UV varies),
// but each material keeps one vertex layout: the vehicle renderer batches by material and layout, and the split cost one more
// instanced draw per material and car (+23 draws in the GPU bench's drive). Returns the number of attributes added.
export function matchUVLayout(THREE, scene, charted) {
  const names = new Map();
  for (const mesh of charted) {
    for (const material of materialsOf(mesh)) {
      if (!names.has(material)) names.set(material, new Set());
      for (const name of ['uv1', 'uv2']) if (mesh.geometry.attributes[name]) names.get(material).add(name);
    }
  }
  let added = 0;
  scene.traverse(node => {
    if (!node.isMesh || node.isInstancedMesh) return;
    const { attributes } = node.geometry;
    for (const material of materialsOf(node)) {
      for (const name of names.get(material) ?? []) {
        if (attributes[name]) continue;
        node.geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(attributes.position.count * 2), 2));
        added++;
      }
    }
  });
  return added;
}

function positionsOf(geometry) {
  const attribute = geometry.attributes.position;
  const read = rawReader(attribute);
  const out = new Float32Array(attribute.count * 3);
  for (let i = 0; i < attribute.count; i++) for (let k = 0; k < 3; k++) out[i * 3 + k] = read(i, k);
  return out;
}
function normalsOf(geometry, matrix) {
  const attribute = geometry.attributes.normal;
  if (!attribute) return null;
  const n = new Float32Array(attribute.count * 3);
  const m = matrix;
  for (let i = 0; i < attribute.count; i++) {
    const x = attribute.getX(i), y = attribute.getY(i), z = attribute.getZ(i);
    // The linear part is enough for the sign test the surface index makes.
    n[i * 3] = m[0] * x + m[4] * y + m[8] * z;
    n[i * 3 + 1] = m[1] * x + m[5] * y + m[9] * z;
    n[i * 3 + 2] = m[2] * x + m[6] * y + m[10] * z;
  }
  return n;
}

export function createWearSystem({ THREE, shared, quality = 'MEDIUM', budget, now = () => performance.now(), frame } = {}) {
  if (!THREE) throw new TypeError('createWearSystem needs THREE');
  const ownShared = !shared;
  shared ??= createPaintShared(THREE);
  budget ??= createFrameBudget({ now, ms: materialTier(quality).uploadMs });
  let tier = materialTier(quality);
  const models = new WeakMap();      // source scene -> model record
  const byGeometry = new WeakMap();  // wear geometry -> model record
  // A geometry's userData object -> model record: BufferGeometry.copy shares userData, so a dented clone (crumple.js) still finds it.
  const byData = new WeakMap();
  const recordOf = geometry => geometry ? byGeometry.get(geometry) ?? byData.get(geometry.userData) ?? null : null;
  // The fleet's grime (weather, the city's state): every model's source materials, and so every batched car, read it; a car's own
  // setGrime overrides it.
  const fleet = { dirt: 0, mud: 0 };
  const make = size => {
    const data = new Uint8Array(size * size * 4);
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.colorSpace = THREE.NoColorSpace;
    texture.flipY = false;
    texture.generateMipmaps = false;
    const field = { size, data, texture };
    clearField(field);
    texture.needsUpdate = true;
    return field;
  };
  const pool = createMaskPool({ make, clear: clearField });
  const skins = new Set();
  const records = new Set();         // every prepared model (strong: a renderer keeps its sources for its lifetime)
  const stats = { prepared: 0, generatedUV1: 0, authoredUV1: 0, movedTextures: 0, filledUV: 0, prepareMs: 0, strokePaints: 0, strokeSlices: 0, strokeMs: 0, uploads: 0, deferred: 0 };
  const beginFrame = () => budget.begin(frame ? frame() : Math.floor(now() / 8));

  // ---- models -------------------------------------------------------------------------------------------------------------------
  // Call once per loaded source scene, before any car is cloned from it. Near LODs get UV1 (authored if it meets the contract,
  // generated otherwise) and a surface index; every LOD's wear materials get the paint patch, so a far LOD reflects the same sky.
  function prepare(scene, { distant = false, wheels = [] } = {}) {
    if (models.has(scene)) return models.get(scene);
    const start = now();
    scene.updateMatrixWorld(true);
    const inverse = new THREE.Matrix4().copy(scene.matrixWorld).invert();
    const meshes = [];
    const materials = new Set();
    scene.traverse(node => {
      if (!node.isMesh || node.isInstancedMesh) return;
      const wear = materialsOf(node).filter(material => isWearMaterial(material) && supported(material));
      if (!wear.length || classifyMesh(node, scene, { wheels }) !== 'body' || hidden(node, scene)) return;
      for (const material of wear) {
        installPaint(material, { THREE, shared, kind: wearKind(material) });
        // A body paint's baked flake normal map (vireo's T_PaintFlake_N): the patch draws the flakes itself, filtered and scaled per
        // tier; the map's per-texel tilt lit the whole panel as a fine grain on every tier (blind review 9). Dropped at load, before
        // the first compile, so no program changes later.
        if (isBodyPaintName(material) && FLAKE_MAP.test(material.normalMap?.name ?? '')) material.normalMap = null;
        materials.add(material);
      }
      meshes.push(node);
    });
    const record = { scene, distant, materials, meshes, index: null, metresPerUV: 0, grime: null, uv1: null };
    models.set(scene, record);
    records.add(record);
    for (const material of materials) {
      const value = paintUniformsOf(material).uOcDirt.value;
      value.x = fleet.dirt;
      value.y = fleet.mud;
      value.z = tier.grime;
    }
    if (distant || !meshes.length) { stats.prepareMs += now() - start; return record; }
    // A geometry two wear meshes share (a mirrored door) needs a chart of its own for each placement.
    const seen = new Set();
    for (const mesh of meshes) {
      if (seen.has(mesh.geometry)) mesh.geometry = mesh.geometry.clone();
      seen.add(mesh.geometry);
    }
    const matrix = new THREE.Matrix4();
    // A mesh whose wear materials are all plastic packs sparser, unless one of them is also on a mesh with paint (a material's
    // charts must share one density: the shader turns its UV1 into metres with one number per material).
    const wearOf = mesh => materialsOf(mesh).filter(material => materials.has(material));
    const onPaint = new Set();
    for (const mesh of meshes) {
      const list = wearOf(mesh);
      if (list.some(material => wearKind(material) !== PAINT_KINDS.plastic)) for (const material of list) onPaint.add(material);
    }
    const densityOf = mesh => wearOf(mesh).every(material => wearKind(material) === PAINT_KINDS.plastic && !onPaint.has(material))
      ? PLASTIC_DENSITY : 1;
    const parts = meshes.map(mesh => {
      const geometry = mesh.geometry;
      matrix.multiplyMatrices(inverse, mesh.matrixWorld);
      return {
        mesh, geometry, matrix: matrix.elements.slice(), density: densityOf(mesh),
        positions: positionsOf(geometry), index: geometry.index ? geometry.index.array : null,
        uv1: geometry.attributes.uv1 ? Float32Array.from({ length: geometry.attributes.uv1.count * 2 },
          (_, k) => k % 2 ? geometry.attributes.uv1.getY(k >> 1) : geometry.attributes.uv1.getX(k >> 1)) : null,
      };
    });
    const authored = parts.every(part => part.uv1) ? analyseUV1(parts, { minCoverage: UV1_COVERAGE_MIN }) : null;
    let metresPerUV;
    if (authored?.ok) {
      metresPerUV = authored.metresPerUV;
      stats.authoredUV1++;
    } else {
      const generated = generateBoxUV1(parts);
      const relaid = new Map();
      parts.forEach((part, i) => {
        relayoutGeometry(THREE, part.geometry, generated.parts[i]);
        relaid.set(part.geometry, materialsOf(part.mesh));
        part.positions = positionsOf(part.geometry);
        part.index = part.geometry.index.array;
        part.uv1 = generated.parts[i].uv1;
      });
      stats.movedTextures += keepAuthoredUV1(scene, relaid, materials);
      metresPerUV = generated.metresPerUV;
      stats.generatedUV1++;
    }
    stats.filledUV += matchUVLayout(THREE, scene, meshes);
    record.uv1 = authored?.ok ? 'authored' : 'generated';
    record.metresPerUV = metresPerUV;
    record.index = createSurfaceIndex(parts.map(part => ({
      positions: modelPositions(part), index: part.index, uv1: part.uv1, normals: normalsOf(part.geometry, part.matrix),
      twoSided: materialsOf(part.mesh).some(material => material.side === THREE.DoubleSide),
    })));
    for (const part of parts) {
      byGeometry.set(part.geometry, record);
      byData.set(part.geometry.userData, record);
    }
    // Metres per UV unit per material (the shader's UV1 -> metres): a sparser plastic chart holds more metres per unit.
    for (const material of materials) {
      const sparse = record.uv1 === 'generated' && wearKind(material) === PAINT_KINDS.plastic && !onPaint.has(material);
      paintUniformsOf(material).uOcModel.value.x = sparse ? metresPerUV / PLASTIC_DENSITY : metresPerUV;
    }
    stats.prepared++;
    stats.prepareMs += now() - start;
    return record;
  }

  // A baked grime map (ao-bake.js) for a model: every car of it, the batched instances included, reads it at once. `ao` false: the
  // map holds the dirt and mud affinities and, in R, only a shelter term (wheel wells, underbody: MINIMAL's bake), not a full AO.
  function setModelGrime(scene, texture, { ao = true } = {}) {
    const record = models.get(scene);
    if (!record) return;
    record.grime = texture;
    record.grimeAo = Boolean(texture) && ao;
    for (const material of record.materials) grimeSwitches(paintUniformsOf(material), record);
  }
  // The map's switches for this tier: read where the tier bakes (MINIMAL's map is affinities only), read bicubic with the AO's graze
  // fade handed over where the tier draws AO. R darkens on every tier that reads the map.
  function grimeSwitches(uniforms, record) {
    uniforms.uOcGrime.value = record.grime ?? shared.blankGrime;
    uniforms.uOcModel.value.y = record.grime && tier.ao > 0 ? 1 : 0;
    uniforms.uOcModel.value.z = record.grimeAo && tier.ao > 0 && tier.aoDirections > 0 ? 1 : 0;
  }

  // ---- cars ---------------------------------------------------------------------------------------------------------------------
  function attach(root, { quality: carQuality, wheels = [] } = {}) {
    let carTier = carQuality ? materialTier(carQuality) : tier;
    let record = null;
    root.traverse(node => { if (!record && node.isMesh) record = recordOf(node.geometry); });
    const skin = {};
    const strokes = [];
    const queue = [];                  // strokes waiting to be painted (new, grown, or a repaint after an eviction)
    const clones = new Map();          // shared source material -> this car's copy
    const origin = new Map();          // this car's copy -> source material
    const swaps = new Map();           // mesh -> material(s) before the swap
    let field = null, active = false, dirty = false, uploaded = -Infinity, retryAt = 0, disposed = false;
    let job = null;                    // the stroke being painted, when it did not fit one frame
    let dirt = null, mud = null, livery = null, liveryOn = 0;
    const wearMeshes = [];

    function scan() {
      root.traverse(node => {
        if (!node.isMesh || !record || recordOf(node.geometry) !== record && !record.meshes.some(mesh => mesh.name === node.name)) return;
        if (classifyMesh(node, root, { wheels }) !== 'body') return;
        if (materialsOf(node).some(isPaintPatched)) wearMeshes.push(node);
      });
    }
    // This car's own copies of the materials it shares with other cars (a plastic bumper is one material for the whole fleet).
    function ensure() {
      if (active || disposed) return active;
      if (!record?.index) return false;
      scan();
      for (const mesh of wearMeshes) {
        const before = mesh.material;
        const own = material => {
          if (!isPaintPatched(material) || !record.materials.has(material)) return material;
          if (!clones.has(material)) {
            const copy = material.clone();
            clones.set(material, copy);
            origin.set(copy, material);
          }
          return clones.get(material);
        };
        const next = Array.isArray(before) ? before.map(own) : own(before);
        if (next !== before && (!Array.isArray(before) || next.some((material, i) => material !== before[i]))) {
          swaps.set(mesh, before);
          mesh.material = next;
        }
      }
      active = true;
      sync();
      return true;
    }
    // Car-level uniforms onto every patched material the car's wear meshes hold now (the damage layer swaps in copies of its own).
    function sync() {
      const texture = field?.texture ?? shared.blankField;
      for (const mesh of wearMeshes) {
        for (const material of materialsOf(mesh)) {
          const uniforms = paintUniformsOf(material);
          if (!uniforms || record?.materials.has(material)) continue;
          markCarMaterial(material);
          uniforms.uOcField.value = texture;
          uniforms.uOcWear.value.x = field && uniforms.uOcWear.value.z < 0.5 ? 1 : 0;  // plastic takes no scratches
          uniforms.uOcWear.value.y = carTier.detail;
          uniforms.uOcWear.value.w = field?.period ?? 0.28;
          uniforms.uOcDirt.value.x = dirt ?? fleet.dirt;
          uniforms.uOcDirt.value.y = mud ?? fleet.mud;
          uniforms.uOcDirt.value.z = carTier.grime;
          retierFinish(material, carTier);
          if (livery) {
            const takes = takesLivery(material);
            uniforms.uOcLivery.value = takes ? livery : shared.blankLivery;
            uniforms.uOcFinish.value.w = takes ? liveryOn : 0;
          }
        }
      }
      for (const [source, copy] of clones) if (source.color && copy.color && !copy.color.equals(source.color)) copy.color.copy(source.color);
    }

    function take() {
      if (field || disposed || !record?.index) return;
      field = pool.acquire(skin, carTier.wear, carTier.wearFields);
      // The phase period of this car's lines (wear-paint.js): a pooled field may come from a car of another model or tier.
      field.period = fieldPeriod(record.metresPerUV, field.size);
      dropJob();
      queue.length = 0;
      queue.push(...strokes);
      dirty = true;
      uploaded = -Infinity;
      sync();
    }
    skin.evicted = () => {
      field = null;
      dropJob();
      queue.length = 0;
      retryAt = now() + EVICT_RETRY_MS;
      sync();
    };
    // Paint queued strokes inside the frame budget. A stroke stops between triangles when the frame is full and goes on next frame.
    function drain() {
      while ((job || queue.length) && field) {
        if (!budget.allows(job ? SLICE_ESTIMATE_MS : STROKE_ESTIMATE_MS)) { stats.deferred++; return; }
        if (!job) job = startStroke(field, record.index, queue.shift());
        const start = now();
        const finished = budget.run(() => job.step(() => budget.allows(TRIANGLE_ESTIMATE_MS)));
        stats.strokeMs += now() - start;
        dirty = true;
        if (!finished) { stats.strokeSlices++; return; }
        stats.strokePaints++;
        job = null;
      }
    }
    // The field went away or is repainted from the stroke list: an unfinished stroke is dropped (take() queues every stroke again).
    function dropJob() {
      job?.cancel();
      job = null;
    }

    Object.defineProperties(skin, {
      active: { get: () => active },
      strokes: { get: () => strokes },
      masked: { get: () => Boolean(field) },
      field: { get: () => field },
      record: { get: () => record },
      pending: { get: () => queue.length + (job ? 1 : 0) },
      // Strokes queued or half painted, or a painted field not yet uploaded: the host should draw another frame.
      busy: { get: () => active && Boolean(field) && (queue.length > 0 || job !== null || dirty) },
      grime: { get: () => ({ dirt: dirt ?? fleet.dirt, mud: mud ?? fleet.mud }) },
    });
    Object.assign(skin, {
      set(list) {
        strokes.length = 0;
        pushStrokes(strokes, sanitizeStrokes(list, carTier.strokes), carTier.strokes);
        dropJob();
        queue.length = 0;
        if (!strokes.length) {
          if (field) { pool.release(skin); field = null; sync(); }
          return;
        }
        if (field) { pool.release(skin); field = null; }
        if (ensure()) take();
      },
      add(list) {
        for (const stroke of list) {
          // A scrape that grew arrives again as the same stroke (same kind and seed): it replaces its earlier copy and is painted
          // again over itself (max-blending makes that the same as painting the grown stroke once).
          const at = strokes.findIndex(item => item === stroke || (item.k === stroke.k && item.seed === stroke.seed));
          if (at >= 0) strokes[at] = stroke;
          else pushStrokes(strokes, [stroke], carTier.strokes);
          const queued = queue.findIndex(item => item.k === stroke.k && item.seed === stroke.seed);
          if (queued >= 0) queue[queued] = stroke;
          else queue.push(stroke);
        }
        if (!ensure()) return;
        if (!field) { take(); return; }
        // A new mark shows at once when the frame has room for it.
        beginFrame();
        drain();
      },
      tick() {
        if (!active) return;
        const time = now();
        if (!field) {
          if (time >= retryAt && strokes.length) take();
          sync();
          return;
        }
        pool.touch(skin);
        beginFrame();
        drain();
        if (dirty && time - uploaded >= UPLOAD_INTERVAL_MS && budget.allows(UPLOAD_ESTIMATE_MS * (field.size / 512) ** 2)) {
          budget.run(() => { field.texture.needsUpdate = true; });
          uploaded = time;
          dirty = false;
          stats.uploads++;
        }
        sync();
      },
      // Dirt (0 clean .. 1 caked road film) and mud (0 .. 1 splashed to the sills), per car; null goes back to the fleet's.
      setGrime({ dirt: nextDirt = dirt, mud: nextMud = mud } = {}) {
        const clamp = value => value == null ? null : Math.min(1, Math.max(0, value));
        dirt = clamp(nextDirt);
        mud = clamp(nextMud);
        if (dirt != null || mud != null) ensure();
        if (active) sync();
      },
      // A livery texture in UV1 (livery.js): shown over the paint where its alpha is set.
      setLivery(texture, { on = 1 } = {}) {
        livery = texture ?? shared.blankLivery;
        liveryOn = texture ? on : 0;
        if (texture) ensure();
        if (active) sync();
      },
      setQuality(next) {
        carTier = materialTier(next);
        if (field && field.size !== carTier.wear) { dropJob(); pool.release(skin); field = null; take(); }
        if (active) sync();
      },
      // The damage layer's paint() copies a patched material: the copy re-installs the patch itself (paint-material.js clone()).
      inherit() {},
      original(material) {
        return Array.isArray(material) ? material.map(item => origin.get(item) ?? item) : origin.get(material) ?? material;
      },
      warm() { return ensure(); },
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const [mesh, before] of swaps) {
          if ([mesh.material].flat().some(material => origin.has(material))) mesh.material = before;
        }
        swaps.clear();
        for (const copy of clones.values()) copy.dispose();
        clones.clear();
        origin.clear();
        dropJob();
        pool.release(skin);
        skins.delete(skin);
        field = null;
        active = false;
      },
    });
    skins.add(skin);
    return skin;
  }

  return {
    shared,
    budget,
    pool,
    prepare,
    setModelGrime,
    attach,
    modelOf: scene => models.get(scene) ?? null,
    recordOf,
    // Grime for every car at once (no per-car copies, so batched cars show it too).
    setFleetGrime({ dirt = fleet.dirt, mud = fleet.mud } = {}) {
      fleet.dirt = Math.min(1, Math.max(0, dirt));
      fleet.mud = Math.min(1, Math.max(0, mud));
      for (const record of records) for (const material of record.materials) {
        const value = paintUniformsOf(material).uOcDirt.value;
        value.x = fleet.dirt;
        value.y = fleet.mud;
        value.z = tier.grime;
        syncFollowers(material);
      }
    },
    get fleetGrime() { return { ...fleet }; },
    beginFrame,
    setQuality(next) {
      tier = materialTier(next);
      budget.setLimit(tier.uploadMs);
      for (const record of records) for (const material of record.materials) {
        const uniforms = paintUniformsOf(material);
        uniforms.uOcDirt.value.z = tier.grime;
        grimeSwitches(uniforms, record);
        retierFinish(material, tier);
        syncFollowers(material);
      }
      for (const skin of skins) skin.setQuality(next);
    },
    // Drop a model the host unloaded (its cars must be gone).
    release(scene) {
      const record = models.get(scene);
      if (!record) return;
      records.delete(record);
      models.delete(scene);
    },
    get skins() { return skins.size; },
    get busy() { for (const skin of skins) if (skin.busy) return true; return false; },
    get stats() { return { ...stats, live: pool.live, idle: pool.idle, created: pool.created, evictions: pool.evictions, skins: skins.size }; },
    dispose() {
      for (const skin of [...skins]) skin.dispose();
      pool.dispose(({ texture }) => texture.dispose());
      if (ownShared) shared.dispose();
    },
  };
}
