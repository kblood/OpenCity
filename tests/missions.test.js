import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionRunner, evaluateObjective } from '../src/game/missions/runner.js';
import { createSaveSlots, decodeSave, emptyProfile } from '../src/game/missions/saves.js';

test('objectives enforce target, stopped delivery, distance, timer and wanted state', () => {
  const position = { x: 4, z: 5 };
  const driving = { id: 'target', speed: 0 };
  const target = { id: 'target', position };
  const world = { position, point: position, target, driving, stars: 0, wantedSeen: true, enemies: [{ alive: false }] };
  for (const type of ['go', 'enter', 'deliver', 'follow', 'chase', 'loseWanted', 'eliminate', 'survive']) {
    assert.equal(evaluateObjective({ type, target: 'vehicle', seconds: 5 }, world, 5), true, type);
  }
  assert.equal(evaluateObjective({ type: 'escape', radius: 5 }, { ...world, target: { position: { x: 20, z: 5 } } }), true);
  assert.equal(evaluateObjective({ type: 'deliver', target: 'vehicle' }, { ...world, driving: { ...driving, speed: 3 } }), false);
  assert.equal(evaluateObjective({ type: 'enter', target: 'vehicle' }, { ...world, driving: { id: 'wrong' } }), false);
  assert.equal(evaluateObjective({ type: 'go', inVehicle: true }, { ...world, driving: null }), false);
  assert.equal(evaluateObjective({ type: 'survive', seconds: 5 }, world, 4), false);
  assert.equal(evaluateObjective({ type: 'loseWanted' }, { ...world, wantedSeen: false }), false);
});

test('retry restores the current objective and the world, then pays once', () => {
  let world = { position: { x: 0, z: 0 }, point: { x: 0, z: 0 }, stars: 1, wantedSeen: true };
  let passed = 0;
  const runner = createMissionRunner({
    world: () => world, capture: () => world, restore: snapshot => { world = snapshot; },
    enter() {}, finish: () => passed++,
  });
  runner.start({ objectives: [{ type: 'go' }, { type: 'loseWanted', limit: 1 }] });
  runner.step(.1);
  world.position.x = 100;
  runner.step(1);
  assert.equal(runner.state().reason, 'timeout');
  assert.equal(runner.retry(), true);
  assert.equal(world.position.x, 0);
  assert.equal(runner.objective.type, 'loseWanted');
  world.stars = 0;
  runner.step(.1);
  runner.step(.1);
  assert.equal(passed, 1);
});

test('slot one migrates a legacy checkpoint and slot saves persist independently', () => {
  const world = { schema: 'gamesystems.checkpoint.v1', sceneId: 'opencity-1704-p2', state: { driving: {} } };
  const records = new Map([['opencity:quicksave:1704', JSON.stringify(world)]]);
  const storage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, String(value)) };
  const slots = createSaveSlots(storage, 1704);
  assert.deepEqual(slots.read(1).profile, emptyProfile());
  assert.deepEqual(slots.read(1).world, world);
  assert.equal(slots.read(3), null);
  const profile = { ...emptyProfile(), completed: { 'glass-invoice': 1 }, playTime: 50 };
  slots.write(2, world, profile);
  slots.active = 2;
  const reloaded = createSaveSlots(storage, 1704);
  assert.equal(reloaded.active, 2);
  assert.deepEqual(reloaded.read(2).profile, profile);
  assert.equal(reloaded.read(1).savedAt, null);
  assert.throws(() => decodeSave('{"version":999}'), /Unsupported/);
});

test('a slot carries the player appearance when given one and drops an unreadable one', () => {
  const records = new Map();
  const storage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, String(value)) };
  const slots = createSaveSlots(storage, 1704);
  const world = { schema: 'gamesystems.checkpoint.v1', sceneId: 'opencity-1704-p2', state: {} };
  const appearance = { version: 1, look: { schema: 'gamesystems.look.v1' }, owned: ['boots'] };
  slots.write(1, world, emptyProfile(), appearance);
  assert.deepEqual(slots.read(1).appearance, appearance);
  slots.write(2, world, emptyProfile());
  assert.equal('appearance' in slots.read(2), false, 'no appearance: the preset look on load');
  const save = { version: 1, world, profile: emptyProfile(), savedAt: 1 };
  assert.equal('appearance' in decodeSave(JSON.stringify({ ...save, appearance: 'tuxedo' })), false);
  assert.equal('appearance' in decodeSave(JSON.stringify({ ...save, appearance: [1] })), false);
  assert.deepEqual(decodeSave(JSON.stringify({ ...save, appearance })).appearance, appearance);
});
