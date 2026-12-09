// The player's weapons, driven by the GameSystems weapons catalog (W2): what is owned, how each weapon is built
// (attachments and finish), ammunition per weapon, the equipped weapon per slot, and the save format with migration from
// the two-gun inventory. Engine-free, so the store and the tests use it without a scene.
import catalogData from '../../vendor/extensions/weapons/catalog.json' with { type: 'json' };
import {
  animProfile, canMount, compareBars, createLoadout, createWeaponState, indexCatalog, resolveWeapon, statBars,
} from '../../vendor/extensions/weapons/index.js';

export const CATALOG = catalogData;
export const INDEX = indexCatalog(catalogData);
export const GROUPS = Object.freeze(['sidearm', 'primary', 'melee', 'throwable']);
export const SAVE_VERSION = 2;
// The two-gun inventory saved arrays in this order (OpenCity before W2).
const LEGACY_IDS = Object.freeze(['kestrel', 'tern']);
const STARTER = 'kestrel';
const THROWABLE_MAX = 6;

// OpenCity store prices for weapons. Attachments, finishes and ammunition use the catalog's `value`.
export const WEAPON_PRICES = Object.freeze({
  kestrel: 95, pipit: 80, morrow: 160, vesper: 210, harrier: 240, brant: 260, tern: 165, corvid: 420, osprey: 560,
  rook: 520, heron: 780, auk: 900, pip: 120, shear: 45, bat: 25, crowbar: 20, pipe: 15, dagger: 60, gladius: 140,
  short_sword: 160, arming_sword: 190, longsword: 260, saber: 210, rapier: 230, falchion: 200,
});

export const groupOf = id => CATALOG.classes[INDEX.weapon(id).class].slot;
export const isFirearm = id => Boolean(INDEX.weapon(id).firearm);

/** Combat's view of resolved stats: the fields the shot, recoil, sound and HUD code read. */
export function combatProfile(id, mounted = {}) {
  const weapon = INDEX.weapon(id);
  const stats = resolveWeapon(INDEX, id, mounted);
  const base = { id, name: weapon.name, group: groupOf(id), class: weapon.class, anim: animProfile(INDEX, id, stats),
    firearm: Boolean(weapon.firearm), melee: weapon.melee ?? null, throwable: weapon.throwable ?? null, stats };
  if (!weapon.firearm) return Object.freeze(base);
  return Object.freeze({
    ...base,
    capacity: stats.capacity, reserveMax: stats.reserveMax, modes: stats.modes, mode: stats.defaultMode,
    interval: stats.interval, reload: stats.reload, range: stats.range, falloff: stats.falloff,
    damage: stats.damage, pellets: stats.pellets, vehicleDamage: stats.vehicleDamage, tireDamage: stats.tireDamage,
    impulse: stats.impulse, recoil: stats.recoil.vertical, recoilSide: stats.recoil.horizontal,
    recovery: stats.recoil.recovery, kick: stats.recoil.kick,
    spread: stats.spread.aim, spreadHip: stats.spread.hip, spreadPerShot: stats.spread.perShot, spreadMax: stats.spread.max,
    flash: stats.flash.duration, flashEnergy: stats.flash.energy, sound: stats.sound.kind, loudness: stats.sound.loudness,
    suppressed: stats.suppressed, optic: stats.optic, light: stats.light, aimTime: stats.handling.aimTime,
    moveSpeed: stats.handling.moveSpeed, magazineStretch: stats.magazineStretch, mounted: stats.mounted,
  });
}

/** Spread (radians) of the next shot, from the aimed cone, the bloom per accumulated recoil and the cap. */
export function shotSpread(profile, recoil, aimed = true) {
  const heat = profile.recoil > 0 ? recoil / profile.recoil : 0;
  return Math.min(profile.spreadMax, (aimed ? profile.spread : profile.spreadHip) + profile.spreadPerShot * heat);
}

function isAmmo(value, capacity, reserveMax) {
  return value && Number.isSafeInteger(value.rounds) && value.rounds >= 0 && value.rounds <= capacity &&
    Number.isSafeInteger(value.reserve) && value.reserve >= 0 && value.reserve <= reserveMax;
}

export function createArsenal({ changed = () => {} } = {}) {
  let loadout = createLoadout(INDEX);
  let states = new Map(), profiles = new Map(), throwables = new Map();
  let equipped = Object.fromEntries(GROUPS.map(group => [group, null]));

  function profile(id) {
    let value = profiles.get(id);
    if (!value) {
      value = combatProfile(id, loadout.owns(id) ? loadout.attachments(id) : {});
      profiles.set(id, value);
    }
    return value;
  }

  function rebuild(id) {
    profiles.delete(id);
    const next = profile(id);
    states.get(id)?.setStats(next);
    changed(id);
    return next;
  }

  function grant(id, { rounds, reserve = 0 } = {}) {
    if (!loadout.grant(id)) return false;
    const next = profile(id);
    if (next.firearm) states.set(id, createWeaponState(next, { rounds: rounds ?? next.capacity, reserve }));
    if (next.throwable) throwables.set(id, Math.max(1, throwables.get(id) ?? 0));
    equipped[next.group] ??= id;
    changed(id);
    return true;
  }
  grant(STARTER, { reserve: 30 });

  /** Ammunition box for a weapon: catalog ammo type, rounds per box and its price. */
  function ammoBox(id) {
    const weapon = INDEX.weapon(id);
    const type = weapon.firearm?.ammo ?? weapon.throwable?.ammo;
    if (!type) return null;
    const { name, box, value } = CATALOG.ammo[type];
    return { type, name, rounds: box, value };
  }

  function room(id) {
    if (throwables.has(id)) return THROWABLE_MAX - throwables.get(id);
    const state = states.get(id);
    return state ? state.reserveMax - state.snapshot().reserve : 0;
  }

  function cycle(group, from) {
    const owned = loadout.owned.filter(id => groupOf(id) === group);
    if (!owned.length) return null;
    if (from === null || groupOf(from) !== group) return equipped[group] ?? owned[0];
    return owned[(owned.indexOf(from) + 1) % owned.length];
  }

  const api = {
    index: INDEX,
    get owned() { return loadout.owned; },
    owns: id => loadout.owns(id),
    profile,
    state: id => states.get(id) ?? null,
    states: () => [...states],
    throwableCount: id => throwables.get(id) ?? 0,
    equipped: group => equipped[group],
    /** The next weapon for a slot key: the equipped one, or the next owned one in the group when already holding it. */
    cycle,
    equip(id) {
      if (!loadout.owns(id)) return false;
      equipped[groupOf(id)] = id;
      return true;
    },
    grant,
    ammoBox,
    room,
    /** Add rounds (or grenades) to the reserve; returns how many fit. */
    receive(id, rounds) {
      if (throwables.has(id)) {
        const added = Math.max(0, Math.min(rounds, THROWABLE_MAX - throwables.get(id)));
        throwables.set(id, throwables.get(id) + added);
        return added;
      }
      return states.get(id)?.pickup(rounds) ?? 0;
    },
    withdraw(id, rounds) { states.get(id)?.spendReserve(rounds); },
    /** Spend one thrown item. Returns false when none are left. */
    consumeThrowable(id) {
      const count = throwables.get(id) ?? 0;
      if (!count) return false;
      throwables.set(id, count - 1);
      return true;
    },

    // Workbench: parts, mounting and finishes. Money is the store's; these only record ownership and rebuild stats.
    parts(id) {
      const weapon = INDEX.weapon(id);
      const mounted = loadout.owns(id) ? loadout.attachments(id) : {};
      return Object.entries(weapon.slots ?? {}).flatMap(([slot, ids]) => ids.map(part => {
        const attachment = INDEX.attachment(part);
        return { id: part, slot, name: attachment.name, category: attachment.category, description: attachment.description,
          value: attachment.value, owned: loadout.ownsPart(id, part), mounted: mounted[slot] === part };
      }));
    },
    addPart(id, part) { return loadout.owns(id) && loadout.addPart(id, part); },
    mount(id, part) {
      if (!loadout.ownsPart(id, part)) return false;
      loadout.mount(id, part);
      rebuild(id);
      return true;
    },
    unmount(id, slot) {
      if (!loadout.owns(id) || !loadout.unmount(id, slot)) return false;
      rebuild(id);
      return true;
    },
    attachments: id => loadout.owns(id) ? loadout.attachments(id) : {},
    finishes(id) {
      const set = INDEX.finishes(INDEX.weapon(id));
      return set.map(finish => ({ ...finish, owned: loadout.ownsFinish(id, finish.id),
        selected: loadout.owns(id) && loadout.finish(id) === finish.id }));
    },
    finish: id => loadout.owns(id) ? loadout.finish(id) : 'factory',
    addFinish(id, finish) { return loadout.owns(id) && loadout.addFinish(id, finish); },
    setFinish(id, finish) {
      if (!loadout.ownsFinish(id, finish)) return false;
      loadout.setFinish(id, finish);
      changed(id);
      return true;
    },
    /** Stats and bar deltas for a build the player is trying on, without changing the owned weapon. */
    preview(id, mounted) {
      const current = resolveWeapon(INDEX, id, loadout.owns(id) ? loadout.attachments(id) : {});
      const next = resolveWeapon(INDEX, id, mounted);
      return { stats: next, bars: statBars(next), deltas: compareBars(current, next) };
    },
    canMount: (id, part) => canMount(INDEX, id, part),

    capture() {
      const ammo = {};
      for (const [id, state] of states) {
        const { rounds, reserve, mode } = state.snapshot();
        ammo[id] = { rounds, reserve, mode };
      }
      return { version: SAVE_VERSION, loadout: loadout.serialize(), ammo, throwables: Object.fromEntries(throwables),
        equipped: { ...equipped } };
    },
    /**
     * Validate a saved inventory (this format or the two-gun arrays) and return a commit function. Weapons, parts and
     * finishes the catalog no longer has are dropped with warnings; malformed data throws.
     */
    prepareRestore(saved) {
      const legacy = saved?.version === undefined;
      let nextLoadout, ammo, thrown = {}, slots = {};
      if (legacy) {
        if (!Array.isArray(saved?.owned) || saved.owned.length !== LEGACY_IDS.length || !Array.isArray(saved.ammo) ||
            saved.ammo.length !== LEGACY_IDS.length) throw new Error('Invalid saved ammunition inventory');
        nextLoadout = createLoadout(INDEX);
        ammo = {};
        LEGACY_IDS.forEach((id, i) => {
          if (saved.owned[i]) {
            nextLoadout.grant(id);
            ammo[id] = saved.ammo[i];
          } else if (saved.ammo[i]?.rounds || saved.ammo[i]?.reserve) throw new Error('Invalid saved ammunition inventory');
        });
      } else {
        if (saved.version !== SAVE_VERSION || typeof saved.ammo !== 'object' || saved.ammo === null) {
          throw new Error('Invalid saved ammunition inventory');
        }
        nextLoadout = createLoadout(INDEX, saved.loadout);
        ammo = saved.ammo;
        thrown = saved.throwables ?? {};
        slots = saved.equipped ?? {};
      }
      const nextProfiles = new Map(), nextStates = new Map(), nextThrown = new Map();
      for (const id of nextLoadout.owned) {
        const value = combatProfile(id, nextLoadout.attachments(id));
        nextProfiles.set(id, value);
        if (value.firearm) {
          const saving = ammo[id] ?? { rounds: 0, reserve: 0 };
          if (!isAmmo(saving, value.capacity, value.reserveMax)) throw new Error('Invalid saved ammunition inventory');
          const state = createWeaponState(value, saving);
          state.restoreAmmo(saving);
          nextStates.set(id, state);
        }
        if (value.throwable) {
          const count = thrown[id] ?? 0;
          if (!Number.isSafeInteger(count) || count < 0 || count > THROWABLE_MAX) throw new Error('Invalid saved throwables');
          nextThrown.set(id, count);
        }
      }
      for (const id of Object.keys(ammo)) {
        if (!nextLoadout.owns(id) && INDEX.weapons.has(id) && (ammo[id]?.rounds || ammo[id]?.reserve)) {
          throw new Error('Invalid saved ammunition inventory');
        }
      }
      const nextEquipped = Object.fromEntries(GROUPS.map(group => {
        const id = slots[group];
        const valid = typeof id === 'string' && nextLoadout.owns(id) && groupOf(id) === group;
        return [group, valid ? id : nextLoadout.owned.find(owned => groupOf(owned) === group) ?? null];
      }));
      return {
        warnings: nextLoadout.warnings,
        owns: id => nextLoadout.owns(id),
        commit() {
          loadout = nextLoadout;
          profiles = nextProfiles;
          states = nextStates;
          throwables = nextThrown;
          equipped = nextEquipped;
          for (const id of loadout.owned) changed(id);
        },
      };
    },
  };
  return api;
}
