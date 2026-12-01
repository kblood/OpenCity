const LIGHT = 0.38;
const DARK = 0.55;
const FIRE = 0.72;
const LIGHT_CLEAR = 0.34;
const DARK_CLEAR = 0.50;
export const ENGINE_FIRE_FUSE = 3.2;

export const DAMAGE_STAGES = Object.freeze({ clean: 0, light: 0.42, dark: 0.61, fire: 0.78 });
export const DAMAGE_LABELS = Object.freeze({
  clean: 'Normal', light: 'Light smoke', dark: 'Heavy smoke', fire: 'Fire', wreck: 'Wrecked',
});

export function engineStage(damage, destroyed, previous) {
  if (destroyed) return 'wreck';
  if (damage >= FIRE) return 'fire';
  if (damage >= DARK || (previous === 'dark' && damage >= DARK_CLEAR)) return 'dark';
  if (damage >= LIGHT || (previous === 'light' && damage >= LIGHT_CLEAR)) return 'light';
  return 'clean';
}

export function engineMisfire(damage, tick, id) {
  if (damage < DARK_CLEAR) return 1;
  const phase = Number(id.slice(id.lastIndexOf('-') + 1)) || 0;
  const beat = (tick + phase) % 29;
  const cut = Math.min(7, 2 + Math.floor((damage - DARK_CLEAR) * 12));
  return beat < cut ? 0.30 : 1;
}

export function hasChassisDamage({ health, engineDamage, zones }) {
  return health < 1 || engineDamage > 0 || Object.values(zones).some(amount => amount > 0);
}
