import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!chrome) throw new Error('Set CHROME_PATH to Chrome/Edge.');
let server, browser;
try {
  server = await preview({ root, preview: { host: '127.0.0.1', port: 5334, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs() });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(new URL('?test=1&debug=1&quality=high', server.resolvedUrls.local[0]).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0, { timeout: 36_000 });
  const fixture = await page.evaluate(() => window.__opencityTest.run('burning-car'));
  await page.waitForFunction(id => window.__opencity.combat.getState().vehicles.burning.includes(id), { timeout: 15_000 }, fixture.car);
  const before = await page.evaluate(id => {
    const state = window.__opencity.getState();
    const car = state.vehicles.cars.find(item => item.id === id);
    return { car: window.__opencityTest.car(id), vehicle: car,
      fires: window.__opencity.combat.getState().vehicles,
      seed: state.seed };
  }, fixture.car);
  await page.keyboard.press('k');
  const saved = await page.evaluate(({ id, seed }) => {
    const raw = localStorage.getItem(`opencity:quicksave:${seed}`);
    const state = JSON.parse(raw).state.driving;
    return { raw, dynamics: state.dynamics.vehicles.find(item => item.id === id),
      core: state.core.vehicles.find(item => item.id === id) };
  }, { id: fixture.car, seed: before.seed });
  const frames = await page.evaluate(() => window.__opencity.getFrameCount());
  await page.keyboard.press('l');
  await page.waitForFunction(frames => window.__opencity.getFrameCount() > frames, { timeout: 15_000 }, frames);
  const after = await page.evaluate(id => {
    const state = window.__opencity.getState();
    return { car: window.__opencityTest.car(id), vehicle: state.vehicles.cars.find(item => item.id === id),
      fires: window.__opencity.combat.getState().vehicles };
  }, fixture.car);
  assert.ok(after.car, 'burning fixture survives checkpoint restore');
  assert.deepEqual({ health: after.car.health, engine: after.car.engineDamage, zones: after.car.zones },
    saved.dynamics.damage, 'engine and chassis damage match the saved dynamics snapshot');
  assert.ok(Math.abs(after.vehicle.core.fuel.amountL - saved.core.fuel.amountL) < 1e-7, 'fuel matches the saved core snapshot');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ commit: 'a6966b562013acda52c9dfc5eea33643544094e6', car: fixture.car,
    before: { damage: before.car.damage, fuelL: before.vehicle.core.fuel.amountL, fires: before.fires.burning },
    saved: { damage: saved.dynamics.damage, fuelL: saved.core.fuel.amountL },
    after: { damage: after.car.damage, fuelL: after.vehicle.core.fuel.amountL, fires: after.fires.burning }, errors }, null, 2));
} finally {
  if (browser) await browser.close();
  if (server) { server.httpServer.closeAllConnections(); await new Promise(resolve => server.httpServer.close(resolve)); }
}
