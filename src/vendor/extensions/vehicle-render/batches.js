import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { instancedLampMaterial, lampChannel } from './lamp-batches.js';
import { createVehiclePivots } from './pivots.js';

// Instanced rendering of the static and rigid-pivot parts of every visible vehicle (one draw per material instead of one per mesh).
// The batching rules below are a contract with the model exports: paint is tinted per instance, lamp channels share one emission
// per car, wheels and steering knuckles ride the pivot texture, glass keeps its own transparent material.
export const PAINT_MATERIALS = Object.freeze(['Paint', 'Paint_DeepPetrol_MetallicClearcoat']);
const paint = material => PAINT_MATERIALS.includes(material.name);
const housing = material => !paint(material) && !material.name.startsWith('Lamp_') && !material.emissiveMap &&
  (!material.emissive || material.emissive.getHex() === 0);
const wheel = name => /^(?:Wheel|Steer)_(?:FL|FR|RL|RR)$/.test(name);
const cargo = name => name === 'Cargo' || name === 'CargoVolume';
const RESERVE = 8;
const layout = geometry => JSON.stringify([Boolean(geometry.index), Object.entries(geometry.attributes)
  .map(([name, attribute]) => [name, attribute.itemSize, attribute.normalized,
    (attribute.array ?? attribute.data.array).constructor.name]).sort()]);

// A mirrored node renders with flipped winding. Bake the mirror into the vertices and reverse each triangle to match.
function bake(geometry, transform) {
  const baked = geometry.clone().applyMatrix4(transform);
  if (transform.determinant() >= 0) return baked;
  const { index } = baked;
  if (index) {
    const array = index.array;
    for (let i = 0; i < array.length; i += 3) [array[i + 1], array[i + 2]] = [array[i + 2], array[i + 1]];
    index.needsUpdate = true;
  } else {
    for (const attribute of Object.values(baked.attributes)) {
      const { array, itemSize } = attribute;
      for (let i = 0; i + 2 < attribute.count; i += 3) {
        for (let k = 0; k < itemSize; k++) {
          const a = (i + 1) * itemSize + k, b = (i + 2) * itemSize + k;
          [array[a], array[b]] = [array[b], array[a]];
        }
      }
    }
  }
  return baked;
}

const matrix = new Float32Array(16);
const color = new Float32Array(3);

function writeInstance(attribute, index, values) {
  const { array, itemSize } = attribute;
  const offset = index * itemSize;
  for (let i = 0; i < itemSize; i++) {
    if (array[offset + i] === values[i]) continue;
    array.set(values, offset);
    attribute.addUpdateRange(offset, itemSize);
    return true;
  }
  return false;
}

function makeInstances({ geometry, material, tinted, lamp }, capacity) {
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = 'Vehicle batches';
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldAutoUpdate = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceMatrix.onUpload(() => mesh.instanceMatrix.clearUpdateRanges());
  if (tinted || lamp) {
    mesh.setColorAt(0, new THREE.Color());
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor.onUpload(() => mesh.instanceColor.clearUpdateRanges());
  }
  return mesh;
}

/**
 * @param scene The scene whose `onBeforeRender` collects the visible vehicles and writes the instance buffers.
 * @param options `enabled` false installs no hook (the per-mesh path draws everything); `sharedPivots` merges the moving pivots of
 *   several parts into one draw; `sharedLamps` shares the lamp channels. All three default on.
 */
export function createVehicleBatches(scene, { enabled = true, sharedPivots = true, sharedLamps = true } = {}) {
  const templates = new WeakMap(), batches = new Set(), cars = new Set(), visibleBatches = new Set();
  const pivotPools = new Set(), activePivots = new Set();
  const frustum = new THREE.Frustum(), projection = new THREE.Matrix4(), sphere = new THREE.Sphere();
  const batchMaterials = new Map(), lampMaterials = new Map(), glassGeometries = new Set();
  // Roots that may stop their matrix walk once this frame's scene update has walked them (see `settle`).
  const settling = new Set();
  const beforeRender = scene.onBeforeRender;

  // The renderer has updated both the scene and camera matrices at this point.
  function render(renderer, targetScene, camera, target) {
    beforeRender.call(this, renderer, targetScene, camera, target);
    for (const root of settling) root.matrixWorldAutoUpdate = false;
    settling.clear();
    if (!cars.size) return;
    for (const batch of visibleBatches) batch.instances.length = 0;
    frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const car of cars) {
      if (!car.root.visible || !frustum.intersectsSphere(sphere.copy(car.bounds).applyMatrix4(car.root.matrixWorld))) continue;
      if (car.pivotPool) {
        car.pivotPool.cars.push(car);
        activePivots.add(car.pivotPool);
      }
      for (const part of car.parts) {
        part.batch.instances.push(part);
        visibleBatches.add(part.batch);
      }
    }
    for (const pivots of activePivots) pivots.update();
    activePivots.clear();
    for (const batch of visibleBatches) {
      const { instances, tinted, lamp } = batch;
      let mesh = batch.mesh;
      if (!instances.length) {
        if (mesh) mesh.visible = false;
        visibleBatches.delete(batch);
        continue;
      }
      if (!mesh || instances.length > mesh.instanceMatrix.count) {
        if (mesh) { mesh.removeFromParent(); mesh.dispose(); }
        const capacity = Math.max(instances.length, (mesh?.instanceMatrix.count ?? RESERVE / 2) * 2);
        mesh = batch.mesh = makeInstances(batch, capacity);
      }
      if (mesh.parent !== scene) scene.add(mesh);
      mesh.count = instances.length;
      mesh.visible = true;
      let matricesChanged = false, colorsChanged = false;
      for (let i = 0; i < instances.length; i++) {
        const instance = instances[i];
        matrix.set(instance.anchor.matrixWorld.elements);
        matricesChanged = writeInstance(mesh.instanceMatrix, i, matrix) || matricesChanged;
        if (tinted) {
          instance.color.toArray(color);
          colorsChanged = writeInstance(mesh.instanceColor, i, color) || colorsChanged;
        }
        if (lamp) {
          const { emissive, emissiveIntensity } = instance.lamp;
          color[0] = emissive.r * emissiveIntensity;
          color[1] = emissive.g * emissiveIntensity;
          color[2] = emissive.b * emissiveIntensity;
          colorsChanged = writeInstance(mesh.instanceColor, i, color) || colorsChanged;
        }
      }
      if (matricesChanged) mesh.instanceMatrix.needsUpdate = true;
      if (colorsChanged) mesh.instanceColor.needsUpdate = true;
    }
  }

  // Full-detail lamp materials outside the shared channels keep their own meshes for per-car emission changes.
  function template(source, simplified, fullDetail = false) {
    if (!templates.has(source)) templates.set(source, new Map());
    const variants = templates.get(source);
    const variant = fullDetail ? 'full' : simplified ? 'simplified' : 'standard';
    if (variants.has(variant)) return variants.get(variant);
    source.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(source).getBoundingSphere(new THREE.Sphere());
    bounds.radius += 0.6; // Allow for steering and suspension at the edge of the frustum.
    const byAnchor = new Map(), lamps = new Map(), glassGroups = new Map(), omitted = [];
    const inverse = new THREE.Matrix4(), transform = new THREE.Matrix4();
    source.traverseVisible(node => {
      const { geometry, material } = node;
      if (!node.isMesh || node.isSkinnedMesh || node.morphTargetInfluences || node.children.length ||
        !material?.isMaterial || material.transmission || node.castShadow || node.receiveShadow ||
        !geometry.attributes.position || geometry.groups.length || geometry.drawRange.count !== Infinity) return;
      const clear = material.transparent;
      let anchor = source, channel = null, inLamp = false;
      for (let parent = node; parent !== source; parent = parent.parent) {
        if (cargo(parent.name) || parent.layers.mask !== 1) return;
        if (parent.name.startsWith('Lamp_')) {
          if (clear) return;
          inLamp = true;
          // The channel is named by the lamp node, which for a multi-primitive lamp (lens plus housing) is the parent group
          // of the primitive meshes (`Lamp_Tail_L` over `Lamp_Tail_L_1`, `Lamp_Tail_L_2`).
          channel ||= sharedLamps && material.isMeshStandardMaterial && lampChannel(parent.name);
        }
        if (anchor === source && wheel(parent.name)) anchor = parent;
      }
      // A dull housing inside a lamp assembly (trim, rubber) never changes with the lamp state.
      if (inLamp && !channel && !housing(material)) return;
      channel ||= null;
      if (material.name.startsWith('Lamp_LED') && node.name.startsWith('Aster_')) {
        if (!sharedLamps || !material.isMeshStandardMaterial) return;
        channel ??= 'legacy';
      }
      if (channel && anchor !== source) return;
      if (clear && !fullDetail && anchor !== source) return;
      // Near (full-detail) panes keep their own transparent material, but one mesh per car and material replaces one draw per
      // pane. Further out they are instanced like the rest of the body: one draw per model, level and material for every car
      // instead of one per car, and far panes of different cars seldom overlap enough for their order to show.
      if (clear && fullDetail) {
        if (anchor !== source) return;
        transform.multiplyMatrices(inverse.copy(source.matrixWorld).invert(), node.matrixWorld);
        const determinant = transform.determinant();
        if (!determinant || determinant < 0 && geometry.attributes.tangent) return;
        const key = `${material.id}:${node.renderOrder}:${layout(geometry)}`;
        if (!glassGroups.has(key)) glassGroups.set(key, { material, renderOrder: node.renderOrder, nodes: [], geometries: [] });
        const group = glassGroups.get(key);
        group.nodes.push(node.name);
        group.geometries.push(bake(geometry, transform));
        return;
      }
      if (fullDetail && !channel && material.name.startsWith('Lamp_')) return;
      if (simplified && /^Wheel_[FR][LR]__Cavity_Black$/.test(node.name)) {
        // The released Aster low export still contains the detailed wheel cavity assembly.
        // At long range the separate tire, wheel barrel, rotor and rim fill this silhouette.
        omitted.push(node.name);
        return;
      }
      transform.multiplyMatrices(inverse.copy(anchor.matrixWorld).invert(), node.matrixWorld);
      const determinant = transform.determinant();
      if (!determinant || determinant < 0 && geometry.attributes.tangent) return;
      const key = `${material.id}:${layout(geometry)}${channel ? ':' + channel : ''}`;
      if (!channel && !byAnchor.has(anchor)) byAnchor.set(anchor, new Map());
      const groups = channel ? lamps : byAnchor.get(anchor);
      if (!groups.has(key)) groups.set(key, { material, nodes: [], geometries: [] });
      const group = groups.get(key);
      group.nodes.push(node.name);
      group.geometries.push(bake(geometry, transform));
    });
    const sharedGroups = new Map(), anchors = new Map();
    if (sharedPivots) for (const [anchor, groups] of byAnchor) {
      for (const [key, group] of groups) {
        if (!group.material.isMeshStandardMaterial || group.material.displacementMap) continue;
        if (!sharedGroups.has(key)) sharedGroups.set(key, []);
        sharedGroups.get(key).push({ anchor, groups, group });
      }
    }
    const combined = [...sharedGroups].filter(([, groups]) => groups.length > 1);
    for (const [, groups] of combined) for (const { anchor } of groups) {
      if (anchor !== source && !anchors.has(anchor)) anchors.set(anchor, anchors.size + 1);
    }
    const pivotPool = anchors.size ? createVehiclePivots([...anchors.keys()].map(anchor => anchor.name)) : null;
    if (pivotPool) pivotPools.add(pivotPool);
    const parts = [], pivotMaterials = new Map();
    function addPart(anchor, material, nodes, geometries, { movesPivots = false, lamp = false } = {}) {
      const geometry = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries);
      if (geometries.length > 1) for (const part of geometries) part.dispose();
      if (!geometry) return;
      const tinted = !lamp && paint(material);
      const materials = lamp ? lampMaterials : movesPivots ? pivotMaterials : batchMaterials;
      if (!materials.has(material)) {
        // Keep ordinary, rigid-instance and moving-pivot shader state independent.
        const instanced = lamp ? instancedLampMaterial(material) : movesPivots ? pivotPool.material(material) : material.clone();
        if (tinted) instanced.color.set(0xffffff);
        materials.set(material, instanced);
      }
      const batch = { geometry, material: materials.get(material), tinted, instances: [], lamp };
      batches.add(batch);
      parts.push({ anchor: anchor === source ? null : anchor.name, nodes, batch });
    }
    for (const [key, groups] of combined) {
      const nodes = [], geometries = [];
      for (const { anchor, groups: original, group } of groups) {
        original.delete(key);
        nodes.push(...group.nodes);
        for (const geometry of group.geometries) {
          const slots = new Uint8Array(geometry.attributes.position.count).fill(anchors.get(anchor) ?? 0);
          geometry.setAttribute('vehiclePivot', new THREE.BufferAttribute(slots, 1));
          geometries.push(geometry);
        }
      }
      addPart(source, groups[0].group.material, nodes, geometries, { movesPivots: true });
    }
    for (const [anchor, groups] of byAnchor) {
      for (const { material, nodes, geometries } of groups.values()) addPart(anchor, material, nodes, geometries);
    }
    for (const { material, nodes, geometries } of lamps.values()) addPart(source, material, nodes, geometries, { lamp: true });
    const glass = [];
    for (const { renderOrder, nodes, geometries } of glassGroups.values()) {
      const geometry = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries);
      if (geometries.length > 1) for (const part of geometries) part.dispose();
      if (!geometry) continue;
      geometry.computeBoundingSphere();
      glassGeometries.add(geometry);
      glass.push({ renderOrder, nodes, geometry });
    }
    const result = { bounds, parts, omitted, pivotPool, glass };
    variants.set(variant, result);
    return result;
  }

  if (enabled) scene.onBeforeRender = render;
  return {
    bind(root, source, paintColor, simplified, fullDetail) {
      const { parts, omitted, bounds, pivotPool, glass } = template(source, simplified, fullDetail);
      const tint = new THREE.Color(paintColor);
      const car = { root, bounds, pivotPool, pivots: pivotPool?.anchors.map(name => root.getObjectByName(name)), parts: [] };
      const hidden = omitted.map(name => ({ node: root.getObjectByName(name), freeze: true }));
      for (const { anchor, batch, nodes } of parts) {
        const leaves = nodes.map(name => root.getObjectByName(name));
        const lamp = batch.lamp ? leaves[0].material : null;
        // A custom binding can split a channel. Keep those original meshes and
        // their colours if the live materials cannot share one instance slot.
        if (lamp && leaves.some(node => node.material !== lamp)) continue;
        car.parts.push({ anchor: anchor ? root.getObjectByName(anchor) : root, batch, color: tint, lamp });
        // Headlight beams still read the world transforms of the authored lenses.
        hidden.push(...leaves.map(node => ({ node, freeze: !lamp })));
      }
      const panes = [];
      for (const { nodes: names, geometry, renderOrder } of glass) {
        const leaves = names.map(name => root.getObjectByName(name));
        const material = leaves[0]?.material;
        // A custom binding can retarget single panes. Keep those original meshes.
        if (!material || leaves.some(node => node?.material !== material)) continue;
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = 'Vehicle glass';
        mesh.renderOrder = renderOrder;
        panes.push(mesh);
        hidden.push(...leaves.map(node => ({ node, freeze: true })));
      }
      // A frozen leaf (drawn by its batch, never moving on its own) leaves the scene graph while the car is batched: a parked
      // car has ~120 of them, and every one was still visited by updateMatrixWorld and by each render pass's projection
      // (the camera's and the shadow map's), which with ~200 parked cars cost more CPU than drawing the city.
      const nodes = hidden.map(({ node, freeze }) => {
        return { node, freeze, parent: null, matrixAutoUpdate: node.matrixAutoUpdate, matrixWorldAutoUpdate: node.matrixWorldAutoUpdate };
      });
      // The groups that held only frozen leaves (a multi-primitive glTF mesh is a group of primitive meshes) leave the graph too:
      // what stays is the root, the wheel anchors and pivots, the lamps the beams read, and anything still drawn on its own.
      const frozen = new Set(nodes.filter(({ node, freeze }) => freeze && !node.children.length).map(({ node }) => node));
      const keep = new Set([root, ...car.parts.map(part => part.anchor), ...(car.pivots ?? [])].filter(Boolean));
      const emptied = node => {
        if (keep.has(node) || wheel(node.name) || node.isMesh || node.isLight || node.isLine || node.isPoints || node.isSprite ||
          !node.children.length) return false;
        return node.children.every(child => frozen.has(child) || emptied(child));
      };
      const shells = [];
      root.traverse(node => { if (node !== root && !emptied(node.parent ?? root) && emptied(node)) shells.push({ node, parent: null }); });
      let active = false;
      return enabled => {
        if (active === enabled) return;
        active = enabled;
        if (enabled) {
          for (const entry of nodes) {
            const { node, freeze } = entry;
            node.layers.disable(0);
            if (freeze) {
              node.matrixAutoUpdate = node.matrixWorldAutoUpdate = false;
              if (!node.children.length && node.parent) {
                entry.parent = node.parent;
                node.parent.remove(node);
              }
            }
          }
          for (const shell of shells) {
            shell.parent = shell.node.parent;
            shell.parent?.remove(shell.node);
          }
          for (const mesh of panes) root.add(mesh);
          cars.add(car);
        } else {
          for (const shell of shells) {
            shell.parent?.add(shell.node);
            shell.parent = null;
          }
          for (const entry of nodes) {
            const { node, matrixAutoUpdate, matrixWorldAutoUpdate } = entry;
            if (entry.parent) {
              entry.parent.add(node);
              entry.parent = null;
            }
            node.layers.enable(0);
            node.matrixAutoUpdate = matrixAutoUpdate;
            node.matrixWorldAutoUpdate = matrixWorldAutoUpdate;
          }
          for (const mesh of panes) mesh.removeFromParent();
          cars.delete(car);
          if (!cars.size) {
            for (const batch of visibleBatches) {
              batch.instances.length = 0;
              batch.mesh.visible = false;
            }
            visibleBatches.clear();
          }
        }
      };
    },
    /**
     * A batched car that does not move: its root is walked by this frame's scene update, then skipped until `settle(root, false)`
     * (its parts are drawn from matrices that cannot change while it stands still).
     */
    settle(root, still) {
      if (still && enabled) settling.add(root);
      else {
        settling.delete(root);
        root.matrixWorldAutoUpdate = true;
      }
    },
    warm(source, simplified, fullDetail) {
      const root = new THREE.Group();
      const identity = new THREE.Matrix4();
      const { parts, pivotPool } = template(source, simplified, fullDetail);
      pivotPool?.reserve(RESERVE);
      for (const { batch } of parts) {
        if (batch.mesh) continue;
        const mesh = batch.mesh = makeInstances(batch, RESERVE);
        mesh.count = 1;
        mesh.setMatrixAt(0, identity);
        root.add(mesh);
      }
      return root;
    },
    dispose() {
      if (scene.onBeforeRender === render) scene.onBeforeRender = beforeRender;
      const materials = new Set();
      for (const batch of batches) {
        batch.mesh?.removeFromParent();
        batch.mesh?.dispose();
        batch.geometry.dispose();
        materials.add(batch.material);
      }
      for (const material of materials) material.dispose();
      for (const geometry of glassGeometries) geometry.dispose();
      glassGeometries.clear();
      for (const pivots of pivotPools) pivots.dispose();
      batches.clear();
      pivotPools.clear();
      cars.clear();
      settling.clear();
      visibleBatches.clear();
      batchMaterials.clear();
      lampMaterials.clear();
    },
  };
}
