import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity } from '../src/game/city/generate.js';
import { CITY_LOOP_RULES, createCityTelemetry, summarizeIncidents } from '../src/game/city-loop.js';

const counts = () => ({ bodies: 10, objects: 20 });
const actor = { id: 'a', kind: 'car', generation: 1, pos: [0, 0, 0],
  state: 'wait-gate', vehicle: true, speed: 0, moving: false, rotation: [0] };

test('city watchdog exempts traffic waits and records one stuck episode with bounded history', () => {
  const telemetry = createCityTelemetry(generateCity());
  for (let t = 0; t <= 25; t += 0.25) {
    const sample = t < 12 ? actor : { ...actor, state: 'moving', moving: true };
    telemetry.sampleFrame(t, () => [sample], counts, 'LOW');
  }
  const anomalies = telemetry.drain().events.filter(event => event.type === 'anomaly');
  assert.equal(anomalies.length, 1);
  assert.equal(anomalies[0].extra.rule, 'stuck');
  assert.equal(anomalies[0].extra.history.length, 40);
  assert.equal(anomalies[0].t, 22);
});

test('city watchdog distinguishes a recycled pedestrian from a teleport and accepts incident events', () => {
  const telemetry = createCityTelemetry(generateCity());
  telemetry.sampleFrame(0, () => [actor], counts, 'MEDIUM');
  telemetry.sampleFrame(0.25, () => [{ ...actor, generation: 2, pos: [48, 0, 48] }], counts, 'MEDIUM');
  telemetry.sampleFrame(0.5, () => [{ ...actor, generation: 2, pos: [96, 0, 96] }], counts, 'MEDIUM');
  telemetry.hostEvent('incident:opened', { incidentId: 'incident-2', pos: [48, 0, 48] });
  telemetry.sampleFrame(151, () => [], counts, 'MEDIUM');
  const records = telemetry.drain().events.filter(event => event.type === 'anomaly');
  assert.deepEqual(records.map(event => [event.agentId, event.extra.rule, event.extra.severity]),
    [['a', 'teleport', 'hard'], ['incident-2', 'incident-timeout', 'soft']]);
});

test('incident unit arrival and resolution clear their watchdog timers', () => {
  const telemetry = createCityTelemetry(generateCity());
  telemetry.sampleFrame(0, () => [], counts, 'LOW');
  telemetry.hostEvent('crime:committed', { incidentId: 'incident-1', suspectId: 'npc' });
  telemetry.hostEvent('incident:dispatched', { incidentId: 'incident-1', unitIds: ['unit-1', 'unit-2'] });
  telemetry.hostEvent('incident:unit-arrived', { incidentId: 'incident-1', unitId: 'unit-1' });
  telemetry.sampleFrame(95, () => [], counts, 'LOW');
  telemetry.hostEvent('incident:resolved', { incidentId: 'incident-1', unitIds: ['unit-1', 'unit-2'] });
  telemetry.sampleFrame(160, () => [], counts, 'LOW');
  assert.deepEqual(telemetry.drain().events.filter(event => event.type === 'anomaly')
    .map(event => [event.agentId, event.extra.rule]), [['unit-2', 'dispatch-timeout']]);
});

test('an abandoned incident that followed a pursuit is a soft, rated anomaly; other abandons are not', () => {
  const telemetry = createCityTelemetry(generateCity());
  telemetry.sampleFrame(0, () => [], counts, 'MEDIUM');
  const base = { suspectId: 'npc', type: 'carjack', variant: 'traffic', position: [1, 0, 2] };
  for (const incidentId of ['incident-1', 'incident-2']) telemetry.hostEvent('crime:committed', { ...base, incidentId });
  telemetry.hostEvent('incident:pursuit', { ...base, incidentId: 'incident-1' });
  telemetry.hostEvent('incident:resolved', { ...base, incidentId: 'incident-1', outcome: 'abandoned', reason: 'suspect-gone' });
  telemetry.hostEvent('incident:resolved', { ...base, incidentId: 'incident-2', outcome: 'abandoned', reason: 'unreported' });
  const found = telemetry.drain().events.filter(event => event.type === 'anomaly');
  assert.equal(found.length, 1);
  assert.equal(found[0].agentId, 'incident-1');
  assert.equal(found[0].extra.rule, 'abandoned-after-pursuit');
  assert.equal(found[0].extra.severity, 'soft');
  assert.equal(found[0].extra.variant, 'traffic');
  assert.equal(found[0].extra.reason, 'suspect-gone');
  assert.ok(CITY_LOOP_RULES.rates['abandoned-after-pursuit'] > 0 && !CITY_LOOP_RULES.hardRules.includes('abandoned-after-pursuit'));
});

test('incident events carry the variant and method, and the outcome mix splits by type and variant', () => {
  const telemetry = createCityTelemetry(generateCity());
  telemetry.sampleFrame(0, () => [], counts, 'MEDIUM');
  const run = (incidentId, type, variant, steps) => {
    const base = { incidentId, suspectId: `s-${incidentId}`, type, variant, position: [0, 0, 0] };
    telemetry.hostEvent('crime:committed', base);
    for (const [name, extra] of steps) telemetry.hostEvent(name, { ...base, ...extra });
  };
  run('i1', 'carjack', 'traffic', [['incident:pursuit'], ['incident:suspect-stopped', { method: 'box' }],
    ['incident:resolved', { outcome: 'arrested' }]]);
  run('i2', 'carjack', 'traffic', [['incident:foot-chase', { reason: 'disabled' }], ['incident:resolved', { outcome: 'arrested' }]]);
  run('i3', 'carjack', 'parked', [['incident:dispatched'], ['incident:resolved', { outcome: 'abandoned', reason: 'suspect-gone' }]]);
  run('i4', 'mugging', null, [['incident:resolved', { outcome: 'escaped' }]]);
  run('i5', 'carjack', 'parked', [['incident:pursuit'], ['incident:resolved', { outcome: 'abandoned', reason: 'expired' }]]);
  telemetry.hostEvent('city:parked-refilled', { id: 'aster-11', slot: 2, position: { x: 4, z: 5 } });
  const events = telemetry.drain().events;
  const stopped = events.find(event => event.type === 'incident:suspect-stopped');
  assert.deepEqual([stopped.extra.variant, stopped.extra.method, stopped.extra.crimeType], ['traffic', 'box', 'carjack']);
  const summary = summarizeIncidents(events);
  assert.deepEqual(summary.committed, { 'carjack/traffic': 2, 'carjack/parked': 2, mugging: 1 });
  assert.deepEqual(summary.outcomes, { 'carjack/traffic': { arrested: 2 }, 'carjack/parked': { abandoned: 2 }, mugging: { escaped: 1 } });
  assert.deepEqual(summary.stopped, { 'carjack/traffic': { box: 1 } });
  assert.deepEqual(summary.footChase, { 'carjack/traffic': { disabled: 1 } });
  assert.deepEqual(summary.abandoned, { afterPursuit: 1, afterDispatch: 1, reasons: { 'suspect-gone': 1, expired: 1 } });
  assert.equal(summary.pursued, 2);
  assert.equal(summary.parkedRefilled, 1);
});
