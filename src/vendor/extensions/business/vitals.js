// GameSystems business extension: what eating, drinking and medicine do. The host owns health and armor (the combat
// layer); the kit owns stamina and the timed buffs, and reports what to add to the rest through callbacks.
//   multipliers a host can read each frame: damageTaken, staminaRegen, staminaDrain, aimSway; healthRegen is points/s.
export const BUFFS = Object.freeze({
  well_fed: { seconds: 45, healthRegen: 0.7, label: 'Well fed' },
  second_wind: { seconds: 75, staminaRegen: 1.7, staminaDrain: 0.8, label: 'Second wind' },
  steady: { seconds: 90, damageTaken: 0.88, label: 'Steady' },
  numb: { seconds: 100, damageTaken: 0.82, aimSway: 1.15, label: 'Numb' },
  tipsy: { seconds: 110, aimSway: 1.6, damageTaken: 0.92, staminaRegen: 0.9, label: 'Tipsy' },
});
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const BASE_REGEN = 9;   // stamina points per second at rest
const BASE_DRAIN = 14;  // stamina points per second while sprinting

/**
 * options: onHealth(points) -> applied (host adds health), onArmor(points), read() -> { health, healthMax } (so a full meter is
 * refused), maxStamina.
 */
export function createVitals({ onHealth = () => 0, onArmor = () => 0, read = () => ({ health: 100, healthMax: 100 }), maxStamina = 100 } = {}) {
  let stamina = maxStamina;
  const buffs = new Map();   // id -> seconds left
  let regenCarry = 0;
  function factor(key, base = 1) {
    let value = base;
    for (const id of buffs.keys()) { const buff = BUFFS[id]; if (buff?.[key] !== undefined) value *= buff[key]; }
    return value;
  }
  const api = {
    get stamina() { return stamina; },
    get maxStamina() { return maxStamina; },
    set stamina(value) { stamina = clamp(Number(value) || 0, 0, maxStamina); },
    buffs() { return [...buffs].map(([id, seconds]) => ({ id, seconds, label: BUFFS[id]?.label ?? id })); },
    has: id => buffs.has(id),
    multiplier: key => factor(key),
    get healthRegen() { let sum = 0; for (const id of buffs.keys()) sum += BUFFS[id]?.healthRegen ?? 0; return sum; },
    get canSprint() { return stamina > 3; },
    /** Would using these effects change anything? (A full meter and no new buff means "not hungry".) */
    wouldHelp(effects = {}) {
      const { health, healthMax } = read();
      return (effects.health > 0 && health < healthMax - 0.5) || (effects.stamina > 0 && stamina < maxStamina - 0.5) ||
        effects.armor > 0 || (effects.buffs ?? []).length > 0 || effects.health < 0 || effects.stamina < 0;
    },
    /** Apply an item's effects. Returns what actually changed. */
    apply(effects = {}) {
      const result = { health: 0, armor: 0, stamina: 0, buffs: [] };
      if (effects.health) result.health = onHealth(effects.health) ?? 0;
      if (effects.armor) result.armor = onArmor(effects.armor) ?? 0;
      if (effects.stamina) {
        const before = stamina;
        stamina = clamp(stamina + effects.stamina, 0, maxStamina);
        result.stamina = stamina - before;
      }
      for (const id of effects.buffs ?? []) {
        if (!BUFFS[id]) continue;
        buffs.set(id, BUFFS[id].seconds);
        result.buffs.push(id);
      }
      return result;
    },
    /** Advance time. `sprinting` drains stamina; buffs expire; healthRegen is handed to onHealth in whole points. */
    step(dt, { sprinting = false } = {}) {
      if (sprinting) stamina = clamp(stamina - BASE_DRAIN * factor('staminaDrain') * dt, 0, maxStamina);
      else stamina = clamp(stamina + BASE_REGEN * factor('staminaRegen') * dt, 0, maxStamina);
      for (const [id, left] of buffs) {
        if (left - dt <= 0) buffs.delete(id); else buffs.set(id, left - dt);
      }
      const regen = api.healthRegen;
      if (regen > 0) {
        regenCarry += regen * dt;
        if (regenCarry >= 1) { const whole = Math.floor(regenCarry); regenCarry -= whole; onHealth(whole); }
      } else regenCarry = 0;
    },
    capture: () => ({ stamina, buffs: [...buffs] }),
    prepareRestore(saved) {
      if (saved === undefined) return { commit() { stamina = maxStamina; buffs.clear(); } };
      if (!saved || !Number.isFinite(saved.stamina) || !Array.isArray(saved.buffs)) throw new Error('Invalid saved vitals');
      const next = saved.buffs.filter(([id, left]) => BUFFS[id] && Number.isFinite(left) && left > 0).map(([id, left]) => [id, Math.min(left, BUFFS[id].seconds)]);
      return { commit() { stamina = clamp(saved.stamina, 0, maxStamina); buffs.clear(); for (const [id, left] of next) buffs.set(id, left); } };
    },
  };
  return api;
}
