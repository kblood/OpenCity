import { INCIDENT_EXTRA_EVENTS, transition, eventDetail, INCIDENT_EVENTS } from './incident.js';

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export const RESPONSE = Object.freeze({
  dispatchSpacing: 1.4, retarget: 1.2, trackWindow: 40, sightRange: 55, engageRange: 26, boxRange: 24, boxSeconds: 2.4, stuckSpeed: 2.5,
  pitRange: 12, chaseAhead: 3, cutAhead: 8, outOfRangeLost: 12, disabledBail: 2.5, disabledSpeed: 3.5,
  haltSeconds: 90, stopSpeed: 0.8, arrestRange: 2.1, surrender: 0.62, deployRange: 34, maxOfficers: 2,
  officerSpeed: 4.3, runSeconds: [14, 22], carCatch: 3, escapeAfter: 34, escapeRange: 60, noOfficerArrest: 3.5, maxAge: 125, evadeEvery: 3.4,
  officerRetry: 2, reportDeadline: 45,
  // A physical stop (PIT with one unit, box with two) that has not stopped the car after this long hands over to the state machine.
  physicalSeconds: 16, physicalMinSpeed: 1.2, physicalRange: 30, boxWaitSeconds: 5,
});

// The response's sight and escape distances are tuned for the legacy city's 48 m blocks. A real city's blocks are ~200 m and
// its police come from farther (city.dispatch, city.policeScale): `scale` stretches the distances at which a unit sees the
// suspect and the observer distance past which the suspect counts as gone, as the wanted system's `rangeScale` does for the
// player. The contact distances (engage, box, PIT, deploy, arrest) are about two cars meeting and stay as they are.
export const SCALED_RANGES = Object.freeze(['sightRange', 'range']);
export function scaleResponse(config, scale = 1) {
  if (!(scale > 0)) throw new RangeError('A response range scale must be positive');
  if (scale === 1) return config;
  const scaled = { ...config };
  for (const key of SCALED_RANGES) if (Number.isFinite(scaled[key])) scaled[key] *= scale;
  return scaled;
}

export function createResponse(now, position) {
  return {
    units: new Map(), nextDispatch: 0, box: 0, haltedAt: null, officers: new Map(), officerTries: 0, nextEvade: 0,
    lastSeen: now, lastKnown: { x: position.x, z: position.z }, noOfficerSince: null, bailed: false, arrestedAt: null,
    footSince: null, runLimit: Infinity, surrendered: false, disabledAt: null, stopMethod: null, maneuver: null, physicalDone: false, physicalSince: null,
    aim: { chase: { x: position.x, z: position.z }, cut: { x: position.x, z: position.z } },
  };
}

// A suspect on foot runs for a while, then gives up where they stand.
export function startFoot(entry, now, config = RESPONSE) {
  entry.r.footSince = now;
  entry.r.runLimit = entry.rng.range(...config.runSeconds);
  entry.r.surrendered = false;
}

function suspectState(entry, world) {
  const { incident } = entry;
  if (entry.mode === 'vehicle') {
    const car = world.car(incident.suspectVehicleId);
    return car ? { position: car.position, speed: car.speed ?? 0, alive: car.alive !== false, disabled: Boolean(car.disabled),
      heavy: Boolean(car.heavy) } : { gone: true };
  }
  const person = world.person(incident.suspectActorId);
  return person ? { position: person.position, speed: person.speed ?? 0, alive: person.alive } : { gone: true };
}

// Where to send a unit: the suspect's position projected along their route, when the world can say.
function aimAhead(entry, at, seconds, world) {
  const ahead = entry.mode === 'vehicle' && world.predict?.(entry.incident.suspectVehicleId, seconds);
  return ahead ? { x: ahead.x, z: ahead.z } : { x: at.x, z: at.z };
}

// One tick of police response for a reported incident. `grant` is the unit
// budget the shared pool allows this incident. Returns an outcome or null.
export function stepResponse(entry, { world, rng, now, dt, grant, emit, config = RESPONSE }) {
  const { incident, r } = entry;
  const suspect = suspectState(entry, world);
  if (suspect.gone) {
    r.endReason = 'suspect-gone';
    return 'abandoned';
  }
  if (!suspect.alive) return 'suspect-killed';
  const at = suspect.position;
  const view = world.observer();
  const live = [];
  let seen = false;
  for (const [id, unit] of r.units) {
    const state = world.unit(id);
    if (!state?.alive) {
      r.units.delete(id);
      continue;
    }
    unit.position = state.position;
    unit.distance = flat(state.position, at);
    unit.sees = unit.distance < config.sightRange && world.sees(state.position, at);
    seen ||= unit.sees;
    live.push(unit);
  }
  // While dispatch still has the suspect (radio, cameras, witnesses) or a unit sees them, contact is not lost.
  const tracked = seen || now - incident.times.reported < config.trackWindow;
  if (tracked) {
    r.lastSeen = now;
    r.lastKnown = { x: at.x, z: at.z };
    r.aim.chase = aimAhead(entry, at, config.chaseAhead, world);
    r.aim.cut = aimAhead(entry, at, config.cutAhead, world);
  }

  // Shared pool: the player's wanted state may have shrunk this incident's budget.
  if (r.units.size > grant) {
    const order = [...live].sort((a, b) => (a.engaged - b.engaged) || (b.distance - a.distance));
    for (const unit of order.slice(0, r.units.size - grant)) {
      r.units.delete(unit.id);
      world.releaseUnit(unit.id, { reason: 'player-priority', incidentId: incident.id });
      emit(INCIDENT_EXTRA_EVENTS.unitReleased, eventDetail(incident, now, { unitId: unit.id, reason: 'player-priority' }));
    }
  }
  if (r.units.size < grant && now >= r.nextDispatch) {
    r.nextDispatch = now + config.dispatchSpacing;
    const id = world.dispatchUnit(r.aim.chase, { incidentId: incident.id, avoid: view });
    if (id) {
      r.units.set(id, { id, engaged: false, position: null, distance: Infinity, sees: false, retargetAt: 0,
        role: [...r.units.values()].some(unit => unit.role === 'chase') ? 'cut' : 'chase' });
      incident.unitIds.push(id);
      if (incident.state === 'reported') {
        transition(incident, 'dispatched', now);
        emit(INCIDENT_EVENTS.dispatched, eventDetail(incident, now));
      }
    }
  }

  for (const unit of r.units.values()) {
    if (now >= unit.retargetAt) {
      unit.retargetAt = now + config.retarget;
      // The chasing unit follows the suspect's predicted path, the second one cuts in further ahead.
      const aim = tracked ? r.aim[unit.engaged ? 'chase' : unit.role] : r.lastKnown;
      world.retargetUnit(unit.id, aim, { incidentId: incident.id, engaged: unit.engaged });
    }
    if (!unit.position) continue;
    const engaged = unit.distance <= config.engageRange && (unit.sees || unit.distance <= 12);
    if (engaged && !unit.engaged) {
      unit.engaged = true;
      emit(INCIDENT_EXTRA_EVENTS.unitArrived, eventDetail(incident, now, { unitId: unit.id, distance: unit.distance }));
    }
  }
  const engagedUnits = [...r.units.values()].filter(unit => unit.engaged && unit.position);
  if (incident.state === 'dispatched' && engagedUnits.length) {
    transition(incident, 'pursuit', now);
    emit(INCIDENT_EVENTS.pursuit, eventDetail(incident, now));
  }
  if (incident.state === 'pursuit') {
    const outcome = entry.mode === 'vehicle'
      ? stepVehicleSuspect(entry, suspect, engagedUnits, { world, rng, now, dt, config, emit })
      : stepFootSuspect(entry, suspect, [...r.units.values()], { world, now, config });
    if (outcome) return outcome;
  }

  if (incident.state === 'dispatched' || incident.state === 'pursuit') {
    // Escaping takes a sustained loss of sight, never just distance.
    const lost = now - r.lastSeen;
    if (lost > config.escapeAfter) return 'escaped';
    if (flat(view, at) > (config.range ?? 175) && lost > config.outOfRangeLost) return 'escaped';
  }
  if (now - incident.times.reported > config.maxAge) {
    r.endReason = 'expired';
    return incident.state === 'pursuit' ? 'escaped' : 'abandoned';
  }
  return null;
}

function stepVehicleSuspect(entry, suspect, engaged, { world, rng, now, dt, config, emit }) {
  const { incident, r } = entry;
  const near = engaged.filter(unit => unit.distance <= config.boxRange);
  if (!r.haltedAt) {
    const stopped = physicalStop(entry, suspect, near, { world, now, config });
    // Two units alongside box the car in; a single unit has to hold a tight PIT position. A heavy suspect (a truck) is never
    // PIT-ed by a lone car: it takes two units, or it has to be stuck in traffic.
    const pit = !suspect.heavy && near.some(unit => unit.distance <= config.pitRange);
    // A suspect wedged in traffic (queue, signal) is caught by a single unit on its tail as well.
    const stuck = suspect.speed <= config.stuckSpeed && near.length >= 1;
    const rate = r.maneuver ? 0 : near.length >= 2 ? 2 : pit || stuck ? 1 : 0;
    r.box = rate ? r.box + dt * rate : Math.max(0, r.box - dt * 0.5);
    if (stopped || r.box >= config.boxSeconds) {
      world.haltCar(incident.suspectVehicleId, config.haltSeconds);
      r.haltedAt = now;
      r.stopMethod = stopped ?? (near.length >= 2 ? 'box' : 'pit');
      incident.phase = 'stopped';
      emit(INCIDENT_EXTRA_EVENTS.suspectStopped, eventDetail(incident, now, { method: r.stopMethod }));
    }
    return null;
  }
  if (suspect.speed > config.stopSpeed) return null;
  if (!r.officers.size && r.officerTries < config.officerRetry && engaged.length && now - r.haltedAt > 0.4) {
    const unit = [...engaged].sort((a, b) => a.distance - b.distance)[0];
    r.officerTries++;
    const officer = world.deployOfficer(unit.id, suspect.position, config.officerSpeed);
    if (officer) r.officers.set(unit.id, officer);
  }
  let arrived = false;
  for (const [unitId, id] of r.officers) {
    const officer = world.person(id);
    if (!officer?.alive) { r.officers.delete(unitId); continue; }
    world.walkTo(id, suspect.position, config.officerSpeed);
    arrived ||= flat(officer.position, suspect.position) <= config.arrestRange;
  }
  if (!r.officers.size && engaged.length && r.officerTries >= config.officerRetry) {
    // No officer rig available: the unit alongside the car makes the arrest.
    r.noOfficerSince ??= now;
    arrived = now - r.noOfficerSince > config.noOfficerArrest && engaged.some(unit => unit.distance < 9);
  }
  if (!arrived) return null;
  if (r.bailed || rng.chance(config.surrender)) return 'arrested';
  const actor = world.bailOut(incident.suspectVehicleId, { from: [...r.officers.values()][0] ?? null });
  if (!actor) return 'arrested';
  toFoot(entry, actor, now, config, emit, 'bailed');
  return null;
}

// The physical version of the stop: the world drives the units into the suspect (PIT for one unit, box for two) and reports
// how it went. While it runs the state machine waits; a failed or overdue attempt, or a world that cannot do it (low tier, cars
// without bodies), leaves the stop to the state machine. Returns the method once the physical stop worked.
function physicalStop(entry, suspect, near, { world, now, config }) {
  const { incident, r } = entry;
  if (!world.startManeuver || r.physicalDone) return null;
  if (r.maneuver) {
    const state = world.maneuverState(incident.suspectVehicleId);
    const kind = r.maneuver.kind;
    if (state?.state === 'success') {
      world.endManeuver(incident.suspectVehicleId);
      r.maneuver = null;
      r.physicalDone = true;
      return kind;
    }
    if (state?.state === 'active' && now - r.maneuver.since < config.physicalSeconds) return null;
    world.endManeuver(incident.suspectVehicleId);
    r.maneuver = null;
    r.physicalDone = true;
    return null;
  }
  const units = near.filter(unit => unit.distance <= config.physicalRange);
  if (!units.length || suspect.speed < config.physicalMinSpeed || suspect.disabled) return null;
  // With a second unit on its way a lone PIT waits a few seconds for it to arrive and box instead.
  r.physicalSince ??= now;
  if (units.length < 2 && r.units.size >= 2 && now - r.physicalSince < config.boxWaitSeconds) return null;
  const kind = units.length >= 2 ? 'box' : suspect.heavy ? null : 'pit';
  if (kind && world.startManeuver(kind, incident.suspectVehicleId, units.map(unit => unit.id))) r.maneuver = { kind, since: now };
  return null;
}

// The suspect leaves the car and runs: after a failed stop, or because the car was disabled.
function toFoot(entry, actor, now, config, emit, reason) {
  const { incident, r } = entry;
  r.bailed = true;
  incident.suspectActorId = actor;
  incident.phase = 'foot';
  entry.mode = 'foot';
  startFoot(entry, now, config);
  emit(INCIDENT_EXTRA_EVENTS.footChase, eventDetail(incident, now, { reason, actorId: actor }));
}

// A suspect car that was shot out or otherwise disabled brakes to a stop, then the driver bails and runs: the
// incident turns into a foot chase instead of ending with the car. Returns true once the hand-over happened.
export function stepDisabled(entry, { world, now, emit, config = RESPONSE }) {
  const { incident, r } = entry;
  if (entry.mode !== 'vehicle' || r.bailed || incident.state === 'planned' || incident.state === 'resolved') return false;
  const car = world.car(incident.suspectVehicleId);
  if (!car?.disabled || car.alive === false) return false;
  r.disabledAt ??= now;
  if ((car.speed ?? 0) > config.disabledSpeed && now - r.disabledAt < config.disabledBail) return false;
  const actor = world.bailOut(incident.suspectVehicleId, { from: null, disabled: true });
  if (!actor) {
    // No rig to run with: the stranded car counts as halted and the arrest goes on as for a boxed car.
    r.haltedAt ??= now;
    incident.phase = 'stopped';
    return false;
  }
  toFoot(entry, actor, now, config, emit, 'disabled');
  return true;
}

function stepFootSuspect(entry, suspect, units, { world, now, config }) {
  const { r } = entry;
  for (const unit of units) {
    if (r.officers.size >= config.maxOfficers) break;
    if (r.officers.has(unit.id) || !unit.position || unit.distance > config.deployRange) continue;
    const officer = world.deployOfficer(unit.id, suspect.position, config.officerSpeed);
    if (officer) r.officers.set(unit.id, officer);
  }
  let caught = false;
  for (const [unitId, id] of r.officers) {
    const officer = world.person(id);
    if (!officer?.alive) { r.officers.delete(unitId); continue; }
    world.walkTo(id, suspect.position, config.officerSpeed);
    caught ||= flat(officer.position, suspect.position) <= config.arrestRange;
  }
  if (!caught) {
    // A car that pins the suspect against the kerb ends the chase.
    caught = units.some(unit => unit.position && unit.distance < config.carCatch);
  }
  return caught ? 'arrested' : null;
}

// Suspect evasion shared by every behaviour: drive away or run, away from the police.
export function evade(entry, { world, now, config = RESPONSE }) {
  const { incident, r } = entry;
  if (now < r.nextEvade || r.haltedAt && entry.mode === 'vehicle' || r.surrendered) return;
  if (entry.mode === 'foot' && now - r.footSince > r.runLimit) {
    r.surrendered = true;
    world.surrender(incident.suspectActorId);
    return;
  }
  r.nextEvade = now + config.evadeEvery;
  let from = incident.position;
  let best = Infinity;
  for (const unit of r.units.values()) {
    if (unit.position && unit.distance < best) { best = unit.distance; from = unit.position; }
  }
  if (entry.mode === 'vehicle') {
    // A disabled car cannot drive off any more.
    if (!world.car(incident.suspectVehicleId)?.disabled) world.routeCar(incident.suspectVehicleId, { awayFrom: from, rng: entry.rng });
  } else world.flee(incident.suspectActorId, from);
}
