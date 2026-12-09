// Owned weapons, bought parts, mounted attachments and finishes, with a versioned save format. Ammunition stays with the
// game's weapon states; this is what the player owns and how each weapon is built.
import { canMount, defaultAttachments } from './stats.js';

export const LOADOUT_VERSION = 1;

/**
 * @param index indexCatalog(catalog)
 * @param saved optional serialize() output. Restoring is tolerant: entries for weapons, parts or finishes the catalog no
 *   longer has are dropped and reported in `warnings`, so a catalog change never makes a save unloadable.
 */
export function createLoadout(index, saved = null) {
  const weapons = new Map();
  const warnings = [];

  function entry(id) {
    const value = weapons.get(id);
    if (!value) throw new Error(`Weapon ${id} is not owned`);
    return value;
  }

  function grant(id) {
    const weapon = index.weapon(id);
    if (weapons.has(id)) return false;
    const mounted = defaultAttachments(index, id);
    weapons.set(id, { attachments: mounted, parts: new Set(Object.values(mounted)), finish: 'factory',
      finishes: new Set(weapon.finishes ? ['factory'] : []) });
    return true;
  }

  if (saved !== null) {
    if (saved?.version !== LOADOUT_VERSION || typeof saved.weapons !== 'object' || saved.weapons === null) {
      throw new Error('Unsupported loadout save');
    }
    for (const [id, data] of Object.entries(saved.weapons)) {
      if (!index.weapons.has(id)) { warnings.push(`dropped unknown weapon ${id}`); continue; }
      grant(id);
      const own = weapons.get(id);
      for (const part of Array.isArray(data.parts) ? data.parts : []) {
        if (index.attachments.has(part) && canMount(index, id, part)) own.parts.add(part);
        else warnings.push(`dropped part ${part} on ${id}`);
      }
      for (const [slot, part] of Object.entries(data.attachments ?? {})) {
        if (part === null) { delete own.attachments[slot]; continue; }
        if (own.parts.has(part) && index.attachment(part).slot === slot) own.attachments[slot] = part;
        else warnings.push(`dropped mounted ${part} on ${id}`);
      }
      const finishes = index.finishes(index.weapon(id)).map(finish => finish.id);
      for (const finish of Array.isArray(data.finishes) ? data.finishes : []) {
        if (finishes.includes(finish)) own.finishes.add(finish);
        else warnings.push(`dropped finish ${finish} on ${id}`);
      }
      // 'factory' is the implicit finish, also for weapons without a finish set (melee, throwables).
      if (data.finish && data.finish !== 'factory' && !own.finishes.has(data.finish)) warnings.push(`dropped selected finish ${data.finish} on ${id}`);
      own.finish = own.finishes.has(data.finish) ? data.finish : 'factory';
    }
  }

  return {
    warnings,
    get owned() { return [...weapons.keys()]; },
    owns: id => weapons.has(id),
    grant,
    revoke(id) { return weapons.delete(id); },
    attachments: id => ({ ...entry(id).attachments }),
    ownsPart: (id, part) => weapons.get(id)?.parts.has(part) ?? false,
    /** Record a bought part. Returns false when it does not fit or is already owned. */
    addPart(id, part) {
      const own = entry(id);
      if (own.parts.has(part) || !canMount(index, id, part)) return false;
      own.parts.add(part);
      return true;
    },
    /** Mount an owned part, replacing whatever was on its slot. Returns the slot. */
    mount(id, part) {
      const own = entry(id);
      if (!own.parts.has(part)) throw new Error(`${part} is not owned for ${id}`);
      const { slot } = index.attachment(part);
      own.attachments[slot] = part;
      return slot;
    },
    unmount(id, slot) {
      const own = entry(id);
      const had = slot in own.attachments;
      delete own.attachments[slot];
      return had;
    },
    finish: id => entry(id).finish,
    ownsFinish: (id, finish) => weapons.get(id)?.finishes.has(finish) ?? false,
    addFinish(id, finish) {
      const own = entry(id);
      if (own.finishes.has(finish) || !index.finish(index.weapon(id), finish)) return false;
      own.finishes.add(finish);
      return true;
    },
    setFinish(id, finish) {
      const own = entry(id);
      if (!own.finishes.has(finish)) throw new Error(`${finish} is not owned for ${id}`);
      own.finish = finish;
    },
    serialize() {
      const out = {};
      for (const [id, own] of weapons) {
        const attachments = { ...own.attachments };
        // A factory part the player took off is written as null: restoring starts from the catalog defaults, and null
        // clears the slot again, so the part stays off.
        for (const slot of Object.keys(defaultAttachments(index, id))) if (!(slot in attachments)) attachments[slot] = null;
        out[id] = { attachments, parts: [...own.parts].sort(), finish: own.finish, finishes: [...own.finishes].sort() };
      }
      return { version: LOADOUT_VERSION, weapons: out };
    },
  };
}
