import * as THREE from 'three';
import { CLIPS } from '../vendor/extensions/avatar/clips.js';
import { createNPCAnimator, localAimPoint, measureCharacter } from '../vendor/extensions/avatar/index.js';
import { ccCharacters } from '../vendor/extensions/character-cc/index.js';
import { createAnimator } from '../vendor/extensions/character-cc/vendor/cc/animation/animator.js';
import { PLAYER_AVATAR } from './avatar-config.js';
import { COLLISION, FIXED_STEP } from './physics.js';

const RADIUS = 0.34;
const HEIGHT = 1.76;
const HALF_HEIGHT = HEIGHT / 2;
const STEM = HEIGHT - RADIUS * 2;
const WALK_SPEED = 1.95;
const RUN_SPEED = 4.55;
const LOOK_GAIN = 0.0025;
const IDLE_FADE = 0.18;
const AIR_CLIP = {
  ...CLIPS.fall,
  sample(t, context) {
    const pose = CLIPS.fall.sample(t, context);
    pose.root[1] = 0; // The Cannon body owns jump height.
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
  const character = await provider.create({ options: PLAYER_AVATAR, signal });
  const root = new THREE.Group();
  root.name = 'On-foot player';
  root.add(character.root);
  const shadow = createShadow(scene);
  // Cannon has no capsule primitive. The two hemispheres and overlapping Y-up
  // cylinder share one rotation-locked dynamic body.
  const handle = physics.addBody([
    { type: 'cylinder', radius: RADIUS, height: STEM, segments: 12 },
    { type: 'sphere', radius: RADIUS, offset: [0, -STEM / 2, 0] },
    { type: 'sphere', radius: RADIUS, offset: [0, STEM / 2, 0] },
  ], 75, {}, { linearDamping: 0, group: COLLISION.player, userData: { player: true } });
  physics.setFriction(handle, 0);
  const { body } = handle;
  body.fixedRotation = true;
  body.allowSleep = false;
  body.updateMassProperties();
  scene.add(root);

  const animator = createAnimator(character.humanoid, {
    clips: { idle: CLIPS.idle, walk: CLIPS.walk, run: CLIPS.run, fall: AIR_CLIP },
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
    if (stagger > 0) {
      stagger -= FIXED_STEP;
      return;
    }
    const speed = input.aiming ? 1.55 : input.sprint ? RUN_SPEED : WALK_SPEED;
    const sin = Math.sin(cameraYaw);
    const cos = Math.cos(cameraYaw);
    const vx = (move.y * sin - move.x * cos) * speed;
    const vz = (move.y * cos + move.x * sin) * speed;
    const dvx = vx - body.velocity.x;
    const dvz = vz - body.velocity.z;
    const delta = Math.hypot(dvx, dvz);
    const blend = delta > 0 ? Math.min(1, (grounded ? 36 : 13) * FIXED_STEP / delta) : 0;
    body.velocity.x += dvx * blend;
    body.velocity.z += dvz * blend;
    if (bufferedJump > 0 && (grounded || grace > 0)) {
      body.velocity.y = 5.2;
      grounded = false;
      bufferedJump = grace = 0;
    }
    bufferedJump = Math.max(0, bufferedJump - FIXED_STEP);
    grace = Math.max(0, grace - FIXED_STEP);
  }

  function afterStep() {
    if (seated) return;
    grounded = false;
    if (body.velocity.y < 0.8) {
      for (const contact of physics.world.contacts) {
        const normal = contact.bi === body ? -contact.ni.y : contact.bj === body ? contact.ni.y : 0;
        if (normal <= 0.64) continue;
        grounded = true;
        grace = 0.085;
        groundY = body.position.y - HALF_HEIGHT;
        break;
      }
    }
  }

  function renderPose(alpha, dt, animateIdle, aim = false, aimPoint = null, reloading = false) {
    if (seated) return;
    const { previousPosition: before, position, velocity } = body;
    visual.set(
      THREE.MathUtils.lerp(before.x, position.x, alpha),
      THREE.MathUtils.lerp(before.y, position.y, alpha) - HALF_HEIGHT,
      THREE.MathUtils.lerp(before.z, position.z, alpha),
    );
    const speed = Math.hypot(velocity.x, velocity.z);
    if (aim || speed > 0.13) {
      const direction = aim ? cameraYaw : Math.atan2(velocity.x, velocity.z);
      const turn = Math.atan2(Math.sin(direction - yaw), Math.cos(direction - yaw));
      yaw += turn * (1 - Math.exp(-19 * dt));
      root.rotation.y = yaw;
    }
    const next = !grounded ? 'fall' : speed < 0.15 ? 'idle' : speed > 2.65 ? 'run' : 'walk';
    if (next !== gait) {
      gait = next;
      idleFor = 0;
      animator.setSpeed(gait === 'run' ? 1.65 : gait === 'walk' ? 1.4 : 1);
      animator.play(gait, { fade: IDLE_FADE });
    }
    if (aim) {
      aimAnimator ??= createNPCAnimator(measureCharacter(character, { skin: false }), { id: 'player-combat' });
      if (!wasAiming) aimAnimator.reset();
      const result = aimAnimator.update({ position: visual.toArray(), yaw, speed,
        moving: speed > 0.13, state: reloading ? 'reload' : 'attack',
        aimPoint: localAimPoint(aimPoint, visual.toArray(), yaw) }, dt);
      character.applyPose(result.pose);
    } else if (wasAiming || gait !== 'idle' || animateIdle || idleFor <= IDLE_FADE) animator.update(dt);
    wasAiming = aim;
    if (gait === 'idle') idleFor += dt;
    const shadowY = grounded ? visual.y : groundY;
    shadow.mesh.position.set(visual.x, shadowY + 0.013, visual.z);
    shadow.mesh.material.opacity = 1 - THREE.MathUtils.clamp((visual.y - shadowY) / 2, 0, 0.8);
  }

  // Position is the base of the capsule in world metres. Yaw is radians from +Z.
  function teleport({ position, yaw: facing = yaw }) {
    if (!Array.isArray(position) || position.length !== 3 || !position.every(Number.isFinite) || !Number.isFinite(facing)) {
      throw new TypeError('teleport needs { position: [x, y, z], yaw } in world metres and radians');
    }
    body.position.set(position[0], position[1] + HALF_HEIGHT + 0.012, position[2]);
    body.previousPosition.copy(body.position);
    body.interpolatedPosition.copy(body.position);
    body.velocity.setZero();
    body.force.setZero();
    body.aabbNeedsUpdate = true;
    physics.world.broadphase.dirty = true;
    body.wakeUp();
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
      root.visible = shadow.mesh.visible = !seated;
      if (seated) physics.world.removeBody(body);
      else physics.world.addBody(body);
      move.set(0, 0);
      bufferedJump = 0;
    },
    restorePose(pose) {
      teleport(pose);
      body.velocity.set(...pose.velocity);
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
    setInputEnabled(enabled) {
      input.setEnabled(enabled);
      move.set(0, 0);
      bufferedJump = 0;
    },
    getPose() {
      const { position, velocity } = body;
      return {
        position: [position.x, position.y - HALF_HEIGHT, position.z],
        velocity: velocity.toArray(),
        yaw, cameraYaw, pitch, grounded, gait,
      };
    },
    teleport,
    readInput, beforeStep, afterStep, renderPose,
    get active() {
      return !seated && (!grounded || stagger > 0 || move.lengthSq() > 0 || bufferedJump > 0 ||
        Math.hypot(body.velocity.x, body.velocity.z) > 0.015);
    },
    get settling() { return !seated && (gait !== 'idle' || idleFor <= IDLE_FADE); },
    get visual() { return visual; },
    get viewYaw() { return cameraYaw; },
    get viewPitch() { return pitch; },
    setView(yaw, nextPitch) { cameraYaw = yaw; pitch = nextPitch; },
    placeImpulse(impulse) { player.hitByCar(impulse); },
    handPosition(out) { return hand.getWorldPosition(out); },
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
