import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';

const root = process.cwd();
const out = resolve(root, 'test-results/b3-melee');
const build = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const release = await acquireBuildLock(root);
const report = { checks: [], tiers: {}, errors: [], passed: false };
let server, browser, page;

const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 9000 }, ...args);
const read = () => page.evaluate(() => window.__opencity.combat.getState());
const snap = name => page.screenshot({ path: resolve(out, name + '.png') });
const person = id => page.evaluate(id => window.__opencityTest.person(id), id);
async function trigger() {
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });
}

async function start(tier, isolated = true) {
  const params = new URLSearchParams({ test: '1', debug: '1', seed: '1704' });
  if (tier) params.set('quality', tier);
  if (isolated) params.set('ambient', 'off');
  await page.goto(new URL('?' + params, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { timeout: 30_000 });
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await page.evaluate(() => {
    window.__b3 = [];
    for (const type of ['combat:melee-swing', 'combat:melee-contact', 'combat:pedestrian-hit', 'police:melee',
      'police:on-foot', 'wanted:reported', 'economy:mugging-resolved']) {
      window.__opencity.on(type, detail => window.__b3.push({ ...detail, type }));
    }
  });
  assert.equal((await read()).selected, 'fists');
}

async function place(type, yaw = 0, reach = 1.04) {
  const player = [22, .16, 16.8];
  const target = [player[0] + Math.sin(yaw) * reach, .16, player[2] + Math.cos(yaw) * reach];
  const id = await page.evaluate(({ type, player, target, yaw }) => {
    window.__opencity.player.teleport({ position: player, yaw });
    return window.__opencityTest.moneyFixture.person(target, type);
  }, { type, player, target, yaw });
  await wait(id => window.__opencityTest.person(id)?.visible, id);
  await wait(() => window.__opencity.player.getPose().grounded);
  return id;
}

async function captureMelee(name, move, at) {
  await wait((move, at) => {
    const melee = window.__opencity.combat.getState().melee;
    return melee.move === move && melee.elapsed >= at;
  }, move, at);
  await snap(name);
}

async function register(label, fn) {
  console.log('RUN ' + label);
  await fn();
  report.checks.push(label);
  console.log('PASS ' + label);
}

try {
  assert.ok(chrome, 'Set CHROME_PATH to Chrome or Edge');
  await mkdir(out, { recursive: true });
  server = await preview({
    root, build: { outDir: build },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_B3_PORT ?? 5597), strictPort: true },
  });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1200, height: 760, deviceScaleFactor: 1 },
  });
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 400) report.errors.push(response.status() + ' ' + response.url());
  });
  await start();
  report.renderer = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  });
  assert.ok(report.renderer && !/swiftshader|llvmpipe|basic render/i.test(report.renderer), report.renderer);
  assert.equal(await page.evaluate(() => window.__opencity.getState().quality), 'MEDIUM');

  for (const [index, tier] of ['MEDIUM', 'HIGH', 'LOW', 'MINIMAL'].entries()) {
    await register(tier + ' contact and guard', async () => {
      if (index) await start(tier);
      const id = await place(3, index * .42 - .2);
      await trigger();
      await wait(id => window.__opencityTest.person(id).health < 100, id);
      await page.mouse.down({ button: 'right' });
      await wait(() => window.__opencity.combat.getState().melee.blocking);
      await snap('guard-' + tier.toLowerCase());
      await page.mouse.up({ button: 'right' });
      const state = await read();
      assert.equal(state.melee.landed, 1);
      assert.equal((await person(id)).health, 89);
      assert.ok(state.audio.events.some(event => event.key === 'melee-body'));
      report.tiers[tier] = { health: (await person(id)).health, melee: state.melee };
    });
  }

  await register('civilian boxes back, player blocks and sidesteps, then knocks them down', async () => {
    await start('MEDIUM');
    const id = await place(2);
    await trigger();
    await wait(id => window.__opencityTest.person(id).health < 100, id);
    await page.mouse.down({ button: 'right' });
    await wait(() => window.__opencity.combat.getState().melee.blocks > 0);
    await snap('civilian-counter');
    await page.mouse.up({ button: 'right' });
    for (let tries = 0; tries < 4 && (await read()).melee.dodges === 0; tries++) {
      await wait((id, previous) => window.__b3.filter(event => event.type === 'combat:melee-swing' &&
        event.source === 'pedestrian' && event.id === id).length >= previous, id, 3 + tries);
      await page.keyboard.press('p');
      await delay(400);
    }
    await snap('sidestep-fight');
    for (let tries = 0; tries < 15; tries++) {
      const current = await read();
      const target = current.pedestrians.actors.find(actor => actor.id === id);
      if (target.reaction === 'downed') break;
      // Track the opponent with ordinary mouse input between attacks.
      const offset = await page.evaluate(id => {
        const { position, cameraYaw } = window.__opencity.player.getPose();
        const target = window.__opencityTest.person(id).position;
        const turn = Math.atan2(target[0] - position[0], target[2] - position[2]) - cameraYaw;
        return { dx: Math.round(-Math.atan2(Math.sin(turn), Math.cos(turn)) / .0025),
          distance: Math.hypot(target[0] - position[0], target[2] - position[2]) };
      }, id);
      if (offset.dx) {
        const session = await page.createCDPSession();
        try { await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 600 + offset.dx, y: 380 }); }
        finally { await session.detach(); }
      }
      if (offset.distance > 1.25) {
        await page.keyboard.down('w');
        await delay(Math.min(520, (offset.distance - 1) * 500));
        await page.keyboard.up('w');
      }
      await page.keyboard.press(tries % 3 === 0 ? 'n' : 'Digit3');
      if (tries % 3 !== 0) await trigger();
      await delay(tries % 3 === 0 ? 840 : 475);
    }
    await wait(id => window.__opencity.combat.getState().pedestrians.actors.some(actor => actor.id === id && actor.reaction === 'downed'), id);
    await snap('knockdown');
    await wait(id => window.__opencity.combat.getState().pedestrians.actors.some(actor => actor.id === id && actor.reaction === 'recovering'), id);
    await snap('get-up');
    const stats = (await read()).melee;
    assert.ok(stats.blocks > 0);
    assert.ok(stats.dodges > 0, 'At least one incoming strike should contact the dodge window');
  });

  await register('punch then demand and collect wallet', async () => {
    await start('MEDIUM');
    const id = await place(3);
    await trigger();
    await wait(id => window.__opencityTest.person(id).health < 100, id);
    await page.keyboard.press('u');
    await wait(() => document.querySelector('.wallet-prompt').textContent === 'Hands up');
    await snap('punch-and-demand');
    await wait(id => window.__b3.some(event => event.type === 'economy:mugging-resolved' && event.id === id && event.outcome === 'pay'), id);
    await page.keyboard.down('w');
    try { await wait(() => window.__opencity.economy.cash === 411); }
    finally { await page.keyboard.up('w'); }
  });

  await register('firearm switch interrupts swing; whip and reload preserve ammo', async () => {
    await start('MEDIUM');
    const id = await place(3);
    await trigger();
    await wait(() => window.__opencity.combat.getState().melee.move === 'jab');
    await page.keyboard.press('1');
    await delay(360);
    assert.equal((await person(id)).health, 100);
    await page.keyboard.press('i');
    await captureMelee('pistol-whip', 'whip', .19);
    await wait(id => window.__opencityTest.person(id).health < 100, id);
    assert.equal((await read()).weapons[0].rounds, 15);
    await wait(() => !window.__opencity.combat.getState().melee.move);
    await page.mouse.down({ button: 'right' });
    await trigger();
    await wait(() => window.__opencity.combat.getState().weapons[0].rounds === 14);
    await page.mouse.up({ button: 'right' });
    await page.keyboard.press('r');
    await wait(() => window.__opencity.combat.getState().weapons[0].reloadAt !== null);
    await page.keyboard.press('i');
    assert.equal((await read()).melee.move, null);
    await wait(() => window.__opencity.combat.getState().weapons[0].rounds === 15);
    assert.equal((await read()).weapons[0].reserve, 29);
  });

  await register('assault witness generates one star; responding police arrest player', async () => {
    await start('MEDIUM', false);
    const id = await place(3);
    await trigger();
    await wait(id => window.__opencityTest.person(id).health < 100, id);
    await wait(() => window.__opencityTest.wanted().stars === 1);
    await page.waitForFunction(() => !document.querySelector('.wallet-busted').hidden, { timeout: 55_000 });
    await snap('assault-arrest');
    const events = await page.evaluate(() => window.__b3);
    assert.ok(events.some(event => event.type === 'wanted:reported' && event.type !== 'combat:shot' && event.heat === 22));
    report.arrest = events;
  });

  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.errors.push(error.stack);
  if (page) {
    await snap('failure').catch(() => {});
    report.last = await read().catch(() => null);
    report.events = await page.evaluate(() => window.__b3).catch(() => null);
  }
  throw error;
} finally {
  try {
    await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
    await browser?.close();
    await server?.close();
  } finally { release(); }
}
