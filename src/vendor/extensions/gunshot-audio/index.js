// GameSystems gunshot-audio: layered, distance-aware gunshots with environment tails, and a master peak limiter.
// Engine-free (Web Audio only; no three.js or DOM). The sound banks are audio/gunshots/*.ogg (CC0, rendered by
// audio/synth_gunshots.py); profiles per sound kind live in the weapons catalog (`soundProfiles`).
//
//   mix.js          shotMix (distance -> layer gains, filter, delay), resolveProfile, jitter, pickTake, TIER_LIMITS
//   environment.js  environmentFromProbes (street / open / indoor from a few raycasts), tailTake, createEnvironmentTracker
//   player.js       createGunshotPlayer: the layered one-shot player
//   limiter.js      createMasterLimiter: compressor + trimmed make-up + soft clip, keeps the master under 0 dBFS
export { SPEED_OF_SOUND, TIERS, TIER_LIMITS, LAYERS, DEFAULT_PROFILE, MECHANISMS, resolveProfile, shotMix, jitter, pickTake,
  fileName } from './mix.js';
export { ENVIRONMENTS, PROBE_RANGE, environmentFromProbes, tailTake, createEnvironmentTracker } from './environment.js';
export { createGunshotPlayer } from './player.js';
export { createMasterLimiter, compressorMakeupDb, clipCurve } from './limiter.js';

export const capabilities = Object.freeze({
  id: 'gunshot-audio',
  engineFree: true,
  provides: ['layered-gunshots', 'distance-model', 'environment-tails', 'master-limiter'],
  banks: 'audio/gunshots',
});
