import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';

const root = process.cwd();
const out = resolve(root, process.env.OPENCITY_B3_OUT ?? 'test-results/b3b-melee/after');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const release = await acquireBuildLock(root);
const report = { renderer: null, captures: [], takedowns: [], errors: [] };
const origin = [22, .16, 16.8];
const angles = { front: 0, side: Math.PI / 2, 'three-quarter': Math.PI / 4 };
const tiers = ['MEDIUM', 'HIGH', 'LOW', 'MINIMAL'];
const requested = new Set(process.argv.slice(2));
const baseline = process.env.OPENCITY_B3_BASELINE === '1';
let server, browser, page;

const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 8000 }, ...args);
const click = () => page.mouse.click(600, 380);

async function stage(tier, angle) {
  const query = `?debug=1&test=1&ambient=off&seed=1704${tier === 'MEDIUM' ? '' : '&quality=' + tier}`;
  await page.goto(new URL(query, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { timeout: 30_000 });
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await page.evaluate(({ origin, angle }) => {
    window.__opencity.player.teleport({ position: origin, yaw: 0 });
    const [x, y, z] = origin;
    const focus = [x, y + .85, z + .18];
    window.__opencityTest.lookAt([focus[0] + Math.sin(angle) * 3.4, y + 1.4,
      focus[2] + Math.cos(angle) * 3.4], focus);
  }, { origin, angle });
  await wait(() => window.__opencity.player.getPose().grounded);
  assert.equal(await page.evaluate(() => window.__opencity.getState().quality), tier);
}

async function opponent(type, distance, x = 0) {
  const id = await page.evaluate((position, type) => window.__opencityTest.moneyFixture.person(position, type),
    [origin[0] + x, origin[1], origin[2] + distance], type);
  await wait(id => window.__opencityTest.person(id)?.visible, id);
  return id;
}

const awaitMove = (move, at) => wait((move, at) => {
  const state = window.__opencity.combat.getState().melee;
  return state.move === move && state.elapsed >= at;
}, move, at);

async function capture(tier, view, move, at) {
  if (at !== undefined) await awaitMove(move, at);
  const file = `${tier.toLowerCase()}-${view}-${move}.png`;
  await page.screenshot({ path: resolve(out, file), optimizeForSpeed: true, captureBeyondViewport: false });
  report.captures.push(file);
}

const idle = () => wait(() => !window.__opencity.combat.getState().melee.move);
async function queuePunch(move, at) {
  await awaitMove(move, at);
  await click();
}
const reaction = (id, name) => wait((id, name) => window.__opencity.combat.getState().pedestrians.actors
  .some(actor => actor.id === id && actor.reaction === name), id, name);
const distance = id => page.evaluate(id => {
  const [x, , z] = window.__opencity.player.getPose().position;
  const [tx, , tz] = window.__opencityTest.person(id).position;
  return Math.hypot(x - tx, z - tz);
}, id);

try {
  assert.ok(chrome, 'Set CHROME_PATH to Chrome or Edge');
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: process.env.OPENCITY_SMOKE_BUILD ?? 'dist' },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_B3_PORT ?? 5617), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1200, height: 760, deviceScaleFactor: 1 } });
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 400) report.errors.push(`${response.status()} ${response.url()}`);
  });
  for (const tier of tiers) for (const [view, angle] of Object.entries(angles)) {
    if (requested.size && !requested.has(`${tier}:${view}`)) continue;
    console.log(tier, view);
    try {
      await stage(tier, angle);
      report.renderer ??= await page.evaluate(() => {
        const gl = document.querySelector('#game canvas').getContext('webgl2');
        return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
      });
      assert.doesNotMatch(report.renderer, /swiftshader|llvmpipe|basic render/i);
      await page.mouse.down({ button: 'right' });
      await wait(() => window.__opencity.combat.getState().melee.blocking);
      await delay(165);
      await capture(tier, view, 'guard');
      await page.mouse.up({ button: 'right' });
      for (const [index, [move, at]] of [['jab', .165], ['cross', .224], ['hook', .29]].entries()) {
        // Take each picture in its own combo, so screenshot latency cannot make the next input late.
        await delay(1150);
        await click();
        if (index >= 1) await queuePunch('jab', .27);
        if (index >= 2) await queuePunch('cross', .37);
        await capture(tier, view, move, at);
        await idle();
      }
      await wait(() => window.__opencity.combat.getState().melee.stamina >= 88);
      await page.keyboard.press('n');
      await capture(tier, view, 'kick', .37);
      await idle();
      await page.keyboard.press(',');
      await capture(tier, view, 'dodge', .12);
      await idle();
      await page.keyboard.press('1');
      await page.keyboard.press('i');
      await capture(tier, view, 'whip', .275);
      await idle();

      // Reload the fixture so combat starts with full stamina and the original camera framing.
      await stage(tier, angle);
      const victim = await opponent(3, .78);
      await click();
      await wait(id => window.__opencityTest.person(id).health < 100, victim);
      await idle();
      await page.keyboard.press('n');
      await reaction(victim, 'downed');
      await idle();
      const before = await distance(victim);
      const health = await page.evaluate(id => window.__opencityTest.person(id).health, victim);
      await page.keyboard.press('c');
      await capture(tier, view, 'takedown', .39);
      const contactDistance = await distance(victim);
      await wait((id, health) => window.__opencityTest.person(id).health === health - 16, victim, health);
      report.takedowns.push({ tier, view, before, contactDistance });
      if (!baseline) assert.ok(Math.abs(contactDistance - 1.11) < .06, `takedown contact spacing was ${contactDistance.toFixed(2)} m`);
      await reaction(victim, 'recovering');
      await delay(320);
      await capture(tier, view, 'get-up');

      await stage(tier, angle);
      const fighter = await opponent(2, 1.04);
      await click();
      await page.mouse.down({ button: 'right' });
      await wait(() => window.__opencity.combat.getState().melee.blocks > 0);
      await capture(tier, view, 'block');
      await wait(id => window.__opencity.combat.getState().pedestrians.actors
        .some(actor => actor.id === id && !actor.melee && actor.mode === 'fight'), fighter);
      await capture(tier, view, 'opponent');
      await page.mouse.up({ button: 'right' });
    } catch (error) {
      report.errors.push(`${tier} ${view}: ${error.stack}`);
      await page.mouse.up({ button: 'right' }).catch(() => {});
      console.error(tier, view, error.message);
    }
  }
  if (report.errors.length) process.exitCode = 1;
} finally {
  try {
    await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
    await browser?.close();
    await server?.close();
  } finally { release(); }
}
