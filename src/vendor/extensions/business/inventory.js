// GameSystems business extension: stock (what a shop has on its shelves) and the player's carried goods.
import { itemDef, ITEMS, LOOT } from './items.js';

/** Shelf stock. `Infinity` means made to order (a kitchen). */
export function createStock(entries = []) {
  const stock = new Map(), max = new Map();
  for (const { id, qty, cap = qty } of entries) { stock.set(id, qty); max.set(id, cap); }
  return {
    has: id => stock.has(id),
    count: id => stock.get(id) ?? 0,
    ids: () => [...stock.keys()],
    take(id, qty = 1) {
      const have = stock.get(id) ?? 0;
      if (have < qty) return false;
      if (Number.isFinite(have)) stock.set(id, have - qty);
      return true;
    },
    add(id, qty = 1) { stock.set(id, Math.min(max.get(id) ?? Infinity, (stock.get(id) ?? 0) + qty)); if (!max.has(id)) max.set(id, stock.get(id)); },
    restock() { for (const [id, cap] of max) stock.set(id, cap); },
    deplete(fraction) { for (const [id, qty] of stock) if (Number.isFinite(qty)) stock.set(id, Math.floor(qty * (1 - fraction))); },
    capture() { return Object.fromEntries([...stock].map(([id, qty]) => [id, Number.isFinite(qty) ? qty : -1])); },
    restore(saved) {
      for (const [id, qty] of Object.entries(saved ?? {})) {
        if (!stock.has(id) || !Number.isFinite(qty)) continue;
        stock.set(id, qty < 0 ? Infinity : Math.min(qty, max.get(id) ?? qty));
      }
    },
  };
}

/** What the player carries: bag slots (one per distinct item) with stacks. */
export function createCarry({ slots = 12 } = {}) {
  const bag = new Map();   // itemId -> qty
  const stackOf = id => itemDef(id)?.stack || 9;
  const api = {
    get slots() { return slots; },
    list: () => [...bag].map(([id, qty]) => ({ id, qty, name: itemDef(id)?.name ?? id, kind: itemDef(id)?.kind ?? 'goods' })),
    count: id => bag.get(id) ?? 0,
    get used() { return bag.size; },
    canAdd(id, qty = 1) {
      const def = itemDef(id);
      if (!def || qty <= 0) return false;
      const have = bag.get(id) ?? 0;
      if (have + qty > stackOf(id)) return false;
      return have > 0 || bag.size < slots;
    },
    add(id, qty = 1) {
      if (!api.canAdd(id, qty)) return false;
      bag.set(id, (bag.get(id) ?? 0) + qty);
      return true;
    },
    remove(id, qty = 1) {
      const have = bag.get(id) ?? 0;
      if (have < qty || qty <= 0) return false;
      if (have === qty) bag.delete(id); else bag.set(id, have - qty);
      return true;
    },
    clear() { bag.clear(); },
    capture: () => ({ slots, items: [...bag] }),
    prepareRestore(saved) {
      if (saved === undefined) return { commit() { bag.clear(); } };
      if (!saved || !Array.isArray(saved.items)) throw new Error('Invalid saved inventory');
      const next = [];
      for (const [id, qty] of saved.items) {
        if (!itemDef(id) || !Number.isSafeInteger(qty) || qty <= 0) continue;
        next.push([id, Math.min(qty, stackOf(id))]);
      }
      return { commit() { bag.clear(); for (const [id, qty] of next.slice(0, slots)) bag.set(id, qty); } };
    },
  };
  return api;
}
export { ITEMS, LOOT };
