// A7f: close-up comparison. The model lineup and a braking chase view on HIGH and MEDIUM, control vs candidate, with real keys.
//   node scripts/a7f-closeups.mjs control|candidate
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquirePatiently } from './a7f-lock.mjs';
import { freshPage } from './smoke-page.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const mode = process.argv[2];
const out = resolve(root, 'test-results/a7f/closeups');
const outDir = resolve(root, process.env.A7F_DIST ?? (mode === 'control' ? 'test-results/a7f/dist-ctl' : 'test-results/a7f/dist-cand3'));
mkdirSync(out, { recursive: true });
const unlock = await acquirePatiently(root);
let server, browser;
try {
  server = await preview({ root, build: { outDir }, preview: { host: '127.0.0.1', port: 5632, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 }, args: ['--enable-gpu', '--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
  let page;
  const errors = [];
  for (const tier of ['high', 'medium']) {
    // a page of its own per tier (docs/GPU_FARM.md, the C16 pattern)
    page = await freshPage(browser, page, { setup: tab => tab.on('pageerror', error => errors.push(error.message)) });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', seed: '1704', hour: '14', daySeconds: '1e15', quality: tier, ambient: 'off' });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 50_000, polling: 50 }, ...args);
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0);
    await page.evaluate(() => window.__opencity.waitForActivation());
    await page.click('#capture');
    await wait(() => document.pointerLockElement?.tagName === 'CANVAS');
    await page.evaluate(() => window.__opencityTest.run('perf-lineup'));
    await delay(1500);
    await page.screenshot({ path: resolve(out, `${mode}-${tier}-lineup.png`) });
    await page.evaluate(() => {
      const fixture = window.__opencityTest;
      const [x, y, z] = fixture.plaza();
      fixture.lookAt([x - 3, y + 1.6, z - 4], [x + 0.5, y + 1, z + 2]);
    });
    await delay(800);
    await page.screenshot({ path: resolve(out, `${mode}-${tier}-lineup-near.png`) });
    await page.evaluate(() => window.__opencityTest.clearLookAt());
    await page.evaluate(() => window.__opencityTest.run('perf-drive'));
    await wait(() => window.__opencity.getDriveState().car?.occupants.driver === 'player');
    await page.keyboard.down('ArrowUp');
    await wait(() => window.__opencity.getDriveState().car?.speed > 8);
    await page.keyboard.up('ArrowUp');
    await page.keyboard.down('ArrowDown');
    await delay(500);
    await page.screenshot({ path: resolve(out, `${mode}-${tier}-brake.png`) });
    await page.keyboard.up('ArrowDown');
  }
  console.log(mode, 'errors', errors);
} finally {
  await browser?.close();
  if (server) { server.httpServer.closeAllConnections(); await new Promise(r => server.httpServer.close(r)); }
  unlock();
}
