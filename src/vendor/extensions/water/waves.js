// Gerstner wave model shared by the simulation and the renderer.
//
// A fixed set of waves (seeded directions, wavelengths and phase offsets) is created once. Weather only changes the
// amplitudes, which ease towards a wind-driven target, so the phases never jump and the surface stays continuous when the
// wind turns or strengthens. Every wave is used on every quality tier: tiers change how the surface is drawn (mesh detail,
// normal detail, foam, reflections), never the displaced surface, so a body floats the same on every tier.
//
// Surface at rest point p0 = (x0, z0), local modulation m (exposure x shoreline attenuation, 0..1):
//   theta_i  = k_i (d_i . p0) - phase_i(t),          phase_i(t) = (omega_i t + phi_i) mod 2 pi   (deep-water dispersion)
//   P(p0)    = p0 + m sum_i s_i d_i cos(theta_i)      horizontal (Gerstner: points gather under the crests)
//   y(p0)    = level + m sum_i a_i sin(theta_i)
//   normal   = normalize(-m sum k a d_x cos, 1 - m sum k s sin, -m sum k a d_z cos)
// A query at a world (x, z) inverts P with a fixed number of Newton steps (deterministic; error well below a millimetre).
// The phase is reduced modulo 2 pi in double precision here and handed to the shader as a uniform, so the GPU never sees a
// large time value and the CPU and GPU evaluate the same expression.
import { createRng, subSeed } from './rng.js';

export const TAU = Math.PI * 2;
export const GRAVITY = 9.81;
export const MAX_WAVES = 12;
const NEWTON_STEPS = 3;
const MAX_STEEPNESS = 0.78;   // sum k s: keeps the Gerstner surface free of loops, so the inversion converges

/**
 * Wave set: `count` waves with wavelengths spread geometrically from `minWavelength` to `maxWavelength` (metres), directions
 * spread round the compass by the golden angle, random phase offsets. Deterministic for a seed.
 */
export function createWaveSet({ seed = 1, count = MAX_WAVES, minWavelength = 6, maxWavelength = 120, gravity = GRAVITY } = {}) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_WAVES) throw new RangeError(`count must be 1..${MAX_WAVES}`);
  if (!(minWavelength > 0) || !(maxWavelength >= minWavelength)) throw new RangeError('wavelengths must be positive and ordered');
  const rng = createRng(subSeed(seed, 'waves'));
  const waves = [];
  const turn = rng.next() * TAU;
  for (let i = 0; i < count; i++) {
    const f = count === 1 ? 0 : i / (count - 1);
    const wavelength = minWavelength * (maxWavelength / minWavelength) ** f * (0.94 + 0.12 * rng.next());
    const angle = turn + i * 2.399963229728653 + (rng.next() - 0.5) * 0.3;
    const k = TAU / wavelength;
    waves.push({ wavelength, k, omega: Math.sqrt(gravity * k), dx: Math.cos(angle), dz: Math.sin(angle), phi: rng.next() * TAU });
  }
  return Object.freeze(waves.map(Object.freeze));
}

/**
 * Sea state for a wind: significant wave height (open water) and the per-wave amplitude targets. Pierson-Moskowitz shaped
 * energy over the fixed wavelengths with a cos^2 spread around the downwind direction, plus a small floor so a calm day
 * still has a long, low swell from `swellAngle`.
 */
export function seaStateTargets(waves, windX, windZ, { heightScale = 1, out = null, swellAngle = 0 } = {}) {
  const n = waves.length;
  const target = out ?? { a: new Float64Array(n), s: new Float64Array(n), hs: 0, peak: 0 };
  const speed = Math.hypot(windX, windZ);
  const calm = speed < 0.05;
  const wx = calm ? Math.cos(swellAngle) : windX / speed, wz = calm ? Math.sin(swellAngle) : windZ / speed;
  const u = Math.max(speed, 2.2);
  const hs = Math.min(3, 0.06 + 0.011 * u * u) * heightScale;
  // Peak wavelength of a developed sea grows with U^2; clamp to the set so there is always energy on a few waves.
  const peak = Math.min(waves.at(-1).wavelength * 0.8, Math.max(waves[0].wavelength * 1.6, 0.6 * u * u));
  const omegaP = Math.sqrt(GRAVITY * TAU / peak);
  let total = 0;
  const weight = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = waves[i];
    const r = omegaP / w.omega;
    const spectrum = Math.exp(-1.25 * r ** 4) * r ** 5;   // PM shape, relative to the peak
    const c = Math.max(0, w.dx * wx + w.dz * wz);
    weight[i] = spectrum * (c * c + 0.06);               // log-spaced bins: energy per bin ~ S(omega) omega
    total += weight[i];
  }
  const variance = (hs / 4) ** 2;
  const chop = Math.min(1, 0.55 + 0.035 * speed);
  let steep = 0;
  for (let i = 0; i < n; i++) {
    const a = total > 0 ? Math.sqrt(2 * variance * weight[i] / total) : 0;
    target.a[i] = a;
    target.s[i] = a * chop;
    steep += waves[i].k * target.s[i];
  }
  if (steep > MAX_STEEPNESS) for (let i = 0; i < n; i++) target.s[i] *= MAX_STEEPNESS / steep;
  target.hs = hs;
  target.peak = peak;
  return target;
}

/** Phases at time t, reduced modulo 2 pi in double precision. */
export function wavePhases(waves, t, out = new Float64Array(waves.length)) {
  for (let i = 0; i < waves.length; i++) {
    const p = (waves[i].omega * t + waves[i].phi) % TAU;
    out[i] = p < 0 ? p + TAU : p;
  }
  return out;
}

/**
 * Displacement at a rest point. Writes [dx, dy, dz] (dy is the height above the still level) into `out` and returns it.
 * `amp` and `side` are the current vertical and horizontal amplitudes, `phase` from wavePhases, `m` the local modulation.
 */
export function displaceAt(waves, amp, side, phase, x0, z0, m, out) {
  let dx = 0, dy = 0, dz = 0;
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    const th = w.k * (w.dx * x0 + w.dz * z0) - phase[i];
    const c = Math.cos(th), s = Math.sin(th);
    dx += side[i] * w.dx * c;
    dz += side[i] * w.dz * c;
    dy += amp[i] * s;
  }
  out[0] = m * dx; out[1] = m * dy; out[2] = m * dz;
  return out;
}

/** Surface normal at a rest point (unit vector into out[0..2]). */
export function normalAt(waves, amp, side, phase, x0, z0, m, out, offset = 0) {
  let nx = 0, ny = 1, nz = 0;
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    const th = w.k * (w.dx * x0 + w.dz * z0) - phase[i];
    const c = Math.cos(th), s = Math.sin(th);
    const ka = w.k * amp[i] * m;
    nx -= w.dx * ka * c;
    nz -= w.dz * ka * c;
    ny -= w.k * side[i] * m * s;
  }
  const l = Math.hypot(nx, ny, nz) || 1;
  out[offset] = nx / l; out[offset + 1] = ny / l; out[offset + 2] = nz / l;
  return out;
}

/**
 * Finds the rest point whose displaced position lands on world (x, z): Newton on P(p0) = (x, z) with the analytic
 * Jacobian (the modulation gradient is left out; it is small and only slows the last digits). `modulation(x0, z0)` gives m.
 * Writes [x0, z0, m] into out.
 */
export function invertAt(waves, amp, side, phase, x, z, modulation, out) {
  let x0 = x, z0 = z, m = modulation(x0, z0);
  for (let step = 0; step < NEWTON_STEPS; step++) {
    let px = x0, pz = z0, j00 = 1, j01 = 0, j11 = 1;
    for (let i = 0; i < waves.length; i++) {
      const w = waves[i];
      const th = w.k * (w.dx * x0 + w.dz * z0) - phase[i];
      const c = Math.cos(th), s = Math.sin(th);
      const h = side[i] * m;
      px += h * w.dx * c;
      pz += h * w.dz * c;
      const g = -h * w.k * s;
      j00 += g * w.dx * w.dx; j01 += g * w.dx * w.dz; j11 += g * w.dz * w.dz;
    }
    const ex = px - x, ez = pz - z;
    const det = j00 * j11 - j01 * j01;
    if (Math.abs(det) < 1e-6) { x0 -= ex; z0 -= ez; }
    else { x0 -= (j11 * ex - j01 * ez) / det; z0 -= (j00 * ez - j01 * ex) / det; }
    m = modulation(x0, z0);
  }
  out[0] = x0; out[1] = z0; out[2] = m;
  return out;
}

/**
 * Render-side wave filter (the physics never uses it). A wave is drawn at full strength while the vertex spacing stays
 * under FILTER_SPACING[0] of its wavelength and the pixel footprint along its direction under FILTER_PIXEL[0], and it fades
 * out before either reaches the second value, so far water never shows the moire of waves the mesh or the pixels cannot
 * carry. The displacement uses the spacing weight only (silhouettes stay); the normal uses the smaller of the two. With
 * every tier's near spacing under 0.3 x the shortest wavelength the weights there are exactly 1: near the camera the drawn
 * surface is the queried one.
 */
export const FILTER_SPACING = Object.freeze([0.3, 0.5]);
export const FILTER_PIXEL = Object.freeze([0.18, 0.42]);
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Weights of one wave: { displacement, normal } for a vertex spacing and a pixel footprint along the wave (m). */
export function waveWeight(wavelength, spacing, footprint = 0) {
  const displacement = 1 - smoothstep(FILTER_SPACING[0] * wavelength, FILTER_SPACING[1] * wavelength, spacing);
  return { displacement, normal: Math.min(displacement, 1 - smoothstep(FILTER_PIXEL[0] * wavelength, FILTER_PIXEL[1] * wavelength, footprint)) };
}

/**
 * GLSL for the renderer: the same expressions as displaceAt / normalAt (waterDisplace), and the filtered form the water
 * surface draws (waterDisplaceFiltered, weights as waveWeight). Uniforms:
 *   uniform vec4 uWaveA[WATER_WAVES];   // dir.x, dir.z, k, phase (phase reduced mod 2 pi on the CPU)
 *   uniform vec4 uWaveB[WATER_WAVES];   // amplitude, horizontal amplitude, 0, 0
 * Define WATER_WAVES before including.
 */
export const WAVES_GLSL = /* glsl */`
uniform vec4 uWaveA[WATER_WAVES];
uniform vec4 uWaveB[WATER_WAVES];
vec3 waterDisplace(vec2 p0, float m, out vec3 normal) {
  vec3 d = vec3(0.0);
  vec3 n = vec3(0.0, 1.0, 0.0);
  for (int i = 0; i < WATER_WAVES; i++) {
    vec4 A = uWaveA[i];
    vec4 B = uWaveB[i];
    float th = A.z * dot(A.xy, p0) - A.w;
    float c = cos(th), s = sin(th);
    d.x += B.y * A.x * c;
    d.z += B.y * A.y * c;
    d.y += B.x * s;
    float ka = A.z * B.x * m;
    n.x -= A.x * ka * c;
    n.z -= A.y * ka * c;
    n.y -= A.z * B.y * m * s;
  }
  normal = normalize(n);
  return d * m;
}
// Render filter (waveWeight below): the displacement keeps the waves the vertices can carry, the normal also drops the
// ones the pixels cannot. viewH: horizontal unit direction from the camera; along / across: pixel footprint (m).
float waterWaveWeight(float wavelength, float edge0, float edge1, float size) {
  return 1.0 - smoothstep(edge0 * wavelength, edge1 * wavelength, size);
}
// lost: the slope variance of the waves the pixels could resolve but the mesh cannot carry (dropped from the normal by
// the spacing filter alone). A coarse mesh is otherwise flatter than the sea it stands for, and flat water at a grazing
// angle mirrors the pale horizon: a coarse tier's sea whitened from tens of metres out.
vec3 waterDisplaceFiltered(vec2 p0, float m, float spacing, vec2 viewH, float along, float across, out vec3 normal, out float lost) {
  vec3 d = vec3(0.0);
  vec3 n = vec3(0.0, 1.0, 0.0);
  lost = 0.0;
  for (int i = 0; i < WATER_WAVES; i++) {
    vec4 A = uWaveA[i];
    vec4 B = uWaveB[i];
    float wavelength = 6.2831853 / max(A.z, 1e-4);
    float c2 = dot(A.xy, viewH);
    c2 *= c2;
    float footprint = sqrt(c2 * along * along + (1.0 - c2) * across * across);
    float wd = waterWaveWeight(wavelength, ${FILTER_SPACING[0].toFixed(3)}, ${FILTER_SPACING[1].toFixed(3)}, spacing);
    float wp = waterWaveWeight(wavelength, ${FILTER_PIXEL[0].toFixed(3)}, ${FILTER_PIXEL[1].toFixed(3)}, footprint);
    float wn = min(wd, wp);
    float th = A.z * dot(A.xy, p0) - A.w;
    float c = cos(th), s = sin(th);
    d.x += wd * B.y * A.x * c;
    d.z += wd * B.y * A.y * c;
    d.y += wd * B.x * s;
    float ka = wn * A.z * B.x * m;
    n.x -= A.x * ka * c;
    n.z -= A.y * ka * c;
    n.y -= wn * A.z * B.y * m * s;
    float slope = A.z * B.x * m;
    lost += 0.5 * (wp * wp - wn * wn) * slope * slope;
  }
  normal = normalize(n);
  return d * m;
}
vec3 waterDisplaceFiltered(vec2 p0, float m, float spacing, vec2 viewH, float along, float across, out vec3 normal) {
  float lost;
  return waterDisplaceFiltered(p0, m, spacing, viewH, along, across, normal, lost);
}
`;
