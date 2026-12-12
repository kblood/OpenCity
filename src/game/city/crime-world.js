import { CARJACK_SPEED, INTERCEPT, boxGoal, createBox, createPit, fromFrame, inFrame, pitGoal, projectArc, sampleArc } from '../../systems/traffic/index.js';
import { CRIME_QUALITY } from '../../systems/crime/index.js';
import { paintRoll, trafficModel, trafficRear, vehicleModel } from '../vehicles/catalog.js';
import { freshParked, PARKED_REFILL, PARKED_SLOT_POOL, REFILL_CLEARANCE, REFILL_MIN_DISTANCE, REFILL_UNSEEN_DISTANCE } from '../vehicles/parking.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const flat = ({ x, z }) => ({ x, z });
const ARREST_SCENE = 3.4, SCENE_WALK = 7, STAND_DOWN_MAX = 45, DISABLED_PARK = 3.5, REFILL_RETRY = 8, REFILL_AFTER_LOAD = 3;
// Police that answer an ambient incident run with lights and siren: faster than traffic and through signals.
// The fleeing suspect's own pace is rolled per incident (CRIMINAL.pace), so some outrun a unit and some do not.
export const PURSUIT = Object.freeze({ pace: 1.3, reckless: true });
// A car this heavy (the box truck) is never a PIT target for a single car, and shrugs off a car's nudge.
export const HEAVY_KG = 3000;
// Damage of a physical stop: both cars are scraped, the lighter one more. `dv` is the speed each car loses in the contact.
export const MANEUVER_DAMAGE = Object.freeze({ perDv2: 0.0035, min: 0.002, max: 0.04, minSpeed: 2.5 });
export function maneuverDamage(speed, selfKg, otherKg, config = MANEUVER_DAMAGE) {
  const dv = Math.max(speed, config.minSpeed) * otherKg / (selfKg + otherKg);
  return Math.min(config.max, Math.max(config.min, config.perDv2 * dv * dv));
}

// Game-side implementation of the crime world contract (docs/AMBIENT_CRIME.md). It only calls
// existing spawn and control APIs: traffic cars, scripted pedestrians and the police pool.
export function createCrimeWorld({ city, traffic, pedestrians, vehicles, host, visibleAt, lineOfSight, witnesses, officerReports,
  time, observer, quality, pool, release }) {
  const crime = pedestrians.crime;
  const ground = city.grid.curb;
  const claimedCars = new Set(), claimedPeople = new Set();
  const units = new Map(), lent = new Set(), destroyed = new Set(), retiring = new Map(), scenes = [], routes = new Map();
  // Suspect cars shot out or on fire, the cars ever driven off by a criminal (bounded), and what is remembered about
  // a suspect that died or vanished so the outcome can still be told.
  const disabled = new Set(), parking = new Set(), suspectCars = new Set(), lastCar = new Map(), deadPeople = new Map();
  // Animated NPC carjacks (B1): car id -> the criminal hidden while a puppet plays them.
  const carjackScenes = new Map();
  // Kerb refill: a parked car driven off is replaced, in time, by a fresh one at a free slot out of the player's view.
  let refillDirty = false, refillAt = Infinity, refillSeed = (city.seed + 7011) >>> 0;
  const refillRandom = () => {
    refillSeed = (Math.imul(refillSeed, 1664525) + 1013904223) >>> 0;
    return refillSeed / 2 ** 32;
  };
  const refillDelay = () => PARKED_REFILL[quality()].delay * (0.7 + refillRandom() * 0.6);
  const markRefill = soon => {
    refillDirty = true;
    refillAt = Math.min(refillAt, time() + (soon ?? refillDelay()));
  };
  const offs = [host.on('vehicle:destroyed', ({ id }) => destroyed.add(id)), host.on('vehicle:impact', maneuverContact),
    // A quick-load restores the saved parked set: re-check it against the tier's population.
    host.on('city:quick-load', () => markRefill(REFILL_AFTER_LOAD))];

  const driverPoint = (car, local) => {
    const { x, z, yaw } = car.pose;
    const [lateral, , longitudinal] = local;
    return { x: x + lateral * Math.cos(yaw) + longitudinal * Math.sin(yaw), z: z - lateral * Math.sin(yaw) + longitudinal * Math.cos(yaw) };
  };
  const model = car => vehicleModel(trafficModel(car));
  const massKg = car => model(car).definition.dynamics.massKg;
  // Physical stops in progress, keyed by suspect car: { kind, units: Map(unitId -> plan), contactAt, state, damaged }.
  const maneuvers = new Map(), history = [], refusals = {};
  const poseOf = car => ({ x: car.pose.x, z: car.pose.z, yaw: car.pose.yaw, speed: Math.max(0, car.speed) });
  // What the unit's vehicle core and body are doing: engine, the controls it was last given, its physics tier and attitude.
  const driveOf = id => {
    const core = vehicles.trafficCore?.(id), state = vehicles.trafficState?.(id);
    if (!core) return null;
    const c = core.controls ?? {}, q = state?.quaternion;
    return { running: core.running, throttle: +(c.throttle ?? 0).toFixed(2), brake: +(c.brake ?? 0).toFixed(2), handbrake: Boolean(c.handbrake),
      steer: +(c.steer ?? 0).toFixed(2), gear: c.gear, tier: state?.tier ?? null, y: state && +state.position[1].toFixed(2),
      up: q ? +(1 - 2 * (q[0] ** 2 + q[2] ** 2)).toFixed(2) : null, fuel: core.fuel?.amountL, stop: core.lastStop ?? null };
  };
  // The closest other traffic car within 7 m of a unit (where it sits in the unit's frame), for a unit that stops short.
  const nearestOther = (unit, suspectId) => {
    let best = null;
    for (const car of traffic.cars) {
      if (car === unit || car.id === suspectId) continue;
      const d = dist(car.pose, unit.pose);
      if (d < 7 && (!best || d < best.d)) best = { d, car };
    }
    if (!best) return null;
    const rel = inFrame(poseOf(unit), poseOf(best.car));
    return { id: best.car.id, along: +rel.along.toFixed(2), across: +rel.across.toFixed(2), physics: best.car.physics ?? null, proxy: Boolean(best.car.proxy) };
  };

  function endManeuver(suspectId) {
    const m = maneuvers.get(suspectId);
    if (!m) return;
    maneuvers.delete(suspectId);
    for (const unitId of m.units.keys()) traffic.setIntercept(unitId, null);
  }
  // Pursuit participants get a physics body ahead of ordinary traffic where the tier allows physical stops.
  const prioritize = (id, on = true) => traffic.setPriority(id, on && CRIME_QUALITY[quality()].physicalStops);

  // One step of a unit's part in a stop: the goal the traffic system steers it to, or null to leave it on its lane.
  function maneuverGoal(m, suspectId, unitId) {
    const suspect = traffic.get(suspectId), unit = traffic.get(unitId), plan = m.units.get(unitId);
    if (!suspect || !unit || !plan || !unit.physics || !suspect.physics) {
      m.state = 'failed';
      return null;
    }
    const now = time();
    plan.steps = (plan.steps ?? 0) + 1;
    if (m.contactAt !== null && plan.contactAt === null) plan.contactAt = m.contactAt;
    const step = m.kind === 'pit' ? pitGoal(plan, poseOf(unit), poseOf(suspect), now) : boxGoal(plan, poseOf(unit), poseOf(suspect), now);
    if (m.kind === 'pit') {
      if (step.done && m.state === 'active' && now - plan.contactAt >= INTERCEPT.pushSeconds + 0.5) m.state = 'success';
      // The unit pressed along the flank: the physics reports no impact for a slow scrape, so a sustained overlap counts as the touch.
      const rel = inFrame(poseOf(suspect), poseOf(unit));
      if (m.contactAt === null && Math.abs(rel.across) < 2 && rel.along < -0.5 && rel.along > -4.3) {
        plan.scrapeSince ??= now;
        if (now - plan.scrapeSince > 0.6) {
          const spot = fromFrame(poseOf(suspect), clamp(rel.along + 2.2, -2.3, 2.3), Math.sign(rel.across) * 0.95);
          registerContact(m, unitId, [spot.x, (vehicles.trafficState(suspectId)?.position[1] ?? 0) + 0.2, spot.z], Math.abs(unit.speed - suspect.speed) + 1.5);
        }
      } else plan.scrapeSince = null;
      // A unit that has run past a suspect that braked cannot back up to its quarter: give the stop back to the state machine.
      if (plan.contactAt === null && inFrame(poseOf(suspect), poseOf(unit)).along > 1) {
        plan.aheadSince ??= now;
        if (now - plan.aheadSince > 3 && m.state === 'active') m.state = 'failed';
      } else plan.aheadSince = null;
    } else {
      m.readySince = [...m.units.values()].every(item => item.ready) ? m.readySince ?? now : null;
      // Boxed in: both units sit in their slots around a suspect that has all but stopped.
      if (m.readySince !== null && now - m.readySince > 1.2 && suspect.speed < 2.5) m.state = 'success';
    }
    return step.goal;
  }

  // The contact of a stop: the first touch between a unit and the suspect starts the push and scrapes both cars, lightly and by
  // mass (the contact is gentle enough that the physics alone reports no damage).
  function maneuverContact(detail) {
    // A unit's other knocks (a kerb, a pole, a parked car) go to the test report: a unit that stops short shows what holds it.
    for (const m of maneuvers.values()) {
      const plan = m.units.get(detail.id), unit = plan && traffic.get(detail.id);
      if (!unit || detail.other?.userData?.vehicleId === m.suspectId) continue;
      const rel = detail.point ? inFrame(poseOf(unit), { x: detail.point[0], z: detail.point[2] }) : null;
      plan.knocks = [...(plan.knocks ?? []).slice(-3), { t: +(time() - m.since).toFixed(1), speed: +(detail.speed ?? 0).toFixed(2),
        other: detail.other?.userData?.vehicleId ?? detail.other?.userData?.surface ?? detail.surface ?? detail.other?.userData?.kind ?? 'static',
        along: rel && +rel.along.toFixed(2), across: rel && +rel.across.toFixed(2) }];
    }
    const other = detail.other?.userData?.vehicleId;
    if (!other) return;
    const m = maneuvers.get(detail.id)?.units.has(other) ? maneuvers.get(detail.id) : maneuvers.get(other)?.units.has(detail.id) ? maneuvers.get(other) : null;
    if (m) registerContact(m, m.suspectId === detail.id ? other : detail.id, detail.point, detail.speed);
  }
  function registerContact(m, unitId, point, speed) {
    if (m.damaged) return;
    m.damaged = true;
    m.contactAt = time();
    const suspect = traffic.get(m.suspectId), unit = traffic.get(unitId);
    if (!suspect || !unit || !point) return;
    const hits = [];
    for (const [car, partner] of [[suspect, unit], [unit, suspect]]) {
      const state = vehicles.trafficState(car.id);
      if (!state) continue;
      const [x, y, z] = state.position, yaw = car.pose.yaw, dx = point[0] - x, dz = point[2] - z;
      // The collision box can meet at its bottom edge, and the slow-scrape fallback is also low to the ground.
      // Keep the lateral contact on the body panel above the sill so the shallow PIT dent reaches the skin.
      const { chassisOffsetM, chassisSizeM } = model(car).definition.dynamics;
      const panelHalfHeight = chassisSizeM[1] * 0.15;
      const height = clamp(point[1] - y, chassisOffsetM[1] - panelHalfHeight, chassisOffsetM[1] + panelHalfHeight);
      hits.push({ id: car.id, hit: { point, localPoint: [dx * Math.cos(yaw) - dz * Math.sin(yaw), height, dx * Math.sin(yaw) + dz * Math.cos(yaw)] },
        amount: maneuverDamage(speed, massKg(car), massKg(partner)), cause: 'pit' });
    }
    vehicles.damageBodies(hits);
  }
  const seenFrom = (point, near) => !near && visibleAt(point);

  function standDown(id) {
    const car = traffic.get(id);
    if (!car) return;
    for (const [suspectId, m] of maneuvers) if (m.units.has(id)) endManeuver(suspectId);
    units.delete(id);
    traffic.setPursuit(id, null);
    prioritize(id, false);
    traffic.halt(id, 0);
    retiring.set(id, { since: time() });
  }

  // Candidate carjack targets. Both kinds use the same scoring: outside the camera view, around the middle of the
  // spawn annulus (or near a forced \`near\` point).
  function pick(candidates, near, rng) {
    const origin = near ?? observer();
    const config = CRIME_QUALITY[quality()];
    let best, bestScore = Infinity;
    for (const item of candidates) {
      const fromOrigin = dist(item.position, origin);
      if (near ? fromOrigin > 70 : fromOrigin < config.spawnInner || fromOrigin > config.spawnOuter) continue;
      const score = (seenFrom(item.position, near) ? 500 : 0) + Math.abs(fromOrigin - (near ? 0 : (config.spawnInner + config.spawnOuter) / 2)) + rng.next() * 25;
      if (score < bestScore) { best = item; bestScore = score; }
    }
    return best;
  }

  function trafficTarget(near, rng) {
    const candidates = [];
    for (const car of traffic.cars) {
      if (car.role !== 'civilian' || car.criminal || car.abandoning || car.stationary || car.speed > CARJACK_SPEED ||
          claimedCars.has(car.id) || parking.has(car.id) || vehicles.carjack?.id === car.id || vehicles.current?.id === car.id) continue;
      candidates.push({ car, position: car.pose });
    }
    const best = pick(candidates, near, rng)?.car;
    if (!best) return null;
    const { driver } = model(best);
    return { carId: best.id, position: flat(best.pose), door: driverPoint(best, driver.entry), exit: driverPoint(best, driver.exit),
      doorName: driver.door };
  }

  function parkedTarget(near, rng) {
    // Only cars at a kerb slot (a lane to rejoin) qualify; an abandoned traffic car has none.
    const best = pick((vehicles.parkedTargets?.() ?? []).filter(info => info.lane && !claimedCars.has(info.id)), near, rng);
    return best && { carId: best.id, position: best.position, door: best.door, doorName: best.doorName, exit: best.exit, parked: true };
  }

  // A parked car taken from the kerb becomes an ordinary traffic car with the same id, model, paint and place, so
  // the existing carjack/drive-off flow (criminal pace, signal running, routing) applies unchanged.
  function adoptParked(id) {
    const info = vehicles.parkedTarget?.(id);
    const lane = info && traffic.network.byId.get(info.lane);
    if (!lane || traffic.network.isClosed(lane.id)) return false;
    const at = projectArc(lane, info.position);
    const base = sampleArc(lane, at.s);
    const lateral = (base.x - info.position.x) * Math.cos(base.yaw) + (info.position.z - base.z) * Math.sin(base.yaw);
    if (!vehicles.takeParked(id)) return false;
    markRefill();
    return Boolean(traffic.spawn(lane.id, at.s, { id, modelId: info.modelId, paint: paintRoll(info.paint), speed: 0, lateral }));
  }

  // Parks one fresh car at a free kerb slot the player cannot see. Returns true once the tier's population is met
  // (or refilling is off), false while another try is needed.
  const unseen = (position, viewer) => dist(position, viewer) >= REFILL_UNSEEN_DISTANCE || !visibleAt(position);
  function refill(now) {
    const config = PARKED_REFILL[quality()];
    const have = vehicles.parkedPopulation().length;
    if (!config.max || have >= config.max || !vehicles.addParked) return true;
    const viewer = observer();
    const free = vehicles.parkedSlots().filter(({ slot, occupied, position }) =>
      slot < PARKED_SLOT_POOL && !occupied && dist(position, viewer) >= REFILL_MIN_DISTANCE && unseen(position, viewer) &&
      !traffic.cars.some(car => dist(car.pose, position) < REFILL_CLEARANCE + 2));
    const spot = free[Math.floor(refillRandom() * free.length)];
    const id = spot && vehicles.addParked(spot.slot, freshParked(refillRandom));
    if (!id) {
      refillAt = now + REFILL_RETRY;
      return false;
    }
    host.emit('city:parked-refilled', { id, slot: spot.slot, position: spot.position, parked: have + 1 });
    refillAt = now + refillDelay();
    return have + 1 >= config.max;
  }

  function remember(id, map, value) {
    map.set(id, value);
    if (map.size > 24) map.delete(map.keys().next().value);
  }

  const world = {
    now: time,
    observer: () => flat(observer()),
    policePool: pool,
    sees: (a, b) => lineOfSight(a, b),

    findCarjackTarget({ near, rng, prefer = 'traffic', strict = false }) {
      const [first, second] = prefer === 'parked' ? [parkedTarget, trafficTarget] : [trafficTarget, parkedTarget];
      return first(near, rng) ?? (strict ? null : second(near, rng));
    },
    findMuggingTarget({ near, rng }) {
      const origin = near ?? observer();
      const config = CRIME_QUALITY[quality()];
      let best, bestScore = Infinity;
      for (const person of crime.candidates(origin.x, origin.z, near ? 60 : config.spawnOuter)) {
        if (claimedPeople.has(person.id)) continue;
        const { position } = person.agent;
        const fromOrigin = dist(position, origin);
        if (!near && fromOrigin < config.spawnInner) continue;
        const score = (seenFrom(position, near) ? 500 : 0) + fromOrigin * 0.2 + rng.next() * 25;
        if (score < bestScore) { best = person; bestScore = score; }
      }
      if (!best) return null;
      claimedPeople.add(best.id);
      return { victimId: best.id, position: flat(best.agent.position) };
    },
    spawnCriminal({ near, distance: [min, max], goal, speed, rng }) {
      for (let attempt = 0; attempt < 10; attempt++) {
        const angle = rng.range(0, Math.PI * 2), meters = rng.range(min, max);
        const point = { x: near.x + Math.cos(angle) * meters, z: near.z + Math.sin(angle) * meters };
        // Beyond the camera view where possible; the last attempts accept any spot.
        if (attempt < 7 && visibleAt(point)) continue;
        const id = crime.script([point.x, ground, point.z], time(), { role: 'criminal', speed, goal });
        if (id) { claimedPeople.add(id); return id; }
      }
      return null;
    },
    // A suspect or officer that died stays known as dead even after the rig is recycled, so the outcome is
    // 'suspect-killed' whatever killed them (shot, run over, explosion, melee).
    person(id) {
      const state = crime.state(id);
      if (state) {
        if (!state.alive) remember(id, deadPeople, state.position);
        return state;
      }
      const position = deadPeople.get(id);
      return position ? { position, alive: false, stuck: 0, speed: 0 } : null;
    },
    walkTo: (id, goal, speed) => crime.walk(id, goal, speed),
    flee: (id, from) => crime.flee(id, from, time()),
    holdPerson: (id, hold, mode) => crime.hold(id, hold, mode),
    surrender: id => crime.hold(id, true, 'cower'),
    scuffle(attackerId, victimId) {
      const attacker = crime.state(attackerId), victim = crime.state(victimId);
      if (!attacker || !victim) return false;
      const dx = victim.position.x - attacker.position.x, dz = victim.position.z - attacker.position.z;
      const length = Math.hypot(dx, dz) || 1;
      // 'melee' is deliberately not a cause the player's wanted logic reacts to.
      return pedestrians.hit({ id: victimId, point: [victim.position.x, victim.position.y + 1.1, victim.position.z],
        direction: [dx / length, 0, dz / length], region: 'chest' }, 6, 13, time(), 'melee');
    },

    // landing: where an animated carjack's dragged-out driver got up ([x, y, z]); the seat's exit point otherwise.
    ejectDriver(carId, from, landing = null) {
      const car = traffic.get(carId);
      if (!car) return null;
      const { driver, passenger } = model(car);
      const at = [from.x, 0, from.z];
      const exit = landing ? { x: landing[0], z: landing[2] } : driverPoint(car, driver.exit);
      const id = pedestrians.occupant([exit.x, 0.1, exit.z], time(), 'carjack', at);
      if (car.passenger && passenger) {
        const side = driverPoint(car, passenger.exit);
        pedestrians.occupant([side.x, 0.1, side.z], time(), 'flee', at);
      }
      const rear = trafficRear(car) && model(car).seats.find(seat => seat.id === trafficRear(car));
      if (rear) {
        const side = driverPoint(car, rear.exit);
        pedestrians.occupant([side.x, 0.1, side.z], time(), 'flee', at);
      }
      // everyone is out: the thief drives off alone
      car.passenger = false;
      car.rear = null;
      if (id) claimedPeople.add(id);
      return id ? { id } : null;
    },
    car(id) {
      const car = traffic.get(id);
      if (car) {
        const position = flat(car.pose);
        if (claimedCars.has(id)) remember(id, lastCar, position);
        return { position, speed: Math.abs(car.speed), alive: !destroyed.has(id), disabled: disabled.has(id),
          physical: Boolean(car.physics), heavy: massKg(car) >= HEAVY_KG };
      }
      // Before the thief has taken it a parked car is the target; afterwards a vanished car is a vanished suspect.
      const parked = !suspectCars.has(id) && vehicles.parkedTarget?.(id);
      if (parked) {
        remember(id, lastCar, parked.position);
        return { position: parked.position, speed: 0, alive: true, disabled: false };
      }
      // Gone from traffic after being destroyed: still known as a dead suspect car, not a vanished one.
      return destroyed.has(id) && lastCar.has(id) ? { position: lastCar.get(id), speed: 0, alive: false, disabled: false } : null;
    },
    // Where the suspect car will be in a few seconds along its route.
    predict: (id, seconds) => traffic.predict(id, seconds),
    holdCar(id, seconds) {
      claimedCars.add(id);
      return traffic.halt(id, seconds);
    },
    openDoor(id, open) {
      const car = traffic.get(id);
      if (car) vehicles.setTrafficPart(id, model(car).driver.door, open ? 1 : 0);
      else {
        const parked = vehicles.parkedTarget?.(id);
        if (parked) vehicles.setParkedPart(id, parked.doorName, open ? 1 : 0);
      }
    },
    // The thief smashes a parked car's window. This is the NPC version of the player's break-in: it unlocks the
    // doors but does not raise \`vehicle:break-in\` (that one adds heat to the player's wanted level).
    breakIn(id) {
      vehicles.breakInParked?.(id);
    },
    pullOutParked(viewer) {
      const candidate = vehicles.parkedTargets?.().find(info => {
        if (!info.lane || claimedCars.has(info.id) || !visibleAt(info.position)) return false;
        const distance = dist(info.position, viewer);
        if (distance < 16 || distance > 36) return false;
        const lane = traffic.network.byId.get(info.lane);
        if (!lane || traffic.network.isClosed(lane.id)) return false;
        const { s } = projectArc(lane, info.position);
        if (s < 9 || lane.length - s < 10) return false;
        const merge = sampleArc(lane, s);
        return !traffic.cars.some(car => dist(car.pose, merge) < 14 || dist(car.pose, info.position) < 8);
      });
      if (!candidate || !adoptParked(candidate.id)) return false;
      host.emit('city:parked-pulled-out', { id: candidate.id, position: candidate.position });
      return true;
    },
    // An animated carjack near the player: puppets play the criminal and the driver (vehicles.npcCarjack). The hooks are
    // the clip's gameplay markers; false when it cannot animate (far away, MINIMAL tier, puppets busy).
    animateCarjack(carId, personId, { ready, landed, seated }) {
      const car = traffic.get(carId), person = crime.state(personId);
      if (!car || !person || carjackScenes.has(carId) || !vehicles.npcCarjack || !pedestrians.conceal) return false;
      const ok = vehicles.npcCarjack({ id: carId, modelId: trafficModel(car), seatId: model(car).driver.id, look: Math.min(3, Math.floor((car.paint ?? 0) * 4)),
        pose: () => traffic.get(carId)?.pose ?? null, from: [person.position.x, person.position.y ?? 0, person.position.z], ready,
        onVictimLanded: at => landed(at), onSeated: () => seated() });
      if (!ok) return false;
      carjackScenes.set(carId, personId);
      pedestrians.conceal(personId, true);
      return true;
    },
    endCarjackScene(carId) {
      const personId = carjackScenes.get(carId);
      if (personId === undefined) return;
      carjackScenes.delete(carId);
      vehicles.cancelNpcCarjack?.(carId);
      pedestrians.conceal?.(personId, false);
    },
    takeCar(carId, personId, { pace = 1.16 } = {}) {
      if (carjackScenes.get(carId) === personId) world.endCarjackScene(carId);
      crime.release(personId, 'expire');
      if (!traffic.get(carId) && !adoptParked(carId)) return false;
      world.openDoor(carId, false);
      traffic.halt(carId, 0);
      traffic.setCriminal(carId, { pace });
      prioritize(carId);
      suspectCars.add(carId);
      if (suspectCars.size > 8) suspectCars.delete(suspectCars.keys().next().value);
      return { vehicleId: carId };
    },
    haltCar(id, seconds) {
      endManeuver(id);
      return traffic.halt(id, seconds);
    },
    // A physical stop of the suspect car: `pit` (one unit steers into its rear quarter) or `box` (two units converge around it).
    // False when it cannot be done now: LOW/MINIMAL tier, a car without a physics body, or a heavy target for a lone PIT.
    startManeuver(kind, suspectId, unitIds) {
      const refuse = reason => {
        refusals[reason] = (refusals[reason] ?? 0) + 1;
        return false;
      };
      if (!CRIME_QUALITY[quality()].physicalStops) return refuse('tier');
      if (maneuvers.has(suspectId)) return refuse('busy');
      const suspect = traffic.get(suspectId);
      const cars = unitIds.map(id => traffic.get(id)).filter(car => car?.physics && !car.stationary && !lent.has(car.id) && !retiring.has(car.id));
      if (!suspect?.physics) return refuse('suspect-body');
      if (suspect.stationary || disabled.has(suspectId) || kind === 'pit' && massKg(suspect) >= HEAVY_KG) return refuse('suspect');
      if (kind === 'pit' ? cars.length < 1 : cars.length < 2) return refuse('unit-body');
      // A unit has to be behind the suspect to run up on its quarter; one that is ahead waits (the state machine goes on).
      const behind = car => -inFrame(poseOf(suspect), poseOf(car)).along;
      const trailing = cars.filter(car => behind(car) > 1.5).sort((a, b) => behind(a) - behind(b));
      if (!trailing.length) return refuse('position');
      const now = time(), rest = cars.filter(car => !trailing.includes(car) || car !== trailing[0]);
      const chosen = kind === 'pit' ? [trailing[0]] : [trailing[0], ...rest.sort((a, b) => dist(a.pose, suspect.pose) - dist(b.pose, suspect.pose))].slice(0, 2);
      const m = { kind, suspectId, units: new Map(), contactAt: null, state: 'active', damaged: false, readySince: null, since: now };
      chosen.forEach((car, index) => {
        // The unit closest to the suspect runs up behind it; the second one passes and cuts in ahead.
        m.units.set(car.id, kind === 'pit' ? createPit(now) : createBox(now, index === 0 ? 'rear' : 'front'));
        traffic.setIntercept(car.id, () => m.state === 'active' ? maneuverGoal(m, suspectId, car.id) : null);
      });
      maneuvers.set(suspectId, m);
      history.push(m);
      if (history.length > 12) history.shift();
      return true;
    },
    // Test probe: the stops attempted so far and why others could not start.
    // Each unit's plan phase and where it sits in the suspect's frame tell a stop that never closes in from one that never commits.
    // Why the kerb refill has not parked a car yet: the tier's cap and every pool slot with what keeps it from being used.
    refillReport() {
      const viewer = observer(), now = time();
      return { dirty: refillDirty, dueIn: refillAt === Infinity ? null : +(refillAt - now).toFixed(1), max: PARKED_REFILL[quality()].max,
        have: vehicles.parkedPopulation().length, viewer: { x: +viewer.x.toFixed(1), z: +viewer.z.toFixed(1) },
        slots: vehicles.parkedSlots().filter(({ slot }) => slot < PARKED_SLOT_POOL).map(({ slot, occupied, position }) => ({ slot, occupied,
          distance: Math.round(dist(position, viewer)), visible: visibleAt(position), unseen: unseen(position, viewer),
          traffic: traffic.cars.some(car => dist(car.pose, position) < REFILL_CLEARANCE + 2) })) };
    },
    maneuverReport: () => ({ refusals: { ...refusals }, attempts: history.map(m => ({ kind: m.kind, suspect: m.suspectId, units: [...m.units.keys()],
      state: m.state, contact: m.contactAt !== null, since: m.since, plans: [...m.units].map(([id, plan]) => {
        const unit = traffic.get(id), suspect = traffic.get(m.suspectId);
        const rel = unit && suspect ? inFrame(poseOf(suspect), poseOf(unit)) : null;
        return { id, phase: plan.phase, steps: plan.steps ?? 0, along: rel && +rel.along.toFixed(2), across: rel && +rel.across.toFixed(2), physics: Boolean(unit?.physics),
          speed: unit && +unit.speed.toFixed(2), suspectSpeed: suspect && +suspect.speed.toFixed(2), motion: unit?.telemetryMotion ?? null,
          blocker: unit ? nearestOther(unit, m.suspectId) : null, drive: unit ? driveOf(unit.id) : null, knocks: plan.knocks ?? [] };
      }) })) }),
    maneuverState(suspectId) {
      const m = maneuvers.get(suspectId);
      return m && { kind: m.kind, state: m.state, contact: m.contactAt !== null, elapsed: time() - m.since };
    },
    endManeuver,
    routeCar(id, { awayFrom, rng }) {
      const car = traffic.get(id);
      if (!car || disabled.has(id)) return;
      const previous = routes.get(id);
      const now = time();
      if (previous && now - previous.at < 9 && car.route.length > 2) return;
      let best = [];
      for (const lane of traffic.network.lanes) {
        if (traffic.network.isClosed(lane.id)) continue;
        const at = sampleArc(lane, lane.length * 0.5);
        const fromCar = dist(at, car.pose);
        if (fromCar < 35 || fromCar > 150) continue;
        best.push({ lane, score: dist(at, awayFrom) - fromCar * 0.25 + (lane.id.length % 7) });
      }
      best.sort((a, b) => b.score - a.score);
      const choice = best[Math.min(best.length - 1, Math.floor(rng.next() * 5))]?.lane;
      if (!choice) return;
      traffic.retarget(id, choice.id);
      routes.set(id, { at: now });
    },
    bailOut(carId, { from, disabled: wasDisabled = false } = {}) {
      const car = traffic.get(carId);
      if (!car) return null;
      const exit = driverPoint(car, model(car).driver.exit);
      world.openDoor(carId, true);
      const id = crime.script([exit.x, ground, exit.z], time(), { role: 'criminal', speed: 3.35 });
      if (!id) return null;
      claimedPeople.add(id);
      const danger = from && crime.state(from)?.position;
      crime.flee(id, danger ?? flat(car.pose), time());
      // A shot-out car stays where it stopped.
      if (wasDisabled || disabled.has(carId)) parkLater(carId, time() + DISABLED_PARK);
      return id;
    },

    // The suspect car was shot out (tyre, engine fire). A suspect car stops in place and the incident turns into a
    // foot chase; any other car is left to the generic damaged-car handling. Returns true when handled here.
    disable(id) {
      const car = traffic.get(id);
      if (!car?.criminal || !claimedCars.has(id) || destroyed.has(id)) return false;
      if (!disabled.has(id)) {
        disabled.add(id);
        traffic.halt(id, 120);
      }
      return true;
    },
    // A car a criminal drove away (recent ones): its driver is handled by the incident, not by the abandon flow.
    isSuspectCar: id => suspectCars.has(id),

    dispatchUnit(target, { avoid }) {
      const hidden = at => visibleAt(at) || dist(at, avoid) < 26;
      const car = traffic.dispatch(target, target, 'police', { avoid: hidden }) ?? traffic.dispatch(target, target, 'police');
      if (!car) return null;
      traffic.setPursuit(car.id, PURSUIT);
      prioritize(car.id);
      units.set(car.id, { actor: car, dispatchedAt: time() });
      return car.id;
    },
    unit(id) {
      const car = traffic.get(id);
      if (!car || lent.has(id) || retiring.has(id)) return null;
      return { position: flat(car.pose), speed: Math.abs(car.speed), alive: true };
    },
    retargetUnit(id, target) {
      const car = traffic.get(id);
      if (!car || car.stationary || car.intercept) return;
      const lane = traffic.approachLane(id, target);
      if (lane) traffic.retarget(id, lane.id);
    },
    deployOfficer(unitId, goal, speed) {
      const car = traffic.get(unitId);
      if (!car) return null;
      if (car.speed > 3.5) {
        traffic.halt(unitId, 12);
        return null;
      }
      const { x, z, yaw } = car.pose;
      const id = crime.script([x - Math.cos(yaw) * 1.84, ground, z + Math.sin(yaw) * 1.84], time(), { role: 'officer', cap: true, speed, goal });
      if (!id) return null;
      traffic.makeStationary(unitId);
      claimedPeople.add(id);
      return id;
    },
    releaseUnit(id, { reason }) {
      const car = traffic.get(id);
      units.delete(id);
      if (car) release(car, reason) || standDown(id);
    },
    witnesses(position, exclude) { return [...officerReports(position), ...witnesses(position, exclude)]; },
    reportWitness: (id, until) => pedestrians.report(id, until),
    validWitness: id => pedestrians.validWitness(id),

    endIncident(incident, { outcome, cancelled, officers, units: unitIds, vehicleId, actorId, victimId }) {
      const now = time();
      const mine = [...unitIds, ...(incident.unitIds ?? [])];
      world.endCarjackScene(incident.victimVehicleId);
      endManeuver(vehicleId);
      for (const id of new Set(mine)) if (traffic.get(id) && !lent.has(id)) standDown(id);
      for (const id of unitIds) lent.delete(id);
      claimedCars.delete(vehicleId);
      claimedCars.delete(incident.victimVehicleId);
      for (const id of [actorId, victimId, incident.suspectId, ...officers]) claimedPeople.delete(id);
      for (const id of [actorId, incident.suspectId]) deadPeople.delete(id);
      lastCar.delete(vehicleId);
      const car = vehicleId && traffic.get(vehicleId);
      if (car) {
        traffic.setCriminal(vehicleId, null);
        prioritize(vehicleId, false);
        world.openDoor(vehicleId, false);
        // The suspect left the car (bailed or was shot out): it is empty whatever the outcome, so it is parked.
        const empty = incident.phase === 'foot';
        if (disabled.has(vehicleId) && !empty) traffic.stopDamaged(vehicleId);
        else if (outcome === 'arrested' && !empty) {
          traffic.halt(vehicleId, 30);
          parkLater(vehicleId, now + ARREST_SCENE + SCENE_WALK);
        } else if (outcome === 'arrested' || outcome === 'suspect-killed' || empty) {
          traffic.halt(vehicleId, 25);
          parkLater(vehicleId, now + 12);
        } else traffic.halt(vehicleId, 0);
      }
      disabled.delete(vehicleId);
      const suspect = crime.state(actorId);
      if (outcome === 'arrested') {
        if (suspect) {
          crime.hold(actorId, true, 'cower');
          // Cuffed, then walked to the nearest police car, or gone once nobody can see it.
          scenes.push({ at: now + ARREST_SCENE, run: () => walkAway(actorId, officers, unitIds) });
        }
        for (const id of officers) scenes.push({ at: now + ARREST_SCENE, run: () => walkAway(id, [], unitIds, true) });
      } else {
        if (suspect && outcome !== 'suspect-killed') {
          crime.hold(actorId, false);
          if (visibleAt(suspect.position)) crime.release(actorId, 'wander');
          else crime.release(actorId, 'expire');
        }
        for (const id of officers) scenes.push({ at: now + 1.5, run: () => crime.release(id, visibleAt(crime.state(id)?.position ?? { x: 0, z: 0 }) ? 'wander' : 'expire') });
        if (victimId) crime.hold(victimId, false);
      }
    },
    // The player's wanted pursuit takes a crime unit instead of spawning a new car.
    lend(target) {
      let best, bestScore = -Infinity;
      for (const [id, info] of units) {
        const car = traffic.get(id);
        if (!car || car.stationary || lent.has(id)) continue;
        const score = dist(car.pose, target);
        if (score > bestScore) { best = info; bestScore = score; }
      }
      if (!best) return null;
      for (const [suspectId, m] of maneuvers) if (m.units.has(best.actor.id)) endManeuver(suspectId);
      lent.add(best.actor.id);
      units.delete(best.actor.id);
      traffic.setPursuit(best.actor.id, null);
      prioritize(best.actor.id, false);
      return best.actor;
    },
    unitPositions: () => [...units.values()].map(({ actor }) => ({ id: actor.id, position: actor.pose })),
    get busy() { return refillDirty || units.size > 0 || retiring.size > 0 || scenes.length > 0; },
    tick(now) {
      if (refillDirty && now >= refillAt && refill(now)) {
        refillDirty = false;
        refillAt = Infinity;
      }
      for (let i = scenes.length - 1; i >= 0; i--) {
        if (now < scenes[i].at) continue;
        const [{ run }] = scenes.splice(i, 1);
        run();
      }
      const viewer = observer();
      for (const id of lent) if (!traffic.get(id)) lent.delete(id);
      for (const [id, info] of retiring) {
        const car = traffic.get(id);
        if (!car) { retiring.delete(id); lent.delete(id); continue; }
        const unseen = !visibleAt(car.pose) && dist(car.pose, viewer) > 24;
        if (unseen || now - info.since > STAND_DOWN_MAX) {
          traffic.remove(id, 'stand-down');
          retiring.delete(id);
        } else if (!car.stationary && now - info.since > 1 && !info.leaving) {
          // Drive away rather than vanish in front of the player.
          const lane = traffic.nearestLane({ x: viewer.x + (car.pose.x - viewer.x) * 6, z: viewer.z + (car.pose.z - viewer.z) * 6 });
          if (lane) traffic.retarget(id, lane.id);
          info.leaving = true;
        }
      }
    },
    cleanup() {
      for (const off of offs) off();
    },
  };

  // A car waiting to be parked is not a carjack target, and is left alone if another incident has claimed it by then.
  function parkLater(id, at) {
    parking.add(id);
    scenes.push({ at, run: () => parkCar(id) });
  }

  function parkCar(id) {
    parking.delete(id);
    const car = traffic.get(id);
    // Another incident may have taken the car meanwhile: leave it alone.
    if (!car || claimedCars.has(id)) return;
    traffic.halt(id, 0);
    if (visibleAt(car.pose)) traffic.makeStationary(id);
    else traffic.remove(id, 'stand-down');
  }

  function walkAway(id, escorts, unitIds, officer = false) {
    const state = crime.state(id);
    if (!state) return;
    if (!visibleAt(state.position) && dist(state.position, observer()) > 18) return void crime.release(id, 'expire');
    const car = unitIds.map(unitId => traffic.get(unitId)).find(Boolean);
    if (!car) return void crime.release(id, 'expire');
    crime.hold(id, false);
    crime.walk(id, flat(car.pose), officer ? 2.6 : 2.2);
    const until = time() + SCENE_WALK;
    scenes.push({ at: until, run: () => crime.release(id, 'expire') });
  }

  return world;
}
