export const SIMULATION_TIERS = Object.freeze(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']);

const BUDGETS = {
  MINIMAL: { ms: 0.6, paths: 2 },
  LOW: { ms: 1, paths: 3 },
  MEDIUM: { ms: 1.5, paths: 4 },
  HIGH: { ms: 2, paths: 6 },
};

export function simulationBand(distance, visible, [near, far]) {
  if (distance <= near) return 'near';
  return visible && distance <= far ? 'visible' : 'far';
}

export function createSpatialHash(cellSize = 12) {
  if (!(cellSize > 0) || !Number.isFinite(cellSize)) throw new RangeError('Invalid spatial cell size');
  const cells = new Map(), entries = new Map();
  const cell = value => Math.floor(value / cellSize);
  const key = (x, z) => `${x}:${z}`;
  function remove(id) {
    const item = entries.get(id);
    if (!item) return false;
    const bucket = cells.get(item.key);
    bucket.delete(id);
    if (!bucket.size) cells.delete(item.key);
    return entries.delete(id);
  }
  return {
    set(id, x, z, value) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) throw new RangeError('Invalid spatial position');
      const bucketKey = key(cell(x), cell(z));
      const previous = entries.get(id);
      if (previous?.key === bucketKey) {
        Object.assign(previous, { x, z, value });
        return;
      }
      remove(id);
      const item = { id, x, z, value, key: bucketKey };
      let bucket = cells.get(bucketKey);
      if (!bucket) cells.set(bucketKey, bucket = new Map());
      bucket.set(id, item);
      entries.set(id, item);
    },
    remove,
    query(x, z, radius, accept = () => true, out = []) {
      if (![x, z, radius].every(Number.isFinite) || radius < 0) throw new RangeError('Invalid spatial query');
      const squared = radius ** 2;
      for (let cx = cell(x - radius); cx <= cell(x + radius); cx++) {
        for (let cz = cell(z - radius); cz <= cell(z + radius); cz++) {
          const bucket = cells.get(key(cx, cz));
          if (!bucket) continue;
          for (const item of bucket.values()) {
            if ((item.x - x) ** 2 + (item.z - z) ** 2 <= squared && accept(item.value, item.id)) out.push(item.value);
          }
        }
      }
      return out;
    },
    clear() { cells.clear(); entries.clear(); },
    get size() { return entries.size; },
  };
}

export function createPathBudget() {
  const jobs = new Map();
  let serviced = 0;
  return {
    request(id, solve, complete, priority = 0) {
      if (jobs.has(id)) return false;
      jobs.set(id, { id, solve, complete, priority });
      return true;
    },
    cancel: id => jobs.delete(id),
    drain(limit, canRun = () => true) {
      if (!jobs.size || limit <= 0) return 0;
      const ordered = [...jobs.values()].sort((a, b) => b.priority - a.priority);
      let count = 0;
      for (const job of ordered) {
        if (count >= limit || !canRun()) break;
        if (jobs.get(job.id) !== job) continue;
        jobs.delete(job.id);
        count++;
        serviced++;
        job.complete(job.solve());
      }
      return count;
    },
    clear: () => jobs.clear(),
    get pending() { return jobs.size; },
    get serviced() { return serviced; },
  };
}

// A due job runs to completion. The budget limits when new jobs start, and
// overdue jobs retain their deadline so every group gets time under load.
export function createSimulationScheduler({ clock = () => performance.now(), budgets = BUDGETS } = {}) {
  const jobs = new Map();
  const spatial = createSpatialHash();
  const paths = createPathBudget();
  let quality = 'MEDIUM';
  let ticks = 0, pathMs = 0, lastMs = 0;
  return {
    spatial, paths,
    instrumentUpdates(wrap) {
      const original = [...jobs].map(([id, job]) => {
        const update = job.update;
        job.update = wrap(id, update);
        return [job, update];
      });
      return () => { for (const [job, update] of original) job.update = update; };
    },
    register(id, { rate, update, maxDt = 0.25 }) {
      if (jobs.has(id)) throw new Error(`Duplicate simulation task: ${id}`);
      jobs.set(id, { rate, update, maxDt, next: -Infinity, last: null, calls: 0, ms: 0, maxMs: 0 });
      return () => jobs.delete(id);
    },
    invalidate(id) {
      const job = jobs.get(id);
      if (job) job.next = -Infinity;
    },
    setQuality(tier) {
      if (!Object.hasOwn(budgets, tier)) throw new RangeError(`Unknown simulation quality: ${tier}`);
      quality = tier;
      for (const job of jobs.values()) job.next = -Infinity;
    },
    tick(now, context) {
      const start = clock();
      const budget = budgets[quality];
      const due = [];
      for (const job of jobs.values()) {
        const hz = job.rate(context, quality);
        if (!(hz > 0)) { job.last = null; job.next = -Infinity; continue; }
        if (now + 1e-8 >= job.next) due.push({ job, hz });
      }
      due.sort((a, b) => a.job.next - b.job.next);
      let ran = 0;
      const inBudget = () => clock() - start < budget.ms;
      for (const { job, hz } of due) {
        if (ran && !inBudget()) break;
        const period = 1 / hz;
        const dt = job.last === null ? 0 : Math.min(job.maxDt, Math.max(0, now - job.last));
        job.last = now;
        job.next = Math.max(now, job.next + period);
        if (job.next <= now + 1e-8) job.next = now + period;
        const before = clock();
        job.update(dt, now, context, quality);
        const ms = clock() - before;
        job.calls++;
        job.ms += ms;
        job.maxMs = Math.max(job.maxMs, ms);
        ran++;
      }
      const beforePaths = clock();
      const pathStart = paths.serviced;
      // One path can make progress even when simulation jobs exhaust the budget.
      const solved = paths.drain(budget.paths, () => paths.pending > 0 && (inBudget() || paths.serviced === pathStart));
      pathMs += clock() - beforePaths;
      lastMs = clock() - start;
      if (ran || solved) ticks++;
      return ran + solved;
    },
    stats() {
      return { ticks, lastMs, pathMs, pendingPaths: paths.pending, solvedPaths: paths.serviced, spatial: spatial.size,
        tasks: Object.fromEntries([...jobs].map(([id, { calls, ms, maxMs }]) => [id, { calls, ms, maxMs }])) };
    },
    dispose() { jobs.clear(); paths.clear(); spatial.clear(); },
  };
}

export default function schedulerExtension(options = {}) {
  let system;
  return {
    id: 'scheduler', quality: SIMULATION_TIERS,
    init(ctx) { system = createSimulationScheduler(options); system.setQuality(ctx.quality); return system; },
    setQuality(tier) { system.setQuality(tier); },
    dispose() { system?.dispose(); },
  };
}
