// R7-7b-2: the real city's street trees as real tree models (EZ-Tree oak and conifer, PBR bark and alpha-cut foliage cards;
// public/tree-assets/CREDITS.md), not boxes and icospheres. Each model is pruned at load so the crown starts 3 m or more above the
// sidewalk (a street tree is limbed up), then drawn per 128 m cell as instanced meshes near the player and as octahedral
// impostors (extensions/impostors, baked from the same model) out to the draw distance. Night: the foliage carries a small
// emissive lift (and its impostors a lamp glow) so a crown reads dark green, not a black silhouette.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { bakeOctahedral, createOctahedralImpostors, PART } from '../../vendor/extensions/impostors/index.js';

const CURB = 0.16;
const CELL = 40;
/** The models are 15.9 m tall; `cut` is the height (model metres) below which foliage and side branches are removed. */
export const TREE_MODELS = Object.freeze({
  oak: { file: 'oak-lod1.glb', height: 15.87, cut: 5.9 },
  conifer: { file: 'conifer-lod1.glb', height: 15.89, cut: 5.9 },
});
/** Per tier: how far real meshes are drawn (the rest of the draw distance is impostors), shadows, impostor atlas. */
export const TREE_TIERS = Object.freeze({
  HIGH: { near: 64, shadows: true, atlas: { sprites: 12, spriteSize: 64 } },
  MEDIUM: { near: 44, shadows: true, atlas: { sprites: 10, spriteSize: 56 } },
  LOW: { near: 28, shadows: false, fat: 2, atlas: { sprites: 8, spriteSize: 56 } },
  MINIMAL: { near: 14, shadows: false, fat: 2.3, atlas: { sprites: 8, spriteSize: 56 } },
});
const NIGHT_LIFT = 0.16;

/**
 * Drops the triangles a limbed-up street tree does not have: foliage whose centre is below `cut`, and the side branches that
 * carried it (bark triangles between the first fork and `cut` that are away from the trunk axis).
 */
export function pruneTree(geometry, { cut, foliage }) {
  const position = geometry.attributes.position, source = geometry.index.array, kept = [];
  const y = i => position.getY(i);
  if (foliage) {
    // Leaves are quads of two consecutive triangles: keep or drop both together so the pairing survives (the impostor bake relies on it).
    for (let i = 0; i + 5 < source.length; i += 6) {
      let cy = 0;
      for (let k = 0; k < 6; k++) cy += y(source[i + k]);
      if (cy / 6 >= cut) for (let k = 0; k < 6; k++) kept.push(source[i + k]);
    }
    const out = geometry.clone();
    out.setIndex(kept);
    out.computeBoundingBox();
    out.computeBoundingSphere();
    return out;
  }
  for (let i = 0; i < source.length; i += 3) {
    const [a, b, c] = [source[i], source[i + 1], source[i + 2]];
    const cy = (y(a) + y(b) + y(c)) / 3;
    if (foliage) { if (cy < cut) continue; }
    else if (cy > 1.8 && cy < cut) {
      const cx = (position.getX(a) + position.getX(b) + position.getX(c)) / 3, cz = (position.getZ(a) + position.getZ(b) + position.getZ(c)) / 3;
      if (Math.hypot(cx, cz) > 0.6) continue;
    }
    kept.push(a, b, c);
  }
  const out = geometry.clone();
  out.setIndex(kept);
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * A denser foliage card set for the impostor bake: every leaf quad (two consecutive triangles) is scaled about its own centre, so the
 * crown is photographed with more coverage. One orthographic view of a real crown sees gaps that the many layers of the near mesh hide, and
 * a far tree whose coverage averages below the alpha clamp reads as bare twigs.
 */
export function fattenFoliage(geometry, factor = 1.8) {
  const flat = geometry.toNonIndexed(), position = flat.attributes.position;
  for (let t = 0; t + 5 < position.count; t += 6) {
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < 6; i++) { cx += position.getX(t + i); cy += position.getY(t + i); cz += position.getZ(t + i); }
    cx /= 6; cy /= 6; cz /= 6;
    for (let i = 0; i < 6; i++) position.setXYZ(t + i, cx + (position.getX(t + i) - cx) * factor, cy + (position.getY(t + i) - cy) * factor, cz + (position.getZ(t + i) - cz) * factor);
  }
  position.needsUpdate = true;
  flat.computeBoundingBox();
  flat.computeBoundingSphere();
  return flat;
}

/** The trees of the city that this system draws: those a block marks `kit`, with their model, size and tint. */
export function streetTreeList(city) {
  const list = [];
  for (const block of city.blocks) for (const tree of block.trees) if (tree.kit) list.push(tree);
  return list;
}

export async function createStreetTrees({ scene, city, renderer, tier = 'MEDIUM', url, signal }) {
  const loader = new GLTFLoader();
  const trees = streetTreeList(city);
  const used = [...new Set(trees.map(t => t.species))];
  const models = new Map();
  for (const species of used) {
    const spec = TREE_MODELS[species];
    const gltf = await loader.loadAsync(new URL(spec.file, url).href);
    if (signal?.aborted) return null;
    const parts = [];
    gltf.scene.traverse(object => {
      if (!object.isMesh) return;
      const material = object.material;
      const foliage = material.alphaTest > 0 || material.name.includes('Foliage');
      material.side = foliage ? THREE.DoubleSide : THREE.FrontSide;
      if (foliage) { material.emissive = new THREE.Color('#ffffff'); material.emissiveMap = material.map; material.emissiveIntensity = 0; }
      parts.push({ foliage, geometry: pruneTree(object.geometry, { cut: spec.cut, foliage }), material });
    });
    models.set(species, parts);
  }

  const group = new THREE.Group();
  group.name = 'Street trees';
  scene.add(group);
  let settings = TREE_TIERS[tier] ?? TREE_TIERS.MEDIUM;
  let drawDistance = 135, dark = 0, lastX = Infinity, lastZ = Infinity, lastDark = -1;

  // The impostors: one bake per species, at the average tree size (an impostor card is not scaled per tree).
  const meanScale = trees.length ? trees.reduce((n, t) => n + t.s, 0) / trees.length * 4.5 / TREE_MODELS.oak.height : 0.58;
  const impostors = new Map();
  const bakeAll = () => {
    for (const [species, parts] of models) {
      const root = new THREE.Group(), holder = new THREE.Group(), fattened = [];
      for (const { foliage, geometry, material } of parts) {
        const cards = foliage ? fattenFoliage(geometry, settings.fat ?? 1.8) : geometry;
        if (cards !== geometry) fattened.push(cards);
        root.add(new THREE.Mesh(cards, material));
      }
      root.scale.setScalar(meanScale);
      holder.add(root);
      let bake;
      try {
        bake = bakeOctahedral(renderer, holder, { ...settings.atlas, name: `street ${species}`,
          classify: material => (material.alphaTest > 0 ? PART.LAMP : PART.PLAIN) });
      } finally {
        // The fattened cards exist for this bake only: the bake drew (uploaded) them, so every rebake on a tier switch left two
        // geometries in the renderer until they are disposed.
        for (const cards of fattened) cards.dispose();
      }
      impostors.set(species, { bake, batch: createOctahedralImpostors({ scene: group, bake, capacity: trees.length + 8, name: `Far street ${species}`, material: { alphaClamp: 0.25 } }) });
    }
  };
  bakeAll();

  // Cells.
  const cells = new Map();
  const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), place = new THREE.Vector3(), size = new THREE.Vector3(), color = new THREE.Color();
  trees.forEach((tree, index) => {
    const key = `${tree.species}:${Math.floor(tree.x / CELL)}:${Math.floor(tree.z / CELL)}`;
    if (!cells.has(key)) cells.set(key, { species: tree.species, trees: [], ids: [], box: new THREE.Box2(), meshes: [], state: 'off' });
    const cell = cells.get(key);
    cell.trees.push(tree);
    cell.ids.push(`t${index}`);
    cell.box.expandByPoint(new THREE.Vector2(tree.x, tree.z));
  });
  for (const cell of cells.values()) {
    const parts = models.get(cell.species);
    const k = TREE_MODELS[cell.species].height;
    for (const { foliage, geometry, material } of parts) {
      const mesh = new THREE.InstancedMesh(geometry, material, cell.trees.length);
      mesh.name = `Street ${cell.species} ${foliage ? 'foliage' : 'bark'}`;
      cell.trees.forEach((tree, i) => {
        const height = tree.s * 4.5, scale = height / k, wide = scale * tree.wide;
        mesh.setMatrixAt(i, matrix.compose(place.set(tree.x, CURB, tree.z), turn.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, tree.yaw), size.set(wide, scale, wide)));
        mesh.setColorAt(i, foliage ? color.set(tree.tint) : color.set('#ffffff'));
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.visible = false;
      mesh.receiveShadow = true;
      mesh.castShadow = settings.shadows;
      group.add(mesh);
      cell.meshes.push(mesh);
    }
    cell.box.min.subScalar(8);
    cell.box.max.addScalar(8);
  }

  const lamp = () => dark * NIGHT_LIFT * 3;
  function enter(cell, state) {
    if (cell.state === state) return;
    const batch = impostors.get(cell.species).batch;
    if (cell.state === 'imp') cell.ids.forEach(id => batch.remove(id));
    if (state === 'imp') cell.trees.forEach((t, i) => batch.set(cell.ids[i], t.x, CURB, t.z, t.yaw, '#ffffff', 1, lamp()));
    for (const mesh of cell.meshes) mesh.visible = state === 'near';
    cell.state = state;
  }
  const distanceTo = (box, x, z) => Math.hypot(Math.max(box.min.x - x, 0, x - box.max.x), Math.max(box.min.y - z, 0, z - box.max.y));

  function update(x, z, force = false) {
    if (!force && Math.hypot(x - lastX, z - lastZ) < 3) return;
    lastX = x; lastZ = z;
    const far = drawDistance + 10;
    for (const cell of cells.values()) {
      const d = distanceTo(cell.box, x, z);
      // Hysteresis of 6 m so a tree on a boundary does not flip as the player stands still.
      const hold = cell.state === 'near' ? 6 : 0;
      enter(cell, d <= settings.near + hold ? 'near' : d <= far ? 'imp' : 'off');
    }
  }
  function setWeather(weather) {
    dark = Math.max(0, Math.min(1, weather.dark ?? 0));
    if (Math.abs(dark - lastDark) < 0.02) return;
    lastDark = dark;
    for (const parts of models.values()) for (const { foliage, material } of parts) if (foliage) material.emissiveIntensity = dark * NIGHT_LIFT;
    for (const cell of cells.values()) if (cell.state === 'imp') {
      const batch = impostors.get(cell.species).batch;
      cell.ids.forEach(id => batch.fade(id, 1, lamp()));
    }
  }
  function setQuality(next, qualitySettings, x, z) {
    const previous = settings;
    settings = TREE_TIERS[next] ?? settings;
    drawDistance = qualitySettings.distance;
    for (const cell of cells.values()) for (const mesh of cell.meshes) mesh.castShadow = settings.shadows;
    if (previous.atlas !== settings.atlas) {
      // The atlas size follows the tier: rebake and re-add what was shown.
      for (const cell of cells.values()) enter(cell, 'off');
      for (const { bake, batch } of impostors.values()) { batch.dispose(); bake.dispose(); }
      impostors.clear();
      bakeAll();
    }
    update(x ?? lastX, z ?? lastZ, true);
  }

  return {
    group, update, setWeather, setQuality,
    get stats() { return { trees: trees.length, cells: cells.size, near: [...cells.values()].filter(c => c.state === 'near').length, far: [...cells.values()].filter(c => c.state === 'imp').length }; },
    dispose() {
      for (const { bake, batch } of impostors.values()) { batch.dispose(); bake.dispose(); }
      group.removeFromParent();
      for (const cell of cells.values()) for (const mesh of cell.meshes) mesh.dispose();
      for (const parts of models.values()) for (const { geometry } of parts) geometry.dispose();
    },
  };
}
