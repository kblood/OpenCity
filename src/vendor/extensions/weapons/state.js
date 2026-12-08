// Ammunition and trigger state for one firearm, generalised from the Nightfall Contracts pistol state: magazines,
// cylinders, tubes and belts; semi, burst and automatic fire; whole-magazine or round-by-round reloads. Time is passed in
// (seconds), so the state is deterministic and replayable. Ammunition only moves between the magazine and the reserve.

/**
 * @param stats resolved stats (resolveWeapon) or a catalog firearm block: capacity, modes, defaultMode, burst, interval,
 *   reload, reloadPerRound, reserveMax (defaults to capacity * 5).
 * @param ammo optional { rounds, reserve } (defaults: a full magazine and two spare).
 */
export function createWeaponState(stats, ammo = {}) {
  let capacity = stats.capacity;
  const reserveMax = stats.reserveMax ?? stats.capacity * 5;
  let interval = stats.interval;
  let reloadTime = stats.reload;
  const perRound = Boolean(stats.reloadPerRound);
  const modes = stats.modes;
  const burstSize = stats.burst ?? 3;
  let rounds = ammo.rounds ?? capacity;
  let reserve = ammo.reserve ?? capacity * 2;
  let mode = stats.defaultMode ?? stats.mode ?? modes[0];
  let readyAt = -Infinity;
  let reloadAt = null;
  let burstLeft = 0;
  let shots = 0;

  function insert() {
    if (perRound) {
      if (rounds < capacity && reserve > 0) { rounds++; reserve--; }
    } else {
      const fill = Math.min(capacity - rounds, reserve);
      rounds += fill;
      reserve -= fill;
    }
  }

  /** Finish due reload steps. Returns true when ammunition moved. */
  function update(now) {
    let moved = false;
    while (reloadAt !== null && now + 1e-9 >= reloadAt) {
      insert();
      moved = true;
      if (perRound && rounds < capacity && reserve > 0) reloadAt += reloadTime;
      else reloadAt = null;
    }
    return moved;
  }

  return {
    update,
    get capacity() { return capacity; },
    get reserveMax() { return reserveMax; },
    get mode() { return mode; },
    /** A burst that has started keeps firing until it completes, without the trigger. */
    get bursting() { return burstLeft > 0; },
    ready: now => reloadAt === null && now + 1e-9 >= readyAt && rounds > 0,
    snapshot: () => ({ rounds, reserve, mode, reloadAt, shots, capacity }),
    reload(now) {
      update(now);
      if (reloadAt !== null || !reserve || rounds >= capacity) return false;
      burstLeft = 0;
      reloadAt = now + reloadTime;
      return true;
    },
    /**
     * Pull or hold the trigger. `pressed` is a fresh press this frame; holding without a press only fires in auto or
     * to finish a burst. Returns 'shot', 'empty' (a press on an empty chamber) or null.
     */
    fire(now, pressed) {
      update(now);
      if (reloadAt !== null) {
        // A tube or cylinder fed one round at a time may fire mid-reload; a magazine change cannot.
        if (!(perRound && pressed && rounds > 0)) return null;
        reloadAt = null;
      }
      if (now + 1e-9 < readyAt) return null;
      const continuing = burstLeft > 0;
      if (!continuing && mode !== 'auto' && !pressed) return null;
      if (!rounds) {
        burstLeft = 0;
        return pressed ? 'empty' : null;
      }
      if (!continuing && mode === 'burst') burstLeft = burstSize;
      if (burstLeft > 0) burstLeft--;
      rounds--;
      shots++;
      readyAt = now + interval;
      return 'shot';
    },
    toggleMode() {
      mode = modes[(modes.indexOf(mode) + 1) % modes.length];
      burstLeft = 0;
      return mode;
    },
    /** Apply new resolved stats (an attachment changed). Rounds above a smaller capacity return to the reserve. */
    setStats(next) {
      interval = next.interval;
      reloadTime = next.reload;
      capacity = next.capacity;
      if (rounds > capacity) {
        reserve += rounds - capacity;
        rounds = capacity;
      }
      if (!next.modes.includes(mode)) mode = next.defaultMode;
    },
    pickup(amount) {
      const collected = Math.max(0, Math.min(amount, reserveMax - reserve));
      reserve += collected;
      return collected;
    },
    spendReserve(amount) { reserve = Math.max(0, reserve - amount); },
    restoreAmmo(saved) {
      rounds = Math.min(saved.rounds, capacity);
      reserve = saved.reserve + Math.max(0, saved.rounds - capacity);
      reloadAt = null;
      burstLeft = 0;
      if (saved.mode && modes.includes(saved.mode)) mode = saved.mode;
    },
    cancelReload() { reloadAt = null; burstLeft = 0; },
  };
}
