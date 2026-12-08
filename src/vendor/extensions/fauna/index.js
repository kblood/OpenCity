// GameSystems fauna extension: real-world animals that react to the player. Reference: docs/fauna_system.md.
//
//   species.js      behaviour data per species, tier budgets, zone table, cue names (pure data)
//   temperament.js  threat, fear, trust, comfort radius, body language, HUD hint (pure functions)
//   zones.js        rect, circle, strip and polygon wander zones; pens are bounded
//   population.js   planPopulation(): deterministic spawn list within the tier budget, stable keys for memory
//   core.js         createFaunaSystem(): the simulation (perception, states, locomotion, pet / feed, leash, hits)
//   rng.js          seeded streams
//   flock.js        createBirdFlocks(): cheap pigeon and gull flocks (forage, flush, circle, land, perch)
// Engine-free: a renderer (OpenCity's animals layer over creature-kit GLBs) reads positions, gaits and cues.
import { SYSTEM_TIERS } from '../host/system.js';
import { createFaunaSystem } from './core.js';

export { createFaunaSystem, FAUNA_SCHEMA } from './core.js';
export { FAUNA_SPECIES, FAUNA_SPECIES_IDS, FAUNA_BUDGETS, FAUNA_CLASSES, FAUNA_CUES, ZONE_FAUNA } from './species.js';
export { FEAR, INTERACT_FEAR, FAUNA_CUE_CLIPS, comfortRadius, personThreat, vehicleThreat, noiseStartle, stepFear, stepTrust, bodyLanguage, interactionHint, rollTemperament } from './temperament.js';
export { rectZone, circleZone, stripZone, polygonZone, toZone } from './zones.js';
export { planPopulation } from './population.js';
export { createRng, subSeed } from './rng.js';
export { createBirdFlocks, BIRD_SPECIES, BIRD_BUDGETS } from './flock.js';

/** Host extension. Options go to createFaunaSystem; `system` adopts one the game already created (its emitter is pointed
 * at the host and its tier follows the host). */
export default function faunaExtension(options = {}) {
  let api, owned = true;
  const { system = null, ...systemOptions } = options;
  return {
    id: 'fauna',
    quality: SYSTEM_TIERS,
    init(ctx) {
      if (system) { api = system; owned = false; api.setEmitter(ctx.emit); api.setQuality(ctx.quality); }
      else api = createFaunaSystem({ ...systemOptions, emit: ctx.emit, quality: ctx.quality });
      return api;
    },
    update(dt) { api.step(dt); },
    setQuality(tier) { api.setQuality(tier); },
    dispose() { if (owned) api?.dispose(); },
  };
}
