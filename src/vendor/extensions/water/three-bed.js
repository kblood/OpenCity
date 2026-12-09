// three.js beds and shores: meshes of a body's bed over a rectangle, and a MeshStandardMaterial hook that adds the
// wet-sand band above the waterline (darker, glossier, moving with a slow swash), an optional bank colour above it (a
// park pond's lawn), depth darkening under water and, on the high tier, animated caustics. Uniform-only after the first compile; every bed material shares one program.
const VERTEX_PARS = /* glsl */`
varying vec3 vBedWorld;
`;
const VERTEX_MAIN = /* glsl */`
vBedWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;
const FRAGMENT_PARS = /* glsl */`
varying vec3 vBedWorld;
uniform float uBedLevel;
uniform float uBedTime;
uniform float uBedSwell;
uniform float uBedSwellScale;
uniform float uBedWetBand;
uniform float uBedWetDarken;
uniform float uBedCaustics;
uniform float uBedCausticScale;
uniform float uBedTintDepth;
uniform vec3 uBedSun;
uniform float uBedTint;
uniform vec3 uBedWaterTint;
uniform vec3 uBedBank;
uniform float uBedBankOn;
uniform float uBedRainWet;
float bedHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float bedCells(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  float d = 1.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 o = vec2(bedHash(i + g), bedHash(i + g + 7.31));
    o = 0.5 + 0.45 * sin(uBedTime * 0.9 + 6.2831 * o);
    d = min(d, length(g + o - f));
  }
  return d;
}
`;
const FRAGMENT_COLOR = /* glsl */`
float bedSwell = uBedSwell * uBedSwellScale;
float bedSwash = bedSwell * (0.6 + 0.4 * sin(uBedTime * 0.7 + vBedWorld.x * 0.11 + vBedWorld.z * 0.07));
float bedAbove = vBedWorld.y - (uBedLevel + bedSwash);
float bedWet = 1.0 - smoothstep(0.0, uBedWetBand + bedSwell, bedAbove);
float bedUnder = clamp(-bedAbove, 0.0, 40.0);
// the bank turns to its own colour per pixel at the waterline, so the edge follows the bed's contour, not the mesh; it runs
// a hand's depth under the water (drowned grass), so the margin is wet grass, not a band of bare bed drawn round the water
diffuseColor.rgb = mix(diffuseColor.rgb, uBedBank, uBedBankOn * smoothstep(-0.14, 0.02, bedAbove));
// and darkens in the rain as the lawn round it does (the weather's wet surfaces: a third at full wetness)
diffuseColor.rgb *= 1.0 - 0.34 * uBedRainWet * uBedBankOn * smoothstep(-0.02, 0.1, bedAbove);
diffuseColor.rgb *= mix(1.0, uBedWetDarken, bedWet);
diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * uBedWaterTint, uBedTint * smoothstep(0.0, uBedTintDepth, bedUnder));
`;
const FRAGMENT_ROUGH = /* glsl */`
roughnessFactor = mix(roughnessFactor, 0.28, bedWet * step(0.0, bedAbove + 0.05));
`;
const FRAGMENT_EMISSIVE = /* glsl */`
if (uBedCaustics * uBedCausticScale > 0.0 && bedAbove < 0.0) {
  vec2 cp = vBedWorld.xz * 0.55;
  float c = pow(1.0 - bedCells(cp), 6.0) + 0.6 * pow(1.0 - bedCells(cp * 1.7 + 3.1), 6.0);
  totalEmissiveRadiance += uBedSun * c * uBedCaustics * uBedCausticScale * exp(-bedUnder * 0.22) * smoothstep(0.0, 0.3, bedUnder);
}
`;

/**
 * Patches a MeshStandardMaterial (or Physical) into a bed / shore material for a body with still level `level`.
 * Shared uniforms (time, swell, caustics, sun, rain wetness) are updated by update(world), setSun and setRainWetness;
 * per-material: level, tints and `swell`, the share of the sea's swell that reaches this shore (1 on a beach, a body's
 * exposure for a pond: its bank stays dry),
 * `bank`, a colour the bed turns to just above the waterline (a lawn round a pond; null keeps the bed's own colour),
 * `caustics`, this bed's share of the tier's caustics (murky water lets little sunlight pattern through), and
 * `tintDepth`, the depth (m) at which the bed has taken the water's tint in full (less for a murky pond).
 */
export function createBedMaterials({ THREE, world }) {
  const shared = {
    uBedTime: { value: 0 }, uBedSwell: { value: 0.05 }, uBedCaustics: { value: 0 }, uBedSun: { value: new THREE.Color(1, 0.97, 0.9) },
    uBedRainWet: { value: 0 },
  };
  const made = [];
  let caustics = 0, sunStrength = 1;
  function apply(material, { level, wetBand = 0.45, wetDarken = 0.58, tint = 0.35, waterTint = '#7fb2a8', swell = 1, bank = null,
    caustics: causticScale = 1, tintDepth = 3 } = {}) {
    if (!Number.isFinite(level)) throw new RangeError('bed material needs the still level');
    const own = {
      uBedLevel: { value: level }, uBedWetBand: { value: wetBand }, uBedWetDarken: { value: wetDarken },
      uBedSwellScale: { value: Math.min(1, Math.max(0, swell)) },
      uBedTint: { value: tint }, uBedWaterTint: { value: new THREE.Color(waterTint) },
      uBedBank: { value: new THREE.Color(bank ?? '#000000') }, uBedBankOn: { value: bank === null ? 0 : 1 },
      uBedCausticScale: { value: Math.min(1, Math.max(0, causticScale)) }, uBedTintDepth: { value: Math.max(0.1, tintDepth) },
    };
    material.userData.waterBed = own;
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      previous?.call(material, shader, renderer);
      Object.assign(shader.uniforms, shared, own);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
        .replace('#include <project_vertex>', `#include <project_vertex>\n${VERTEX_MAIN}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
        .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAGMENT_COLOR}`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${FRAGMENT_ROUGH}`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${FRAGMENT_EMISSIVE}`);
    };
    const key = material.customProgramCacheKey?.bind(material);
    material.customProgramCacheKey = () => `gamesystems-water-bed|${key ? key() : ''}`;
    material.needsUpdate = true;
    made.push(material);
    return material;
  }
  return {
    apply,
    materials: made,
    setQuality() { caustics = world.budgets.caustics; },
    setSun(strength = 1, color = null) { sunStrength = strength; if (color) shared.uBedSun.value.set(color); },
    /** How rain-wet the ground is (0..1, as the game's lawn shader has it): a bed's bank darkens with it. */
    setRainWetness(wetness = 0) { shared.uBedRainWet.value = Math.min(1, Math.max(0, wetness)); },
    update() {
      shared.uBedTime.value = world.time % 3600;
      shared.uBedSwell.value = Math.min(0.6, 0.04 + world.seaState.hs * 0.18);
      shared.uBedCaustics.value = caustics * sunStrength * 0.55;
    },
  };
}

/**
 * Mesh of a body's bed over the rectangle [x0, z0] - [x1, z1] at `step` metres (a flat or planar bed needs only a coarse
 * step; a bowl or grid bed its own cell size). Normals come from the bed function so slopes light correctly.
 */
export function createBedGeometry({ THREE, world, body: bodyId, min, max, step = 4, bottom = null }) {
  const body = typeof bodyId === 'string' ? world.body(bodyId) : bodyId;
  if (!body) throw new RangeError(`Unknown water body: ${bodyId}`);
  const [x0, z0] = min, [x1, z1] = max;
  const nx = Math.max(1, Math.ceil((x1 - x0) / step)), nz = Math.max(1, Math.ceil((z1 - z0) / step));
  const cols = nx + 1, rows = nz + 1;
  const pos = new Float32Array(cols * rows * 3), nrm = new Float32Array(cols * rows * 3);
  const h = (x, z) => { const y = body.bed.height(x, z); return bottom === null ? y : Math.max(bottom, y); };
  const e = Math.min(step, 0.5);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = Math.min(x1, x0 + c * step), z = Math.min(z1, z0 + r * step), i = r * cols + c;
    pos[i * 3] = x; pos[i * 3 + 1] = h(x, z); pos[i * 3 + 2] = z;
    const dx = (h(x + e, z) - h(x - e, z)) / (2 * e), dz = (h(x, z + e) - h(x, z - e)) / (2 * e);
    const l = Math.hypot(dx, 1, dz);
    nrm[i * 3] = -dx / l; nrm[i * 3 + 1] = 1 / l; nrm[i * 3 + 2] = -dz / l;
  }
  const index = [];
  for (let r = 0; r < nz; r++) for (let c = 0; c < nx; c++) {
    const i = r * cols + c;
    index.push(i, i + cols, i + 1, i + 1, i + cols, i + cols + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setIndex(index);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}
