// Parked cars beyond the detailed-model distance: one InstancedMesh per car model, a few hundred triangles each, no scene
// graph nodes per car and nothing to update per frame. A real model (with dents, doors and lamps) takes over when the
// player comes close, or as soon as the car is damaged or broken into.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const WHEEL_RADIUS = 0.33;
const GLASS = [0.1, 0.12, 0.14];
const TYRE = [0.05, 0.05, 0.055];
const PAINT = [1, 1, 1];
const UNDER = [0.09, 0.09, 0.095];

function part(geometry, color, x = 0, y = 0, z = 0) {
  geometry.translate(x, y, z);
  const colors = new Float32Array(geometry.attributes.position.count * 3);
  for (let i = 0; i < colors.length; i += 3) colors.set(color, i);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry.index ? geometry.toNonIndexed() : geometry;
}

/** A stylised body from a model's bounding box [width, height, length]: lower body, glass belt, roof, four wheels. About 250 triangles. */
export function farGeometry([width, height, length]) {
  const lower = height * 0.42, cabin = height * 0.36, roof = height * 0.06;
  const lift = WHEEL_RADIUS * 0.8;
  const body = new THREE.BoxGeometry(width, lower, length);
  const glass = new THREE.BoxGeometry(width * 0.94, cabin, length * 0.5);
  const top = new THREE.BoxGeometry(width * 0.9, roof, length * 0.46);
  const under = new THREE.BoxGeometry(width * 0.9, lift, length * 0.9);
  const parts = [
    part(under, UNDER, 0, lift / 2, 0),
    part(body, PAINT, 0, lift + lower / 2, 0),
    part(glass, GLASS, 0, lift + lower + cabin / 2, -length * 0.04),
    part(top, PAINT, 0, lift + lower + cabin + roof / 2, -length * 0.04),
  ];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const wheel = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.24, 8);
      wheel.rotateZ(Math.PI / 2);
      parts.push(part(wheel, TYRE, sx * (width / 2 - 0.1), WHEEL_RADIUS, sz * length * 0.31));
    }
  }
  const merged = mergeGeometries(parts);
  merged.computeVertexNormals();
  return merged;
}

export function createFarCars({ scene, dimensions, capacity = 192 }) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const groups = new Map();            // model id -> { mesh, ids: [] }
  const where = new Map();             // car id -> model id
  const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), place = new THREE.Vector3(), unit = new THREE.Vector3(1, 1, 1);
  const color = new THREE.Color();
  const up = new THREE.Vector3(0, 1, 0);

  function group(modelId) {
    let entry = groups.get(modelId);
    if (!entry) {
      const mesh = new THREE.InstancedMesh(farGeometry(dimensions(modelId)), material, capacity);
      mesh.name = `parked-far-${modelId}`;
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(mesh);
      entry = { mesh, ids: [] };
      groups.set(modelId, entry);
    }
    return entry;
  }

  const write = (entry, index, id, paint, x, y, z, yaw) => {
    turn.setFromAxisAngle(up, yaw);
    entry.mesh.setMatrixAt(index, matrix.compose(place.set(x, y, z), turn, unit));
    entry.mesh.setColorAt(index, color.set(paint));
    entry.mesh.instanceMatrix.needsUpdate = true;
    entry.mesh.instanceColor.needsUpdate = true;
  };

  function remove(id) {
    const modelId = where.get(id);
    if (modelId === undefined) return false;
    const entry = groups.get(modelId);
    const index = entry.ids.indexOf(id);
    const last = entry.ids.length - 1;
    if (index !== last) {
      entry.mesh.getMatrixAt(last, matrix);
      entry.mesh.setMatrixAt(index, matrix);
      entry.mesh.getColorAt(last, color);
      entry.mesh.setColorAt(index, color);
      entry.ids[index] = entry.ids[last];
    }
    entry.ids.pop();
    entry.mesh.count = entry.ids.length;
    entry.mesh.instanceMatrix.needsUpdate = true;
    if (entry.mesh.instanceColor) entry.mesh.instanceColor.needsUpdate = true;
    where.delete(id);
    return true;
  }

  return {
    /** Show car `id` as a far silhouette (or move it). Returns false when the model's table is full. */
    set(id, modelId, paint, [x, y, z], yaw) {
      if (where.get(id) !== undefined && where.get(id) !== modelId) remove(id);
      const entry = group(modelId);
      let index = entry.ids.indexOf(id);
      if (index < 0) {
        if (entry.ids.length >= capacity) return false;
        index = entry.ids.push(id) - 1;
        entry.mesh.count = entry.ids.length;
        where.set(id, modelId);
      }
      write(entry, index, id, paint, x, y, z, yaw);
      return true;
    },
    remove,
    has: id => where.has(id),
    get count() { return where.size; },
    /** A group holding one instance of every model, for the activation warm-up to draw (compiles the shared program). */
    warmRoot(models) {
      const root = new THREE.Group();
      for (const modelId of models) {
        const mesh = new THREE.InstancedMesh(farGeometry(dimensions(modelId)), material, 1);
        mesh.setMatrixAt(0, matrix.identity());
        mesh.setColorAt(0, color.set('#808080'));
        mesh.frustumCulled = false;
        root.add(mesh);
      }
      return root;
    },
    stats: () => Object.fromEntries([...groups].map(([id, entry]) => [id, entry.ids.length])),
    dispose() {
      for (const { mesh } of groups.values()) { scene.remove(mesh); mesh.geometry.dispose(); mesh.dispose(); }
      material.dispose();
      groups.clear();
      where.clear();
    },
  };
}
