import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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
  server = await preview({ root, preview: { host: '127.0.0.1', port: 5335, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs() });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(new URL('?test=1&debug=1&quality=high', server.resolvedUrls.local[0]).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0, { timeout: 36_000 });
  const fixture = await page.evaluate(() => window.__opencityTest.run('explosion-chain', { count: 1 }));
  const setup = await page.evaluate(id => {
    const car = window.__opencityTest.car(id);
    const state = window.__opencityTest.player();
    const distance = 5;
    const position = [car.position[0], state.position[1], car.position[2] + distance];
    window.__opencity.player.teleport({ position, yaw: 0 });
    const player = window.__opencityTest.player();
    return { position, distance, before: { health: player.health, armor: player.armor } };
  }, fixture.cars[0]);
  await page.waitForFunction(() => window.__opencity.combat.getState().vehicles.exploded >= 1, { timeout: 36_000 });
  const after = await page.evaluate(() => {
    const player = window.__opencityTest.player();
    return { health: player.health, armor: player.armor, dead: player.dead,
      explosions: window.__opencity.combat.getState().vehicles.exploded };
  });
  assert.ok(after.health < setup.before.health || after.armor < setup.before.armor, 'blast damages a player five metres away');
  assert.equal(after.dead, false);
  console.log(JSON.stringify({ commit: 'a6966b562013acda52c9dfc5eea33643544094e6', car: fixture.cars[0], ...setup, after }, null, 2));
} finally {
  if (browser) await browser.close();
  if (server) { server.httpServer.closeAllConnections(); await new Promise(resolve => server.httpServer.close(resolve)); }
}
