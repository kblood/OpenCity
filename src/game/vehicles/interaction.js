import { ESCAPE_SPEED } from './moving-transfer.js';

const PLAYER = 'player';
const PARKED = { throttle: 0, brake: 1, steer: 0, gear: 1, handbrake: true };
const START_FAILURE = {
  'fuel-empty': 'The tank is empty.', 'battery-flat': 'The battery is flat.',
  'wrong-fuel': 'The tank contains the wrong fuel.', 'starter-power': 'The starter has insufficient power.',
  'power-loss': 'The engine lost electrical power.', water: 'Water got into the engine.',
};
const COAST = { throttle: 0, brake: 0, steer: 0, gear: 1, handbrake: false };
const BAIL_PROTECTION = 1.6;
const DOOR_TIME = 0.64;
const EXIT_TIME = 0.65;
export const AI_RECOVERY_SECONDS = 3;
export const upY = ({ quaternion: [x, , z] }) => 1 - 2 * (x * x + z * z);
export const stopped = car => Math.hypot(...car.linear) <= 0.5 && Math.hypot(...car.angular) <= 0.6;
export const entryRefusal = car => car.destroyed ? 'This vehicle is destroyed.'
  : car.engineFire ? 'This vehicle is on fire.' : null;

export function updateTrafficRecovery(actor, car, now) {
  const tipped = upY(car) < 0.75;
  if (!tipped || !stopped(car)) actor.tippedAt = undefined;
  else actor.tippedAt ??= now;
  return { tipped, ready: now - actor.tippedAt >= AI_RECOVERY_SECONDS };
}

// Held S brakes while the car rolls forward; once it is nearly stopped (below REVERSE_ENGAGE_MPS) the same held S reverses. W brakes
// while rolling backwards, then drives forward. R is an alias of S. S and W together brake.
export const REVERSE_ENGAGE_MPS = 1;
export function drivingControls(input, speed, waiting) {
  if (waiting) return PARKED;
  const reverse = (input.brake || input.reverse) && !input.forward;
  const changeDirection = reverse ? speed > REVERSE_ENGAGE_MPS : input.forward && speed < -0.35;
  const braking = (input.brake && input.forward) || changeDirection;
  return {
    throttle: braking ? 0 : reverse ? 0.6 : Number(input.forward),
    brake: Number(braking), steer: input.steer, gear: reverse && !changeDirection ? -1 : 1,
    handbrake: input.handbrake,
  };
}

export function createVehicleInteraction({ core, dynamics, clearEntry, exitTarget, placePlayer, message, emit = () => {},
  escapeAnchors = () => [], driverSeat = () => 'driver', exits = () => ['driver', 'front-passenger'], animated = () => false }) {
  let occupied = null;
  let doors = [];
  let protection = null;
  // B11: cars left rolling with nobody at the wheel. Each parks once it comes to rest, so a car that bounced off a wall
  // does not creep on (over a body lying beside it) for ever; anyone who takes a seat first drives it instead.
  const coasting = new Set();

  function nearby(position) {
    const entry = dynamics.nearestEntry(position, { maxDistance: 2.45 });
    return entry && clearEntry(entry, position) ? entry : null;
  }

  function closeDoorLater(id, door) {
    doors = doors.filter(item => item.id !== id || item.door !== door);
    doors.push({ id, door, remaining: DOOR_TIME });
  }

  function toggle(position, selected = null) {
    if (occupied) {
      const { id, seat } = occupied;
      const car = dynamics.state(id);
      if (!stopped(car)) {
        message('Stop the vehicle to exit.');
        return false;
      }
      const tipped = upY(car) < 0.75;
      const own = { ...dynamics.seatPose(id, seat), seat };
      const anchors = tipped ? escapeAnchors(car) : [own, ...exits(id).filter(other => other !== seat)
        .map(other => ({ ...dynamics.seatPose(id, other), seat: other }))];
      // An animated exit (vehicles/car-entry.js) drives the door from its clip; the open request only tests the panel.
      const animate = !tipped && animated(id);
      let target, door, exitSeat;
      for (const anchor of anchors) {
        const clear = exitTarget(id, anchor);
        if (!clear || (!tipped && !core.setPart(id, anchor.door, 1))) continue;
        if (tipped && anchor.door) core.setPart(id, anchor.door, 1);
        if (animate) core.setPart(id, anchor.door, 0);
        target = clear;
        door = anchor.door;
        exitSeat = anchor.seat;
        break;
      }
      if (!target) {
        message(tipped ? 'There’s no clear place to exit.' : 'Both exits are blocked.');
        return false;
      }
      dynamics.releaseOccupant(id, PLAYER);
      core.setControls(id, PARKED);
      core.stop(id);
      if (occupied.door !== door) core.setPart(id, occupied.door, 0);
      occupied = null;
      protection = { id, remaining: EXIT_TIME };
      if (door && !animate) closeDoorLater(id, door);
      placePlayer(false, target.position, Math.atan2(target.facing[0], target.facing[2]), { id, door, seat, exitSeat, tipped, animate });
      emit('vehicle:exited', { vehicleId: id, occupantId: PLAYER, seat, ...target });
      return true;
    }

    const entry = selected ?? nearby(position);
    if (!entry) return false;
    const id = entry.vehicleId;
    const refusal = entryRefusal(dynamics.state(id));
    if (refusal) {
      message(refusal);
      return false;
    }
    const seat = entry.claimSeat ?? driverSeat(id);
    // An animated entry opens and closes the door from its clip and holds the controls until the player is seated.
    // B11: a moving car (an animated running entry) rolls on, coasting, until then; its seat is claimed on the move.
    const animate = animated(id);
    const moving = animate && !stopped(dynamics.state(id));
    const claim = dynamics.enter(id, PLAYER, seat, moving ? { maxSpeed: ESCAPE_SPEED } : undefined);
    if (!claim.ok) {
      message(claim.reason === 'front-seat-occupied' ? 'The front seat must be empty to fold it.' :
        claim.reason === 'unsafe-pose' && moving ? 'Too fast to get in — match its speed first.' : 'That seat is unavailable.');
      return false;
    }
    if (entry.door !== claim.door) {
      core.setPart(id, claim.door, 0);
      if (!animate) core.setPart(id, entry.door, 1);
    } else if (animate) core.setPart(id, claim.door, 0);
    core.setControls(id, moving ? COAST : PARKED);
    coasting.delete(id);
    occupied = { id, seat, door: entry.door, remaining: animate ? 0 : DOOR_TIME };
    doors = doors.filter(item => item.id !== id || item.door !== entry.door);
    placePlayer(true, claim.position ?? entry.entry, Math.atan2(entry.entry[0] - entry.exit[0], entry.entry[2] - entry.exit[2]),
      null, claim.quaternion, { id, seat, entrySeat: entry.seat ?? seat, door: entry.door, animate, moving });
    if (seat === driverSeat(id)) {
      const start = core.start(id);
      message(start.started ? '' : START_FAILURE[start.reason] ?? 'The engine could not start.');
    } else {
      message(claim.foldedFrontSeat ? 'Front seat folded for rear access.' : '');
    }
    return true;
  }

  return {
    nearby, toggle, closeDoorLater,
    forget(id) {
      coasting.delete(id);
      doors = doors.filter(door => door.id !== id);
      if (protection?.id === id) protection = null;
    },
    /**
     * Leave a moving car: free the seat, let the car coast on driverless, keep it from hitting the player for a moment.
     * kind: 'bail' (a jump at speed) or 'step' (B11: stepping out at walking or jogging pace).
     */
    bail({ kind = 'bail' } = {}) {
      if (!occupied) return null;
      const { id, seat, door } = occupied;
      dynamics.releaseOccupant(id, PLAYER);
      core.setControls(id, COAST);
      coasting.add(id);
      occupied = null;
      protection = { id, remaining: BAIL_PROTECTION };
      emit('vehicle:exited', { vehicleId: id, occupantId: PLAYER, seat, bail: kind === 'bail', step: kind === 'step' });
      return { id, seat, door };
    },
    /** Give the seat back. coast: the car keeps rolling (a running entry that missed it, B11) instead of stopping. */
    release({ coast = false } = {}) {
      if (!occupied) return;
      const { id, door } = occupied;
      dynamics.releaseOccupant(id, PLAYER);
      core.setControls(id, coast ? COAST : PARKED);
      if (coast) coasting.add(id);
      else core.stop(id);
      core.setPart(id, door, 0);
      occupied = null;
      protection = null;
    },
    get id() { return occupied?.id ?? null; },
    get seat() { return occupied?.seat ?? null; },
    get protectedId() { return protection?.id ?? null; },
    get active() { return Boolean(occupied || doors.length || protection); },
    /** Each step: the driver's input; held (a transfer or an activity holds the car): parked, or coasting when `coast`. */
    controls(input, held = false, coast = false) {
      if (!occupied || occupied.seat !== driverSeat(occupied.id)) return;
      const waiting = held || occupied.remaining > 0;
      core.setControls(occupied.id, waiting && coast ? COAST : drivingControls(input, dynamics.state(occupied.id).speed, waiting));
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
      for (const id of coasting) {
        const car = dynamics.state(id);
        if (Object.keys(car.occupants ?? {}).length) coasting.delete(id);
        else if (stopped(car)) {
          core.setControls(id, PARKED);
          coasting.delete(id);
        }
      }
    },
    /** B11: driverless cars still rolling (they park once they come to rest). */
    get coasting() { return coasting.size; },
    stopped(reason) { if (START_FAILURE[reason]) message(START_FAILURE[reason]); },
    capture() {
      return { occupied: occupied && { ...occupied }, doors: doors.map(door => ({ ...door })),
        protection: protection && { ...protection } };
    },
    restore(state) {
      ({ occupied, doors, protection } = state);
      if (occupied && !occupied.seat) occupied = { ...occupied, seat: driverSeat(occupied.id) };
    },
  };
}
