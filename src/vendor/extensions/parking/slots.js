// Parking slots: the registry every parking source registers into (kerb runs, shop lots, driveways, garages) and every
// consumer reads (the filler, the materialiser, the thief, the owned-car parker). Engine-free: positions are plain arrays,
// metres, world space, yaw in radians (0 faces +z), y up.
//
//   slot = { id, owner, kind, position: [x, y, z], yaw, size: [width, length], lane?, district?, tags?: string[], public?: true }
//
// `kind` is one of SLOT_KINDS. `owner` is the registering source ('kerb', a building id, a lot id). Ids are `<owner>:<local id>`
// and stay stable for a seed, so a fill that hashes the id is stable too.
export const SLOT_KINDS = Object.freeze(['curb', 'angled', 'perpendicular', 'lot', 'driveway', 'garage']);

const finite = list => list.every(Number.isFinite);

export function createSlotRegistry({ cell = 32 } = {}) {
  const slots = new Map();
  const owners = new Map();
  const grid = new Map();
  const listeners = new Set();
  const keyOf = (x, z) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
  const emit = change => { for (const fn of listeners) fn(change); };

  function normalise(owner, raw) {
    const { id, kind = 'curb', position, yaw = 0, size = [1.9, 4.8], lane, district, tags = [], public: isPublic = true } = raw;
    if (id === undefined || id === null || !SLOT_KINDS.includes(kind) || !Array.isArray(position) || position.length !== 3 ||
        !finite(position) || !Number.isFinite(yaw) || !Array.isArray(size) || !finite(size)) {
      throw new TypeError(`Invalid parking slot ${JSON.stringify(raw)}`);
    }
    return Object.freeze({ id: `${owner}:${id}`, owner, kind, position: Object.freeze([...position]), yaw, size: Object.freeze([...size]),
      lane, district, tags: Object.freeze([...tags]), public: isPublic });
  }

  function register(owner, list) {
    if (!owner || typeof owner !== 'string') throw new TypeError('A parking source needs an owner id');
    unregister(owner, false);
    const added = list.map(raw => normalise(owner, raw));
    const ids = new Set();
    for (const slot of added) {
      if (slots.has(slot.id) || ids.has(slot.id)) throw new RangeError(`Duplicate parking slot ${slot.id}`);
      ids.add(slot.id);
    }
    for (const slot of added) {
      slots.set(slot.id, slot);
      const key = keyOf(slot.position[0], slot.position[2]);
      if (!grid.has(key)) grid.set(key, new Set());
      grid.get(key).add(slot);
    }
    owners.set(owner, ids);
    emit({ type: 'registered', owner, slots: added });
    return added;
  }

  function unregister(owner, notify = true) {
    const ids = owners.get(owner);
    if (!ids) return [];
    const removed = [];
    for (const id of ids) {
      const slot = slots.get(id);
      slots.delete(id);
      grid.get(keyOf(slot.position[0], slot.position[2]))?.delete(slot);
      removed.push(slot);
    }
    owners.delete(owner);
    if (notify) emit({ type: 'unregistered', owner, slots: removed });
    return removed;
  }

  return {
    register, unregister,
    get: id => slots.get(id),
    has: id => slots.has(id),
    get size() { return slots.size; },
    all: () => [...slots.values()],
    owners: () => [...owners.keys()],
    ownedBy: owner => [...(owners.get(owner) ?? [])].map(id => slots.get(id)),
    /** Slots whose centre is within `radius` of (x, z), nearest first. `filter` gets each slot. */
    near(x, z, radius, filter) {
      const found = [];
      const reach = Math.ceil(radius / cell);
      const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
      for (let i = cx - reach; i <= cx + reach; i++) {
        for (let j = cz - reach; j <= cz + reach; j++) {
          for (const slot of grid.get(`${i},${j}`) ?? []) {
            const d = Math.hypot(slot.position[0] - x, slot.position[2] - z);
            if (d <= radius && (!filter || filter(slot, d))) found.push({ slot, distance: d });
          }
        }
      }
      return found.sort((a, b) => a.distance - b.distance);
    },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
