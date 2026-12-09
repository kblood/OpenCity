import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquirePatiently as acquireBuildLock } from './a7f-lock.mjs';

// A7h copy of a7f-shots: the same drive and plaza views on every tier for any two builds.
//   OPENCITY_SMOKE_GPU=1 A7H_DIST=test-results/a7h/dist-base node scripts/a7h-shots.mjs base
//   OPENCITY_SMOKE_GPU=1 A7H_DIST=test-results/a7h/dist-cand node scripts/a7h-shots.mjs cand --gate

const root = fileURLToPath(new URL('../', import.meta.url));
const mode = process.argv[2];
assert.ok(mode);
const gate = process.argv.includes('--gate');
const out = resolve(root, process.env.A7H_OUT ?? 'test-results/a7h/shots');
const outDir = resolve(root, process.env.A7H_DIST);
const executablePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
mkdirSync(out, { recursive: true });
const unlock = process.env.OPENCITY_LOCK_HELD === '1' ? () => {} : await acquireBuildLock(resolve(root, '../../OpenCity'));
let server, browser;
const rows = [];
try {
  server = await preview({ root, build: { outDir }, preview: { host: '127.0.0.1', port: 5631, strictPort: true } });
  browser = await puppeteer.launch({ executablePath, headless: true, defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    args: ['--enable-gpu', '--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const url = new URL(server.resolvedUrls.local[0]);
  url.search = new URLSearchParams({ test: '1', debug: '1', seed: '1704', hour: '14', daySeconds: '1e15', ...(gate ? { activationGate: 'on' } : {}) });
  await page.goto(url.href, { waitUntil: 'load' });
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 50_000, polling: 50 }, ...args);
  await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0);
  await page.evaluate(() => window.__opencity.waitForActivation());
  await wait(() => !document.getElementById('capture').disabled);
  const adapter = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  });
  assert.match(adapter, /NVIDIA|AMD|Intel/);
  const capture = async (tier, name) => {
    const filename = resolve(out, mode + '-' + tier.toLowerCase() + '-' + name + '.png');
    await page.screenshot({ path: filename });
    return filename;
  };
  await page.click('#capture');
  await wait(() => document.pointerLockElement?.tagName === 'CANVAS');
  const defaultTier = await page.evaluate(() => window.__opencity.getState().quality);
  const order = ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL'];
  const first = order.indexOf(defaultTier);
  assert.ok(first >= 0, 'Unknown default tier ' + defaultTier);
  console.log(mode, adapter, 'default', defaultTier);
  for (const tier of [...order.slice(first), ...order.slice(0, first + 1)]) {
    await wait(expected => window.__opencity.getState().quality === expected, tier);
    if (rows.length === 4) break;
    await page.evaluate(() => window.__opencityTest.run('perf-drive'));
    await wait(() => window.__opencity.getDriveState().car?.occupants.driver === 'player');
    const before = await page.evaluate(() => window.__opencity.getDriveState().car);
    const startZ = before.position[2];
    await page.keyboard.down('ArrowUp');
    for (const meters of [12, 31]) {
      await wait(z => window.__opencity.getDriveState().car?.position[2] >= z, startZ + meters);
      const car = await page.evaluate(() => window.__opencity.getDriveState().car);
      assert.equal(car.id, before.id);
      if (meters === 31) rows.push({ tier, travel: car.position[2] - startZ, speed: car.speed });
      await capture(tier, 'drive-' + meters);
    }
    await page.keyboard.up('ArrowUp');
    await page.evaluate(() => {
      const fixture = window.__opencityTest;
      const [x, y, z] = fixture.plaza();
      fixture.run('perf-idle');
      fixture.lookAt([x - 6, y + 2.2, z - 14], [x, y + 1.6, z]);
    });
    await delay(800);
    await capture(tier, 'plaza');
    await page.evaluate(() => window.__opencityTest.clearLookAt());
    await page.keyboard.press('q');
  }
  writeFileSync(resolve(out, mode + '.json'), JSON.stringify({ adapter, defaultTier, rows, errors }, null, 2));
  assert.deepEqual(errors, []);
  console.log(mode, adapter, rows);
} finally {
  await browser?.close();
  if (server) {
    server.httpServer.closeAllConnections();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
  unlock();
}
