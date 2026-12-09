// R7-8: named anchors resolve in both worlds, and every one stands on walkable ground or a road, outside every collider.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRealCity } from '../src/game/city/real-city.js';
import { generateLegacyWorld } from '../src/game/city/legacy-world.js';
import { cityCollisionLayout } from '../src/game/city/generate.js';
import { anchorProblems, surfaceAt } from '../src/game/city/anchors.js';

const worlds = { legacy: generateLegacyWorld(), real: generateRealCity() };

// The names a smoke may rely on in BOTH worlds.
const SHARED = ['spawn', 'hospital-1', 'plaza-centre', 'plaza-market', 'atm-1', 'atm-2', 'respray', 'police-station', 'home-bay', 'home-desk',
  ...['market', 'armory', 'barber', 'outfitter', 'gas-1', 'burger-1', 'diner-1', 'bank-1', 'pharmacy-1', 'liquor-1', 'pawn-1', 'corner-1', 'grocer-1', 'volt-1', 'pizza-1']
    .flatMap(id => [`shop-${id}-door`, `shop-${id}-counter`]),
  'gas-1-pump-1', 'gas-1-pump-2', 'gas-heron-pump-1', 'garage-wren', 'garage-lockups', 'garage-warehouse', 'garage-ledger', 'motel-sawgrass',
  'bus-stop-1', 'bus-stop-2', 'bus-stop-3', 'bus-stop-4',
  'downtown-street', 'midrise-street', 'suburb-street', 'corridor-street', 'drive-downtown', 'drive-midrise', 'drive-suburb', 'drive-corridor',
  'quay', 'beach', 'lake', 'swim-bay', 'swim-lake', 'viewpoint-high'];

for (const [world, city] of Object.entries(worlds)) {
  test(`anchors (${world}): the shared names all resolve, frozen, with a position, yaw and kind`, () => {
    assert.ok(Object.isFrozen(city.anchors), 'the map is frozen');
    for (const name of SHARED) {
      const a = city.anchors[name];
      assert.ok(a, `${name} exists in the ${world} world`);
      assert.ok(Object.isFrozen(a) && Object.isFrozen(a.position), `${name} is frozen`);
      assert.equal(a.name, name);
      assert.equal(a.position.length, 3);
      assert.ok(a.position.every(Number.isFinite) && Number.isFinite(a.yaw), `${name} has finite numbers`);
      assert.ok(['walk', 'drive', 'shore', 'swim', 'view'].includes(a.kind), `${name} kind ${a.kind}`);
    }
  });

  test(`anchors (${world}): every anchor is on walkable ground or a road, and none is inside a collider`, () => {
    const problems = anchorProblems(city, cityCollisionLayout(city));
    assert.deepEqual(problems, []);
  });
}

test('anchors: the same name keeps the same kind in both worlds', () => {
  for (const name of SHARED) assert.equal(worlds.legacy.anchors[name].kind, worlds.real.anchors[name].kind, name);
});

test('anchors: businesses carry the id the business system uses, and the drive anchors the lane', () => {
  for (const [world, city] of Object.entries(worlds)) {
    const slotIds = new Set([...(city.buildingSites ?? []).flatMap(s => (s.businesses ?? []).map(b => b.id)), ...(city.businessLots?.slots ?? []).map(b => b.id)]);
    for (const name of SHARED.filter(n => /^shop-.*-(door|counter)$/.test(n))) assert.ok(slotIds.has(city.anchors[name].ref), `${world} ${name} -> ${city.anchors[name].ref}`);
    assert.ok(city.anchors['drive-downtown'].ref.startsWith('lane'), world);
  }
});

test('anchors: the water anchors sit where they say', () => {
  for (const city of Object.values(worlds)) {
    assert.equal(surfaceAt(city, ...[city.anchors['swim-bay'].position[0], city.anchors['swim-bay'].position[2]]), 'water');
    assert.notEqual(surfaceAt(city, city.anchors.quay.position[0], city.anchors.quay.position[2]), 'water');
  }
});

test('anchors: the generated city is deterministic (same seed, same anchors)', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(generateRealCity().anchors)), JSON.parse(JSON.stringify(worlds.real.anchors)));
  assert.deepEqual(JSON.parse(JSON.stringify(generateLegacyWorld().anchors)), JSON.parse(JSON.stringify(worlds.legacy.anchors)));
});
