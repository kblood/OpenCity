// W1: police officers hold, draw, aim, fire and reload a visible pistol through the same GameSystems weapon-pose layer and
// the same Kestrel descriptor as the player (combat/weapon-pose.js). The AI guard brain still owns the decisions: its
// intent says when the officer is alert (draw), aiming (isosceles at intent.aim) or moving (compressed ready), and its
// fire and reload actions drive the recoil, a muzzle flash and the magazine change.
import * as THREE from 'three';
import { createWeaponPose } from '../../vendor/extensions/weapon-pose/index.js';
import { WEAPONS } from './profiles.js';
import { viewDescriptors, W1_OFF } from './weapon-pose.js';
import { weaponGeometry } from './weapon-view.js';

// Officers run one tier below the player's mapping: no limit-aware IK on HIGH and MEDIUM, no fingers on LOW.
const NPC_TIER = Object.freeze({ HIGH: 'MEDIUM', MEDIUM: 'MEDIUM', LOW: 'LOW', MINIMAL: 'MINIMAL' });
// How long the pistol stays out after the officer last had the player in mind.
const ALERT_HOLD = 6;
const ALERT_MODES = new Set(['engage', 'reload', 'exhausted', 'search', 'suppress', 'flank']);

function seedOf(id) {
  let h = 2166136261;
  for (const c of String(id)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

export function createOfficerWeapons() {
  const pistol = viewDescriptors(WEAPONS)[0];
  const geometry = weaponGeometry(0);
  const material = new THREE.MeshStandardMaterial({ color: '#1d2226', roughness: 0.5, metalness: 0.35 });
  const flashGeometry = new THREE.IcosahedronGeometry(1, 0);
  const flashMaterial = new THREE.MeshBasicMaterial({ color: '#ffcb82', toneMapped: false });
  const aim = new THREE.Vector3();
  const aimLocal = [0, 0, 0];
  const held = new Set(), owners = new Set();
  let tier = 'MEDIUM', updates = 0;

  function weaponOf(actor) {
    if (actor.officerWeapon) return actor.officerWeapon;
    const wp = createWeaponPose(actor.rig, { tier: NPC_TIER[tier], seed: seedOf(actor.id) });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `${actor.id} pistol`;
    mesh.visible = false;
    const flash = new THREE.Mesh(flashGeometry, flashMaterial);
    flash.position.fromArray(pistol.muzzle);
    flash.scale.setScalar(0.1);
    flash.visible = false;
    mesh.add(flash);
    actor.character.root.add(mesh);
    owners.add(actor);
    return (actor.officerWeapon = { wp, mesh, flash, flashUntil: 0, alertAt: -Infinity });
  }
  function stow(actor, instant) {
    const s = actor.officerWeapon;
    if (!s) return;
    if (instant) s.wp.equip(null);
    s.mesh.visible = s.flash.visible = false;
    held.delete(actor);
  }

  return {
    /**
     * The weapon layer over an officer's base pose (canonical). Returns the posed body, or null while the officer holds
     * no weapon. `free` is false while a melee layer or a hit reaction owns the body: the pistol is hidden then.
     */
    pose(actor, base, dt, now, free) {
      if (W1_OFF || !actor.rig || !actor.character) return null;
      if (!actor.guard) { stow(actor, true); return null; }
      const intent = actor.guard.intent;
      const alert = intent.hasAim || intent.hasLook || ALERT_MODES.has(intent.mode);
      if (!alert && !actor.officerWeapon) return null;
      const s = weaponOf(actor);
      if (alert) s.alertAt = now;
      const want = now - s.alertAt < ALERT_HOLD;
      if (want && s.wp.weapon !== pistol && s.wp.state.next !== pistol) s.wp.select(pistol);
      else if (!want && s.wp.weapon && s.wp.state.draw !== 'holstering') s.wp.select(null);
      if (!free) { s.mesh.visible = s.flash.visible = false; return null; }
      if (!s.wp.weapon) { stow(actor, false); return null; }
      const target = intent.hasAim ? intent.aim : intent.hasLook ? intent.look : null;
      let local = null;
      if (target) {
        actor.character.root.updateWorldMatrix(true, false);
        actor.character.root.worldToLocal(aim.set(target.x, target.y, target.z));
        aimLocal[0] = aim.x; aimLocal[1] = aim.y; aimLocal[2] = aim.z;
        local = aimLocal;
      }
      const out = s.wp.update(base, { mode: intent.hasAim ? 'ads' : 'carry', aim: local, running: intent.gait === 'run' }, dt);
      updates++;
      s.mesh.visible = out.weapon.state !== 'none';
      s.mesh.position.fromArray(out.weapon.position);
      s.mesh.quaternion.fromArray(out.weapon.quaternion);
      s.flash.visible = s.mesh.visible && now < s.flashUntil;
      if (s.mesh.visible) held.add(actor); else held.delete(actor);
      return out.pose;
    },
    /** A guard brain action: 'fire' kicks the recoil and flashes the muzzle, 'reload' runs the magazine change. */
    action(actor, action, now) {
      const s = actor.officerWeapon;
      if (!s?.wp.weapon) return;
      if (action.type === 'fire' && s.wp.out.ready) {
        s.wp.fire();
        s.flashUntil = now + 0.05;
      } else if (action.type === 'reload') s.wp.reload({ duration: action.duration });
    },
    setQuality(next) {
      tier = NPC_TIER[next] ? next : 'MEDIUM';
      for (const actor of owners) actor.officerWeapon.wp.setTier(NPC_TIER[tier]);
    },
    /**
     * Officers holding a weapon now (ids) and those fully aimed (aiming), layer updates since load (a running count: other
     * readers such as the debug overlay call this too, so a caller takes differences), and the worst palm gap (m) and
     * muzzle error (degrees, aimed officers only) over them: the rubric probes for NPCs. The muzzle error is split: an
     * officer whose last shot is still recovering counts in firingErrorDeg (muzzle climb), the others in aimErrorDeg.
     * The palm gap is split too: palmGap is for hands that are meant to be on the gun (in the hand, the support hand
     * settled); palmGapBlending is for an officer mid-draw or whose support hand is letting go or taking hold (the pistol
     * is one-handed while moving and two-handed while aiming, so it changes grip every time the officer stops or moves).
     */
    stats() {
      let palmGap = 0, palmGapBlending = 0, aimErrorDeg = 0, firingErrorDeg = 0;
      const aiming = [];
      for (const actor of held) {
        const wp = actor.officerWeapon.wp, o = wp.out;
        const gap = Math.max(o.stats.palmGap[0], o.stats.palmGap[1]);
        if (wp.state.draw === 'ready' && Math.abs(wp.state.support.v) < 1e-2) palmGap = Math.max(palmGap, gap);
        else palmGapBlending = Math.max(palmGapBlending, gap);
        if (o.weights.aim > 0.95 && o.ready) {
          aiming.push(actor.id);
          const error = o.stats.aimError * 180 / Math.PI;
          if (wp.state.recoil.active) firingErrorDeg = Math.max(firingErrorDeg, error);
          else aimErrorDeg = Math.max(aimErrorDeg, error);
        }
      }
      return { held: held.size, ids: [...held].map(actor => actor.id), aiming, updates, palmGap, palmGapBlending, aimErrorDeg, firingErrorDeg };
    },
    dispose() {
      for (const actor of owners) {
        actor.officerWeapon.mesh.removeFromParent();
        actor.officerWeapon = null;
      }
      held.clear();
      owners.clear();
      geometry.dispose();
      material.dispose();
      flashGeometry.dispose();
      flashMaterial.dispose();
    },
  };
}
