// Sky kit core: engine-free maths for a time-of-day sky and the light that comes from it. No THREE, no DOM: the three.js
// layers (three-dome.js, three-env.js) and the tests use the same numbers.
//
//   lightingPreset(name)            the light budget: sun at noon, skylight by day and by night, moon, exposure
//   skyLighting(state, preset)      this frame's intensities for sun, skylight (hemisphere), moon, ambient, exposure and
//                                   the environment map, from the sun's height, the cloud cover and the storm level
//   skyIrradiance(colours)          what a sky of those colours gives an upward surface (for the environment's share)
//   envSignature / envChanged       when a baked environment map is stale enough to bake again
//   SKY_FEATURES                    what each quality tier draws (MINIMAL: the gradient only)

const clamp01 = x => Math.max(0, Math.min(1, x));
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;

/**
 * Light budgets. Intensities are three.js units (physically based lights, ACES tone mapping):
 *   sun          directional light at a high clear-sky sun
 *   skyDay       hemisphere (skylight) intensity in full daylight under a clear sky
 *   skyNight     the same at night (moonlit sky and the city's glow)
 *   cloudSky     share of skyDay that overcast removes (an overcast sky is dimmer overall, but it is ALL the light)
 *   moon         directional moonlight on a clear night
 *   ambient      flat night floor so unlit sides never go fully black, and its daytime remainder
 *   exposure     tone-mapping exposure by day and by night
 *   envFill      share of the skylight an environment map carries when there is one (the rest stays on the hemisphere)
 *   envMin/Max   clamp on the environment intensity (it also scales the reflections)
 * 'realistic' is a clear sun against a dim sky: shadow sides read at about a quarter of the sunlit ones. 'legacy' is the
 * flat look OpenCity had until LOOK-1 (hemisphere 2.15 against a 2.5 sun), kept for A/B runs.
 */
export const LIGHTING_PRESETS = Object.freeze({
  realistic: Object.freeze({ sun: 3.8, skyDay: 1.0, skyNight: 0.2, cloudSky: 0.25, stormSky: 0.2, moon: 0.45, moonCloud: 0.3,
    ambientNight: 0.08, ambientDay: 0.0, exposureDay: 1.06, exposureNight: 1.0, envFill: 0.7, envMin: 0.3, envMax: 1.6 }),
  legacy: Object.freeze({ sun: 2.5, skyDay: 2.15, skyNight: 0.42, cloudSky: 0.265, stormSky: 0.093, moon: 0.53, moonCloud: 0.29,
    ambientNight: 0.15, ambientDay: 0.03, exposureDay: 1.12, exposureNight: 0.92, envFill: 0, envMin: 0, envMax: 0 }),
});

export function lightingPreset(name = 'realistic') {
  const preset = typeof name === 'object' && name ? name : LIGHTING_PRESETS[name];
  if (!preset) throw new RangeError(`Unknown lighting preset "${name}" (${Object.keys(LIGHTING_PRESETS).join(', ')})`);
  return preset;
}

/**
 * This frame's light. state: { sunHeight: sin of the sun's elevation (-1..1), sunlight: 0..1 share of the direct sun the
 * weather lets through (1 clear), cloudCover 0..1, stormLevel 0..1, envIrradiance: skyIrradiance() of the baked
 * environment (omit or 0: no environment map) }. Returns { sun, sky, moon, ambient, exposure, environment, daylight }.
 */
export function skyLighting(state = {}, preset = 'realistic') {
  const p = lightingPreset(preset);
  const { sunHeight = 1, sunlight = 1, cloudCover = 0, stormLevel = 0, envIrradiance = 0 } = state;
  const daylight = smooth(-0.18, 0.24, sunHeight);
  // The sun reaches full strength some 25 degrees up; under the horizon it is gone.
  const sun = p.sun * smooth(-0.02, 0.42, sunHeight) * clamp01(sunlight);
  const skyAll = mix(p.skyNight, p.skyDay * (1 - cloudCover * p.cloudSky - stormLevel * p.stormSky), daylight);
  const moon = (1 - daylight) * Math.max(0, p.moon - cloudCover * p.moonCloud);
  const ambient = mix(p.ambientNight, p.ambientDay, daylight);
  const exposure = mix(p.exposureNight, p.exposureDay, daylight);
  // With an environment map most of the skylight comes from it (directional: blue from above, the ground's from below);
  // the hemisphere keeps the rest. Hemisphere intensity I gives a white surface I / pi; an environment of upward
  // irradiance E (radiance-weighted, see skyIrradiance) at intensity k gives k * E.
  let environment = 0, sky = skyAll;
  if (envIrradiance > 0 && p.envFill > 0) {
    const want = skyAll * p.envFill / Math.PI;
    environment = Math.max(p.envMin, Math.min(p.envMax, want / envIrradiance));
    sky = Math.max(0, skyAll - environment * envIrradiance * Math.PI);
  }
  return { sun, sky, moon, ambient, exposure, environment, daylight };
}

const luminance = c => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/**
 * Cosine-weighted radiance an upward-facing surface sees from a sky drawn by three-dome.js with these linear colours
 * ({ zenith, sky, horizon, ground } as {r, g, b}) and cloud cover (clouds take the sky towards `cloud`, default grey of
 * the horizon). The weights are the dome's gradient integrated over the upper hemisphere; good to a few per cent.
 */
export function skyIrradiance({ zenith, sky, horizon, cloud = null }, cloudCover = 0) {
  let e = 0.18 * luminance(horizon) + 0.42 * luminance(sky) + 0.40 * luminance(zenith);
  if (cloud && cloudCover > 0) e = mix(e, luminance(cloud), 0.85 * clamp01(cloudCover));
  return Math.max(1e-4, e);
}

/** What each tier draws on the dome. Clouds are noise octaves (0: none). The environment bake size (0: no env map). */
export const SKY_FEATURES = Object.freeze({
  HIGH: Object.freeze({ sun: true, moon: true, stars: true, clouds: 4, envSize: 128, envFaces: 1 }),
  MEDIUM: Object.freeze({ sun: true, moon: true, stars: true, clouds: 3, envSize: 128, envFaces: 1 }),
  LOW: Object.freeze({ sun: true, moon: true, stars: true, clouds: 3, envSize: 64, envFaces: 2 }),
  MINIMAL: Object.freeze({ sun: false, moon: false, stars: false, clouds: 0, envSize: 0, envFaces: 0 }),
});

export const skyFeatures = tier => SKY_FEATURES[String(tier).toUpperCase()] ?? SKY_FEATURES.HIGH;

/**
 * The state an environment bake depends on, as plain numbers: sun and moon direction, the four sky colours, cloud
 * cover, night. state: { sunDirection, moonDirection ({x, y, z}), zenith, sky, horizon, ground ({r, g, b}), cloudCover, night }.
 */
export function envSignature(state) {
  const v = d => (d ? [d.x, d.y, d.z] : [0, 1, 0]);
  const c = k => (state[k] ? [state[k].r, state[k].g, state[k].b] : [0, 0, 0]);
  return [...v(state.sunDirection), ...v(state.moonDirection), ...c('zenith'), ...c('sky'), ...c('horizon'), ...c('ground'),
    state.cloudCover ?? 0, state.night ?? 0];
}

/**
 * True when `next` differs from the baked `prev` enough to show: the sun moved more than `angle` radians, a sky colour
 * changed by more than `colour` (relative, on the brighter of the two, so a dark night sky is judged on its own scale),
 * or the cloud cover / night changed by more than `amount`.
 */
export function envChanged(prev, next, { angle = 0.03, colour = 0.06, amount = 0.04 } = {}) {
  if (!prev) return true;
  const dot = (o) => prev[o] * next[o] + prev[o + 1] * next[o + 1] + prev[o + 2] * next[o + 2];
  const len = (a, o) => Math.hypot(a[o], a[o + 1], a[o + 2]) || 1;
  for (const o of [0, 3]) if (dot(o) / (len(prev, o) * len(next, o)) < Math.cos(angle)) return true;
  for (let o = 6; o < 18; o += 3) {
    const scale = Math.max(len(prev, o), len(next, o), 0.02);
    if (Math.hypot(prev[o] - next[o], prev[o + 1] - next[o + 1], prev[o + 2] - next[o + 2]) / scale > colour) return true;
  }
  return Math.abs(prev[18] - next[18]) > amount || Math.abs(prev[19] - next[19]) > amount;
}
