// Crash dents clone the struck body meshes on first write and update their vertex normals. A rebuilt visual
// (LOD change) replays up to 32 recorded hits at once, so the work used to land as one 40–100 ms frame.
//
// The backlog merges the reports of one crash at one spot (the crumple keeps only the deepest of them anyway) and the queue runs a
// few milliseconds of dent jobs (about one struck mesh each) per frame. Anything that inspects the damage flushes its backlog first.

const CELL_M = 0.5; // the crumple's spot cell (vehicle-damage crumple.js)

// A crush report: a contact point and a severity, the crash's delta-v (vehicle:crumple and crash damage) or a damage amount (shots,
// blasts). vehicle:crumple carries no damage at all: it is reported from a far lower delta-v than health damage starts.
const crushes = detail => Boolean(detail?.localPoint) && (Number.isFinite(detail.deltaV) ? detail.deltaV > 0 : detail.damage > 0);

// Crush and health reports for the same contact share a spot. Health reports carry a zone while crush reports may omit it.
const dentKey = ({ crash, localPoint }) => crash === undefined ? Symbol()
  : `${crash}:${localPoint.map(value => Math.round(value / CELL_M)).join(',')}`;

export function createDentBacklog() {
  const cells = new Map();
  const larger = (a, b) => Number.isFinite(a) ? Math.max(a, Number.isFinite(b) ? b : 0) : b;
  return {
    get size() { return cells.size; },
    push(detail) {
      if (!crushes(detail)) return;
      const key = dentKey(detail);
      const queued = cells.get(key);
      // The latest report keeps the position and normal of the crush; the severity is the largest reported.
      if (queued) cells.set(key, { ...detail, deltaV: larger(queued.deltaV, detail.deltaV), damage: larger(queued.damage, detail.damage) });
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
    // At least one job runs per call so a backlog always drains.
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
