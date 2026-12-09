// Kestrel defaults from GSWeaponShotProfile, and Tern from Contracts Godot's catalog.
// Spread scales with the source recoil angle. Damage and reloads are OpenCity tuning.
const profile = (catalog, game) => Object.freeze({
  ...catalog, ...game, modes: Object.freeze(catalog.modes),
  spread: catalog.recoil * 0.4,
});

export const WEAPONS = Object.freeze([
  profile({
    id: 'kestrel', name: 'Kestrel Service', capacity: 15, modes: ['semi'], mode: 'semi',
    interval: 0.12, range: 70, recoil: 0.016, recovery: 0.3, flash: 0.045, flashEnergy: 2.8,
  }, { reload: 1.15, damage: 38, vehicleDamage: 0.105, tireDamage: 0.28, impulse: 3.8 }),
  profile({
    id: 'tern', name: 'Tern Compact Carbine', capacity: 30, modes: ['semi', 'auto'], mode: 'auto',
    interval: 0.1, range: 110, recoil: 0.01, recovery: 0.36, flash: 0.035, flashEnergy: 2.4,
  }, { reload: 1.55, damage: 49, vehicleDamage: 0.14, tireDamage: 0.52, impulse: 5.2 }),
]);
