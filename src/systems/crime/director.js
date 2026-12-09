import { CRIME_QUALITY } from './dispatch.js';

export const DIRECTOR_DEFAULTS = Object.freeze({ meanInterval: 80, retry: 7, weights: { carjack: 0.5, mugging: 0.5 } });

// Decides when the next ambient incident starts. Costs one comparison while idle.
export function createDirector({ rng, rate = 1, meanInterval = DIRECTOR_DEFAULTS.meanInterval, retry = DIRECTOR_DEFAULTS.retry,
  weights = DIRECTOR_DEFAULTS.weights } = {}) {
  let multiplier = rate, nextAt = null;
  const interval = () => multiplier > 0 ? meanInterval / multiplier * rng.range(0.55, 1.45) : Infinity;
  return {
    setRate(value) {
      if (!(value >= 0)) throw new RangeError('Crime rate must be zero or greater');
      multiplier = value;
      nextAt = null;
    },
    get rate() { return multiplier; },
    get nextAt() { return nextAt; },
    // Returns a type to start now, or null.
    due(now, { quality = 'MEDIUM', running = true, open = 0 }) {
      const cap = CRIME_QUALITY[quality]?.concurrent ?? 0;
      if (!running || !cap || !(multiplier > 0)) { nextAt = null; return null; }
      nextAt ??= now + interval();
      if (now < nextAt || open >= cap) return null;
      nextAt = now + interval();
      const entries = Object.entries(weights);
      let roll = rng.next() * entries.reduce((sum, [, weight]) => sum + weight, 0);
      for (const [type, weight] of entries) if ((roll -= weight) < 0) return type;
      return entries.at(-1)[0];
    },
    // A start that found no valid target tries again sooner.
    failed(now) { nextAt = now + retry; },
  };
}
