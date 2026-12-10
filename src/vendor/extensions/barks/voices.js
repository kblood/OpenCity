// GameSystems barks extension: choosing a voice for a person. Pure and stable: the same person (seed) gets the same voice
// for the whole session, and people who look alike spread over the voices that fit them.
const hash = seed => {
  let h = (seed >>> 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
};

/**
 * Pick a voice id from manifest.voices for { sex, age 0..1, build -1..1, tag, seed }. Score: wrong sex costs 3, age
 * difference x 2.2, build difference x 0.6, a missing requested tag 1.5. The choice is spread (by seed) over every voice
 * within `spread` of the best score. Returns null when the manifest has no voices.
 */
export function pickVoice(manifest, { sex = null, age = 0.4, build = 0, tag = null, seed = 1, spread = 0.35, exclude = null } = {}) {
  const scored = [];
  for (const v of manifest?.voices.values() ?? []) {
    if (exclude && exclude.has?.(v.id)) continue;
    let score = 0;
    if (sex && v.sex && v.sex !== sex) score += 3;
    score += 2.2 * Math.abs((v.age ?? 0.4) - age);
    score += 0.6 * Math.abs((v.build ?? 0) - build);
    if (tag && !v.tags.includes(tag)) score += 1.5;
    if (!tag && v.tags.includes('police')) score += 0.8;   // keep uniform voices for uniforms when there is a choice
    scored.push([score, v.id]);
  }
  if (!scored.length) return null;
  scored.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));
  const best = scored[0][0];
  const close = scored.filter(([s]) => s <= best + spread);
  return close[hash(seed) % close.length][1];
}
