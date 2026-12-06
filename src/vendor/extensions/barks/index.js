// GameSystems barks extension: short voiced reactions ("barks") from voice packs. docs/perception_social_barks.md.
//
//   categories.js  BARK_CATEGORIES (priority, cooldowns, range, fallback, caption) and categoryChain
//   manifest.js    parseVoiceManifest / loadVoiceManifest / voiceLines: manifest-driven packs <voice>/<category>/<line>
//   voices.js      pickVoice: a stable voice per person from sex, age and build
//   scheduler.js   createBarkScheduler: cooldowns, priority, concurrency limit with preemption, distance falloff, no-repeat
//   web-audio.js   createBarkPlayer: lazy decode, byte-bounded LRU, amplitude envelope for mouth or head motion
//
// The core (everything except web-audio.js) is pure and runs in node. web-audio.js only touches the injected context.
export { BARK_CATEGORIES, categoryChain } from './categories.js';
export { parseVoiceManifest, loadVoiceManifest, voiceLines } from './manifest.js';
export { pickVoice } from './voices.js';
export { createBarkScheduler, BARK_TIERS } from './scheduler.js';
export { createBarkPlayer } from './web-audio.js';
export const capabilities = Object.freeze({ manifestShapes: ['voices[]', 'voices{}', 'lines[]', 'files[]'], envelope: true, lru: true });
