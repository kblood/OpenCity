import { createCarjack } from '../traffic/carjack.js';

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export const CRIMINAL = Object.freeze({ walk: 2.6, reach: 1.25, approachTimeout: 16, strikeGap: 0.9, strikes: 2, jackRange: 3.4 });

// A behaviour owns the criminal until the crime is done. After the hand-off the
// shared evasion and police response take over (see index.js and response.js).
//
// begin(ctx) → null | { suspectId, position, data }
// step(ctx)  → void; uses ctx.commit(), ctx.handoff(mode) and ctx.cancel(reason)
export const carjackBehavior = {
  type: 'carjack',
  begin({ world, rng, near }) {
    const target = world.findCarjackTarget({ near, rng });
    if (!target) return null;
    const suspectId = world.spawnCriminal({ near: target.door, distance: [6, 9], goal: target.door, speed: CRIMINAL.walk, rng });
    if (!suspectId) return null;
    world.holdCar(target.carId, 45);
    const data = { carId: target.carId, door: target.door, doorName: target.doorName, exit: target.exit, jack: null,
      startedAt: null, speed: 0 };
    return { suspectId, victimVehicleId: target.carId, position: target.position, data };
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
        opened: () => world.openDoor(data.carId, true),
        eject: () => {
          const victim = world.ejectDriver(data.carId, person.position);
          data.victim = victim;
          ctx.commit({ victimId: victim?.id ?? null, position: car.position });
        },
        takeSeat: () => true,
        cancel: () => world.openDoor(data.carId, false),
      });
      if (!data.jack.begin({ id: data.carId, door: data.doorName, occupied: true, locked: false, speed: car.speed })) {
        // Still rolling: keep waiting for the held car to stop.
        data.jack = null;
        return;
      }
      incident.phase = 'jack';
    }
    if (incident.phase !== 'jack') return;
    const valid = flat(person.position, car.position) < CRIMINAL.jackRange;
    const done = data.jack.tick(dt, { speed: car.speed, valid });
    if (done) {
      world.takeCar(data.carId, incident.suspectId);
      incident.suspectVehicleId = data.carId;
      ctx.handoff('vehicle');
    } else if (!data.jack.state && incident.state === 'planned') {
      ctx.cancel('interrupted');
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
