// GameSystems social extension: short-term memory of one person. Session-only and bounded: a small ring of
// { kind, at, by, data } records that expire after `ttl` seconds. Long-term consequences belong to the host (a wanted
// level, a reputation), never to this memory.
export function createShortMemory({ limit = 8, ttl = 180 } = {}) {
  const records = [];
  const fresh = (r, now) => now - r.at <= ttl;
  return {
    get records() { return records; },
    note(kind, now, by = null, data = null) {
      if (records.length >= limit) records.shift();
      const record = { kind, at: now, by, data };
      records.push(record);
      return record;
    },
    /** How many records of kind (optionally by whom) are newer than `within` seconds (default the ttl). */
    count(kind, now, { by = undefined, within = ttl } = {}) {
      let n = 0;
      for (const r of records) if (r.kind === kind && (by === undefined || r.by === by) && now - r.at <= within && fresh(r, now)) n++;
      return n;
    },
    last(kind, now, by = undefined) {
      for (let i = records.length - 1; i >= 0; i--) {
        const r = records[i];
        if (r.kind === kind && (by === undefined || r.by === by) && fresh(r, now)) return r;
      }
      return null;
    },
    prune(now) { while (records.length && !fresh(records[0], now)) records.shift(); },
    clear() { records.length = 0; },
  };
}
