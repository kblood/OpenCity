import { finite, positive, tierState, extension } from '../host/system.js';
import { jsonState, stateId, booleanState } from '../host/state.js';

// Vehicle-ownership registry and garages. Engine-free and class-aware: it knows which vehicle classes fit which slot
// kinds, who owns which garage at which capacity tier, and where every owned vehicle is. It never spawns, renders or
// prices anything: the host does that from the events and the records. Time comes from the injected `now()` clock.

export const VEHICLE_CLASSES = Object.freeze(['car', 'motorcycle', 'bicycle', 'boat', 'helicopter', 'plane']);
/** Slot kind → the vehicle classes that fit it. */
export const SLOT_FITS = Object.freeze({
  car: Object.freeze(['car', 'motorcycle', 'bicycle']),
  bike: Object.freeze(['motorcycle', 'bicycle']),
  berth: Object.freeze(['boat']),
  pad: Object.freeze(['helicopter']),
  hangar: Object.freeze(['helicopter', 'plane']),
});
export const GARAGE_KINDS = Object.freeze(['safehouse', 'lockup', 'warehouse', 'lot', 'boathouse', 'berth', 'hangar', 'helipad', 'impound']);
export const STATUSES = Object.freeze(['out', 'stored', 'delivering', 'impounded', 'destroyed']);
export const SCHEMA = 'gamesystems.garages.v1';
export const capabilities = Object.freeze({ id: 'garages', schema: SCHEMA, classes: VEHICLE_CLASSES, slotKinds: Object.keys(SLOT_FITS),
  garageKinds: GARAGE_KINDS, statuses: STATUSES, engineFree: true });

const point = (value, name) => {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) throw new TypeError(`${name} needs three finite numbers`);
  return [...value];
};
const plain = value => value == null ? null : jsonState(value, { maxBytes: 256 * 1024 });
const copy = record => record && jsonState(record);

/**
 * @param {object} [options]
 * @param {(name: string, detail: object) => void} [options.emit]
 * @param {() => number} [options.now] game clock in seconds (deterministic in tests)
 * @param {(build: object|null, record: object) => object|null} [options.resetCondition] what an insurance claim does to
 *   the build record. Pass the vehicle lane's repair (vehicle-spec `resetCondition`); the default keeps the build as it is,
 *   because a build schema may require its `condition`.
 * @param {Record<string, string[]>} [options.fits] slot kind → classes (defaults to SLOT_FITS)
 */
export function createVehicleRegistry({ emit = () => {}, now = () => 0, quality = 'high', fits = SLOT_FITS,
  classes = VEHICLE_CLASSES, resetCondition = build => build } = {}) {
  const tiers = tierState(quality);
  const garages = new Map();
  const vehicles = new Map();
  const worlds = new Map();
  let serial = 0;
  let disposed = false;
  const live = () => { if (disposed) throw new Error('Vehicle registry is disposed'); };
  const send = (name, detail) => { try { emit(name, detail); } catch (error) { queueMicrotask(() => { throw error; }); } };
  const clock = () => finite(now(), 'now()');
  const klass = value => { if (!classes.includes(value)) throw new RangeError(`Unknown vehicle class: ${value}`); return value; };
  const garageOf = id => { const g = garages.get(id); if (!g) throw new Error(`Unknown garage: ${id}`); return g; };
  const vehicleOf = id => { const v = vehicles.get(id); if (!v) throw new Error(`Unknown vehicle: ${id}`); return v; };
  const capacityOf = g => g.owned ? g.tiers[g.tier].slots : 0;
  const usable = (g, slotId) => g.slots.findIndex(s => s.id === slotId) < capacityOf(g);
  const fitsSlot = (slot, cls) => (fits[slot.kind] ?? []).includes(cls);
  const occupant = (garageId, slotId) => {
    for (const v of vehicles.values()) if (v.garage === garageId && v.slot === slotId) return v;
    return null;
  };
  function freeSlot(g, cls, self = null) {
    const count = capacityOf(g);
    for (let i = 0; i < count; i++) {
      const slot = g.slots[i], taker = occupant(g.id, slot.id);
      if (fitsSlot(slot, cls) && (!taker || taker === self)) return slot;
    }
    return null;
  }
  function findSpace(cls, prefer, self) {
    const order = [...garages.values()].filter(g => g.owned && g.kind !== 'impound');
    if (prefer) order.sort((a, b) => (b.id === prefer) - (a.id === prefer));
    for (const g of order) {
      const slot = freeSlot(g, cls, self);
      if (slot) return { garage: g, slot };
    }
    return null;
  }
  const refuse = reason => ({ ok: false, reason });
  const view = v => copy(v);

  const api = {
    capabilities,
    get quality() { return tiers.quality; },
    // The registry is data only: every tier keeps every record (tiers never change outcomes).
    setQuality: tiers.setQuality,

    /** Declares a garage. `slots` in order; `tiers` [{ slots, price }] ascending; `owned` starts at tier 0. */
    addGarage({ id, kind = 'lockup', label = id, slots = [], tiers: levels, owned = false, tier = 0, property = null, position = null } = {}) {
      live(); stateId(id, 'garage id');
      if (garages.has(id)) throw new Error(`Duplicate garage: ${id}`);
      if (!GARAGE_KINDS.includes(kind)) throw new RangeError(`Unknown garage kind: ${kind}`);
      if (!Array.isArray(slots) || !slots.length) throw new TypeError('A garage needs at least one slot');
      const seen = new Set();
      const list = slots.map(({ id: slotId, kind: slotKind = 'car', position: at = null, yaw = 0 } = {}) => {
        stateId(slotId, 'slot id');
        if (seen.has(slotId)) throw new Error(`Duplicate slot: ${slotId}`);
        if (!fits[slotKind]) throw new RangeError(`Unknown slot kind: ${slotKind}`);
        seen.add(slotId);
        return Object.freeze({ id: slotId, kind: slotKind, position: point(at, 'slot position'), yaw: finite(yaw, 'yaw') });
      });
      const ladder = (levels ?? [{ slots: list.length, price: 0 }]).map(({ slots: count, price = 0 }) => {
        if (!Number.isInteger(count) || count < 1 || count > list.length) throw new RangeError('Tier slot count must be 1..slots.length');
        return Object.freeze({ slots: count, price: positive(price, 'price', true) });
      });
      for (let i = 1; i < ladder.length; i++) if (ladder[i].slots <= ladder[i - 1].slots) throw new RangeError('Tiers must add slots');
      if (!Number.isInteger(tier) || tier < 0 || tier >= ladder.length) throw new RangeError('Invalid starting tier');
      const g = { id, kind, label: String(label), slots: list, tiers: ladder, tier, owned: booleanState(owned, 'owned'),
        property: property == null ? null : stateId(property, 'property'), position: point(position, 'garage position') };
      g.initial = { owned: g.owned, tier };
      garages.set(id, g);
      return api.garage(id);
    },
    garage(id) {
      const g = garageOf(id);
      return { id: g.id, kind: g.kind, label: g.label, owned: g.owned, tier: g.tier, tiers: g.tiers, capacity: capacityOf(g),
        property: g.property, position: g.position && [...g.position], slots: g.slots.map(s => ({ ...s, position: s.position && [...s.position] })) };
    },
    garages() { return [...garages.keys()].map(api.garage); },
    capacity(id) { return capacityOf(garageOf(id)); },
    /** What the next purchase step costs: buy at tier 0, else the next tier, else nothing. */
    quote(id) {
      const g = garageOf(id);
      if (!g.owned) return { action: 'purchase', price: g.tiers[0].price, slots: g.tiers[0].slots };
      const next = g.tiers[g.tier + 1];
      return next ? { action: 'upgrade', price: next.price, slots: next.slots } : { action: null, price: 0, slots: capacityOf(g) };
    },
    purchase(id) {
      live(); const g = garageOf(id);
      if (g.owned) return refuse('owned');
      if (g.kind === 'impound') return refuse('not-for-sale');
      g.owned = true; g.tier = 0;
      send('garages:purchased', { garage: id, capacity: capacityOf(g) });
      return { ok: true, capacity: capacityOf(g) };
    },
    upgrade(id) {
      live(); const g = garageOf(id);
      if (!g.owned) return refuse('not-owned');
      if (g.tier + 1 >= g.tiers.length) return refuse('max-tier');
      g.tier += 1;
      send('garages:upgraded', { garage: id, tier: g.tier, capacity: capacityOf(g) });
      return { ok: true, tier: g.tier, capacity: capacityOf(g) };
    },
    /** Free usable slots for a class (over every owned garage, or one). */
    space(cls, garageId) {
      klass(cls);
      const list = garageId ? [garageOf(garageId)] : [...garages.values()].filter(g => g.owned && g.kind !== 'impound');
      let free = 0;
      for (const g of list) for (let i = 0; i < capacityOf(g); i++) {
        if (fitsSlot(g.slots[i], cls) && !occupant(g.id, g.slots[i].id)) free++;
      }
      return free;
    },

    /**
     * Takes ownership of a vehicle and reserves a slot for it (prefer `garage`). `status` is `out` for a vehicle in the
     * world (claimed or bought on the street) or `stored` when it is delivered straight into its slot.
     */
    register({ id, class: cls = 'car', model, build = null, insured = false, garage = null, slot = null, status = 'out', worldId = null } = {}) {
      live(); klass(cls); stateId(model, 'model');
      if (!['out', 'stored'].includes(status)) throw new RangeError('register status is out or stored');
      let vid = id;
      if (vid == null) { do vid = `owned-${++serial}`; while (vehicles.has(vid)); }
      stateId(vid, 'vehicle id');
      if (vehicles.has(vid)) return refuse('registered');
      if (worldId != null && worlds.has(worldId)) return refuse('bound');
      let place;
      if (garage && slot) {
        const g = garageOf(garage), s = g.slots.find(item => item.id === slot);
        if (!s || !usable(g, slot) || !fitsSlot(s, cls) || occupant(garage, slot)) return refuse('slot-unavailable');
        place = { garage: g, slot: s };
      } else place = findSpace(cls, garage);
      if (!place) return refuse('no-space');
      const record = { id: vid, class: cls, model, build: plain(build), status, garage: place.garage.id, slot: place.slot.id,
        insured: booleanState(insured, 'insured'), worldId: null, fee: 0, readyAt: null, target: null, acquiredAt: clock() };
      vehicles.set(vid, record);
      if (worldId != null) api.bind(vid, worldId);
      send('garages:registered', { id: vid, class: cls, model, garage: record.garage, slot: record.slot, status });
      return { ok: true, id: vid, garage: record.garage, slot: record.slot };
    },
    vehicle(id) { return view(vehicleOf(id)); },
    vehicles({ status, garage, class: cls } = {}) {
      return [...vehicles.values()].filter(v => (!status || v.status === status) && (!garage || v.garage === garage) &&
        (!cls || v.class === cls)).map(view);
    },
    /** The slot a vehicle may park in at a garage now (its own reserved slot there, or a free one), or null. */
    slotFor(id, garageId) {
      const v = vehicleOf(id), g = garageOf(garageId);
      if (!g.owned) return null;
      const own = v.garage === g.id && usable(g, v.slot) ? g.slots.find(s => s.id === v.slot) : null;
      const slot = own ?? freeSlot(g, v.class, v);
      return slot ? { ...slot, position: slot.position && [...slot.position] } : null;
    },
    /** Parks an owned vehicle in a garage slot (moving its reservation there). Works from `out` or `stored`. */
    store(id, garageId, slotId = null, build) {
      live(); const v = vehicleOf(id), g = garageOf(garageId);
      if (!['out', 'stored'].includes(v.status)) return refuse(v.status);
      if (!g.owned) return refuse('not-owned');
      let slot;
      if (slotId) {
        slot = g.slots.find(s => s.id === slotId);
        const taker = slot && occupant(g.id, slot.id);
        if (!slot || !usable(g, slotId) || !fitsSlot(slot, v.class) || (taker && taker !== v)) return refuse('slot-unavailable');
      } else slot = api.slotFor(id, garageId);
      if (!slot) return refuse('full');
      const from = { garage: v.garage, slot: v.slot };
      Object.assign(v, { garage: g.id, slot: slot.id, status: 'stored', target: null, readyAt: null });
      if (build !== undefined) v.build = plain(build);
      send('garages:stored', { id, garage: g.id, slot: slot.id, from });
      return { ok: true, garage: g.id, slot: slot.id };
    },
    /** Takes a stored vehicle out (the host has it in the world now). */
    retrieve(id, worldId) {
      live(); const v = vehicleOf(id);
      if (v.status !== 'stored') return refuse(v.status);
      v.status = 'out';
      if (worldId != null) api.bind(id, worldId);
      send('garages:retrieved', { id, garage: v.garage, slot: v.slot });
      return { ok: true };
    },
    updateBuild(id, build) { live(); vehicleOf(id).build = plain(build); send('garages:build', { id }); },
    setInsured(id, insured) { live(); vehicleOf(id).insured = booleanState(insured, 'insured'); },
    /** Host entity id ↔ record, for the vehicle currently in the world. */
    bind(id, worldId) {
      live(); const v = vehicleOf(id);
      if (worldId == null) throw new TypeError('bind needs a world id');
      const other = worlds.get(worldId);
      if (other && other !== id) throw new Error(`World id already bound: ${worldId}`);
      if (v.worldId != null) worlds.delete(v.worldId);
      v.worldId = worldId; worlds.set(worldId, id);
    },
    unbind(id) { const v = vehicleOf(id); if (v.worldId != null) worlds.delete(v.worldId); v.worldId = null; },
    byWorld(worldId) { const id = worlds.get(worldId); return id ? view(vehicles.get(id)) : null; },

    /** The vehicle was wrecked in the world. It keeps its slot until it is claimed or forfeited. */
    destroyed(id) {
      live(); const v = vehicleOf(id);
      if (v.status === 'destroyed') return refuse('destroyed');
      api.unbind(id);
      Object.assign(v, { status: 'destroyed', lostAt: clock(), target: null, readyAt: null });
      send('garages:destroyed', { id, insured: v.insured });
      return { ok: true, insured: v.insured };
    },
    /** Insurance: a destroyed insured vehicle comes back to its slot after `delay` seconds with its condition reset. */
    claim(id, { fee = 0, delay = 0 } = {}) {
      live(); const v = vehicleOf(id);
      if (v.status !== 'destroyed') return refuse(v.status);
      if (!v.insured) return refuse('uninsured');
      positive(fee, 'fee', true); positive(delay, 'delay', true);
      Object.assign(v, { status: 'delivering', fee, readyAt: clock() + delay, target: null, build: plain(resetCondition(v.build, view(v))) });
      send('garages:claimed', { id, fee, readyAt: v.readyAt });
      return { ok: true, fee, readyAt: v.readyAt };
    },
    /** Police or tow truck took the vehicle; it waits at `lot` (a garage id of kind impound, or null) for `fee`. */
    impound(id, { fee = 0, lot = null } = {}) {
      live(); const v = vehicleOf(id);
      if (!['out', 'stored'].includes(v.status)) return refuse(v.status);
      if (lot != null && garageOf(lot).kind !== 'impound') throw new RangeError('lot must be an impound garage');
      api.unbind(id);
      Object.assign(v, { status: 'impounded', fee: positive(fee, 'fee', true), lot, impoundedAt: clock() });
      send('garages:impounded', { id, fee, lot });
      return { ok: true };
    },
    /** Pays out of impound (the host charges `fee`); the vehicle is `out` at the lot and the host spawns it there. */
    recover(id) {
      live(); const v = vehicleOf(id);
      if (v.status !== 'impounded') return refuse(v.status);
      const { fee, lot } = v;
      Object.assign(v, { status: 'out', fee: 0, lot: null });
      send('garages:recovered', { id, fee, lot });
      return { ok: true, fee, lot };
    },
    /** Valet ("call your car"): a stored vehicle, or one out but not in the world, arrives at `position` after `delay`. */
    deliver(id, { position, yaw = 0, delay = 0, fee = 0 } = {}) {
      live(); const v = vehicleOf(id);
      if (v.status !== 'stored' && !(v.status === 'out' && v.worldId == null)) return refuse(v.status === 'out' ? 'in-world' : v.status);
      positive(delay, 'delay', true); positive(fee, 'fee', true);
      Object.assign(v, { status: 'delivering', readyAt: clock() + delay, fee, target: { position: point(position, 'position'), yaw: finite(yaw, 'yaw') } });
      send('garages:delivering', { id, readyAt: v.readyAt, fee });
      return { ok: true, readyAt: v.readyAt, fee };
    },
    /** Completes deliveries and claims that are due. Returns the ids that changed. */
    step(time = clock()) {
      finite(time, 'time');
      const done = [];
      for (const v of vehicles.values()) {
        if (v.status !== 'delivering' || v.readyAt > time) continue;
        const target = v.target;
        Object.assign(v, { status: target ? 'out' : 'stored', readyAt: null, target: null, fee: 0 });
        done.push(v.id);
        send('garages:delivered', target ? { id: v.id, position: target.position, yaw: target.yaw } : { id: v.id, garage: v.garage, slot: v.slot });
      }
      return done;
    },
    /** Gives up ownership (sold, forfeited after an uninsured loss, crushed). Frees its slot. */
    sell(id, { reason = 'sold' } = {}) {
      live(); const v = vehicleOf(id);
      api.unbind(id);
      vehicles.delete(id);
      send('garages:sold', { id, reason, garage: v.garage, slot: v.slot });
      return { ok: true };
    },
    /** Usable slots of a garage with what occupies them (`display` is true when the vehicle should stand there now). */
    displaySlots(garageId) {
      const g = garageOf(garageId), count = capacityOf(g);
      return g.slots.slice(0, count).map(slot => {
        const v = occupant(g.id, slot.id);
        return { slot: { ...slot, position: slot.position && [...slot.position] }, vehicle: v ? view(v) : null,
          display: Boolean(v && v.status === 'stored') };
      });
    },

    capture() {
      return jsonState({ schema: SCHEMA, serial,
        garages: [...garages.values()].map(({ id, owned, tier }) => ({ id, owned, tier })),
        vehicles: [...vehicles.values()].map(({ worldId, ...record }) => record) });
    },
    /** Checkpoint contract: validates everything first, commits silently, notifies after. `null` is an empty save. */
    prepareRestore(raw) {
      const data = migrate(raw == null ? { schema: SCHEMA, serial: 0, garages: [], vehicles: [] } : jsonState(raw));
      const owned = new Map();
      for (const { id, owned: isOwned, tier } of data.garages) {
        const g = garageOf(id);
        if (typeof isOwned !== 'boolean' || !Number.isInteger(tier) || tier < 0 || tier >= g.tiers.length) throw new Error(`Invalid saved garage: ${id}`);
        owned.set(id, { owned: isOwned, tier });
      }
      const restored = new Map(), taken = new Set();
      for (const saved of data.vehicles) {
        stateId(saved.id, 'vehicle id'); klass(saved.class); stateId(saved.model, 'model');
        if (restored.has(saved.id)) throw new Error(`Duplicate saved vehicle: ${saved.id}`);
        if (!STATUSES.includes(saved.status)) throw new Error(`Invalid saved status: ${saved.status}`);
        const g = garageOf(saved.garage), s = g.slots.find(item => item.id === saved.slot);
        const state = owned.get(g.id) ?? g.initial;
        if (!s || !state.owned || g.slots.indexOf(s) >= g.tiers[state.tier].slots || !fitsSlot(s, saved.class)) throw new Error(`Saved slot unavailable: ${saved.id}`);
        const key = g.id + '\u0000' + s.id;
        if (taken.has(key)) throw new Error(`Two saved vehicles share a slot: ${key}`);
        taken.add(key);
        restored.set(saved.id, { ...saved, build: plain(saved.build), insured: booleanState(saved.insured, 'insured'), worldId: null });
      }
      if (!Number.isSafeInteger(data.serial) || data.serial < 0) throw new Error('Invalid saved serial');
      return {
        commit() {
          for (const g of garages.values()) Object.assign(g, owned.get(g.id) ?? g.initial);
          vehicles.clear(); worlds.clear();
          for (const [id, record] of restored) vehicles.set(id, record);
          serial = data.serial;
        },
        notify() { send('garages:restored', { vehicles: restored.size }); },
      };
    },
    restore(raw) { const plan = api.prepareRestore(raw); plan.commit(); plan.notify(); },
    dispose() { disposed = true; garages.clear(); vehicles.clear(); worlds.clear(); },
  };
  return api;
}

/** Schema migration chain. Each step lifts one older shape; v1 is current. */
export const MIGRATIONS = Object.freeze({});
function migrate(data) {
  let current = data, guard = 0;
  while (current?.schema !== SCHEMA) {
    const step = MIGRATIONS[current?.schema];
    if (!step || ++guard > 8) throw new Error(`Unsupported garages save: ${current?.schema}`);
    current = step(current);
  }
  if (!Array.isArray(current.garages) || !Array.isArray(current.vehicles)) throw new Error('Damaged garages save');
  return current;
}

export default options => extension('garages', createVehicleRegistry, options);
