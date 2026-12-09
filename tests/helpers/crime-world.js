import { createCrimeRng } from '../../src/systems/crime/rng.js';

const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const toward = (from, to, meters) => {
  const d = dist(from, to);
  if (d < 1e-6) return;
  const k = Math.min(1, meters / d);
  from.x += (to.x - from.x) * k;
  from.z += (to.z - from.z) * k;
};

// A flat kinematic world that satisfies the crime world contract. Good enough to run
// complete incidents deterministically without three.js.
export function createFakeWorld({ seed = 3, observer = { x: 0, z: 0 }, capacity = 4, playerDemand = 0, playerHeld = 0,
  officersAvailable = true, policeSpeed = 16, criminalSpeed = 11, witnessCount = 1, supportedUnits = 8, parked = false,
  predictive = true, physical = null, heavy = false, physicalSeconds = 4 } = {}) {
  const rng = createCrimeRng(seed);
  const people = new Map(), cars = new Map(), units = new Map(), maneuvers = new Map();
  const log = [];
  let clock = 0, pid = 0, uid = 0;
  const state = { capacity, playerDemand, playerHeld, observer, ended: [], reported: [] };
  const mark = (name, ...args) => log.push([name, ...args]);

  const world = {
    log, state, people, cars, units,
    now: () => clock,
    observer: () => state.observer,
    policePool: () => ({ capacity: state.capacity, playerDemand: state.playerDemand, playerHeld: state.playerHeld }),
    sees: (a, b) => dist(a, b) < 70,
    findCarjackTarget() {
      const id = `car-${++uid}`;
      const position = { x: 60, z: 10 };
      cars.set(id, { id, position, speed: 0, alive: true, halted: false, target: null, speedLimit: criminalSpeed, parked });
      return { carId: id, position, door: { x: 58.5, z: 10 }, doorName: 'door_fl', exit: { x: 58, z: 10 }, parked };
    },
    breakIn(id, door) { mark('breakin', id, door); const car = cars.get(id); if (car) car.brokenInto = true; },
    findMuggingTarget() {
      const victimId = `ped-${++pid}`;
      people.set(victimId, { id: victimId, position: { x: 50, z: -20 }, goal: null, speed: 1.2, alive: true, stuck: 0, role: 'victim' });
      return { victimId, position: { x: 50, z: -20 } };
    },
    spawnCriminal({ near }) {
      const id = `ped-${++pid}`;
      people.set(id, { id, position: { x: near.x + 8, z: near.z + 2 }, goal: null, speed: 0, alive: true, stuck: 0, role: 'criminal' });
      return id;
    },
    person(id) {
      const person = people.get(id);
      return person && { position: { ...person.position }, alive: person.alive, stuck: person.stuck, speed: person.moved ?? 0 };
    },
    walkTo(id, goal, speed) { const p = people.get(id); if (p) Object.assign(p, { goal: { ...goal }, speed, flee: null }); },
    flee(id, from) { const p = people.get(id); if (p) Object.assign(p, { flee: { ...from }, goal: null, speed: 3.4 }); },
    surrender(id) { const p = people.get(id); if (p) { p.hold = true; p.flee = null; } mark('surrender', id); },
    holdPerson(id, hold) { const p = people.get(id); if (p) p.hold = hold; },
    scuffle(a, b) { mark('scuffle', a, b); const v = people.get(b); if (v) v.hits = (v.hits ?? 0) + 1; return true; },
    ejectDriver(carId) {
      const id = `ped-${++pid}`;
      people.set(id, { id, position: { x: 57.5, z: 11 }, goal: null, speed: 3.4, alive: true, stuck: 0, role: 'victim', flee: { x: 60, z: 10 } });
      mark('eject', carId, id);
      return { id };
    },
    car(id) {
      const car = cars.get(id);
      return car && { position: { ...car.position }, speed: car.speed, alive: car.alive, disabled: Boolean(car.disabled), heavy };
    },
    // Physical stops (null: unsupported, like the low tiers): 'succeed' reports success after `physicalSeconds`, 'stall' never
    // finishes, 'fail' fails at once.
    ...physical && {
      startManeuver(kind, suspectId, unitIds) { maneuvers.set(suspectId, { kind, unitIds, at: clock }); mark('maneuver', kind, suspectId, unitIds.length); return true; },
      maneuverState(suspectId) {
        const m = maneuvers.get(suspectId);
        if (!m) return null;
        return { kind: m.kind, state: physical === 'fail' ? 'failed' : physical === 'succeed' && clock - m.at >= physicalSeconds ? 'success' : 'active' };
      },
      endManeuver(suspectId) { if (maneuvers.delete(suspectId)) mark('maneuver-end', suspectId, clock); },
    },
    // Where the car will be in a few seconds along its current heading.
    predict: predictive ? (id, seconds) => {
      const car = cars.get(id);
      if (!car) return null;
      if (!car.target || car.halted) return { ...car.position };
      const d = dist(car.position, car.target) || 1;
      const m = Math.max(car.speed, 4) * seconds;
      return { x: car.position.x + (car.target.x - car.position.x) / d * m, z: car.position.z + (car.target.z - car.position.z) / d * m };
    } : undefined,
    holdCar(id, seconds) { const car = cars.get(id); if (car) car.hold = seconds; },
    openDoor(id, open) { mark('door', id, open); },
    takeCar(id, personId) { mark('take', id, personId); people.delete(personId); const car = cars.get(id); if (car) car.criminal = true; return { vehicleId: id }; },
    haltCar(id, seconds) { const car = cars.get(id); if (car) { car.halted = true; car.target = null; } mark('halt', id, seconds); },
    routeCar(id, { awayFrom }) {
      const car = cars.get(id);
      if (!car || car.halted || car.disabled) return;
      const d = dist(car.position, awayFrom) || 1;
      car.target = { x: car.position.x + (car.position.x - awayFrom.x) / d * 200, z: car.position.z + (car.position.z - awayFrom.z) / d * 200 };
    },
    bailOut(carId, options = {}) {
      const car = cars.get(carId);
      if (!car) return null;
      if (options.disabled) mark('bail-disabled', carId);
      const id = `ped-${++pid}`;
      people.set(id, { id, position: { ...car.position }, goal: null, speed: 3.4, alive: true, stuck: 0, role: 'criminal',
        flee: { x: car.position.x - 5, z: car.position.z } });
      mark('bail', carId, id);
      return id;
    },
    dispatchUnit(target) {
      if (uid > supportedUnits + 20) return null;
      const id = `unit-${++uid}`;
      units.set(id, { id, position: { x: target.x - 70, z: target.z - 30 }, alive: true, target: { ...target } });
      mark('dispatch', id);
      return id;
    },
    unit(id) { const u = units.get(id); return u && { position: { ...u.position }, speed: 10, alive: u.alive }; },
    retargetUnit(id, target) { const u = units.get(id); if (u) u.target = { ...target }; },
    deployOfficer(unitId) {
      if (!officersAvailable) return null;
      const u = units.get(unitId);
      if (!u) return null;
      const id = `ped-${++pid}`;
      people.set(id, { id, position: { ...u.position }, goal: null, speed: 0, alive: true, stuck: 0, role: 'officer' });
      mark('officer', unitId, id);
      return id;
    },
    releaseUnit(id, options) { units.delete(id); mark('release', id, options.reason); state.released = [...(state.released ?? []), id]; },
    witnesses() { return Array.from({ length: witnessCount }, (_, i) => ({ id: `witness-${i}`, delay: 1.3 + i })); },
    reportWitness(id, until) { state.reported.push([id, until]); },
    validWitness: id => !String(id).startsWith('dead'),
    endIncident(incident, info) { state.ended.push({ incident, info }); mark('end', incident.id, info.outcome ?? info.cancelled); },
    // Simulation step for the fake: persons and cars move, halted cars brake.
    advance(dt) {
      clock += dt;
      for (const p of people.values()) {
        const before = { ...p.position };
        if (!p.alive || p.hold) { p.moved = 0; continue; }
        if (p.flee) {
          const d = dist(p.position, p.flee) || 1;
          p.position.x += (p.position.x - p.flee.x) / d * p.speed * dt;
          p.position.z += (p.position.z - p.flee.z) / d * p.speed * dt;
        } else if (p.goal) toward(p.position, p.goal, p.speed * dt);
        p.moved = dist(before, p.position) / dt;
      }
      for (const car of cars.values()) {
        if (!car.alive) continue;
        if (car.halted || car.disabled) car.speed = Math.max(0, car.speed - 9 * dt);
        else if (car.target) { car.speed = Math.min(car.speedLimit, car.speed + 4 * dt); toward(car.position, car.target, car.speed * dt); }
        else if (car.hold) car.speed = Math.max(0, car.speed - 9 * dt);
      }
      for (const unit of units.values()) toward(unit.position, unit.target, policeSpeed * dt);
    },
  };
  return world;
}

// Run a system against the fake world with a fixed step until `done()` or the time limit.
export function runUntil(system, world, done, { step = 0.2, limit = 400 } = {}) {
  let elapsed = 0;
  while (elapsed < limit && !done()) {
    world.advance(step);
    system.tick(world.now());
    elapsed += step;
  }
  return elapsed;
}
