import * as THREE from 'three';
import { createVehicleSystem } from '../../vendor/extensions/vehicle/index.js';
import { ASTER_DYNAMICS, createVehicleDynamicsSystem } from '../../vendor/extensions/vehicle-dynamics/index.js';
import { createVehicleFuelPort } from '../../vendor/extensions/vehicle/fuel-port.js';
import seats from '../../vendor/vehicles/aster_sedan.seats.json' with { type: 'json' };
import { COLLISION, FIXED_STEP } from '../physics.js';
import { centeredBox, nearestHit, traceBox } from '../combat/resolve.js';
import { vehicleDamageEvents } from '../combat/vehicle-damage.js';
import { CARJACK_SPEED, createCarjack } from '../../systems/traffic/carjack.js';
import { parkedCars, vehicleLOD } from './parking.js';
import { createVehicleInteraction } from './interaction.js';
import { loadAsterModels } from './visuals.js';
import { createDrivingCheckpoint } from './checkpoint.js';

const SOLIDS = COLLISION.city | COLLISION.vehicle;
const ALL = SOLIDS | COLLISION.player | COLLISION.pedestrian;
const AsterBody = centeredBox(ASTER_DYNAMICS.chassisOffsetM, ASTER_DYNAMICS.chassisSizeM);
const AsterCabin = centeredBox([0, 1.26, 0.05], [1.50, 0.40, 2.1]);
const RADIUS = 0.34;
const PARKED = { throttle: 0, brake: 1, steer: 0, gear: 1, handbrake: true };
const FRONT_DOORS = ['door_fl', 'door_fr'];
const position = new THREE.Vector3();
const forward = new THREE.Vector3();
const rotation = new THREE.Quaternion();
const heading = quaternion => {
  forward.set(0, 0, 1).applyQuaternion(rotation.fromArray(quaternion));
  return Math.atan2(forward.x, forward.z);
};

function isMoving(state) {
  return Math.hypot(state.linear[0], state.linear[2]) > 0.08 ||
    Math.abs(state.linear[1]) > 0.16 || Math.hypot(...state.angular) > 0.09;
}

export async function createCityVehicles({ city, scene, physics, player, input, stepWorld, emit, message, signal }) {
  const models = await loadAsterModels(new URL('vehicle-assets/', document.baseURI));
  if (signal.aborted) {
    models.dispose();
    throw signal.reason;
  }
  const cars = parkedCars(city);
  const curbLanes = new Set(cars.map(car => car.lane));
  const lookup = new Map(cars.map(car => [car.id, car]));
  const events = [];
  let rays = 0;
  let activeImpacts = 0;
  let lastImpactAt = -Infinity;
  let priorityUntil = 0;
  const core = createVehicleSystem({ emit(name, detail) {
    if (name === 'vehicle:part' && lookup.has(detail.id)) lookup.get(detail.id).dirty = true;
    if (name === 'vehicle:stopped' && interaction.id === detail.id) interaction.stopped(detail.reason);
    if (name !== 'vehicle:part') emit(name, detail);
  } });
  const dynamics = createVehicleDynamicsSystem({
    vehicle: core, physics: { ...physics, raycast(...args) { rays++; return physics.raycast(...args); } },
    stepPhysics: stepWorld,
    isPedestrian: handle => handle.userData.player === true || Boolean(handle.userData.pedestrianId),
    emit: vehicleEvent,
  });

  function vehicleEvent(name, detail) {
    if (['vehicle:impact', 'vehicle:engine-fire', 'vehicle:destroyed', 'vehicle:pedestrian-hit'].includes(name)) {
      events.push({ type: name, id: detail.id, speed: detail.speed, surface: detail.surface });
      if (events.length > 32) events.shift();
    }
    if (name === 'vehicle:pedestrian-hit' && detail.other?.userData.player && detail.id !== interaction.protectedId) {
      player.hitByCar(detail.impulse);
      emit('player:knock-down', detail);
      message('Hit by a car.');
    }
    if (interaction.id === detail.id) {
      const now = performance.now();
      if (name === 'vehicle:impact') {
        activeImpacts++;
        if (now >= priorityUntil && now - lastImpactAt > 450) {
          lastImpactAt = now;
          message(`Impact · ${Math.round(detail.speed * 3.6)} km/h`);
        }
      } else if (name === 'vehicle:engine-fire' || name === 'vehicle:destroyed') {
        priorityUntil = now + 3800;
        message(name === 'vehicle:destroyed' ? 'Vehicle destroyed.' : 'Engine fire!');
      }
    }
    emit(name, detail);
  }

  function exitTarget(id, anchor) {
    const [x, y, z] = anchor.exit;
    const ignore = dynamics.body(id);
    const mask = COLLISION.city;
    const floor = physics.raycast([x, y + 0.65, z], [x, y - 0.8, z], { mask });
    if (!floor || floor.normal[1] < 0.65) return null;
    const ex = x - anchor.entry[0], ez = z - anchor.entry[2], length = Math.hypot(ex, ez);
    const dx = ex / length, dz = ez / length;
    const ground = floor.point[1];
    for (const offset of [-RADIUS, 0, RADIUS]) {
      const shiftX = -dz * offset, shiftZ = dx * offset;
      const endX = x + shiftX, endZ = z + shiftZ;
      for (const height of [0.2, 0.87, 1.53]) {
        const py = ground + height;
        if (physics.raycast([anchor.entry[0] + shiftX, py, anchor.entry[2] + shiftZ],
          [endX + dx * RADIUS, py, endZ + dz * RADIUS], { mask: SOLIDS, ignore, skipBackfaces: false })) return null;
      }
      if (physics.raycast([endX, ground + 0.06, endZ], [endX, ground + 1.81, endZ],
        { mask: SOLIDS, ignore, skipBackfaces: false })) return null;
    }
    return { position: floor.point, facing: [dx, 0, dz] };
  }

  function syncMasks() {
    for (const { id } of cars) {
      const body = dynamics.body(id)?.body;
      if (body) body.collisionFilterMask = id === interaction.protectedId ? ALL & ~COLLISION.player : ALL;
    }
  }

  const interaction = createVehicleInteraction({
    core, dynamics, exitTarget, message, emit,
    clearEntry(entry, from) {
      const start = [from[0], from[1] + 0.65, from[2]];
      const end = [entry.entry[0], entry.entry[1] + 0.65, entry.entry[2]];
      return !physics.raycast(start, end, { mask: SOLIDS, skipBackfaces: false });
    },
    placePlayer(seated, point, yaw, exit) {
      player.setSeated(seated);
      if (exit) {
        // Face along the chassis so the on-foot camera starts on the same side as the player.
        yaw = heading(dynamics.state(exit.id).quaternion) + (exit.door === 'door_fr' ? Math.PI : 0);
      }
      player.teleport({ position: point, yaw });
      input.setDriving(seated);
      syncMasks();
    },
  });

  function addCar(car, tier = 'minimal', motion) {
    core.add(car.id, { position: car.position, heading: car.yaw });
    core.setControls(car.id, PARKED);
    car.state = dynamics.add(car.id, { tier, motion, seats, group: COLLISION.vehicle, mask: ALL,
      terrainMask: COLLISION.city, exitMask: SOLIDS });
    car.visuals = {};
  }
  for (const [i, car] of cars.entries()) {
    addCar(car);
    if (i > 0 && i % 3 === 1) for (const door of FRONT_DOORS) core.setLocked(car.id, door, true);
  }

  function forget(car) {
    dynamics.remove(car.id);
    core.remove(car.id);
    for (const model of Object.values(car.visuals)) model.dispose();
    lookup.delete(car.id);
    cars.splice(cars.indexOf(car), 1);
    emit('vehicle:removed', { id: car.id });
  }

  let ambientEntry = () => null;
  function nearby(from) {
    let best = interaction.nearby(from);
    if (best && (lookup.get(best.vehicleId)?.ambient || core.state(best.vehicleId).parts.door_fl.locked)) best = null;
    for (const car of cars) {
      const state = car.state;
      if (Math.hypot(state.position[0] - from[0], state.position[2] - from[2]) > 5) continue;
      if (state.destroyed || state.engineFire || Math.hypot(state.linear[0], state.linear[2]) > CARJACK_SPEED) continue;
      const occupied = car.ambient && car.driver;
      const parts = core.state(car.id).parts;
      for (const seat of occupied ? ['driver'] : ['driver', 'front-passenger']) {
        const anchor = dynamics.seatPose(car.id, seat);
        const locked = parts[anchor.door].locked;
        if (!occupied && !locked) continue;
        const distance = Math.hypot(...anchor.entry.map((value, i) => value - from[i]));
        if (distance > 2.45 || distance >= (best?.distance ?? Infinity)) continue;
        if (physics.raycast([from[0], from[1] + 0.66, from[2]],
          [anchor.entry[0], anchor.entry[1] + 0.66, anchor.entry[2]],
          { mask: SOLIDS, ignore: dynamics.body(car.id), skipBackfaces: false })) continue;
        best = { vehicleId: car.id, seat, distance, occupied, locked, ...anchor };
      }
    }
    return best;
  }

  let selectedEntry;
  const carjack = createCarjack({
    unlock({ id, door }) {
      for (const part of FRONT_DOORS) core.setLocked(id, part, false);
      emit('vehicle:break-in', { id, door, position: dynamics.state(id).position });
    },
    opened({ id, door }) { core.setPart(id, door, 1); },
    eject({ id }) {
      const car = lookup.get(id);
      const driver = dynamics.seatPose(id, 'driver');
      const passenger = car.traffic.passenger ? dynamics.seatPose(id, 'front-passenger').exit : null;
      car.ambient = false;
      car.driver = false;
      emit('vehicle:carjacked', { id, position: car.state.position, exit: driver.exit, passenger,
        police: car.traffic.role === 'police', fight: car.traffic.paint < 0.26 });
    },
    takeSeat({ id }) {
      const anchor = dynamics.seatPose(id, selectedEntry.seat);
      return interaction.toggle(player.getPose().position, { ...selectedEntry, ...anchor });
    },
    cancel({ id, door }) {
      if (lookup.has(id)) core.setPart(id, door, 0);
      message('Entry interrupted.');
    },
  });

  function attachTraffic(actor, tier, paint) {
    const existing = lookup.get(actor.id);
    if (existing) {
      if (!existing.ambient) return false;
      if (existing.state.tier !== tier) {
        dynamics.setTier(existing.id, tier);
        existing.state = dynamics.state(existing.id);
      }
      return true;
    }
    const { x, z, yaw } = actor.pose;
    const car = { id: actor.id, paint, position: [x, 0, z], yaw, ambient: true, driver: true, traffic: actor };
    lookup.set(car.id, car);
    cars.push(car);
    addCar(car, tier, { position: car.position, quaternion: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
      linear: [Math.sin(yaw) * actor.speed, 0, Math.cos(yaw) * actor.speed] });
    core.start(car.id);
    return true;
  }

  function abandonTraffic(actor) {
    const car = lookup.get(actor.id);
    if (!car?.ambient) return;
    car.ambient = false;
    car.driver = false;
    core.setControls(car.id, PARKED);
    core.stop(car.id);
    emit('vehicle:abandoned', { id: car.id, position: car.state.position, exit: dynamics.seatPose(car.id, 'driver').exit,
      passenger: actor.passenger ? dynamics.seatPose(car.id, 'front-passenger').exit : null, police: actor.role === 'police' });
  }

  function refresh() {
    for (const car of cars) {
      if (car.state.tier === 'minimal' && !car.dirty) continue;
      const old = car.state;
      car.state = dynamics.state(car.id);
      car.dirty ||= old.position.some((value, i) => value !== car.state.position[i]) ||
        old.quaternion.some((value, i) => value !== car.state.quaternion[i]) || car.id === interaction.id;
    }
  }

  function damage(id, hit, amount, destroy = false) {
    const car = lookup.get(id);
    if (!car || car.state.destroyed) return false;
    if (hit.kind === 'vehicle' && hit.surface !== 'glass' && hit.localPoint[1] < 0.65) {
      const wheel = dynamics.wheelAt?.(id, hit.point, 0.38);
      if (wheel && dynamics.damageTire) {
        dynamics.damageTire(id, wheel, { point: hit.point, cause: 'shot' });
        car.state = dynamics.state(id);
        car.dirty = true;
        return true;
      }
    }
    // P1 exposes staged restore as its public damage-state write boundary.
    // Do not publish restore notifications for a shot, or reset the combat scene.
    const snapshot = dynamics.capture();
    const saved = snapshot.vehicles.find(vehicle => vehicle.id === id);
    const changes = vehicleDamageEvents(saved, hit, amount, destroy);
    dynamics.prepareRestore(snapshot).commit();
    if (!saved.damage.health) core.stop(id, 'destroyed');
    syncMasks();
    car.dirty = true;
    refresh();
    for (const [name, detail] of changes) vehicleEvent(name, detail);
    return true;
  }

  const checkpoint = createDrivingCheckpoint({
    seed: city.seed, core, dynamics, player, interaction, cars,
    provision(car) {
      const existing = lookup.get(car.id);
      if (existing && !existing.ambient) return null;
      if (existing) {
        existing.ambient = false;
        const driver = existing.driver;
        existing.driver = false;
        return () => { existing.ambient = true; existing.driver = driver; };
      }
      lookup.set(car.id, car);
      cars.push(car);
      addCar(car);
      return () => forget(car);
    },
    restored() {
      carjack.abort();
      input.setDriving(Boolean(interaction.id));
      syncMasks();
      for (const car of cars) {
        if (!car.ambient && car.traffic) {
          emit('vehicle:traffic-restored', { id: car.id });
          car.traffic = null;
        }
        car.state = dynamics.state(car.id);
        car.dirty = true;
      }
    },
  });

  return {
    toggle() {
      if (carjack.state) return false;
      const from = player.getPose().position;
      if (!interaction.id) {
        const first = nearby(from);
        const rail = ambientEntry(from, first?.distance ?? 2.45);
        if (rail && attachTraffic(rail.actor, 'low', rail.paint)) rail.actor.physics = 'low';
        const entry = rail ? nearby(from) : first;
        if (!entry) return false;
        if (entry.occupied || entry.locked) {
          selectedEntry = entry;
          if (carjack.begin({ id: entry.vehicleId, door: entry.door, occupied: entry.occupied, locked: entry.locked,
            speed: lookup.get(entry.vehicleId).state.speed })) {
            core.setControls(entry.vehicleId, PARKED);
            message(entry.locked ? 'Breaking the window…' : 'Pulling the driver out…');
            emit('vehicle:entry-started', { ...carjack.state, position: entry.position });
            return true;
          }
          return false;
        }
        const changed = interaction.toggle(from, entry);
        if (changed) refresh();
        return changed;
      }
      const changed = interaction.toggle(from);
      if (changed) refresh();
      return changed;
    },
    get active() { return interaction.active || carjack.state !== null || cars.some(car => !car.ambient && isMoving(car.state)); },
    get driving() { return interaction.id !== null; },
    get current() { return lookup.get(interaction.id)?.state; },
    get impacts() { return activeImpacts; },
    get target() {
      const current = lookup.get(interaction.id)?.state;
      return current ? position.fromArray(current.position) : player.visual;
    },
    get heading() { return heading(lookup.get(interaction.id).state.quaternion); },
    get combatCars() { return cars.map(car => car.state); },
    get obstacles() { return cars.filter(car => !car.ambient).map(car => car.state); },
    get curbLanes() { return curbLanes; },
    trafficIdAvailable: id => !lookup.has(id),
    get carjack() { return carjack.state; },
    setAmbientEntry(find) { ambientEntry = find; },
    makeAmbientModel: (tier, paint) => models.create(tier, paint),
    attachTraffic,
    abandonTraffic,
    detachTraffic(actor) {
      const car = lookup.get(actor.id);
      if (car?.ambient && carjack.state?.id === car.id) return false;
      if (car?.ambient) forget(car);
      return true;
    },
    holdTraffic(actor) { return carjack.state?.id === actor.id; },
    trafficPose(actor) {
      const car = lookup.get(actor.id);
      if (!car) return null;
      const [x, y, z] = car.state.position;
      return { x, y, z, yaw: heading(car.state.quaternion), speed: car.state.speed };
    },
    trafficState: id => lookup.get(id)?.state,
    trafficCore: id => lookup.has(id) ? core.state(id) : null,
    controlTraffic(actor, controls) {
      if (lookup.get(actor.id)?.ambient && carjack.state?.id !== actor.id) core.setControls(actor.id, controls);
    },
    fuelPort: id => createVehicleFuelPort(core, id),
    trace(from, to) {
      let hit = null;
      for (const car of cars) {
        const origin = new THREE.Vector3().fromArray(car.state.position);
        const orientation = new THREE.Quaternion().fromArray(car.state.quaternion);
        const body = traceBox(from, to, origin, orientation, AsterBody);
        const cabin = traceBox(from, to, origin, orientation, AsterCabin);
        const target = nearestHit(body, cabin);
        if (target) hit = nearestHit(hit, { ...target, kind: 'vehicle', id: car.id, surface: target === cabin ? 'glass' : 'metal' });
      }
      return hit;
    },
    damage,
    wreck(id, point) { return damage(id, { point, localPoint: [0, 1, 2], normal: [0, 1, 0] }, 1, true); },
    impulse(id, impulse, point) {
      const car = lookup.get(id);
      if (!car) return;
      if (!dynamics.body(id)) dynamics.setTier(id, 'low');
      physics.applyImpulse(dynamics.body(id), impulse, point);
      car.state = dynamics.state(id);
      car.dirty = true;
    },
    respawn(spawn) {
      carjack.abort();
      interaction.release();
      input.setDriving(false);
      player.setSeated(false);
      player.teleport(spawn);
      syncMasks();
    },
    hud() {
      if (!interaction.id) {
        const from = player.getPose().position;
        const entry = nearby(from);
        return { nearby: !carjack.state && (entry ? entry.occupied ? 'carjack' : entry.locked ? 'break in' : 'enter'
          : ambientEntry(from, 2.45) ? 'carjack' : null) };
      }
      return { current: lookup.get(interaction.id).state, core: core.state(interaction.id) };
    },
    step() {
      const protectedId = interaction.protectedId;
      interaction.step(FIXED_STEP);
      const action = carjack.state;
      if (action) {
        const car = lookup.get(action.id);
        const state = car && dynamics.state(car.id);
        const entry = state && dynamics.seatPose(car.id, selectedEntry.seat).entry;
        const from = player.getPose().position;
        carjack.tick(FIXED_STEP, { speed: state ? Math.hypot(state.linear[0], state.linear[2]) : Infinity,
          valid: Boolean(state && !state.destroyed && !state.engineFire &&
            Math.hypot(...entry.map((value, i) => value - from[i])) <= 3.1) });
      }
      if (interaction.protectedId !== protectedId) syncMasks();
      interaction.controls(input.drivingControls());
      dynamics.step(FIXED_STEP);
    },
    refresh,
    updateLOD(observer, quality) {
      for (const car of cars) {
        if (car.ambient) continue;
        const [x, , z] = car.state.position;
        const next = vehicleLOD({ distance: Math.hypot(x - observer.x, z - observer.z), quality,
          occupied: interaction.id === car.id, moving: isMoving(car.state), currentTier: car.state.tier });
        if (next.tier !== car.state.tier) {
          if (next.tier === 'minimal') {
            const body = dynamics.body(car.id).body;
            body.velocity.setZero();
            body.angularVelocity.setZero();
          }
          dynamics.setTier(car.id, next.tier);
          car.state = dynamics.state(car.id);
          car.dirty = true;
          syncMasks();
        }
        if (next.mesh !== car.mesh) {
          car.visuals[car.mesh]?.root.removeFromParent();
          car.mesh = next.mesh;
          if (car.mesh) {
            car.visuals[car.mesh] ??= models.create(car.mesh, car.paint);
            scene.add(car.visuals[car.mesh].root);
            car.dirty = true;
          }
        }
      }
    },
    render() {
      for (const car of cars) {
        if (!car.mesh || !car.dirty) continue;
        car.visuals[car.mesh].update(car.state, core.state(car.id));
        car.dirty = false;
      }
    },
    quickSave() {
      checkpoint.save();
      message('Checkpoint saved.');
    },
    quickLoad() {
      const loaded = checkpoint.load();
      if (loaded) emit('city:quick-load');
      message(loaded ? 'Checkpoint loaded.' : 'No checkpoint saved for this city.');
    },
    debug() {
      return {
        currentId: interaction.id, protectedId: interaction.protectedId, rays, activeImpacts,
        events: [...events],
        cars: cars.map(car => ({ ...car.state, mesh: car.mesh ?? null, paint: car.paint, core: core.state(car.id) })),
      };
    },
    dispose() {
      checkpoint.dispose();
      dynamics.dispose();
      core.dispose();
      for (const car of cars) for (const model of Object.values(car.visuals)) model.dispose();
      models.dispose();
    },
  };
}
