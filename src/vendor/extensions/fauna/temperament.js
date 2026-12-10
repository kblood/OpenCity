// Fauna temperament: how threatening a person, a vehicle or a noise is to an animal, how fear and trust move, what the
// body shows and what the HUD may say. Pure functions; values are 0..1 unless stated.
//
// The calm-approach model. Fear rises with the person's pace, how fast and how directly they close in, noise and
// crowding inside the comfort radius; it decays while nothing threatens, faster while the person is still or crouched.
// The comfort radius shrinks as trust grows, and trust also damps every threat term (a dog that knows you does not
// mind you running past). A slow, indirect approach that stops and crouches at a couple of metres lets fear fall, and a
// curious animal then closes the last metre itself.
import { clamp } from '../host/system.js';

export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** Fear thresholds: alert (stop and watch), back off (retreat, warn), bolt (flee); calm ends a flight. */
export const FEAR = Object.freeze({ alert: 0.25, wary: 0.4, backoff: 0.5, bolt: 0.75, calm: 0.3 });
/** Fear limits for the context actions (a fed animal tolerates a little more). */
export const INTERACT_FEAR = Object.freeze({ pet: 0.35, feed: 0.55 });

/** Per-individual traits drawn from the species ranges (a triangular-ish draw, so extremes are rarer). */
export function rollTemperament(rng, spec) {
  const r = ([a, b]) => a + (b - a) * (rng.next() + rng.next()) / 2;
  return { boldness: r(spec.boldness), curiosity: r(spec.curiosity) };
}

/** Comfort radius in metres: shrinks from the species' far to near value as trust grows; bold individuals allow closer. */
export function comfortRadius(spec, trust, boldness) {
  const [far, near] = spec.comfort;
  return (far + (near - far) * clamp(trust, 0, 1)) * (1.15 - 0.3 * clamp(boldness, 0, 1));
}

/**
 * Threat of a person per second of exposure (0..2).
 * d distance (m); speed their ground speed; closing their speed toward the animal (negative when leaving);
 * crouched; noise 0..1 (footsteps, shouting); R comfort radius; awareness notice distance; trust 0..1.
 */
export function personThreat({ d, speed, closing, crouched = false, noise = 0, R, awareness, trust = 0 }) {
  if (!(d < awareness)) return 0;
  const near = smoothstep(awareness, Math.min(R, awareness * 0.9), d);
  const inside = d < R ? 1 - d / R : 0;
  const directness = speed > 0.05 ? clamp(closing / speed, 0, 1) : 0;
  const pace = smoothstep(0.7, 4, speed);
  const rush = smoothstep(0.4, 3, closing) * (0.4 + 0.6 * directness);
  let threat = near * (0.55 * pace + 0.8 * rush + 0.6 * clamp(noise, 0, 1)) + inside * (0.35 + 0.65 * pace);
  if (crouched) threat *= 0.4;
  return clamp(threat * (1 - 0.75 * clamp(trust, 0, 1)), 0, 2);
}

/** Threat of a vehicle: fast and closing within the species' car radius (0..3). */
export function vehicleThreat({ d, speed, closing, carRadius }) {
  if (!(d < carRadius * 2.5) || speed < 1) return 0;
  const near = smoothstep(carRadius * 2.5, carRadius * 0.4, d);
  return clamp(near * (0.6 * smoothstep(1, 8, speed) + 1.4 * smoothstep(0.5, 6, closing)), 0, 3);
}

/** Startle (an instant fear increase) of a noise heard at distance d; radius is how far it carries. */
export function noiseStartle({ d, radius, kind }) {
  if (!(d < radius)) return 0;
  const k = kind === 'explosion' ? 1.6 : kind === 'gunshot' ? 1.3 : kind === 'horn' ? 0.7 : 0.5;
  return k * (1 - d / radius) ** 0.7;
}

/** Fear after dt seconds: rises with threat (timid individuals faster) and decays while unthreatened, faster the calmer
 * the scene: calm 0 (someone moving about), 1 (still, or nobody near), 1.5 (crouched). */
export function stepFear(fear, threat, dt, { boldness = 0.5, calm = 0 } = {}) {
  if (threat > 0.02) fear += threat * (1.3 - 0.8 * boldness) * dt;
  fear -= (0.1 + 0.1 * clamp(+calm, 0, 1.5)) * (0.6 + 0.8 * boldness) * (1 - clamp(threat, 0, 1)) * dt;
  return clamp(fear, 0, 1);
}

/** Habituation: a calm person nearby slowly earns up to half trust; feeding and petting earn the rest. */
export function stepTrust(trust, dt, { near, calm, fear }) {
  if (near && calm && fear < 0.2 && trust < 0.5) trust += 0.012 * dt * (0.5 - trust) / 0.5;
  return clamp(trust, 0, 1);
}

const EXPR = {
  relaxed: { ears: 0, tail: 0, wag: 0, crouch: 0, head: 0 },
  friendly: { ears: 0.3, tail: 0.8, wag: 0.8, crouch: 0, head: 0.2 },
  curious: { ears: 0.8, tail: 0.4, wag: 0.2, crouch: 0.1, head: 0.4 },
  alert: { ears: 1, tail: 0.2, wag: 0, crouch: 0, head: 0.5 },
  wary: { ears: -0.5, tail: -0.5, wag: 0, crouch: 0.4, head: -0.2 },
  afraid: { ears: -1, tail: -0.9, wag: 0, crouch: 0.8, head: -0.5 },
};
/** Clip names a renderer may bake per cue (creature-kit export clip names); a missing clip falls back to `idle`. */
export const FAUNA_CUE_CLIPS = Object.freeze({ relaxed: 'idle', friendly: 'idle-happy', curious: 'idle-alert', alert: 'idle-alert', wary: 'idle-fear', afraid: 'idle-fear' });

/** Body language: the cue (FAUNA_CUES) and continuous expression values (creature-kit ComposerExpression ranges). */
export function bodyLanguage(spec, { fear, trust, state }) {
  let cue = 'relaxed';
  if (state === 'flee' || state === 'hurt' || state === 'cower' || fear >= FEAR.backoff) cue = 'afraid';
  else if (fear >= FEAR.wary || state === 'backoff' || state === 'hide') cue = 'wary';
  else if (fear >= FEAR.alert || state === 'alert') cue = 'alert';
  else if (state === 'pet' || state === 'eat' || state === 'follow' || (trust >= 0.5 && state !== 'rest')) cue = 'friendly';
  else if (state === 'curious') cue = 'curious';
  const e = { ...EXPR[cue] };
  // species accents: a friendly cat greets tail-up without wagging; a dog's friendly ears soften back
  if (!spec.wags) { e.wag = 0; if (cue === 'friendly') { e.tail = 1; e.ears = 0.4; } }
  if (spec.class !== 'pet') { e.wag = 0; if (cue === 'friendly') cue = 'relaxed'; }
  return { cue, expression: e };
}

/** HUD hint for the nearest animal: a code and a short line. Pure; the host decides whether to show it. */
export function interactionHint({ spec, fear, distance, playerSpeed, crouched, state, food, ready, action }) {
  if (!spec.tameable) return { code: 'wild', text: 'Wild animal: keep your distance' };
  if (state === 'flee' || state === 'hurt' || state === 'hide') return { code: 'fleeing', text: 'Too scared, give it time' };
  if (fear >= FEAR.backoff) return { code: 'back-off', text: 'Back off a little' };
  if (playerSpeed > 1.2 && fear >= 0.1) return { code: 'slow', text: 'Slow down, you are scaring it' };
  if (ready) return { code: action, text: action === 'feed' ? 'Feed' : 'Pet' };
  if (!crouched && fear >= 0.15) return { code: 'crouch', text: 'Crouch and wait' };
  if (distance > spec.reach + 0.3) return { code: 'closer', text: food ? 'Come closer slowly, or let it come to you' : 'Come closer slowly' };
  return { code: 'wait', text: 'Wait, let it settle' };
}
