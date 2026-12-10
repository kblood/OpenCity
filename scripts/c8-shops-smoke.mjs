import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { economyLocations } from '../src/game/economy/locations.js';
import { missionPlaces } from '../src/game/missions/places.js';
import { vehicleModel } from '../src/game/vehicles/catalog.js';
import { acquirePatiently } from './a7f-lock.mjs';
import { WORLD, cityFor } from './lib/world.mjs';
import { freshPage } from './smoke-page.mjs';

const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const out = WORLD === 'real' ? 'test-results/c8-shops/real' : 'test-results/c8-shops'; // a matrix run keeps both worlds' shots
const city = await cityFor();
// The Wren Flat save phone is the missions' safehouse (the `safehouse` anchor): in front of the flat, clear of the car-sales desk.
const { atms, store, armory, homeBay, homeDesk, respray } = economyLocations(city);
const { safehouse: { x: sx, y: sy, z: sz } } = missionPlaces(city);
const safehouse = [sx, sy, sz];
const release = await acquirePatiently(process.env.OPENCITY_LOCK_ROOT ?? process.cwd());
const report = { tiers: [], checks: [], errors: [] };
let server, browser, page;

try {
  await mkdir(out, { recursive: true });
  server = await preview({ build: { outDir: process.env.OPENCITY_SMOKE_BUILD ?? 'dist' },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_SMOKE_PORT ?? 5578), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1280, height: 800 } });
  // Every load (and the one that replaces the save test's reload) gets a page of its own in the same browser context
  // (same localStorage): a second load in one tab keeps the first alive (docs/GPU_FARM.md, the C16 pattern).
  const watch = tab => tab.on('pageerror', error => report.errors.push(error.message));
  const url = new URL('?debug=1&test=1&world=' + WORLD, server.resolvedUrls.local[0]);
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 16_000, polling: 30 }, ...args);
  const ready = () => wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 2);
  const locked = () => wait(() => document.pointerLockElement?.tagName === 'CANVAS');
  const act = key => page.keyboard.press(key);
  const fixture = (method, ...args) => page.evaluate((method, args) => window.__opencityTest[method](...args), method, args);
  const money = (method, ...args) => page.evaluate((method, args) => window.__opencityTest.moneyFixture[method](...args), method, args);
  const cash = () => money('funds');
  // B11: getting out is animated. It ends by standing the player at the door (undoing a teleport), and quick save refuses
  // until it is over.
  const settled = () => wait(() => !window.__opencityTest.player().transfer);
  const onFoot = async (position, yaw = 0) => {
    await settled();
    const frame = await page.evaluate((position, yaw) => {
      const { player, getFrameCount } = window.__opencity;
      player.teleport({ position, yaw });
      return getFrameCount();
    }, position, yaw);
    await wait(frame => window.__opencity.getFrameCount() > frame, frame);
  };
  const snap = label => page.screenshot({ path: `${out}/${label}.png` });
  const shop = '.shop-dialog[open]';
  const click = id => page.click(`${shop} [data-command="${id}"]`);
  const back = async () => { await page.click(shop + ' > button:last-child'); await locked(); };
  const prompt = text => wait(text => document.querySelector('.wallet-prompt').textContent.includes(text), text);
  const shopTitle = async text => {
    await act('j');
    await wait(text => document.querySelector('.shop-dialog[open] h2')?.textContent === text, text);
  };
  const status = text => wait(text => document.querySelector('.shop-feedback')?.textContent.includes(text), text);
  const setAmount = async value => {
    await page.click(shop + ' input');
    await page.keyboard.down('Control');
    await act('a');
    await page.keyboard.up('Control');
    await page.keyboard.type(String(value));
  };
  async function hold(key, check, ...args) {
    await page.keyboard.down(key);
    try { await wait(check, ...args); }
    finally { await page.keyboard.up(key); }
  }
  async function stop() {
    await page.keyboard.down('s');
    try { await hold('w', () => Math.hypot(...window.__opencity.getDriveState().car.linear) < .33); }
    finally { await page.keyboard.up('s'); }
  }
  async function driveInto(id, bay, direction) {
    const [x, y, z] = bay;
    await fixture('placeCar', id, [x, y, z - direction * 3.2], direction === 1 ? 0 : Math.PI);
    await hold('w', (z, direction) => (window.__opencity.getDriveState().car.position[2] - z) * direction >= -1.05, z, direction);
    await stop();
  }
  async function enter(id) {
    await fixture('approachSeat', id, 'driver');
    await act('f');
    await wait(id => window.__opencityTest.player().car === id, id);
    await delay(700);
  }
  async function saveSlots() {
    await onFoot(safehouse);
    await act('j');
    await page.waitForSelector('.mission-phone[open]');
  }
  const slot = text => page.locator(`::-p-xpath(//dialog[contains(@class,'mission-phone')]//button[text()='${text}'])`).click();
  async function wheelAndPaint(id) {
    return page.evaluate(id => {
      const car = window.__opencity.getState().vehicles.cars.find(car => car.id === id);
      return car && { health: car.health, engine: car.engineDamage, tires: Object.values(car.tires).map(tire => tire.state),
        paint: car.paint, position: car.position, dent: window.__opencityTest.visualStats(id) };
    }, id);
  }

  page = await freshPage(browser, page, { setup: watch });
  await page.goto(url.href);
  await ready();
  assert.equal(await page.$eval('#quality', el => el.textContent), 'MEDIUM');
  report.renderer = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  });
  assert.doesNotMatch(report.renderer, /SwiftShader|llvmpipe|Software|Basic Render/i);
  console.log('Default MEDIUM, hardware GPU:', report.renderer);
  await page.click('#capture');
  await locked();
  const yaw = await page.evaluate(() => window.__opencity.player.getPose().cameraYaw);
  await page.mouse.move(660, 380);
  await wait(yaw => Math.abs(window.__opencity.player.getPose().cameraYaw - yaw) > .005, yaw);
  await snap('default-city');
  url.searchParams.set('ambient', 'off');
  page = await freshPage(browser, page, { setup: watch });
  await page.goto(url.href);
  await ready();
  await page.click('#capture');
  await locked();
  await money('grantCash', 625);

  for (const tier of ['MEDIUM', 'LOW', 'MINIMAL', 'HIGH']) {
    await wait(tier => document.querySelector('#quality').textContent === tier, tier);
    await onFoot([armory[0], armory[1], armory[2] - 4.5]);
    await hold('w', z => window.__opencityTest.player().position[2] > z - 2.15 &&
      document.querySelector('.wallet-prompt').textContent.includes('Latch & Lead'), armory[2]);
    await snap('armory-' + tier.toLowerCase());
    await shopTitle('Latch & Lead');
    await back();
    report.tiers.push(tier);
    await act('q');
  }

  await onFoot([atms[0][0], atms[0][1], atms[0][2] - 3]);
  await hold('w', () => document.querySelector('.wallet-prompt').textContent.includes('Quay Credit'));
  await snap('atm-street');
  await shopTitle('Quay Credit');
  await setAmount(200);
  await click('deposit');
  await status('Deposit complete');
  await setAmount(201);
  await click('withdraw');
  await status('Insufficient bank funds.');
  await setAmount(60);
  await delay(420);
  await click('withdraw');
  await status('Withdraw complete');
  assert.deepEqual(await cash(), { cash: 835, bank: 140 });
  await snap('atm-withdraw');
  await back();
  report.checks.push('Walked up to the ATM, deposited $200, withdrew $60 and rejected an overdraft.');

  await onFoot([store[0], store[1], store[2] - 3.8]);
  await money('hurt', 45);
  await hold('w', () => document.querySelector('.wallet-prompt').textContent.includes('Wren Corner Market'));
  await shopTitle('Wren Corner Market');
  await click('health');
  await status('Paid $50');
  assert.equal(await page.$eval(shop + ' [data-command="health"]', node => node.disabled), true);
  await click('armor');
  await status('Paid $70');
  await snap('market-stock');
  await back();
  assert.equal((await fixture('player')).health, 100);

  await onFoot([armory[0] + 2.7, armory[1], armory[2] - 4], -.55);
  await snap('armory-oblique');
  await onFoot([armory[0], armory[1], armory[2] - 1.55]);
  await act('1'); // W2 slot keys: 1 sidearm, 2 long gun
  assert.equal((await fixture('inventory')).selected, 'kestrel');
  await shopTitle('Latch & Lead');
  await click('tab-primary');
  await click('tern');
  await status('Paid $165');
  await click('tab-ammo');
  // W2 store: ammunition is sold by catalog box (30 pistol rounds for $30) and the last box is a pro-rata top-up.
  let funds = (await cash()).cash;
  for (const price of [30, 15]) {
    await page.click(shop + ' [data-command="kestrel-ammo"]', { count: 2 });
    await status('Paid $' + price);
    funds -= price;
    assert.equal((await cash()).cash, funds);
    await delay(420);
  }
  assert.equal(await page.$eval(shop + ' [data-command="kestrel-ammo"]', node => node.disabled), true);
  await click('tern-ammo');
  await status('Paid $45');
  // W2 ammo costs $45 less than the old three $30 boxes; the shears ($45) keep the garage step below its cash threshold.
  await click('tab-melee');
  await click('shear');
  await status('Paid $45');
  await click('tab-ammo');
  await snap('armory-stock');
  await back();
  await act('2');
  assert.equal((await fixture('inventory')).selected, 'tern');
  report.checks.push('Bought first aid, a vest, the carbine and ammo. A double-click bought one box, and the full pistol reserve blocked purchase.');

  await onFoot(homeDesk);
  await shopTitle('Wren Flat Garage');
  await click('buy-car');
  await status('Paid $240');
  await back();
  const id = await money('owned');
  assert.ok(id);
  await snap('wren-purchased');
  await enter(id);
  await driveInto(id, respray, 1);
  await prompt('Repair or respray');
  await money('damageCar', id);
  await wait(id => window.__opencityTest.car(id).tires.FL.state !== 'intact', id);
  const damaged = await wheelAndPaint(id);
  assert.ok(damaged.health < 1 && damaged.engine > 0 && damaged.dent);
  await fixture('lookAt', [respray[0] + 3.55, 1.65, respray[2] + 5.3], [respray[0], .85, respray[2]]);
  await delay(240);
  await snap('garage-damaged');
  await shopTitle('Slant Motor Works');
  await click('repair');
  await status('Paid $90');
  await click('#81475e');
  await status('Insufficient cash.');
  const repaired = await wheelAndPaint(id);
  assert.equal(repaired.health, 1);
  assert.equal(repaired.engine, 0);
  assert.deepEqual(repaired.tires, ['intact', 'intact', 'intact', 'intact']);
  assert.equal(repaired.dent, undefined);
  assert.equal(repaired.paint, damaged.paint);
  await back();
  await money('grantCash', 120);
  await prompt('Repair or respray');
  await shopTitle('Slant Motor Works');
  // The crime is reported between the respray's shrunken search circle (40 % of the escape range) and the full one, so the respray is
  // what lets the star go. SMOKE-FIX: the escape range scales with city.policeScale (2.2 in the real world: 123 m, 49 m after a
  // respray); the fixed 29 m was the legacy scale (56 m, 22 m), so in the real world the player never left the search.
  await money('wanted', 1, { x: respray[0] + 29 * (city.policeScale ?? 1), y: respray[1], z: respray[2] });
  assert.equal((await fixture('wanted')).stars, 1);
  await click('#81475e');
  await status('Paid $120');
  assert.equal((await wheelAndPaint(id)).paint, '#81475e');
  await snap('garage-service');
  await back();
  await wait(() => window.__opencityTest.wanted().changedDescription);
  await wait(() => window.__opencityTest.wanted().stars === 0);
  await snap('garage-resprayed');
  await fixture('clearLookAt');
  report.checks.push('Drove into Slant Motor Works. Paid for body, engine, tyre and deformation reset. Insufficient cash blocked paint, then a paid respray cleared one star.');

  // SMOKE-FIX: the car comes into the home bay from its open side. Legacy: from +z (the run-up 3.2 m past the bay). Real: the bay is
  // 2.6 m out in front of the Wren Flat's garage door, which faces -z (real-city.js economyOf), so a +z run-up started the car 0.6 m
  // inside the building, the body pushed out against the door (front lamp off) and the dents broke the save round-trip compare.
  await driveInto(id, homeBay, WORLD === 'real' ? 1 : -1);
  await prompt('Wren Flat Garage');
  await shopTitle('Wren Flat Garage');
  await click('park');
  await locked();
  await settled();
  assert.equal((await fixture('player')).car, null);
  await snap('wren-parked');
  await act('k');
  const expected = { funds: await cash(), inventory: await fixture('inventory'), car: await wheelAndPaint(id) };
  await saveSlots();
  await slot('Save in slot 2');
  await slot('Resume');
  await locked();
  await money('grantCash', 100);
  await act('l');
  assert.deepEqual(await cash(), expected.funds);
  const again = page.url();
  page = await freshPage(browser, page, { setup: watch });
  await page.goto(again);
  await ready();
  await page.click('#capture');
  await locked();
  await saveSlots();
  await slot('Load slot 2');
  await locked();
  assert.deepEqual(await cash(), expected.funds);
  assert.deepEqual(await fixture('inventory'), expected.inventory);
  const { position: restoredPosition, ...restoredCar } = await wheelAndPaint(id);
  const { position: savedPosition, ...savedCar } = expected.car;
  assert.deepEqual(restoredCar, savedCar);
  assert.ok(Math.hypot(...restoredPosition.map((value, i) => value - savedPosition[i])) < .15,
    'Reloaded car stayed in its parking spot');
  assert.equal(await money('owned'), id);
  await wait(id => Object.values(window.__opencityTest.car(id).parts).every(part => !part.fraction), id);
  await fixture('lookAt', [homeBay[0] - 5.2, 1.75, homeBay[2] - 5], [homeBay[0], .85, homeBay[2]]);
  await delay(350);
  await snap('wren-reloaded');
  await fixture('clearLookAt');
  // What the pause menu does around this Escape, for the failure report (real r8: it was never seen open).
  await page.evaluate(() => {
    const menu = document.querySelector('.pause-menu'), log = window.__pauseLog = [], at = () => Math.round(performance.now());
    new MutationObserver(() => log.push(`${menu.open ? 'open' : 'closed'} ${at()}`)).observe(menu, { attributes: true, attributeFilter: ['open'] });
    menu.addEventListener('cancel', () => log.push(`cancel ${at()}`), true);
    window.addEventListener('keydown', event => {
      if (event.code === 'Escape') log.push(`Escape ${at()} lock=${Boolean(document.pointerLockElement)} focus=${document.hasFocus()}`);
    }, true);
  });
  await act('Escape');
  await page.waitForSelector('.pause-menu[open]');
  await snap('pause-map');
  await page.click('.pause-menu [data-tab="resume"]');
  await locked();
  report.checks.push('Parked the car using real driving input, quick-loaded, then reloaded the page and restored slot 2 with the same bank, loadout, car, paint and position.');

  const trunk = vehicleModel('mote_hatch').definition.cargo.part;
  await fixture('approachPart', id, trunk);
  await fixture('openPart', id, trunk);
  await wait(id => window.__opencityTest.car(id).cargo.accessible, id);
  assert.equal((await fixture('putCargo', id)).ok, true);
  await onFoot(homeDesk);
  await shopTitle('Wren Flat Garage');
  await click('sell');
  await status('Empty the trunk');
  assert.equal(await money('owned'), id);
  await snap('sale-cargo-refused');
  await back();
  await fixture('approachPart', id, trunk);
  assert.equal((await fixture('takeCargo', id)).ok, true);
  await onFoot(homeDesk);
  await shopTitle('Wren Flat Garage');
  const beforeSale = await cash();
  await click('sell');
  await status('Car sold');
  assert.deepEqual(await cash(), { ...beforeSale, cash: beforeSale.cash + 140 });
  await back();
  await act('k');
  await act('l');
  assert.equal(await money('owned'), null);
  assert.equal(await wheelAndPaint(id), undefined);
  report.checks.push('A loaded trunk blocked sale. Emptying it allowed sale, and the car stayed gone after quick-load.');

  const [x, y, z] = homeBay;
  const claim = await fixture('spawnCar', [x, y, z], { modelId: 'vireo_coupe', yaw: Math.PI });
  await enter(claim);
  await prompt('Wren Flat Garage');
  await shopTitle('Wren Flat Garage');
  await click('claim');
  await status('Car registered');
  assert.equal(await money('owned'), claim);
  await click('park');
  await locked();
  await settled();
  await act('k');
  await act('l');
  assert.equal(await money('owned'), claim);
  await money('wreck', claim);
  assert.equal(await money('owned'), null);
  await act('k');
  await act('l');
  assert.equal(await wheelAndPaint(claim), undefined);
  report.checks.push('Claimed a car from the driver seat. Wrecking the parked car removed ownership and a save/load suppressed the wreck.');
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  if (page) {
    report.last = await page.evaluate(() => ({
      prompt: document.querySelector('.wallet-prompt')?.textContent, modal: document.querySelector('dialog[open]')?.innerText,
      car: window.__opencity?.getDriveState().car?.position, player: window.__opencityTest?.player().position,
      // Where a key press goes: the game ignores keys aimed into a <dialog>, and Escape opens the pause menu only from the game.
      focus: document.activeElement && (document.activeElement.closest('dialog')?.className ?? `${document.activeElement.tagName}#${document.activeElement.id}`),
      hasFocus: document.hasFocus(), pointerLock: document.pointerLockElement?.tagName ?? null,
      dialogs: [...document.querySelectorAll('dialog')].map(dialog => `${dialog.className}:${dialog.open ? 'open' : 'closed'}`),
      pauseLog: window.__pauseLog,
    })).catch(() => undefined);
    await page.screenshot({ path: out + '/failed.png' }).catch(() => {});
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  try {
    try { await browser?.close(); } finally { await server?.close(); }
    await writeFile(out + '/report.json', JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  } finally { release(); }
}
