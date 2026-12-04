// Crash dents are expensive: every dent clones the struck body meshes on first write and recomputes their vertex normals, which
// costs milliseconds per 0.4 m cell on the detailed models. A crash reports a dent on every physics step, and a rebuilt visual
// (LOD change) replays up to 32 recorded hits at once, so the work used to land as one 40–100 ms frame.
//
// The backlog merges reports for the same cell (the dent curve sums the damage per cell anyway) and the queue runs a few
// milliseconds of cells per frame. Anything that inspects the damage flushes its backlog first.

const CELL_M = 0.4; // the vendor dent cell

export const dentKey = ({ zone, localPoint }) => `${zone ?? ''}:${localPoint.map(value => Math.round(value / CELL_M)).join(',')}`;

export function createDentBacklog() {
  const cells = new Map();
  return {
    get size() { return cells.size; },
    push(detail) {
      if (!detail?.localPoint || !detail.damage) return;
      const key = dentKey(detail);
      const queued = cells.get(key);
      // The latest report keeps the position and normal of the crush; the damage adds up.
      if (queued) cells.set(key, { ...detail, damage: Math.min(1, queued.damage + detail.damage) });
      else cells.set(key, detail);
    },
    shift() {
      for (const [key, detail] of cells) {
        cells.delete(key);
        return detail;
      }
      return undefined;
    },
    clear() { cells.clear(); },
  };
}

export function createDentQueue({ now = () => performance.now(), budgetMs = 3 } = {}) {
  const owners = new Set();
  return {
    get owners() { return owners.size; },
    add(owner) { owners.add(owner); },
    delete(owner) { owners.delete(owner); },
    // Runs queued cells until the budget is spent; at least one cell runs per call so a backlog always drains.
    pump() {
      if (!owners.size) return 0;
      const deadline = now() + budgetMs;
      let ran = 0;
      for (const owner of owners) {
        while (owner.runDent()) {
          ran++;
          if (now() >= deadline) return ran;
        }
        owners.delete(owner);
      }
      return ran;
    },
  };
}
