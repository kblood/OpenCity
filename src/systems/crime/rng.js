// Small seeded generator so incidents replay identically for a given seed.
export function createCrimeRng(seed = 1) {
  let state = (Math.floor(Number(seed)) || 1) >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (min, max) => min + (max - min) * next(),
    chance: probability => next() < probability,
    pick: list => list.length ? list[Math.min(list.length - 1, Math.floor(next() * list.length))] : undefined,
    fork: label => createCrimeRng((state ^ hash(String(label))) >>> 0),
    get state() { return state; },
  };
}

function hash(text) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return value >>> 0;
}
