// Pure mixing rules for a layered gunshot: which layers play, at what gain, through which filter, after what delay.
// No Web Audio here, so a Node test can pin every number. The player (player.js) turns a mix into nodes.
//
// Distance model, in units of the weapon's loudness radius L (the catalog's `sound.loudness`, metres):
//   - dry (crack + body + mechanics): 1 / (1 + d / (0.12 L)), so a pistol (L 35) is at -6 dB at 4 m and -26 dB at 80 m;
//   - wet (environment tail) falls 5 times slower, so a distant shot is mostly echo;
//   - air absorption: a low-pass at 20 kHz * exp(-d / 2.2 L) (pistol: 5 kHz at 100 m);
//   - beyond 4 L the body and mechanics drop out and the crack goes through a band-pass at the profile's `farPop`:
//     a thin pop with a long tail;
//   - nothing beyond 10 L (fading out from 7 L); the sound arrives d / 343 s late (capped at 1.5 s).

export const SPEED_OF_SOUND = 343;
export const TIERS = Object.freeze(['minimal', 'low', 'mid', 'high']);
// Per tier: concurrent dry shots and tails (the oldest is faded out), whether mechanics play (true, 'player' or false),
// HRTF panning, and whether a near shot gets a filter at all (minimal: only far or occluded shots are filtered).
export const TIER_LIMITS = Object.freeze({
  minimal: Object.freeze({ shots: 4, tails: 2, mech: false, hrtf: false, nearFilter: false }),
  low: Object.freeze({ shots: 6, tails: 3, mech: 'player', hrtf: false, nearFilter: false }),
  mid: Object.freeze({ shots: 10, tails: 4, mech: true, hrtf: false, nearFilter: true }),
  high: Object.freeze({ shots: 16, tails: 6, mech: true, hrtf: true, nearFilter: true }),
});
export const LAYERS = Object.freeze(['crack', 'body', 'mech', 'tail']);
// The fallback when a weapon names a kind no profile covers: a plain pistol.
export const DEFAULT_PROFILE = Object.freeze({ bank: 'pistol', mechanism: 'slide', crack: 1, body: 0.85, mech: 0.3, tail: 0.55,
  pitch: 0.04, gain: 0.08, farPop: 1400 });
export const MECHANISMS = Object.freeze(['slide', 'carrier', 'cylinder', 'pump', 'bolt', 'none']);

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * The profile a shot uses: `sound` is a resolved weapon sound ({ kind, loudness, profile?, mechanism? }) or a kind string.
 * `profiles` is the catalog's `soundProfiles`. Unknown kinds fall back to DEFAULT_PROFILE (never throws during play).
 */
export function resolveProfile(sound, profiles = {}) {
  const kind = typeof sound === 'string' ? sound : sound?.kind;
  const base = (typeof sound === 'object' && sound?.profile) || profiles[kind] || DEFAULT_PROFILE;
  const mechanism = (typeof sound === 'object' && sound?.mechanism) || base.mechanism || 'none';
  const loudness = (typeof sound === 'object' && Number.isFinite(sound?.loudness)) ? sound.loudness : base.loudness ?? 35;
  return { ...DEFAULT_PROFILE, ...base, kind: kind ?? 'pistol', mechanism, loudness };
}

/**
 * Gains, filter and timing for one shot heard at `distance` metres. `own`: the listener fired it (no panning, full
 * mechanics). `occluded`: a wall between (muffled and quieter). `environment`: from environment.js (its tail gain).
 * Returns null when the shot is out of earshot.
 */
export function shotMix({ distance = 0, profile, tier = 'mid', own = false, occluded = false, environment = null }) {
  const p = profile ?? DEFAULT_PROFILE;
  const limits = TIER_LIMITS[tier] ?? TIER_LIMITS.mid;
  const L = Math.max(4, p.loudness ?? 35);
  const d = own ? 0 : Math.max(0, distance);
  const audible = L * 10;
  if (d >= audible) return null;
  const edge = d > audible * 0.7 ? 1 - (d - audible * 0.7) / (audible * 0.3) : 1;
  const r0 = L * 0.12;
  let dry = edge / (1 + d / r0);
  const wet = edge / (1 + d / (r0 * 5));
  const far = d > L * 4;
  let cutoff = clamp(20000 * Math.exp(-d / (L * 2.2)), 600, 20000);
  if (occluded) { dry *= 0.4; cutoff = Math.min(cutoff, 900); }
  const bodyKeep = clamp(1 - (d - L * 1.5) / (L * 2.5), 0.25, 1);
  const mechOn = p.mechanism !== 'none' && (limits.mech === true || (limits.mech === 'player' && own));
  const mechReach = 14;
  const env = environment ?? { gain: 1, kind: 'street' };
  const filter = far ? { type: 'bandpass', frequency: p.farPop ?? 1400, Q: 0.9 }
    : (cutoff < 19000 && (limits.nearFilter || occluded || d > L * 1.5)) ? { type: 'lowpass', frequency: cutoff, Q: 0.7 } : null;
  return {
    distance: d,
    far,
    delay: own ? 0 : Math.min(1.5, d / SPEED_OF_SOUND),
    crack: p.crack * dry * (far ? 1.6 : 1),
    body: far ? 0 : p.body * dry * bodyKeep,
    mech: mechOn && d < mechReach ? p.mech * (own ? 1 : 0.7 * (1 - d / mechReach)) : 0,
    tail: p.tail * (env.gain ?? 1) * wet * (occluded ? 0.8 : 1),
    filter,
    tailCutoff: clamp(cutoff * 0.55, 450, 7000),
    tailRate: far ? 0.92 : 1,
    pan: !own,
  };
}

/** Pitch and gain jitter for one layer: playback rate and gain multipliers within the profile's ranges. */
export function jitter(profile, random = Math.random) {
  const p = profile ?? DEFAULT_PROFILE;
  return { rate: 1 + (random() * 2 - 1) * (p.pitch ?? 0), gain: 1 + (random() * 2 - 1) * (p.gain ?? 0) };
}

/** Pick a take index in [0, takes) that differs from `last` (so back-to-back shots never repeat a sample). */
export function pickTake(takes, last, random = Math.random) {
  if (takes <= 1) return 0;
  const next = Math.floor(random() * (takes - 1));
  return last >= 0 && next >= last ? next + 1 : next;
}

/** File names, following audio/gunshots: <layer>_<bank>_NN.ogg (mech files are named by mechanism, tails by environment). */
export function fileName(layer, bank, take) {
  return `${layer}_${bank}_${String(take + 1).padStart(2, '0')}.ogg`;
}
