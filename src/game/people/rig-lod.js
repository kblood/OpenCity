// Mesh LODs of a CharacterCreator rig: the same skinned meshes with fewer triangles (GameSystems extensions/lod, the
// meshoptimizer simplifier with the `person` profile: garment borders locked, normals and UVs weighed). A level shares the
// source geometry's UVs, skin indices and weights and has its own index, so a rig keeps its skeleton and its look at every
// level. The morphs (body shape sliders, blinks) are applied into one position / normal pair the levels share, at the
// weights the rig has when its levels are built: three.js uploads a morph texture per geometry (every target x every
// vertex), and a level that kept the targets cost another such upload and its memory, per rig, per level. Levels are
// built lazily, the first time a rig is seen that far away, and cached per source geometry (each rig has its own).
import * as THREE from 'three';
import { geometryLODs, simplifierReady, triangleCount } from '../../vendor/extensions/lod/index.js';

/** Where a rig draws LOD 1 and LOD 2, as shares of the tier's rig distance (HIGH 30 m: 12 and 22 m); past it, the impostor. */
export const RIG_LOD_SHARES = Object.freeze([0.4, 0.73]);
const HOLD = 0.1;

let ready = false;
simplifierReady().then(() => { ready = true; }, error => console.warn('Rig LODs unavailable', error));
const cache = new WeakMap();

function levelsOf(mesh) {
  const source = mesh.geometry.userData.lodOf ?? mesh.geometry;
  let levels = cache.get(source);
  if (!levels) {
    levels = geometryLODs(THREE, source, { morphInfluences: mesh.morphTargetInfluences ?? null });
    cache.set(source, levels);
  }
  return levels;
}

/** The level for `distance` with rig distance `rigDistance`, holding the current one 10 % past its edges. */
export function rigLevel(distance, rigDistance, current = 0) {
  const [one, two] = RIG_LOD_SHARES.map(share => share * rigDistance);
  // At or past a level, it is kept until 10 % inside its edge; below it, it is taken 10 % past the edge.
  const edge = (bound, level) => bound * (current >= level ? 1 - HOLD : 1 + HOLD);
  if (distance >= edge(two, 2)) return 2;
  if (distance >= edge(one, 1)) return 1;
  return 0;
}

/**
 * Per-frame helper: `set(root, level)` swaps every mesh under a rig's root to that level. `budget` caps how many rigs may
 * build their levels in one frame (a rig over budget stays on its current level until a later frame).
 */
export function createRigLODs({ budget = 1 } = {}) {
  let built = 0;
  const levelOf = new WeakMap();
  return {
    begin() { built = 0; },
    level: root => levelOf.get(root) ?? 0,
    set(root, level) {
      if ((levelOf.get(root) ?? 0) === level) return true;
      if (level > 0 && !ready) return false;
      const meshes = [];
      root.traverse(object => { if (object.isMesh && object.geometry?.attributes.position) meshes.push(object); });
      const fresh = level > 0 && meshes.some(mesh => !cache.has(mesh.geometry.userData.lodOf ?? mesh.geometry));
      if (fresh && built >= budget) return false;
      if (fresh) built++;
      for (const mesh of meshes) {
        const levels = levelsOf(mesh);
        mesh.geometry = levels[Math.min(level, levels.length - 1)];
      }
      levelOf.set(root, level);
      return true;
    },
    /** Triangles under `root` as drawn now (visible meshes). */
    triangles(root) {
      let total = 0;
      root.traverseVisible(object => { if (object.isMesh) total += triangleCount(object.geometry); });
      return total;
    },
  };
}
