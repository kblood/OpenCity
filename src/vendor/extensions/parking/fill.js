// Who is parked where. Pure and deterministic: an occupant is a function of (seed, slot id), so the same city parks the same
// cars after a reload, and a slot's car never changes while the player looks away. Hosts supply the car catalogue through
// `pick(random) -> { modelId, paint }`; the kit never imports it.

/** Fraction of slots that hold a car, per district. Downtown is packed, the suburbs half empty, a park nearly empty. */
export const DENSITY = Object.freeze({
  downtown: 0.72, commercial: 0.6, residential: 0.4, suburbs: 0.34, industrial: 0.26, docks: 0.3, park: 0.12, highway: 0,
});
export const DEFAULT_DENSITY = 0.35;

/** Chance a parked car is locked, and chance a break-in trips the alarm, per district (rich areas fit alarms more often). */
export const SECURITY = Object.freeze({
  downtown: { locked: 0.55, alarm: 0.34 }, commercial: { locked: 0.5, alarm: 0.3 }, residential: { locked: 0.45, alarm: 0.2 },
  suburbs: { locked: 0.4, alarm: 0.16 }, industrial: { locked: 0.35, alarm: 0.12 }, docks: { locked: 0.35, alarm: 0.12 },
  park: { locked: 0.3, alarm: 0.1 },
});
export const DEFAULT_SECURITY = { locked: 0.45, alarm: 0.2 };

/** FNV-1a over the string, mixed with the seed: a float in [0, 1). */
export function unit(seed, text) {
  let h = (2166136261 ^ (seed >>> 0)) >>> 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 2246822507) >>> 0; h ^= h >>> 13; h = Math.imul(h, 3266489909) >>> 0; h ^= h >>> 16;
  return (h >>> 0) / 2 ** 32;
}

/** A tiny seeded stream, one per (seed, slot id), so several draws for one slot stay independent of other slots. */
export function stream(seed, text) {
  let state = Math.floor(unit(seed, text) * 2 ** 32) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export function densityOf(district, table = DENSITY) { return table[district] ?? DEFAULT_DENSITY; }

/**
 * The car a slot holds, or null if it is empty. `density` overrides the district table (a tier scales it). Slots tagged
 * 'reserved' stay empty, 'always' always hold a car (a shop's staff bay, say).
 */
export function occupantOf(slot, { seed = 0, pick, density, table } = {}) {
  if (slot.tags?.includes('reserved')) return null;
  const rate = slot.tags?.includes('always') ? 1 : density ?? densityOf(slot.district, table);
  if (unit(seed, `${slot.id}#fill`) >= rate) return null;
  const random = stream(seed, `${slot.id}#car`);
  const { modelId, paint } = pick(random);
  const security = SECURITY[slot.district] ?? DEFAULT_SECURITY;
  const locked = random() < security.locked;
  const alarmed = random() < security.alarm;
  // A small yaw and lateral scatter so a row of cars does not look stamped: up to 3 degrees and 12 cm.
  const wobble = (random() - 0.5) * 2;
  return { slot: slot.id, modelId, paint, locked, alarmed, yawJitter: wobble * 0.05, lateralJitter: wobble * 0.12 };
}

/**
 * Pick an empty slot to refill, out of sight. `candidates` are slots; `occupied` a Set of slot ids that hold a car;
 * `viewers` the positions that must not see the car appear. A slot qualifies when it is empty, farther than `minDistance`
 * from every viewer and (if given) accepted by `accept`. The pick is the `random()`-th of the qualifying slots whose
 * district density is not yet met, falling back to any qualifying slot.
 */
export function refillSlot(candidates, { occupied, viewers, minDistance = 60, random = Math.random, accept } = {}) {
  const far = candidates.filter(slot => !occupied.has(slot.id) && !slot.tags?.includes('reserved') &&
    viewers.every(([x, z]) => Math.hypot(slot.position[0] - x, slot.position[2] - z) >= minDistance) && (!accept || accept(slot)));
  if (!far.length) return null;
  const count = new Map(), total = new Map();
  for (const slot of candidates) {
    total.set(slot.district, (total.get(slot.district) ?? 0) + 1);
    if (occupied.has(slot.id)) count.set(slot.district, (count.get(slot.district) ?? 0) + 1);
  }
  const hungry = far.filter(slot => (count.get(slot.district) ?? 0) / total.get(slot.district) < densityOf(slot.district));
  const pool = hungry.length ? hungry : far;
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
}
