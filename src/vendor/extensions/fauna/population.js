// Population planner: which animals live where, within the tier budget. Pure and deterministic: the same zones, tier
// and seed give the same spawn list, and each spawn carries a stable key, so a stray cat that is despawned and later
// respawned is the same individual (same seed) and keeps what it remembers (createFaunaSystem `memory`).
import { SYSTEM_TIERS } from '../host/system.js';
import { createRng, subSeed } from './rng.js';
import { FAUNA_BUDGETS, FAUNA_CLASSES, FAUNA_SPECIES, ZONE_FAUNA } from './species.js';
import { toZone } from './zones.js';

/**
 * zones: zones or zone descriptions; a zone may carry its own `fauna: [[species, weight], ...]` (a pen's sheep) that
 * replaces the kind's default from `table`. center/radius limit the candidates to zones near the player.
 * Returns [{ species, zone, position: [x, z], key, seed, group }]; flock species come in groups of 3-6.
 */
export function planPopulation({ zones, tier = 'high', seed = 1, budgets = FAUNA_BUDGETS, table = ZONE_FAUNA, species = FAUNA_SPECIES, center = null, radius = Infinity, exclude = null } = {}) {
  if (!SYSTEM_TIERS.includes(tier)) throw new RangeError(`Unknown quality: ${tier}`);
  const budget = budgets[tier];
  const list = (zones ?? []).map(z => ({ zone: toZone(z), fauna: z.fauna ?? null }));
  const near = ({ zone }) => !center || Math.hypot(zone.centre[0] - center[0], zone.centre[1] - center[1]) <= radius;
  const candidates = { pet: [], urban: [], farm: [], wild: [] };
  for (const entry of list.filter(near)) {
    for (const [kind, weight] of entry.fauna ?? table[entry.zone.kind] ?? []) {
      const spec = species[kind];
      if (!spec) throw new Error(`Unknown fauna species in zone ${entry.zone.id}: ${kind}`);
      if (weight > 0) candidates[spec.class].push({ zone: entry.zone, kind, w: weight * Math.sqrt(Math.max(1, entry.zone.area)) });
    }
  }
  const out = [], used = new Map();
  for (const cls of FAUNA_CLASSES) {
    const pool = candidates[cls].sort((a, b) => a.zone.id < b.zone.id ? -1 : a.zone.id > b.zone.id ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0);
    const rng = createRng(subSeed(seed, `population:${cls}`));
    let left = budget[cls] ?? 0, guard = 0;
    while (left > 0 && pool.length && guard++ < 256) {
      const total = pool.reduce((s, c) => s + c.w, 0);
      let r = rng.next() * total, pick = pool[0];
      for (const c of pool) { r -= c.w; if (r < 0) { pick = c; break; } }
      const spec = species[pick.kind];
      const group = spec.flock ? Math.min(left, 3 + Math.floor(rng.next() * 4)) : 1;
      const groupId = `${pick.zone.id}:${pick.kind}:g${used.get(`${pick.zone.id}:${pick.kind}`) ?? 0}`;
      const anchor = pick.zone.sample(rng);
      for (let i = 0; i < group; i++) {
        const n = used.get(`${pick.zone.id}:${pick.kind}`) ?? 0; used.set(`${pick.zone.id}:${pick.kind}`, n + 1);
        const key = `${pick.zone.id}:${pick.kind}:${n}`;
        if (exclude?.has?.(key)) continue;
        let p = i === 0 ? anchor : [anchor[0] + (rng.next() - 0.5) * 2.4, anchor[1] + (rng.next() - 0.5) * 2.4];
        if (!pick.zone.contains(p[0], p[1])) p = pick.zone.clamp(p[0], p[1]);
        out.push({ species: pick.kind, zone: pick.zone.id, position: p, key, seed: subSeed(seed, key), group: spec.flock ? groupId : null });
      }
      left -= group;
      // spread the population: a picked candidate weighs less next time
      pick.w *= 0.55;
    }
  }
  return out;
}
