import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARCHETYPES, arrestEligible, createHoldup, createMugging, createWallet } from '../src/game/economy/model.js';

test('wallet charges partial fees, rejects unaffordable purchases and restores a versioned balance', () => {
  const wallet = createWallet();
  assert.equal(wallet.spend(400), 0);
  wallet.credit(50);
  const saved = wallet.capture();
  assert.equal(wallet.spend(450, true), 400);
  assert.equal(wallet.cash, 0);
  wallet.prepareRestore(saved).commit();
  assert.equal(wallet.cash, 400);
  assert.throws(() => wallet.prepareRestore({ version: 2, cash: 400 }));
});

test('bank transfers conserve funds and old checkpoints migrate with an empty bank', () => {
  const wallet = createWallet();
  assert.equal(wallet.transfer('deposit', 150), true);
  assert.equal(wallet.transfer('deposit', 250), false);
  assert.equal(wallet.transfer('withdraw', 151), false);
  assert.equal(wallet.transfer('withdraw', .5), false);
  assert.equal(wallet.transfer('withdraw', 50), true);
  const saved = wallet.capture();
  assert.deepEqual(saved, { version: 2, cash: 250, bank: 100 });
  wallet.prepareRestore({ version: 1, cash: 80 }).commit();
  assert.equal(wallet.bank, 0);
  wallet.prepareRestore(saved).commit();
  assert.equal(wallet.bank, 100);
  assert.equal(wallet.cash, 250);
});

test('mugging delays outcomes, supports all reactions and cancels before handover', () => {
  const mugging = createMugging();
  for (const [i, outcome] of ['pay', 'flee', 'fight', 'report'].entries()) {
    assert.equal(mugging.demand({ archetype: ARCHETYPES[i] }, 'kestrel', 0), true);
    assert.equal(mugging.tick(0.5, true), null);
    assert.equal(mugging.tick(1, true).outcome, outcome);
    assert.equal(mugging.tick(2, true), null);
  }
  mugging.demand({ archetype: ARCHETYPES[0] }, null, 2);
  assert.equal(mugging.tick(2.2, false).outcome, 'cancel');
  mugging.demand({ archetype: ARCHETYPES[2] }, 'tern', 2);
  assert.equal(mugging.tick(3, true).outcome, 'pay');
});

test('holdup alarms once, pays less when rushed, and prevents back-to-back payouts', () => {
  const store = createHoldup();
  assert.deepEqual(store.tick(0, true, false), { alarm: true, progress: 0 });
  assert.equal(store.tick(1, true, true).payout, 92);
  assert.equal(store.tick(50, true, false), null);
  store.tick(70, true, false);
  assert.equal(store.tick(75, true, false).payout, 240);
  store.tick(142, true, false);
  assert.equal(store.tick(143, false, false).payout, 0);
});

test('arrest requires wanted stars and a nearby officer, and a stopped car if driving', () => {
  const stopped = { stars: 2, distance: 2, driving: true, speed: 0.4 };
  assert.equal(arrestEligible(stopped), true);
  assert.equal(arrestEligible({ ...stopped, stars: 0 }), false);
  assert.equal(arrestEligible({ ...stopped, distance: 4 }), false);
  assert.equal(arrestEligible({ ...stopped, speed: -4 }), false);
  assert.equal(arrestEligible({ ...stopped, driving: false, speed: 4 }), true);
});
