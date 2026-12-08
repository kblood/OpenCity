import * as THREE from 'three';
import { CLIPS } from '../vendor/extensions/avatar/clips.js';
import { createNPCAnimator, localAimPoint, measureCharacter } from '../vendor/extensions/avatar/index.js';
import { ccCharacters } from '../vendor/extensions/character-cc/index.js';
import { createMeleePose } from '../vendor/extensions/melee/index.js';
import { createAnimator } from '../vendor/extensions/character-cc/vendor/cc/animation/animator.js';
import { SWIM_CLIPS } from '../vendor/extensions/water/swim-clips.js';
import { playerAvatar } from './avatar-config.js';
import { COLLISION, FIXED_STEP } from './physics.js';
import { resolvePlayerPose } from './player-pose.js';
import { createPlayerWeaponPose } from './combat/weapon-pose.js';
import { RUN_GAIT, RUN_SPEED, WALK_SPEED } from './player-speeds.js';

const RADIUS = 0.34;
const HEIGHT = 1.76;
const HALF_HEIGHT = HEIGHT / 2;
const STEM = HEIGHT - RADIUS * 2;
const LOOK_GAIN = 0.0025;
const IDLE_FADE = 0.18;
// B11: after stepping off a rolling car the body sheds the car's speed at CARRY_GRIP m/s² for CARRY_SECONDS (a walking-pace
// step-out, up to 3.25 m/s, runs out in about that time) instead of the on-foot controller's near-instant 36 m/s².
const CARRY_SECONDS = 0.45;
const CARRY_GRIP = 7;
const AIR_CLIP = {
  ...CLIPS.fall,
  sample(t, context) {
    const pose = CLIPS.fall.sample(t, context);
    pose.root[1] = 0; // The physics body owns jump height.
    return pose;
  },
};

function createShadow(scene) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(16, 16, 1, 16, 16, 16);
  gradient.addColorStop(0, 'rgba(23,23,22,0.47)');
  gradient.addColorStop(1, 'rgba(23,23,22,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 32, 32);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const geometry = new THREE.PlaneGeometry(1.3, 0.95);
  const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.rotation.x = -Math.PI / 2;
  scene.add(mesh);
  return {
    mesh,
    dispose() { mesh.removeFromParent(); geometry.dispose(); material.dispose(); map.dispose(); },
  };
}

export async function createPlayer({ scene, physics, input, assetsURL, spawn, signal, onTeleport }) {
  const provider = ccCharacters({ assetsURL, quality: 'low' });
  const character = await provider.create({ options: playerAvatar(), signal });
  const root = new THREE.Group();
  root.name = 'On-foot player';
  root.add(character.root);
  const shadow = createShadow(scene);
  const handle = physics.addBody({ type: 'capsule', radius: RADIUS, height: STEM, segments: 12 }, 75, {}, {
    linearDamping: 0, friction: 0, fixedRotation: true, allowSleep: false,
    group: COLLISION.player, userData: { player: true },
  });
  let before = physics.pose(handle).position;
  let lastVelocity = [0, 0, 0];
  let seatedPose;
  scene.add(root);

  const animator = createAnimator(character.humanoid, {
    clips: { idle: CLIPS.idle, walk: CLIPS.walk, run: CLIPS.run, fall: AIR_CLIP, ...SWIM_CLIPS },
    getBody: () => character.values,
  });
  const cancelRest = character.onRestChange(() => animator.bodyChanged());
  const visual = root.position;
  const look = new THREE.Vector2();
  const move = new THREE.Vector2();
  let yaw = 0;
  let cameraYaw = 0;
  let pitch = 0.17;
  let grounded = false;
  let groundY = 0;
  let grace = 0;
  let bufferedJump = 0;
  let gait = 'idle';
  let idleFor = 0;
  let seated = false;
  let stagger = 0;
  let aimAnimator;
  let wasAiming = false;
  let melee, meleePose, wasMelee = false;
  // W1: the weapon layer (combat/weapon-pose.js) owns the upper body while a firearm is out, over the locomotion pose.
  let weaponPose = null, weaponTier = 'MEDIUM';
  const aimLocal = [0, 0, 0];
  // A vehicle action (vehicles/car-entry.js) drives the avatar while it is set: entry, the seated loop, exit, carjack.
  let rider = null;
  // B11: seconds left of the softer grip after a hand-back with velocity (stepping off a rolling car)
  let carryFor = 0;
  // World position of the occupied car seat (vehicles/index.js), for a seated player no vehicle action is drawing.
  let seatAt = null;
  // C15: the water's swim controller (water/swim-player.js), or null in a city without water.
  let water = null;
  const bodyPose = () => {
    const { position } = seated ? seatedPose : physics.pose(handle);
    return { position: [position[0], position[1] - HALF_HEIGHT, position[2]], velocity: lastVelocity.slice(), yaw, cameraYaw, pitch, grounded, gait };
  };
  const hand = character.humanoid.bones.rightHand;
  animator.play('idle', { fade: 0 });
  animator.update(0);

  function readInput() {
    input.takeLook(look);
    cameraYaw = THREE.MathUtils.euclideanModulo(cameraYaw - look.x * LOOK_GAIN, Math.PI * 2);
    pitch = THREE.MathUtils.clamp(pitch + look.y * LOOK_GAIN, input.aiming ? -0.70 : -0.07, 0.95);
    move.set(input.side, input.forward).clampLength(0, 1);
    if (input.takeJump()) bufferedJump = 0.13;
    return look.x !== 0 || look.y !== 0;
  }

  function beforeStep() {
    if (seated) return;
    before = physics.pose(handle).position;
    if (stagger > 0) {
      stagger -= FIXED_STEP;
      return;
    }
    // C15: wading slows the walk; swimming, diving and climbing out move the capsule in the swim controller.
    const wet = water?.beforeStep({ handle, move, heading: cameraYaw, input, jump: bufferedJump > 0, dt: FIXED_STEP });
    if (wet?.swimming) {
      bufferedJump = grace = 0;
      return;
    }
    const speed = (melee?.immobilized ? 0 : melee?.dodge ? 3.25 : melee?.slowed ? .85 :
      input.aiming ? 1.55 : input.sprint ? RUN_SPEED : WALK_SPEED) * (wet?.speedScale ?? 1);
    const heading = melee?.dodge ? melee.yaw : cameraYaw;
    const sin = Math.sin(heading);
    const cos = Math.cos(heading);
    const side = melee?.dodge ? -melee.dodge : move.x;
    const forward = melee?.dodge ? 0 : move.y;
    let vx = (forward * sin - side * cos) * speed;
    let vz = (forward * cos + side * sin) * speed;
    if (melee?.anchor) {
      const dx = melee.anchor.x - before[0], dz = melee.anchor.z - before[2];
      const gain = Math.min(24, 4 / Math.max(.001, Math.hypot(dx, dz)));
      vx = dx * gain;
      vz = dz * gain;
    }
    const [x, , z] = physics.velocity(handle).linear;
    const dvx = vx - x;
    const dvz = vz - z;
    const delta = Math.hypot(dvx, dvz);
    // B11: stepping off a rolling car the body keeps its momentum a moment (a softer grip), then the normal grip returns
    const grip = carryFor > 0 ? CARRY_GRIP : grounded ? 36 : 13;
    carryFor = Math.max(0, carryFor - FIXED_STEP);
    const blend = delta > 0 ? Math.min(1, grip * FIXED_STEP / delta) : 0;
    let jump = 0;
    if (!melee?.immobilized && !melee?.dodge && !melee?.anchor && bufferedJump > 0 && (grounded || grace > 0)) {
      jump = 5.2 - physics.velocity(handle).linear[1];
      grounded = false;
      bufferedJump = grace = 0;
    }
    if (delta || jump) physics.applyImpulse(handle, [dvx * blend * 75, jump * 75, dvz * blend * 75]);
    bufferedJump = Math.max(0, bufferedJump - FIXED_STEP);
    grace = Math.max(0, grace - FIXED_STEP);
  }

  function afterStep() {
    if (seated) return;
    grounded = false;
    lastVelocity = physics.velocity(handle).linear;
    if (lastVelocity[1] >= 0.8) return;
    const [x, y, z] = physics.pose(handle).position;
    for (const [dx, dz] of [[0, 0], [0.19, 0], [-0.19, 0], [0, 0.19], [0, -0.19]]) {
      const hit = physics.raycast([x + dx, y, z + dz], [x + dx, y - HALF_HEIGHT - 0.035, z + dz],
        { group: COLLISION.player, mask: ~COLLISION.player });
      if (!(hit?.normal[1] > 0.64)) continue;
      grounded = true;
      grace = 0.085;
      groundY = hit.point[1];
      break;
    }
  }

  function renderPose(alpha, dt, animateIdle, aim = false, aimPoint = null, reloading = false) {
    if (rider) {
      rider.render(dt, root, character.root);
      // a finished exit hands the avatar back (setRider(null)) from inside render
      if (!rider) return;
      shadow.mesh.visible = rider.kind !== 'seated';
      if (shadow.mesh.visible) shadow.mesh.position.set(root.position.x, root.position.y + 0.013, root.position.z);
      return;
    }
    if (seated) return;
    const [x, y, z] = physics.pose(handle).position;
    const [vx, , vz] = lastVelocity;
    visual.set(
      THREE.MathUtils.lerp(before[0], x, alpha),
      THREE.MathUtils.lerp(before[1], y, alpha) - HALF_HEIGHT,
      THREE.MathUtils.lerp(before[2], z, alpha),
    );
    const speed = Math.hypot(vx, vz);
    // C15: climbing out faces the edge, whatever way the wall nudges the capsule
    const climbYaw = water?.climbYaw ?? null;
    if (melee || aim || climbYaw !== null || speed > 0.13) {
      const direction = melee?.yaw ?? (aim ? cameraYaw : climbYaw ?? Math.atan2(vx, vz));
      const turn = Math.atan2(Math.sin(direction - yaw), Math.cos(direction - yaw));
      yaw += turn * (1 - Math.exp(-19 * dt));
      root.rotation.y = yaw;
    }
    let next = !grounded ? 'fall' : speed < 0.15 ? 'idle' : speed > RUN_GAIT ? 'run' : 'walk';
    if (water) next = water.gait(next);
    if (next !== gait) {
      gait = next;
      idleFor = 0;
      animator.setSpeed(gait === 'run' ? 1.65 : gait === 'walk' ? 1.4 : 1);
      animator.play(gait, { fade: IDLE_FADE });
    }
    if (water) visual.y += water.visualOffset(visual, dt, gait);
    const armed = Boolean(weaponPose?.active) && !melee;
    if (aim && !melee) {
      aimAnimator ??= createNPCAnimator(measureCharacter(character, { skin: false }), { id: 'player-combat' });
      if (!wasAiming) aimAnimator.reset();
      const result = aimAnimator.update({ position: visual.toArray(), yaw, speed,
        moving: speed > 0.13, state: reloading ? 'reload' : 'attack',
        aimPoint: localAimPoint(aimPoint, visual.toArray(), yaw) }, dt);
      if (armed) applyWeapon(result.pose, dt, true, aimPoint);
      else character.applyPose(result.pose);
    } else if (melee || wasMelee || wasAiming || gait !== 'idle' || animateIdle || idleFor <= IDLE_FADE || armed && weaponPose.busy) {
      animator.update(dt);
      if (armed && !wasMelee) applyWeapon(animator.lastPose(), dt, false, aimPoint);
      if (melee || wasMelee) {
        meleePose ??= createMeleePose(measureCharacter(character, { skin: false }));
        const layer = meleePose(animator.lastPose(), { ...melee, moving: Math.min(1, speed / .85), airborne: !grounded },
          dt, melee?.tier ?? 'MEDIUM');
        if (layer) {
          character.applyPose(layer);
          character.root.position.fromArray(layer.root);
        }
        wasMelee = Boolean(layer);
      }
    }
    wasAiming = aim && !melee;
    // the weapon follows the body every frame, also while an idle pose holds
    if (weaponPose?.active) weaponPose.toWorld(character.root);
    if (gait === 'idle') idleFor += dt;
    const shadowY = grounded ? visual.y : groundY;
    shadow.mesh.position.set(visual.x, shadowY + 0.013, visual.z);
    shadow.mesh.material.opacity = 1 - THREE.MathUtils.clamp((visual.y - shadowY) / 2, 0, 0.8);
    if (water?.hideShadow) shadow.mesh.material.opacity = 0;
  }

  /** W1: weapon layer over a base pose (aimed: shouldered / two-hand aim at the camera's aim point, else low ready). */
  function applyWeapon(base, dt, aimed, aimPoint) {
    const local = aimPoint && localAimPoint(aimPoint, visual.toArray(), yaw);
    if (local) { aimLocal[0] = local[0]; aimLocal[1] = local[1]; aimLocal[2] = local[2]; }
    const out = weaponPose.update(base, { mode: aimed ? 'ads' : 'carry', aim: local ? aimLocal : null,
      running: gait === 'run', trigger: aimed && input.firing }, dt);
    character.applyPose(out.pose);
  }

  // Position is the base of the capsule in world metres. Yaw is radians from +Z. velocity (world m/s): the body keeps
  // moving with it (B11: stepping off a rolling car runs on instead of stopping dead).
  function teleport({ position, yaw: facing = yaw, velocity = null }) {
    if (!Array.isArray(position) || position.length !== 3 || !position.every(Number.isFinite) || !Number.isFinite(facing)) {
      throw new TypeError('teleport needs { position: [x, y, z], yaw } in world metres and radians');
    }
    before = [position[0], position[1] + HALF_HEIGHT + 0.012, position[2]];
    const carry = velocity?.length === 3 && velocity.every(Number.isFinite) ? [velocity[0], 0, velocity[2]] : null;
    lastVelocity = carry ?? [0, 0, 0];
    carryFor = carry ? CARRY_SECONDS : 0;
    const pose = { position: before };
    if (seated) seatedPose = pose;
    else {
      physics.suspendBody(handle);
      if (carry) physics.resumeBody(handle, pose, carry);
      else physics.resumeBody(handle, pose);
    }
    yaw = cameraYaw = facing;
    root.rotation.y = yaw;
    visual.fromArray(position);
    grounded = false;
    groundY = position[1];
    grace = bufferedJump = stagger = 0;
    onTeleport?.();
  }
  teleport(spawn);

  const player = {
    setSeated(value) {
      if (seated === value) return;
      seated = value;
      root.visible = !seated || Boolean(rider);
      shadow.mesh.visible = !seated;
      if (seated) {
        seatedPose = physics.pose(handle);
        physics.suspendBody(handle);
      } else {
        physics.resumeBody(handle, seatedPose, lastVelocity);
      }
      move.set(0, 0);
      bufferedJump = 0;
    },
    restorePose(pose) {
      teleport({ position: pose.position, yaw: pose.yaw }); // the velocity goes on below, once
      lastVelocity = pose.velocity.slice();
      if (!seated) physics.applyImpulse(handle, lastVelocity.map(value => value * 75));
      cameraYaw = pose.cameraYaw;
      pitch = pose.pitch;
    },
    hitByCar(impulse) {
      if (seated) return;
      const length = Math.hypot(...impulse);
      physics.applyImpulse(handle, [impulse[0], Math.max(0, impulse[1]) + length * 0.12, impulse[2]]
        .map(value => value * Math.min(0.35, 185 / Math.max(length, 1))));
      stagger = 0.28;
    },
    get isSeated() { return seated; },
    get character() { return character; },
    /** Hand the avatar to a vehicle action ({ render(dt, root, characterRoot) }) or back to the on-foot animator (null). */
    setRider(value) {
      if (rider === value) return;
      rider = value;
      root.visible = !seated || Boolean(rider);
      if (rider) return;
      shadow.mesh.visible = !seated;
      root.rotation.set(0, yaw, 0);
      character.root.position.set(0, 0, 0);
      character.root.quaternion.identity();
      gait = '';
      idleFor = 0;
    },
    get riding() { return Boolean(rider); },
    setInputEnabled(enabled) {
      input.setEnabled(enabled);
      move.set(0, 0);
      bufferedJump = 0;
    },
    /** The player's pose. While seated the position is the avatar's place in the car (the capsule stays suspended at the door). */
    getPose() {
      return resolvePlayerPose(bodyPose(), { seated, rider: rider ? visual.toArray() : null, seat: seated ? seatAt?.() ?? null : null });
    },
    /** The capsule's own pose: the door spot while a vehicle action owns the avatar. Entry mechanics (door reach, abort) read this one. */
    getBodyPose: bodyPose,
    setSeatTracker(fn) { seatAt = fn; },
    /** C15: the swim controller (water/swim-player.js), or null. */
    setWater(value) { water = value; },
    teleport,
    readInput, beforeStep, afterStep, renderPose,
    get active() {
      return !seated && (!grounded || stagger > 0 || melee?.dodge || melee?.anchor || move.lengthSq() > 0 || bufferedJump > 0 ||
        Math.hypot(lastVelocity[0], lastVelocity[2]) > 0.015);
    },
    get settling() { return !seated && (wasMelee || gait !== 'idle' || idleFor <= IDLE_FADE || Boolean(weaponPose?.busy)); },
    get facing() { return yaw; },
    setMelee(value) { melee = value; },
    get visual() { return visual; },
    replayPose(visit) {
      if (root.visible && !rider) visit('player', 0, root, null, null, gait === 'run' ? 4 : gait === 'walk' ? 1.65 : 0, gait);
    },
    get viewYaw() { return cameraYaw; },
    get viewPitch() { return pitch; },
    setView(yaw, nextPitch) { cameraYaw = yaw; pitch = nextPitch; },
    placeImpulse(impulse) { player.hitByCar(impulse); },
    handPosition(out) { return hand.getWorldPosition(out); },
    /** W1: draw this weapon-pose descriptor (holstering the current one), or holster with null. */
    setWeapon(desc) {
      if (!desc && !weaponPose) return;
      weaponPose ??= createPlayerWeaponPose(measureCharacter(character, { skin: false }), { tier: weaponTier });
      weaponPose.select(desc ?? null);
    },
    /** W1: the weapon layer (world weapon / muzzle transform in `.world`, fire(), reload()), or null before the first weapon. */
    get weapon() { return weaponPose; },
    /** True unless a weapon is still being drawn or holstered. */
    get weaponReady() { return !weaponPose?.selected || weaponPose.drawn; },
    setWeaponTier(tier) { weaponTier = tier; weaponPose?.setTier(tier); },
    setShadows(enabled) {
      for (const mesh of character.meshes) mesh.receiveShadow = enabled;
    },
    dispose() {
      cancelRest();
      animator.dispose();
      character.dispose();
      root.removeFromParent();
      shadow.dispose();
      physics.remove(handle);
    },
  };
  return player;
}
