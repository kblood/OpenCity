import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity } from '../src/game/city/generate.js';
import { createCityTelemetry } from '../src/game/city-loop.js';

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
