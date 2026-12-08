// GameSystems water extension. Reference: docs/water_system.md.
//
//   core.js           createWaterWorld: engine-free bodies, bathymetry, wind-driven Gerstner waves, currents, queries,
//                     disturbances (wakes, splashes), capture / restore
//   waves.js          the wave model and its GLSL (one function for physics and rendering)
//   bathymetry.js     shapes (rect, ellipse, polygon) and beds (flat, plane, bowl, grid, regions, custom); bakeGrid for
//                     physics heightfields that agree with the queries exactly
//   buoyancy.js       createBuoyancy (many-point buoyancy and drag on any physics adapter), createFlooding (cars that
//                     float, flood and sink; engine-intake hook), boxPoints / capsulePoints
//   swim.js           createSwimmer: dry / wading / swimming / diving / drowning, breath, per-region soaking, events
//   swim-clips.js     SWIM_CLIPS: procedural swim, tread and dive clips in the avatar clip format (a fallback)
//   three-surface.js  createWaterSurface: one program, tiles with distance LODs, tier features as uniforms
//   three-bed.js      createBedMaterials (wet-sand band, caustics) and createBedGeometry
//   three-effects.js  createSplashes (pooled droplets), createUnderwaterOverlay, createUnderwaterBackdrop
//   three-layer.js    createWaterVisuals: all of the above in one object
import { SYSTEM_TIERS } from '../host/system.js';
import { createWaterWorld } from './core.js';

export { createWaterWorld, WATER_SCHEMA, WATER_KINDS, WATER_DENSITY, WATER_BUDGETS } from './core.js';
export { createWaveSet, seaStateTargets, wavePhases, displaceAt, normalAt, invertAt, waveWeight, WAVES_GLSL, MAX_WAVES } from './waves.js';
export { createShape, createBed, bakeGrid, gridHeight } from './bathymetry.js';
export { createBuoyancy, createFlooding, boxPoints, capsulePoints } from './buoyancy.js';
export { createSwimmer, SWIM_MODES, SOAK_REGIONS } from './swim.js';
export { SWIM_CLIPS, WATERLINE, CLIMB_PHASES, CLIMB_EDGE } from './swim-clips.js';
export { createRng, subSeed } from './rng.js';

/** What a game host asserts at load time. */
export const capabilities = Object.freeze({
  sampleSurface: true,         // batched height + normal, the renderer's function
  buoyancyPoints: true,        // many-point buoyancy and drag on the host physics contract
  flooding: true,              // air volume, inlets, engine intake events
  currents: true,              // getFlow
  swimming: true,              // createSwimmer + SWIM_CLIPS
  tierIndependentSurface: true,
  disturbances: true,          // disturb(): wakes, splashes, rings
});

/**
 * Host extension. Options go to createWaterWorld; `world` adopts a world the game already created. When the host context
 * has a physics adapter, the world's buoyancy helper is bound to it. `weather` (a weather system) drives wind and rain.
 * `visuals` (object or true) builds createWaterVisuals from the host's THREE, scene, camera and renderer.
 */
export default function waterExtension(options = {}) {
  let api, visuals = null, owned = true;
  const { visuals: visualOptions = null, world = null, weather = null, ...worldOptions } = options;
  return {
    id: 'water',
    quality: SYSTEM_TIERS,
    async init(ctx) {
      if (world) {
        api = world;
        owned = false;
        api.setEmitter(ctx.emit);
        api.setQuality(ctx.quality);
      } else api = createWaterWorld({ ...worldOptions, emit: ctx.emit, quality: ctx.quality });
      if (weather) api.bindWeather(weather);
      if (ctx.physics && !api.buoyancy) api.attachPhysics(ctx.physics);
      if (visualOptions) {
        const { createWaterVisuals } = await import('./three-layer.js');
        visuals = createWaterVisuals({ THREE: ctx.THREE, scene: ctx.scene, camera: ctx.camera, renderer: ctx.renderer,
          ...(visualOptions === true ? {} : visualOptions), world: api });
        api.visuals = visuals;
      }
      return api;
    },
    update(dt) { api.step(dt); visuals?.update(dt); },
    setQuality(tier) { api.setQuality(tier); visuals?.setQuality(tier); },
    dispose() { visuals?.dispose(); visuals = null; if (owned) api?.dispose(); },
  };
}
