import { SIMULATION_TIERS } from '../scheduler/index.js';
import { BEHAVIORS } from './behaviors.js';
import { CRIME_QUALITY, UNITS_WANTED, allocateUnits } from './dispatch.js';
import { createDirector } from './director.js';
import { INCIDENT_EVENTS, INCIDENT_EXTRA_EVENTS, INCIDENT_SEVERITY, createIncident, eventDetail, snapshot, transition } from './incident.js';
import { RESPONSE, createResponse, evade, startFoot, stepDisabled, stepResponse } from './response.js';
import { createCrimeRng } from './rng.js';

export * from './behaviors.js';
export * from './dispatch.js';
export * from './director.js';
export * from './incident.js';
export * from './response.js';
export * from './rng.js';

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const HISTORY = 24;

// Ambient crime. `world` is injected (see docs/AMBIENT_CRIME.md for the contract), so the
// whole system runs without three.js. Nothing here touches the player's wanted state.
export function createCrimeSystem({ world, emit = () => {}, seed = 1, rate = 1, quality = 'MEDIUM', config = {},
  director: directorOptions = {} } = {}) {
  if (!world) throw new TypeError('createCrimeSystem needs a world');
  const settings = { ...RESPONSE, range: 175, ...config };
  const rng = createCrimeRng(seed);
  const director = createDirector({ rng: rng.fork('director'), rate, ...directorOptions });
  const active = new Map(), history = [];
  let sequence = 0, now = 0, tier = quality;
  const counts = { started: 0, committed: 0, resolved: 0, cancelled: 0, failedStarts: 0, outcomes: {} };

  function start(type, { seed: incidentSeed, near, variant } = {}) {
    const behavior = BEHAVIORS[type];
    if (!behavior) return { error: `Unknown incident type: ${type}` };
    const seedValue = incidentSeed ?? Math.floor(rng.next() * 2 ** 32);
    const local = createCrimeRng(seedValue);
    const plan = behavior.begin({ world, rng: local, near, variant, now, config: settings });
    if (!plan) {
      counts.failedStarts++;
      return { error: 'No valid target for this incident type' };
    }
    const incident = createIncident({ id: `incident-${++sequence}`, type, seed: seedValue, now, suspectId: plan.suspectId,
      victimId: plan.victimId ?? null, position: plan.position });
    incident.victimVehicleId = plan.victimVehicleId ?? null;
    incident.variant = plan.variant ?? null;
    const entry = { incident, behavior, data: plan.data, rng: local, mode: 'approach', r: createResponse(now, plan.position),
      witnesses: [], committedAt: null, reportPending: null };
    active.set(incident.id, entry);
    counts.started++;
    return { id: incident.id };
  }

  function commit(entry, extra = {}) {
    const { incident } = entry;
    if (incident.state !== 'planned') return;
    if (extra.victimId !== undefined) incident.victimId = extra.victimId;
    if (extra.position) incident.position = { x: extra.position.x, y: extra.position.y ?? 0, z: extra.position.z };
    transition(incident, 'committed', now);
    entry.committedAt = now;
    entry.r.lastSeen = now;
    entry.r.lastKnown = { x: incident.position.x, z: incident.position.z };
    counts.committed++;
    // Same witness logic the player's crimes use: nearby people with line of sight, the victim included.
    const list = [...world.witnesses(incident.position, incident.victimId)];
    if (incident.victimId && !list.some(witness => witness.id === incident.victimId)) {
      list.push({ id: incident.victimId, delay: 2.05 });
    }
    // A broken-in car has no driver to call it in: its alarm (or the owner) does, a few seconds later.
    if (extra.alarm) list.push({ id: `alarm-${incident.id}`, delay: entry.rng.range(...extra.alarm), official: true });
    entry.witnesses = list.filter(witness => witness?.id != null).sort((a, b) => a.delay - b.delay);
    if (entry.witnesses[0]) world.reportWitness(entry.witnesses[0].id, now + entry.witnesses[0].delay);
    emit(INCIDENT_EVENTS.committed, eventDetail(incident, now));
  }

  function stepReport(entry) {
    const { incident } = entry;
    while (entry.witnesses.length) {
      const witness = entry.witnesses[0];
      if (now < entry.committedAt + witness.delay) return;
      entry.witnesses.shift();
      if (!witness.official && !world.validWitness(witness.id)) continue;
      incident.reportedBy = witness.id;
      transition(incident, 'reported', now);
      emit(INCIDENT_EVENTS.reported, eventDetail(incident, now, { witnessId: witness.id }));
      return;
    }
    // Nobody saw or survived to call it in.
    if (now - entry.committedAt > settings.reportDeadline) finish(entry, 'abandoned', 'unreported');
  }

  // `reason` says why an incident ended 'abandoned' (additive on incident:resolved): unreported, suspect-gone, expired, cancelled, shutdown.
  function finish(entry, outcome, reason = null) {
    const { incident } = entry;
    if (incident.state === 'resolved') return;
    if (incident.state === 'planned') return cancel(entry, outcome);
    incident.outcome = outcome;
    transition(incident, 'resolved', now);
    active.delete(incident.id);
    counts.resolved++;
    counts.outcomes[outcome] = (counts.outcomes[outcome] ?? 0) + 1;
    history.push(snapshot(incident));
    if (history.length > HISTORY) history.shift();
    world.endIncident(snapshot(incident), { outcome, officers: [...entry.r.officers.values()], units: [...entry.r.units.keys()],
      vehicleId: incident.suspectVehicleId, actorId: incident.suspectActorId, victimId: incident.victimId });
    emit(INCIDENT_EVENTS.resolved, eventDetail(incident, now, outcome === 'abandoned' ? { reason: reason ?? entry.r.endReason ?? 'unknown' } : {}));
  }

  function cancel(entry, reason) {
    const { incident } = entry;
    if (!active.delete(incident.id)) return;
    counts.cancelled++;
    incident.phase = 'cancelled';
    history.push(snapshot(incident));
    if (history.length > HISTORY) history.shift();
    world.endIncident(snapshot(incident), { outcome: null, cancelled: reason, officers: [], units: [],
      vehicleId: entry.data?.carId ?? null, actorId: incident.suspectActorId, victimId: incident.victimId });
    emit(INCIDENT_EXTRA_EVENTS.cancelled, eventDetail(incident, now, { reason }));
  }

  function step(entry, dt) {
    const { incident } = entry;
    if (flat(world.observer(), incident.position) > settings.range + 40 && entry.mode === 'approach') {
      return cancel(entry, 'out-of-range');
    }
    if (incident.state === 'committed') {
      stepReport(entry);
      if (incident.state === 'resolved') return;
    }
    if (entry.mode === 'approach') {
      const ctx = {
        incident, data: entry.data, world, rng: entry.rng, now, dt,
        commit: extra => commit(entry, extra),
        handoff(mode) {
          entry.mode = mode;
          incident.phase = mode === 'vehicle' ? 'drive' : 'foot';
          if (mode === 'foot') startFoot(entry, now, settings);
          if (incident.state === 'planned') commit(entry);
        },
        // Before the crime this is a quiet cancel. After it, the incident still has to close with an outcome.
        cancel: reason => incident.state === 'planned' ? cancel(entry, reason)
          : finish(entry, reason === 'suspect-down' ? 'suspect-killed' : 'abandoned', reason),
      };
      entry.behavior.step(ctx);
      return;
    }
    // A suspect car that was shot out or disabled becomes a foot chase, in any open state.
    if (entry.mode === 'vehicle') stepDisabled(entry, { world, now, emit, config: settings });
    if (incident.state === 'reported' || incident.state === 'dispatched' || incident.state === 'pursuit') {
      const outcome = stepResponse(entry, { world, rng: entry.rng, now, dt, grant: grants.get(incident.id) ?? 0, emit, config: settings });
      if (outcome) return finish(entry, outcome);
    } else if (incident.state === 'committed') {
      // Nobody has reported it yet: a suspect who died (any cause) still ends it as killed, a vanished one as abandoned.
      const suspect = entry.mode === 'vehicle' ? world.car(incident.suspectVehicleId) : world.person(incident.suspectActorId);
      if (!suspect) return finish(entry, 'abandoned', 'suspect-gone');
      if (suspect.alive === false) return finish(entry, 'suspect-killed');
    }
    evade(entry, { world, now, config: settings });
  }

  let grants = new Map();
  function plan() {
    const open = [...active.values()].filter(entry => entry.incident.state === 'reported' || entry.incident.state === 'dispatched' ||
      entry.incident.state === 'pursuit');
    const pool = world.policePool();
    const result = allocateUnits({
      capacity: pool.capacity, player: { demand: pool.playerDemand, held: pool.playerHeld },
      incidents: open.map(({ incident, r }) => ({ id: incident.id, severity: INCIDENT_SEVERITY[incident.type] ?? 1,
        createdAt: incident.times.created, held: r.units.size, want: UNITS_WANTED[incident.type] ?? 1 })),
    });
    grants = result.grants;
  }

  return {
    get active() { return active.size > 0; },
    get rate() { return director.rate; },
    setRate(value) { director.setRate(value); return director.rate; },
    setQuality(next) {
      if (!CRIME_QUALITY[next]) throw new RangeError(`Unknown crime quality: ${next}`);
      tier = next;
    },
    get quality() { return tier; },
    hz() { return active.size ? CRIME_QUALITY[tier].hz : 1; },
    trigger(type, options = {}) { return start(type, options); },
    tick(time, { running = true } = {}) {
      const dt = Math.min(0.5, Math.max(0, time - now));
      now = time;
      if (active.size) {
        plan();
        for (const entry of [...active.values()]) step(entry, dt);
      }
      const next = director.due(now, { quality: tier, running, open: active.size });
      if (next && start(next).error) director.failed(now);
    },
    incidents({ includeResolved = true } = {}) {
      return [...(includeResolved ? history : []), ...[...active.values()].map(({ incident }) => snapshot(incident))];
    },
    incident: id => {
      const entry = active.get(id);
      return entry ? snapshot(entry.incident) : history.find(item => item.id === id) ?? null;
    },
    // Called when something outside the system ends an incident, e.g. the player respawned.
    abandonAll() { for (const entry of [...active.values()]) finish(entry, 'abandoned', 'shutdown'); },
    stats() {
      return { ...counts, outcomes: { ...counts.outcomes }, open: active.size, rate: director.rate, quality: tier,
        cap: CRIME_QUALITY[tier].concurrent, nextAt: director.nextAt };
    },
    dispose() { this.abandonAll(); },
  };
}

export default function crimeExtension(options = {}) {
  let system;
  return { id: 'crime', quality: SIMULATION_TIERS,
    init(ctx) { system = createCrimeSystem({ ...options, emit: ctx.emit, quality: ctx.quality }); return system; },
    setQuality(tier) { system.setQuality(tier); },
    dispose() { system?.dispose(); } };
}
