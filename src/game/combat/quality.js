// Ambient movement can run at a lower rate than rendering and physics. `weaponLight`: a gun flashlight is a real
// SpotLight (one for the whole tier, A7); below MEDIUM its lens and beam glow without lighting the street.
export const COMBAT_QUALITY = Object.freeze({
  HIGH: { people: 40, near: 24, rig: 18, far: 58, hz: 24, ragdolls: 3, gore: 'high', blood: 96, decals: 24, fire: 'high', smoke: 'high', weaponLight: true },
  MEDIUM: { people: 24, near: 18, rig: 13, far: 44, hz: 16, ragdolls: 2, gore: 'low', blood: 48, decals: 12, fire: 'medium', smoke: 'mid', weaponLight: true },
  LOW: { people: 12, near: 13, rig: 10, far: 34, hz: 12, ragdolls: 1, gore: 'low', blood: 16, decals: 5, fire: 'low', smoke: 'low', weaponLight: false },
  MINIMAL: { people: 6, near: 9, rig: 7, far: 24, hz: 8, ragdolls: 0, gore: 'off', blood: 0, decals: 0, fire: 'minimal', smoke: 'minimal', weaponLight: false },
});
