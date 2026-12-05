// Effective weapon stats: a catalog firearm plus its mounted attachments, resolved in a fixed slot order. Pure data in,
// pure data out, so the shop preview, the HUD and the shot code always agree, and a Node test can pin every number.
import { SLOTS } from './schema.js';

const clone = value => JSON.parse(JSON.stringify(value));

function getPath(object, path) {
  return path.split('.').reduce((at, key) => at?.[key], object);
}

function setPath(object, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const parent = keys.reduce((at, key) => at[key], object);
  parent[last] = value;
}

/** An indexed, frozen view of a validated catalog: weapons and attachments by id, finishes by set. */
export function indexCatalog(catalog) {
  const weapons = new Map(catalog.weapons.map(weapon => [weapon.id, weapon]));
  const attachments = new Map(catalog.attachments.map(attachment => [attachment.id, attachment]));
  return Object.freeze({
    catalog,
    weapons,
    attachments,
    weapon(id) {
      const weapon = weapons.get(id);
      if (!weapon) throw new Error(`Unknown weapon ${id}`);
      return weapon;
    },
    attachment(id) {
      const attachment = attachments.get(id);
      if (!attachment) throw new Error(`Unknown attachment ${id}`);
      return attachment;
    },
    finishes(weapon) { return catalog.finishes?.[weapon.finishes] ?? []; },
    finish(weapon, id) { return this.finishes(weapon).find(finish => finish.id === id) ?? null; },
    slot(weapon) { return catalog.classes[weapon.class].slot; },
    handling(weapon) { return catalog.classes[weapon.class].handling; },
  });
}

/** True when `attachmentId` may be mounted on `weaponId`'s slot (catalog compatibility only). */
export function canMount(index, weaponId, attachmentId) {
  const weapon = index.weapon(weaponId);
  const attachment = index.attachments.get(attachmentId);
  return Boolean(attachment && weapon.slots?.[attachment.slot]?.includes(attachmentId));
}

/** The attachments a weapon starts with (catalog `defaults`), as { slot: id }. */
export function defaultAttachments(index, weaponId) {
  return { ...(index.weapon(weaponId).defaults ?? {}) };
}

/**
 * Resolve the stats a weapon has with `mounted` ({ slot: attachmentId }). Unknown or incompatible attachments throw, so
 * a bad save cannot silently change balance. Multipliers apply before additions within a slot; slots apply in SLOTS order.
 * Returns the firearm block (for firearms) plus `optic`, `light`, `suppressed`, `capacity`, `magazineStretch` and `value`.
 */
export function resolveWeapon(index, weaponId, mounted = {}) {
  const weapon = index.weapon(weaponId);
  const base = weapon.firearm;
  if (!base) return { id: weapon.id, class: weapon.class, melee: weapon.melee ?? null, throwable: weapon.throwable ?? null, mounted: {}, value: 0 };
  const stats = clone(base);
  const baseKind = stats.sound.kind;
  let optic = null, light = null, suppressed = false, magazineStretch = 1, value = 0;
  const applied = {};
  for (const slot of SLOTS) {
    const id = mounted[slot];
    if (!id) continue;
    if (!canMount(index, weaponId, id)) throw new Error(`${id} does not fit ${weaponId} on ${slot}`);
    const attachment = index.attachment(id);
    applied[slot] = id;
    value += attachment.value;
    const ordered = [...attachment.modifiers].sort((a, b) => (a.op === 'mul' ? 0 : 1) - (b.op === 'mul' ? 0 : 1));
    for (const { stat, op, value: amount } of ordered) {
      const current = getPath(stats, stat);
      setPath(stats, stat, op === 'mul' ? current * amount : op === 'add' ? current + amount : amount);
    }
    if (attachment.optic) optic = { id, ...attachment.optic };
    if (attachment.light) light = { id, ...attachment.light };
    if (attachment.suppressor) {
      suppressed = true;
      stats.sound.kind = attachment.suppressor.sound;
    }
    if (attachment.magazine?.capacity === 'extended') {
      stats.capacity = base.extendedCapacity;
      magazineStretch = Math.min(1.8, 1 + 0.75 * (base.extendedCapacity / base.capacity - 1));
    }
  }
  const profile = soundProfile(index, stats.sound.kind);
  if (profile) {
    // A suppressor changes the blast, not the action: the weapon keeps its own mechanics sound.
    const own = soundProfile(index, baseKind);
    stats.sound.profile = { ...profile, mechanism: own?.mechanism ?? profile.mechanism };
  }
  stats.handling.moveSpeed = Math.max(0.5, stats.handling.moveSpeed);
  stats.spread.aim = Math.min(stats.spread.aim, stats.spread.hip);
  return {
    id: weapon.id, class: weapon.class, ...stats, mounted: applied, optic, light, suppressed,
    magazineStretch, reserveMax: base.capacity * 5, value,
  };
}

/** The gunshot mix for a sound kind (catalog `soundProfiles`, read by GameSystems gunshot-audio), or null. */
export function soundProfile(index, kind) {
  const profile = index.catalog.soundProfiles?.[kind];
  return profile ? { ...profile } : null;
}

/**
 * The fields W1's pose layer reads (OpenCity docs/W1_WEAPON_ANIMATION_NOTES.md section 3.3), in its flat shape. Pass
 * resolved stats to see attachments (a stock or grip lowers recoil); otherwise the catalog values are used.
 */
export function animProfile(index, weaponId, stats = null) {
  const weapon = index.weapon(weaponId);
  const f = stats?.recoil ? stats : weapon.firearm;
  return {
    id: weapon.id,
    animClass: weapon.animClass,
    hands: weapon.hands,
    massKg: weapon.dimensions.mass,
    holster: weapon.holster,
    recoil: f?.recoil.vertical ?? 0,
    recovery: f?.recoil.recovery ?? 0,
    reload: f?.reload ?? 0,
    mechanism_axis_local: weapon.firearm?.mechanism_axis_local ?? null,
    magazine_insertion_axis_local: weapon.firearm?.magazine_insertion_axis_local ?? null,
  };
}

const clamp01 = value => Math.max(0, Math.min(1, value));

/**
 * Normalised 0..1 bars for a shop or HUD comparison. Higher is better on every bar. The scales are fixed (not relative to
 * the current catalog) so adding a weapon never moves another weapon's bars.
 */
export function statBars(stats) {
  if (!stats?.damage) return null;
  const perShot = stats.damage * stats.pellets;
  return {
    damage: clamp01(perShot / 150),
    rate: clamp01((1 / stats.interval) / 13),
    range: clamp01(stats.range / 360),
    accuracy: clamp01(1 - stats.spread.aim / 0.03),
    control: clamp01(1 - (stats.recoil.vertical + stats.recoil.horizontal) / 0.06),
    handling: clamp01(1 - (stats.handling.aimTime - 0.1) / 0.45),
    mobility: clamp01((stats.handling.moveSpeed - 0.84) / 0.18),
    capacity: clamp01(stats.capacity / 100),
  };
}

/** Bar-by-bar difference between two resolved stat sets (after - before), for "+12 %" style deltas. */
export function compareBars(before, after) {
  const a = statBars(before), b = statBars(after);
  if (!a || !b) return null;
  return Object.fromEntries(Object.keys(a).map(key => [key, b[key] - a[key]]));
}
