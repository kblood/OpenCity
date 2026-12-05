// Small seeded generator (mulberry32). The weather core owns several independent streams so that a change in one
// (for example how often lightning fires) never moves the sequence of another (the weather schedule).
export function createRng(seed = 1) {
  let state = (Math.floor(Number(seed)) >>> 0) || 0x9e3779b9;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (a, b) => a + (b - a) * next(),
    get state() { return state; },
    set state(value) { state = value >>> 0; },
    clone() { const copy = createRng(1); copy.state = state; return copy; },
  };
}

// Derive a distinct, stable sub-seed for a named stream.
export function subSeed(seed, name) {
  let h = (Math.floor(Number(seed)) >>> 0) ^ 0x811c9dc5;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619) >>> 0;
  return h >>> 0;
}
