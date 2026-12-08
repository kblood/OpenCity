// Incident model and state machine. Pure data: no world, no timers.
export const INCIDENT_TYPES = Object.freeze(['carjack', 'mugging']);
export const INCIDENT_STATES = Object.freeze(['planned', 'committed', 'reported', 'dispatched', 'pursuit', 'resolved']);
export const INCIDENT_OUTCOMES = Object.freeze(['arrested', 'escaped', 'suspect-killed', 'abandoned']);
export const INCIDENT_EVENTS = Object.freeze({
  committed: 'crime:committed',
  reported: 'incident:reported',
  dispatched: 'incident:dispatched',
  pursuit: 'incident:pursuit',
  resolved: 'incident:resolved',
});
// Extra events that never replace the five above.
export const INCIDENT_EXTRA_EVENTS = Object.freeze({
  cancelled: 'incident:cancelled',
  unitArrived: 'incident:unit-arrived',
  unitReleased: 'incident:unit-released',
  suspectStopped: 'incident:suspect-stopped',
  footChase: 'incident:foot-chase',
});
export const INCIDENT_SEVERITY = Object.freeze({ carjack: 2, mugging: 1 });

// An incident can close from any open state, otherwise it moves one step forward.
const NEXT = Object.freeze({
  planned: ['committed', 'resolved'],
  committed: ['reported', 'resolved'],
  reported: ['dispatched', 'resolved'],
  dispatched: ['pursuit', 'resolved'],
  pursuit: ['resolved'],
  resolved: [],
});

export function canTransition(from, to) { return NEXT[from]?.includes(to) ?? false; }

export function createIncident({ id, type, seed, now, suspectId = null, victimId = null, position }) {
  if (!INCIDENT_TYPES.includes(type)) throw new RangeError(`Unknown incident type: ${type}`);
  return {
    id, type, seed, variant: null, state: 'planned', phase: 'approach', outcome: null,
    suspectId, suspectActorId: suspectId, suspectVehicleId: null, victimId, victimVehicleId: null,
    position: { x: position.x, y: position.y ?? 0, z: position.z }, unitIds: [],
    times: { created: now, committed: null, reported: null, dispatched: null, pursuit: null, resolved: null },
    reportedBy: null,
  };
}

export function transition(incident, to, now) {
  if (!canTransition(incident.state, to)) throw new Error(`Illegal incident transition ${incident.state} → ${to} (${incident.id})`);
  incident.state = to;
  if (to !== 'planned') incident.times[to] = now;
  return incident;
}

const point = ({ x, y = 0, z }) => [x, y, z];

// The stable payload every incident event carries. Extra fields are additive only.
export function eventDetail(incident, now, extra = {}) {
  return {
    incidentId: incident.id, type: incident.type, state: incident.state, time: now,
    suspectId: incident.suspectId, victimId: incident.victimId, unitIds: [...incident.unitIds],
    position: point(incident.position), outcome: incident.outcome,
    suspectVehicleId: incident.suspectVehicleId, victimVehicleId: incident.victimVehicleId, variant: incident.variant, ...extra,
  };
}

export function snapshot(incident) {
  return {
    id: incident.id, type: incident.type, variant: incident.variant, state: incident.state, phase: incident.phase, outcome: incident.outcome,
    seed: incident.seed, suspectId: incident.suspectId, suspectActorId: incident.suspectActorId,
    suspectVehicleId: incident.suspectVehicleId, victimId: incident.victimId, victimVehicleId: incident.victimVehicleId,
    unitIds: [...incident.unitIds], position: point(incident.position), times: { ...incident.times },
    reportedBy: incident.reportedBy,
  };
}
