// Pure rules for the Latch & Lead gun store (W2): opening hours, what each tab lists, and price math. Engine-free (it reads
// the arsenal's data API only), so tests cover it without a scene or a DOM.
import { CATALOG, WEAPON_PRICES, groupOf, isFirearm } from '../combat/arsenal.js';

export const OPEN_HOUR = 9;
export const CLOSE_HOUR = 21;

export const TABS = Object.freeze([
  { id: 'sidearm', label: 'Sidearms', group: 'sidearm' },
  { id: 'primary', label: 'Long guns', group: 'primary' },
  { id: 'melee', label: 'Melee', group: 'melee' },
  { id: 'throwable', label: 'Throwables', group: 'throwable' },
  { id: 'ammo', label: 'Ammo' },
  { id: 'workbench', label: 'Workbench' },
]);

/** Slots shown on the workbench, in display order, with their headings. */
export const BENCH_SLOTS = Object.freeze([
  ['optic', 'Optic'], ['muzzle', 'Muzzle'], ['under', 'Underbarrel'], ['side', 'Side rail'], ['mag', 'Magazine'], ['stock', 'Stock'],
]);

export const STAT_LABELS = Object.freeze({
  damage: 'Damage', rate: 'Fire rate', range: 'Range', accuracy: 'Accuracy', control: 'Control', handling: 'Handling',
  mobility: 'Mobility', capacity: 'Capacity',
});

/** The store trades from 09:00 up to, but not including, 21:00 game time. */
export function storeOpen(hour, open = OPEN_HOUR, close = CLOSE_HOUR) {
  return Number.isFinite(hour) && hour >= open && hour < close;
}

export const hourLabel = hour => String(hour).padStart(2, '0') + ':00';

/** What the closed counter says, or '' while it is open. Wanted stars take priority over the hours. */
export function closedMessage({ stars = 0, hour }) {
  if (stars) return 'Latch & Lead closes its counter while you are wanted.';
  if (!storeOpen(hour)) {
    return `Latch & Lead is closed. Open ${hourLabel(OPEN_HOUR)}–${hourLabel(CLOSE_HOUR)}; come back at ${hourLabel(OPEN_HOUR)}.`;
  }
  return '';
}

/** A game-clock hour as HH:MM, for the dialog header. */
export function clockLabel(hour) {
  const minutes = Math.floor((((hour % 24) + 24) % 24) * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Catalog weapons for a weapon tab, in catalog order. */
export function weaponsForTab(tab, catalog = CATALOG) {
  const entry = TABS.find(candidate => candidate.id === tab);
  if (!entry?.group) return [];
  return catalog.weapons.filter(weapon => groupOf(weapon.id) === entry.group);
}

/** A weapon row: name, description, price and whether the player already owns it. */
export function weaponOffer(arsenal, weapon) {
  const profile = arsenal.profile(weapon.id);
  const owned = arsenal.owns(weapon.id);
  const detail = profile.firearm ? ` Includes a loaded ${profile.capacity}-round magazine.` : '';
  return { id: weapon.id, name: weapon.name, description: (weapon.description ?? '') + detail,
    price: WEAPON_PRICES[weapon.id], owned, firearm: profile.firearm };
}

/**
 * Price and size of an ammunition purchase: one catalog box, or the rounds that still fit when the reserve is nearly full
 * (priced by the round, rounded up). Null when the reserve has no room at all.
 */
export function ammoQuote(box, room) {
  if (!box || !(room > 0)) return null;
  const rounds = Math.min(box.rounds, room);
  const price = rounds === box.rounds ? box.value : Math.ceil(box.value * rounds / box.rounds);
  return { rounds, price, partial: rounds < box.rounds };
}

/** An ammunition row for an owned firearm. */
export function ammoOffer(arsenal, id) {
  const box = arsenal.ammoBox(id);
  const room = arsenal.room(id);
  const state = arsenal.state(id)?.snapshot();
  return { id, name: arsenal.index.weapon(id).name, box, room, reserve: state?.reserve ?? 0,
    reserveMax: arsenal.profile(id).reserveMax, quote: ammoQuote(box, room) };
}

/** Owned firearms, in the order the player bought them. */
export const ownedFirearms = arsenal => arsenal.owned.filter(id => isFirearm(id));

/**
 * Throwables sell one at a time. The first costs the weapon's store price (it is also how you unlock the item); later ones
 * cost one catalog box divided by the box size, rounded up. `max` is the carry cap, `count` what the player holds.
 */
export function throwableOffer(arsenal, weapon) {
  const owned = arsenal.owns(weapon.id);
  const count = arsenal.throwableCount(weapon.id);
  const room = owned ? arsenal.room(weapon.id) : null;
  const box = arsenal.ammoBox(weapon.id);
  const unit = box ? Math.ceil(box.value / box.rounds) : WEAPON_PRICES[weapon.id];
  return { id: weapon.id, name: weapon.name, description: weapon.description ?? '', owned, count, room,
    price: owned ? unit : WEAPON_PRICES[weapon.id], full: owned && room <= 0, max: owned ? count + room : null };
}

/** The mounted map for "what if this part were fitted": the part replaces its slot, or clears it when it is mounted. */
export function swapped(mounted, part) {
  const next = { ...mounted };
  if (part.mounted) delete next[part.slot];
  else next[part.slot] = part.id;
  return next;
}

/** Cost of using a part: nothing when owned, its catalog value otherwise. */
export const partCost = part => part.owned ? 0 : part.value;
export const finishCost = finish => finish.owned ? 0 : finish.value;

/** "+12" or "−5" in whole percentage points of a 0..1 bar, or '' when the change rounds to nothing. */
export function deltaLabel(delta) {
  const points = Math.round(delta * 100);
  if (!points) return '';
  return (points > 0 ? '+' : '−') + Math.abs(points);
}

/** Group a weapon's parts by slot in bench order, keeping only slots it has. */
export function partsBySlot(parts) {
  return BENCH_SLOTS.map(([slot, label]) => ({ slot, label, parts: parts.filter(part => part.slot === slot) }))
    .filter(entry => entry.parts.length);
}
