// B10: same-camera plaza screenshots. Run once against the old build (kiosks) and once against the new one (storefronts):
//   B10_PLAZA_BUILD=<dist dir> B10_PLAZA_LABEL=before|after B10_PLAZA_TIERS=MEDIUM,LOW,MINIMAL,HIGH node scripts/b10-plaza-shots.mjs
// Camera: the player is teleported to fixed offsets from the plaza centre (derived from the market's position) and the view is set explicitly,
// so before and after frames share the same pose. Evidence goes to test-results/b10-business/plaza/<label>/<tier>-<view>.png.
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';

const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);
const label = process.env.B10_PLAZA_LABEL ?? 'after';
const tiers = (process.env.B10_PLAZA_TIERS ?? 'MEDIUM').split(',');
const out = `test-results/b10-business/plaza/${label}`;
const release = await acquireBuildLock(process.cwd());
let server, browser;
try {
  await mkdir(out, { recursive: true });
  server = await preview({ build: { outDir: process.env.B10_PLAZA_BUILD ?? 'dist' }, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_SMOKE_PORT ?? 5593), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 800 } });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push('console: ' + message.text()); });
  await page.goto(new URL('?debug=1&test=1&ambient=off', server.resolvedUrls.local[0]).href);
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 20_000, polling: 30 }, ...args);
  await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 2);
  await page.click('#capture');
  await wait(() => document.pointerLockElement?.tagName === 'CANVAS');
  const market = await page.evaluate(() => window.__opencity.economy.getBlips().find(b => b.id === 'wren-market'));
  const px = market.x + 3, pz = market.z - 5;          // the plaza centre: the market stands at (x - 3, z + 5)
  console.log('plaza centre', px, pz);
  const stand = async (position, yaw, pitch = 0.05) => {
    const frame = await page.evaluate((position, yaw, pitch) => {
      window.__opencity.player.teleport({ position, yaw });
      window.__opencity.player.setView(yaw, pitch);
      return window.__opencity.getFrameCount();
    }, position, yaw, pitch);
    await wait(frame => window.__opencity.getFrameCount() > frame + 8, frame);
    await delay(600);
  };
  // views: [name, x offset, z offset from the plaza centre, yaw (0 faces +z, the shop fronts), pitch]
  const views = [
    ['wide-west', -2, -12, 0.0, 0.08], ['wide-east', 7, -12, 0.0, 0.08],
    ['market', -3, 0.4, 0.0, 0.05], ['armory', 11.25, 0.4, 0.0, 0.05],
    ['outfitter', -10.5, 0.4, 0.0, 0.05], ['barber', 5, 0.4, 0.0, 0.05],
    ['market-inside', -3, 3.2, 0.0, 0.0], ['armory-inside', 11.25, 4.0, 0.0, 0.0], ['outfitter-inside', -10.5, 4.0, 0.0, 0.0], ['barber-inside', 5, 4.0, 0.0, 0.0],
    ['atm', -6 + px - px, -22, 0.0, 0.05],
  ];
  for (const tier of tiers) {
    for (let presses = 0; presses < 5; presses++) {
      if (await page.$eval('#quality', node => node.textContent) === tier) break;
      await page.keyboard.press('q');
      await delay(500);
    }
    await wait(tier => document.querySelector('#quality').textContent === tier, tier);
    for (const hour of [12, 22]) {
      await page.evaluate(hour => window.__opencityTest.setEnvironment({ hour, weather: 'clear' }), hour);
      await delay(400);
      for (const [name, dx, dz, yaw, pitch] of views) {
        if (hour === 22 && !/^(wide|market$|armory$|market-inside)/.test(name)) continue;
        // dx/dz are relative to the plaza centre (market.x + 3 - 3 ...): market stands at (x - 3, z + 5), i.e. plaza x = market.x + 3
        await stand([px + dx, 0.2, pz + dz], yaw, pitch);
        await page.screenshot({ path: `${out}/${tier.toLowerCase()}-${hour === 22 ? 'night-' : ''}${name}.png` });
      }
    }
  }
  console.log(JSON.stringify({ label, tiers, errors: errors.slice(0, 8) }));
} finally {
  await browser?.close();
  await server?.close();
  release();
}
