import * as THREE from 'three';
import { createFireFX } from '../../vendor/extensions/fire-fx/index.js';
import { createGoreEffects } from '../../vendor/extensions/gore/effects.js';
import { effectiveConfig, resolveGoreConfig } from '../../vendor/extensions/gore/config.js';
import { AIM_HEIGHT, AIM_SHOULDER } from '../camera.js';
import { COLLISION } from '../physics.js';
import { createCitySound } from '../sound/city.js';
import { setHudHidden, setHudText } from '../hud-values.js';
import { mountSoundSettings } from '../sound/settings.js';
import '../sound/settings.css';
import { BLUNT_MIN_SPEED, bluntGore, createBluntCooldown } from './impact-gore.js';
import { createPedestrians } from './pedestrians.js';
import { WEAPONS } from './profiles.js';
import { COMBAT_QUALITY } from './quality.js';
import { damagePlayer, explosionFalloff, nearestHit, resolveShot, routeHit } from './resolve.js';
import { createWeaponState } from './state.js';
import { hitsFuelTank } from './vehicle-damage.js';
import { createVehicleFire } from './vehicle-fire.js';
import { ENGINE_FIRE_FUSE } from '../vehicles/damage.js';
import { createWeaponView } from './weapon-view.js';
import { viewDescriptors } from './weapon-pose.js';
import { createCityMelee } from './melee.js';

const HEALTH = 100;
const ARMOR = 40;
const DEATH_DELAY = 1.8;

export function nearestHospital(spawns, position) {
  let distance = Infinity;
  let chosen = null;
  for (const spawn of spawns) {
    const here = Math.hypot(spawn.position[0] - position[0], spawn.position[2] - position[2]);
    if (here >= distance) continue;
    distance = here;
    chosen = spawn;
  }
  return chosen;
}

export async function createCombat({ camera, city, scene, assetsURL, signal, host, physics, player, vehicles, input, hud, wake, spectator, rain = () => 0,
  scheduler, visibleAt, canCross, ambientTrace, ambientDamage, test, wanted = () => 0, gamepadActive = () => false,
  gameTime = () => performance.now() }) {
  const states = WEAPONS.map(createWeaponState);
  let owned = states.map((state, i) => {
    if (i !== 0) state.restoreAmmo({ rounds: 0, reserve: 0 });
    return i === 0;
  });
  const audio = createCitySound({
    host, city, player, trace: test,
    blocked(from, to) {
      const hit = physics.raycast(from, to, { mask: COLLISION.city });
      return !!hit && hit.fraction < .98 && Math.abs(hit.normal[1]) < .8;
    },
    // S1: how far along from -> to the city geometry starts (0..1), or null; the gunshot tails read the space from it.
    probe(from, to) {
      const hit = physics.raycast(from, to, { mask: COLLISION.city });
      return hit ? hit.fraction : null;
    },
  });
  const soundSettings = mountSoundSettings(audio);
  const clock = () => gameTime() / 1000;
  const view = createWeaponView(scene);
  // W1: pose descriptors of the view weapons; the player's weapon-pose layer draws, aims, recoils and reloads them.
  const poseWeapons = viewDescriptors(WEAPONS);
  const fx = createFireFX({ THREE, scene, camera, budget: { particles: 1000, lights: 2, flames: 24, scorches: 36 } });
  const grip = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const eye = new THREE.Vector3();
  const aim = new THREE.Vector3();
  const blastRotation = new THREE.Quaternion();
  const chest = new THREE.Vector3();
  const x = new THREE.Vector3();
  const y = new THREE.Vector3();
  const feedback = new THREE.Vector3();
  const pickupGeometry = new THREE.BoxGeometry(0.35, 0.19, 0.29);
  const pickupMaterial = new THREE.MeshStandardMaterial({ color: '#b89241', emissive: '#63491d', emissiveIntensity: 0.55 });
  const [spawnX, spawnY, spawnZ] = city.spawns.player.position;
  const pickups = [[spawnX, spawnY, spawnZ + 3], [spawnX, spawnY, spawnZ - 15], [spawnX + 33, spawnY, spawnZ + 19]]
    .map((position, i) => {
      const mesh = new THREE.Mesh(pickupGeometry, pickupMaterial);
      mesh.name = 'Ammo pickup';
      mesh.position.fromArray(position);
      mesh.position.y += 0.12;
      mesh.rotation.y = i * 0.71;
      scene.add(mesh);
      return { mesh, position, collected: false };
    });
  const offs = [];
  const bluntCooldown = createBluntCooldown();
  let quality = COMBAT_QUALITY.MEDIUM;
  let gore, goreRoot;
  let pedestrians;
  let fire;
  let health = HEALTH, armor = ARMOR;
  let selected = -1, drawn = false;
  let releaseTrigger = false;
  // A click while the weapon is still coming out of the holster fires once it is up (within a second).
  let heldPress = -Infinity;
  let wasAiming = false, recoil = 0;
  let deadAt = null, revivedAt = -Infinity, hospital = null, deaths = 0;
  let last = clock(), now = last, aidUntil = 0, hitUntil = 0;
  let fxRunning = false;
  let shots = 0, lastShot = null, collected = 0;
  let randomSeed = city.seed >>> 0;
  const melee = createCityMelee({ player, physics, vehicles, ambientTrace, input, pedestrians: () => pedestrians,
    damagePlayer: hitPlayer, emit: host.emit });

  function random() {
    randomSeed = (Math.imul(randomSeed, 1664525) + 1013904223) >>> 0;
    return randomSeed / 4294967296;
  }

  function goreConfig(tier) {
    return effectiveConfig(resolveGoreConfig({
      goreLevel: tier.gore, particles: { max: tier.blood }, decals: { max: tier.decals, wounds: 0 },
    }));
  }

  function readyGore() {
    if (!gore) {
      goreRoot = new THREE.Group();
      scene.add(goreRoot);
      gore = createGoreEffects(THREE, goreRoot, { config: goreConfig(COMBAT_QUALITY.HIGH) });
    }
    if (gore.stats().particles === 0) gore.setConfig(goreConfig(quality));
    return gore;
  }

  function blood(point, dir) {
    if (!quality.blood) return;
    const effects = readyGore();
    const count = Math.min(24, quality.blood - effects.stats().particles);
    if (count > 0) effects.spray(feedback.fromArray(point), new THREE.Vector3().fromArray(dir), { count });
  }

  // Blunt (vehicle) impact: wide low mist plus a floor splat, both scaled by closing speed and capped by the tier.
  function bluntBlood(point, dir, speed) {
    if (!quality.blood || speed < BLUNT_MIN_SPEED) return;
    const effects = readyGore();
    const response = bluntGore(speed, quality, { particles: effects.stats().particles });
    if (!response) return;
    const { spray, splat } = response;
    if (spray.count > 0) effects.spray(feedback.fromArray(point), new THREE.Vector3().fromArray(dir), spray);
    if (splat) effects.splat(new THREE.Vector3(point[0], 0, point[2]), new THREE.Vector3(0, 1, 0), splat.size);
  }

  function hitPlayer(amount, cause) {
    if (deadAt !== null || amount <= 0 || spectator?.()) return;
    ({ health, armor } = damagePlayer(health, armor, amount));
    const time = clock();
    hitUntil = time + 0.28;
    vehicles.interruptEntry();
    host.emit('combat:player-damaged', { health, armor, amount, cause });
    if (!health) {
      deadAt = time;
      const position = vehicles.target.toArray();
      hospital = nearestHospital(city.spawns.hospitals, position);
      player.setInputEnabled(false);
      for (const state of states) state.cancelReload();
      melee.reset();
      drawn = false;
      deaths++;
      host.emit('combat:player-died', { position, cause, hospital: hospital.id });
    }
    wake();
  }

  function burst({ id, position, radius, causedByPlayer }) {
    function affect(at, apply) {
      const offset = new THREE.Vector3().fromArray(at).sub(feedback.fromArray(position));
      const distance = offset.length();
      const force = explosionFalloff(distance, radius);
      if (!force) return;
      if (physics.raycast(position, at, { mask: COLLISION.city })) return;
      offset.y = Math.max(offset.y, 0.36);
      apply(force, offset.normalize().toArray());
    }
    const playerAt = vehicles.target.toArray();
    playerAt[1] += 0.85;
    affect(playerAt, (force, away) => {
      if (!vehicles.driving) player.placeImpulse(away.map(value => value * force * 860));
      hitPlayer(force * 290, 'explosion');
    });
    for (const person of pedestrians.people) {
      const point = [person.position[0], person.position[1] + 1, person.position[2]];
      affect(point, (force, away) => pedestrians.hit({ ...person, point, direction: away },
        force * 210, force * 35, now, 'explosion', causedByPlayer));
    }
    const hits = [{ id, hit: { point: position, localPoint: [0, 1, 2], normal: [0, 1, 0] }, amount: 1, destroy: true }];
    for (const car of vehicles.combatCars) {
      const at = [car.position[0], car.position[1] + 0.85, car.position[2]];
      const push = (force, away) => {
        vehicles.impulse(car.id, away.map(value => value * force * 2700), at);
        if (car.id !== id && !car.destroyed) {
          const localPoint = new THREE.Vector3(-away[0], 0, -away[2])
            .applyQuaternion(blastRotation.fromArray(car.quaternion).invert()).toArray();
          hits.push({ id: car.id, hit: { point: at, localPoint }, amount: force * 0.58, cause: causedByPlayer ? 'player-blast' : 'blast' });
        }
      };
      if (car.id === id) push(1, [0, 1, 0]);
      else affect(at, push);
    }
    vehicles.damageBodies(hits);
    pedestrians.hear(position, 70, now, 'explosion');
    audio.play('explosion', { position, priority: 9 });
    fxRunning = true;
    host.emit('combat:explosion', { id, position, radius });
  }

  function environment(from, to) {
    const hit = physics.raycast(from.toArray(), to.toArray(), { mask: COLLISION.city, skipBackfaces: false });
    return hit && { ...hit, kind: 'world' };
  }

  function trace(from, to) {
    const wall = environment(from, to);
    return nearestHit(wall, vehicles.trace(from, to), ambientTrace?.(from, to), pedestrians.trace(from, to));
  }

  function fireShot(profile) {
    const muzzle = view.muzzle;
    const spread = profile.spread * (0.25 + 2.8 * recoil / profile.recoil);
    x.setFromMatrixColumn(camera.matrixWorld, 0);
    y.setFromMatrixColumn(camera.matrixWorld, 1);
    const angle = random() * Math.PI * 2;
    const offset = Math.sqrt(random()) * spread;
    camera.getWorldDirection(direction).addScaledVector(x, Math.cos(angle) * offset)
      .addScaledVector(y, Math.sin(angle) * offset).normalize();
    chest.copy(player.visual).y += 1.32;
    const outcome = resolveShot({ eye: camera.position, direction, grip: chest, muzzle, range: profile.range,
      trace, cover: (a, b) => nearestHit(environment(a, b), vehicles.trace(a, b)) });
    const { hit, blocked, end } = outcome;
    recoil = Math.min(0.075, recoil + profile.recoil);
    if (hit && !blocked) hit.direction = direction.copy(end).sub(muzzle).normalize().toArray();
    lastShot = { kind: hit?.kind ?? null, id: hit?.id ?? null, surface: hit?.surface ?? null, blocked, end: end.toArray() };
    shots++;
    audio.play(profile.id === 'tern' ? 'rifle' : 'shot', { priority: 9 });
    view.shot(muzzle, end, profile, now, blocked, quality.people > 2);
    const witnesses = pedestrians.hear(chest.toArray(), profile.id === 'tern' ? 45 : 35, now);

    function hard(target) {
      const glass = target.surface === 'glass';
      const metal = target.kind === 'vehicle' || target.surface === 'metal';
      const wood = target.surface === 'wood';
      audio.play(glass ? 'glass_shatter_small' : metal ? 'contact_metal_light' :
        wood ? 'contact_wood_light' : 'contact_concrete_light', { position: target.point });
      if (!glass && !wood && target.direction && target.normal &&
          Math.abs(target.direction.reduce((dot, axis, i) => dot + axis * target.normal[i], 0)) < .23) {
        audio.play('ricochet', { position: target.point, gain: .38, minGap: .1 });
      }
      fx.spark(target.point, target.normal, glass ? 9 : 6,
        glass ? { speed: 2.9, spread: 0.85, size: 0.05 } : undefined);
      if (quality.decals && target.kind === 'world') fx.scorch(target.point, target.normal, 0.065);
      fxRunning = true;
    }
    if (blocked) {
      if (hit?.kind === 'world') hard(hit);
    } else {
      const damaged = routeHit(hit, profile, {
        pedestrian(target, amount, impulse) {
          audio.play('impact-soft', { position: target.point });
          return pedestrians.hit(target, amount, impulse, now, 'shot');
        },
        vehicle(target, amount, tireDamage) {
          const car = vehicles.combatCar(target.id);
          if (target.surface === 'tire') {
            const options = { tireDamage };
            const damaged = car ? vehicles.damage(target.id, target, amount, options) : ambientDamage?.(target, amount, options);
            if (damaged) audio.play('impact-soft', { position: target.point });
            return damaged;
          }
          if (!car) {
            hard(target);
            const damaged = ambientDamage?.(target, amount);
            if (damaged && hitsFuelTank(target.localPoint, target.modelId)) fire.leak(target.id);
            return damaged;
          }
          if (!car.destroyed && hitsFuelTank(target.localPoint, target.modelId)) fire.leak(target.id);
          hard(target);
          return vehicles.damage(target.id, target, amount);
        },
        world: hard,
      });
      if (damaged) hitUntil = now + 0.12;
    }
    host.emit('combat:shot', { weapon: profile.id, ...lastShot, position: chest.toArray(), witnesses });
  }

  function collect(observer) {
    for (const pickup of pickups) {
      const [x, y, z] = pickup.position;
      pickup.mesh.visible = !pickup.collected && Math.hypot(x - observer.x, z - observer.z) <= quality.far;
      if (pickup.collected || vehicles.driving || deadAt !== null ||
          Math.hypot(x - observer.x, y - observer.y, z - observer.z) > 0.83) continue;
      const rounds = states.map((state, index) => owned[index] ? state.pickup(WEAPONS[index].capacity) : 0);
      if (!rounds.some(Boolean)) continue;
      pickup.collected = true;
      pickup.mesh.visible = false;
      collected++;
      aidUntil = now + 2.4;
      host.emit('combat:ammo-pickup', { rounds });
    }
  }

  function dispose() {
    for (const off of offs) off();
    pedestrians?.dispose();
    fire?.dispose();
    gore?.dispose();
    goreRoot?.removeFromParent();
    fx.dispose();
    view.dispose();
    soundSettings.dispose();
    audio.dispose();
    for (const pickup of pickups) pickup.mesh.removeFromParent();
    pickupGeometry.dispose();
    pickupMaterial.dispose();
  }

  try {
    pedestrians = await createPedestrians({ scene, city, assetsURL, signal, physics, blood, emit: host.emit,
      wake, scheduler, visibleAt, canCross, onDamagePlayer: hitPlayer, test,
      meleeOpponent: melee, policeMelee: () => melee.assault && wanted() === 1 && !vehicles.driving && !spectator?.(),
      meleeEnabled: () => !vehicles.driving && deadAt === null && !spectator?.() && (input.locked || gamepadActive()) });
    fire = createVehicleFire({ scene, city, vehicles, physics, fx, onBlast: burst, emit: host.emit, visibleAt });
    vehicles.setFireFuses(fire.captureFuses);
  } catch (error) {
    dispose();
    throw error;
  }

  function startVehicleFire(detail) {
    const drivenId = vehicles.current?.id;
    const causedByPlayer = detail.cause === 'shot' || detail.cause === 'player-blast' ||
      (drivenId != null && detail.cause === undefined &&
        (detail.id === drivenId || detail.other?.userData?.vehicleId === drivenId));
    const short = ['fixture', 'blast', 'player-blast'].includes(detail.cause);
    fire.fire(detail.id, detail.point, short ? ENGINE_FIRE_FUSE : detail.fuse, causedByPlayer, !short && detail.cause !== 'fire-job');
    fxRunning = true;
    wake();
  }

  offs.push(
    host.on('vehicle:entry-started', melee.interrupt),
    // Bailing out above jogging pace hurts: the landing scales with the car's speed (B1).
    // B11: the dive's damage comes with the event (vehicles/moving-transfer.js diveDamage); the B1 curve for older emitters
    host.on('vehicle:bailed', ({ speed, damage }) => {
      const amount = Number.isFinite(damage) ? damage : speed > 7 ? Math.min(55, (speed - 7) * 3.2) : 0;
      if (amount > 0) hitPlayer(amount, 'bail');
    }),
    host.on('vehicle:pedestrian-hit', detail => {
      const id = detail.other?.userData.pedestrianId;
      if (!id) return;
      const direction = new THREE.Vector3().fromArray(detail.impulse).normalize().toArray();
      const time = clock();
      const struck = pedestrians.hit({ id, point: detail.point, direction }, Math.min(115, detail.speed * 4.9),
        Math.max(12, detail.speed * 1.6), time, 'car');
      if (struck && detail.speed >= BLUNT_MIN_SPEED && bluntCooldown.ready(id, time)) bluntBlood(detail.point, direction, detail.speed);
    }),
    host.on('vehicle:break-in', detail => audio.play('glass_shatter_large', { position: detail.position, bus: 'vehicles' })),
    host.on('vehicle:tire-punctured', ({ point }) => { if (point) audio.play('tire-hiss', { position: point, bus: 'vehicles' }); }),
    host.on('vehicle:removed', ({ id }) => fire.forget(id)),
    host.on('vehicle:repaired', ({ id }) => fire.forget(id)),
    host.on('player:knock-down', detail => hitPlayer(Math.min(110, detail.speed * 5), 'car')),
    // C15: out of breath under water: a hit every second until the head is out (water/swim-player.js).
    host.on('swim:drowning', ({ id }) => { if (id === 'player') hitPlayer(9, 'drowning'); }),
    host.on('vehicle:engine-stage', ({ id, stage }) => { fire.setStage(id, stage); wake(); }),
    host.on('vehicle:engine-fire', startVehicleFire),
    host.on('vehicle:destroyed', detail => {
      if (detail.cause !== 'explosion') startVehicleFire(detail);
    }),
    host.on('city:quick-load', ({ stages }) => {
      melee.reset();
      pedestrians.melee.reset();
      fire.clear();
      for (const car of vehicles.combatCars) {
        const { id, engineStage } = car;
        const { fuse, causedByPlayer } = stages.get(id) ?? {};
        fire.setStage(id, engineStage);
        if (fuse !== undefined || engineStage === 'fire') fire.fire(id, undefined, fuse, causedByPlayer);
      }
      wake();
    }),
  );

  const api = {
    warmGore(draw) {
      fire?.warmSmoke(draw);
      if (!quality.blood || gore) return;
      readyGore();
      const blood = goreRoot.getObjectByName('gore-blood');
      const splats = goreRoot.getObjectByName('gore-splats');
      // Upload one vertex and one instance without changing the pool or its random seed.
      const visible = blood.visible;
      blood.visible = true;
      blood.geometry.setDrawRange(0, 1);
      splats.count = 1;
      try {
        draw(goreRoot);
      } finally {
        blood.visible = visible;
        blood.geometry.setDrawRange(0, 0);
        splats.count = 0;
      }
    },
    setQuality(tier) {
      audio.setQuality(tier);
      melee.setQuality(tier);
      pedestrians.melee.setQuality(tier);
      player.setWeaponTier(tier);
      quality = COMBAT_QUALITY[tier];
      pedestrians.setQuality(quality);
      fire.setQuality(quality);
      fx.setQuality(quality.fire);
      if (gore) {
        if (gore.stats().particles > quality.blood) {
          gore.clear();
          gore.update(0.001);
        }
        gore.setConfig(goreConfig(quality));
      }
    },
    unlock: audio.unlock,
    soundPanel: soundSettings.panel,
    voiceBus: () => audio.voiceBus(),
    pedestrians,
    replayFire: fire.isBurning,
    firePoint: fire.firePoint,
    fireFuses: fire.captureFuses,
    extinguish: fire.extinguish,
    inventory: {
      selectedBox() {
        if (selected < 0) return { weapon: 'fists', rounds: 0 };
        const { id: weapon, capacity } = WEAPONS[selected];
        return { weapon, rounds: Math.min(capacity, states[selected].snapshot().reserve) };
      },
      canReceive({ weapon, rounds }) {
        const i = WEAPONS.findIndex(profile => profile.id === weapon);
        return owned[i] === true && Number.isSafeInteger(rounds) && rounds > 0 && rounds <= WEAPONS[i].capacity &&
          states[i].snapshot().reserve + rounds <= WEAPONS[i].capacity * 5;
      },
      receive({ weapon, rounds }) { states[WEAPONS.findIndex(profile => profile.id === weapon)].pickup(rounds); },
      withdraw({ weapon, rounds }) { states[WEAPONS.findIndex(profile => profile.id === weapon)].spendReserve(rounds); },
      capture() {
        return { selected: api.selectedWeapon, owned: [...owned], health, armor, ammo: states.map(state => {
          const { rounds, reserve } = state.snapshot();
          return { rounds, reserve };
        }), collected: pickups.map(pickup => pickup.collected) };
      },
      prepareRestore(saved) {
        const selectedIndex = saved?.selected === undefined ? selected : saved.selected === 'fists' ? -1 :
          WEAPONS.findIndex(weapon => weapon.id === saved.selected);
        const unarmed = saved?.selected === 'fists' || saved?.selected === undefined && selected < 0;
        const access = saved?.owned === undefined ? WEAPONS.map(() => true) : saved.owned;
        const vitality = saved?.health ?? HEALTH;
        const protection = saved?.armor ?? ARMOR;
        if (!Array.isArray(access) || access.length !== WEAPONS.length ||
            !access.every(value => typeof value === 'boolean') || !unarmed && !access[selectedIndex] ||
            !Number.isFinite(vitality) || vitality <= 0 || vitality > HEALTH ||
            !Number.isFinite(protection) || protection < 0 || protection > ARMOR ||
            !Array.isArray(saved?.ammo) || saved.ammo.length !== WEAPONS.length ||
            !saved.ammo.every(({ rounds, reserve }, i) => Number.isSafeInteger(rounds) && rounds >= 0 && rounds <= WEAPONS[i].capacity &&
              Number.isSafeInteger(reserve) && reserve >= 0 && reserve <= WEAPONS[i].capacity * 5 &&
              (access[i] || rounds === 0 && reserve === 0)) ||
            !Array.isArray(saved.collected) || saved.collected.length !== pickups.length ||
            !saved.collected.every(value => typeof value === 'boolean')) throw new Error('Invalid saved ammunition inventory');
        return () => {
          selected = selectedIndex;
          drawn = selected >= 0;
          owned = [...access];
          health = vitality;
          armor = protection;
          saved.ammo.forEach((ammo, i) => states[i].restoreAmmo(ammo));
          saved.collected.forEach((value, i) => { pickups[i].collected = value; });
          collected = saved.collected.filter(Boolean).length;
        };
      },
    },
    /** B10: world-space hooks for things that are not cars (a fuel pump): a blast with the usual falloff and damage, and a flame. */
    worldBlast(position, radius, causedByPlayer = false, id = 'world-blast') { burst({ id, position, radius, causedByPlayer }); },
    worldFire: {
      start(id, position, size = 1.2) { fx.addFlame({ id, position, normal: [0, 1, 0], size, intensity: 1.1 }); },
      stop(id) { fx.removeFlame(id); },
    },
    shop: {
      stock: () => WEAPONS.map(({ id, name, capacity }, i) => ({
        id, name, capacity, owned: owned[i], reserve: states[i].snapshot().reserve,
      })),
      grantWeapon(id) {
        const i = WEAPONS.findIndex(weapon => weapon.id === id);
        if (i < 0 || owned[i]) return false;
        const { capacity } = WEAPONS[i];
        states[i].restoreAmmo({ rounds: capacity, reserve: 0 });
        owned[i] = true;
        return true;
      },
      get health() { return health; },
      get armor() { return armor; },
      get healthMax() { return HEALTH; },
      get armorMax() { return ARMOR; },
      useAid(kind, amount) {
        if (kind === 'health') health = Math.min(HEALTH, health + amount);
        else armor = Math.min(ARMOR, armor + amount);
        hud[kind].textContent = Math.ceil(kind === 'health' ? health : armor);
      },
    },
    action(code) {
      if (code === 'KeyM') { audio.toggleMute(); soundSettings.refresh(); return; }
      if ((code === 'Comma' || code === 'Period') && vehicles.driving) { audio.radio.step(code === 'Period' ? 1 : -1); return; }
      if (code === 'KeyH' && vehicles.driving) { audio.play('honk', { bus: 'vehicles', gain: 1 }); return; }
      if (vehicles.driving || deadAt !== null) return;
      if (['Digit1', 'Digit2', 'Digit3', 'SwitchWeapon'].includes(code)) {
        const slots = [-1, ...states.keys()].filter(slot => slot < 0 || owned[slot]);
        const next = code === 'SwitchWeapon' ? slots[(slots.indexOf(selected) + 1) % slots.length] :
          code === 'Digit3' ? -1 : Number(code.at(-1)) - 1;
        if (!slots.includes(next)) return;
        if (selected !== next) {
          states[selected]?.cancelReload();
          melee.interrupt();
          input.takeFire();
          releaseTrigger = Boolean(input.firing);
        }
        selected = next;
        recoil = 0;
        heldPress = -Infinity;
        drawn = selected >= 0;
      } else if (code === 'KeyB') states[selected]?.toggleMode();
      else if (code === 'KeyR' && drawn && states[selected]?.reload(clock())) {
        melee.interrupt();
        audio.play('reload');
        player.weapon?.reload({ empty: states[selected].snapshot().rounds === 0, duration: WEAPONS[selected].reload });
      } else if (input.locked) melee.action(code);
    },
    aimTrace(from, to) { return trace(from, to); },
    get selectedWeapon() { return WEAPONS[selected]?.id ?? 'fists'; },
    get aiming() { return selected >= 0 && input.aiming && !vehicles.driving && deadAt === null && !melee.active; },
    get resistingArrest() { return melee.resistingArrest; },
    get recoil() { return recoil; },
    get dead() { return deadAt !== null; },
    get aimPoint() { return aim.toArray(); },
    get reloading() { return Boolean(states[selected] && states[selected].snapshot().reloadAt !== null); },
    get physical() { return pedestrians.physical; },
    get continuous() {
      return api.aiming || melee.active || pedestrians.melee.active || deadAt !== null || now - revivedAt < 0.48 || pedestrians.reacting ||
        fire.active || fxRunning || now < hitUntil || view.active || (gore?.stats().particles ?? 0) > 0;
    },
    get idleHz() {
      return Math.max(pedestrians.moving ? quality.hz : 0,
        now < aidUntil || states.some(state => state.snapshot().reloadAt !== null) ? 10 : 0);
    },
    tick(time, inView) {
      now = time / 1000;
      const dt = Math.min(0.25, Math.max(0, now - last));
      last = now;
      let dirty = api.aiming !== wasAiming;
      recoil = Math.max(0, recoil - (WEAPONS[selected]?.recovery ?? 0) * dt);
      for (const [i, state] of states.entries()) {
        if (state.update(now)) {
          if (selected === i && !vehicles.driving) audio.play('magazine-inserted');
          dirty = true;
        }
      }
      if (deadAt !== null && now - deadAt >= DEATH_DELAY) {
        vehicles.respawn(hospital);
        player.setInputEnabled(true);
        health = HEALTH;
        armor = ARMOR;
        deadAt = null;
        revivedAt = now;
        host.emit('combat:player-respawned', { id: hospital.id, position: hospital.position });
        dirty = true;
      }
      const observer = vehicles.target;
      dirty = melee.tick(now, dt, !vehicles.driving && deadAt === null && !spectator?.() &&
        (input.locked || gamepadActive()), selected >= 0, selected < 0 && input.takeFire(), input.aiming, api.reloading) || dirty;
      dirty = pedestrians.tick(now, dt, inView) || dirty;
      collect(observer);
      dirty = fire.tick(dt) || dirty;
      if (gore && gore.stats().particles > 0) { gore.update(Math.min(dt, 0.1)); dirty = true; }
      return view.tick(now) || dirty;
    },
    render(dt) {
      const aiming = api.aiming;
      const weapon = states[selected], profile = WEAPONS[selected];
      if (aiming) drawn = true;
      camera.updateMatrixWorld();
      camera.getWorldDirection(direction);
      aim.copy(camera.position).addScaledVector(direction, 20);
      const visible = drawn && selected >= 0 && !vehicles.driving && deadAt === null;
      player.setWeapon(visible ? poseWeapons[selected] : null);
      // the weapon-pose layer places the weapon (hand, holster or the draw between); the old grip-to-aim placement is the fallback
      const held = player.weapon, posed = held?.active ? poseWeapons.indexOf(held.wp.weapon) : -1;
      if (visible) {
        player.handPosition(grip);
        if (aiming) eye.copy(aim);
        else eye.copy(grip).add(direction.set(Math.sin(player.viewYaw), -0.46, Math.cos(player.viewYaw)));
      }
      if (posed >= 0) {
        view.placeTransform(posed, held.world.position, held.world.quaternion,
          held.world.state !== 'none' && !vehicles.driving && !player.riding && deadAt === null);
      } else view.place(Math.max(0, selected), grip, eye, visible);
      const pressed = selected >= 0 && input.takeFire();
      if (!input.firing) releaseTrigger = false;
      const ready = player.weaponReady;
      if (pressed && !ready) heldPress = now;
      const press = pressed || ready && now - heldPress < 1;
      if (ready) heldPress = -Infinity;
      if (aiming && ready && !releaseTrigger && (input.firing || press)) {
        const fired = weapon.fire(now, press);
        if (fired === 'shot') {
          fireShot(profile);
          player.weapon?.fire();
        }
        if (fired === 'empty') audio.play('dry-fire');
      }
      if (fire.thermalActive || fxRunning) {
        fx.update(dt, now);
        fxRunning = fx.stats().particles.live > 0 || fire.thermalActive;
      }
      audio.update(performance.now() / 1000, vehicles.current, camera, rain());
      const state = visible ? weapon.snapshot() : null;
      const supplyLabel = selected < 0 && !vehicles.driving ? 'Stamina' : 'Ammo';
      if (hud.ammo.previousElementSibling.textContent !== supplyLabel) hud.ammo.previousElementSibling.textContent = supplyLabel;
      setHudText(hud.health, Math.ceil(health));
      setHudText(hud.armor, Math.ceil(armor));
      setHudText(hud.weapon, visible ? profile.name : selected < 0 && !vehicles.driving ? 'Fists' : 'Holstered');
      setHudText(hud.ammo, visible ? state.reloadAt !== null ? 'Reloading…' : `${state.rounds} / ${state.reserve} · ${state.mode}` :
        selected < 0 && !vehicles.driving ? melee.hud : '—');
      setHudHidden(hud.crosshair, !aiming);
      hud.crosshair.classList.toggle('hit', now < hitUntil);
      hud.fade.classList.toggle('dead', deadAt !== null);
      setHudText(hud.fade, deadAt !== null ? 'Hospital transport' : '');
      setHudHidden(hud['ammo-notice'], now >= aidUntil);
      wasAiming = aiming;
    },
    aimAt(point) {
      const [x, y, z] = point;
      const offset = new THREE.Vector3(x, y, z).sub(player.visual);
      const distance = Math.hypot(offset.x, offset.z);
      const yaw = Math.atan2(offset.x, offset.z) + Math.asin(Math.min(0.99, AIM_SHOULDER / distance));
      const pitch = Math.atan2(AIM_HEIGHT - offset.y, Math.sqrt(Math.max(0.04, distance ** 2 - AIM_SHOULDER ** 2)));
      player.setView(yaw, pitch);
      wake();
    },
    audioStats: audio.stats,
    // S1 smoke: one layered gunshot ({ sound, position }) and the master peak since the last read.
    gunshot: options => audio.gunshot(options),
    resetAudioPeak: () => audio.resetPeak(),
    instrumentAudio(wrap) {
      const original = audio.update;
      audio.update = wrap(original);
      return () => { audio.update = original; };
    },
    stats() {
      return {
        selected: api.selectedWeapon, drawn, aiming: api.aiming, shots, lastShot,
        weaponPose: player.weapon && { ready: player.weaponReady, state: player.weapon.world.state, ...player.weapon.out.stats,
          palmGap: [...player.weapon.out.stats.palmGap], magazine: player.weapon.world.magazineState },
        readyToFire: states[selected]?.ready(clock()) ?? false, melee: melee.stats(),
        weapons: states.map((state, i) => ({ id: WEAPONS[i].id, ...state.snapshot() })),
        health, armor, dead: api.dead, deaths, hospital: hospital?.id ?? null, collected, quality,
        pedestrians: pedestrians.stats(now), vehicles: fire.stats(), audio: audio.stats(),
        gore: gore?.stats() ?? null, effects: fx.stats(),
      };
    },
    dispose,
  };
  if (test) test.combat = {
    hitPlayer,
    clock,
    reset({ resetEffects = true } = {}) {
      health = HEALTH;
      armor = ARMOR;
      if (!resetEffects) return;
      hitUntil = 0;
      gore?.clear();
      gore?.update(0.001);
    },
  };
  return api;
}
