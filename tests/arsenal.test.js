import assert from 'node:assert/strict';
import test from 'node:test';
import { CATALOG, combatProfile, createArsenal, groupOf, shotSpread, WEAPON_PRICES } from '../src/game/combat/arsenal.js';

test('every catalog weapon has a store price and a slot group', () => {
  for (const weapon of CATALOG.weapons) {
    assert.ok(Number.isSafeInteger(WEAPON_PRICES[weapon.id]) && WEAPON_PRICES[weapon.id] > 0, weapon.id);
    assert.ok(['sidearm', 'primary', 'melee', 'throwable'].includes(groupOf(weapon.id)), weapon.id);
  }
});

test('the legacy Kestrel and Tern profiles keep their combat numbers', () => {
  const kestrel = combatProfile('kestrel'), tern = combatProfile('tern');
  assert.deepEqual([kestrel.capacity, kestrel.interval, kestrel.damage, kestrel.range, kestrel.reload], [15, 0.12, 38, 70, 1.15]);
  assert.deepEqual([tern.capacity, tern.modes, tern.mode, tern.damage, tern.range], [30, ['semi', 'auto'], 'auto', 49, 110]);
  assert.equal(tern.recoil, 0.01);
  assert.equal(tern.recovery, 0.36);
});

test('a new arsenal holds the Kestrel with a loaded magazine and spare rounds', () => {
  const arsenal = createArsenal();
  assert.deepEqual(arsenal.owned, ['kestrel']);
  assert.equal(arsenal.equipped('sidearm'), 'kestrel');
  assert.deepEqual(arsenal.state('kestrel').snapshot().rounds, 15);
  assert.equal(arsenal.state('kestrel').snapshot().reserve, 30);
});

test('attachments rebuild stats: suppressor quiets and dims, scope adds an optic, extended magazine grows capacity', () => {
  const seen = [];
  const arsenal = createArsenal({ changed: id => seen.push(id) });
  assert.ok(arsenal.grant('tern'));
  const plain = arsenal.profile('tern');
  for (const part of ['supp-rifle', 'scope4', 'extmag']) {
    assert.ok(arsenal.addPart('tern', part));
    assert.ok(arsenal.mount('tern', part));
  }
  const built = arsenal.profile('tern');
  assert.ok(built.suppressed);
  assert.ok(built.loudness < plain.loudness);
  assert.ok(built.flashEnergy < plain.flashEnergy);
  assert.equal(built.optic.magnification, 4);
  assert.equal(built.capacity, 40);
  assert.equal(arsenal.state('tern').capacity, 40);
  assert.ok(seen.filter(id => id === 'tern').length >= 4);
  assert.ok(arsenal.unmount('tern', 'mag'));
  assert.equal(arsenal.state('tern').capacity, 30);
  assert.equal(arsenal.mount('tern', 'brake'), false, 'a part that is not owned does not mount');
});

test('the preview reports bar deltas without changing the owned build', () => {
  const arsenal = createArsenal();
  arsenal.grant('corvid');
  const preview = arsenal.preview('corvid', { optic: 'scope4', under: 'vgrip' });
  assert.ok(preview.deltas.accuracy > 0);
  assert.ok(preview.deltas.handling < 0);
  assert.deepEqual(arsenal.attachments('corvid'), {});
});

test('shot spread blooms with recoil and stays under the cap', () => {
  const tern = combatProfile('tern');
  assert.equal(shotSpread(tern, 0), tern.spread);
  assert.ok(shotSpread(tern, tern.recoil * 3) > shotSpread(tern, tern.recoil));
  assert.equal(shotSpread(tern, 10), tern.spreadMax);
});

test('save round trip keeps weapons, builds, finishes, ammo, throwables and equipped slots', () => {
  const arsenal = createArsenal();
  arsenal.grant('tern');
  arsenal.grant('heron');
  arsenal.grant('pip');
  arsenal.receive('pip', 3);
  arsenal.addPart('tern', 'supp-rifle');
  arsenal.mount('tern', 'supp-rifle');
  arsenal.addFinish('tern', 'olive');
  arsenal.setFinish('tern', 'olive');
  arsenal.state('tern').fire(1, true);
  arsenal.equip('heron');
  const saved = JSON.parse(JSON.stringify(arsenal.capture()));
  const other = createArsenal();
  const restore = other.prepareRestore(saved);
  assert.deepEqual(restore.warnings, []);
  restore.commit();
  assert.deepEqual(other.capture(), saved);
  assert.equal(other.profile('heron').optic.magnification, 8, 'the Heron keeps its default scope');
  assert.equal(other.finish('tern'), 'olive');
  assert.equal(other.throwableCount('pip'), 4);
  assert.equal(other.equipped('primary'), 'heron');
});

test('two-gun saves from before W2 migrate', () => {
  const arsenal = createArsenal();
  const restore = arsenal.prepareRestore({ selected: 'tern', owned: [true, true], health: 80, armor: 10,
    ammo: [{ rounds: 3, reserve: 30 }, { rounds: 12, reserve: 60 }], collected: [false, false, false] });
  restore.commit();
  assert.deepEqual(arsenal.owned, ['kestrel', 'tern']);
  assert.deepEqual(arsenal.state('tern').snapshot().rounds, 12);
  assert.equal(arsenal.state('kestrel').snapshot().reserve, 30);
  assert.throws(() => arsenal.prepareRestore({ owned: [true, false], ammo: [{ rounds: 1, reserve: 0 }, { rounds: 4, reserve: 0 }] }));
});

test('restore rejects ammunition beyond the build and drops unknown weapons with a warning', () => {
  const arsenal = createArsenal();
  const saved = arsenal.capture();
  assert.throws(() => arsenal.prepareRestore({ ...saved, ammo: { kestrel: { rounds: 99, reserve: 0 } } }));
  const restore = arsenal.prepareRestore({ ...saved, loadout: { ...saved.loadout,
    weapons: { ...saved.loadout.weapons, ghost: { attachments: {}, parts: [], finish: 'factory', finishes: [] } } } });
  assert.deepEqual(restore.warnings, ['dropped unknown weapon ghost']);
});

test('slot keys cycle through the owned weapons of a group', () => {
  const arsenal = createArsenal();
  arsenal.grant('morrow');
  assert.equal(arsenal.cycle('sidearm', null), 'kestrel');
  assert.equal(arsenal.cycle('sidearm', 'kestrel'), 'morrow');
  assert.equal(arsenal.cycle('sidearm', 'morrow'), 'kestrel');
  assert.equal(arsenal.cycle('primary', 'kestrel'), null);
});

test('reserve and throwable room follow the caps', () => {
  const arsenal = createArsenal();
  assert.equal(arsenal.room('kestrel'), 75 - 30);
  assert.equal(arsenal.receive('kestrel', 100), 45);
  arsenal.grant('pip');
  assert.equal(arsenal.receive('pip', 10), 5);
  assert.ok(arsenal.consumeThrowable('pip'));
  assert.equal(arsenal.throwableCount('pip'), 5);
  assert.deepEqual(arsenal.ammoBox('tern'), { type: 'rifle-5', name: '5.6 mm intermediate rifle', rounds: 60, value: 45 });
});
