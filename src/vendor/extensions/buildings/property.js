import { jsonState, stateId } from '../host/state.js';
import { finite } from '../host/system.js';

// Property ledger: which properties (rooms, flats, lock-ups, warehouses) the player owns or rents, until when, and
// which one is the current safehouse. Money is the host's: it checks the price (`quote`) and calls `buy` or `rent`
// once paid. Days are the host's day counter (whole or fractional). Checkpoint provider shape: capture() and
// prepareRestore(state) → { commit, notify }.

export const PROPERTY_SCHEMA = 'gamesystems.property.v1';
export const PROPERTY_KINDS = Object.freeze(['buy', 'rent', 'free']);

export function createPropertyLedger({ emit = () => {}, today = () => 0 } = {}) {
  const properties = new Map();
  let safehouse = null;

  const get = id => { const p = properties.get(id); if (!p) throw new Error(`Unknown property ${id}`); return p; };
  const view = p => ({ id: p.id, kind: p.kind, label: p.label, price: p.price, rentPerDay: p.rentPerDay, owned: owns(p.id),
    paidUntil: p.paidUntil, safehouse: p.safehouse, garage: p.garage, current: safehouse === p.id });
  function owns(id) {
    const p = properties.get(id);
    if (!p || !p.owned) return false;
    return p.kind !== 'rent' || p.paidUntil > today();
  }

  const api = {
    /** Declare a property (from a placed descriptor's `properties` or a host table). Re-adding keeps ownership. */
    add({ id, kind = 'buy', label = id, price = 0, rentPerDay = 0, safehouse: canSleep = false, garage = null, owned = false }) {
      stateId(id, 'property id');
      if (!PROPERTY_KINDS.includes(kind)) throw new RangeError(`Unknown property kind ${kind}`);
      const existing = properties.get(id);
      const p = { id, kind, label, price: finite(price, 'price'), rentPerDay: finite(rentPerDay, 'rentPerDay'), safehouse: !!canSleep, garage,
        owned: existing?.owned ?? (kind === 'free' || !!owned), paidUntil: existing?.paidUntil ?? 0, initial: kind === 'free' || !!owned };
      properties.set(id, p);
      return view(p);
    },
    has: id => properties.has(id),
    property: id => properties.has(id) ? view(properties.get(id)) : null,
    properties: ({ owned } = {}) => [...properties.values()].filter(p => owned == null || owns(p.id) === owned).map(view),
    owns,
    /** What the next step costs: { action: 'buy' | 'rent' | null, price }. `days` applies to rent. */
    quote(id, { days = 1 } = {}) {
      const p = get(id);
      if (p.kind === 'buy') return owns(id) ? { action: null, price: 0 } : { action: 'buy', price: p.price };
      if (p.kind === 'rent') return { action: 'rent', price: p.rentPerDay * days, until: Math.max(p.paidUntil, today()) + days };
      return { action: null, price: 0 };
    },
    buy(id) {
      const p = get(id);
      if (p.kind !== 'buy') throw new Error(`${id} is not for sale`);
      if (p.owned) return false;
      p.owned = true;
      emit('property:bought', { property: id, price: p.price });
      return true;
    },
    /** Rent (or extend) for `days`. Returns the new paid-until day. */
    rent(id, { days = 1 } = {}) {
      const p = get(id);
      if (p.kind !== 'rent') throw new Error(`${id} is not for rent`);
      p.owned = true;
      p.paidUntil = Math.max(p.paidUntil, today()) + finite(days, 'days');
      emit('property:rented', { property: id, until: p.paidUntil });
      return p.paidUntil;
    },
    release(id) {
      const p = get(id);
      if (!p.owned) return false;
      p.owned = false; p.paidUntil = 0;
      if (safehouse === id) safehouse = null;
      emit('property:released', { property: id });
      return true;
    },
    /** Make an owned property with a bed the current safehouse (respawn and save point). */
    setSafehouse(id) {
      const p = get(id);
      if (!p.safehouse || !owns(id)) return false;
      safehouse = id;
      emit('property:safehouse', { property: id });
      return true;
    },
    safehouse: () => safehouse,
    /** Lapse rents whose paid time ran out; call once per in-game hour or day. */
    step() {
      for (const p of properties.values()) {
        if (p.kind === 'rent' && p.owned && p.paidUntil <= today()) {
          p.owned = false;
          if (safehouse === p.id) safehouse = null;
          emit('property:lapsed', { property: p.id });
        }
      }
    },
    capture() {
      return { schema: PROPERTY_SCHEMA, safehouse,
        properties: [...properties.values()].filter(p => p.owned || p.paidUntil).map(p => ({ id: p.id, owned: p.owned, paidUntil: p.paidUntil })) };
    },
    prepareRestore(raw) {
      let state = null;
      if (raw != null) {
        const data = jsonState(raw);
        if (data?.schema !== PROPERTY_SCHEMA || !Array.isArray(data.properties)) throw new Error('Damaged property save');
        const seen = new Set();
        for (const item of data.properties) {
          stateId(item?.id, 'property id');
          if (seen.has(item.id)) throw new Error(`Duplicate property ${item.id}`);
          seen.add(item.id);
          if (typeof item.owned !== 'boolean' || !Number.isFinite(item.paidUntil)) throw new Error(`Damaged property ${item.id}`);
        }
        if (data.safehouse != null) stateId(data.safehouse, 'safehouse');
        state = data;
      }
      return {
        commit() {
          const saved = new Map((state?.properties ?? []).map(item => [item.id, item]));
          for (const p of properties.values()) {
            const item = saved.get(p.id);
            p.owned = item ? item.owned : p.initial;
            p.paidUntil = item ? item.paidUntil : 0;
          }
          safehouse = state?.safehouse && properties.has(state.safehouse) ? state.safehouse : null;
        },
        notify() { emit('property:restored', { owned: api.properties({ owned: true }).map(p => p.id) }); },
      };
    },
    restore(raw) { const plan = api.prepareRestore(raw); plan.commit(); plan.notify(); },
    dispose() { properties.clear(); safehouse = null; },
  };
  return api;
}
