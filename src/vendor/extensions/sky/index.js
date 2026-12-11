// GameSystems sky kit. A time-of-day sky dome, an environment map baked from it, and the lighting presets that balance
// the sun against the skylight. Reference: README.md.
//
//   core.js        engine-free: LIGHTING_PRESETS, skyLighting (this frame's light), skyIrradiance, SKY_FEATURES per tier,
//                  envSignature / envChanged (when a baked environment is stale)
//   clock.js       engine-free: the day clock, sun and moon directions, daylight/twilight/dark, lamps, street density and
//                  the clear-sky / sun / ground colours (the time-of-day maths of OpenCity's time-weather.js)
//   three-dome.js  createSkyDome({ THREE, tier }): gradient, sun disc and glow, moon, stars, one cloud layer (cloudCover)
//   three-env.js   createSkyEnvironment({ THREE, renderer, size }): scene.environment from the sky, re-baked a face a frame
export { LIGHTING_PRESETS, SKY_FEATURES, envChanged, envSignature, lightingPreset, skyFeatures, skyIrradiance, skyLighting } from './core.js';
export {
  DAY_CLOCK, GROUND_ALBEDO, GROUND_NIGHT, SKY_COLOURS, SUN_COLOURS, baseSkyColour, clockLabel, createDayClock, dayFactors, groundColour,
  hexToLinear, lampsOn, moonDirection, skyNight, smoothstep, srgbToLinear, streetDensity, sunAngle, sunColour, sunDirection, sunElevation,
  sunVisible, wrapHour,
} from './clock.js';
export { SKY_BAND_SHARPNESS, SKY_BAND_TOP, SKY_FRAGMENT, SKY_VERTEX, createSkyDome, skyDefines } from './three-dome.js';
export { createSkyEnvironment } from './three-env.js';
