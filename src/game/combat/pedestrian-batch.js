import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const BONES = 4;
const TEXELS_PER_BONE = 4;
export function pedestrianUsesRig(distance, near, alreadyDetailed, interaction) {
  return interaction || distance < near + (alreadyDetailed ? 1.5 : 0);
}

// Parts of the far figure; the vertex shader picks colour, bone and visibility by part (C12: every variant is one
// program, driven by per-instance attributes).
export const PART = Object.freeze({ torso: 0, head: 1, legL: 2, legR: 3, armL: 4, armR: 5, hair: 6, longHair: 7, skirt: 8, brim: 9 });

function figureGeometry() {
  const torso = new THREE.CylinderGeometry(0.23, 0.18, 0.58, 8).scale(1, 1, 0.63).translate(0, 1.17, 0);
  const head = new THREE.IcosahedronGeometry(0.145, 1).scale(0.74, 1, 0.79).translate(0, 1.58, 0);
  // Ten rings so shorts and short sleeves end in a sharp line (one colour per vertex), not a fade along the whole limb.
  const limb = new THREE.CylinderGeometry(0.075, 0.057, 1, 6, 10);
  // Hair (or a hat crown): the top of the head, a little larger than the head.
  const hair = new THREE.SphereGeometry(0.157, 10, 5, 0, Math.PI * 2, 0, Math.PI * 0.56).scale(0.76, 0.9, 0.84).translate(0, 1.585, -0.01);
  // Long hair falls behind the head to the shoulders.
  const longHair = new THREE.CylinderGeometry(0.1, 0.11, 0.3, 8, 1, true, Math.PI / 2, Math.PI).scale(1, 1, 0.75).translate(0, 1.46, -0.03);
  // Skirt or dress: an open cone from the waist (a dress is stretched lower by the shader).
  const skirt = new THREE.CylinderGeometry(0.19, 0.27, 0.4, 10, 1, true).scale(1, 1, 0.72).translate(0, 0.74, 0);
  const brim = new THREE.CylinderGeometry(0.12, 0.12, 0.012, 10, 1, false, -Math.PI / 2.4, Math.PI / 1.2).translate(0, 1.64, 0.05);
  const parts = [torso, head, limb, limb, limb, limb, hair, longHair, skirt, brim].map((geometry, index) => {
    const part = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    part.setAttribute('pedestrianPart', new THREE.Float32BufferAttribute(new Float32Array(part.attributes.position.count).fill(index), 1));
    return part;
  });
  const geometry = mergeGeometries(parts);
  for (const part of new Set([torso, head, limb, hair, longHair, skirt, brim, ...parts])) part.dispose();
  return geometry;
}

export function createPedestrianBatch(scene, capacity) {
  const geometry = figureGeometry();
  const width = BONES * TEXELS_PER_BONE;
  const bones = new THREE.DataTexture(new Float32Array(width * capacity * 4), width, capacity, THREE.RGBAFormat, THREE.FloatType);
  bones.needsUpdate = true;
  const attribute = size => new THREE.InstancedBufferAttribute(new Float32Array(size * capacity), size).setUsage(THREE.DynamicDrawUsage);
  const skin = attribute(3), trousers = attribute(3), legs = attribute(4), hair = attribute(4), shape = attribute(4);
  geometry.setAttribute('pedestrianSkin', skin);
  geometry.setAttribute('pedestrianTrousers', trousers);
  geometry.setAttribute('pedestrianLegs', legs);
  geometry.setAttribute('pedestrianHair', hair);
  geometry.setAttribute('pedestrianShape', shape);
  const material = new THREE.MeshStandardMaterial();
  material.onBeforeCompile = shader => {
    shader.uniforms.pedestrianBones = { value: bones };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform highp sampler2D pedestrianBones;
        attribute float pedestrianPart;
        attribute vec3 pedestrianSkin;
        attribute vec3 pedestrianTrousers;
        attribute vec4 pedestrianLegs;
        attribute vec4 pedestrianHair;
        attribute vec4 pedestrianShape;
      `)
      .replace('#include <color_vertex>', `#include <color_vertex>
        // pedestrianShape: height, width, hips, garment (0 trousers, 1 skirt, 2 dress, 3 shorts).
        // pedestrianLegs: leg colour, sleeves (1 = short). pedestrianHair: colour, style (0 bald, 1 short, 2 long, 3 hat).
        if (pedestrianPart == 1.0) vColor.xyz = pedestrianSkin;
        else if (pedestrianPart == 2.0 || pedestrianPart == 3.0)
          vColor.xyz = pedestrianShape.w > 2.5 && position.y > 0.05 ? pedestrianTrousers : pedestrianLegs.xyz;
        else if ((pedestrianPart == 4.0 || pedestrianPart == 5.0) && pedestrianLegs.w > 0.5 && position.y < 0.12) vColor.xyz = pedestrianSkin;
        else if (pedestrianPart == 6.0 || pedestrianPart == 7.0 || pedestrianPart == 9.0) vColor.xyz = pedestrianHair.xyz;
        else if (pedestrianPart == 8.0) vColor.xyz = pedestrianTrousers;
      `)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        mat4 bone = mat4(1.0);
        if (pedestrianPart >= 2.0 && pedestrianPart <= 5.0) {
          ivec2 at = ivec2((int(pedestrianPart) - 2) * ${TEXELS_PER_BONE}, gl_InstanceID);
          bone = mat4(texelFetch(pedestrianBones, at, 0), texelFetch(pedestrianBones, at + ivec2(1, 0), 0),
            texelFetch(pedestrianBones, at + ivec2(2, 0), 0), texelFetch(pedestrianBones, at + ivec2(3, 0), 0));
          mat3 basis = mat3(bone);
          objectNormal = basis * (objectNormal / vec3(dot(basis[0], basis[0]), dot(basis[1], basis[1]), dot(basis[2], basis[2])));
        }
      `)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed = (bone * vec4(transformed, 1.0)).xyz;
        float style = pedestrianHair.w;
        bool hidden = pedestrianPart == 6.0 && style < 0.5 || pedestrianPart == 7.0 && (style < 1.5 || style > 2.5) ||
          pedestrianPart == 9.0 && style < 2.5 || pedestrianPart == 8.0 && (pedestrianShape.w < 0.5 || pedestrianShape.w > 2.5);
        if (pedestrianPart == 6.0 && style > 2.5) transformed = (transformed - vec3(0.0, 1.585, 0.0)) * vec3(1.06, 0.82, 1.06) + vec3(0.0, 1.6, 0.0);
        // A dress hangs lower than a skirt.
        if (pedestrianPart == 8.0 && pedestrianShape.w > 1.5) transformed.y = 0.94 - (0.94 - transformed.y) * 1.25;
        float hips = pedestrianShape.z, shoulders = 2.0 - hips;
        if (pedestrianPart == 0.0) transformed.xz *= mix(hips, shoulders, clamp((transformed.y - 0.88) / 0.58, 0.0, 1.0));
        if (pedestrianPart == 8.0) transformed.xz *= hips;
        if (pedestrianPart == 4.0 || pedestrianPart == 5.0) transformed.x *= shoulders;
        transformed.xz *= pedestrianShape.y;
        transformed.y *= pedestrianShape.x;
        if (hidden) transformed = vec3(0.0, 1.0, 0.0);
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
  const versions = new Array(capacity);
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
      const { root, proxy, legs: actorLegs, arms, figure } = actor;
      const row = mesh.count++;
      root.updateWorldMatrix(true, false);
      proxy.updateMatrix();
      mesh.setMatrixAt(row, transform.multiplyMatrices(root.matrixWorld, proxy.matrix));
      if (rows[row] !== actor || versions[row] !== figure.version) {
        mesh.setColorAt(row, figure.top);
        skin.setXYZ(row, figure.skin.r, figure.skin.g, figure.skin.b);
        trousers.setXYZ(row, figure.bottom.r, figure.bottom.g, figure.bottom.b);
        legs.setXYZW(row, figure.legs.r, figure.legs.g, figure.legs.b, figure.sleeves);
        hair.setXYZW(row, figure.hair.r, figure.hair.g, figure.hair.b, figure.hairStyle);
        shape.setXYZW(row, figure.height, figure.width, figure.hips, figure.garment);
        rows[row] = actor;
        versions[row] = figure.version;
        colorsChanged = true;
      }
      for (let side = 0; side < 2; side++) {
        const leg = actorLegs[side].mesh, arm = arms[side];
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
      if (colorsChanged) {
        mesh.instanceColor.needsUpdate = true;
        for (const item of [skin, trousers, legs, hair, shape]) item.needsUpdate = true;
      }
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

/** A far figure for a look's silhouette (people/appearance.js): THREE colours plus the shape numbers the batch reads. */
export function createFigure() {
  return { top: new THREE.Color(), skin: new THREE.Color(), bottom: new THREE.Color(), legs: new THREE.Color(),
    hair: new THREE.Color(), sleeves: 0, hairStyle: 1, garment: 0, height: 1, width: 1, hips: 1, version: 0 };
}
export function setFigure(figure, look) {
  const s = look.silhouette;
  figure.top.set(s.top);
  figure.skin.set(s.skin);
  figure.bottom.set(s.bottom);
  figure.legs.set(s.legs);
  figure.hair.set(s.hair);
  figure.sleeves = s.sleeves ? 1 : 0;
  figure.hairStyle = s.hairStyle;
  figure.garment = s.shorts ? 3 : s.skirt;
  figure.height = s.height;
  figure.width = s.width;
  figure.hips = s.hips;
  figure.version++;
  return figure;
}
