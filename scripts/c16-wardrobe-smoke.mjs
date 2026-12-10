// C16 wardrobe smoke, as the player on every tier: walk into Thread & Tack with real keys, try on and buy clothes and
// accessories in the mirror, try a full-face helmet and undo it, walk into Brass Comb for a haircut, dye, beard and makeup,
// then compare the street look before and after (chase camera and a front photo). On HIGH it also saves in slot 2, reloads
// and loads the slot back; on the last tier it repeats a fitting visit twice to check nothing leaks. Needs a build (OPENCITY_SMOKE_BUILD, default dist) and holds the shared .build-lock.
//   node scripts/with-build-lock.mjs -- node scripts/c16-wardrobe-smoke.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { economyLocations } from '../src/game/economy/locations.js';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD, cityFor } from './lib/world.mjs';
import { freshPage } from './smoke-page.mjs';

const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const out = process.env.OPENCITY_SMOKE_OUT ?? 'test-results/c16-wardrobe';
const tiers = (process.env.OPENCITY_TIERS ?? 'HIGH,MEDIUM,LOW,MINIMAL').split(',');
const city = await cityFor();
const { outfitter, barber } = economyLocations(city);
const { homeDesk } = economyLocations(city);
// R7-8b: legacy keeps its fixture spot for the phone; the real city stands at the home-desk anchor
const legacyHome = WORLD === 'real' ? null : city.coordinates[Math.floor(city.grid.blocks / 2) - 1];
const safehouse = WORLD === 'real' ? homeDesk : [legacyHome + 7.3, .16, legacyHome + 20];
const release = await acquireBuildLock(process.cwd());
const report = { renderer: null, tiers: [], persistence: null, leak: null, errors: [], otherLanes: [] };
// Shader errors from another lane's water materials (C15) are reported apart and do not fail this smoke.
const otherLane = text => /Material Name: Water(\(|Splash)/.test(text);
let server, browser, page;

try {
  await mkdir(out, { recursive: true });
  server = await preview({ build: { outDir: process.env.OPENCITY_SMOKE_BUILD ?? 'dist' },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_SMOKE_PORT ?? 5581), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1280, height: 800 } });
  const logError = text => (otherLane(text) ? report.otherLanes : report.errors).push(text);
  // Every load (each tier, and the one that replaces a reload) gets a page of its own in the same browser context:
  // a second load in one tab keeps the first alive (docs/GPU_FARM.md, the C16 pattern).
  const watch = tab => {
    tab.on('pageerror', error => logError(error.message));
    tab.on('console', message => { if (message.type() === 'error') logError(message.text()); });
  };
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 20_000, polling: 50 }, ...args);
  const ready = () => page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 2,
    { timeout: 90_000, polling: 100 });
  const locked = () => wait(() => document.pointerLockElement?.tagName === 'CANVAS');
  const fixture = (method, ...args) => page.evaluate((method, args) => window.__opencityTest[method](...args), method, args);
  const cash = () => page.evaluate(() => window.__opencity.economy.cash);
  const worn = () => page.evaluate(() => window.__opencity.wardrobe.worn());
  const saved = () => page.evaluate(() => window.__opencity.wardrobe.capture());
  const frames = async (count = 3) => {
    const frame = await page.evaluate(() => window.__opencity.getFrameCount());
    await wait((frame, count) => window.__opencity.getFrameCount() >= frame + count, frame, count);
  };
  const place = async (position, yaw = 0) => {
    await page.evaluate((position, yaw) => window.__opencity.player.teleport({ position, yaw }), position, yaw);
    await frames(4);
  };
  const placeNamed = async (name, offset, yaw) => {
    await page.evaluate((name, offset, yaw) => window.__opencityTest.goto(name, { ...offset, yaw }), name, offset, yaw);
    await frames(4);
  };
  const snap = label => page.screenshot({ path: `${out}/${label}.png` });
  const dialog = '.outfitter-dialog[open]';
  const settled = () => wait(sel => {
    const node = document.querySelector(sel);
    return node?.querySelector('.outfitter-tabs') && node.querySelector('.shop-feedback')?.textContent !== 'Fitting…';
  }, dialog);
  /** Clicks the dialog button labelled `label` (item name, swatch title or action; 'Buy' matches 'Buy · $n'). Tabs: tab(). */
  async function choose(label, tabs = false) {
    const found = await page.evaluate((sel, label, tabs) => {
      const buttons = [...document.querySelector(sel).querySelectorAll('button')]
        .filter(node => node.classList.contains('outfitter-tab') === tabs);
      const name = node => node.title || (node.firstChild?.nodeType === 3 ? node.firstChild.textContent : node.textContent);
      const node = buttons.find(node => name(node) === label) ?? buttons.find(node => label === 'Buy' && node.textContent.startsWith('Buy'));
      if (!node || node.disabled) return node ? 'disabled' : 'missing';
      node.click();
      return 'ok';
    }, dialog, label, tabs);
    assert.equal(found, 'ok', `button "${label}" is ${found}`);
    await settled();
  }
  const tab = label => choose(label, true);
  const status = () => page.$eval(`${dialog} .shop-feedback`, node => node.textContent);
  const basket = () => page.$$eval(`${dialog} .outfitter-basket p`, rows => rows.map(row => row.textContent));
  /** Walks forward with real keys from outside a kiosk until its prompt shows, then opens it with the shop key. */
  async function walkIn(origin, name) {
    await place([origin[0], origin[1], origin[2] - 4.6], 0);
    await page.keyboard.down('w');
    try {
      // The prompt shows once inside the fitting room; walking on to the room's middle is the fallback check.
      await wait((name, z) => {
        const position = window.__opencity.player.getPose().position;
        return document.querySelector('.wallet-prompt')?.textContent.includes(name) || (position[2] ?? position.z) > z;
      }, name, origin[2] - 1.2);
    } finally { await page.keyboard.up('w'); }
    const shown = await page.$eval('.wallet-prompt', node => node.textContent);
    assert.ok(shown.includes(name), `prompt "${shown}" names ${name}`);
    await delay(250);
    await page.keyboard.press('j');
    await wait(sel => document.querySelector(sel), dialog);
    await settled();
    await delay(900);          // the mirror eases into its framing
    assert.equal(await page.$eval('.wallet-prompt', node => node.textContent), '', 'no street prompt over the shop');
  }
  async function leave() {
    await page.$$eval(`${dialog} .shop-actions button`, nodes => nodes.find(node => node.textContent === 'Leave').click());
    await wait(sel => !document.querySelector(sel), dialog);
    try { await locked(); }
    catch { await page.click('#capture'); await locked(); }
  }
  /** Chase-camera and front photos of the player on the plaza. */
  async function street(label, tier) {
    const spot = [outfitter[0] + 3.5, .16, outfitter[2] - 7];
    await place(spot, 0);
    await delay(700);
    await snap(`${tier}-${label}-chase`);
    await fixture('lookAt', [spot[0] + 0.7, 1.45, spot[2] + 2.5], [spot[0], 1.05, spot[2]]);
    await frames(3);
    await delay(250);
    await snap(`${tier}-${label}-front`);
    await fixture('clearLookAt');
    const state = await page.evaluate(() => window.__opencity.getState());
    return { fps: state.fps, calls: state.calls, triangles: state.triangles, geometries: state.memory.geometries, textures: state.memory.textures };
  }
  const memory = async () => {
    await frames(4);
    return page.evaluate(() => ({ ...window.__opencity.getState().memory }));
  };
  /** One fitting visit that tries things on and leaves without buying: a jacket, a full-face helmet, a watch. */
  async function browse() {
    await walkIn(outfitter, 'Thread & Tack');
    await tab('Jackets');
    await choose('Trench coat');
    await tab('Helmets');
    await choose('Full-face helmet');
    await tab('Wrist');
    await choose('Wristwatch');
    await leave();
    await place([outfitter[0] + 3.5, .16, outfitter[2] - 7], 0);
    await delay(500);
  }

  for (const tier of tiers) {
    const row = { tier };
    page = await freshPage(browser, page, { setup: watch });
    await page.goto(new URL(`?debug=1&test=1&quality=${tier}&world=${WORLD}`, server.resolvedUrls.local[0]).href);
    await ready();
    assert.equal(await page.$eval('#quality', node => node.textContent), tier);
    report.renderer ??= await page.evaluate(() => {
      const gl = document.querySelector('#game canvas').getContext('webgl2');
      return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
    });
    assert.doesNotMatch(report.renderer, /SwiftShader|llvmpipe|Software|Basic Render/i);
    await page.click('#capture');
    await locked();
    row.startCash = await cash();
    row.before = await street('1-before', tier);
    row.preset = await worn();

    // Thread & Tack: hoodie in mustard instead of the jacket, shorts and shoes; aviators and a beanie; buy.
    await walkIn(outfitter, 'Thread & Tack');
    await snap(`${tier}-2-outfitter-open`);
    await choose('Hoodie');
    await choose('Mustard');
    await tab('Jackets');
    await choose('None');
    await tab('Bottoms');
    await choose('Shorts');
    await tab('Shoes');
    await choose('Shoes');
    await delay(700);
    await snap(`${tier}-3-outfitter-tried`);
    await tab('Glasses');
    await choose('Aviator sunglasses');
    await tab('Hats');
    await choose('Beanie');
    await choose('Olive');
    await delay(900);
    await snap(`${tier}-4-outfitter-head`);
    row.outfitterBill = await basket();
    const outfitterCash = await cash();
    await choose('Buy');
    row.outfitterStatus = await status();
    assert.match(row.outfitterStatus, /^Paid \$\d+/);
    row.outfitterPaid = outfitterCash - await cash();
    assert.equal(row.outfitterPaid, 35 + 16 + 36 + 55 + 14, 'hoodie, shorts, shoes, aviators and a beanie');
    if (tier === tiers[0]) {
      await page.setViewport({ width: 430, height: 900 });
      await delay(800);
      await snap(`${tier}-4b-outfitter-narrow`);
      await page.setViewport({ width: 1280, height: 800 });
      await delay(500);
    }
    // A full-face helmet hides the hair, the hat and the glasses; undo puts the bought look back for free.
    await tab('Helmets');
    await choose('Full-face helmet');
    row.helmetHidden = await page.evaluate(() => window.__opencity.wardrobe.hidden());
    for (const slot of ['hair', 'hat', 'glasses']) assert.ok(row.helmetHidden.includes(slot), `helmet hides ${slot}`);
    await delay(900);
    await snap(`${tier}-5-helmet`);
    await tab('Glasses');
    assert.ok(await page.$eval(dialog, node => node.textContent.includes('Hidden under the helmet')), 'the glasses tab says so');
    await choose('Undo changes');
    assert.equal((await worn()).helmet ?? null, null);
    await leave();
    row.afterOutfitter = await worn();
    assert.equal(row.afterOutfitter.top, 'hoodie');
    assert.equal(row.afterOutfitter.glasses, 'sunglasses_aviator');

    // Brass Comb: afro, plum dye, full beard, smoky eyes; buy. The barber takes the beanie off and hands it back.
    await walkIn(barber, 'Brass Comb');
    assert.equal((await worn()).hat ?? null, null, 'no hat in the barber chair');
    await snap(`${tier}-6-barber-open`);
    await choose('Afro');
    await tab('Hair colour');
    await choose('Plum');
    await tab('Beard');
    await choose('Full beard');
    await tab('Makeup');
    await choose('Eyes: Smoke');
    await delay(900);
    await snap(`${tier}-7-barber-after`);
    row.barberBill = await basket();
    const barberCash = await cash();
    await choose('Buy');
    row.barberPaid = barberCash - await cash();
    assert.equal(row.barberPaid, 25 + 20 + 15 + 12, 'haircut, dye, beard and makeup');
    await leave();
    await wait(() => window.__opencity.wardrobe.worn().hat === 'beanie');
    const look = (await saved()).look;
    assert.equal(look.hair.style, 'afro01');
    assert.equal(look.facialHair.style, 'fullBeard');
    assert.equal(look.makeup.lids.color, '#2e2a2c');

    row.after = await street('8-after', tier);
    row.endCash = await cash();
    report.tiers.push(row);
    console.log(tier, 'paid', row.outfitterPaid, '+', row.barberPaid, 'fps', row.before.fps, '->', row.after.fps,
      'calls', row.before.calls, '->', row.after.calls, 'tris', row.before.triangles, '->', row.after.triangles);

    if (tier === tiers[0]) {
      // Persistence: save in slot 2, reload (the preset look comes back), load slot 2 (the bought look comes back).
      const expected = await saved();
      await place(safehouse);
      await page.keyboard.press('j');
      await page.waitForSelector('.mission-phone[open]');
      const slot = text => page.locator(`::-p-xpath(//dialog[contains(@class,'mission-phone')]//button[text()='${text}'])`).click();
      await slot('Save in slot 2');
      await slot('Resume');
      await locked();
      const again = page.url();
      page = await freshPage(browser, page, { setup: watch });
      await page.goto(again);
      await ready();
      await page.click('#capture');
      await locked();
      const fresh = await saved();
      assert.notDeepEqual(fresh.look, expected.look, 'a reload starts in the preset look');
      await place(safehouse);
      await page.keyboard.press('j');
      await page.waitForSelector('.mission-phone[open]');
      await slot('Load slot 2');
      await locked();
      await wait(() => window.__opencity.wardrobe.worn().top === 'hoodie' && window.__opencity.wardrobe.worn().glasses === 'sunglasses_aviator');
      const restored = await saved();
      assert.deepEqual(restored.look, expected.look);
      assert.deepEqual(restored.owned, expected.owned);
      await street('9-reloaded', tier);
      report.persistence = { owned: restored.owned, hair: restored.look.hair, facialHair: restored.look.facialHair };
      console.log('Slot 2 save, reload and load restored the look and', restored.owned.length, 'owned items');

      // C15 wet hook (report only: needs the water lane in the build): wade into the sea off the beach with real keys.
      if (await page.evaluate(() => Boolean(window.__opencity.water))) {
        await placeNamed('beach', { dx: -6 }, Math.PI / 2);   // R7-8b: the beach anchor, 6 m inland of the waterline
        await delay(800);
        await page.keyboard.down('w');
        try {
          await wait(() => window.__opencity.wardrobe.wetness().level > 0.6).catch(() => {});
          await delay(1200);
        } finally { await page.keyboard.up('w'); }
        await delay(600);
        report.wet = await page.evaluate(() => ({ ...window.__opencity.wardrobe.wetness(), pose: window.__opencity.player.getPose().position }));
        await snap(`${tier}-10-wet-chase`);
        console.log('Wading: wetness', JSON.stringify(report.wet));
      }
    }

    if (tier === tiers.at(-1)) {
      // Leak check: the second of two identical visits must not leave geometries, textures or programs behind.
      await browse();
      const first = await memory();
      await browse();
      const second = await memory();
      report.leak = { tier, first, second };
      console.log('Repeat visit memory', JSON.stringify(first), '->', JSON.stringify(second));
      assert.ok(second.geometries - first.geometries < 20, `geometries ${first.geometries} -> ${second.geometries}`);
      assert.ok(second.textures - first.textures < 4, `textures ${first.textures} -> ${second.textures}`);
    }
  }
  if (report.otherLanes.length) console.log('Shader errors from other lanes (not C16):', report.otherLanes.length);
  assert.deepEqual(report.errors.filter(text => !/favicon|Failed to load resource/.test(text)), []);
  console.log('C16 wardrobe smoke passed on', tiers.join(', '), 'with', report.renderer);
} catch (error) {
  report.failure = String(error?.stack ?? error);
  if (page) await page.screenshot({ path: `${out}/failure.png` }).catch(() => {});
  throw error;
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2)).catch(() => {});
  await browser?.close();
  await new Promise(done => server?.httpServer.close(done) ?? done());
  release();
}
