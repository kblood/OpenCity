// GameSystems character-cc extension: the wardrobe, a slot API over a CharacterCreator character. Source of truth:
// GameSystems/extensions/character-cc.
//
//   const wardrobe = createWardrobe(character, { accessories });   // accessories: parsed accessories.json (below)
//   await wardrobe.set('top', 'hoodie'); await wardrobe.set('glasses', 'glasses_round'); await wardrobe.set('hair', null);
//   wardrobe.setColor('top', 'primary', '#334455'); wardrobe.setFacialHair('shortBeard', '#3b2a1e');
//   wardrobe.setMakeup({ lips: { color: '#a3303f', amount: 0.8 } }); wardrobe.setWetness(1, { waterline: 0.5 });
//   const look = wardrobe.capture(); await wardrobe.apply(look);           // look.js: the saved form
//
// Slots (WARDROBE_SLOTS):
//   garments  top, outer, bottom, shoes: catalog clothing (clothing.js; layering, coverage and conflicts from its rules,
//             e.g. a dress occupies top and bottom, a jacket conflicts with a hoodie). Underwear follows the sex.
//   hair      a hair.json style or null (bald); facialHair: a FACIAL_HAIR style (face.js) or null, as a skinned shell.
//   rigid     hat, helmet, glasses, neck, wrist, ears: accessories.json items on a bone, fitted to this body in the rest
//             pose (fit.js) and refitted when the body, hair or outer garments change.
// Plus makeup (lips, lids, cheeks: colour + amount on one skinned shell) and wetness (material colour and roughness only).
// Layering: a helmet hides the hat and, per item, the glasses, hair and facial hair (`hides`); a hat sits on the hair.
// Cost: every change is uniforms, visibility or one small mesh; loads (new garment or hair GLBs) are cached per character.
// Crowds keep their own LOD/instancing: prewarm a rig's variants (preload) and switch visibility and colours at runtime.
//
// accessories.json: { version: 1, items: { id: { slot, fit: 'crown'|'eyes'|'ears'|'wrist'|'neck', label, fitted: {...},
//   parts: [{ material, positions: [x,y,z...], index: [...] }], materials: { key: { color, roughness, metalness, opacity } },
//   colorable: materialKey, hides: ['hat'|'glasses'|'hair'|'facialHair'], license, source } } }.
// Geometry is in metres in the anchor frame of its fit (+x the character's left, +y up, +z forward): crown = scalp top
// (or the hair over it), eyes = midpoint between the eyes, ears = the LEFT lobe (mirrored for the right), wrist = the
// left forearm 4.5 cm before the wrist with the arm along +x, neck = the centre of the neck base. `fitted` holds the
// neutral measurements the geometry was made for (halfWidth, span, radius, rx, rz); the runtime scales by the ratio.
import * as THREE from 'three';
import * as CC from './vendor/cc/character.js';
import { faceRegionWeights, facialHairSelection, FACIAL_HAIR, MAKEUP_REGIONS } from './face.js';
import { buildShellGeometry, flatArray, shellMesh, strandTexture, uvDensity } from './shell.js';
import { atRest, measureCrown, measureEars, measureEyes, measureNeck, measureWrist } from './fit.js';

export const GARMENT_SLOTS = Object.freeze({ top: 'top', outer: 'outerwear', bottom: 'bottom', shoes: 'shoes' });
export const ACCESSORY_SLOTS = Object.freeze(['hat', 'helmet', 'glasses', 'neck', 'wrist', 'ears']);
export const WARDROBE_SLOTS = Object.freeze(['hair', 'facialHair', ...ACCESSORY_SLOTS, ...Object.keys(GARMENT_SLOTS)]);
export { FACIAL_HAIR };

// Height bands (fraction of standing height) a catalog slot covers, for wetness below a waterline.
const BANDS = { shoes: [0, 0.07], bottom: [0.05, 0.56], underwear: [0.45, 0.56], bra: [0.68, 0.76], top: [0.42, 0.82],
  outerwear: [0.3, 0.84], head: [0.86, 1] };
const BONES = { crown: 'head', eyes: 'head', ears: 'head', wrist: 'leftLowerArm', neck: ['upperChest', 'chest', 'neck'] };
const clamp01 = value => Math.max(0, Math.min(1, Number(value) || 0));
const HEX = /^#[0-9a-f]{6}$/i;

const geometries = new WeakMap();
function accessoryParts(catalog, id) {
  let cache = geometries.get(catalog);
  if (!cache) geometries.set(catalog, cache = new Map());
  if (cache.has(id)) return cache.get(id);
  const parts = catalog.items[id].parts.map(part => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(part.positions, 3));
    geometry.setIndex(part.index);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    geometry.name = `${id}:${part.material}`;
    return { geometry, material: part.material };
  });
  cache.set(id, parts);
  return parts;
}

function accessoryMaterial(spec = {}) {
  const opacity = spec.opacity ?? 1;
  return new THREE.MeshStandardMaterial({ color: spec.color ?? '#808080', roughness: spec.roughness ?? 0.6, metalness: spec.metalness ?? 0,
    transparent: opacity < 1, opacity, depthWrite: opacity >= 1, side: THREE.DoubleSide });
}

/** Wetness bookkeeping: remembers the dry colour/roughness and notices when someone else changed them meanwhile. */
function wetten(material, darken, smoothness) {
  if (!material?.color) return;
  const data = material.userData;
  if (!data.ccDry || !data.ccWet || !material.color.equals(data.ccWet.color) || material.roughness !== data.ccWet.roughness) {
    data.ccDry = { color: material.color.clone(), roughness: material.roughness ?? 1 };
  }
  material.color.copy(data.ccDry.color).multiplyScalar(1 - darken);
  if (material.roughness !== undefined) material.roughness = Math.max(0.2, data.ccDry.roughness * (1 - smoothness));
  data.ccWet = { color: material.color.clone(), roughness: material.roughness };
}

export function createWardrobe(character, { accessories = null, facialHairStyles = FACIAL_HAIR } = {}) {
  const { body, clothing } = character;
  const index = body.userData.ccBaseIndex ?? body.geometry.index.array;
  const listeners = new Set();
  const state = { facialHair: null, facialHairColor: null, makeup: {}, accessories: {}, accessoryColors: {} };
  const mounted = {};                 // slot -> { id, item, materials, groups }
  const facial = new Map();           // style -> mesh
  let regions = null, makeupMesh = null, facialMaterial = null, makeupMaterial = null, disposed = false;
  let wet = { level: 0, waterline: 1 };
  const catalog = () => clothing.catalog;
  const itemOf = id => catalog()?.items.find(item => item.id === id);
  const occupies = item => item?.occupies ?? (item?.slot ? [item.slot] : []);
  const unsubscribe = character.onRestChange?.(() => refit()) ?? (() => {});

  function emit(slot) { for (const callback of [...listeners]) callback({ slot, wardrobe: api }); }
  function faceRegions() {
    if (!regions) regions = faceRegionWeights(flatArray(body.geometry.attributes.position), flatArray(body.geometry.attributes.normal));
    return regions;
  }
  function addShell(mesh) {
    body.parent.add(mesh);
    character.parts.push(mesh);
    character.refreshHeads?.();
  }

  // ---- garments ---------------------------------------------------------------------------------------------------
  function garments() {
    const out = { top: null, outer: null, bottom: null, shoes: null };
    for (const id of clothing.worn()) {
      const slots = occupies(itemOf(id));
      for (const [slot, catalogSlot] of Object.entries(GARMENT_SLOTS)) if (slots.includes(catalogSlot)) out[slot] ??= id;
    }
    return out;
  }
  async function setGarment(slot, id) {
    const catalogSlot = GARMENT_SLOTS[slot], worn = clothing.worn().filter(w => !catalog().underwearSlots?.includes(itemOf(w)?.slot));
    if (id && !occupies(itemOf(id)).includes(catalogSlot)) throw new Error(`${id} does not go in the ${slot} slot`);
    const list = id ? [...worn.filter(w => w !== id), id] : worn.filter(w => !occupies(itemOf(w)).includes(catalogSlot));
    await clothing.setOutfit(list.length ? list : ['none']);
  }

  // ---- rigid accessories ------------------------------------------------------------------------------------------
  function boneFor(fit) {
    const names = [].concat(BONES[fit]);
    for (const name of names) {
      const bone = name === 'head' ? character.headBone ?? character.humanoid?.bones?.head : character.humanoid?.bones?.[name];
      if (bone) return bone;
    }
    return character.headBone;
  }
  function placements(item, m) {
    const f = item.fitted ?? {}, ratio = (value, fitted, lo, hi) => THREE.MathUtils.clamp(value / fitted, lo, hi);
    const one = (position, scale, quaternion = new THREE.Quaternion()) => ({ position, scale, quaternion });
    switch (item.fit) {
      case 'crown': {
        const c = m.crown(!(item.hides ?? []).includes('hair'));
        const s = ratio(c.halfWidth, f.halfWidth ?? 0.0751, 0.85, 1.25);
        return [one(c.top, new THREE.Vector3(s, s, s))];
      }
      case 'eyes': {
        const e = m.eyes(), s = ratio(e.span, f.span ?? 0.031, 0.85, 1.2);
        return [one(e.mid, new THREE.Vector3(s, s, s))];
      }
      case 'ears': {
        const e = m.ears();
        return [one(e.left, new THREE.Vector3(1, 1, 1)), one(e.right, new THREE.Vector3(-1, 1, 1))];
      }
      case 'wrist': {
        const w = m.wrist(), s = ratio(w.radius, f.radius ?? 0.028, 0.8, 1.7);
        return [one(w.center, new THREE.Vector3(s, s, s), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), w.axis))];
      }
      case 'neck': {
        const n = m.neck();
        return [one(n.center, new THREE.Vector3(ratio(n.rx, f.rx ?? 0.06, 0.8, 1.6), 1, ratio(n.rz, f.rz ?? 0.055, 0.8, 1.7)))];
      }
      default: throw new Error(`Unknown accessory fit: ${item.fit}`);
    }
  }
  function measurements() {
    const memo = {};
    const once = (key, fn) => () => (memo[key] ??= fn());
    return {
      crown: overHair => (memo['crown' + overHair] ??= measureCrown(character, { overHair })),
      eyes: once('eyes', () => measureEyes(character)), ears: once('ears', () => measureEars(character)),
      wrist: once('wrist', () => measureWrist(character)), neck: once('neck', () => measureNeck(character)),
    };
  }
  function mount(entry, m) {
    const bone = boneFor(entry.item.fit);
    placements(entry.item, m).forEach((place, i) => {
      const group = entry.groups[i];
      group.removeFromParent();
      group.position.copy(place.position); group.quaternion.copy(place.quaternion); group.scale.copy(place.scale);
      character.root.add(group);
      group.updateMatrixWorld(true);
      bone.attach(group);
    });
  }
  function refit() {
    if (disposed || !Object.keys(mounted).length) return;
    atRest(character, () => {
      const m = measurements();
      for (const entry of Object.values(mounted)) mount(entry, m);
    });
    visibility();
  }
  function createAccessory(slot, id) {
    const item = accessories?.items?.[id];
    if (!item) throw new Error(`Unknown accessory: ${id}`);
    if (item.slot !== slot) throw new Error(`${id} does not go in the ${slot} slot`);
    const materials = Object.fromEntries(Object.entries(item.materials ?? {}).map(([key, spec]) => [key, accessoryMaterial(spec)]));
    const parts = accessoryParts(accessories, id);
    const group = mirror => {
      const node = new THREE.Group();
      node.name = `Accessory ${id}${mirror ? ' (right)' : ''}`;
      for (const part of parts) {
        const mesh = new THREE.Mesh(part.geometry, materials[part.material] ??= accessoryMaterial());
        mesh.castShadow = item.fit === 'crown';
        mesh.frustumCulled = false;
        node.add(mesh);
      }
      return node;
    };
    return { id, item, materials, groups: item.fit === 'ears' ? [group(false), group(true)] : [group(false)] };
  }
  function unmount(slot) {
    const entry = mounted[slot];
    if (!entry) return;
    for (const group of entry.groups) group.removeFromParent();
    for (const material of Object.values(entry.materials)) material.dispose();
    delete mounted[slot];
  }
  function setAccessory(slot, id) {
    unmount(slot);
    state.accessories[slot] = id ?? null;
    if (!id) { visibility(); return; }
    const entry = mounted[slot] = createAccessory(slot, id);
    const color = state.accessoryColors[slot]?.[id];
    if (color && entry.item.colorable) entry.materials[entry.item.colorable].color.set(color);
    atRest(character, () => mount(entry, measurements()));
    visibility();
  }
  function hidden() {
    const out = new Set();
    for (const entry of Object.values(mounted)) for (const what of entry.item.hides ?? []) out.add(what);
    return out;
  }
  function visibility() {
    const hide = hidden();
    for (const [slot, entry] of Object.entries(mounted)) for (const group of entry.groups) group.visible = !hide.has(slot);
    character.setHairHidden?.(hide.has('hair'));
    for (const [style, mesh] of facial) mesh.visible = style === state.facialHair && !hide.has('facialHair');
  }

  // ---- facial hair ------------------------------------------------------------------------------------------------
  function facialMesh(style) {
    if (facial.has(style)) return facial.get(style);
    const spec = facialHairStyles[style];
    if (!spec) throw new Error(`Unknown facial hair style: ${style}`);
    const selection = facialHairSelection(faceRegions(), spec), { indices } = selection;
    // Layer k shows strands taller than t_k (alpha test at 0.5 on texture height * vertex alpha); edges thin out.
    const t0 = 1 - 0.85 * spec.density;
    const threshold = k => t0 + (1 - t0) * k / spec.layers;
    // About 0.7 mm per strand texel at any uv density.
    const uvScale = 1 / (uvDensity(body, index, indices) * 0.09);
    const geometry = buildShellGeometry(body, index, selection, { layers: spec.layers, clearance: 0.0004, uvScale,
      alpha: (k, w) => 0.5 / threshold(k) * Math.min(1, 0.35 + 0.65 * w) });
    facialMaterial ??= new THREE.MeshStandardMaterial({ name: 'FacialHair', map: strandTexture(), vertexColors: true,
      alphaTest: 0.5, alphaToCoverage: true, roughness: 0.82, side: THREE.FrontSide });
    const mesh = shellMesh(body, geometry, facialMaterial, `FacialHair_${style}`);
    mesh.visible = false;
    addShell(mesh);
    facial.set(style, mesh);
    return mesh;
  }
  function setFacialHair(style, color) {
    if (style && !facialHairStyles[style]) throw new Error(`Unknown facial hair style: ${style}`);
    state.facialHair = style ?? null;
    if (color !== undefined) state.facialHairColor = color && HEX.test(color) ? color : null;
    if (style) facialMesh(style);
    if (facialMaterial) {
      facialMaterial.color.set(state.facialHairColor ?? character.values.hairColor ?? '#3b2a1e');
      facialMaterial.userData.ccWet = null;
    }
    visibility();
    applyWet();
  }

  // ---- makeup -----------------------------------------------------------------------------------------------------
  function setMakeup(makeup = {}) {
    for (const region of MAKEUP_REGIONS) {
      const entry = makeup[region];
      if (entry === undefined) continue;
      const amount = clamp01(entry?.amount);
      state.makeup[region] = amount > 0 && HEX.test(entry?.color ?? '') ? { color: entry.color, amount } : null;
    }
    const active = MAKEUP_REGIONS.filter(region => state.makeup[region]);
    if (!active.length && !makeupMesh) return;
    if (!makeupMesh) {
      const all = faceRegions(), weight = new Map();
      for (const region of MAKEUP_REGIONS) all[region].indices.forEach((v, i) => weight.set(v, Math.max(weight.get(v) ?? 0, all[region].weights[i])));
      const indices = Uint32Array.from(weight.keys());
      const geometry = buildShellGeometry(body, index, { indices, weights: Float32Array.from(indices, v => weight.get(v)) },
        { clearance: 0.00012, alpha: () => 0 });
      geometry.userData.regions = MAKEUP_REGIONS.map(region => {
        const map = new Map(Array.from(all[region].indices, (v, i) => [v, all[region].weights[i]]));
        return Float32Array.from(indices, v => map.get(v) ?? 0);
      });
      makeupMaterial = new THREE.MeshStandardMaterial({ name: 'Makeup', vertexColors: true, transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4, roughness: 0.42 });
      makeupMesh = shellMesh(body, geometry, makeupMaterial, 'Makeup');
      makeupMesh.renderOrder = 1;
      addShell(makeupMesh);
    }
    const geometry = makeupMesh.geometry, color = geometry.attributes.color, weights = geometry.userData.regions;
    const tint = MAKEUP_REGIONS.map(region => state.makeup[region] ? new THREE.Color(state.makeup[region].color) : null);
    for (let v = 0; v < color.count; v++) {
      let r = 0, g = 0, b = 0, a = 0;
      MAKEUP_REGIONS.forEach((region, k) => {
        if (!tint[k]) return;
        const w = weights[k][v] * state.makeup[region].amount * (region === 'lips' ? 0.85 : 0.6);
        if (w <= 0) return;
        r += tint[k].r * w; g += tint[k].g * w; b += tint[k].b * w; a += w;
      });
      color.setXYZW(v, a ? r / a : 1, a ? g / a : 1, a ? b / a : 1, Math.min(0.92, a));
    }
    color.needsUpdate = true;
    makeupMesh.visible = active.length > 0;
  }

  // ---- wetness ----------------------------------------------------------------------------------------------------
  function coverage([lo, hi]) { return THREE.MathUtils.clamp((wet.waterline - lo) / (hi - lo), 0, 1); }
  function applyWet() {
    if (!wet.level && !character.parts.some(mesh => [].concat(mesh.material).some(m => m?.userData?.ccWet))) return;
    for (const mesh of character.parts) {
      const id = mesh.userData.ccClothing;
      let w;
      if (id) w = Math.max(...occupies(itemOf(id)).map(slot => coverage(BANDS[slot] ?? BANDS.top)));
      else if (mesh.userData.pluginHair || facial.has(mesh.name.replace(/^FacialHair_/, ''))) w = coverage(BANDS.head);
      else if (mesh === body) w = 1;
      else continue;
      const level = wet.level * w;
      for (const material of [].concat(mesh.material)) {
        if (mesh === body) wetten(material, 0, 0.45 * level);
        else wetten(material, (id ? 0.38 : 0.28) * level, 0.55 * level);
      }
    }
    for (const entry of Object.values(mounted)) {
      if (entry.item.fit !== 'crown') continue;
      for (const material of Object.values(entry.materials)) wetten(material, 0.3 * wet.level * coverage(BANDS.head), 0.4 * wet.level);
    }
  }

  // ---- api --------------------------------------------------------------------------------------------------------
  async function set(slot, id, colors) {
    if (disposed) throw new Error('Wardrobe disposed');
    if (!WARDROBE_SLOTS.includes(slot)) throw new Error(`Unknown wardrobe slot: ${slot}`);
    id = id === 'none' || id === '' ? null : id ?? null;
    if (slot === 'hair') await character.setHair(id);
    else if (slot === 'facialHair') setFacialHair(id);
    else if (ACCESSORY_SLOTS.includes(slot)) setAccessory(slot, id);
    else await setGarment(slot, id);
    if (colors && id) for (const which of ['primary', 'secondary']) if (colors[which]) setColor(slot, which, colors[which]);
    if (slot === 'hair' || GARMENT_SLOTS[slot]) refit();
    applyWet();
    emit(slot);
  }
  function setColor(slot, which, hex) {
    if (!HEX.test(hex ?? '')) throw new Error(`Bad colour: ${hex}`);
    if (slot === 'hair') return setHairColor(hex);
    if (slot === 'facialHair') return setFacialHair(state.facialHair, hex);
    if (ACCESSORY_SLOTS.includes(slot)) {
      const entry = mounted[slot];
      if (!entry || which !== 'primary') return;
      (state.accessoryColors[slot] ??= {})[entry.id] = hex;
      entry.materials[entry.item.colorable]?.color.set(hex);
    } else {
      const id = garments()[slot];
      if (id) clothing.setColor(id, which, hex);
    }
    applyWet();
    emit(slot);
  }
  function setHairColor(hex) {
    character.values.hairColor = hex;
    CC.applyTints(character.root, { hair: hex, brows: hex });
    for (const mesh of character.parts) if (mesh.userData.pluginHair) CC.applyTints(mesh, { hair: hex });
    if (facialMaterial && !state.facialHairColor) facialMaterial.color.set(hex);
    applyWet();
    emit('hair');
  }
  function capture() {
    const values = character.values, outfit = {};
    // A garment in two slots (a dress: top and bottom) is listed in both; apply() wears it once.
    for (const [slot, id] of Object.entries(garments())) outfit[slot] = id ? { id, ...clothing.colorOf?.(id) } : null;
    const accessoriesOut = {};
    for (const slot of ACCESSORY_SLOTS) {
      const id = state.accessories[slot];
      accessoriesOut[slot] = id ? { id, color: state.accessoryColors[slot]?.[id] ?? null } : null;
    }
    const body = {};
    for (const slider of CC.SLIDERS) if (slider.id !== 'gender') body[slider.id] = values[slider.id];
    return {
      schema: 'gamesystems.look.v1', sex: CC.sexOf(values), body, skin: values.skin, eyeColor: values.eyeColor,
      hair: { style: character.hair ?? null, color: values.hairColor },
      facialHair: { style: state.facialHair, color: state.facialHairColor },
      makeup: Object.fromEntries(MAKEUP_REGIONS.map(region => [region, state.makeup[region] ? { ...state.makeup[region] } : null])),
      outfit, accessories: accessoriesOut,
    };
  }
  async function apply(look) {
    if (disposed) throw new Error('Wardrobe disposed');
    const values = character.values;
    let bodyChanged = false;
    if (look.sex && CC.sexOf(values) !== look.sex) { values.gender = CC.genderOfSex(look.sex) ?? values.gender; bodyChanged = true; }
    for (const [id, value] of Object.entries(look.body ?? {})) {
      if (CC.SLIDERS.some(slider => slider.id === id) && values[id] !== value) { values[id] = value; bodyChanged = true; }
    }
    for (const key of ['skin', 'eyeColor']) if (HEX.test(look[key] ?? '') && values[key] !== look[key]) { values[key] = look[key]; bodyChanged = true; }
    if (bodyChanged) character.update();
    const outfit = look.outfit ?? {}, list = [];
    for (const slot of Object.keys(GARMENT_SLOTS)) if (outfit[slot]?.id && !list.includes(outfit[slot].id)) list.push(outfit[slot].id);
    await Promise.all([clothing.setOutfit(list.length ? list : ['none']), character.setHair(look.hair?.style ?? null)]);
    for (const slot of Object.keys(GARMENT_SLOTS)) {
      const entry = outfit[slot];
      if (!entry?.id) continue;
      if (entry.primary) clothing.setColor(entry.id, 'primary', entry.primary);
      if (entry.secondary) clothing.setColor(entry.id, 'secondary', entry.secondary);
    }
    if (HEX.test(look.hair?.color ?? '')) setHairColor(look.hair.color);
    setFacialHair(look.facialHair?.style ?? null, look.facialHair?.color ?? null);
    setMakeup(Object.fromEntries(MAKEUP_REGIONS.map(region => [region, look.makeup?.[region] ?? { amount: 0 }])));
    for (const slot of ACCESSORY_SLOTS) {
      const entry = look.accessories?.[slot];
      if (entry?.color) (state.accessoryColors[slot] ??= {})[entry.id] = entry.color;
      if ((state.accessories[slot] ?? null) !== (entry?.id ?? null)) setAccessory(slot, entry?.id ?? null);
      else if (entry?.color && mounted[slot]) mounted[slot].materials[mounted[slot].item.colorable]?.color.set(entry.color);
    }
    refit();
    applyWet();
    emit('*');
  }

  const api = {
    slots: WARDROBE_SLOTS,
    /** Current item per slot (garment ids, hair style, facial hair style, accessory ids; null = empty). */
    get worn() {
      return { hair: character.hair ?? null, facialHair: state.facialHair, ...garments(),
        ...Object.fromEntries(ACCESSORY_SLOTS.map(slot => [slot, state.accessories[slot] ?? null])) };
    },
    get hidden() { return [...hidden()]; },
    get wetness() { return { ...wet }; },
    get makeup() { return JSON.parse(JSON.stringify(state.makeup)); },
    /** Items that can go in `slot` (ids), from the catalogs this wardrobe knows. */
    options(slot) {
      if (slot === 'hair') return character.hairStyles?.map(style => style.id) ?? [];
      if (slot === 'facialHair') return Object.keys(facialHairStyles);
      if (ACCESSORY_SLOTS.includes(slot)) return Object.entries(accessories?.items ?? {}).filter(([, item]) => item.slot === slot).map(([id]) => id);
      return (catalog()?.items ?? []).filter(item => occupies(item).includes(GARMENT_SLOTS[slot])).map(item => item.id);
    },
    set, setColor, setHairColor, setFacialHair, setMakeup, capture, apply, refit,
    /** Wetness 0..1 up to `waterline` (fraction of standing height: 0 feet, 0.5 waist, 1 over the head). Uniforms only. */
    setWetness(level, { waterline = 1 } = {}) {
      wet = { level: clamp01(level), waterline: Math.max(0, Math.min(1.2, Number(waterline) || 0)) };
      applyWet();
    },
    /** Loads hair styles, garments, facial hair and accessories hidden, so wearing them later costs no load. */
    async preload({ hair = [], clothing: garmentIds = [], facialHair = [], accessories: accessoryIds = [] } = {}) {
      await Promise.all([character.preloadHair?.(hair), clothing.preload?.(garmentIds)]);
      for (const style of facialHair) facialMesh(style);
      for (const id of accessoryIds) accessoryParts(accessories, id);
    },
    onChange(callback) { listeners.add(callback); return () => listeners.delete(callback); },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      listeners.clear();
      for (const slot of Object.keys(mounted)) unmount(slot);
      for (const mesh of [...facial.values(), makeupMesh].filter(Boolean)) {
        mesh.removeFromParent();
        const at = character.parts.indexOf(mesh);
        if (at >= 0) character.parts.splice(at, 1);
        mesh.geometry.dispose();
      }
      facialMaterial?.dispose(); makeupMaterial?.dispose();
    },
  };
  character.onDispose?.(() => api.dispose());
  return api;
}
