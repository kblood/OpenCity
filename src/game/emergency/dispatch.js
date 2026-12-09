import { COLLISION } from '../physics.js';
import { ENGINE_FIRE_FUSE } from '../vehicles/damage.js';
import { vehicleModel } from '../vehicles/catalog.js';
import { createResponseVisuals } from './visuals.js';
import { RESPONSE_CAP, SERVICES, flatDistance, pointOf } from './config.js';

const PATIENT_WINDOW = 44;
const MAX_WAITING = 12;

export function createEmergencyDispatch({ scene, host, scheduler, traffic, vehicles, combat, physics, wanted }) {
  const pending = new Map(), active = new Map();
  const done = [];
  const patients = combat.pedestrians.emergency;
  const visuals = createResponseVisuals(scene);
  let quality = 'MEDIUM', time = 0, enabled = true, nextSiren = 0, latestSiren, spraying = false;

  function target(call) {
    if (call.role === 'ambulance') return patients.position(call.id, call.generation);
    const point = combat.firePoint(call.id);
    return point && pointOf(point);
  }

  function stopSiren(id) {
    if (latestSiren !== id) return;
    host.emit('emergency:siren-stop', { id });
    latestSiren = null;
  }

  function finish(call, result) {
    pending.delete(call.id);
    if (call.role === 'ambulance') patients.release(call.id, call.generation, false);
    if (call.unit) {
      stopSiren(call.unit);
      active.delete(call.unit);
      traffic.remove(call.unit, 'emergency-ended');
    }
    call.crew?.dispose();
    const detail = { id: call.id, role: call.role, unit: call.unit, result };
    done.push(detail);
    if (done.length > 12) done.shift();
    host.emit('emergency:finished', detail);
  }

  function enqueue(call) {
    if (!enabled || pending.size >= MAX_WAITING || pending.has(call.id)) return;
    if (call.role === 'ambulance') {
      call.generation = patients.hold(call.id);
      if (call.generation == null) return;
    }
    call.phase = 'waiting';
    call.until = time + PATIENT_WINDOW;
    call.next = time;
    pending.set(call.id, call);
    scheduler.invalidate('emergency');
  }

  function depart(call, car, now) {
    if (car.response?.door) vehicles.setTrafficPart(car.id, car.response.door, 0);
    traffic.releaseResponse(car.id);
    stopSiren(car.id);
    call.crew?.dispose();
    call.crew = null;
    car.passenger = true;
    call.phase = 'leaving';
    call.leaveAt = now + 7;
  }

  function walk(call, goal, dt, now) {
    const { position } = call;
    call.previous = { ...position };
    call.movedAt = now;
    const distance = flatDistance(position, goal);
    if (distance > .025) {
      call.yaw = Math.atan2(goal.x - position.x, goal.z - position.z);
      const step = Math.min(distance, dt * 3.2);
      position.x += Math.sin(call.yaw) * step;
      position.z += Math.cos(call.yaw) * step;
      const floor = physics.raycast([position.x, position.y + 0.65, position.z],
        [position.x, position.y - 0.65, position.z], { mask: COLLISION.city });
      if (floor?.normal[1] > .65) position.y = floor.point[1];
    }
    call.crew.pose(position, call.yaw, Math.sin(now * 12));
  }

  function updateUnit(call, car, point, now, dt) {
    if (call.phase === 'leaving') {
      if (now >= call.leaveAt) finish(call, call.result ?? 'cleared');
      return;
    }
    if (!point && call.phase !== 'returning') {
      if (!call.crew) return depart(call, car, now);
      call.phase = 'returning';
    }
    if (call.phase === 'driving') {
      if (flatDistance(car.pose, point) > (call.role === 'fire' ? 18 : 15)) return;
      const reached = car.edge === car.response.edge && car.s >= car.response.s - 4.5;
      if (!reached && (Math.abs(car.speed) > .65 || now - call.dispatchedAt < 5)) return;
      traffic.halt(car.id, 12);
      if (Math.abs(car.speed) > .85) return;
      const sign = Math.sign((point.x - car.pose.x) * Math.cos(car.pose.yaw) - (point.z - car.pose.z) * Math.sin(car.pose.yaw)) || 1;
      const model = vehicleModel(SERVICES[call.role].modelId);
      const seat = sign < 0 ? model.driver : model.passenger;
      const [x, y, z] = seat.exit;
      call.door = { x: car.pose.x + x * Math.cos(car.pose.yaw) + z * Math.sin(car.pose.yaw),
        y: (car.pose.y ?? 0) + y, z: car.pose.z - x * Math.sin(car.pose.yaw) + z * Math.cos(car.pose.yaw) };
      call.position = { ...call.door };
      call.yaw = car.pose.yaw;
      call.crew = visuals.crew(call.role);
      call.phase = 'walking';
      car.response.crewOut = seat.id;
      car.response.door = seat.door;
      vehicles.setTrafficPart(car.id, seat.door, 1);
      host.emit('emergency:arrived', { id: call.id, unit: car.id, role: call.role, position: car.pose });
    }
    if (call.phase === 'walking') {
      walk(call, point, dt, now);
      if (flatDistance(call.position, point) > (call.role === 'fire' ? 5.2 : .95)) return;
      call.phase = 'working';
      call.workedAt = now;
    }
    if (call.phase === 'working') {
      const action = call.role === 'fire' ? 'water' : 'treat';
      call.yaw = Math.atan2(point.x - call.position.x, point.z - call.position.z);
      call.crew.pose(call.position, call.yaw, 0, action);
      if (now - call.workedAt < 1.65) return;
      const success = call.role === 'fire' ? combat.extinguish(call.id) : patients.release(call.id, call.generation, true);
      if (success) {
        call.result = call.role === 'fire' ? 'extinguished' : 'revived';
        host.emit('emergency:treated', { id: call.id, unit: car.id, role: call.role, result: call.result });
      }
      call.phase = 'returning';
    }
    if (call.phase === 'returning') {
      walk(call, call.door, dt, now);
      if (flatDistance(call.position, call.door) <= .18) depart(call, car, now);
    }
  }

  const unregister = scheduler.register('emergency', {
    rate: context => context.active && pending.size ? 14 : 0,
    update(dt, now, { observer }) {
      time = now;
      if (spraying) {
        visuals.clearWater();
        spraying = false;
      }
      let siren;
      for (const call of pending.values()) {
        const point = target(call);
        const car = call.unit && traffic.get(call.unit);
        if (now > call.until && !call.result || call.unit && !car || car?.abandoning) {
          finish(call, call.result ?? 'unavailable');
          continue;
        }
        if (car) {
          updateUnit(call, car, point, now, Math.min(.25, dt));
          if (car.response?.siren && flatDistance(car.pose, observer) < 70 &&
              (!siren || flatDistance(car.pose, observer) < flatDistance(siren.pose, observer))) siren = car;
          continue;
        }
        if (!point) { finish(call, 'cleared'); continue; }
        if (call.next > now || active.size >= RESPONSE_CAP[quality] || flatDistance(point, observer) > 115) continue;
        if (wanted.stars >= 2 && flatDistance(point, observer) < 32) continue;
        call.next = now + 1.2;
        const unit = traffic.dispatchResponse(point, call.role);
        if (!unit) continue;
        unit.passenger = true;
        call.unit = unit.id;
        call.phase = 'driving';
        call.dispatchedAt = now;
        active.set(unit.id, call);
        host.emit('emergency:dispatched', { id: call.id, unit: unit.id, role: call.role, position: unit.pose });
      }
      if (siren && (now >= nextSiren || latestSiren !== siren.id)) {
        latestSiren = siren.id;
        nextSiren = now + .45;
        host.emit('emergency:siren', { id: siren.id, pose: siren.pose, role: siren.role });
      }
    },
  });
  function clear() {
    for (const call of pending.values()) finish(call, 'reset');
    visuals.clearWater();
    done.length = 0;
  }
  const off = [
    host.on('combat:pedestrian-hit', ({ id, damage, health, reaction, police }) => {
      if (!police && damage > 0 && (reaction === 'downed' || health <= 64)) enqueue({ id, role: 'ambulance' });
    }),
    host.on('combat:pedestrian-downed', ({ id }) => enqueue({ id, role: 'ambulance' })),
    host.on('combat:engine-fire', ({ id, dispatch }) => {
      if (dispatch) enqueue({ id, role: 'fire' });
    }),
    host.on('city:quick-load', () => {
      clear();
      for (const [id, { fuse }] of combat.fireFuses()) if (fuse > ENGINE_FIRE_FUSE) enqueue({ id, role: 'fire' });
    }),
  ];
  return {
    syncTime(now, ambient) { time = now; enabled = ambient; },
    visibleActivity(observer, range, inView) {
      for (const call of active.values()) {
        if (!call.crew || flatDistance(call.position, observer) > range) continue;
        if (inView(call.position, 1.5)) return true;
        const point = call.phase === 'working' && call.role === 'fire' && target(call);
        if (point && inView(point, 1.5)) return true;
      }
      return false;
    },
    render(now, running, legacyRender) {
      if (spraying) {
        visuals.clearWater();
        spraying = false;
      }
      if (!running) return;
      for (const call of active.values()) {
        if (!call.crew) continue;
        const { position, previous, movedAt, yaw } = call;
        if (call.phase === 'working') {
          const action = call.role === 'fire' ? 'water' : 'treat';
          call.crew.pose(position, yaw, legacyRender ? 0 : Math.sin(now * 8), action);
          const point = action === 'water' && target(call);
          if (point) {
            visuals.spray({ ...position, y: position.y + 1.15 }, point, now, quality, active.size);
            spraying = true;
          }
        } else if (previous && !legacyRender) {
          const t = Math.max(0, Math.min(1, (now - movedAt) * 14));
          const at = { x: previous.x + (position.x - previous.x) * t,
            y: previous.y + (position.y - previous.y) * t, z: previous.z + (position.z - previous.z) * t };
          call.crew.pose(at, yaw, Math.sin(now * 12));
        }
      }
    },
    clear,
    setQuality(tier) {
      quality = tier;
      while (active.size > RESPONSE_CAP[quality]) finish([...active.values()].at(-1), 'tier-changed');
    },
    snapshot() {
      return { cap: RESPONSE_CAP[quality], active: active.size, done: [...done],
        calls: [...pending.values()].map(({ id, role, phase, unit, position, result }) => ({ id, role, phase, unit, position, result })) };
    },
    dispose() {
      for (const unsubscribe of off) unsubscribe();
      unregister();
      clear();
      visuals.dispose();
    },
  };
}
