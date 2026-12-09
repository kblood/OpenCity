import assert from 'node:assert/strict';
import test from 'node:test';
import { CATALOG, createArsenal, WEAPON_PRICES } from '../src/game/combat/arsenal.js';
import {
  ammoOffer, ammoQuote, clockLabel, closedMessage, deltaLabel, finishCost, ownedFirearms, partCost, partsBySlot,
  storeOpen, swapped, TABS, throwableOffer, weaponOffer, weaponsForTab,
} from '../src/game/economy/store-logic.js';

test('the store is open from 09:00 up to but not including 21:00', () => {
  assert.equal(storeOpen(8.99), false);
  assert.equal(storeOpen(9), true);
  assert.equal(storeOpen(12), true);
  assert.equal(storeOpen(20.99), true);
  assert.equal(storeOpen(21), false);
  assert.equal(storeOpen(0), false);
  assert.equal(storeOpen(Number.NaN), false);
});

test('the closed message names the opening hour, and wanted stars win over the clock', () => {
  assert.equal(closedMessage({ stars: 0, hour: 12 }), '');
  assert.match(closedMessage({ stars: 0, hour: 22 }), /09:00/);
  assert.match(closedMessage({ stars: 0, hour: 3 }), /closed/);
  assert.match(closedMessage({ stars: 2, hour: 12 }), /wanted/);
  assert.match(closedMessage({ stars: 1, hour: 22 }), /wanted/);
  assert.equal(clockLabel(9.5), '09:30');
  assert.equal(clockLabel(24), '00:00');
});

test('every catalog weapon belongs to exactly one weapon tab', () => {
  const seen = new Map();
  for (const tab of TABS.filter(entry => entry.group)) {
    for (const weapon of weaponsForTab(tab.id)) {
      assert.equal(seen.has(weapon.id), false, weapon.id);
      seen.set(weapon.id, tab.id);
    }
  }
  assert.equal(seen.size, CATALOG.weapons.length);
  assert.equal(seen.get('kestrel'), 'sidearm');
  assert.equal(seen.get('tern'), 'primary');
  assert.equal(seen.get('bat'), 'melee');
  assert.equal(seen.get('pip'), 'throwable');
  assert.deepEqual(weaponsForTab('workbench'), []);
});

test('weapon rows show the store price, and firearms mention their included magazine', () => {
  const arsenal = createArsenal();
  const tern = weaponOffer(arsenal, CATALOG.weapons.find(weapon => weapon.id === 'tern'));
  assert.equal(tern.price, WEAPON_PRICES.tern);
  assert.equal(tern.owned, false);
  assert.match(tern.description, /loaded 30-round magazine/);
  const kestrel = weaponOffer(arsenal, CATALOG.weapons.find(weapon => weapon.id === 'kestrel'));
  assert.equal(kestrel.owned, true);
  const bat = weaponOffer(arsenal, CATALOG.weapons.find(weapon => weapon.id === 'bat'));
  assert.doesNotMatch(bat.description, /magazine/);
});

test('an ammunition box is priced from the catalog and a nearly full reserve is topped up by the round', () => {
  const box = { rounds: 30, value: 30 };
  assert.deepEqual(ammoQuote(box, 45), { rounds: 30, price: 30, partial: false });
  assert.deepEqual(ammoQuote(box, 15), { rounds: 15, price: 15, partial: true });
  assert.deepEqual(ammoQuote({ rounds: 60, value: 45 }, 7), { rounds: 7, price: 6, partial: true });
  assert.equal(ammoQuote(box, 0), null);
  assert.equal(ammoQuote(null, 10), null);
});

test('ammunition offers follow the arsenal reserve and block when it is full', () => {
  const arsenal = createArsenal();
  const first = ammoOffer(arsenal, 'kestrel');
  assert.equal(first.box.value, 30);
  assert.equal(first.reserve, 30);
  assert.equal(first.reserveMax, 75);
  assert.deepEqual(first.quote, { rounds: 30, price: 30, partial: false });
  arsenal.receive('kestrel', 30);
  assert.deepEqual(ammoOffer(arsenal, 'kestrel').quote, { rounds: 15, price: 15, partial: true });
  arsenal.receive('kestrel', 15);
  assert.equal(ammoOffer(arsenal, 'kestrel').quote, null);
  assert.deepEqual(ownedFirearms(arsenal), ['kestrel']);
  arsenal.grant('bat');
  arsenal.grant('tern');
  assert.deepEqual(ownedFirearms(arsenal), ['kestrel', 'tern']);
});

test('grenades are sold one at a time up to the carry cap', () => {
  const arsenal = createArsenal();
  const pip = CATALOG.weapons.find(weapon => weapon.id === 'pip');
  const first = throwableOffer(arsenal, pip);
  assert.equal(first.owned, false);
  assert.equal(first.price, WEAPON_PRICES.pip);
  arsenal.grant('pip');
  let offer = throwableOffer(arsenal, pip);
  assert.equal(offer.count, 1);
  assert.equal(offer.price, 60, 'a box of two for $120 is $60 each');
  assert.equal(offer.full, false);
  while (!throwableOffer(arsenal, pip).full) assert.equal(arsenal.receive('pip', 1), 1);
  offer = throwableOffer(arsenal, pip);
  assert.equal(offer.count, 6);
  assert.equal(offer.max, 6);
  assert.equal(arsenal.receive('pip', 1), 0);
});

test('a part swapped in replaces its slot, and a mounted part swapped out clears it', () => {
  const arsenal = createArsenal();
  arsenal.grant('tern');
  const parts = arsenal.parts('tern');
  const scope = parts.find(part => part.id === 'scope4');
  assert.deepEqual(swapped({}, scope), { optic: 'scope4' });
  assert.deepEqual(swapped({ optic: 'reddot', muzzle: 'brake' }, scope), { optic: 'scope4', muzzle: 'brake' });
  arsenal.addPart('tern', 'scope4');
  arsenal.mount('tern', 'scope4');
  const mounted = arsenal.parts('tern').find(part => part.id === 'scope4');
  assert.deepEqual(swapped(arsenal.attachments('tern'), mounted), {});
  assert.deepEqual(arsenal.attachments('tern'), { optic: 'scope4' }, 'the owned build is untouched');
});

test('part and finish costs are zero once owned, and the preview shows the effect before buying', () => {
  const arsenal = createArsenal();
  arsenal.grant('tern');
  const supp = arsenal.parts('tern').find(part => part.id === 'supp-rifle');
  assert.equal(partCost(supp), 520);
  arsenal.addPart('tern', 'supp-rifle');
  assert.equal(partCost(arsenal.parts('tern').find(part => part.id === 'supp-rifle')), 0);
  const nitride = arsenal.finishes('tern').find(finish => finish.id === 'nitride');
  assert.equal(finishCost(nitride), 90);
  assert.equal(finishCost(arsenal.finishes('tern').find(finish => finish.id === 'factory')), 0);
  const scope = arsenal.parts('tern').find(part => part.id === 'scope4');
  const preview = arsenal.preview('tern', swapped(arsenal.attachments('tern'), scope));
  assert.ok(preview.deltas.accuracy > 0);
  assert.ok(preview.deltas.handling < 0);
});

test('delta labels use whole points with a real minus sign and hide a zero change', () => {
  assert.equal(deltaLabel(0.124), '+12');
  assert.equal(deltaLabel(-0.0556), '−6');
  assert.equal(deltaLabel(0.001), '');
  assert.equal(deltaLabel(0), '');
});

test('workbench slots follow the bench order and only list slots the weapon has', () => {
  const arsenal = createArsenal();
  arsenal.grant('tern');
  const slots = partsBySlot(arsenal.parts('tern')).map(entry => entry.slot);
  assert.deepEqual(slots, ['optic', 'muzzle', 'under', 'side', 'mag']);
  arsenal.grant('corvid');
  assert.ok(partsBySlot(arsenal.parts('corvid')).some(entry => entry.slot === 'stock'));
});
