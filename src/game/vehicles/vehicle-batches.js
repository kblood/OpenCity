import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const params = typeof location === 'undefined' ? new URLSearchParams() : new URLSearchParams(location.search);
export const batchVehicles = params.get('test') !== '1' || params.get('vehicleBatch') !== 'off';

const paint = material => material.name === 'Paint' || material.name === 'Paint_DeepPetrol_MetallicClearcoat';
const wheel = name => /^(?:Wheel|Steer)_(?:FL|FR|RL|RR)$/.test(name);
const keepSeparate = name => /^(?:Lamp_|Cargo$|CargoVolume$)/.test(name);
const RESERVE = 8;
const layout = geometry => JSON.stringify([Boolean(geometry.index), Object.entries(geometry.attributes)
  .map(([name, attribute]) => [name, attribute.itemSize, attribute.normalized,
    (attribute.array ?? attribute.data.array).constructor.name]).sort()]);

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

function makeInstances(geometry, material, capacity, tinted) {
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = 'Vehicle batches';
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldAutoUpdate = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceMatrix.onUpload(() => mesh.instanceMatrix.clearUpdateRanges());
  if (tinted) {
    mesh.setColorAt(0, new THREE.Color());
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor.onUpload(() => mesh.instanceColor.clearUpdateRanges());
  }
  return mesh;
}

export function createVehicleBatches(scene) {
  const templates = new WeakMap(), batches = new Set(), cars = new Set(), visibleBatches = new Set();
  const frustum = new THREE.Frustum(), projection = new THREE.Matrix4(), sphere = new THREE.Sphere();
  const batchMaterials = new Map();
  const beforeRender = scene.onBeforeRender;

  // The renderer has updated both the scene and camera matrices at this point.
  function render(renderer, targetScene, camera, target) {
    beforeRender.call(this, renderer, targetScene, camera, target);
    if (!cars.size) return;
    for (const batch of visibleBatches) batch.instances.length = 0;
    frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const car of cars) {
      if (!car.root.visible || !frustum.intersectsSphere(sphere.copy(car.bounds).applyMatrix4(car.root.matrixWorld))) continue;
      for (const part of car.parts) {
        part.batch.instances.push(part);
        visibleBatches.add(part.batch);
      }
    }
    for (const batch of visibleBatches) {
      const { instances, geometry, material, tinted } = batch;
      let mesh = batch.mesh;
      if (!instances.length) {
        if (mesh) mesh.visible = false;
        visibleBatches.delete(batch);
        continue;
      }
      if (!mesh || instances.length > mesh.instanceMatrix.count) {
        if (mesh) { mesh.removeFromParent(); mesh.dispose(); }
        mesh = batch.mesh = makeInstances(geometry, material, Math.max(instances.length, (mesh?.instanceMatrix.count ?? RESERVE / 2) * 2), tinted);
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
      }
      if (matricesChanged) mesh.instanceMatrix.needsUpdate = true;
      if (colorsChanged) mesh.instanceColor.needsUpdate = true;
    }
  }

  function template(source, simplified) {
    if (!templates.has(source)) templates.set(source, new Map());
    const variants = templates.get(source);
    if (variants.has(simplified)) return variants.get(simplified);
    source.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(source).getBoundingSphere(new THREE.Sphere());
    bounds.radius += 0.6; // Allow for steering and suspension at the edge of the frustum.
    const byAnchor = new Map(), omitted = [];
    const inverse = new THREE.Matrix4(), transform = new THREE.Matrix4();
    source.traverseVisible(node => {
      const { geometry, material } = node;
      if (!node.isMesh || node.isSkinnedMesh || node.morphTargetInfluences || node.children.length ||
        !material?.isMaterial || material.transparent || material.transmission || node.castShadow ||
        !geometry.attributes.position || geometry.groups.length || geometry.drawRange.count !== Infinity) return;
      let anchor = source;
      for (let parent = node; parent !== source; parent = parent.parent) {
        if (keepSeparate(parent.name) || parent.layers.mask !== 1) return;
        if (anchor === source && wheel(parent.name)) anchor = parent;
      }
      if (material.name.startsWith('Lamp_LED') && node.name.startsWith('Aster_')) return;
      if (simplified && /^Wheel_[FR][LR]__Cavity_Black$/.test(node.name)) {
        // The released Aster low export still contains the detailed wheel cavity assembly.
        // At long range the separate tire, wheel barrel, rotor and rim fill this silhouette.
        omitted.push(node.name);
        return;
      }
      transform.multiplyMatrices(inverse.copy(anchor.matrixWorld).invert(), node.matrixWorld);
      if (transform.determinant() <= 0) return;
      const key = `${material.id}:${layout(geometry)}`;
      if (!byAnchor.has(anchor)) byAnchor.set(anchor, new Map());
      const groups = byAnchor.get(anchor);
      if (!groups.has(key)) groups.set(key, { material, nodes: [], geometries: [] });
      const group = groups.get(key);
      group.nodes.push(node.name);
      group.geometries.push(geometry.clone().applyMatrix4(transform));
    });
    const parts = [];
    for (const [anchor, groups] of byAnchor) {
      for (const { material, nodes, geometries } of groups.values()) {
        const geometry = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries);
        if (geometries.length > 1) for (const part of geometries) part.dispose();
        if (!geometry) continue;
        const tinted = paint(material);
        if (!batchMaterials.has(material)) {
          // Three stores the current instancing variant on the material. Sharing the same
          // instance with ordinary GLTF meshes makes it switch programs and setup repeatedly.
          const instanced = material.clone();
          if (tinted) instanced.color.set(0xffffff);
          batchMaterials.set(material, instanced);
        }
        const batch = { geometry, material: batchMaterials.get(material), tinted, instances: [] };
        batches.add(batch);
        parts.push({ anchor: anchor === source ? null : anchor.name, nodes, batch });
      }
    }
    const result = { bounds, parts, omitted };
    variants.set(simplified, result);
    return result;
  }

  if (batchVehicles) scene.onBeforeRender = render;
  return {
    bind(root, source, paintColor, simplified) {
      const { parts, omitted, bounds } = template(source, simplified);
      const tint = new THREE.Color(paintColor);
      const car = { root, bounds, parts: parts.map(({ anchor, batch }) => ({
        anchor: anchor ? root.getObjectByName(anchor) : root, batch, color: tint,
      })) };
      const nodes = [...parts.flatMap(part => part.nodes), ...omitted].map(name => {
        const node = root.getObjectByName(name);
        return { node, matrixAutoUpdate: node.matrixAutoUpdate, matrixWorldAutoUpdate: node.matrixWorldAutoUpdate };
      });
      let active = false;
      return enabled => {
        if (active === enabled) return;
        active = enabled;
        if (enabled) {
          for (const { node } of nodes) {
            node.layers.disable(0);
            node.matrixAutoUpdate = node.matrixWorldAutoUpdate = false;
          }
          cars.add(car);
        } else {
          for (const { node, matrixAutoUpdate, matrixWorldAutoUpdate } of nodes) {
            node.layers.enable(0);
            node.matrixAutoUpdate = matrixAutoUpdate;
            node.matrixWorldAutoUpdate = matrixWorldAutoUpdate;
          }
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
    warm(source, simplified) {
      const root = new THREE.Group();
      const identity = new THREE.Matrix4();
      for (const { batch } of template(source, simplified).parts) {
        if (batch.mesh) continue;
        const mesh = batch.mesh = makeInstances(batch.geometry, batch.material, RESERVE, batch.tinted);
        mesh.count = 1;
        mesh.setMatrixAt(0, identity);
        root.add(mesh);
      }
      return root;
    },
    dispose() {
      if (scene.onBeforeRender === render) scene.onBeforeRender = beforeRender;
      for (const batch of batches) {
        batch.mesh?.removeFromParent();
        batch.mesh?.dispose();
        batch.geometry.dispose();
      }
      for (const material of batchMaterials.values()) material.dispose();
      batches.clear();
      cars.clear();
      visibleBatches.clear();
      batchMaterials.clear();
    },
  };
}
