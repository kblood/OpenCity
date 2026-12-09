// C14 animals: creature-kit GLBs (public/animal-assets, baked by tools/animals-bake.mjs) -> renderable animal instances.
//
// One GLB per baked individual: a skinned, vertex-coloured mesh with three LOD levels (8000 / 3000 / 1000 triangles; the
// glTF MSFT_lod levels are fetched from the parser, three's loader skips them), a 32-joint skeleton and named clips (idle,
// idle-happy, idle-alert, idle-fear, walk, walk-happy, walk-fear, run, sit, lie, eat). Every animal shares ONE material,
// so the whole population links one program (plus its shadow-depth variant), and every individual's buffers are uploaded
// in slices (activation.js prepareRoot) before its first animal is shown (A7g: no compile or upload inside a frame).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

export const ANIMAL_LOD_NAMES = Object.freeze(['composer-skin', 'composer-skin-lod1', 'composer-skin-lod2']);

/** Individuals per kind a tier may load (each is ~1.1-1.4 MB and its own geometry). */
export const MODEL_VARIETY = Object.freeze({ MINIMAL: 1, LOW: 2, MEDIUM: 4, HIGH: 9 });
/** Which individuals a tier with little variety loads first: the most different coats and builds. */
const VARIETY_ORDER = Object.freeze(['cat-ginger', 'cat-tuxedo', 'cat-brown-tabby', 'cat-black', 'cat-white', 'cat-grey-tabby',
  'dog-labrador-yellow', 'dog-border-collie', 'dog-jack-russell', 'dog-german-shepherd', 'dog-beagle', 'dog-husky',
  'dog-dachshund', 'dog-labrador-black', 'dog-labrador-chocolate']);

export function createAnimalModels({ baseURL, prepare, signal }) {
  const loader = new GLTFLoader();
  // The kit's material: vertex colour, no texture; roughness 0.78 (the coat), not metallic.
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0, name: 'animal-coat' });
  let manifest = null, manifestPromise = null;
  const models = new Map(); // id -> Promise<{ id, entry, scene, clips, lods }>

  async function loadManifest() {
    manifestPromise ??= fetch(new URL('manifest.json', baseURL), { signal }).then(response => {
      if (!response.ok) throw new Error(`animal manifest: HTTP ${response.status}`);
      return response.json();
    }).then(data => {
      if (data.schema !== 'opencity.animal-assets.v1') throw new Error(`animal manifest: unknown schema ${data.schema}`);
      manifest = data;
      return data;
    });
    return manifestPromise;
  }

  async function parse(entry) {
    const gltf = await loader.loadAsync(new URL(entry.file, baseURL).href);
    signal?.throwIfAborted();
    const { parser } = gltf;
    const base = parser.json.nodes.findIndex(node => node.name === ANIMAL_LOD_NAMES[0]);
    const lodIds = parser.json.nodes[base]?.extensions?.MSFT_lod?.ids ?? [];
    const root = gltf.scene;
    for (const index of lodIds) root.add(await parser.getDependency('node', index));
    const lods = [], replaced = new Set();
    root.traverse(object => {
      if (!object.isSkinnedMesh) return;
      replaced.add(object.material);
      object.material = material;
      object.frustumCulled = false; // the animal root is culled by distance and view instead (skinned bounds are rest bounds)
      object.castShadow = true; // staged with its shadow-depth variant; instances switch it per tier and distance
      object.receiveShadow = false;
      const level = ANIMAL_LOD_NAMES.indexOf(object.name);
      if (level >= 0) lods[level] = object;
    });
    for (const old of replaced) old.dispose();
    if (lods.length !== 3 || lods.some(mesh => !mesh)) throw new Error(`${entry.file}: expected 3 LOD meshes`);
    const clips = Object.fromEntries(gltf.animations.map(clip => [clip.name, clip]));
    return { id: entry.id, entry, scene: root, clips };
  }

  /** Loads and prepares (programs linked, buffers uploaded in slices) one individual; cached. */
  function load(id) {
    if (!models.has(id)) {
      models.set(id, loadManifest().then(async data => {
        const entry = data.individuals.find(individual => individual.id === id);
        if (!entry) throw new Error(`Unknown animal individual ${id}`);
        const model = await parse(entry);
        // stage one instance with every LOD level visible, so all three geometries are uploaded before first use
        await prepare(model.scene);
        return model;
      }));
      models.get(id).catch(() => models.delete(id));
    }
    return models.get(id);
  }

  /** A new animal from a prepared model: root (bones and LOD meshes), mixer and its clip actions. */
  function instance(model) {
    const root = cloneSkinned(model.scene);
    const lods = ANIMAL_LOD_NAMES.map(name => root.getObjectByName(name));
    const mixer = new THREE.AnimationMixer(root);
    const actions = {};
    for (const [name, clip] of Object.entries(model.clips)) actions[name] = mixer.clipAction(clip);
    return { root, lods, mixer, actions, model };
  }

  return {
    material,
    loadManifest,
    get manifest() { return manifest; },
    load,
    instance,
    /** Individuals of a kind ('cat' | 'dog') a tier uses: the most distinct looks first (VARIETY_ORDER). */
    variants(kind, tier) {
      const rank = id => { const i = VARIETY_ORDER.findIndex(prefix => id.startsWith(prefix)); return i < 0 ? 99 : i; };
      const list = (manifest?.individuals ?? []).filter(individual => individual.kind === kind)
        .sort((a, b) => rank(a.id) - rank(b.id) || (a.id < b.id ? -1 : 1));
      return list.slice(0, Math.max(1, MODEL_VARIETY[tier] ?? list.length));
    },
    get loaded() { return models.size; },
    dispose() {
      material.dispose();
      for (const promise of models.values()) promise.then(model => {
        model.scene.traverse(object => { if (object.isSkinnedMesh) { object.geometry.dispose(); object.skeleton.dispose(); } });
      }).catch(() => {});
      models.clear();
    },
  };
}
