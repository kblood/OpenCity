import { CARJACK_SPEED, createCarjack } from '../traffic/carjack.js';

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export const CRIMINAL = Object.freeze({ walk: 2.6, reach: 1.25, approachTimeout: 16, strikeGap: 0.9, strikes: 2, jackRange: 3.4,
  parkedShare: 0.35, pace: [1.04, 1.2], alarmDelay: [5, 9] });

// A behaviour owns the criminal until the crime is done. After the hand-off the
// shared evasion and police response take over (see index.js and response.js).
//
// begin(ctx) → null | { suspectId, position, data }
// step(ctx)  → void; uses ctx.commit(), ctx.handoff(mode) and ctx.cancel(reason)
export const carjackBehavior = {
  type: 'carjack',
  begin({ world, rng, near, variant }) {
    // A share of carjacks pick a parked, driverless car: the criminal breaks in instead of pulling a driver out.
    // A forced `variant` (tests, the smoke script) allows no other kind.
    const target = world.findCarjackTarget({ near, rng, prefer: variant ?? (rng.chance(CRIMINAL.parkedShare) ? 'parked' : 'traffic'),
      strict: Boolean(variant) });
    if (!target) return null;
    const suspectId = world.spawnCriminal({ near: target.door, distance: [6, 9], goal: target.door, speed: CRIMINAL.walk, rng });
    if (!suspectId) return null;
    world.holdCar(target.carId, 45);
    const parked = Boolean(target.parked);
    const data = { carId: target.carId, door: target.door, doorName: target.doorName, exit: target.exit, jack: null,
      startedAt: null, speed: 0, parked, sat: false, pace: rng.range(...CRIMINAL.pace) };
    return { suspectId, victimVehicleId: target.carId, position: target.position, data, variant: parked ? 'parked' : 'traffic' };
  },
  step(ctx) {
    const { incident, data, world, now, dt } = ctx;
    const person = world.person(incident.suspectId);
    const car = world.car(data.carId);
    if (!person?.alive) return ctx.cancel(person ? 'suspect-down' : 'suspect-lost');
    if (!car?.alive) return ctx.cancel('car-lost');
    data.startedAt ??= now;
    if (incident.phase === 'approach') {
      if (now - data.startedAt > CRIMINAL.approachTimeout || person.stuck > 3) return ctx.cancel('timeout');
      world.holdCar(data.carId, 45);
      world.walkTo(incident.suspectId, data.door, CRIMINAL.walk);
      if (flat(person.position, data.door) > CRIMINAL.reach) return;
      data.jack = createCarjack({
        // A parked car is broken into first (the glass is the crime, there is no driver and so no victim).
        unlock: () => {
          world.breakIn(data.carId, data.doorName);
          ctx.commit({ victimId: null, position: car.position, alarm: CRIMINAL.alarmDelay });
        },
        opened: () => world.openDoor(data.carId, true),
        eject: () => {
          const victim = world.ejectDriver(data.carId, person.position, data.landing ?? null);
          data.victim = victim;
          ctx.commit({ victimId: victim?.id ?? null, position: car.position });
        },
        takeSeat: () => (data.sat = true),
        cancel: () => {
          world.endCarjackScene?.(data.carId);
          world.openDoor(data.carId, false);
        },
      });
      // Near the player a driver pull-out plays animated (the world's puppets): the clip's markers eject the driver where
      // they got up and seat the thief, instead of the timed door and eject.
      const jack = data.jack;
      const animated = !data.parked && Math.abs(car.speed) <= CARJACK_SPEED && Boolean(world.animateCarjack?.(data.carId, incident.suspectId, {
        ready: () => jack.ready,
        landed: at => { data.landing = at; jack.release(); },
        seated: () => jack.seat(),
      }));
      if (!data.jack.begin({ id: data.carId, door: data.doorName, occupied: !data.parked, locked: data.parked, speed: car.speed, animated })) {
        if (animated) world.endCarjackScene?.(data.carId);
        // Still rolling: keep waiting for the held car to stop.
        data.jack = null;
        return;
      }
      incident.phase = 'jack';
    }
    if (incident.phase !== 'jack') return;
    const valid = flat(person.position, car.position) < CRIMINAL.jackRange;
    data.jack.tick(dt, { speed: car.speed, valid });
    if (data.sat) {
      const taken = world.takeCar(data.carId, incident.suspectId, { pace: data.pace });
      // A parked car that cannot be driven away leaves the thief running on foot.
      if (taken === false) return ctx.handoff('foot');
      incident.suspectVehicleId = taken?.vehicleId ?? data.carId;
      ctx.handoff('vehicle');
    } else if (!data.jack.state) {
      if (incident.state === 'planned') ctx.cancel('interrupted');
      else ctx.handoff('foot');
    }
  },
};

export const muggingBehavior = {
  type: 'mugging',
  begin({ world, rng, near }) {
    const target = world.findMuggingTarget({ near, rng });
    if (!target) return null;
    const suspectId = world.spawnCriminal({ near: target.position, distance: [7, 11], goal: target.position, speed: CRIMINAL.walk, rng });
    if (!suspectId) return null;
    return { suspectId, victimId: target.victimId, position: target.position, data: { strikes: 0, nextStrike: 0, startedAt: null } };
  },
  step(ctx) {
    const { incident, data, world, now } = ctx;
    const person = world.person(incident.suspectId);
    const victim = world.person(incident.victimId);
    if (!person?.alive) return ctx.cancel(person ? 'suspect-down' : 'suspect-lost');
    if (!victim?.alive) return incident.state === 'planned' ? ctx.cancel('victim-lost') : ctx.handoff('foot');
    data.startedAt ??= now;
    if (incident.phase === 'approach') {
      if (now - data.startedAt > CRIMINAL.approachTimeout || person.stuck > 3) return ctx.cancel('timeout');
      world.walkTo(incident.suspectId, victim.position, CRIMINAL.walk);
      if (flat(person.position, victim.position) > CRIMINAL.reach + 0.3) return;
      incident.phase = 'confront';
      data.nextStrike = now;
      world.holdPerson(incident.victimId, true);
    }
    if (incident.phase !== 'confront' || now < data.nextStrike) return;
    world.scuffle(incident.suspectId, incident.victimId);
    data.strikes++;
    data.nextStrike = now + CRIMINAL.strikeGap;
    if (data.strikes === 1) ctx.commit({ position: victim.position });
    if (data.strikes >= CRIMINAL.strikes) {
      world.holdPerson(incident.victimId, false);
      ctx.handoff('foot');
    }
  },
};

export const BEHAVIORS = Object.freeze({ carjack: carjackBehavior, mugging: muggingBehavior });
