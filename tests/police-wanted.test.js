import assert from 'node:assert/strict';
import test from 'node:test';
import { createWantedSystem } from '../src/systems/wanted/index.js';

const blue = { id: 'blue-car', modelId: 'aster', paint: '#2d4664' };
const red = { id: 'red-car', modelId: 'aster', paint: '#ad4841' };
const origin = { x: 0, z: 0 };

test('a witness reports the paint at the scene even if the suspect has already switched cars', () => {
  const reports = [];
  const wanted = createWantedSystem({ emit: (name, detail) => { if (name === 'wanted:reported') reports.push(detail); } });
  wanted.crime('gunshot', origin, [{ id: 'witness', delay: 2 }], 1, { vehicle: blue, heading: 1 });
  wanted.tick(3, { position: { x: 27, z: 0 }, vehicle: red });
  assert.equal(reports[0].description.color, 'blue');
  assert.equal(reports[0].description.modelId, 'aster');
  assert.equal(reports[0].heading, 1);
  assert.equal(wanted.changedDescription, true);
  assert.equal(wanted.state, 'search');
  assert.equal(wanted.stats().searchRadius, 56 * .4);
});

test('police follow a visible transfer, but ignore a new description outside recognition range after losing sight', () => {
  const wanted = createWantedSystem({ quietSeconds: 10 });
  const unit = { id: 'police', position: origin };
  const first = { x: 10, z: 0 };
  wanted.crime('gunshot', first, [{ id: 'witness', delay: 0 }], 1, { vehicle: blue });
  wanted.tick(1, { position: first, vehicle: blue, units: [unit], visible: () => true });
  wanted.tick(1.25, { position: first, vehicle: red, units: [unit], visible: () => true });
  assert.equal(wanted.description.id, red.id);
  assert.equal(wanted.state, 'pursuit');
  wanted.tick(3, { position: { x: 34, z: 0 }, vehicle: blue, units: [unit], visible: () => false });
  wanted.tick(4, { position: { x: 34, z: 0 }, vehicle: blue, units: [unit], visible: () => true });
  assert.deepEqual(wanted.lastSeen, first);
  assert.equal(wanted.stars, 1);
  assert.equal(wanted.state, 'search');
  wanted.tick(5, { position: { x: 34, z: 0 }, vehicle: blue, units: [unit], visible: () => true });
  assert.equal(wanted.stars, 0);
});
