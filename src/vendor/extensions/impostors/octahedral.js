// Octahedral impostors: a model photographed from a hemisphere of directions into one atlas, drawn far away as one camera-
// facing card per instance that blends the three nearest views and is lit by the scene from the baked normals. Ported from
// three.ez octahedral-impostor (MIT, Copyright (c) 2025 Andrea Gargaro; see LICENSE-NOTES.md): the hemi-octahedral grid,
// the sprite selection and the plane projection are theirs. Added here: instancing with yaw, per-instance paint tint (the
// TINT part class), lamp glow (the LAMP class), a dithered cross-fade, lighting with normals in the model's frame, and a fix
// for the straight-down view.
import * as THREE from 'three';
import { atlasBytes, createAtlasTarget, DITHER_GLSL, IMPOSTOR_PART_GLSL, renderTiles, TINT_BASE, withCaptureMaterials } from './capture.js';

/** Hemi-octahedral grid cell (0..1, 0..1) to a direction (y >= 0). */
export function hemiOctaGridToDir(u, v, target = new THREE.Vector3()) {
  target.set(u - v, 0, -1 + u + v);
  target.y = 1 - Math.abs(target.x) - Math.abs(target.z);
  return target.normalize();
}

const UP = new THREE.Vector3(0, 1, 0), SIDE = new THREE.Vector3(-1, 0, 0);

/**
 * Bakes an octahedral impostor of `target` (an Object3D, posed as it should look; it is rendered in its own frame, so
 * place it at the origin unrotated or pass a detached clone). `classify(material, mesh)` returns a PART class.
 * @returns {{ albedo, normal, target, center: THREE.Vector3, radius, sprites, size, bytes, dispose() }}
 */
export function bakeOctahedral(renderer, target, { sprites = 12, spriteSize = 64, classify, name = target.name } = {}) {
  const parent = target.parent;
  parent?.remove(target);
  const saved = { position: target.position.clone(), quaternion: target.quaternion.clone(), scale: target.scale.clone() };
  target.position.set(0, 0, 0);
  target.quaternion.identity();
  target.scale.set(1, 1, 1);
  target.updateMatrixWorld(true);
  const box = new THREE.Box3();
  target.traverseVisible(object => { if (object.isMesh) box.expandByObject(object, true); });
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const size = sprites * spriteSize;
  const atlas = createAtlasTarget(size, size, `${name} impostor`, { mask: true });
  const camera = new THREE.OrthographicCamera(-sphere.radius, sphere.radius, sphere.radius, -sphere.radius, 0.001, sphere.radius * 2 + 0.001);
  const dir = new THREE.Vector3();
  try {
    withCaptureMaterials(target, { classify, frameMatrix: new THREE.Matrix4() }, () => renderTiles(renderer, atlas, render => {
      for (let row = 0; row < sprites; row++) {
        for (let col = 0; col < sprites; col++) {
          hemiOctaGridToDir(col / (sprites - 1), row / (sprites - 1), dir);
          const cam = camera.clone();
          // The run-time plane basis uses (-1, 0, 0) as "up" for a view from straight above; the camera must match it.
          cam.up.copy(dir.y > 0.999 ? SIDE : UP);
          cam.position.copy(dir).multiplyScalar(sphere.radius).add(sphere.center);
          cam.lookAt(sphere.center);
          cam.updateMatrixWorld(true);
          render(target, cam, col * spriteSize, row * spriteSize, spriteSize, spriteSize);
        }
      }
    }));
  } finally {
    target.position.copy(saved.position);
    target.quaternion.copy(saved.quaternion);
    target.scale.copy(saved.scale);
    target.updateMatrixWorld(true);
    parent?.add(target);
  }
  return {
    name, target: atlas, albedo: atlas.textures[0], normal: atlas.textures[1], mask: atlas.textures[2], center: sphere.center.clone(),
    radius: sphere.radius, sprites, size, bytes: atlasBytes(size, size, true),
    dispose() { atlas.dispose(); },
  };
}

const vertexPars = /* glsl */`
uniform mat4 impostorTransform;
uniform float impostorSprites;
attribute vec3 impostorTint;
attribute vec2 impostorParams;
flat varying vec4 vImpWeights;
flat varying vec2 vImpSprite1;
flat varying vec2 vImpSprite2;
flat varying vec2 vImpSprite3;
varying vec2 vImpUV1;
varying vec2 vImpUV2;
varying vec2 vImpUV3;
flat varying mat3 vImpToView;
flat varying vec3 vImpTint;
flat varying vec2 vImpParams;
vec2 impEncode(vec3 d) {
  vec3 o = d / dot(d, sign(d));
  return vec2(1.0 + o.x + o.z, 1.0 + o.z - o.x) * 0.5;
}
vec3 impDecode(vec2 cell, vec2 last) {
  vec2 g = cell / last;
  vec3 p = vec3(g.x - g.y, 0.0, -1.0 + g.x + g.y);
  p.y = 1.0 - abs(p.x) - abs(p.z);
  return normalize(p);
}
void impBasis(vec3 n, out vec3 t, out vec3 b) {
  vec3 up = n.y > 0.999 ? vec3(-1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  t = normalize(cross(up, n));
  b = cross(n, t);
}
vec2 impPlaneUV(vec3 n, vec3 cam, vec3 ray) {
  vec3 t, b;
  impBasis(n, t, b);
  float hit = -dot(cam, n) / dot(ray, n);
  vec3 p = cam + ray * hit;
  return vec2(dot(t, p), dot(b, p)) + 0.5;
}`;

const vertexMain = /* glsl */`
vec2 impLast = vec2(impostorSprites - 1.0);
mat4 impInstance = instanceMatrix * impostorTransform;
vec3 impCam = (inverse(modelMatrix * impInstance) * vec4(cameraPosition, 1.0)).xyz;
vec3 impDir = normalize(impCam);
// Below the model's centre the upper hemisphere's rim views are the nearest there are.
vec3 impGridDir = normalize(vec3(impDir.x, max(impDir.y, 0.0), impDir.z) + vec3(0.0, 1e-4, 0.0));
vec3 impT, impB;
impBasis(impDir, impT, impB);
vec3 impPlane = impT * position.x + impB * position.y;
vec3 impRay = normalize(impPlane - impCam);
vec2 impGrid = impEncode(impGridDir) * impLast;
vec2 impFloor = min(floor(impGrid), impLast);
vec2 impFract = fract(impGrid);
vImpWeights = vec4(min(1.0 - impFract.x, 1.0 - impFract.y), abs(impFract.x - impFract.y), min(impFract.x, impFract.y),
  ceil(impFract.x - impFract.y));
vImpSprite1 = impFloor;
vImpSprite2 = min(impFloor + mix(vec2(0.0, 1.0), vec2(1.0, 0.0), vImpWeights.w), impLast);
vImpSprite3 = min(impFloor + vec2(1.0), impLast);
vImpUV1 = impPlaneUV(impDecode(vImpSprite1, impLast), impCam, impRay);
vImpUV2 = impPlaneUV(impDecode(vImpSprite2, impLast), impCam, impRay);
vImpUV3 = impPlaneUV(impDecode(vImpSprite3, impLast), impCam, impRay);
vImpToView = mat3(viewMatrix) * mat3(modelMatrix) * mat3(instanceMatrix);
vImpTint = impostorTint;
vImpParams = impostorParams;
vec4 mvPosition = modelViewMatrix * (impInstance * vec4(impPlane, 1.0));
gl_Position = projectionMatrix * mvPosition;
`;

const fragmentPars = /* glsl */`
uniform sampler2D impostorAlbedo;
uniform sampler2D impostorNormal;
uniform sampler2D impostorMask;
uniform float impostorSprites;
uniform float impostorAlphaClamp;
flat varying vec4 vImpWeights;
flat varying vec2 vImpSprite1;
flat varying vec2 vImpSprite2;
flat varying vec2 vImpSprite3;
varying vec2 vImpUV1;
varying vec2 vImpUV2;
varying vec2 vImpUV3;
flat varying mat3 vImpToView;
flat varying vec3 vImpTint;
flat varying vec2 vImpParams;
${DITHER_GLSL}
${IMPOSTOR_PART_GLSL}
vec2 impSpriteUV(vec2 uv, vec2 sprite) { return (sprite + clamp(uv, 0.0, 1.0)) / impostorSprites; }
`;

const fragmentMap = /* glsl */`
vec2 impA = impSpriteUV(vImpUV1, vImpSprite1);
vec2 impB = impSpriteUV(vImpUV2, vImpSprite2);
vec2 impC = impSpriteUV(vImpUV3, vImpSprite3);
// Paint is tinted through the filterable mask: albedo and mask are both coverage-weighted and mip-filtered alike, so the paint
// share of any blended texel (a far mip, the silhouette, a paint edge against glass) takes exactly its share of the tint. The
// nearest-sampled part class could only tint a texel all or nothing, which left far cars grey-speckled and their outline pale.
vec4 impN1 = texture(impostorNormal, impA), impN2 = texture(impostorNormal, impB), impN3 = texture(impostorNormal, impC);
vec2 impP1 = impostorPart(impN1.a), impP2 = impostorPart(impN2.a), impP3 = impostorPart(impN3.a);
vec4 impS1 = texture(impostorAlbedo, impA), impS2 = texture(impostorAlbedo, impB), impS3 = texture(impostorAlbedo, impC);
vec4 impM1 = texture(impostorMask, impA), impM2 = texture(impostorMask, impB), impM3 = texture(impostorMask, impC);
vec3 impTintGain = vImpTint * ${(1 / TINT_BASE).toFixed(4)} - 1.0;
vec4 impColor = impS1 * vImpWeights.x + impS2 * vImpWeights.y + impS3 * vImpWeights.z;
vec2 impMask = impM1.rg * vImpWeights.x + impM2.rg * vImpWeights.y + impM3.rg * vImpWeights.z;
if (impColor.a <= impostorAlphaClamp || impostorDither(gl_FragCoord.xy) >= vImpParams.x) discard;
impColor.rgb = max(impColor.rgb + impMask.r * impTintGain, 0.0) / impColor.a;
// Normal, roughness and lamp from the views that see the model there (the empty background holds no normal).
vec3 impHit = vImpWeights.xyz * vec3(step(0.01, dot(impN1.xyz, impN1.xyz)), step(0.01, dot(impN2.xyz, impN2.xyz)),
  step(0.01, dot(impN3.xyz, impN3.xyz)));
float impSeen = impHit.x + impHit.y + impHit.z;
impHit /= max(impSeen, 1e-4);
vec3 impObjectNormal = (impN1.xyz * 2.0 - 1.0) * impHit.x + (impN2.xyz * 2.0 - 1.0) * impHit.y + (impN3.xyz * 2.0 - 1.0) * impHit.z;
// A silhouette texel the filtered albedo covers but no nearest normal texel does has no normal or roughness of its own: it is
// lit facing the camera at a mid roughness (it was a NaN normal and a mirror finish, a bright rim round the impostor).
vec2 impPart = vec2(0.0, impSeen > 1e-4 ? dot(vec3(impP1.y, impP2.y, impP3.y), impHit) : 0.6);
diffuseColor.rgb *= impColor.rgb;
float impLamp = impMask.g / impColor.a * vImpParams.y;
`;

const fragmentNormal = /* glsl */`
float faceDirection = 1.0;
vec3 impViewNormal = vImpToView * impObjectNormal;
vec3 normal = dot(impViewNormal, impViewNormal) > 1e-6 ? normalize(impViewNormal) : vec3(0.0, 0.0, 1.0);
vec3 nonPerturbedNormal = normal;
`;

/** The lit, instanced material of an octahedral bake (MeshStandardMaterial with the impostor stages). */
export function createOctahedralMaterial(bake, { roughness = 0.58, metalness = 0, alphaClamp = 0.35, envMapIntensity = 1 } = {}) {
  const material = new THREE.MeshStandardMaterial({ roughness, metalness, envMapIntensity, side: THREE.DoubleSide });
  material.name = `${bake.name} impostor`;
  const transform = new THREE.Matrix4().makeScale(bake.radius * 2, bake.radius * 2, bake.radius * 2).setPosition(bake.center);
  const uniforms = {
    impostorTransform: { value: transform }, impostorSprites: { value: bake.sprites }, impostorAlphaClamp: { value: alphaClamp },
    impostorAlbedo: { value: bake.albedo }, impostorNormal: { value: bake.normal }, impostorMask: { value: bake.mask },
  };
  material.userData.impostorUniforms = uniforms;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${vertexPars}`)
      .replace('#include <project_vertex>', vertexMain);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${fragmentPars}`)
      .replace('#include <map_fragment>', fragmentMap)
      .replace('#include <normal_fragment_begin>', fragmentNormal)
      .replace('#include <normal_fragment_maps>', '')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = impPart.y;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * impLamp;');
  };
  material.customProgramCacheKey = () => 'gs-octahedral-impostor-5';
  return material;
}

/**
 * Instanced impostors of one bake, addressed by id: `set(id, x, y, z, yaw, tint, fade, lamp)` places one (its model
 * origin at x, y, z, turned by yaw about +Y), `remove(id)`. `tint` colours the TINT part (a THREE.Color or a CSS colour),
 * `fade` 0..1 is the dithered cross-fade, `lamp` the LAMP parts' glow.
 */
export function createOctahedralImpostors({ scene, bake, capacity = 128, name = `${bake.name} impostors`, material: options } = {}) {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const tint = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  const params = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
  tint.setUsage(THREE.DynamicDrawUsage);
  params.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('impostorTint', tint);
  geometry.setAttribute('impostorParams', params);
  const material = createOctahedralMaterial(bake, options);
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = name;
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.matrixAutoUpdate = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene?.add(mesh);
  const ids = [], slots = new Map();
  const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), place = new THREE.Vector3(), unit = new THREE.Vector3(1, 1, 1);
  const color = new THREE.Color();
  const dirty = () => { mesh.instanceMatrix.needsUpdate = true; tint.needsUpdate = true; params.needsUpdate = true; };
  function remove(id) {
    const index = slots.get(id);
    if (index === undefined) return false;
    const last = ids.length - 1;
    if (index !== last) {
      mesh.getMatrixAt(last, matrix);
      mesh.setMatrixAt(index, matrix);
      tint.copyAt(index, tint, last);
      params.copyAt(index, params, last);
      ids[index] = ids[last];
      slots.set(ids[index], index);
    }
    ids.pop();
    slots.delete(id);
    mesh.count = ids.length;
    dirty();
    return true;
  }
  return {
    mesh, bake,
    set(id, x, y, z, yaw, paint = '#ffffff', fade = 1, lamp = 0) {
      let index = slots.get(id);
      if (index === undefined) {
        if (ids.length >= capacity) return false;
        index = ids.push(id) - 1;
        slots.set(id, index);
        mesh.count = ids.length;
      }
      mesh.setMatrixAt(index, matrix.compose(place.set(x, y, z), turn.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw), unit));
      color.set(paint);
      tint.setXYZ(index, color.r, color.g, color.b);
      params.setXY(index, fade, lamp);
      dirty();
      return true;
    },
    fade(id, fade, lamp) {
      const index = slots.get(id);
      if (index === undefined) return false;
      params.setXY(index, fade, lamp ?? params.getY(index));
      params.needsUpdate = true;
      return true;
    },
    remove,
    has: id => slots.has(id),
    get count() { return ids.length; },
    get capacity() { return capacity; },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
      mesh.dispose();
      ids.length = 0;
      slots.clear();
    },
  };
}
