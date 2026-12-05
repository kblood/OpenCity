// Car scratches on the GPU: a pooled object-space mask per scratched car and one shared shader variant that samples it. No mesh UVs
// are used: the fragment's model-frame position is box-projected onto five face tiles (scratch-model.js). Nothing is allocated for
// a car until its first scratch; the mask pool is capped per quality tier and evicts the least recently drawn car's mask (that car's
// strokes stay in its list and repaint when it is drawn again).
import { classifyMesh } from './crumple.js';
import { MASK_NEUTRAL, clearMask, paintAll, paintStroke } from './scratch-paint.js';
import { boundsOf, pushStrokes, sanitizeStrokes, scratchLayout, scratchTier, tileUniforms } from './scratch-model.js';

const PROGRAM_KEY = 'oc-scratch-v2';
const UPLOAD_INTERVAL_MS = 90;     // a growing scrape re-uploads its mask at most this often
const EVICT_RETRY_MS = 2500;       // an evicted car that is still drawn waits this long before it takes a mask back

// ---- mask pool ------------------------------------------------------------------------------------------------------------------
// Masks are handed out to owners (a skin each) and taken back from the least recently touched owner once the cap is reached.
export function createMaskPool({ make, capacity = 8, clear = mask => mask.data.fill(0) } = {}) {
  const free = new Map(); // size -> masks
  const live = new Map(); // owner -> { mask, stamp }
  let stamp = 0, created = 0, evictions = 0;
  const pool = {
    acquire(owner, size, cap = capacity) {
      const held = live.get(owner);
      if (held && held.mask.size === size) { held.stamp = ++stamp; return held.mask; }
      if (held) pool.release(owner);
      while (live.size >= cap) {
        let oldest, age = Infinity;
        for (const [candidate, entry] of live) if (entry.stamp < age) { age = entry.stamp; oldest = candidate; }
        if (!oldest) break;
        evictions++;
        pool.release(oldest);
        oldest.evicted?.();
      }
      const list = free.get(size);
      let mask = list?.pop();
      if (!mask) { mask = make(size); created++; }
      live.set(owner, { mask, stamp: ++stamp });
      return mask;
    },
    touch(owner) {
      const held = live.get(owner);
      if (held) held.stamp = ++stamp;
    },
    release(owner) {
      const held = live.get(owner);
      if (!held) return;
      live.delete(owner);
      clear(held.mask);
      if (!free.has(held.mask.size)) free.set(held.mask.size, []);
      free.get(held.mask.size).push(held.mask);
    },
    has: owner => live.has(owner),
    get live() { return live.size; },
    get idle() { let count = 0; for (const list of free.values()) count += list.length; return count; },
    get created() { return created; },
    get evictions() { return evictions; },
    dispose(destroy) {
      for (const owner of [...live.keys()]) pool.release(owner);
      for (const list of free.values()) for (const mask of list) destroy?.(mask);
      free.clear();
    },
  };
  return pool;
}

// ---- shader ---------------------------------------------------------------------------------------------------------------------
// The mask is a coarse field (scratch-paint.js): R scuff, G gouge, BA the direction and its coherence. The lines themselves are drawn
// here, from the fragment's model-frame position on its dominant box face: families of thin parallel lines along the field's direction
// (one hash per line cell and per segment along it), anti-aliased with screen derivatives and faded to their mean once a pixel spans
// several lines, so they hold still and do not shimmer as the camera moves. The direction is snapped to 15 degree bins and the two
// nearest bins are blended, so each family is straight (a spatially varying direction would shear the line cells apart).
const VERTEX_DECLARE = `
  uniform mat4 uScratchInv;
  varying vec3 vScratchP;
  varying vec3 vScratchN;`;
const VERTEX_BODY = `
  vScratchP = (uScratchInv * (modelMatrix * vec4(transformed, 1.0))).xyz;
  vScratchN = (uScratchInv * (modelMatrix * vec4(objectNormal, 0.0))).xyz;`;
const FRAGMENT_DECLARE = `
  uniform sampler2D uScratchMap;
  uniform vec4 uScratchTiles[5];
  uniform vec3 uScratchMin;
  uniform vec3 uScratchInvSize;
  uniform mat4 uScratchModel;
  uniform float uScratchMode;
  uniform float uScratchDetail;
  varying vec3 vScratchP;
  varying vec3 vScratchN;
  float ocCoat, ocPrimer, ocMetal, ocDark, ocHaze;
  vec2 ocTilt;
  vec3 ocAxisU, ocAxisV;
  uvec3 ocHash(uvec3 v) {
    v = v * 1664525u + 1013904223u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    v ^= v >> 16u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    return v;
  }
  float ocUnit(uint h) { return float(h >> 8u) * (1.0 / 16777216.0); }
  // One family of parallel lines along dir: spacing between line cells, segLen the mean length of a line's unbroken runs, presence
  // the share of cells that hold a line, width the line width as a share of the spacing. Returns the pixel's coverage; depth is the
  // line's random depth, across its signed position across the line (-1..1), halo a wider band round it, crisp 1 while lines resolve.
  float ocLines(vec2 p, vec2 dir, vec2 dpx, vec2 dpy, float spacing, float segLen, float presence, float width, uint salt,
      out float depth, out float across, out float halo, out float crisp) {
    vec2 perp = vec2(-dir.y, dir.x);
    float t = dot(p, perp), s = dot(p, dir);
    float fw = abs(dot(dpx, perp)) + abs(dot(dpy, perp)) + 1e-6;
    float cell = floor(t / spacing);
    uint c = uint(int(cell));
    uvec3 a = ocHash(uvec3(c, salt, 17u));
    uvec3 b = ocHash(uvec3(c, salt, 29u));
    depth = ocUnit(b.x);
    float len = segLen * (0.45 + ocUnit(b.y) * 1.1);
    float runs = (s + ocUnit(b.z) * len) / len;
    float run = floor(runs);
    uvec3 e = ocHash(uvec3(uint(int(run)), c, salt + 101u));
    float u = runs - run, start = ocUnit(e.x) * 0.3, stop = 1.0 - ocUnit(e.y) * 0.3;
    float on = smoothstep(start, start + 0.06, u) * smoothstep(stop, stop - 0.06, u) * step(ocUnit(e.z), 0.82);
    float w = spacing * width * (0.35 + 0.65 * ocUnit(a.z));
    float dist = t - cell * spacing - mix(w, spacing - w, ocUnit(a.y));
    across = clamp(dist / (w * 0.5), -1.0, 1.0);
    float live = step(ocUnit(a.x), presence) * on;
    float line = clamp((w * 0.5 + fw * 0.5 - abs(dist)) / fw, 0.0, 1.0) * min(1.0, w / fw) * live;
    float wide = clamp((w * 1.7 + fw * 0.5 - abs(dist)) / fw, 0.0, 1.0) * min(1.0, w * 3.4 / fw) * live;
    // Far away a pixel spans several cells: the mean coverage of the family, not one cell's line (no shimmer).
    float far = smoothstep(0.35, 1.4, fw / spacing);
    float mean = presence * 0.5 * width * 0.68;
    // A line's inside (its metal core, its groove's two slopes) only resolves once the line is a few pixels wide: thinner, it would
    // flip from pixel to pixel along a slanted line and dot it.
    crisp = smoothstep(1.5, 4.0, w / fw) * (1.0 - far);
    halo = mix(wide, mean * 3.4, far);
    return mix(line, mean, far);
  }
  float ocNoise(vec2 x, uint salt) {
    vec2 i = floor(x), f = x - i;
    f = f * f * (3.0 - 2.0 * f);
    uvec2 k = uvec2(ivec2(i));
    float n00 = ocUnit(ocHash(uvec3(k, salt)).x), n10 = ocUnit(ocHash(uvec3(k + uvec2(1u, 0u), salt)).x);
    float n01 = ocUnit(ocHash(uvec3(k + uvec2(0u, 1u), salt)).x), n11 = ocUnit(ocHash(uvec3(k + uvec2(1u, 1u), salt)).x);
    return mix(mix(n00, n10, f.x), mix(n01, n11, f.x), f.y);
  }
  // Both line families for one direction bin, weighted.
  void ocBin(vec2 p, vec2 dpx, vec2 dpy, float bin, float weight, float scuff, float gouge, float coherence) {
    float angle = bin * 0.2617994;
    vec2 dir = vec2(cos(angle), sin(angle)), perp = vec2(-dir.y, dir.x);
    uint salt = uint(int(bin) + 64);
    float depth, across, halo, crisp;
    // Fine scratches in the clear coat, more of them as the paint wears; the deepest few reach the primer.
    float fine = weight * ocLines(p, dir, dpx, dpy, 0.004, mix(0.035, 0.45, coherence), smoothstep(0.02, 0.9, scuff), 0.42, salt,
      depth, across, halo, crisp);
    float primer = step(1.0 - scuff * 0.35, depth);
    ocCoat = max(ocCoat, fine * (1.0 - primer));
    ocPrimer = max(ocPrimer, fine * primer * 0.85);
    ocTilt += perp * across * fine * crisp * 0.35;
    // Deep gouges: primer with a bare-metal core and darkened, dirty edges.
    float deep = weight * ocLines(p, dir, dpx, dpy, 0.014, mix(0.03, 0.3, coherence), gouge * 0.75, 0.36, salt + 7u,
      depth, across, halo, crisp);
    float core = mix(1.0 - smoothstep(0.3, 0.75, abs(across)), 0.4, 1.0 - crisp) * step(0.35, depth);
    ocMetal = max(ocMetal, deep * core);
    ocPrimer = max(ocPrimer, deep * (1.0 - core));
    ocDark = max(ocDark, weight * halo * min(1.0, gouge * 1.5));
    ocTilt += perp * across * deep * crisp * 0.9;
  }
  void ocScratch() {
    ocCoat = 0.0; ocPrimer = 0.0; ocMetal = 0.0; ocDark = 0.0; ocHaze = 0.0; ocTilt = vec2(0.0);
    vec3 dPx = dFdx(vScratchP), dPy = dFdy(vScratchP);
    vec3 q = clamp((vScratchP - uScratchMin) * uScratchInvSize, 0.0, 1.0);
    vec3 n = normalize(vScratchN), an = abs(n);
    vec4 tile; vec2 uv, p, dpx, dpy;
    // A face tile is projected straight through the car, so each face only reaches the half of the car it bounds: the right flank's
    // scrape never shows on the inside of the left door, the nose's gash never on the back of a seat or the tailgate.
    float faced;
    if (an.x >= an.y && an.x >= an.z) {
      faced = n.x >= 0.0 ? smoothstep(0.5, 0.65, q.x) : smoothstep(0.5, 0.35, q.x);
      tile = n.x >= 0.0 ? uScratchTiles[0] : uScratchTiles[1];
      uv = q.zy; p = vScratchP.zy; dpx = dPx.zy; dpy = dPy.zy;
      ocAxisU = vec3(0.0, 0.0, 1.0); ocAxisV = vec3(0.0, 1.0, 0.0);
    } else if (an.y >= an.z) {
      tile = uScratchTiles[2]; faced = step(0.0, n.y) * smoothstep(0.25, 0.4, q.y);
      uv = q.xz; p = vScratchP.xz; dpx = dPx.xz; dpy = dPy.xz;
      ocAxisU = vec3(1.0, 0.0, 0.0); ocAxisV = vec3(0.0, 0.0, 1.0);
    } else {
      faced = n.z >= 0.0 ? smoothstep(0.55, 0.7, q.z) : smoothstep(0.45, 0.3, q.z);
      tile = n.z >= 0.0 ? uScratchTiles[3] : uScratchTiles[4];
      uv = q.xy; p = vScratchP.xy; dpx = dPx.xy; dpy = dPy.xy;
      ocAxisU = vec3(1.0, 0.0, 0.0); ocAxisV = vec3(0.0, 1.0, 0.0);
    }
    vec4 m = texture2D(uScratchMap, tile.xy + tile.zw * uv);
    float scuff = m.r * faced, gouge = m.g * faced;
    if (scuff + gouge < 0.004) return;
    vec2 field = m.ba * 2.0 - 1.0;
    float coherence = clamp(length(field), 0.0, 1.0);
    float angle = coherence > 0.02 ? 0.5 * atan(field.y, field.x) : 0.0;
    vec2 dir = vec2(cos(angle), sin(angle));
    float s = dot(p, dir), t = dot(p, vec2(-dir.y, dir.x));
    float fw = length(vec2(dot(dpx, vec2(-dir.y, dir.x)), dot(dpy, vec2(-dir.y, dir.x)))) + 1e-6;
    // The pressure varied across the contact: broad streaks of heavier and lighter wear along it, which is what reads from the chase
    // camera once the single lines blur into their mean.
    float press = mix(smoothstep(0.2, 0.8, ocNoise(vec2(s * mix(4.0, 0.9, coherence), t * 16.0), 9u)), 0.5, smoothstep(0.02, 0.06, fw));
    scuff *= mix(0.4, 1.0, press);
    float bins = angle / 0.2617994, low = floor(bins);
    float blend = smoothstep(0.3, 0.7, bins - low);
    if (uScratchDetail < 0.5) blend = step(0.5, blend);
    if (blend < 0.999) ocBin(p, dpx, dpy, low, 1.0 - blend, scuff, gouge, coherence);
    if (blend > 0.001) ocBin(p, dpx, dpy, low + 1.0, blend, scuff, gouge, coherence);
    // A matte haze over the worn strip, streaked along the scratch direction (two finer scales).
    float streak = mix(ocNoise(vec2(s * mix(14.0, 3.0, coherence), t * 70.0), 3u), 0.5, smoothstep(0.004, 0.02, fw));
    if (uScratchDetail > 0.5) streak = streak * 0.6 + 0.4 * mix(ocNoise(vec2(s * mix(30.0, 6.0, coherence), t * 300.0), 5u), 0.5, smoothstep(0.001, 0.005, fw));
    ocHaze = scuff * smoothstep(0.15, 0.85, streak + scuff * 0.25);
  }`;
// Paint: the clear coat scuffs to a matte, slightly lighter haze; deeper lines show grey primer; the deepest bare metal (dark, with a
// sharp glint from its groove). Glass only frosts. Roughness and the groove normals carry most of it; albedo moves a little.
const COLOR = `
  #include <color_fragment>
  ocScratch();
  if (uScratchMode < 0.5) {
    vec3 ocBase = diffuseColor.rgb;
    float ocLum = dot(ocBase, vec3(0.2126, 0.7152, 0.0722));
    // Scuffed clear coat scatters light: a matte, paler, greyer version of the paint. Scratches in it are paler still.
    vec3 ocScuffed = mix(ocBase, vec3(ocLum) * 1.1 + 0.1, 0.75);
    ocBase = mix(ocBase, ocScuffed, clamp(ocHaze * 0.85, 0.0, 1.0));
    ocBase = mix(ocBase, vec3(ocLum) * 1.2 + 0.2, ocCoat * 0.85);
    ocBase *= 1.0 - ocDark * 0.45;
    ocBase = mix(ocBase, vec3(0.30, 0.295, 0.28), ocPrimer);
    ocBase = mix(ocBase, vec3(0.46, 0.46, 0.48), ocMetal);
    diffuseColor.rgb = ocBase;
  } else {
    float ocFrost = clamp(ocHaze * 0.45 + ocCoat + ocPrimer + ocMetal, 0.0, 1.0);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.8, 0.82), ocFrost * 0.6);
    diffuseColor.a = mix(diffuseColor.a, max(diffuseColor.a, 0.85), ocFrost * 0.8);
  }`;
const ROUGHNESS = `
  #include <roughnessmap_fragment>
  if (uScratchMode < 0.5) {
    roughnessFactor = mix(roughnessFactor, 0.6, max(ocHaze * 0.7, ocCoat));
    roughnessFactor = mix(roughnessFactor, 0.85, ocPrimer);
    roughnessFactor = mix(roughnessFactor, 0.18, ocMetal);
  } else {
    roughnessFactor = mix(roughnessFactor, 0.7, clamp(ocHaze * 0.6 + ocCoat + ocPrimer + ocMetal, 0.0, 1.0));
  }`;
const METALNESS = `
  #include <metalnessmap_fragment>
  metalnessFactor = mix(metalnessFactor, 0.0, max(ocPrimer, ocCoat * 0.5));
  metalnessFactor = mix(metalnessFactor, 1.0, ocMetal * (1.0 - uScratchMode));`;
// The grooves tilt the shading normal across each line: a line catches the light along its length, the anisotropic glint of a scratch.
const NORMAL = `
  #include <normal_fragment_maps>
  if (uScratchDetail > 0.5 && dot(ocTilt, ocTilt) > 1e-6) {
    vec3 ocTiltView = mat3(viewMatrix) * (mat3(uScratchModel) * (ocAxisU * ocTilt.x + ocAxisV * ocTilt.y));
    normal = normalize(normal + ocTiltView);
  }`;
const CLEARCOAT = `
  #include <lights_physical_fragment>
  #ifdef USE_CLEARCOAT
    material.clearcoat *= 1.0 - clamp(ocHaze * 0.6 + ocCoat + ocPrimer + ocMetal, 0.0, 1.0);
  #endif
  #ifdef USE_TRANSMISSION
    material.transmission *= 1.0 - clamp(ocHaze * 0.45 + ocCoat + ocPrimer, 0.0, 1.0) * 0.7 * uScratchMode;
  #endif`;

function patchShader(shader, uniforms, mode) {
  Object.assign(shader.uniforms, uniforms, { uScratchMode: { value: mode } });
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERTEX_DECLARE}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_BODY}`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${FRAGMENT_DECLARE}`)
    .replace('#include <color_fragment>', COLOR)
    .replace('#include <roughnessmap_fragment>', ROUGHNESS)
    .replace('#include <metalnessmap_fragment>', METALNESS)
    .replace('#include <normal_fragment_maps>', NORMAL)
    .replace('#include <lights_physical_fragment>', CLEARCOAT);
}

// Which material belongs to which skin, so a clone of a patched material (the damage visual's paint()) keeps the patch.
const patched = new WeakMap();
// Material.clone() copies neither onBeforeCompile nor customProgramCacheKey, so a clone of a material that carries its own shader patch
// (the Aster's sky-facing roof glass) would silently lose it. Carry both over before layering the scratch patch on top.
function carryShader(copy, source) {
  copy.onBeforeCompile = source.onBeforeCompile;
  copy.customProgramCacheKey = source.customProgramCacheKey;
}
function install(material, source, skin, mode) {
  const compile = material.onBeforeCompile, key = material.customProgramCacheKey;
  patched.set(material, { skin, mode });
  material.onBeforeCompile = function (shader, renderer) {
    compile?.call(this, shader, renderer);
    patchShader(shader, skin.uniforms, mode);
  };
  material.customProgramCacheKey = function () { return `${key ? key.call(source) : ''}|${PROGRAM_KEY}`; };
  material.needsUpdate = true;
}

// Lit materials with the normal and colour chunks the patch hooks into; an unlit or custom material is left alone.
const supported = material => Boolean(material?.isMeshStandardMaterial || material?.isMeshPhongMaterial || material?.isMeshLambertMaterial);
const materialsOf = node => Array.isArray(node.material) ? node.material : node.material ? [node.material] : [];

// ---- system and skin --------------------------------------------------------------------------------------------------------------
// One system per game: the mask pool, the blank mask and the live statistics. `attach(root)` gives a car its (empty) skin.
export function createScratchSystem({ THREE, now = () => performance.now() } = {}) {
  if (!THREE) throw new TypeError('createScratchSystem needs THREE');
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, MASK_NEUTRAL, MASK_NEUTRAL]), 1, 1, THREE.RGBAFormat);
  blank.needsUpdate = true;
  const make = size => {
    const data = new Uint8Array(size * size * 4);
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.colorSpace = THREE.NoColorSpace;
    texture.flipY = false;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    const mask = { size, data, texture };
    clearMask(mask);
    return mask;
  };
  const pool = createMaskPool({ make, clear: clearMask });
  const skins = new Set();
  const stats = { uploads: 0, paints: 0, paintMs: 0, strokePaints: 0, strokeMs: 0 };

  function attach(root, { quality = 'MEDIUM', wheels = [] } = {}) {
    const tier = scratchTier(quality);
    const skin = {
      uniforms: {
        uScratchMap: { value: blank },
        uScratchInv: { value: new THREE.Matrix4() },
        uScratchModel: { value: new THREE.Matrix4() },
        // LOW and MINIMAL draw one direction bin per pixel, no groove normals and one haze scale.
        uScratchDetail: { value: tier.detail },
        uScratchMin: { value: new THREE.Vector3() },
        uScratchInvSize: { value: new THREE.Vector3(1, 1, 1) },
        uScratchTiles: { value: Array.from({ length: 5 }, () => new THREE.Vector4()) },
      },
    };
    const strokes = [];
    const swaps = new Map();   // mesh -> material(s) before the swap
    const clones = new Map();  // source material -> scratch clone
    const origin = new Map();  // scratch clone -> source material
    const hooks = new Map();   // mesh -> the onBeforeRender it had
    let layout, mask, active = false, dirty = false, uploaded = -Infinity, retryAt = 0, painted = 0, disposed = false;
    // Grown scrape strokes waiting to be painted again: a scrape grows every contact tick, so it repaints at the upload cadence.
    const pending = new Map();
    const paintTimed = list => {
      const start = now();
      for (const stroke of list) paintStroke(mask, layout, stroke);
      stats.strokePaints += list.length;
      stats.strokeMs += now() - start;
    };

    function scan() {
      const body = [], glass = [];
      root.updateWorldMatrix(true, true);
      root.traverse(node => {
        if (!node.isMesh || !materialsOf(node).every(supported)) return;
        const kind = classifyMesh(node, root, { wheels });
        if (kind === 'body') body.push(node);
        else if (kind === 'glass') glass.push(node);
      });
      return { body, glass };
    }

    function buildLayout(body) {
      const inverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
      const matrix = new THREE.Matrix4(), corner = new THREE.Vector3(), points = [];
      for (const mesh of body) {
        const geometry = mesh.geometry;
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        const box = geometry.boundingBox;
        if (box.isEmpty()) continue;
        matrix.multiplyMatrices(inverse, mesh.matrixWorld);
        for (let i = 0; i < 8; i++) {
          corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(matrix);
          points.push([corner.x, corner.y, corner.z]);
        }
      }
      if (!points.length) return null;
      const { min, size } = boundsOf(points);
      const next = scratchLayout(min, size, tier.size);
      skin.uniforms.uScratchMin.value.fromArray(min);
      skin.uniforms.uScratchInvSize.value.set(1 / size[0], 1 / size[1], 1 / size[2]);
      tileUniforms(next).forEach((tile, i) => skin.uniforms.uScratchTiles.value[i].fromArray(tile));
      return next;
    }

    function swap(mesh, mode) {
      if (swaps.has(mesh)) return;
      const before = mesh.material;
      swaps.set(mesh, before);
      const replace = material => {
        if (!clones.has(material)) {
          const clone = material.clone();
          carryShader(clone, material);
          install(clone, material, skin, mode);
          clones.set(material, clone);
          origin.set(clone, material);
        }
        return clones.get(material);
      };
      mesh.material = Array.isArray(before) ? before.map(replace) : replace(before);
      hooks.set(mesh, mesh.onBeforeRender);
      const previous = mesh.onBeforeRender;
      mesh.onBeforeRender = function (...args) {
        skin.uniforms.uScratchModel.value.copy(root.matrixWorld);
        skin.uniforms.uScratchInv.value.copy(root.matrixWorld).invert();
        previous.apply(this, args);
      };
    }

    function ensure() {
      if (active || disposed) return active;
      const { body, glass } = scan();
      layout = buildLayout(body);
      if (!layout) return false;
      for (const mesh of body) swap(mesh, 0);
      for (const mesh of glass) swap(mesh, 1);
      active = true;
      return true;
    }

    function take() {
      if (mask || !layout || disposed) return;
      mask = pool.acquire(skin, tier.size, tier.masks);
      mask.texture.minFilter = tier.mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      mask.texture.generateMipmaps = tier.mips;
      const start = now();
      paintAll(mask, layout, strokes);
      pending.clear();
      stats.paints++;
      stats.paintMs += now() - start;
      skin.uniforms.uScratchMap.value = mask.texture;
      dirty = true;
      uploaded = -Infinity;
      painted = strokes.length;
    }

    skin.evicted = () => {
      mask = null;
      pending.clear();
      skin.uniforms.uScratchMap.value = blank;
      retryAt = now() + EVICT_RETRY_MS;
    };

    Object.defineProperties(skin, {
      active: { get: () => active },
      strokes: { get: () => strokes },
      masked: { get: () => Boolean(mask) },
      layout: { get: () => layout },
      mask: { get: () => mask },
    });
    Object.assign(skin, {
      // Replace the car's strokes (a rebuilt visual, a load, a replay).
      set(list) {
        strokes.length = 0;
        pushStrokes(strokes, sanitizeStrokes(list, tier.strokes), tier.strokes);
        // No strokes (a repair, a clean load): hand the mask back so the car draws clean.
        if (!strokes.length) {
          pending.clear();
          if (mask) { pool.release(skin); mask = null; skin.uniforms.uScratchMap.value = blank; }
          return;
        }
        // A held mask keeps marks the new list may not have: start from a clean one.
        if (mask) { pool.release(skin); mask = null; }
        if (ensure()) take();
      },
      // New strokes, or strokes that grew (a scrape stroke that was extended is painted again over itself).
      add(list) {
        const fresh = [];
        for (const stroke of list) {
          // A scrape that grew arrives again as the same stroke (same kind and seed): it replaces its earlier copy and is painted
          // again over itself on the next upload (max-blending makes that the same as painting it now).
          const at = strokes.findIndex(item => item === stroke || (item.k === stroke.k && item.seed === stroke.seed));
          if (at >= 0) { strokes[at] = stroke; pending.set(`${stroke.k}:${stroke.seed}`, stroke); }
          else { pushStrokes(strokes, [stroke], tier.strokes); fresh.push(stroke); }
        }
        if (!ensure()) return;
        if (!mask) { take(); if (!mask) return; fresh.length = 0; }
        // A new mark shows at once.
        if (fresh.length) paintTimed(fresh);
        painted = strokes.length;
        dirty = true;
      },
      // Per frame for a drawn car: touch the pool, take a mask back after an eviction, upload what changed, follow the paint colour.
      tick() {
        if (!active) return;
        const time = now();
        if (!mask) {
          if (time >= retryAt && strokes.length) take();
          return;
        }
        pool.touch(skin);
        if (pending.size && time - uploaded >= UPLOAD_INTERVAL_MS) {
          paintTimed([...pending.values()]);
          pending.clear();
          dirty = true;
        }
        if (dirty && time - uploaded >= UPLOAD_INTERVAL_MS) {
          mask.texture.needsUpdate = true;
          uploaded = time;
          dirty = false;
          stats.uploads++;
        }
        for (const [source, clone] of clones) {
          if (source.color && clone.color && !clone.color.equals(source.color)) clone.color.copy(source.color);
        }
      },
      // Give a clone made by the damage visual's paint() the patch of the material it was cloned from.
      inherit(copy, source) {
        const info = patched.get(source);
        if (!info) return;
        // `source` already chains its own patch and the scratch one: copy that chain instead of stacking the scratch patch twice.
        carryShader(copy, source);
        patched.set(copy, info);
        copy.needsUpdate = true;
      },
      // The material a (possibly patched) one stands for: what to put back when the damage visual restores its originals.
      original(material) {
        return Array.isArray(material) ? material.map(item => origin.get(item) ?? item) : origin.get(material) ?? material;
      },
      // Swap in the patched materials without taking a mask: a staged copy of the car, drawn once so the shared variant compiles.
      warm() { return ensure(); },
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const [mesh, before] of swaps) {
          const current = mesh.material;
          if ([current].flat().some(material => origin.has(material))) mesh.material = before;
          mesh.onBeforeRender = hooks.get(mesh);
        }
        swaps.clear();
        hooks.clear();
        for (const clone of clones.values()) clone.dispose();
        clones.clear();
        origin.clear();
        pool.release(skin);
        skins.delete(skin);
        skin.uniforms.uScratchMap.value = blank;
        active = false;
        mask = null;
      },
    });
    skins.add(skin);
    return skin;
  }

  return {
    attach,
    pool,
    get skins() { return skins.size; },
    get stats() { return { ...stats, live: pool.live, idle: pool.idle, created: pool.created, evictions: pool.evictions, skins: skins.size }; },
    dispose() {
      for (const skin of [...skins]) skin.dispose();
      pool.dispose(({ texture }) => texture.dispose());
      blank.dispose();
    },
  };
}
