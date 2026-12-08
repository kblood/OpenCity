// Yaw-ring impostors for animated people: each look is photographed from `yaws` directions around it at `phases` points of
// its walk cycle (or once, seated or standing still), into one slot of a shared atlas. Far away a person is one card that
// turns about +Y toward the camera, shows the two nearest views blended, steps through the walk frames, and is lit by the
// scene from the baked normals. Slots are recycled least-recently-used, so the atlas holds the looks on screen, not every
// look in the game. With `hold`, a look drawn in the last `hold` frames (see tick()) is never evicted: when every slot is
// that recent, a bake is refused instead, so more people than slots cannot thrash the atlas (each eviction re-baked next frame). Built on the capture of capture.js (three.ez octahedral-impostor's atlas capture, MIT).
import * as THREE from 'three';
import { atlasBytes, createAtlasTarget, DITHER_GLSL, IMPOSTOR_PART_GLSL, renderTiles, withCaptureMaterials } from './capture.js';

/**
 * @param options.slots looks held at once; options.yaws views around a person; options.phases walk frames
 * @param options.tile [width, height] pixels of one view; options.frame [width, height, bottom] metres the view covers
 * @param options.hold frames a drawn look is protected from eviction (null: plain LRU, any slot may be taken)
 */
export function createYawRingAtlas(renderer, { slots = 24, yaws = 8, phases = 6, tile = [28, 56], frame = [1.1, 2.2, -0.05],
  name = 'people', hold = null } = {}) {
  const [tileW, tileH] = tile, [frameW, frameH, bottom] = frame;
  const slotW = yaws * tileW, slotH = phases * tileH;
  const perRow = Math.max(1, Math.ceil(Math.sqrt(slots * slotH / slotW)));
  const rows = Math.ceil(slots / perRow);
  const width = perRow * slotW, height = rows * slotH;
  const target = createAtlasTarget(width, height, `${name} yaw-ring`);
  const camera = new THREE.OrthographicCamera(-frameW / 2, frameW / 2, frameH, 0, 0.01, 20);
  const keys = new Array(slots).fill(null), used = new Float64Array(slots), usedFrame = new Float64Array(slots).fill(-Infinity);
  const byKey = new Map();
  let clock = 0, frameNo = 0, ringCams = null;
  // The slot a new look would take: a free one, else the least recently used one not drawn in the last `hold` frames; -1.
  const freeSlot = () => {
    let slot = keys.indexOf(null);
    if (slot >= 0) return slot;
    let best = -1;
    for (let i = 0; i < slots; i++) {
      if (hold !== null && usedFrame[i] > frameNo - hold) continue;
      if (best < 0 || used[i] < used[best]) best = i;
    }
    return best;
  };
  const atlas = {
    name, target, albedo: target.textures[0], normal: target.textures[1], slots, yaws, phases, tile, frame, perRow, rows,
    width, height, bytes: atlasBytes(width, height), bakes: 0,
    /** The slot holding look `key`, or -1. Marks it used now. */
    slotOf(key) {
      const slot = byKey.get(key);
      if (slot === undefined) return -1;
      used[slot] = ++clock;
      usedFrame[slot] = frameNo;
      return slot;
    },
    has: key => byKey.has(key),
    /** Next frame (for `hold`). */
    tick() { frameNo++; },
    /** Whether `key` is held or could be baked now without evicting a look drawn recently. */
    canBake: key => byKey.has(key) || freeSlot() >= 0,
    /**
     * Photographs `root` (a person, standing at its own origin facing +Z) into the slot for `key`, evicting the least
     * recently used look. `poseAt(phase)` poses it for walk frame `phase` (0..phases-1) before each row is captured.
     * Returns the slot, or -1 (nothing drawn) when every slot holds a look drawn in the last `hold` frames.
     */
    bake(key, root, poseAt = () => {}, { classify, frameMatrix } = {}) {
      let slot = byKey.get(key);
      if (slot === undefined) {
        slot = freeSlot();
        if (slot < 0) return -1;
        if (keys[slot] !== null) byKey.delete(keys[slot]);
        keys[slot] = key;
        byKey.set(key, slot);
      }
      used[slot] = ++clock;
      usedFrame[slot] = frameNo;
      const x0 = (slot % perRow) * slotW, y0 = Math.floor(slot / perRow) * slotH;
      const parent = root.parent;
      const saved = { position: root.position.clone(), quaternion: root.quaternion.clone() };
      parent?.remove(root);
      root.position.set(0, 0, 0);
      root.quaternion.identity();
      const visible = root.visible;
      root.visible = true;
      try {
        // One capture pass for every phase and yaw (one material swap, one mipmap rebuild); each phase is posed just
        // before its first tile is drawn.
        const cams = ringCams ??= Array.from({ length: yaws }, (_, yaw) => {
          const angle = yaw / yaws * Math.PI * 2;
          const cam = camera.clone();
          cam.top = bottom + frameH;
          cam.bottom = bottom;
          cam.updateProjectionMatrix();
          cam.position.set(Math.sin(angle) * 10, 0, Math.cos(angle) * 10);
          cam.lookAt(0, 0, 0);
          cam.updateMatrixWorld(true);
          return cam;
        });
        const pose = phase => () => { poseAt(phase); root.updateMatrixWorld(true); };
        pose(0)();
        withCaptureMaterials(root, { classify, frameMatrix: frameMatrix ?? new THREE.Matrix4() }, () =>
          renderTiles(renderer, target, render => {
            for (let phase = 0; phase < phases; phase++) {
              for (let yaw = 0; yaw < yaws; yaw++) {
                render(root, cams[yaw], x0 + yaw * tileW, y0 + phase * tileH, tileW, tileH, yaw === 0 && phase > 0 ? pose(phase) : undefined);
              }
            }
          }));
      } finally {
        root.visible = visible;
        root.position.copy(saved.position);
        root.quaternion.copy(saved.quaternion);
        parent?.add(root);
        root.updateMatrixWorld(true);
      }
      atlas.bakes++;
      return slot;
    },
    forget(key) {
      const slot = byKey.get(key);
      if (slot === undefined) return;
      byKey.delete(key);
      keys[slot] = null;
      used[slot] = 0;
      usedFrame[slot] = -Infinity;
    },
    dispose() { target.dispose(); byKey.clear(); },
  };
  return atlas;
}

const vertexPars = /* glsl */`
uniform vec4 impostorRing;   // yaws, phases, slots per row, rows
uniform vec3 impostorFrame;  // width, height, bottom (metres)
attribute vec4 impostorPose; // slot, phase 0..1, fade, unused
flat varying vec4 vImpTiles; // tile A (x, y), tile B (x, y) in tile units
varying vec2 vImpUV;
flat varying float vImpBlend;
flat varying float vImpFade;
flat varying mat3 vImpToView;
`;

const vertexMain = /* glsl */`
mat4 impWorld = modelMatrix * instanceMatrix;
vec3 impOrigin = impWorld[3].xyz;
vec3 impToCam = cameraPosition - impOrigin;
vec2 impFlat = normalize(impToCam.xz + vec2(1e-5, 0.0));
vec3 impRight = vec3(impFlat.y, 0.0, -impFlat.x);
vec3 impWorldPos = impOrigin + impRight * position.x * impostorFrame.x + vec3(0.0, impostorFrame.z + (position.y + 0.5) * impostorFrame.y, 0.0);
// The camera's direction in the person's own frame picks the views: view k was taken from angle k / yaws * 2 pi about +Y.
vec3 impLocal = inverse(mat3(impWorld)) * impToCam;
float impAngle = atan(impLocal.x, impLocal.z);
float impStep = mod(impAngle / 6.28318530718 * impostorRing.x + impostorRing.x, impostorRing.x);
float impYawA = floor(impStep);
vImpBlend = impStep - impYawA;
float impYawB = mod(impYawA + 1.0, impostorRing.x);
float impPhase = mod(floor(impostorPose.y * impostorRing.y + 0.5), impostorRing.y);
vec2 impSlot = vec2(mod(impostorPose.x, impostorRing.z), floor(impostorPose.x / impostorRing.z));
vec2 impBase = impSlot * vec2(impostorRing.x, impostorRing.y);
vImpTiles = vec4(impBase + vec2(impYawA, impPhase), impBase + vec2(impYawB, impPhase));
vImpUV = position.xy + 0.5;
vImpFade = impostorPose.z;
vImpToView = mat3(viewMatrix) * mat3(impWorld);
vec4 mvPosition = viewMatrix * vec4(impWorldPos, 1.0);
gl_Position = projectionMatrix * mvPosition;
`;

const fragmentPars = /* glsl */`
uniform sampler2D impostorAlbedo;
uniform sampler2D impostorNormal;
uniform vec4 impostorRing;
uniform float impostorAlphaClamp;
flat varying vec4 vImpTiles;
varying vec2 vImpUV;
flat varying float vImpBlend;
flat varying float vImpFade;
flat varying mat3 vImpToView;
${DITHER_GLSL}
${IMPOSTOR_PART_GLSL}
`;

const fragmentMap = /* glsl */`
vec2 impTiles = vec2(impostorRing.x * impostorRing.z, impostorRing.y * impostorRing.w);
vec2 impUV = clamp(vImpUV, vec2(0.002), vec2(0.998));
vec2 impA = (vImpTiles.xy + impUV) / impTiles;
vec2 impB = (vImpTiles.zw + impUV) / impTiles;
vec4 impColor = mix(texture(impostorAlbedo, impA), texture(impostorAlbedo, impB), vImpBlend);
if (impColor.a <= impostorAlphaClamp || impostorDither(gl_FragCoord.xy) >= vImpFade) discard;
impColor.rgb /= impColor.a;
vec3 impObjectNormal = mix(texture(impostorNormal, impA).xyz, texture(impostorNormal, impB).xyz, vImpBlend) * 2.0 - 1.0;
diffuseColor.rgb *= impColor.rgb;
// The garment's own roughness, kept off the glossy end (skin and cloth are never mirror-like at this size).
float impRough = max(impostorPart(texture(impostorNormal, impA).a).y, 0.55);
`;

const fragmentNormal = /* glsl */`
float faceDirection = 1.0;
vec3 normal = normalize(vImpToView * impObjectNormal);
vec3 nonPerturbedNormal = normal;
`;

export function createYawRingMaterial(atlas, { roughness = 0.82, metalness = 0, alphaClamp = 0.4 } = {}) {
  const material = new THREE.MeshStandardMaterial({ roughness, metalness, side: THREE.DoubleSide });
  material.name = `${atlas.name} yaw-ring impostor`;
  const uniforms = {
    impostorRing: { value: new THREE.Vector4(atlas.yaws, atlas.phases, atlas.perRow, atlas.rows) },
    impostorFrame: { value: new THREE.Vector3(atlas.frame[0], atlas.frame[1], atlas.frame[2]) },
    impostorAlphaClamp: { value: alphaClamp }, impostorAlbedo: { value: atlas.albedo }, impostorNormal: { value: atlas.normal },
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
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = impRough;');
  };
  material.customProgramCacheKey = () => 'gs-yaw-ring-impostor-2';
  return material;
}

/**
 * Instanced yaw-ring impostors over one atlas, addressed by id: `set(id, x, y, z, yaw, slot, phase, fade)` (the person's
 * feet at x, y, z facing yaw about +Y; phase 0..1 of the walk cycle; fade 0..1 dithered), `remove(id)`.
 */
export function createYawRingImpostors({ scene, atlas, capacity = 64, name = `${atlas.name} impostors`, material: options } = {}) {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const pose = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  pose.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('impostorPose', pose);
  const material = createYawRingMaterial(atlas, options);
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = name;
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.matrixAutoUpdate = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene?.add(mesh);
  const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), place = new THREE.Vector3(), unit = new THREE.Vector3(1, 1, 1);
  let count = 0;
  return {
    mesh, atlas,
    /** Starts a frame: instances are written in order with `add`, then `finish()` uploads them. */
    begin() { count = 0; },
    add(x, y, z, yaw, slot, phase = 0, fade = 1) {
      if (count >= capacity || slot < 0) return false;
      mesh.setMatrixAt(count, matrix.compose(place.set(x, y, z), turn.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw), unit));
      pose.setXYZW(count, slot, phase, fade, 0);
      count++;
      return true;
    },
    finish() {
      mesh.count = count;
      if (count) { mesh.instanceMatrix.needsUpdate = true; pose.needsUpdate = true; }
      return count;
    },
    get count() { return count; },
    get capacity() { return capacity; },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
      mesh.dispose();
    },
  };
}
