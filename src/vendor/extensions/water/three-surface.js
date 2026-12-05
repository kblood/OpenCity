// three.js water surface: one ShaderMaterial (one program) for every body, drawn as tiles with distance LODs.
//
// Geometry is in world coordinates at the body's still level. Each vertex carries its bed height (aBed) and its wave
// modulation (aMod, from world.modulation: exposure x shelter x shoreline) computed on the CPU from the same functions the
// physics queries use, and the vertex shader runs the same Gerstner sum (waves.js WAVES_GLSL) with the phases the core
// reduced in double precision. So at every vertex the drawn surface IS world.getSurfaceHeight; between vertices it is the
// linear interpolation of it (finer tiles near the camera; finer on higher tiers). Far out, where the vertices or the
// pixels are too sparse for the shortest waves, those waves fade from the drawing (waves.js waveWeight) instead of
// aliasing into moire; the physics keeps them.
//
// Tier features are uniforms, never defines: detail normals, foam, rain ripples, screen-space refraction (a framebuffer
// copy, mid and high), sun sparkle. Switching tier or weather never compiles a program (A7g). prewarm() compiles it.
// The fragment composites in display space so the result matches the scene's tone mapping and output colour space.
import { MAX_WAVES, WAVES_GLSL } from './waves.js';

export const MAX_RINGS = 16;

const VERTEX = /* glsl */`
#define WATER_WAVES ${MAX_WAVES}
attribute float aBed;
attribute float aMod;
attribute float aSkirt;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vBed;
varying float vMod;
varying float vLevel;
varying float vCrest;
uniform float uAmpSum;
uniform vec4 uFilter;      // x near vertex spacing (m), y z LOD distances (m), w pixel angle (rad)
uniform vec3 uLodFactor;
#include <common>
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
${WAVES_GLSL}
void main() {
  vec2 p0 = position.xz;
  // Wave filter inputs. Tiles take their LOD from their nearest point, so the spacing a tile this far out can have is at
  // most this ramp (continuous across tiles, so neighbours filter alike). The pixel footprint stretches along the view by
  // 1 / sin(grazing angle).
  vec2 toV = p0 - cameraPosition.xz;
  float dh = length(toV);
  vec2 viewH = dh > 1e-3 ? toV / dh : vec2(1.0, 0.0);
  float spacing = uFilter.x * mix(mix(uLodFactor.x, uLodFactor.y, smoothstep(uFilter.y, uFilter.y + 12.0, dh)),
    uLodFactor.z, smoothstep(uFilter.z, uFilter.z + 12.0, dh));
  float dist = length(vec3(toV.x, position.y - cameraPosition.y, toV.y));
  float across = uFilter.w * dist;
  float along = across / max(abs(cameraPosition.y - position.y) / max(dist, 1e-3), 0.01);
  vec3 n;
  vec3 d = waterDisplaceFiltered(p0, aMod, spacing, viewH, along, across, n);
  vec3 world = vec3(p0.x + d.x, position.y + d.y - aSkirt, p0.y + d.z);
  vWorld = world;
  vNormalW = n;
  vBed = aBed;
  vMod = aMod;
  vLevel = position.y;
  vCrest = d.y / max(uAmpSum * max(aMod, 0.02), 0.02);
  vec4 mvPosition = viewMatrix * vec4(world, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  #include <fog_vertex>
}
`;

const FRAGMENT = /* glsl */`
#define MAX_RINGS ${MAX_RINGS}
uniform float uTime;
uniform float uRain;
uniform float uWind;
uniform vec2 uWindDir;
uniform vec3 uShallow;
uniform vec3 uDeep;
uniform vec3 uScatter;
uniform vec3 uAbsorb;
uniform vec3 uSky;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFoam;
uniform float uClarity;
uniform vec4 uTier;        // x detail normal waves (0..3), y foam, z rain ripples, w refraction
uniform vec4 uTier2;       // x sparkle, y underwater camera, z murk (0..1 per material), w crest foam scale
uniform sampler2D uScene;
uniform vec2 uViewport;
uniform vec4 uRingA[MAX_RINGS];   // x, z, age, life
uniform vec4 uRingB[MAX_RINGS];   // radius, strength, vx, vz
uniform int uRingCount;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vBed;
varying float vMod;
varying float vLevel;
varying float vCrest;
#include <common>
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>

float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
// three prepends the tone-mapping and colour-space chunks to every ShaderMaterial; toneMapping() exists only when the
// target is tone mapped (not inside a render target), hence the guard.
vec3 outColor(vec3 linear) {
  #ifdef TONE_MAPPING
  linear = toneMapping(linear);
  #endif
  return linearToOutputTexel(vec4(linear, 1.0)).rgb;
}

void main() {
  #include <logdepthbuf_fragment>
  vec2 p = vWorld.xz;
  // Screen-space footprint of the surface: every pattern finer than a few pixels fades to its mean (no moire far out).
  vec2 dpx = dFdx(p), dpy = dFdy(p);
  float fw = max(length(dpx), length(dpy));
  vec3 N = normalize(vNormalW);
  float calm = clamp(vMod * 4.0, 0.15, 1.0);
  // Detail: short analytic waves round the wind (visual only, never in the physics surface). Each is set by its slope,
  // which grows with the wind and is capped (a storm once tilted them past 45 degrees into bright parallel bands), scaled by
  // the body's exposure (a sheltered harbour or canal is choppier than a pool, calmer than the sea), broken into wave
  // groups by a slow noise envelope, and faded by the pixel footprint along its own direction.
  float chop = min(0.04 + 0.006 * uWind, 0.15) * clamp(0.25 + 0.75 * vMod, 0.2, 1.0);
  for (int i = 0; i < 3; i++) {
    if (float(i) >= uTier.x) break;
    float fi = float(i);
    float ang = atan(uWindDir.y, uWindDir.x) + (fi - 1.0) * 0.9;
    vec2 dir = vec2(cos(ang), sin(ang));
    float wavelength = 0.55 + fi * 0.85;
    float k = 6.2831853 / wavelength;
    float w = sqrt(9.81 * k);
    float along = length(vec2(dot(dpx, dir), dot(dpy, dir)));
    float group = 0.2 + 0.8 * vnoise(p * (0.45 / wavelength) + vec2(fi * 7.3, -fi * 3.1) - dir * (uTime * 0.6));
    float slope = chop / (1.0 + 0.5 * fi) * group * (1.0 - smoothstep(0.18 * wavelength, 0.42 * wavelength, along));
    float th = k * dot(dir, p) - w * uTime + fi * 1.7;
    N.xz -= dir * (slope * cos(th));
  }
  // Rain ripples: one expanding ring per cell, random phase (rings 0.11 m apart: only near the camera).
  float rippleFade = 1.0 - smoothstep(0.025, 0.06, fw);
  if (uTier.z > 0.5 && uRain > 0.02 && rippleFade > 0.0) {
    vec2 cell = floor(p / 0.7);
    vec2 local = p - (cell + 0.5) * 0.7;
    float h = hash12(cell);
    vec2 c = (vec2(hash12(cell + 17.0), hash12(cell + 29.0)) - 0.5) * 0.3;
    float age = fract(uTime * (0.7 + 0.6 * h) + h);
    float r = length(local - c);
    float ring = sin((r - age * 0.38) * 55.0) * exp(-abs(r - age * 0.38) * 32.0) * (1.0 - age) * step(h, uRain * 1.1);
    N.xz += normalize(local - c + 1e-4) * ring * 0.35 * rippleFade;
  }
  // Disturbance rings (wakes, splashes): foam and a little normal kick.
  float ringFoam = 0.0;
  for (int i = 0; i < MAX_RINGS; i++) {
    if (i >= uRingCount) break;
    vec4 A = uRingA[i];
    vec4 B = uRingB[i];
    float t = A.z / A.w;
    vec2 c = A.xy + B.zw * A.z * 0.5;
    float radius = B.x * (0.6 + 2.2 * sqrt(t));
    float r = length(p - c);
    float band = exp(-pow((r - radius) / (0.18 + 0.35 * t), 2.0));
    float inner = (1.0 - smoothstep(0.0, radius, r)) * (1.0 - t) * 0.6;
    float fade = (1.0 - t) * B.y;
    ringFoam += (band * 0.8 + inner) * fade;
    N.xz += normalize(p - c + 1e-4) * band * fade * 0.12;
  }
  N = normalize(N);
  vec3 V = normalize(cameraPosition - vWorld);
  bool fromBelow = !gl_FrontFacing || uTier2.y > 0.5;
  if (fromBelow) {
    // Looking up from under the surface: Snell's window to the sky, total internal reflection outside it.
    vec3 Nb = -N;
    float c = abs(dot(Nb, V));
    float window = smoothstep(0.62, 0.72, c);
    vec3 deep = uDeep * 0.55 + uScatter * 0.25;
    vec3 col = mix(deep, mix(uHorizon, uSky, 0.4) * 0.9 + uSunColor * pow(max(dot(-V, uSunDir), 0.0), 40.0) * 0.6, window);
    gl_FragColor = vec4(outColor(col), 1.0);
    #include <fog_fragment>
    return;
  }
  float depthStill = max(vLevel - vBed, 0.0);
  float column = max(vWorld.y - vBed, 0.0);
  // Fresnel (Schlick, water F0 = 0.02) and a sky that brightens towards the horizon.
  float cosV = clamp(dot(N, V), 0.0, 1.0);
  float F = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  vec3 sky = mix(uHorizon, uSky, smoothstep(0.0, 0.55, R.y));
  float sun = pow(max(dot(R, uSunDir), 0.0), 900.0) * 9.0 + pow(max(dot(R, uSunDir), 0.0), 90.0) * 0.18;
  if (uTier2.x > 0.5) sun += step(0.9965, max(dot(R, uSunDir), 0.0)) * mix(vnoise(p * 9.0 + uTime * 3.0), 0.5, smoothstep(0.03, 0.08, fw)) * 4.0;
  vec3 reflection = sky + uSunColor * sun;
  // Absorption along the view ray down to the bed; scattering colour from the depth (turquoise shallows, dark deep).
  float path = column / max(0.14, V.y) * (1.0 + uTier2.z * 2.5);
  vec3 T = exp(-uAbsorb * path * uClarity);
  float transmit = clamp(dot(T, vec3(0.299, 0.587, 0.114)), 0.0, 1.0);
  vec3 scatter = mix(uDeep, uShallow, exp(-depthStill * 0.28)) * mix(vec3(1.0), uScatter, uTier2.z);
  // Foam: shoreline swash, crests in a fresh wind, and around objects.
  float foam = 0.0;
  if (uTier.y > 0.5) {
    float shore = 1.0 - smoothstep(0.0, 0.55 + 0.4 * calm, column);
    float swash = 0.55 + 0.45 * sin(dot(p, uWindDir) * 0.9 - uTime * 1.3 + vnoise(p * 0.3) * 4.0);
    float n1 = mix(vnoise(p * 1.7 + vec2(uTime * 0.35, -uTime * 0.2)), 0.5, smoothstep(0.15, 0.35, fw));
    float n2 = mix(vnoise(p * 4.3 - vec2(uTime * 0.25, uTime * 0.4)), 0.5, smoothstep(0.06, 0.14, fw));
    float lace = smoothstep(0.42, 0.75, n1 * 0.65 + n2 * 0.35);
    foam += shore * (0.35 + 0.65 * swash) * mix(0.55, 1.0, lace) * step(0.001, depthStill + 0.4);
    foam += smoothstep(0.55, 1.05, vCrest) * smoothstep(5.0, 10.0, uWind) * lace * uTier2.w;
    foam += ringFoam * mix(0.6, 1.0, lace);
  } else {
    foam += (1.0 - smoothstep(0.0, 0.3, column)) * 0.5 + ringFoam * 0.5;
  }
  foam = clamp(foam, 0.0, 1.0);
  vec3 scatterD = outColor(scatter * (0.55 + 0.45 * max(uSunDir.y, 0.0)));
  vec3 reflectD = outColor(reflection);
  vec3 foamD = outColor(uFoam * (0.6 + 0.4 * max(uSunDir.y, 0.0)));
  vec3 col;
  float alpha;
  if (uTier.w > 0.5) {
    // Refraction: the frame behind the water, offset along the surface slope, attenuated per channel.
    vec2 uv = gl_FragCoord.xy / uViewport;
    vec2 offset = N.xz * (0.02 + 0.03 * min(column, 3.0)) * (1.0 - F);
    vec3 behind = texture2D(uScene, clamp(uv + offset, vec2(0.001), vec2(0.999))).rgb;
    vec3 Td = linearToOutputTexel(vec4(T, 1.0)).rgb;
    col = behind * Td * (1.0 - F) + scatterD * (1.0 - transmit) * (1.0 - F) + reflectD * F;
    alpha = 1.0;
  } else {
    col = (scatterD * (1.0 - transmit) * (1.0 - F) + reflectD * F) / max(1.0 - transmit * (1.0 - F), 0.001);
    alpha = 1.0 - transmit * (1.0 - F);
  }
  col = mix(col, foamD, foam * 0.85);
  alpha = max(alpha, foam * 0.85);
  // Fade the waterline itself a touch so the shore edge is never a hard seam.
  alpha *= smoothstep(0.0, 0.06, column + 0.02);
  gl_FragColor = vec4(col, alpha);
  #include <fog_fragment>
}
`;

/** Default look: tropical-harbour shallows into a dark green-blue deep. Override per body style through materials(). */
export const WATER_LOOK = Object.freeze({
  sea: { shallow: '#3fb7a6', deep: '#0b3442', scatter: '#ffffff', absorb: [0.45, 0.11, 0.075], clarity: 1, murk: 0 },
  harbour: { shallow: '#3b9e93', deep: '#0d3a44', scatter: '#ffffff', absorb: [0.5, 0.14, 0.11], clarity: 1.25, murk: 0.15 },
  canal: { shallow: '#3d7e6e', deep: '#12332f', scatter: '#c9d8b0', absorb: [0.6, 0.24, 0.22], clarity: 1.6, murk: 0.35 },
  river: { shallow: '#4a8c78', deep: '#173c37', scatter: '#d6dcb4', absorb: [0.55, 0.2, 0.18], clarity: 1.4, murk: 0.3 },
  lake: { shallow: '#4f9a86', deep: '#183f3d', scatter: '#e0e6c0', absorb: [0.5, 0.17, 0.15], clarity: 1.3, murk: 0.2 },
  pond: { shallow: '#5b8e6c', deep: '#1f3a2c', scatter: '#d9d7a1', absorb: [0.6, 0.26, 0.3], clarity: 1.8, murk: 0.45 },
  pool: { shallow: '#5fd3e0', deep: '#1e8fb5', scatter: '#ffffff', absorb: [0.32, 0.06, 0.045], clarity: 0.55, murk: 0 },
  swamp: { shallow: '#5d6a3a', deep: '#252b16', scatter: '#b9a36a', absorb: [0.9, 0.55, 0.7], clarity: 2.6, murk: 0.9 },
});

const color = (THREE, value) => new THREE.Color(value);

/**
 * Builds the water surface for every body of `world`. Options: tile (m), lod distances, spacing per tier, looks per style.
 * Returns { group, material(s), update(camera, dt), setQuality(tier), setLighting(...), prewarm(renderer, camera), stats }.
 */
export function createWaterSurface({
  THREE, world, scene = null, quality = world.quality, tile = 96, looks = {},
  spacing = { minimal: 2, low: 1.5, mid: 1, high: 0.8 }, lodDistance = [56, 150], lodFactor = [1, 2.5, 8], buildBudgetMs = 2.5,
} = {}) {
  if (!THREE) throw new TypeError('createWaterSurface needs THREE');
  const group = new THREE.Group();
  group.name = 'Water';
  const sceneTexture = new THREE.FramebufferTexture(1, 1);
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  blank.needsUpdate = true;
  const wavesA = new Float32Array(MAX_WAVES * 4), wavesB = new Float32Array(MAX_WAVES * 4);
  const ringA = Array.from({ length: MAX_RINGS }, () => new THREE.Vector4(0, 0, 0, 1));
  const ringB = Array.from({ length: MAX_RINGS }, () => new THREE.Vector4());
  const shared = {
    uWaveA: { value: wavesA }, uWaveB: { value: wavesB }, uAmpSum: { value: 0.1 },
    uTime: { value: 0 }, uRain: { value: 0 }, uWind: { value: 0 }, uWindDir: { value: new THREE.Vector2(1, 0) },
    uSky: { value: color(THREE, '#6f9fd8') }, uHorizon: { value: color(THREE, '#c9dcec') },
    uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.2).normalize() }, uSunColor: { value: color(THREE, '#fff4e0') },
    uFoam: { value: color(THREE, '#f4f7f6') },
    uTier: { value: new THREE.Vector4() }, uScene: { value: blank }, uViewport: { value: new THREE.Vector2(1, 1) },
    // Wave filter: near vertex spacing, LOD distances, pixel angle (set from the camera each frame; 60 degrees over 800 px
    // until the first draw).
    uFilter: { value: new THREE.Vector4(1, lodDistance[0], lodDistance[1], 0.00144) },
    uLodFactor: { value: new THREE.Vector3(lodFactor[0], lodFactor[1], lodFactor[2]) },
    uRingA: { value: ringA }, uRingB: { value: ringB }, uRingCount: { value: 0 },
  };
  const materials = new Map();
  function materialFor(style) {
    if (materials.has(style)) return materials.get(style);
    const look = { ...(WATER_LOOK[style] ?? WATER_LOOK.lake), ...(looks[style] ?? {}) };
    const material = new THREE.ShaderMaterial({
      name: `Water(${style})`,
      vertexShader: VERTEX, fragmentShader: FRAGMENT,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
        uShallow: { value: color(THREE, look.shallow) }, uDeep: { value: color(THREE, look.deep) },
        uScatter: { value: color(THREE, look.scatter) }, uAbsorb: { value: new THREE.Vector3(...look.absorb) },
        uClarity: { value: look.clarity }, uTier2: { value: new THREE.Vector4(1, 0, look.murk, 1) },
      }]),
      fog: true, transparent: true, depthWrite: true, side: THREE.DoubleSide,
    });
    // Shared uniform objects (not copies), so one update reaches every style.
    Object.assign(material.uniforms, shared);
    material.customProgramCacheKey = () => 'gamesystems-water-surface';
    materials.set(style, material);
    return material;
  }

  let tier = quality;
  const tiles = [];
  const budgets = () => world.budgets;

  function buildGeometry(body, x0, z0, x1, z1, step) {
    const nx = Math.max(1, Math.ceil((x1 - x0) / step)), nz = Math.max(1, Math.ceil((z1 - z0) / step));
    const cols = nx + 1, rows = nz + 1;
    const count = cols * rows + 2 * (cols + rows);   // grid + skirt ring
    const pos = new Float32Array(count * 3), bed = new Float32Array(count), mod = new Float32Array(count), skirt = new Float32Array(count);
    let v = 0;
    const put = (x, z, s) => {
      pos[v * 3] = x; pos[v * 3 + 1] = body.level; pos[v * 3 + 2] = z;
      bed[v] = body.bed.height(x, z);
      mod[v] = world.modulation(x, z, body.id);
      skirt[v] = s;
      return v++;
    };
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) put(Math.min(x1, x0 + c * step), Math.min(z1, z0 + r * step), 0);
    const index = [];
    for (let r = 0; r < nz; r++) for (let c = 0; c < nx; c++) {
      const i = r * cols + c;
      index.push(i, i + cols, i + 1, i + 1, i + cols, i + cols + 1);
    }
    // Skirts: a strip hanging 1 m under each edge hides cracks between neighbouring LODs.
    const edge = (list) => {
      const start = v;
      for (const i of list) put(pos[i * 3], pos[i * 3 + 2], 1);
      for (let k = 0; k + 1 < list.length; k++) index.push(list[k], start + k, list[k + 1], list[k + 1], start + k, start + k + 1);
    };
    edge(Array.from({ length: cols }, (_, c) => c));
    edge(Array.from({ length: cols }, (_, c) => nz * cols + (nx - c)));
    edge(Array.from({ length: rows }, (_, r) => (nz - r) * cols));
    edge(Array.from({ length: rows }, (_, r) => r * cols + nx));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, v * 3), 3));
    g.setAttribute('aBed', new THREE.BufferAttribute(bed.subarray(0, v), 1));
    g.setAttribute('aMod', new THREE.BufferAttribute(mod.subarray(0, v), 1));
    g.setAttribute('aSkirt', new THREE.BufferAttribute(skirt.subarray(0, v), 1));
    g.setIndex(index);
    const margin = 4;
    g.boundingBox = new THREE.Box3(new THREE.Vector3(x0 - margin, body.level - margin - 1, z0 - margin), new THREE.Vector3(x1 + margin, body.level + margin, z1 + margin));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    return g;
  }

  // Tiles per body; a tile whose bed is above the still level everywhere (dry land inside the shape) is skipped.
  for (const body of world.bodies) {
    const [bx0, bz0, bx1, bz1] = body.shape.bounds;
    const size = Math.max(bx1 - bx0, bz1 - bz0) <= tile * 1.2 ? Math.max(bx1 - bx0, bz1 - bz0) + 0.01 : tile;
    for (let z = bz0; z < bz1 - 1e-6; z += size) for (let x = bx0; x < bx1 - 1e-6; x += size) {
      const x1 = Math.min(bx1, x + size), z1 = Math.min(bz1, z + size);
      let wet = false;
      for (let j = 0; j <= 6 && !wet; j++) for (let i = 0; i <= 6 && !wet; i++) {
        const sx = x + (x1 - x) * i / 6, sz = z + (z1 - z) * j / 6;
        if (body.shape.contains(sx, sz) && body.bed.height(sx, sz) < body.level + 0.6) wet = true;
      }
      if (!wet) continue;
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), materialFor(body.style));
      mesh.name = `Water:${body.id}`;
      mesh.matrixAutoUpdate = false;
      mesh.renderOrder = 2;
      const t = { body, x0: x, z0: z, x1, z1, mesh, lods: [null, null, null], lod: -1, cx: (x + x1) / 2, cz: (z + z1) / 2, half: Math.hypot(x1 - x, z1 - z) / 2 };
      tiles.push(t);
      group.add(mesh);
    }
  }
  if (tiles.length) {
    // The first tile drawn in a frame reads the viewport and the camera's pixel angle (wave filter) and, on mid / high,
    // copies the frame behind the water for refraction.
    let copiedFrame = -1, viewFrame = -1, frameId = 0;
    const size = new THREE.Vector2();
    for (const t of tiles) {
      t.mesh.onBeforeRender = (renderer, _scene, cam) => {
        if (viewFrame !== frameId) {
          viewFrame = frameId;
          renderer.getDrawingBufferSize(size);
          shared.uViewport.value.set(size.x, size.y);
          const fy = cam?.isPerspectiveCamera ? cam.projectionMatrix.elements[5] : 0;
          if (fy > 0 && size.y > 0) shared.uFilter.value.w = 2 / (fy * size.y);
        }
        if (shared.uTier.value.w < 0.5 || copiedFrame === frameId) return;
        copiedFrame = frameId;
        if (sceneTexture.image.width !== size.x || sceneTexture.image.height !== size.y) {
          sceneTexture.image.width = size.x; sceneTexture.image.height = size.y;
          sceneTexture.dispose();
        }
        renderer.copyFramebufferToTexture(sceneTexture);
        shared.uScene.value = sceneTexture;
      };
    }
    group.userData.nextFrame = () => { frameId++; };
  }

  const coarse = () => spacing[tier] ?? 1;
  function geometryFor(t, lod) {
    if (!t.lods[lod]) t.lods[lod] = buildGeometry(t.body, t.x0, t.z0, t.x1, t.z1, coarse() * lodFactor[lod]);
    return t.lods[lod];
  }
  // Start every tile at its coarsest LOD (cheap), so nothing is ever missing.
  for (const t of tiles) { t.mesh.geometry = geometryFor(t, 2); t.lod = 2; }

  function applyTier() {
    const b = budgets();
    shared.uTier.value.set(b.detailNormals, b.foam, b.ripples, b.refraction);
    shared.uFilter.value.x = coarse();
    for (const m of materials.values()) m.uniforms.uTier2.value.x = b.sparkle;
  }
  applyTier();

  let lastCamera = null;
  const counters = { builds: 0 };
  function update(camera, dt = 0) {
    lastCamera = camera;
    group.userData.nextFrame?.();
    world.waveUniforms(world.time, wavesA, wavesB);
    let ampSum = 0;
    for (let i = 0; i < MAX_WAVES; i++) ampSum += wavesB[i * 4];
    shared.uAmpSum.value = ampSum;
    shared.uTime.value = world.time % 3600;
    shared.uRain.value = world.rain;
    const [wx, wz] = world.wind;
    const ws = Math.hypot(wx, wz);
    shared.uWind.value = ws;
    if (ws > 0.01) shared.uWindDir.value.set(wx / ws, wz / ws);
    // Rings: the newest disturbances near the camera.
    const list = world.disturbances;
    let n = 0;
    for (let i = list.length - 1; i >= 0 && n < MAX_RINGS; i--) {
      const d = list[i];
      const age = world.time - d.time;
      if (age < 0 || age > d.life) continue;
      if (camera && Math.hypot(d.x - camera.position.x, d.z - camera.position.z) > 120) continue;
      ringA[n].set(d.x, d.z, age, d.life);
      ringB[n].set(d.radius, d.strength, d.vx, d.vz);
      n++;
    }
    shared.uRingCount.value = n;
    if (camera) {
      // LOD per tile from the camera's horizontal distance; build at most a few geometries per frame.
      const started = typeof performance !== 'undefined' ? performance.now() : 0;
      let built = 0;
      for (const t of tiles) {
        const d = Math.max(0, Math.hypot(t.cx - camera.position.x, t.cz - camera.position.z) - t.half);
        const want = d < lodDistance[0] ? 0 : d < lodDistance[1] ? 1 : 2;
        if (want === t.lod) continue;
        if (!t.lods[want]) {
          const now = typeof performance !== 'undefined' ? performance.now() : 0;
          if (built > 0 && now - started > buildBudgetMs) continue;
          built++; counters.builds++;
        }
        t.mesh.geometry = geometryFor(t, want);
        t.lod = want;
        if (t.stale && t.stale !== t.mesh.geometry) { t.stale.dispose(); t.stale = null; }
      }
    }
    void dt;
  }

  function setQuality(next) {
    if (next !== tier) {
      tier = next;
      // New vertex spacing: every LOD is rebuilt lazily within the frame budget; the geometry in use stays until replaced.
      for (const t of tiles) {
        for (let i = 0; i < 3; i++) { const g = t.lods[i]; if (g && g !== t.mesh.geometry) g.dispose(); t.lods[i] = null; }
        t.stale = t.mesh.geometry;
        t.lod = -1;
      }
    }
    applyTier();
  }

  return {
    group, materials, uniforms: shared, tiles,
    update, setQuality, applyTier,
    get camera() { return lastCamera; },
    /** Sun direction (towards the sun), sun colour, sky zenith and horizon colours (linear, THREE.Color or hex). */
    setLighting({ sunDirection, sunColor, sky, horizon } = {}) {
      if (sunDirection) shared.uSunDir.value.set(sunDirection[0] ?? sunDirection.x, sunDirection[1] ?? sunDirection.y, sunDirection[2] ?? sunDirection.z).normalize();
      if (sunColor !== undefined) shared.uSunColor.value.set(sunColor);
      if (sky !== undefined) shared.uSky.value.set(sky);
      if (horizon !== undefined) shared.uHorizon.value.set(horizon);
    },
    setUnderwater(on) { for (const m of materials.values()) m.uniforms.uTier2.value.y = on ? 1 : 0; },
    stats() {
      let vertices = 0;
      for (const t of tiles) vertices += t.mesh.geometry.attributes.position?.count ?? 0;
      return { tiles: tiles.length, builds: counters.builds, vertices };
    },
    dispose() {
      for (const t of tiles) { for (const g of t.lods) g?.dispose(); group.remove(t.mesh); }
      for (const m of materials.values()) m.dispose();
      sceneTexture.dispose(); blank.dispose();
      scene?.remove(group);
    },
  };
}
