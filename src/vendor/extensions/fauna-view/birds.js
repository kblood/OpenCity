// Instanced city birds: every bird of a species in one draw (a near and a far level, so two draws per species at most).
// The wing beat, the folded wings, the head (peck, head-bob) and the tucked legs are posed in the vertex shader from one
// instanced vec4 per bird, so a flock of sixty costs the same programs and draws as one bird. Reads the birds of
// extensions/fauna flock.js (or anything with the same fields). three.js is passed in (no import), so any r15x+ works.
//
//   const birds = createBirdRenderer({ THREE, parent: scene, capacity: { pigeon: 48, gull: 16 } });
//   birds.update(flocks.birds, camera, { maxDistance: 90, farDistance: 30 });   // every frame, after the camera moved
//
// Shadows: `castShadow` per renderer; a far level never casts. Colour variety per bird: pigeons come in blue-bar, dark
// checker, pale and red morphs (instance colour, stable per bird id), gulls are plain.
import { buildBirdMesh } from './bird-mesh.js';

/** Pigeon plumage morphs (instance colour multipliers) and their shares in a city flock. */
export const PIGEON_MORPHS = Object.freeze([
  { name: 'blue-bar', tint: [1, 1, 1], share: 0.5 },
  { name: 'checker', tint: [0.72, 0.72, 0.78], share: 0.28 },
  { name: 'pale', tint: [1.25, 1.22, 1.18], share: 0.1 },
  { name: 'red', tint: [1.12, 0.86, 0.74], share: 0.07 },
  { name: 'dark', tint: [0.5, 0.5, 0.55], share: 0.05 },
]);

/** The mesh data's colours are sRGB; three's vertex colours are linear (working colour space). */
const toLinear = c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
export function linearColours(srgb) {
  const out = new Float32Array(srgb.length);
  for (let i = 0; i < srgb.length; i++) out[i] = toLinear(srgb[i]);
  return out;
}

const hash = n => { let h = (n * 2654435761) >>> 0; h ^= h >>> 15; h = Math.imul(h, 2246822519) >>> 0; h ^= h >>> 13; return (h >>> 0) / 4294967296; };

export function morphFor(id) {
  let r = hash(id);
  for (const morph of PIGEON_MORPHS) { r -= morph.share; if (r < 0) return morph; }
  return PIGEON_MORPHS[0];
}

const VERTEX_HEAD = /* glsl */`
attribute vec3 aFold;
attribute vec4 aPart;
attribute vec4 aPose;
attribute vec3 aPivot;
vec3 birdRotZ(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z); }
vec3 birdRotX(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }
`;

// aPose: x wing angle (rad, + up), y fold (0 spread .. 1 folded), z head pitch (rad, + down), w head forward (m).
// aPart: x part (0 body, 1 head, 2 wing, 3 leg, 4 tail), y side, z span (the outer wing bends a little more), w leg tuck.
// three's vertex shaders pose the normal (beginnormal .. defaultnormal) before the position (begin_vertex).
const VERTEX_NORMAL = /* glsl */`
  if (aPart.x > 1.5 && aPart.x < 2.5) {
    float birdAngle = aPart.y * aPose.x * (1.0 + 0.35 * aPart.z);
    objectNormal = normalize(mix(birdRotZ(objectNormal, birdAngle), vec3(aPart.y * 0.45, 0.89, 0.0), aPose.y));
  } else if (aPart.x > 0.5 && aPart.x < 1.5) objectNormal = birdRotX(objectNormal, aPose.z);
`;
const VERTEX_POSE = /* glsl */`
  if (aPart.x > 1.5 && aPart.x < 2.5) {
    float birdWing = aPart.y * aPose.x * (1.0 + 0.35 * aPart.z);
    transformed = mix(aPivot + birdRotZ(transformed - aPivot, birdWing), aFold, aPose.y);
  } else if (aPart.x > 0.5 && aPart.x < 1.5) {
    transformed = aPivot + birdRotX(transformed - aPivot, aPose.z) + vec3(0.0, 0.0, aPose.w);
  } else if (aPart.x > 2.5 && aPart.x < 3.5) {
    transformed.y += (1.0 - aPose.y) * aPart.w;
  }
`;

/**
 * createBirdRenderer({ THREE, parent, capacity, castShadow, material })
 *   capacity  { pigeon: n, gull: n } instances per species (each species gets a near and a far mesh of that size)
 *   material  optional base material options for the shared MeshStandardMaterial
 */
export function createBirdRenderer({ THREE, parent, capacity = { pigeon: 48, gull: 16 }, castShadow = false, receiveShadow = false,
  material: materialOptions = {} }) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0, side: THREE.DoubleSide,
    ...materialOptions });
  // one program for every species and level: the pivots ride on the vertices, so no per-mesh uniforms
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
${VERTEX_HEAD}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
${VERTEX_NORMAL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
${VERTEX_POSE}`);
  };
  material.customProgramCacheKey = () => 'fauna-view-bird-1';
  material.name = 'fauna-bird';

  const kinds = Object.keys(capacity).filter(kind => capacity[kind] > 0);
  const sets = new Map();
  const matrix = new THREE.Matrix4(), quaternion = new THREE.Quaternion(), euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const position = new THREE.Vector3(), scale = new THREE.Vector3(), colour = new THREE.Color();
  const sphere = new THREE.Sphere(), frustum = new THREE.Frustum(), viewProjection = new THREE.Matrix4();

  for (const kind of kinds) {
    const levels = ['near', 'far'].map(detail => {
      const data = buildBirdMesh(kind, { detail });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(data.position, 3));
      geometry.setAttribute('aFold', new THREE.BufferAttribute(data.fold, 3));
      geometry.setAttribute('aPart', new THREE.BufferAttribute(data.part, 4));
      geometry.setAttribute('aPivot', new THREE.BufferAttribute(data.pivot, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(linearColours(data.color), 3));
      geometry.computeVertexNormals();
      const pose = new THREE.InstancedBufferAttribute(new Float32Array(capacity[kind] * 4), 4);
      pose.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('aPose', pose);
      const mesh = new THREE.InstancedMesh(geometry, material, capacity[kind]);
      mesh.name = `birds:${kind}:${detail}`;
      mesh.count = 0;
      mesh.frustumCulled = false; // culled per bird below
      mesh.castShadow = castShadow && detail === 'near';
      mesh.receiveShadow = receiveShadow;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, colour.setRGB(1, 1, 1));
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      parent.add(mesh);
      return { mesh, pose, data };
    });
    sets.set(kind, { levels, radius: buildBirdMesh(kind, { detail: 'far' }).span * 0.6 });
  }
  // the shadow pass draws with the depth material, which needs the same pose
  const depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  depthMaterial.onBeforeCompile = material.onBeforeCompile;
  depthMaterial.customProgramCacheKey = () => 'fauna-view-bird-depth-1';
  const distanceMaterial = new THREE.MeshDistanceMaterial({ side: THREE.DoubleSide });
  distanceMaterial.onBeforeCompile = material.onBeforeCompile;
  distanceMaterial.customProgramCacheKey = () => 'fauna-view-bird-distance-1';
  for (const { levels } of sets.values()) for (const { mesh } of levels) { mesh.customDepthMaterial = depthMaterial; mesh.customDistanceMaterial = distanceMaterial; }

  let drawn = { near: 0, far: 0, culled: 0 };

  /**
   * Writes this frame's instances. birds: iterable of { id, species, x, y, z, yaw, pitch, bank, wing, fold, head,
   * headFwd, scale }. options: maxDistance (m, beyond it a bird is not drawn), farDistance (m, the far level from here).
   */
  function update(birds, camera, { maxDistance = 90, farDistance = 30, cull = true } = {}) {
    if (cull) {
      camera.updateMatrixWorld();
      viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(viewProjection);
    }
    const counts = new Map(kinds.map(kind => [kind, [0, 0]]));
    const cam = camera.position;
    drawn = { near: 0, far: 0, culled: 0 };
    for (const b of birds) {
      const set = sets.get(b.species);
      if (!set) continue;
      const d = Math.hypot(b.x - cam.x, b.y - cam.y, b.z - cam.z);
      if (d > maxDistance) { drawn.culled++; continue; }
      if (cull) {
        sphere.center.set(b.x, b.y + 0.15, b.z);
        sphere.radius = set.radius * (b.scale ?? 1);
        if (!frustum.intersectsSphere(sphere)) { drawn.culled++; continue; }
      }
      const level = d < farDistance ? 0 : 1;
      const c = counts.get(b.species);
      const i = c[level];
      const { mesh, pose } = set.levels[level];
      if (i >= mesh.instanceMatrix.count) continue;
      c[level]++;
      drawn[level ? 'far' : 'near']++;
      euler.set(b.pitch ?? 0, b.yaw ?? 0, -(b.bank ?? 0));
      quaternion.setFromEuler(euler);
      position.set(b.x, b.y, b.z);
      const s = b.scale ?? 1;
      scale.set(s, s, s);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(i, matrix);
      pose.array[i * 4] = b.wing ?? 0;
      pose.array[i * 4 + 1] = b.fold ?? 1;
      pose.array[i * 4 + 2] = b.head ?? 0;
      pose.array[i * 4 + 3] = b.headFwd ?? 0;
      if (b.species === 'pigeon') { const t = morphFor(b.id).tint; colour.setRGB(t[0], t[1], t[2]); }
      else colour.setRGB(1, 1, 1);
      mesh.setColorAt(i, colour);
    }
    for (const [kind, c] of counts) {
      sets.get(kind).levels.forEach(({ mesh, pose }, level) => {
        mesh.count = c[level];
        mesh.visible = c[level] > 0;
        if (c[level]) { mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true; pose.needsUpdate = true; }
      });
    }
    return drawn;
  }

  return {
    update,
    get drawn() { return drawn; },
    get meshes() { return [...sets.values()].flatMap(set => set.levels.map(level => level.mesh)); },
    /** Triangles per bird and level, for budgets. */
    get triangles() { return Object.fromEntries([...sets].map(([kind, set]) => [kind, set.levels.map(level => level.data.triangles)])); },
    setShadows(on) { for (const set of sets.values()) set.levels[0].mesh.castShadow = Boolean(on); },
    dispose() {
      for (const set of sets.values()) for (const { mesh } of set.levels) { mesh.removeFromParent(); mesh.geometry.dispose(); mesh.dispose?.(); }
      material.dispose(); depthMaterial.dispose(); distanceMaterial.dispose();
      sets.clear();
    },
  };
}
