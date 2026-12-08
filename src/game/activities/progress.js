const emergencyCounters = ['medicLevels', 'fireLevels'];
const counters = ['driven', 'walked', 'stolen', 'jumps', 'wins', 'fares', 'earned', ...emergencyCounters];
const initial = () => Object.fromEntries(counters.map(key => [key, 0]));
export const EMPTY_PROGRESS = {
  version: 1, stats: initial(), jumps: [], races: [], finds: [],
};

export function createActivityProgress(courses) {
  const known = {
    jumps: new Set(courses.jumps.map(item => item.id)),
    races: new Set(courses.races.map(item => item.id)),
    finds: new Set(courses.finds.map(item => item.id)),
  };
  let stats = initial();
  let completed = { jumps: new Set(), races: new Set(), finds: new Set() };
  return {
    add(key, amount = 1) {
      stats[key] = Math.min(Number.MAX_SAFE_INTEGER, stats[key] + amount);
    },
    has(group, id) { return completed[group].has(id); },
    complete(group, id) { completed[group].add(id); },
    count(group) { return completed[group].size; },
    capture() {
      return { version: 1, stats: { ...stats },
        jumps: [...completed.jumps], races: [...completed.races], finds: [...completed.finds] };
    },
    prepareRestore(saved) {
      if (saved?.version !== 1 || counters.some(key => {
        const value = saved.stats?.[key] === undefined && emergencyCounters.includes(key) ? 0 : saved.stats?.[key];
        return !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER ||
          (!['driven', 'walked'].includes(key) && !Number.isInteger(value));
      })) throw new Error('Invalid saved activity stats');
      const next = Object.fromEntries(Object.entries(known).map(([group, ids]) => {
        const values = saved[group];
        if (!Array.isArray(values) || new Set(values).size !== values.length || values.some(id => !ids.has(id))) {
          throw new Error('Invalid saved activity completion');
        }
        return [group, new Set(values)];
      }));
      return { commit() {
        stats = { ...initial(), ...Object.fromEntries(counters.filter(key => Object.hasOwn(saved.stats, key)).map(key => [key, saved.stats[key]])) };
        completed = next;
      } };
    },
  };
}

export function fareQuote(metres, seconds, clean, streak) {
  const target = 9 + metres / 7;
  const base = 24 + Math.round(metres * .34 + Math.min(seconds, target * 2) * .45);
  const tip = clean && seconds <= target ? Math.round(base * .3) : 0;
  const bonus = Math.min(5, streak - 1) * 12;
  return { base, tip, bonus, total: base + tip + bonus };
}

export function nearbyIndex(items, cell = 24) {
  const cells = new Map();
  const key = (x, z) => `${x},${z}`;
  for (const item of items) {
    const id = key(Math.floor(item.x / cell), Math.floor(item.z / cell));
    if (!cells.has(id)) cells.set(id, []);
    cells.get(id).push(item);
  }
  return function visit(x, z, radius, callback) {
    const squared = radius * radius;
    for (let ix = Math.floor((x - radius) / cell); ix <= Math.floor((x + radius) / cell); ix++) {
      for (let iz = Math.floor((z - radius) / cell); iz <= Math.floor((z + radius) / cell); iz++) {
        const items = cells.get(key(ix, iz));
        if (!items) continue;
        for (const item of items) if ((x - item.x) ** 2 + (z - item.z) ** 2 <= squared) callback(item);
      }
    }
  };
}
