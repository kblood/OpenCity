import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCity } from '../src/game/city/generate.js';
import { LOT_PLAN, reserveBusinessLots } from '../src/game/business/lots.js';
import { createBusinessSystem, SLOT_SCHEMA, BUSINESS_TYPES } from '../src/vendor/extensions/business/index.js';
import { createWallet, DISTRICT_PRICE } from '../src/game/economy/model.js';
import { requireVendor } from '../src/game/vendor-capabilities.js';

const KINDS = new Set(['pump', 'drive-thru', 'window', 'atm', 'wash-bay', 'bay', 'desk', 'key-drop']);
const fresh = () => reserveBusinessLots(generateCity({ expanded: true }));

test('provisional lots emit B9 business-slot contract slots with unique ids and real types', () => {
  const { slots, lots } = fresh();
  assert.equal(slots.length, LOT_PLAN.length);
  assert.equal(new Set(slots.map(slot => slot.id)).size, slots.length);
  for (const slot of slots) {
    assert.equal(slot.schema, SLOT_SCHEMA);
    assert.ok(BUSINESS_TYPES.includes(slot.type), slot.type);
    assert.ok(slot.entrances.length >= 1 && slot.entrances[0].position.length === 3);
    assert.ok(slot.interior.size.every(Number.isFinite));
    assert.ok(slot.staff.length >= 1, 'every business is staffed');
    for (const service of slot.service ?? []) assert.ok(KINDS.has(service.kind), service.kind);
    assert.ok(Array.isArray(slot.queue) && slot.queue[0].length === 3);
  }
  assert.ok(lots.every(lot => lot.structures.length > 0));
});

test('reserving lots is idempotent, removes the shop quadrants and feeds the tile structures', () => {
  const city = generateCity({ expanded: true });
  const before = city.tiles.reduce((sum, tile) => sum + tile.structures.length, 0);
  const first = reserveBusinessLots(city);
  const after = city.tiles.reduce((sum, tile) => sum + tile.structures.length, 0);
  assert.equal(after - before, first.lots.reduce((sum, lot) => sum + lot.structures.length, 0));
  assert.equal(reserveBusinessLots(city), first);
  assert.equal(city.tiles.reduce((sum, tile) => sum + tile.structures.length, 0), after);
});

test('a gas lot has four pumps and a drive-thru lot has an order board and a window', () => {
  const { slots } = fresh();
  const gas = slots.find(slot => slot.type === 'fuel');
  assert.equal(gas.service.filter(s => s.kind === 'pump').length, 4);
  assert.ok(gas.service.some(s => s.kind === 'atm'));
  const burger = slots.find(slot => slot.type === 'fast-food');
  assert.ok(burger.service.some(s => s.kind === 'drive-thru') && burger.service.some(s => s.kind === 'window'));
});

test('the kit registers every lot and a purchase moves wallet cash into the register stock', () => {
  const { slots } = fresh();
  const wallet = createWallet();
  wallet.credit(300);
  const biz = createBusinessSystem({ wallet, hour: () => 12, random: () => 0.5, emit() {} });
  for (const slot of slots) assert.ok(biz.register(slot), slot.id);
  const corner = slots.find(slot => slot.type === 'convenience').id;
  const before = wallet.cash;
  const result = biz.buy(corner, 'water', 1);
  assert.equal(result.ok, true);
  assert.ok(wallet.cash < before);
  assert.ok(biz.carry.list().some(entry => entry.id === 'water'));
  biz.dispose();
});

test('attached business state rides inside the wallet snapshot and old saves restore to defaults', () => {
  const wallet = createWallet();
  wallet.credit(100);
  const state = { n: 1 };
  wallet.attach('business', { capture: () => ({ ...state }), prepareRestore: saved => ({ commit() { state.n = saved ? saved.n : 0; } }) });
  state.n = 7;
  const saved = wallet.capture();
  state.n = 2;
  wallet.prepareRestore(saved).commit();
  assert.equal(state.n, 7);
  wallet.prepareRestore({ version: 2, cash: 5, bank: 6 }).commit();
  assert.equal(state.n, 0);
  assert.equal(wallet.cash, 5);
  assert.equal(wallet.bank, 6);
});

test('district prices cover every district the city can name', () => {
  for (const district of ['downtown', 'suburbs', 'docks', 'industrial', 'park', 'highway']) assert.ok(DISTRICT_PRICE[district] > 0, district);
});

test('the synced business kit has everything the adapter calls', () => {
  const biz = createBusinessSystem({ wallet: createWallet(), hour: () => 12, random: () => 0.5, emit() {} });
  assert.equal(requireVendor('business', biz), biz);
  biz.dispose();
});
