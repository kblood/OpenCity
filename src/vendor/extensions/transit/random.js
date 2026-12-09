// Small seeded generator so queues and boarding are deterministic for a seed (tests, replays).
export function createRandom(seed = 1) {
  let a = seed >>> 0 || 1;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.int = (n) => Math.floor(next() * n);
  /** Integer with the given expected value (floor, plus one with the fractional probability). */
  next.round = (expected) => { const f = Math.floor(expected); return f + (next() < expected - f ? 1 : 0); };
  return next;
}
