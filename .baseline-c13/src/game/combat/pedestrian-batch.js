import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const BONES = 4;
const TEXELS_PER_BONE = 4;
export function pedestrianUsesRig(distance, near, alreadyDetailed, interaction) {
  return interaction || distance < near + (alreadyDetailed ? 1.5 : 0);
}

export function createPedestrianBatch(scene, capacity) {
  const torso = new THREE.CylinderGeometry(0.23, 0.18, 0.58, 8).scale(1, 1, 0.63).translate(0, 1.17, 0);
  const head = new THREE.IcosahedronGeometry(0.145, 1).scale(0.74, 1, 0.79).translate(0, 1.58, 0);
  const limb = new THREE.CylinderGeometry(0.075, 0.057, 1, 6);
  const parts = [torso, head, limb, limb, limb, limb].map((geometry, index) => {
    const part = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    part.setAttribute('pedestrianPart', new THREE.Float32BufferAttribute(new Float32Array(part.attributes.position.count).fill(index), 1));
    return part;
  });
  const geometry = mergeGeometries(parts);
  for (const part of [torso, head, limb, ...parts]) part.dispose();

  const width = BONES * TEXELS_PER_BONE;
  const bones = new THREE.DataTexture(new Float32Array(width * capacity * 4), width, capacity, THREE.RGBAFormat, THREE.FloatType);
  bones.needsUpdate = true;
  const skin = new THREE.InstancedBufferAttribute(new Float32Array(3 * capacity), 3).setUsage(THREE.DynamicDrawUsage);
  const trousers = new THREE.InstancedBufferAttribute(new Float32Array(3 * capacity), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('pedestrianSkin', skin);
  geometry.setAttribute('pedestrianTrousers', trousers);
  const material = new THREE.MeshStandardMaterial();
  material.onBeforeCompile = shader => {
    shader.uniforms.pedestrianBones = { value: bones };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform highp sampler2D pedestrianBones;
        attribute float pedestrianPart;
        attribute vec3 pedestrianSkin;
        attribute vec3 pedestrianTrousers;
      `)
      .replace('#include <color_vertex>', `#include <color_vertex>
        if (pedestrianPart == 1.0) vColor.xyz = pedestrianSkin;
        if (pedestrianPart == 2.0 || pedestrianPart == 3.0) vColor.xyz = pedestrianTrousers;
      `)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        mat4 bone = mat4(1.0);
        if (pedestrianPart >= 2.0) {
          ivec2 at = ivec2((int(pedestrianPart) - 2) * ${TEXELS_PER_BONE}, gl_InstanceID);
          bone = mat4(texelFetch(pedestrianBones, at, 0), texelFetch(pedestrianBones, at + ivec2(1, 0), 0),
            texelFetch(pedestrianBones, at + ivec2(2, 0), 0), texelFetch(pedestrianBones, at + ivec2(3, 0), 0));
          mat3 basis = mat3(bone);
          objectNormal = basis * (objectNormal / vec3(dot(basis[0], basis[0]), dot(basis[1], basis[1]), dot(basis[2], basis[2])));
        }
      `)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed = (bone * vec4(transformed, 1.0)).xyz;
      `);
  };
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = 'Pedestrian silhouettes';
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.setColorAt(0, new THREE.Color());
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  const transform = new THREE.Matrix4();
  const rows = new Array(capacity);
  const pose = new Float32Array(16);
  const data = bones.image.data;
  let poseChanged = false;
  let colorsChanged = false;
  scene.add(mesh);

  function writeBone(row, index, matrix) {
    const offset = (row * BONES + index) * 16;
    pose.set(matrix.elements);
    for (let i = 0; i < pose.length; i++) {
      if (data[offset + i] === pose[i]) continue;
      data.set(pose, offset);
      poseChanged = true;
      break;
    }
  }

  return {
    mesh,
    begin() {
      mesh.count = 0;
      poseChanged = colorsChanged = false;
    },
    add(actor) {
      const { root, proxy, legs, arms } = actor;
      const row = mesh.count++;
      root.updateWorldMatrix(true, false);
      proxy.updateMatrix();
      mesh.setMatrixAt(row, transform.multiplyMatrices(root.matrixWorld, proxy.matrix));
      if (rows[row] !== actor) {
        mesh.setColorAt(row, actor.color);
        skin.setXYZ(row, actor.skin.r, actor.skin.g, actor.skin.b);
        trousers.setXYZ(row, actor.trousers.r, actor.trousers.g, actor.trousers.b);
        rows[row] = actor;
        colorsChanged = true;
      }
      for (let side = 0; side < 2; side++) {
        const leg = legs[side].mesh, arm = arms[side];
        leg.updateMatrix();
        arm.pivot.updateMatrix();
        arm.mesh.updateMatrix();
        writeBone(row, side, leg.matrix);
        writeBone(row, side + 2, transform.multiplyMatrices(arm.pivot.matrix, arm.mesh.matrix));
      }
    },
    finish() {
      if (mesh.count) mesh.instanceMatrix.needsUpdate = true;
      if (poseChanged) bones.needsUpdate = true;
      if (colorsChanged) mesh.instanceColor.needsUpdate = skin.needsUpdate = trousers.needsUpdate = true;
    },
    dispose() {
      mesh.removeFromParent();
      mesh.dispose();
      geometry.dispose();
      material.dispose();
      bones.dispose();
    },
  };
}
