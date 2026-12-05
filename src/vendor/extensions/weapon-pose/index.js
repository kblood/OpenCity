// GameSystems weapon-pose extension: realistic weapon handling on a canonical humanoid, layered over any locomotion pose.
// Engine-agnostic (anim-graph flat poses, character frame +X left, +Y up, +Z forward); a game supplies the base pose, an
// aim point and a weapon descriptor, and renders the returned pose plus the weapon / magazine transforms. Modules:
//   classes.js  class defaults: hand frames in weapon space, stance placements, reload keys, body mounts, tiers
//   weapon.js   weapon descriptors from catalog entries and attach_* sockets (with class fallbacks)
//   recoil.js   damped spring recoil (muzzle rise, jitter, kick back, body share)
//   layer.js    createWeaponPose(): stance, aim over the spine, cheek weld, placement, recoil, reload, draw / holster, hand IK
// Docs: docs/weapon_pose.md. Conventions shared with asset authors: OpenCity docs/W1_WEAPON_ANIMATION_NOTES.md section 3.
export { CLASSES, CLASS_ALIASES, classOf, HAND_FRAMES, CURLS, MOUNTS, RELOADS, WEAPON_TIERS, weaponTier } from './classes.js';
export { SOCKET_NAMES, weaponDescriptor } from './weapon.js';
export { createRecoil, seeded } from './recoil.js';
export { createWeaponPose } from './layer.js';
