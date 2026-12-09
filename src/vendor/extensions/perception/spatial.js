// GameSystems perception extension: a flat (x, z) uniform-grid spatial hash. Pure, no allocation per query once warm:
// cells are keyed by an integer pair packed into one number, buckets are reused arrays, and query() writes into the
// caller's `out` array. Used for perceivers (who can notice something here?) and by hosts that want the same lookup.
const PACK = 1 << 20; // cell coordinates within ±524k cells (±8 km at 16 m cells) pack into one safe integer

export function createSpatialHash(cellSize = 16) {
  if (!(cellSize > 0) || !Number.isFinite(cellSize)) throw new RangeError('cellSize must be a positive number');
  const inv = 1 / cellSize;
  const cells = new Map();      // packed key -> array of entries
  const entries = new Map();    // id -> { id, x, z, value, key, slot }
  const spare = [];             // emptied bucket arrays, reused
  const cellOf = v => Math.floor(v * inv);
  const pack = (cx, cz) => (cx + PACK / 2) * PACK + (cz + PACK / 2);

  function unlink(entry) {
    const bucket = cells.get(entry.key);
    const last = bucket.pop();
    if (last !== entry) { bucket[entry.slot] = last; last.slot = entry.slot; }
    if (!bucket.length) { cells.delete(entry.key); spare.push(bucket); }
  }
  function link(entry) {
    let bucket = cells.get(entry.key);
    if (!bucket) cells.set(entry.key, bucket = spare.pop() ?? []);
    entry.slot = bucket.length;
    bucket.push(entry);
  }
  return {
    get cellSize() { return cellSize; },
    get size() { return entries.size; },
    /** Insert or move id to (x, z). value is what query() returns (default: the id). */
    set(id, x, z, value = id) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) throw new RangeError('spatial position must be finite');
      const key = pack(cellOf(x), cellOf(z));
      let entry = entries.get(id);
      if (!entry) { entry = { id, x, z, value, key, slot: 0 }; entries.set(id, entry); link(entry); return; }
      entry.x = x; entry.z = z; entry.value = value;
      if (entry.key !== key) { unlink(entry); entry.key = key; link(entry); }
    },
    has: id => entries.has(id),
    remove(id) {
      const entry = entries.get(id);
      if (!entry) return false;
      unlink(entry);
      return entries.delete(id);
    },
    /** Values within radius of (x, z), appended to out (accept(value, id, distanceSquared) filters). */
    query(x, z, radius, out = [], accept = null) {
      const r2 = radius * radius;
      const x0 = cellOf(x - radius), x1 = cellOf(x + radius), z0 = cellOf(z - radius), z1 = cellOf(z + radius);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const bucket = cells.get(pack(cx, cz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const e = bucket[i], dx = e.x - x, dz = e.z - z, d2 = dx * dx + dz * dz;
            if (d2 <= r2 && (!accept || accept(e.value, e.id, d2))) out.push(e.value);
          }
        }
      }
      return out;
    },
    /** The nearest value within radius (or null), with an optional filter. */
    nearest(x, z, radius, accept = null) {
      let best = null, bestD2 = radius * radius;
      const x0 = cellOf(x - radius), x1 = cellOf(x + radius), z0 = cellOf(z - radius), z1 = cellOf(z + radius);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const bucket = cells.get(pack(cx, cz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const e = bucket[i], dx = e.x - x, dz = e.z - z, d2 = dx * dx + dz * dz;
            if (d2 <= bestD2 && (!accept || accept(e.value, e.id, d2))) { best = e.value; bestD2 = d2; }
          }
        }
      }
      return best;
    },
    clear() { entries.clear(); for (const bucket of cells.values()) { bucket.length = 0; spare.push(bucket); } cells.clear(); },
  };
}
