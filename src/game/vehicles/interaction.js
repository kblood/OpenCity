const PLAYER = 'player';
const PARKED = { throttle: 0, brake: 1, steer: 0, gear: 1, handbrake: true };
const START_FAILURE = {
  'fuel-empty': 'The tank is empty.', 'battery-flat': 'The battery is flat.',
  'wrong-fuel': 'The tank contains the wrong fuel.', 'starter-power': 'The starter has insufficient power.',
  'power-loss': 'The engine lost electrical power.',
};
const DOOR_TIME = 0.64;
const EXIT_TIME = 0.65;

export function drivingControls(input, speed, waiting) {
  if (waiting) return PARKED;
  const reverse = input.reverse && !input.forward;
  const changeDirection = reverse ? speed > 0.35 : input.forward && speed < -0.35;
  const braking = input.brake || changeDirection;
  return {
    throttle: braking ? 0 : reverse ? 0.6 : Number(input.forward),
    brake: Number(braking), steer: input.steer, gear: reverse && !changeDirection ? -1 : 1,
    handbrake: input.handbrake,
  };
}

export function createVehicleInteraction({ core, dynamics, clearEntry, exitTarget, placePlayer, message, emit = () => {} }) {
  let occupied = null;
  let doors = [];
  let protection = null;

  function nearby(position) {
    const entry = dynamics.nearestEntry(position, { maxDistance: 2.45 });
    return entry && clearEntry(entry, position) ? entry : null;
  }

  function toggle(position, selected = null) {
    if (occupied) {
      const { id } = occupied;
      const car = dynamics.state(id);
      if (Math.hypot(...car.linear) > 0.5 || Math.hypot(...car.angular) > 0.6 ||
          1 - 2 * (car.quaternion[0] ** 2 + car.quaternion[2] ** 2) < 0.75) {
        message('Stop on level ground to exit.');
        return false;
      }
      const driver = dynamics.seatPose(id, 'driver');
      const passenger = dynamics.seatPose(id, 'front-passenger');
      const defaultExit = exitTarget(id, driver) && dynamics.exit(id, PLAYER);
      let target = defaultExit?.ok ? defaultExit : null;
      let door = driver.door;
      if (!target) {
        const alternate = exitTarget(id, passenger);
        if (alternate && core.setPart(id, passenger.door, 1)) {
          dynamics.releaseOccupant(id, PLAYER);
          target = alternate;
          door = passenger.door;
        }
      }
      if (!target) {
        message('Both exits are blocked.');
        return false;
      }
      core.setControls(id, PARKED);
      core.stop(id);
      if (occupied.door !== door) core.setPart(id, occupied.door, 0);
      occupied = null;
      protection = { id, remaining: EXIT_TIME };
      doors.push({ id, door, remaining: DOOR_TIME });
      placePlayer(false, target.position, Math.atan2(target.facing[0], target.facing[2]), { id, door });
      if (door !== driver.door) emit('vehicle:exited', { vehicleId: id, occupantId: PLAYER, seat: 'driver', ...target });
      return true;
    }

    const entry = selected ?? nearby(position);
    if (!entry) return false;
    const id = entry.vehicleId;
    const claim = dynamics.enter(id, PLAYER, 'driver');
    if (!claim.ok) {
      message('The driver’s seat is unavailable.');
      return false;
    }
    if (entry.door !== claim.door) {
      core.setPart(id, claim.door, 0);
      core.setPart(id, entry.door, 1);
    }
    core.setControls(id, PARKED);
    occupied = { id, door: entry.door, remaining: DOOR_TIME };
    doors = doors.filter(item => item.id !== id || item.door !== entry.door);
    placePlayer(true, entry.entry, Math.atan2(entry.entry[0] - entry.exit[0], entry.entry[2] - entry.exit[2]));
    const start = core.start(id);
    if (!start.started) message(START_FAILURE[start.reason] ?? 'The engine could not start.');
    else message('');
    return true;
  }

  return {
    nearby, toggle,
    release() {
      if (!occupied) return;
      const { id, door } = occupied;
      dynamics.releaseOccupant(id, PLAYER);
      core.setControls(id, PARKED);
      core.stop(id);
      core.setPart(id, door, 0);
      occupied = null;
      protection = null;
    },
    get id() { return occupied?.id ?? null; },
    get protectedId() { return protection?.id ?? null; },
    get active() { return Boolean(occupied || doors.length || protection); },
    controls(input) {
      if (occupied) core.setControls(occupied.id,
        drivingControls(input, dynamics.state(occupied.id).speed, occupied.remaining > 0));
    },
    step(dt) {
      if (occupied?.remaining > 0) {
        occupied.remaining = Math.max(0, occupied.remaining - dt);
        if (!occupied.remaining) core.setPart(occupied.id, occupied.door, 0);
      }
      for (let i = doors.length - 1; i >= 0; i--) {
        const item = doors[i];
        const wasOpen = item.remaining > 0;
        item.remaining -= dt;
        if (wasOpen && item.remaining <= 0) core.setPart(item.id, item.door, 0);
        if (item.remaining <= -DOOR_TIME * 1.25) doors.splice(i, 1);
      }
      if (protection && (protection.remaining -= dt) <= 0) protection = null;
    },
    stopped(reason) { if (START_FAILURE[reason]) message(START_FAILURE[reason]); },
    capture() {
      return { occupied: occupied && { ...occupied }, doors: doors.map(door => ({ ...door })),
        protection: protection && { ...protection } };
    },
    restore(state) {
      ({ occupied, doors, protection } = state);
    },
  };
}
