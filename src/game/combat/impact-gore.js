// Blunt-impact gore: maps a vehicle-on-pedestrian collision to blood spray and floor decal parameters.
// Pure and allocation-light so it can be unit tested without a renderer; combat/index.js applies the result
// through the gore extension's public spray()/splat() calls.

/** Below this closing speed (m/s) a bump knocks the pedestrian over without drawing blood. */
export const BLUNT_MIN_SPEED = 2.5;
/** Closing speed (m/s) at which the response stops growing. */
export const BLUNT_MAX_SPEED = 22;
/** Minimum seconds between blood responses for the same pedestrian (contacts fire every physics step). */
export const BLUNT_COOLDOWN = 0.45;
const MAX_BURST = 24;

const clamp01 = value => Math.min(1, Math.max(0, value));

/**
 * @param {number} speed  closing speed in m/s
 * @param {{ blood: number, decals: number }} quality  combat quality tier (blood = particle cap, decals = splat cap)
 * @param {{ particles?: number }} [live]  particles currently alive, so a tier cap is never exceeded
 * @returns {null | { spray: { count: number, speed: number, spread: number, size: number }, splat: null | { size: number } }}
 */
export function bluntGore(speed, quality, live = {}) {
  if (!(speed >= BLUNT_MIN_SPEED) || !quality?.blood) return null;
  const t = clamp01((speed - BLUNT_MIN_SPEED) / (BLUNT_MAX_SPEED - BLUNT_MIN_SPEED));
  const room = quality.blood - (live.particles ?? 0);
  const count = Math.min(MAX_BURST, room, Math.round(4 + 18 * t));
  const splat = quality.decals > 0 ? { size: 0.22 + 0.5 * t } : null;
  if (count <= 0 && !splat) return null;
  // A blunt hit throws a wide, low, slow mist rather than the tight jet of a bullet wound.
  return {
    spray: { count: Math.max(0, count), speed: 1.3 + 2.4 * t, spread: 0.9, size: 1 },
    splat,
  };
}

/** Per-pedestrian rate limiter; keeps at most a handful of entries so idle cost is nil. */
export function createBluntCooldown(seconds = BLUNT_COOLDOWN) {
  const last = new Map();
  return {
    ready(id, now) {
      if (now - (last.get(id) ?? -Infinity) < seconds) return false;
      if (last.size >= 16) for (const [key, at] of last) if (now - at >= seconds) last.delete(key);
      last.set(id, now);
      return true;
    },
    clear() { last.clear(); },
  };
}
