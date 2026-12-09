// C14 animals: pure decisions for the renderer and the game glue (no three.js, no DOM), so node --test covers them.

/** GameSystems fauna FAUNA_CUE_CLIPS, the idle clip per body-language cue. */
const IDLE_CLIP = Object.freeze({ relaxed: 'idle', friendly: 'idle-happy', curious: 'idle-alert', alert: 'idle-alert', wary: 'idle-fear', afraid: 'idle-fear' });

/** The baked clip an animal shows for its gait and cue (clip names from tools/animals-bake.mjs). */
export function clipFor(agent) {
  switch (agent.gait) {
    case 'walk': return agent.cue === 'afraid' || agent.cue === 'wary' ? 'walk-fear'
      : agent.cue === 'friendly' || agent.cue === 'curious' ? 'walk-happy' : 'walk';
    case 'run': return 'run';
    case 'sit': case 'lie': case 'eat': return agent.gait;
    default: return IDLE_CLIP[agent.cue] ?? 'idle';
  }
}

/** Per tier: LOD switch distances (m), the farthest an animal is drawn, shadows, and how often far mixers advance. */
export const ANIMAL_TIERS = Object.freeze({
  MINIMAL: { lod: [5, 12], draw: 38, shadows: false, farEvery: 3, fauna: 'minimal' },
  LOW: { lod: [6, 16], draw: 50, shadows: false, farEvery: 2, fauna: 'low' },
  MEDIUM: { lod: [8, 22], draw: 65, shadows: false, farEvery: 2, fauna: 'mid' }, // C16: a skinned pet per shadow cascade cost more than it showed
  HIGH: { lod: [10, 28], draw: 85, shadows: true, farEvery: 1, fauna: 'high' },
});

/** LOD level (0 full, 1, 2) for a camera distance, scaled by the animal's size (a Labrador keeps detail farther). */
export function lodLevel(distance, tier, size = 1) {
  const [a, b] = (ANIMAL_TIERS[tier] ?? ANIMAL_TIERS.MEDIUM).lod;
  const d = distance / Math.max(0.5, size);
  return d < a ? 0 : d < b ? 1 : 2;
}

/**
 * The player kneels (the fauna `crouched` input) when they stand still near an animal they could befriend: stopped for
 * `settle` seconds, on foot, not aiming, with a tameable animal within `range` that is not running off. Any real move
 * stands them up. Returns the next state { kneeling, still }.
 */
export function stepKneel(state, { dt, speed, onFoot, aiming, near }, { settle = 0.6, range = 6 } = {}) {
  const still = speed < 0.15 && onFoot && !aiming ? state.still + dt : 0;
  if (!onFoot || aiming || speed > 0.35) return { kneeling: false, still };
  const kneeling = state.kneeling ? near <= range + 2 : still >= settle && near <= range;
  return { kneeling, still };
}

/** The context key offers a treat while the animal has eaten no more often than it has been petted, so a treat and a
 * pet alternate (the fauna system alone offers food until an animal has eaten three times). */
export function offersFood(agent) {
  return !(agent.fed > agent.petted);
}

/** Footstep noise a person makes (fauna `noise`, 0..1): nothing walking, rising through a jog to 0.35 sprinting. */
export function footNoise(speed) {
  const t = Math.min(1, Math.max(0, (speed - 2.4) / 2.2));
  return 0.35 * t * t * (3 - 2 * t);
}

/** Distance from point p to the segment a-b, in the ground plane plus height. */
export function segmentDistance(a, b, p) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const len2 = abx * abx + aby * aby + abz * abz;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / len2)) : 0;
  return Math.hypot(a[0] + abx * t - p[0], a[1] + aby * t - p[1], a[2] + abz * t - p[2]);
}

/** A shot from `from` to `to` hits an animal whose body centre is `centre` (radius from its withers height). */
export function shotHits(from, to, centre, withers) {
  return segmentDistance(from, to, centre) < Math.max(0.12, 0.42 * withers);
}

/** A car (centre, heading yaw: forward = (sin yaw, cos yaw), speed m/s) strikes an animal at (x, z)? */
export function carStrikes(car, x, z, { halfLength = 2.3, halfWidth = 1.0, minSpeed = 2.5 } = {}) {
  if (!(Math.abs(car.speed) >= minSpeed)) return false;
  const fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
  const dx = x - car.x, dz = z - car.z;
  const along = dx * fx + dz * fz, side = -dx * fz + dz * fx;
  return Math.abs(along) < halfLength && Math.abs(side) < halfWidth;
}

/** A stable 32-bit hash of a text (FNV-1a). */
export function hash32(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Which baked individual plays the animal with this key: the same key always picks the same one of `variants`. */
export function pickVariant(key, variants) {
  if (!variants.length) return null;
  return variants[hash32(key) % variants.length];
}

/** Body-size jitter per animal on top of the baked individual (+-4 %), stable per key. */
export function sizeJitter(key) {
  return 1 + ((hash32(`${key}:size`) % 1000) / 1000 - 0.5) * 0.08;
}

/** Caption for an animal's vocal cue, e.g. "The cat hisses". */
export function vocalCaption(species, sound) {
  const verb = { hiss: 'hisses', purr: 'purrs', meow: 'meows', yowl: 'yowls', bark: 'barks', pant: 'pants happily',
    whine: 'whines', yelp: 'yelps', growl: 'growls' }[sound] ?? `${sound}s`;
  return `The ${species} ${verb}`;
}
