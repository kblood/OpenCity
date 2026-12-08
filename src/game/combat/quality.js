import { withLODDetail } from '../lod-detail.js';

// Ambient movement can run at a lower rate than rendering and physics. People: `rig` is the CharacterCreator rig distance
// (closer people get the pooled rigs, pedestrians.js; `spares`, when set, how many rigs join the pool after start-up), `far`
// the impostor draw distance (people/far-people.js; the physics tiles, game/physics.js TILE_RADIUS, bound it).
// `poseHz`: how often a calm person on rig LOD 1 / LOD 2 is posed again (animation LOD, L1-perf2; LOD 0 every frame). LOD 2 runs
// at the anim-graph tier's farRateHz; between poses the rig moves and turns with its root.
// `weaponLight`: a gun flashlight is a real SpotLight (one for the whole tier, A7); below MEDIUM its lens and beam glow without lighting the street.
export const COMBAT_QUALITY = withLODDetail({
  HIGH: { people: 56, near: 24, rig: 30, far: 130, hz: 24, poseHz: [45, 30], ragdolls: 3, gore: 'high', blood: 96, decals: 24, fire: 'high', smoke: 'high', weaponLight: true },
  MEDIUM: { people: 36, near: 18, rig: 22, far: 106, hz: 16, poseHz: [30, 20], ragdolls: 2, gore: 'low', blood: 48, decals: 12, fire: 'medium', smoke: 'mid', weaponLight: true },
  LOW: { people: 18, near: 13, rig: 14, far: 72, hz: 12, poseHz: [24, 15], ragdolls: 1, gore: 'low', blood: 16, decals: 5, fire: 'low', smoke: 'low', weaponLight: false },
  MINIMAL: { people: 8, near: 9, rig: 9, far: 48, hz: 8, poseHz: [15, 8], ragdolls: 0, gore: 'off', blood: 0, decals: 0, fire: 'minimal', smoke: 'minimal', weaponLight: false },
}, {
  // lodDetail balanced (lod-detail.js): the pre-L1 crowd size and rig distance, and no spare rigs (`spares`: rigs loaded after
  // start-up beyond one per cast slot, pedestrians.js); far people still reach `far`.
  HIGH: { people: 40, rig: 18, spares: 0 },
  MEDIUM: { people: 24, rig: 13, spares: 0 },
  LOW: { people: 12, rig: 10, spares: 0 },
}, 'people');
