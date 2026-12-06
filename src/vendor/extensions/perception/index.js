// GameSystems perception extension: one shared stimulus channel for every NPC kind. docs/perception_social_barks.md.
//
//   import { createPerceptionSystem } from '.../perception/index.js'
//   const perception = createPerceptionSystem({ quality: 'mid', raycast: (from, to) => blocked })
//   perception.addPerceiver('ped-1', { x, y, z, yaw, profile: 'pedestrian' })
//   perception.emit({ kind: 'gunshot', position: [x, y, z], sourceId: 'player' })
//   perception.emit({ kind: 'weapon', position, sourceId: 'player', key: 'player:weapon' })   // continuous: re-emit each tick
//   perception.on(({ perceiver, stimulus, strength, sense }) => ...)
//   perception.step(dt)                                                                       // visits a slice of perceivers
//   perception.witnesses(x, z, 30, { kind: 'gunshot' })                                       // who saw or heard it
//
// Files: core.js (the system), stimuli.js (kinds, profiles, budgets: pure data), spatial.js (flat uniform-grid hash).
// Depends on ai (sightRate and the hearing constants, so pedestrians, officers and guards judge sight alike).
import { SYSTEM_TIERS } from '../host/system.js';
import { createPerceptionSystem } from './core.js';

export { createPerceptionSystem } from './core.js';
export { createSpatialHash } from './spatial.js';
export { STIMULUS_KINDS, PERCEIVER_PROFILES, PERCEPTION_BUDGETS } from './stimuli.js';

/** Host extension: listens to `stimulus:emit` on the host bus and steps with the host. */
export default function perceptionExtension(options = {}) {
  let api, off;
  return {
    id: 'perception',
    quality: SYSTEM_TIERS,
    init(ctx) {
      api = createPerceptionSystem({ ...options, quality: ctx.quality });
      off = ctx.on?.('stimulus:emit', stimulus => api.emit(stimulus));
      return api;
    },
    update(dt) { api.step(dt); },
    setQuality(tier) { api.setQuality(tier); },
    dispose() { off?.(); api?.dispose(); },
  };
}
