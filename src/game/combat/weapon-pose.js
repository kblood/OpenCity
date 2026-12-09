// W1: OpenCity glue for the GameSystems weapon-pose layer (src/vendor/extensions/weapon-pose, docs/weapon_pose.md there).
// The layer owns the upper body while a weapon is out: grip IK on both hands, low ready, aimed stances with the sights on the
// eye line, recoil, reload and draw / holster. This file maps the box weapons of weapon-view.js onto pose descriptors and
// turns the layer's character-frame weapon and muzzle into world space for the view and the shot.
import * as THREE from 'three';
import { createWeaponPose, weaponDescriptor } from '../../vendor/extensions/weapon-pose/index.js';

// Sockets of the box models in weapon-view.js. Weapon frame: metres, +Y up, -Z muzzle, +X right
// (OpenCity docs/W1_WEAPON_ANIMATION_NOTES.md section 3). A GLB with attach_* nodes replaces these through weaponDescriptor.
export const VIEW_SOCKETS = Object.freeze({
  kestrel: Object.freeze({
    attach_grip_primary: [0, -0.045, 0.02], attach_muzzle: [0, 0.05, -0.232],
    attach_sight_rear: [0, 0.083, 0.045], attach_sight_front: [0, 0.0845, -0.176],
  }),
  tern: Object.freeze({
    attach_grip_primary: [0, -0.045, 0.012], attach_grip_support: [0, 0.021, -0.29], attach_muzzle: [0, 0.05, -0.546],
    attach_stock: [0, 0.055, 0.315], attach_sight_rear: [0, 0.15, 0.01], attach_sight_front: [0, 0.15, -0.09],
    attach_magazine_well: [0, 0.0125, -0.193], attach_mechanism: [-0.04, 0.07, -0.06],
  }),
});
const VIEW_CLASS = Object.freeze({ kestrel: 'pistol', tern: 'carbine' });

/** Pose descriptors for the combat profiles (WEAPONS order). */
export function viewDescriptors(profiles) {
  return profiles.map(profile => weaponDescriptor({ id: profile.id, class: VIEW_CLASS[profile.id] ?? 'pistol', reload: profile.reload },
    VIEW_SOCKETS[profile.id] ?? {}));
}

/** `?w1=off` (frame-time A/B only): no weapon layer for the player or the officers; the view falls back to the wrist. */
export const W1_OFF = typeof location !== 'undefined' && new URLSearchParams(location.search).get('w1') === 'off';

// Player tier per combat quality: one character, so it keeps the limit-aware IK down to MEDIUM.
const PLAYER_TIER = Object.freeze({ HIGH: 'HIGH', MEDIUM: 'HIGH', LOW: 'MEDIUM', MINIMAL: 'LOW' });
/** Layer weights that keep blending after the motion that set them (critically damped followers: x and v). */
const SETTLING = ['aim', 'ads', 'run', 'support'];
// The player's body (PLAYER_AVATAR) sits its eye a little higher over the shoulder pocket than the reference rig: the
// stock rides 1.5 cm higher in ADS so the cheek weld keeps the butt within 4 cm of the pocket (rubric R5).
const PLAYER_TUNE = Object.freeze({ rifle: { ads: { drop: -0.045 } } });

/**
 * The player's weapon layer. `rig` is the avatar rig (measureCharacter). update() takes the base pose the locomotion
 * produced and returns the pose to apply; `world(characterRoot)` then fills the world weapon / muzzle transform.
 */
export function createPlayerWeaponPose(rig, { tier = 'MEDIUM' } = {}) {
  const wp = createWeaponPose(rig, { tier: PLAYER_TIER[tier] ?? 'HIGH', seed: 7, tune: PLAYER_TUNE });
  const q = new THREE.Quaternion(), rootQ = new THREE.Quaternion();
  const world = {
    position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), muzzle: new THREE.Vector3(), direction: new THREE.Vector3(),
    magazine: new THREE.Vector3(), state: 'none', magazineState: 'none',
  };
  let selected = null;
  return {
    wp, world,
    get out() { return wp.out; },
    /** Holster the current weapon and draw this one (null: holster only). Idempotent per descriptor. */
    select(desc) {
      if (W1_OFF) desc = null;
      if (desc === selected) return;
      selected = desc;
      wp.select(desc);
    },
    get selected() { return selected; },
    /** In the hand: not being drawn or holstered (a reload still counts as drawn). */
    get drawn() { return wp.state.draw === 'ready'; },
    /**
     * Anything still moving that needs frames: draw, holster, reload, recoil, or the stance weights and the support hand
     * still blending in. Read from the layer state too, because the player is not animated while idle on LOW and MINIMAL:
     * select() and reload() start motion before the next update, so a draw read from the last output never started there,
     * and a layer left alone the frame the draw ended froze the support hand 10-13 cm off the gun. GameSystems ffd2a2e and
     * its follow-up fix out.busy upstream; this also covers the vendored layer.
     */
    get busy() {
      const s = wp.state;
      return Boolean(wp.weapon) && (wp.out.busy || s.draw === 'drawing' || s.draw === 'holstering' || s.reload.on
        || s.recoil.active || SETTLING.some(k => Math.abs(s[k].v) > 1e-2));
    },
    get active() { return Boolean(wp.weapon); },
    fire() { return wp.fire(); },
    /** Reload pose for { empty, duration } (the game's reload time); ignored while the weapon is not in the hand. */
    reload(opts) { return wp.reload(opts); },
    setTier(t) { wp.setTier(PLAYER_TIER[t] ?? 'HIGH'); },
    update(base, input, dt) { return wp.update(base, input, dt); },
    /** Character frame (+X left, +Y up, +Z forward under characterRoot) -> world, after update(). */
    toWorld(characterRoot) {
      const o = wp.out;
      characterRoot.updateWorldMatrix(true, false);
      characterRoot.getWorldQuaternion(rootQ);
      world.state = o.weapon.state;
      world.position.fromArray(o.weapon.position).applyMatrix4(characterRoot.matrixWorld);
      world.quaternion.copy(rootQ).multiply(q.fromArray(o.weapon.quaternion));
      world.muzzle.fromArray(o.muzzle.position).applyMatrix4(characterRoot.matrixWorld);
      world.direction.fromArray(o.muzzle.direction).applyQuaternion(rootQ).normalize();
      world.magazineState = o.magazine.state;
      world.magazine.fromArray(o.magazine.position).applyMatrix4(characterRoot.matrixWorld);
      return world;
    },
  };
}
