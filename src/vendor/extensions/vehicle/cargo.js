import { stateId } from '../host/state.js';
import { positive } from '../host/system.js';
import { vehicleBox } from './definition.js';

const EPS = 1e-8;
const liters = size => size.reduce((volume, axis) => volume * axis, 1000);
const sorted = size => [...size].sort((a, b) => a - b);
const fits = (size, limit) => sorted(size).every((axis, i) => axis <= limit[i] + EPS);
export const copyCargoItem = item => ({ ...item, sizeM: [...item.sizeM] });

export function createCargo(cargo) {
  const capacityL = Math.min(cargo.capacityL, liters(cargo.sizeM));
  const box = sorted(cargo.sizeM), maximum = sorted(cargo.maxItemM);
  const items = new Map();
  let usedL = 0, massKg = 0;

  return {
    get massKg() { return massKg; },
    has: id => items.has(id),
    state: () => ({ ...cargo, sizeM: [...cargo.sizeM], offsetM: [...cargo.offsetM], maxItemM: [...cargo.maxItemM],
      capacityL, usedL, massKg, items: Array.from(items.values(), copyCargoItem) }),
    capture: () => Array.from(items.values(), copyCargoItem),
    store(raw) {
      const item = { id: stateId(raw?.id, 'cargo item id'), sizeM: vehicleBox(raw.sizeM, 'cargo item sizeM'),
        massKg: positive(raw.massKg, 'cargo item massKg', true) };
      if (items.has(item.id)) return { ok: false, reason: 'duplicate-item' };
      if (!fits(item.sizeM, box) || !fits(item.sizeM, maximum)) return { ok: false, reason: 'too-large' };
      const volumeL = liters(item.sizeM);
      if (usedL + volumeL > capacityL + EPS) return { ok: false, reason: 'full' };
      positive(massKg + item.massKg, 'total cargo mass', true);
      items.set(item.id, item);
      usedL += volumeL;
      massKg += item.massKg;
      return { ok: true, item: copyCargoItem(item) };
    },
    take(id) {
      stateId(id, 'cargo item id');
      const item = items.get(id);
      if (!item) return { ok: false, reason: 'missing-item' };
      items.delete(id);
      if (items.size) {
        // Recompute after removal so repeated transfers cannot accumulate roundoff.
        const remaining = [...items.values()];
        usedL = remaining.reduce((sum, entry) => sum + liters(entry.sizeM), 0);
        massKg = remaining.reduce((sum, entry) => sum + entry.massKg, 0);
      } else {
        usedL = 0;
        massKg = 0;
      }
      return { ok: true, item: copyCargoItem(item) };
    },
  };
}

export function restoreCargo(definition, items = []) {
  if (!Array.isArray(items)) throw new TypeError('Invalid saved cargo items');
  if (!definition && items.length) throw new Error('Vehicle has no cargo hold');
  if (!definition) return null;
  const cargo = createCargo(definition);
  for (const item of items) {
    const placed = cargo.store(item);
    if (!placed.ok) throw new Error(`Invalid saved cargo: ${placed.reason}`);
  }
  return cargo;
}
