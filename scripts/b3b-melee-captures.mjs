import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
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
const readyOnly = requested.delete('--ready-only');
const baseline = process.env.OPENCITY_B3_BASELINE === '1';
const captureClock = process.env.OPENCITY_B3_CAPTURE_CLOCK === '1';
if (captureClock) report.frameIntervalCapMs = 50;
let server, browser, page;

const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 8000 }, ...args);
const settle = ms => captureClock ? page.evaluate(ms => new Promise(done => {
  requestAnimationFrame(start => {
    function tick(now) {
      if (now - start >= ms) done();
      else requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
}), ms) : delay(ms);
async function click() {
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });
}

async function stage(tier) {
  const query = `?debug=1&trace=1&test=1&ambient=off&seed=1704${tier === 'MEDIUM' ? '' : '&quality=' + tier}`;
  await page.goto(new URL(query, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { timeout: 30_000 });
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await page.evaluate(origin => {
    window.__b3bSwings = [];
    window.__opencity.on('combat:melee-swing', ({ kind, source }) => {
      if (source === 'player') window.__b3bSwings.push(kind);
    });
    window.__opencity.player.teleport({ position: origin, yaw: 0 });
    const [x, y, z] = origin;
    window.__opencityTest.lookAt([x + 3.4, y + 1.4, z + .25], [x, y + .85, z + .25]);
    window.__opencityTest.benchmarkContinuousRender();
  }, origin);
  await wait(() => window.__opencity.player.getPose().grounded);
  assert.equal(await page.evaluate(() => window.__opencity.getState().quality), tier);
}

async function opponent(type, distance, x = 0) {
  const id = await page.evaluate((position, type) => window.__opencityTest.moneyFixture.person(position, type),
    [origin[0] + x, origin[1], origin[2] + distance], type);
  await wait(id => window.__opencityTest.person(id)?.visible, id);
  return id;
}

const awaitMove = (move, at) => page.waitForFunction((move, at) => {
  const state = window.__opencity.combat.getState().melee;
  return state.move === move && state.elapsed >= at;
}, { timeout: 3500 }, move, at);

async function capture(tier, move, at, person) {
  // Read all three cameras from the same live animation sample. The camera clones never control the game.
  const shotsHandle = await page.waitForFunction(({ angles, person, move, at, waitReady }) => {
    const game = window.__opencity;
    if (at !== undefined || waitReady) {
      const state = game.combat.getState().melee;
      if (waitReady ? !state.ready : state.move !== move || state.elapsed < at) return false;
    }
    const { renderer, scene } = window.__opencityTrace;
    const subject = person && scene.getObjectByName(person);
    const { position, yaw } = subject
      ? { position: subject.position.toArray(), yaw: subject.rotation.y } : game.player.getPose();
    const camera = game.camera.clone();
    const [x, y, z] = position;
    const fx = x + Math.sin(yaw) * .23;
    const fz = z + Math.cos(yaw) * .23;
    return Object.entries(angles).map(([view, angle]) => {
      camera.position.set(fx + Math.sin(yaw + angle) * 3.35, y + 1.42, fz + Math.cos(yaw + angle) * 3.35);
      camera.lookAt(fx, y + .86, fz);
      const foreground = subject && view === 'front' && scene.getObjectByName('On-foot player');
      const visible = foreground?.visible;
      if (foreground) foreground.visible = false;
      try {
        renderer.render(scene, camera);
        return [view, renderer.domElement.toDataURL('image/png').split(',')[1]];
      } finally {
        if (foreground) foreground.visible = visible;
      }
    });
  }, { timeout: at === undefined ? 8000 : 3500 }, { angles, person, move, at, waitReady: readyOnly });
  const shots = await shotsHandle.jsonValue();
  await shotsHandle.dispose();
  for (const [view, png] of shots) {
    const file = `${tier.toLowerCase()}-${view}-${move}.png`;
    await writeFile(resolve(out, file), Buffer.from(png, 'base64'));
    report.captures.push(file);
  }
}

const idle = () => wait(() => !window.__opencity.combat.getState().melee.move);
async function queuePunch(move, at) {
  await awaitMove(move, at);
  await click();
}

async function capturePunch(tier, move, at, index) {
  // Each camera set uses a fresh combo. A retry allows for a late input on a busy GPU host.
  for (let attempt = 0; ; attempt++) {
    await idle();
    await settle(1150);
    try {
      await click();
      if (index >= 1) await queuePunch('jab', .27);
      if (index >= 2) await queuePunch('cross', .37);
      await capture(tier, move, at);
      return;
    } catch (error) {
      if (attempt === 2 || error.name !== 'TimeoutError') throw error;
    }
  }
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
  if (captureClock) await page.evaluateOnNewDocument(() => {
    const request = window.requestAnimationFrame.bind(window);
    let wall, clock;
    window.requestAnimationFrame = callback => request(now => {
      if (now !== wall) {
        clock = clock === undefined ? now : clock + Math.min(50, now - wall);
        wall = now;
      }
      callback(clock);
    });
  });
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 400) report.errors.push(`${response.status()} ${response.url()}`);
  });
  for (const tier of tiers) {
    if (requested.size && !requested.has(tier)) continue;
    console.log(tier);
    let phase = 'boot';
    try {
      await stage(tier);
      report.renderer ??= await page.evaluate(() => {
        const gl = document.querySelector('#game canvas').getContext('webgl2');
        return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
      });
      assert.doesNotMatch(report.renderer, /swiftshader|llvmpipe|basic render/i);
      // The fixture clears nearby pedestrians. Its shopper stays beyond striking and camera range.
      await opponent(3, 8);
      if (readyOnly) {
        phase = 'ready';
        await click();
        await capture(tier, 'ready');
        continue;
      }
      phase = 'guard';
      await page.mouse.down({ button: 'right' });
      await wait(() => window.__opencity.combat.getState().melee.blocking);
      await settle(165);
      await capture(tier, 'guard');
      await page.mouse.up({ button: 'right' });
      for (const [index, [move, at]] of [['jab', .165], ['cross', .224], ['hook', .29]].entries()) {
        phase = move;
        await capturePunch(tier, move, at, index);
        await idle();
        if (index === 0) await capture(tier, 'ready');
      }
      phase = 'kick';
      await wait(() => window.__opencity.combat.getState().melee.stamina >= 88);
      await page.keyboard.press('n');
      await capture(tier, 'kick', .37);
      await idle();
      phase = 'dodge';
      await page.keyboard.press(',');
      await capture(tier, 'dodge', .12);
      await idle();
      phase = 'whip';
      await page.keyboard.press('1');
      await page.keyboard.press('i');
      await capture(tier, 'whip', .275);
      await idle();

      // Reload the fixture so combat starts with full stamina and the original camera framing.
      phase = 'knockdown';
      await stage(tier);
      const victim = await opponent(3, .78);
      await click();
      await wait(id => window.__opencityTest.person(id).health < 100, victim);
      await idle();
      await page.keyboard.press('n');
      await reaction(victim, 'downed');
      await idle();
      const before = await distance(victim);
      const health = await page.evaluate(id => window.__opencityTest.person(id).health, victim);
      phase = 'takedown';
      await page.keyboard.press('c');
      await capture(tier, 'takedown', .39);
      const contactDistance = await distance(victim);
      await wait((id, health) => window.__opencityTest.person(id).health === health - 16, victim, health);
      report.takedowns.push({ tier, before, contactDistance });
      if (!baseline) assert.ok(Math.abs(contactDistance - 1.11) < .06, `takedown contact spacing was ${contactDistance.toFixed(2)} m`);
      phase = 'get-up';
      await reaction(victim, 'recovering');
      await settle(320);
      await capture(tier, 'get-up', undefined, victim);

      phase = 'block';
      await stage(tier);
      const fighter = await opponent(2, 1.04);
      await click();
      await page.mouse.down({ button: 'right' });
      await wait(() => window.__opencity.combat.getState().melee.blocks > 0);
      await capture(tier, 'block');
      phase = 'opponent';
      await wait(id => window.__opencity.combat.getState().pedestrians.actors
        .some(actor => actor.id === id && !actor.melee && actor.mode === 'fight'), fighter);
      await capture(tier, 'opponent', undefined, fighter);
      await page.mouse.up({ button: 'right' });
    } catch (error) {
      const state = await page.evaluate(() => ({ melee: window.__opencity?.combat.getState().melee,
        swings: window.__b3bSwings })).catch(() => null);
      report.errors.push(`${tier} ${phase}: ${error.stack}\n${JSON.stringify(state)}`);
      await page.mouse.up({ button: 'right' }).catch(() => {});
      console.error(tier, phase, error.message, state);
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
