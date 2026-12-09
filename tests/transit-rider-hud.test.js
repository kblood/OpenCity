// A bus or train rider gets the ride's keys, and nothing meant for a player on foot: no carjack or "too fast" prompt from the
// car alongside, no Move/Sprint/Jump/Punch/Weapons hint bar. The vehicles side refuses car actions from a transit seat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hudContext } from '../src/game/navigation/context.js';
import { hintBar, vehiclePrompt } from '../src/game/navigation/controls.js';

const ON_FOOT = /Move|Sprint|Jump|Punch|Weapons|Aim|Reload/;
const text = bar => bar.map(item => `${item.keys.join(' ')} ${item.action}`).join(' | ');
const carAlongside = { nearby: 'carjack', passenger: 'front-right', panel: 'open trunk', cargo: { items: [], massKg: 0 } };

test('a transit rider gets the rider hint bar and no car prompt', () => {
  const context = hudContext({ driver: false, inCar: false, ridingTransit: true, hud: carAlongside });
  assert.equal(context.mode, 'rider');
  assert.equal(context.hidePrompt, true);
  for (const key of ['nearby', 'passenger', 'panel', 'cargo']) assert.equal(context[key], null, key);
  assert.equal(vehiclePrompt({}, context.nearby, context.passenger), null);
  const bar = text(hintBar({}, context));
  assert.match(bar, /E Next stop/);
  assert.match(bar, /F Get off at the stop/);
  assert.match(bar, /Look around/);
  assert.doesNotMatch(bar, ON_FOOT);
});

test('a car rolling past a rider never raises "too fast"', () => {
  const context = hudContext({ driver: false, inCar: false, ridingTransit: true, hud: { nearby: 'carjack — too fast' } });
  assert.equal(vehiclePrompt({}, context.nearby, null), null);
});

test('the rider keys follow the player\'s remapping', () => {
  const bar = text(hintBar({ KeyE: 'KeyQ', KeyF: 'KeyR' }, hudContext({ driver: false, inCar: false, ridingTransit: true })));
  assert.match(bar, /Q Next stop/);
  assert.match(bar, /R Get off at the stop/);
});

test('on foot the car prompts still show, and aiming or dying hides them', () => {
  const foot = hudContext({ driver: false, inCar: false, ridingTransit: false, hud: carAlongside });
  assert.equal(foot.mode, 'foot');
  assert.equal(foot.nearby, 'carjack');
  assert.equal(vehiclePrompt({}, foot.nearby).action, 'Steal car (pull the driver out)');
  assert.match(text(hintBar({}, foot)), /Sprint/);
  for (const state of [{ aiming: true }, { dead: true }]) {
    const hidden = hudContext({ driver: false, inCar: false, ridingTransit: false, hud: carAlongside, ...state });
    assert.equal(hidden.hidePrompt, true);
    assert.equal(hidden.nearby, null);
  }
});

test('driving (the shift bus too) and a car seat keep their own bars', () => {
  assert.equal(hudContext({ driver: true, inCar: true, ridingTransit: false }).mode, 'driver');
  assert.equal(hudContext({ driver: false, inCar: true, ridingTransit: false }).mode, 'passenger');
  assert.match(text(hintBar({}, { mode: 'driver' })), /Gas \/ brake/);
});

test('the vehicles system refuses car actions from a transit seat (the input side of the same rule)', () => {
  const source = readFileSync(new URL('../src/game/vehicles/index.js', import.meta.url), 'utf8');
  assert.match(source, /const riderElsewhere = \(\) => player\.isSeated && !interaction\.id;/);
  for (const action of ['toggle(ride = false) {', 'recover(id = interaction.id) {', 'hud() {', 'togglePart() {', 'transferCargo(take) {']) {
    const at = source.indexOf(`    ${action}`);
    assert.ok(at > 0, action);
    assert.match(source.slice(at, at + 400), /riderElsewhere\(\)/, `${action} checks for a transit rider`);
  }
});

test('main.js takes the HUD mode and prompts from hudContext', () => {
  const source = readFileSync(new URL('../src/game/main.js', import.meta.url), 'utf8');
  assert.match(source, /hudContext\(\{/);
  assert.match(source, /ridingTransit: Boolean\(transit\?\.riding\)/);
  assert.doesNotMatch(source, /mode: vehicles\.driver \? 'driver'/);
});
