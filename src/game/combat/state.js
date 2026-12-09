// Desktop adaptation of the pure Contracts pistol state. Gameplay owns ammo
// transfers, with reloads replacing the XR magazine and slide interactions.
export function createWeaponState(profile) {
  let rounds = profile.capacity;
  let reserve = profile.capacity * 2;
  let mode = profile.mode;
  let readyAt = -Infinity;
  let reloadAt = null;
  let shots = 0;

  function update(now) {
    if (reloadAt === null || now < reloadAt) return false;
    const fill = Math.min(profile.capacity - rounds, reserve);
    rounds += fill;
    reserve -= fill;
    reloadAt = null;
    return true;
  }

  return {
    update,
    ready: now => reloadAt === null && now + 1e-9 >= readyAt && rounds > 0,
    snapshot: () => ({ rounds, reserve, mode, reloadAt, shots }),
    reload(now) {
      update(now);
      if (reloadAt !== null || !reserve || rounds === profile.capacity) return false;
      reloadAt = now + profile.reload;
      return true;
    },
    fire(now, pressed) {
      update(now);
      if (mode === 'semi' && !pressed || reloadAt !== null || now + 1e-9 < readyAt) return null;
      if (!rounds) return pressed ? 'empty' : null;
      rounds--;
      shots++;
      readyAt = now + profile.interval;
      return 'shot';
    },
    toggleMode() {
      mode = profile.modes[(profile.modes.indexOf(mode) + 1) % profile.modes.length];
    },
    pickup(amount) {
      const collected = Math.min(amount, profile.capacity * 5 - reserve);
      reserve += collected;
      return collected;
    },
    spendReserve(amount) { reserve -= amount; },
    restoreAmmo(saved) {
      ({ rounds, reserve } = saved);
      reloadAt = null;
    },
    cancelReload() { reloadAt = null; },
  };
}
