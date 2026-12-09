import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD } from './lib/world.mjs';
import { freshPage } from './smoke-page.mjs';

const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const out = 'test-results/b4-money';
const release = await acquireBuildLock(process.cwd());
let server, browser, page;
try {
  await mkdir(out, { recursive: true });
  server = await preview({ preview: { host: '127.0.0.1', port: 5544, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1200, height: 760 },
  });
  const watch = tab => {
    tab.setDefaultTimeout(18000);
    tab.on('pageerror', error => console.error(error));
  };
  // Every load gets a page of its own; a second load in one tab keeps the first alive (docs/GPU_FARM.md, C16 pattern).
  async function load(tier, isolated = false) {
    page = await freshPage(browser, page, { setup: watch });
    await page.goto(new URL('?test=1&debug=1&seed=1704&world=' + WORLD + '&quality=' + tier + (isolated ? '&ambient=off' : ''), server.resolvedUrls.local[0]).href);
    await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0);
    await page.click('#capture');
    await page.waitForFunction(() => Boolean(document.pointerLockElement));
    await page.waitForFunction(() => window.__opencity.getFrameCount() > 4);
  }
  async function snap(name) { await page.screenshot({ path: out + '/' + name + '.png' }); }
  async function cash() { return page.evaluate(() => window.__opencity.economy.cash); }
  // R7-8b: `place` takes a point written from the legacy plaza (open ground: moved to the world's fixture-yard); `placeExact` takes a real position.
  async function place(position, yaw = 0) {
    await page.evaluate((position, yaw) => window.__opencity.player.teleport({ position: window.__opencityTest.yard(position), yaw }), position, yaw);
    await delay(350);
  }
  async function placeExact(position, yaw = 0) {
    await page.evaluate((position, yaw) => window.__opencity.player.teleport({ position, yaw }), position, yaw);
    await delay(350);
  }
  const anchor = (name, offset) => page.evaluate((name, offset) => window.__opencityTest.anchor(name, offset), name, offset);
  await load('HIGH');
  // the market counter: the player's spot at the till, and the clerk behind it (R7-8b: from the shop-market-counter anchor in either world)
  const till = (await anchor('shop-market-counter')).position;
  const store = [till[0], till[1], till[2] + 0.7];
  const clerk = [till[0], 1.6, till[2] + 1.55];
  console.log('WebGL renderer:', await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  }));
  for (const [i, tier] of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL'].entries()) {
    if (i) await page.keyboard.press('q');
    await page.waitForFunction(expected => document.querySelector('#quality').textContent === expected, {}, tier);
    await placeExact([store[0] + i - 1.5, store[1], store[2] - 4], (1.5 - i) * 0.22);
    await snap('market-' + tier);
    await placeExact([store[0] + 3.2, store[1], store[2] - 2.8], -0.75);
    await snap('market-side-' + tier);
  }
  await page.keyboard.press('q');
  await page.waitForFunction(() => document.querySelector('#quality').textContent === 'HIGH');
  await placeExact([store[0], store[1], store[2] - 2.6]);
  await page.keyboard.press('1');
  await page.mouse.down({ button: 'right' });
  await page.evaluate(point => window.__opencityTest.aimAt(point), clerk);
  await page.waitForFunction(() => document.querySelector('.wallet-prompt').textContent.includes('filling'));
  await delay(950);
  await snap('holdup');
  await page.keyboard.press('u');
  await page.waitForFunction(() => window.__opencity.economy.getBlips().some(blip => blip.kind === 'cash'));
  await page.mouse.up({ button: 'right' });
  await page.keyboard.down('w');
  try {
    await page.waitForFunction(() => window.__opencity.economy.cash > 350);
  } finally { await page.keyboard.up('w'); }
  await page.waitForFunction(() => window.__opencityTest.wanted().stars >= 2);
  const robberyCash = await cash();
  console.log('Holdup, rushing, cash collection', robberyCash);
  await page.keyboard.press('k');
  await page.evaluate(() => window.__opencityTest.run('seated-death'));
  await page.waitForFunction(() => !window.__opencityTest.player().dead);
  assert.equal(await cash(), robberyCash - 75);
  await snap('hospital');
  await page.keyboard.press('l');
  await page.waitForFunction(expected => window.__opencity.economy.cash === expected, {}, robberyCash);
  console.log('Hospital fee and real K/L', await cash());
  if (!await page.evaluate(() => Boolean(document.pointerLockElement))) {
    await page.click('#capture');
    await page.waitForFunction(() => Boolean(document.pointerLockElement));
  }
  await page.evaluate(() => window.__opencityTest.run('perf-idle'));
  await place([24, 0.16, 20]);
  await page.evaluate(() => window.__opencityTest.moneyFixture.arrestOfficer());
  await page.waitForFunction(() => !document.querySelector('.wallet-busted').hidden);
  assert.equal(await cash(), robberyCash - 150);
  await snap('busted');
  await page.waitForFunction(() => document.querySelector('.wallet-busted').hidden);
  const station = await page.evaluate(() => window.__opencityTest.player().position);
  const policeStation = (await anchor('police-station')).position;   // the anchor stands 3 m short of the station's respawn spot
  assert.ok(Math.hypot(station[0] - policeStation[0], station[2] - (policeStation[2] + 3)) < 1);
  console.log('Arrest, bail and station respawn', await cash());
  let resprayFailure;
  try {
    await page.evaluate(() => window.__opencityTest.moneyFixture.stageRespray());
    await page.waitForFunction(() => window.__opencityTest.wanted().stars === 1 &&
      document.querySelector('.wallet-prompt').textContent.includes('Respray'));
    await page.keyboard.press('u');
    await page.waitForFunction(() => window.__opencityTest.wanted().stars === 0);
    assert.equal(await cash(), robberyCash - 270);
    await snap('respray');
    console.log('Respray cleared the star', await cash());
  } catch (error) {
    await snap('respray-failure');
    resprayFailure = error;
    console.error('Respray check:', error);
  }

  const muggingFailures = [];
  for (const [type, message] of ['Wallet dropped', 'Victim fled', 'Victim fought back'].entries()) {
    let aiming = false;
    try {
      await load('HIGH', true);
      await place([22, 0.16, 16.8]);
      const person = await page.evaluate(type => {
        window.__walletResults = [];
        window.__opencity.on('economy:mugging-resolved', detail => window.__walletResults.push(detail));
        return window.__opencityTest.moneyFixture.person(window.__opencityTest.yard([22, 0.16, 20]), type);
      }, type);
      await page.keyboard.press('1');
      await page.mouse.down({ button: 'right' });
      aiming = true;
      await page.evaluate(() => window.__opencityTest.aimAt(window.__opencityTest.yard([22, 1.45, 20])));
      await page.waitForFunction(() => document.querySelector('.wallet-prompt').textContent === 'Hands up');
      await snap('mugging-' + type);
      await page.waitForFunction(id => window.__walletResults.some(result => result.id === id), {}, person);
      const result = await page.evaluate(id => window.__walletResults.find(item => item.id === id), person);
      assert.equal(result.outcome, ['pay', 'flee', 'fight'][type]);
      await page.mouse.up({ button: 'right' });
      aiming = false;
      if (type === 0) {
        const pickup = await page.evaluate(() => window.__opencity.economy.getBlips().find(blip => blip.kind === 'cash'));
        assert.ok(pickup);
        await place([pickup.x, 0.16, pickup.z - 1.15]);
        await page.keyboard.down('w');
        try {
          await page.waitForFunction(() => window.__opencity.economy.cash === 395);
        } finally { await page.keyboard.up('w'); }
      } else {
        await page.waitForFunction((id, mode) => window.__opencityTest.person(id)?.mode === mode, {}, person,
          type === 1 ? 'flee' : 'fight');
      }
      console.log(message);
    } catch (error) {
      if (aiming) await page.mouse.up({ button: 'right' });
      await snap('mugging-failure-' + type);
      muggingFailures.push(error);
      console.error(message, error);
    }
  }
  if (muggingFailures.length || resprayFailure) {
    throw new AggregateError([...muggingFailures, ...(resprayFailure ? [resprayFailure] : [])], 'B4 verification failed');
  }
} catch (error) {
  if (page) await page.screenshot({ path: out + '/failure.png' });
  throw error;
} finally {
  try { await browser?.close(); } finally {
    try { await server?.httpServer.close(); } finally { release(); }
  }
}
