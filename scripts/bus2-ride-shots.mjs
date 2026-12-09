// BUS-2: riding a bus as a passenger, before/after shots of the HUD. Boards the bus that is due soonest with a real F, waits until it
// pulls away, then saves a frame and what the HUD shows: the car prompt (#vehicle-prompt), the hint bar (#hint-bar) and the drive
// HUD. A rider must see the riding keys only, never an on-foot or carjack prompt.
//   node scripts/gpu-run.mjs --lane=bus-2 -- node scripts/bus2-ride-shots.mjs --label after [--dist dist] [--build]
//     [--worlds legacy,real] [--tiers medium,low] [--out test-results/bus-2/ride]
// Exits 1 when a rider sees an on-foot key or a car prompt (unless --label before: the old build is expected to).
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { build, preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';
import './lib/polling-floor.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  label: { type: 'string', default: 'after' }, dist: { type: 'string', default: 'dist' }, build: { type: 'boolean' },
  worlds: { type: 'string', default: 'legacy,real' }, tiers: { type: 'string', default: 'medium,low' },
  out: { type: 'string', default: 'test-results/bus-2/ride' }, port: { type: 'string', default: '5786' },
} }).values;
const dist = resolve(root, options.dist);
const out = resolve(root, options.out);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const report = { label: options.label, runs: [] };
const ON_FOOT = /Sprint|Jump|Punch|Weapons|Steal car|match its speed|Get in|Break into|Try the door/;
let browser, server;
try {
  await mkdir(out, { recursive: true });
  if (options.build) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, timeout: 120_000, protocolTimeout: 300_000, defaultViewport: { width: 1280, height: 800 }, args: chromeArgs() });
  for (const world of options.worlds.split(',')) for (const tier of options.tiers.split(',')) {
    const run = { world, tier, errors: [] };
    report.runs.push(run);
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.on('pageerror', error => run.errors.push(error.message.slice(0, 200)));
    try {
      const url = new URL(server.resolvedUrls.local[0]);
      url.search = new URLSearchParams({ test: '1', debug: '1', seed: '1704', quality: tier.toUpperCase(), hour: '14', tips: 'off', weather: 'clear', ...(world === 'real' ? { world: 'real' } : {}) });
      await page.goto(url.href, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, { timeout: 240_000, polling: 200 });
      await page.evaluate(() => window.__opencity.waitForActivation());
      await page.click('#capture');
      await page.waitForFunction(() => document.pointerLockElement, { timeout: 30_000, polling: 100 });
      const soon = await page.evaluate(() => window.__opencityTest.transit.soonestStop());
      run.stop = soon?.id;
      await page.evaluate(id => window.__opencityTest.transit.goToStop(id), soon.id);
      // a bus dwells at the stop: the transit card offers boarding
      await page.waitForFunction(() => /board/i.test(document.querySelector('.transit-hud')?.innerText ?? ''), { timeout: 280_000, polling: 250 });
      await page.keyboard.press('KeyF');
      await page.waitForFunction(() => window.__opencityTest.transit.stats().riding, { timeout: 8_000, polling: 100 });
      // ride on: past the stop, among the traffic (where a car alongside used to raise its carjack prompt)
      await page.waitForFunction(() => !/get off/i.test(document.querySelector('.transit-hud')?.innerText ?? ''), { timeout: 90_000, polling: 250 });
      await delay(4000);
      const hud = await page.evaluate(() => {
        const visible = id => { const el = document.getElementById(id); return el && !el.hidden && el.offsetParent !== null ? el.innerText.replace(/\s+/g, ' ').trim() : ''; };
        return { prompt: visible('vehicle-prompt'), seat: visible('seat-prompt'), bar: visible('hint-bar'), driveHud: visible('drive-hud'),
          transit: document.querySelector('.transit-hud')?.innerText.replace(/\s+/g, ' ').trim() ?? '' };
      });
      run.hud = hud;
      await page.screenshot({ path: resolve(out, `${world}-${tier}-riding-${options.label}.png`) });
      run.leak = [hud.prompt, hud.seat, hud.bar].filter(text => ON_FOOT.test(text));
      run.ok = run.leak.length === 0 && !hud.driveHud && /next stop/i.test(hud.bar);
      console.log(`${run.ok ? 'PASS' : 'LEAK'} ${world}-${tier}`, JSON.stringify(hud));
    } catch (error) {
      run.errors.push(error.message.slice(0, 300));
      console.log(`FAIL ${world}-${tier}: ${error.message.slice(0, 300)}`);
    } finally {
      await context.close().catch(() => {});
    }
  }
} catch (error) {
  report.error = error.message;
  console.log('FAIL run: ' + error.message.slice(0, 300));
} finally {
  await browser?.close().catch(() => {});
  if (server) { server.httpServer.closeAllConnections?.(); await new Promise(done => server.httpServer.close(done)); }
}
await writeFile(resolve(out, `ride-${options.label}.json`), JSON.stringify(report, null, 2) + '\n');
const bad = Boolean(report.error) || report.runs.some(run => run.errors.length || (options.label !== 'before' && !run.ok));
console.log(bad ? 'ride shots: FAILED' : 'ride shots: ok');
process.exitCode = bad ? 1 : 0;
setTimeout(() => process.exit(), 3_000).unref();
