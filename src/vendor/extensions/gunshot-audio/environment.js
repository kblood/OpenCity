// Environment tail model: what space the listener is in, from a few distance probes, and which tail take fits it.
// Engine-free. The host supplies the probes (raycasts against its own world) a few times a second, so the cost is
// a handful of rays per second, not per shot.
//
//   street  facades on both sides (or one): tight slap-back; the take follows the street width (16 / 22 / 30 m renders)
//   open    nothing close: sparse far echoes and a long rolling rumble
//   indoor  a ceiling and walls all round, or the host says so (interiors): dense, short, dark

export const ENVIRONMENTS = Object.freeze({
  street: Object.freeze({ tails: [16, 22, 30], gain: 1 }),
  open: Object.freeze({ tails: [0, 1, 2], gain: 0.85 }),
  indoor: Object.freeze({ tails: [0, 1, 2], gain: 1.1 }),
});
export const PROBE_RANGE = 40;

const finite = value => Number.isFinite(value) && value >= 0;

/**
 * Classify a space. `walls`: distances (m) to the nearest solid along four horizontal directions [+x, +z, -x, -z]
 * (null or Infinity when nothing within PROBE_RANGE); `ceiling`: distance up (null when none within 8 m); `indoor`: the
 * host knows the listener is inside (wins over the probes). Returns { kind, width, take, gain }.
 */
export function environmentFromProbes({ walls = [], ceiling = null, indoor = false } = {}) {
  const hits = walls.filter(finite);
  if (indoor || (finite(ceiling) && ceiling < 6 && hits.length >= 3 && Math.max(...hits) < 15)) {
    const size = hits.length ? hits.reduce((a, b) => a + b, 0) / hits.length : 5;
    return { kind: 'indoor', width: size * 2, take: size < 3 ? 2 : size < 5 ? 0 : 1, gain: ENVIRONMENTS.indoor.gain };
  }
  const [px, pz, nx, nz] = walls;
  const spans = [];
  if (finite(px) && finite(nx)) spans.push(px + nx);
  if (finite(pz) && finite(nz)) spans.push(pz + nz);
  let width = spans.length ? Math.min(...spans) : Infinity;
  let gain = ENVIRONMENTS.street.gain;
  if (!(width < 45) && hits.length && Math.min(...hits) < 22) {
    width = Math.min(...hits) * 2; // one facade: still a slap-back, weaker
    gain *= 0.75;
  }
  if (width < 45) {
    const tails = ENVIRONMENTS.street.tails;
    let take = 0;
    for (let i = 1; i < tails.length; i++) if (Math.abs(tails[i] - width) < Math.abs(tails[take] - width)) take = i;
    return { kind: 'street', width, take, gain };
  }
  return { kind: 'open', width: Infinity, take: -1, gain: ENVIRONMENTS.open.gain };
}

/** The tail take for a shot: a street keeps its width's take most of the time; open and indoor vary freely. */
export function tailTake(environment, last = -1, random = Math.random) {
  if (environment?.kind === 'street' && environment.take >= 0) {
    if (random() < 0.7) return environment.take;
    const neighbours = [environment.take - 1, environment.take + 1].filter(i => i >= 0 && i < 3);
    return neighbours[Math.floor(random() * neighbours.length)];
  }
  let take = Math.floor(random() * 3);
  if (take === last) take = (take + 1) % 3;
  return take;
}

/** Light hysteresis so a listener walking past a gap between buildings does not flip the space every probe. */
export function createEnvironmentTracker({ hold = 2 } = {}) {
  let current = { kind: 'street', width: 22, take: 1, gain: 1 }, candidate = null, count = 0;
  return {
    get current() { return current; },
    update(probes) {
      const next = environmentFromProbes(probes);
      if (next.kind === current.kind) { current = next; candidate = null; count = 0; return current; }
      if (candidate?.kind === next.kind) count++; else { candidate = next; count = 1; }
      if (count >= hold || next.kind === 'indoor' || current.kind === 'indoor') { current = next; candidate = null; count = 0; }
      return current;
    },
    set(environment) { current = { ...current, ...environment }; candidate = null; count = 0; },
  };
}
