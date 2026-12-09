// Floating origin. Canonical world coordinates are doubles and never change; the renderer and the physics engine work
// in a local frame whose origin O is shifted in whole steps when the focus (usually the player) wanders too far. That
// keeps float32 instance matrices, shader world maths and single-precision physics near the origin, where they are
// exact to well under a millimetre.
//
// Usage: on each frame, after the player moves, call `update(x, z)` with canonical coordinates. If it returns a shift,
// apply it once to everything that holds local positions (bodies, camera, stream roots, particles, audio, decals) by
// adding `shift.dx, shift.dz` (both are local-frame deltas, i.e. the negated origin change), or subscribe with onRebase.

/**
 * @param {{ step?: number, threshold?: number, origin?: [number, number] }} [opts]
 *   step: the origin moves in multiples of this (metres); threshold: distance from O (Chebyshev) that triggers a
 *   rebase. The origin starts at `origin` (default [0, 0]) and is always a multiple of `step`.
 */
export function createFloatingOrigin({ step = 768, threshold = 1536, origin = [0, 0] } = {}) {
  if (!(step > 0) || !(threshold >= step / 2)) throw new RangeError('floating origin: step > 0 and threshold >= step / 2');
  const snap = v => Math.round(v / step) * step;
  let ox = snap(origin[0]), oz = snap(origin[1]);
  const listeners = new Set();
  let count = 0;
  const api = {
    step, threshold,
    get origin() { return [ox, oz]; },
    get rebases() { return count; },
    toLocal(x, z) { return [x - ox, z - oz]; },
    toWorld(lx, lz) { return [lx + ox, lz + oz]; },
    /** [O mod period] per axis in [0, period): feed to shaders that hash or animate on world position. */
    periodicOffset(period) { return [((ox % period) + period) % period, ((oz % period) + period) % period]; },
    /** Check the focus position (canonical). Returns null, or the shift that was applied. */
    update(x, z) {
      if (Math.max(Math.abs(x - ox), Math.abs(z - oz)) <= threshold) return null;
      return api.moveTo(snap(x), snap(z));
    },
    /** Move the origin to a snapped canonical point (for teleports and loads). Returns the shift or null. */
    moveTo(x, z) {
      const nx = snap(x), nz = snap(z);
      if (nx === ox && nz === oz) return null;
      const shift = { dx: ox - nx, dz: oz - nz, origin: [nx, nz], previous: [ox, oz] };
      ox = nx; oz = nz; count++;
      for (const fn of listeners) fn(shift);
      return shift;
    },
    onRebase(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  return api;
}
