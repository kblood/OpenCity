import assert from 'node:assert/strict';
import test from 'node:test';
import { createSlotRegistry } from '../../src/game/parking/kit/slots.js';
import { bayRow, blocked, curbRun, footprint } from '../../src/game/parking/kit/curb.js';
import { DENSITY, occupantOf, refillSlot, stream, unit } from '../../src/game/parking/kit/fill.js';

const pick = random => ({ modelId: ['aster_sedan', 'mote_hatch', 'halden_suv'][Math.floor(random() * 3)], paint: '#336699' });

test('registry registers, finds neighbours, replaces and removes by owner', () => {
  const registry = createSlotRegistry();
  const seen = [];
  registry.onChange(change => seen.push(change.type));
  registry.register('kerb', [{ id: 'a', position: [0, 0, 0] }, { id: 'b', position: [40, 0, 0], kind: 'angled' }]);
  assert.equal(registry.size, 2);
  assert.equal(registry.get('kerb:a').owner, 'kerb');
  assert.deepEqual(registry.near(0, 0, 10).map(({ slot }) => slot.id), ['kerb:a']);
  assert.deepEqual(registry.near(0, 0, 50).map(({ slot }) => slot.id), ['kerb:a', 'kerb:b']);
  registry.register('kerb', [{ id: 'c', position: [5, 0, 5] }]);
  assert.deepEqual(registry.all().map(slot => slot.id), ['kerb:c']);
  assert.equal(registry.unregister('kerb').length, 1);
  assert.equal(registry.size, 0);
  assert.deepEqual(seen, ['registered', 'registered', 'unregistered']);
});

test('registry rejects bad slots and duplicate ids', () => {
  const registry = createSlotRegistry();
  assert.throws(() => registry.register('x', [{ id: 1, position: [0, 0] }]), TypeError);
  assert.throws(() => registry.register('x', [{ id: 1, position: [0, 0, 0], kind: 'moon' }]), TypeError);
  assert.throws(() => registry.register('x', [{ id: 1, position: [0, 0, NaN] }]), TypeError);
  assert.throws(() => registry.register('x', [{ id: 1, position: [0, 0, 0] }, { id: 1, position: [1, 0, 0] }]), RangeError);
  assert.equal(registry.size, 0);
});

test('curb run packs both kerbs and keeps clear of the junctions', () => {
  const slots = curbRun({ from: [0, 0], to: [0, 48], lateral: 4.3, margin: 9 });
  assert.ok(slots.length >= 10 && slots.length <= 14, `${slots.length} slots`);
  for (const slot of slots) {
    const [x, , z] = slot.position;
    assert.ok(z - 2.4 >= 9 - 1e-9 && z + 2.4 <= 48 - 9 + 1e-9, `slot at z=${z} inside the margin`);
    assert.ok(Math.abs(Math.abs(x) - 4.3) < 1e-9);
  }
  const plus = slots.filter(slot => slot.side > 0), minus = slots.filter(slot => slot.side < 0);
  assert.equal(plus.length, minus.length);
  // Right-hand traffic along +z: the +x kerb carries the car facing -z (its kerb lane runs opposite), the -x kerb faces +z.
  assert.ok(plus[0].position[0] < 0 && Math.abs(plus[0].yaw) < 1e-9);
  assert.ok(minus[0].position[0] > 0 && Math.abs(Math.abs(minus[0].yaw) - Math.PI) < 1e-9);
  for (let i = 1; i < plus.length; i++) assert.ok(plus[i].position[2] - plus[i - 1].position[2] >= 5.9 - 1e-9);
});

test('exclusions drop slots under a driveway, a hydrant and a bus stop', () => {
  const all = curbRun({ from: [0, 0], to: [0, 48], lateral: 4.3, margin: 9, sides: [1] });
  const target = all[3].position;
  const keep = curbRun({ from: [0, 0], to: [0, 48], lateral: 4.3, margin: 9, sides: [1],
    exclusions: [{ min: [target[0] - 1, target[2] - 1.5], max: [target[0] + 1, target[2] + 1.5] }] });
  assert.equal(keep.length, all.length - 1);
  const hydrant = curbRun({ from: [0, 0], to: [0, 48], lateral: 4.3, margin: 9, sides: [1],
    exclusions: [{ x: target[0], z: target[2], r: 1, fit: true }] });
  assert.equal(hydrant.length, all.length - 1);
  const far = curbRun({ from: [0, 0], to: [0, 48], lateral: 4.3, margin: 9, sides: [1], exclusions: [{ x: 100, z: 100, r: 3 }] });
  assert.equal(far.length, all.length);
});

test('a thin exclusion inside a slot is still found', () => {
  const slot = { position: [0, 0, 0], yaw: 0, size: [1.9, 4.8] };
  assert.ok(blocked(slot, [{ min: [-0.05, -2], max: [0.05, 2] }]));
  assert.ok(!blocked(slot, [{ min: [3, -2], max: [3.2, 2] }]));
  assert.equal(footprint(slot).length, 4);
});

test('perpendicular and angled rows face the kerb', () => {
  // Row along +x, bays extending into +z; the car noses in toward -z.
  const perpendicular = bayRow({ origin: [0, 10], along: [1, 0], into: [0, 1], count: 4, pitch: 2.8 });
  assert.equal(perpendicular.length, 4);
  for (const slot of perpendicular) {
    assert.equal(slot.kind, 'perpendicular');
    assert.ok(Math.abs(Math.abs(slot.yaw) - Math.PI) < 1e-9, 'nose to the kerb faces -z');
    assert.ok(Math.abs(slot.position[2] - (10 + 2.4)) < 1e-9);
  }
  const angled = bayRow({ origin: [0, 10], along: [1, 0], into: [0, 1], count: 3, pitch: 2.8, angle: 60 });
  assert.equal(angled[0].kind, 'angled');
  assert.ok(Math.abs(angled[0].yaw - perpendicular[0].yaw) > 0.1, 'angled bays are rotated off perpendicular');
  const out = bayRow({ origin: [0, 10], along: [1, 0], into: [0, 1], count: 1, pitch: 2.8, head: 'out' });
  assert.ok(Math.abs(out[0].yaw) < 1e-9);
});

test('occupants are deterministic per seed and slot, and density follows the district', () => {
  const slot = { id: 'kerb:7', district: 'downtown', tags: [] };
  const again = occupantOf(slot, { seed: 9, pick, density: 1 });
  assert.deepEqual(again, occupantOf(slot, { seed: 9, pick, density: 1 }));
  assert.notDeepEqual(occupantOf(slot, { seed: 10, pick, density: 1 }), again);
  assert.equal(occupantOf(slot, { seed: 9, pick, density: 0 }), null);
  assert.equal(occupantOf({ ...slot, tags: ['reserved'] }, { seed: 9, pick, density: 1 }), null);
  assert.ok(occupantOf({ ...slot, tags: ['always'] }, { seed: 9, pick, density: 0 }));
  const rate = district => {
    let hits = 0;
    for (let i = 0; i < 2000; i++) if (occupantOf({ id: `k:${i}`, district }, { seed: 3, pick })) hits++;
    return hits / 2000;
  };
  for (const district of ['downtown', 'suburbs', 'park']) assert.ok(Math.abs(rate(district) - DENSITY[district]) < 0.05, district);
  assert.ok(rate('downtown') > rate('suburbs') && rate('suburbs') > rate('park'));
  assert.equal(rate('highway'), 0);
});

test('hash and stream are stable and spread', () => {
  assert.equal(unit(1, 'a'), unit(1, 'a'));
  assert.notEqual(unit(1, 'a'), unit(1, 'b'));
  const draw = stream(5, 'x');
  const values = Array.from({ length: 50 }, draw);
  assert.ok(values.every(value => value >= 0 && value < 1));
  assert.ok(new Set(values).size > 45);
});

test('refill chooses an empty slot out of view and favours districts below their density', () => {
  const candidates = [];
  for (let i = 0; i < 20; i++) candidates.push({ id: `d:${i}`, district: 'downtown', position: [i * 6, 0, 0] });
  for (let i = 0; i < 20; i++) candidates.push({ id: `s:${i}`, district: 'suburbs', position: [i * 6, 0, 200] });
  const occupied = new Set(candidates.filter(slot => slot.district === 'downtown').slice(0, 16).map(slot => slot.id));
  const viewers = [[0, 0]];
  for (let i = 0; i < 40; i++) {
    const pickedSlot = refillSlot(candidates, { occupied, viewers, minDistance: 60, random: () => i / 40 });
    assert.equal(pickedSlot.district, 'suburbs', 'downtown is over its density, suburbs under it');
    assert.ok(Math.hypot(pickedSlot.position[0], pickedSlot.position[2]) >= 60);
    assert.ok(!occupied.has(pickedSlot.id));
  }
  assert.equal(refillSlot(candidates, { occupied, viewers: [[0, 0], [60, 200]], minDistance: 5000 }), null);
  assert.equal(refillSlot(candidates, { occupied: new Set(candidates.map(slot => slot.id)), viewers }), null);
  assert.equal(refillSlot(candidates, { occupied, viewers, accept: slot => slot.id === 's:3', random: () => 0.9 }).id, 's:3');
});
