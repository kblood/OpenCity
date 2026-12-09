import { createEventBus } from '../vendor/extensions/host/events.js';

export const CITY_LOOP_RULES = {
  sampleSeconds: 0.25, // Four samples per second, including invisible agents.
  historySamples: 40,
  belowGround: -0.75,
  buildingInset: 0.35, // Ignore wall contacts; check the centre of the agent.
  teleportSlack: 5, teleportCarSpeed: 43, teleportFootSpeed: 10,
  stuckSeconds: 10, stuckDistance: 1.2,
  stateSeconds: 85, flippedSeconds: 8,
  overlapDistance: 1.35, overlapSeconds: 2,
  roadwaySeconds: 3,
  dispatchSeconds: 90, // A unit can sit through multiple signal phases en route.
  pursuitSeconds: 150, incidentSeconds: 150,
  // Absolute growth allowances above the warmed scene, including transient actors and effects.
  growth: { HIGH: [180, 4000], MEDIUM: [120, 3000], LOW: [80, 2000], MINIMAL: [55, 1500] },
  hardRules: ['nonfinite', 'below-ground', 'inside-building', 'teleport', 'bodies-drift', 'objects-drift'],
  // Episodes per observed agent-hour. Zero-exposure rules remain visible in the report.
  rates: { stuck: 12, 'state-duration': 12, flipped: 1, overlap: 6, roadway: 5,
    'dispatch-timeout': 4, 'pursuit-timeout': 2, 'incident-timeout': 2,
    // An incident that reached a pursuit but ended 'abandoned' (the suspect or car vanished, or nobody closed it): rare and
    // soft. Per incident-hour: one in a five-minute window (about 0.1 incident-hours) stays within the limit, a recurrence fails.
    'abandoned-after-pursuit': 8 },
};

const incidentGroup = (type, variant) => type ? variant ? `${type}/${variant}` : type : 'unknown';
const bump = (table, key, sub) => {
  table[key] ??= {};
  table[key][sub] = (table[key][sub] ?? 0) + 1;
};

// Outcome mix of the incidents in an event stream, split by type and variant (carjack/traffic, carjack/parked, mugging).
export function summarizeIncidents(events) {
  const kinds = new Map(), committed = {}, outcomes = {}, stopped = {}, footChase = {};
  const out = { committed, outcomes, stopped, footChase, pursued: 0, abandoned: { afterPursuit: 0, afterDispatch: 0, reasons: {} },
    parkedRefilled: 0 };
  const pursuits = new Set(), dispatched = new Set();
  const incidents = events.filter(event => event.type.startsWith('incident:') || event.type === 'crime:committed');
  for (const event of incidents) {
    const { incidentId, crimeType, variant } = event.extra;
    if (incidentId != null && crimeType && !kinds.has(incidentId)) kinds.set(incidentId, incidentGroup(crimeType, variant));
  }
  for (const event of incidents) {
    const id = event.extra.incidentId ?? event.agentId;
    const key = kinds.get(id) ?? incidentGroup(event.extra.crimeType, event.extra.variant);
    if (event.type === 'crime:committed') committed[key] = (committed[key] ?? 0) + 1;
    if (event.type === 'incident:pursuit' && !pursuits.has(id)) { pursuits.add(id); out.pursued++; }
    if (event.type === 'incident:dispatched') dispatched.add(id);
    if (event.type === 'incident:suspect-stopped') bump(stopped, key, event.extra.method ?? 'unknown');
    if (event.type === 'incident:foot-chase') bump(footChase, key, event.extra.reason ?? 'unknown');
    if (event.type !== 'incident:resolved') continue;
    const outcome = event.extra.outcome ?? 'unknown';
    bump(outcomes, key, outcome);
    if (outcome !== 'abandoned') continue;
    if (pursuits.has(id)) out.abandoned.afterPursuit++;
    else if (dispatched.has(id)) out.abandoned.afterDispatch++;
    const reason = event.extra.reason ?? 'unknown';
    out.abandoned.reasons[reason] = (out.abandoned.reasons[reason] ?? 0) + 1;
  }
  out.parkedRefilled = events.filter(event => event.type === 'city:parked-refilled').length;
  return out;
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const point = p => Array.isArray(p) ? [...p] : p ? [p.x, p.y ?? 0, p.z] : null;

export function createCityTelemetry(city) {
  const rules = CITY_LOOP_RULES;
  const bus = createEventBus();
  const ring = new Array(32768);
  const agents = new Map(), pending = new Map(), pursued = new Set();
  const buildings = [...city.blocks, ...(city.districtBlocks ?? [])].flatMap(block => block.buildings);
  const roads = city.roadCoordinates ?? { x: city.coordinates, z: city.coordinates };
  const roadHalf = city.grid.roadWidth / 2 - 0.45;
  let written = 0, read = 0, origin, t = 0, lastSample = -Infinity, baseline;
  let lastFrame, frameTimes = [];
  const drift = new Set();
  bus.on('record', event => { ring[written++ % ring.length] = event; });

  function emit(type, { agentId = null, kind = null, state = null, pos = null, extra = {} } = {}) {
    bus.emit('record', { t, type, agentId, kind, state, pos, extra });
  }

  function hostEvent(type, detail = {}) {
    if (!/^(police|wanted|crime|incident):/.test(type) && !['traffic:trip', 'traffic:despawned', 'city:parked-refilled'].includes(type)) return;
    if (type === 'police:siren') return;
    const { id, incidentId, suspectId, agentId = suspectId ?? id, state, reason, stars, distance, goal,
      role, position, pos = position, type: crimeType, variant, method, outcome, victimId, unitId, unitIds } = detail;
    const kind = detail.kind ?? (type.startsWith('incident:') ? 'incident' :
      /^(police|wanted):/.test(type) ? 'police' :
      type.startsWith('crime:') ? 'criminal' : role && role !== 'civilian' ? 'police' : 'car');
    const key = type.startsWith('incident:') ? incidentId ?? agentId : agentId;
    emit(type, { agentId: key, kind, state, pos: point(pos), extra: {
      ...detail.extra, incidentId, reason, stars, distance, goal, crimeType, variant, method, outcome, suspectId, victimId, unitId, unitIds,
    } });
    const incidentKey = incidentId ?? key;
    if (['crime:committed', 'incident:opened'].includes(type) && incidentKey != null && !pending.has(incidentKey)) {
      pending.set(incidentKey, { t, kind: 'incident', rule: 'incident-timeout', pos: point(pos), actorId: suspectId });
    }
    if (type === 'incident:dispatched') {
      for (const id of unitIds ?? []) {
        pending.set(id, { t, kind: 'police', rule: 'dispatch-timeout', pos: point(pos) });
      }
    }
    const pursuitKey = `pursuit:${incidentKey}`;
    if (type === 'incident:pursuit' && !pending.has(pursuitKey)) {
      pending.set(pursuitKey, { t, kind: 'police', rule: 'pursuit-timeout', pos: point(pos), actorId: suspectId });
    }
    if (type === 'incident:pursuit') pursued.add(incidentKey);
    if (type === 'incident:resolved' && outcome === 'abandoned' && pursued.has(incidentKey)) {
      const history = agents.get(suspectId)?.history ?? [];
      anomaly('abandoned-after-pursuit', 'soft', { id: incidentKey, kind: 'incident', state: type,
        pos: history.at(-1)?.pos ?? point(pos) }, history, { incidentId: incidentKey, crimeType, variant, reason, suspectId, unitIds });
    }
    if (['incident:closed', 'incident:resolved', 'incident:cancelled'].includes(type)) {
      pursued.delete(incidentKey);
      pending.delete(incidentKey);
      pending.delete(pursuitKey);
      for (const id of unitIds ?? []) pending.delete(id);
    }
    if (type === 'police:dispatched' && key != null) {
      pending.set(key, { t, kind, rule: 'dispatch-timeout', pos: point(pos) });
    }
    if (type === 'police:arrived' || type === 'police:resolved') pending.delete(key);
    if (type === 'incident:unit-arrived' || type === 'incident:unit-released') pending.delete(unitId);
    if (type === 'wanted:state' && state === 'pursuit' && !pending.has('pursuit')) {
      pending.set('pursuit', { t, kind, rule: 'pursuit-timeout' });
    }
    if (type === 'wanted:escaped' || type === 'wanted:stars' && stars === 0) pending.delete('pursuit');
  }

  function anomaly(rule, severity, sample, history, extra) {
    const { id, kind, state, pos } = sample;
    emit('anomaly', { agentId: id, kind, state, pos, extra: { rule, severity, history: [...history], ...extra } });
  }

  function sampleFrame(now, readAgents, counts, tier) {
    origin ??= now;
    t = now - origin;
    if (lastFrame !== undefined) frameTimes.push(1000 * (now - lastFrame));
    lastFrame = now;
    if (t - lastSample < rules.sampleSeconds) return;
    const dt = Number.isFinite(lastSample) ? t - lastSample : 0;
    lastSample = t;
    const samples = [...readAgents()];
    const ids = new Set(samples.map(sample => sample.id));
    const cars = samples.filter(sample => sample.kind !== 'pedestrian' && sample.vehicle);
    for (const [id, record] of agents) {
      if (ids.has(id)) continue;
      emit('agent:despawn', { agentId: id, kind: record.kind });
      agents.delete(id);
    }
    const exposure = {};
    for (const sample of samples) {
      const { id, kind, state, speed, rotation, generation, moving, crossing, flipped, vehicle } = sample;
      const pos = [...sample.pos];
      let record = agents.get(id);
      if (!record || record.generation !== generation) {
        record = { generation, kind, history: [], checks: new Map(), since: t, anchor: pos, progress: t };
        agents.set(id, record);
        emit('agent:spawn', { agentId: id, kind, state, pos, extra: { generation } });
      } else if (record.kind !== kind) {
        emit('agent:role', { agentId: id, kind, state, pos, extra: { generation, from: record.kind } });
        record.kind = kind;
      }
      const previous = record.history.at(-1);
      const current = { t, pos, speed, state, ...sample.extra };
      record.history.push(current);
      if (record.history.length > rules.historySamples) record.history.shift();
      exposure[kind] = (exposure[kind] ?? 0) + 1;
      if (previous && state !== previous.state) {
        record.since = t;
        emit('agent:state', { agentId: id, kind, state, pos, extra: { from: previous.state } });
      }
      const check = (rule, bad, seconds = 0, severity = 'soft') => {
        if (!bad) { record.checks.delete(rule); return; }
        if (!record.checks.has(rule)) record.checks.set(rule, t);
        const since = record.checks.get(rule);
        if (Number.isFinite(since) && t - since >= seconds) {
          anomaly(rule, severity, sample, record.history);
          record.checks.set(rule, -Infinity);
        }
      };
      check('nonfinite', ![...pos, ...rotation, speed].every(Number.isFinite), 0, 'hard');
      check('below-ground', pos[1] < rules.belowGround, 0, 'hard');
      check('inside-building', buildings.some(b =>
        Math.abs(pos[0] - b.x) < b.width / 2 - rules.buildingInset &&
        Math.abs(pos[2] - b.z) < b.depth / 2 - rules.buildingInset &&
        pos[1] >= -0.1 && pos[1] < b.height + city.grid.curb), 0, 'hard');
      check('teleport', previous && distance(pos, previous.pos) >
        rules.teleportSlack + dt * (vehicle ? rules.teleportCarSpeed : rules.teleportFootSpeed), 0, 'hard');
      if (!moving || !record.moving || distance(pos, record.anchor) >= rules.stuckDistance) {
        record.anchor = pos;
        record.progress = t;
      }
      record.moving = moving;
      check('stuck', moving && t - record.progress >= rules.stuckSeconds);
      // A long productive cruise or walk is normal; flag a static active state.
      check('state-duration', moving && t - record.progress >= rules.stuckSeconds && t - record.since >= rules.stateSeconds);
      check('flipped', flipped, rules.flippedSeconds);
      check('overlap', vehicle && cars.some(other => other.id > id && distance(pos, other.pos) < rules.overlapDistance),
        rules.overlapSeconds);
      const road = !vehicle && !crossing && !sample.intentionalRoadUse &&
        (roads.x.some(x => Math.abs(pos[0] - x) < roadHalf) || roads.z.some(z => Math.abs(pos[2] - z) < roadHalf));
      check('roadway', road, rules.roadwaySeconds);
      emit('agent:sample', { agentId: id, kind, state, pos, extra: { speed, generation, ...sample.extra } });
    }
    for (const [id, task] of pending) {
      const limit = { 'dispatch-timeout': rules.dispatchSeconds, 'pursuit-timeout': rules.pursuitSeconds,
        'incident-timeout': rules.incidentSeconds }[task.rule];
      if (!task.reported && t - task.t >= limit) {
        const history = agents.get(task.actorId ?? id)?.history ?? [];
        anomaly(task.rule, 'soft', { id, kind: task.kind, pos: history.at(-1)?.pos ?? task.pos }, history);
        task.reported = true;
      }
    }
    const stats = counts();
    baseline ??= stats;
    const [bodyGrowth, objectGrowth] = rules.growth[tier];
    for (const [key, cap] of [['bodies', bodyGrowth], ['objects', objectGrowth]]) {
      if (stats[key] <= baseline[key] + cap) drift.delete(key);
      else if (!drift.has(key)) {
        drift.add(key);
        anomaly(`${key}-drift`, 'hard', { id: 'city', kind: 'city' }, [], { count: stats[key], cap: baseline[key] + cap });
      }
    }
    emit('city:sample', { extra: { dt, exposure, ...stats, frameTimes } });
    frameTimes = [];
  }

  return { hostEvent, sampleFrame, emit, on: listener => bus.on('record', listener),
    drain() {
      const dropped = Math.max(0, written - read - ring.length);
      read += dropped;
      const events = [];
      while (read < written) events.push(ring[read++ % ring.length]);
      return { dropped, events };
    },
  };
}
