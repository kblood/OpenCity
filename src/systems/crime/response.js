import { INCIDENT_EXTRA_EVENTS, transition, eventDetail, INCIDENT_EVENTS } from './incident.js';

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export const RESPONSE = Object.freeze({
  dispatchSpacing: 1.4, retarget: 1.2, trackWindow: 18, sightRange: 55, engageRange: 26, boxRange: 15, boxSeconds: 2.8,
  haltSeconds: 90, stopSpeed: 0.8, arrestRange: 2.1, surrender: 0.62, deployRange: 34, maxOfficers: 2,
  officerSpeed: 4.3, runSeconds: [14, 22], carCatch: 3, escapeAfter: 34, escapeRange: 60, noOfficerArrest: 3.5, maxAge: 125, evadeEvery: 3.4,
  officerRetry: 2, reportDeadline: 45,
});

export function createResponse(now, position) {
  return {
    units: new Map(), nextDispatch: 0, box: 0, haltedAt: null, officers: new Map(), officerTries: 0, nextEvade: 0,
    lastSeen: now, lastKnown: { x: position.x, z: position.z }, noOfficerSince: null, bailed: false, arrestedAt: null,
    footSince: null, runLimit: Infinity, surrendered: false,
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
    return car ? { position: car.position, speed: car.speed ?? 0, alive: car.alive !== false } : { gone: true };
  }
  const person = world.person(incident.suspectActorId);
  return person ? { position: person.position, speed: person.speed ?? 0, alive: person.alive } : { gone: true };
}

// One tick of police response for a reported incident. `grant` is the unit
// budget the shared pool allows this incident. Returns an outcome or null.
export function stepResponse(entry, { world, rng, now, dt, grant, emit, config = RESPONSE }) {
  const { incident, r } = entry;
  const suspect = suspectState(entry, world);
  if (suspect.gone) return 'abandoned';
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
  if (seen) {
    r.lastSeen = now;
    r.lastKnown = { x: at.x, z: at.z };
  } else if (now - incident.times.reported < config.trackWindow) {
    r.lastKnown = { x: at.x, z: at.z };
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
    const id = world.dispatchUnit(r.lastKnown, { incidentId: incident.id, avoid: view });
    if (id) {
      r.units.set(id, { id, engaged: false, position: null, distance: Infinity, sees: false, retargetAt: 0 });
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
      world.retargetUnit(unit.id, r.lastKnown);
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
      ? stepVehicleSuspect(entry, suspect, engagedUnits, { world, rng, now, dt, config })
      : stepFootSuspect(entry, suspect, [...r.units.values()], { world, now, config });
    if (outcome) return outcome;
  }

  if (incident.state === 'dispatched' || incident.state === 'pursuit') {
    const far = ![...r.units.values()].some(unit => unit.position && unit.distance < config.escapeRange);
    if (now - r.lastSeen > config.escapeAfter && far) return 'escaped';
    if (flat(view, at) > (config.range ?? 175)) return 'escaped';
  }
  if (now - incident.times.reported > config.maxAge) return 'abandoned';
  return null;
}

function stepVehicleSuspect(entry, suspect, engaged, { world, rng, now, dt, config }) {
  const { incident, r } = entry;
  const near = engaged.filter(unit => unit.distance <= config.boxRange);
  if (!r.haltedAt) {
    r.box = near.length ? r.box + dt * Math.min(2, near.length) : Math.max(0, r.box - dt * 0.5);
    if (r.box >= config.boxSeconds) {
      world.haltCar(incident.suspectVehicleId, config.haltSeconds);
      r.haltedAt = now;
      incident.phase = 'stopped';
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
  r.bailed = true;
  incident.suspectActorId = actor;
  incident.phase = 'foot';
  entry.mode = 'foot';
  startFoot(entry, now, config);
  return null;
}

function stepFootSuspect(entry, suspect, units, { world, now, config }) {
  const { incident, r } = entry;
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
  if (entry.mode === 'vehicle') world.routeCar(incident.suspectVehicleId, { awayFrom: from, rng: entry.rng });
  else world.flee(incident.suspectActorId, from);
}
