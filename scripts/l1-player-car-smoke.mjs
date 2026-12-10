// L1 player check: the player's own car is drawn under the driver while driving, on every quality tier. Real keys: get in
// (F) on the highway straight, hold W to 35+ km/h, and while it drives assert that the car's model is in the drawn scene at
// mesh level 0 (never an impostor, never culled) and that its root was drawn where the car is (a batched car whose root
// stopped being walked kept drawing where it was, and the chase camera showed the driver sitting on the road: R7-7a-2).
// One chase-camera screenshot per tier. Writes test-results/l1-player-car/ (shots, report.json). Build first or set
// OPENCITY_SMOKE_BUILD. Through the GPU farm only:
//   node scripts/gpu-run.mjs --lane=l1 -- node scripts/l1-player-car-smoke.mjs [--tiers=HIGH,MEDIUM,LOW,MINIMAL] [--world=real]
//     [--model=linden_saloon]   (the car to drive; default the catalog's default car)
import { slotPort } from './lib/slot-port.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { freshPage } from './smoke-page.mjs';

const root = process.cwd();
const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const out = resolve(root, arg('out') ?? 'test-results/l1-player-car');
const build = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const TIERS = (arg('tiers') ?? 'HIGH,MEDIUM,LOW,MINIMAL').split(',');
const MODEL = arg('model');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync);
const release = await acquireBuildLock(root);
const report = { model: MODEL ?? 'default', tiers: {}, errors: [], passed: false };
let server, browser, page;
const wait = (fn, timeout = 15000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args);

async function start(tier) {
  const params = new URLSearchParams({ test: '1', debug: '1', seed: '1704', quality: tier });
  if (arg('world')) params.set('world', arg('world'));
  page = await freshPage(browser, page);
  page.on('pageerror', error => report.errors.push(`${tier} pageerror ${error.stack || error.message}`));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(`${tier} console ${message.text()}`); });
  await page.goto(new URL('?' + params, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 2 && window.__opencityTest, { timeout: 60_000 });
  await page.evaluate(() => window.__opencity.waitForActivation?.());
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  // As B11: let the warm-up settle (physics catches up at most 6 steps a frame, so a slow start runs the game slow).
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000) {
    const a = await page.evaluate(() => window.__opencity.getFrameCount());
    await delay(1000);
    if (await page.evaluate(() => window.__opencity.getFrameCount()) - a >= 24) break;
  }
}

const state = car => page.evaluate(car => {
  const c = window.__opencityTest.car(car), p = window.__opencityTest.player();
  return { kmh: +(Math.hypot(c.linear[0], c.linear[2]) * 3.6).toFixed(1), transfer: p.transfer?.kind ?? null, driving: p.car,
    grounded: window.__opencity.player.getPose().grounded };
}, car);
// Waits for `fn`, and on a timeout says where the car and the player were.
async function until(label, car, fn, timeout) {
  try { await wait(fn, timeout, car); } catch (error) { throw new Error(`${label}: ${error.message} (${JSON.stringify(await state(car))})`); }
}

// What the car's model looked like at the last drawn frame (read between frames: the state is the one that frame drew).
const sample = car => page.evaluate(car => new Promise(done => requestAnimationFrame(() => {
  const c = window.__opencityTest.car(car);
  const speed = Math.hypot(c.linear[0], c.linear[2]);
  done({ speed, position: c.position, lod: c.lod, visual: c.visual, player: window.__opencityTest.player().car });
})), car);

try {
  assert.ok(chrome, 'Set CHROME_PATH to Chrome or Edge');
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: build },
    preview: { host: '127.0.0.1', port: slotPort(5498), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11'],
    defaultViewport: { width: 1280, height: 720, deviceScaleFactor: 1 } });
  for (const tier of TIERS) {
    const result = report.tiers[tier] = { samples: [] };
    try {
      await start(tier);
      if (!report.renderer) {
        report.renderer = await page.evaluate(() => {
          const gl = document.querySelector('#game canvas').getContext('webgl2');
          const info = gl.getExtension('WEBGL_debug_renderer_info');
          return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
        });
        assert.ok(report.renderer && !/swiftshader|llvmpipe|basic render/i.test(report.renderer), report.renderer);
        console.log(JSON.stringify({ renderer: report.renderer })); // gpu-run records it as the job's `renderers`
      }
      // As l1-lod-shots: the perf-drive lane (room to reach speed, on every world), F to get in, W to drive.
      const { car } = await page.evaluate(model => window.__opencityTest.run('vehicle', { road: true, ...(model ? { modelId: model } : {}) }), MODEL);
      const frame0 = await page.evaluate(() => window.__opencity.getFrameCount());
      await wait(target => window.__opencity.getFrameCount() > target, 30_000, frame0 + 20);
      await delay(600);
      await page.keyboard.press('KeyF');
      await until('seated', car, car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 40_000);
      await delay(400);
      await page.keyboard.down('KeyW');
      await until('35 km/h', car, car => { const l = window.__opencityTest.car(car).linear; return Math.hypot(l[0], l[2]) > 9.7; }, 30000);
      for (let i = 0; i < 12; i++) {
        result.samples.push(await sample(car));
        await delay(150);
      }
      const shot = await page.screenshot({ encoding: 'base64' });
      await writeFile(resolve(out, `${tier.toLowerCase()}-drive.png`), shot, 'base64');
      result.shot = `${tier.toLowerCase()}-drive.png`;
      const last = await sample(car);
      result.samples.push(last);
      await page.keyboard.up('KeyW');
      result.kmh = +(Math.max(...result.samples.map(s => s.speed)) * 3.6).toFixed(1);
      result.maxOffset = 0;
      for (const s of result.samples) {
        assert.equal(s.player, car, `${tier}: the player is driving the test car`);
        assert.ok(s.visual, `${tier}: the driven car has a model (lod ${s.lod})`);
        assert.equal(s.lod, 0, `${tier}: the driven car is at mesh level 0 (got ${s.lod})`);
        assert.ok(s.visual.shown && s.visual.inScene, `${tier}: the driven car's model is in the drawn scene`);
        const offset = Math.hypot(s.visual.drawnAt[0] - s.position[0], s.visual.drawnAt[2] - s.position[2]);
        result.maxOffset = Math.max(result.maxOffset, +offset.toFixed(2));
        assert.ok(offset < 1.5, `${tier}: the car is drawn ${offset.toFixed(1)} m from where it is (at ${(s.speed * 3.6).toFixed(0)} km/h)`);
      }
      assert.ok(result.kmh > 35, `${tier}: reached ${result.kmh} km/h`);
      result.passed = true;
      console.log(`PASS ${tier}: ${result.kmh} km/h, lod 0, drawn within ${result.maxOffset} m of the car`);
    } catch (error) {
      result.error = error.message;
      console.log(`FAIL ${tier}: ${error.message}`);
    }
  }
  report.passed = TIERS.every(tier => report.tiers[tier].passed);
} catch (error) {
  report.error = error.stack || error.message;
  console.log('FAIL', error.message);
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  await release?.();
  console.log(report.passed ? 'L1 PLAYER CAR PASS' : 'L1 PLAYER CAR FAIL');
  process.exitCode = report.passed ? 0 : 1;
}
