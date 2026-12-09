// R7-4 facades, verified as the player: the built game on each tier, real keys and mouse, the game's own chase camera.
//
//   node scripts/gpu-run.mjs --lane=r7-4 -- node scripts/r7-4-player.mjs
//   node scripts/gpu-run.mjs --lane=r7-4 -- node scripts/r7-4-player.mjs --tiers minimal --hours 21.5 --query facades=off
//
// Per tier and hour: start on a downtown sidewalk, click in, hold W down the street, turn with the mouse, walk on, then
// sprint (Shift+W), and photograph what the chase camera shows after each leg. No camera override: these are the
// frames a player sees. Pictures and a report (draw calls, facade stats, page errors) go to test-results/r7-4/player/.
import assert from 'node:assert/strict';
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
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, hours: { type: 'string', default: '14,21.5' },
  query: { type: 'string' }, 'existing-dist': { type: 'boolean' }, port: { type: 'string', default: '5762' },
  out: { type: 'string', default: 'test-results/r7-4/player' }, width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' },
} }).values;
const tiers = options.tiers.toUpperCase().split(',');
const hours = options.hours.split(',').map(Number);
const out = resolve(root, options.out);
const dist = resolve(root, 'node_modules/.cache/r7-4-dist');
const width = Number(options.width), height = Number(options.height);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
// Start: the east sidewalk of the x=0 avenue, facing down it (the downtown street wall and the 63 m tower ahead).
const START = { position: [7.3, 0.2, 6], yaw: 0 };
const report = { query: options.query ?? null, runs: [] };
let server, browser;
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    defaultViewport: { width, height }, args: chromeArgs() });
  for (const tier of tiers) for (const hour of hours) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const run = { tier, hour, shots: [], errors: [] };
    page.on('pageerror', error => run.errors.push(error.stack ?? error.message));
    page.on('console', message => { if (message.type() === 'error') run.errors.push(message.text()); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', seed: '1704', quality: tier, hour: String(hour), daySeconds: '1e15', tips: 'off',
      ...Object.fromEntries(options.query ? options.query.split('&').map(pair => pair.split('=')) : []) });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, timeout = 90_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, 180_000);
    await page.evaluate(() => window.__opencity.waitForActivation());
    await page.evaluate(start => window.__opencity.player.teleport(start), START);
    await page.click('#capture');
    await wait(() => document.pointerLockElement, 10_000);
    await page.mouse.move(width / 2, height / 2);
    await page.evaluate(() => window.__opencityTest.facades?.ready?.());
    await delay(1500);
    const snap = async name => {
      await delay(600);
      const state = await page.evaluate(() => {
        const { calls, triangles, quality } = window.__opencity.getState();
        return { calls, triangles, quality, player: window.__opencity.player.getPose()?.position ?? null,
          facades: window.__opencityTest.facades?.stats?.() ?? null };
      });
      const file = `${tier.toLowerCase()}-${hour < 18 ? 'day' : 'night'}-${name}.png`;
      await page.screenshot({ path: resolve(out, file) });
      run.shots.push({ name, file, ...state });
      console.log(tier, hour, name, JSON.stringify({ calls: state.calls, at: state.player }));
    };
    const hold = async (codes, ms) => {
      for (const code of codes) await page.keyboard.down(code);
      await delay(ms);
      for (const code of [...codes].reverse()) await page.keyboard.up(code);
    };
    // Pointer lock reads movementX between mouse events: step the cursor one way only, so the motion adds up.
    let cursor = width / 2;
    const turn = async dx => {
      for (let i = 0; i < 12; i++) { cursor += dx / 12; await page.mouse.move(cursor, height / 2); await delay(16); }
    };
    await snap('start');
    await hold(['KeyW'], 3000);
    await snap('walk');
    await turn(-420);
    await hold(['KeyW'], 1500);
    await snap('turn');
    await hold(['ShiftLeft', 'KeyW'], 3000);
    await snap('sprint');
    assert.equal(await page.evaluate(() => window.__opencity.getState().quality), tier);
    const moved = run.shots.at(-1).player && run.shots[0].player
      && Math.hypot(run.shots.at(-1).player[0] - run.shots[0].player[0], run.shots.at(-1).player[2] - run.shots[0].player[2]);
    run.moved = moved;
    if (!(moved > 5)) run.errors.push(`the player moved ${moved} m on real keys`);
    if (run.errors.length) console.warn(tier, hour, run.errors);
    report.runs.push(run);
    await context.close();
  }
} finally {
  await browser?.close();
  await server?.close();
}
await writeFile(resolve(out, 'player.json'), JSON.stringify(report, null, 2) + '\n');
console.log('wrote', out);
if (report.runs.some(run => run.errors.length)) process.exitCode = 1;
// Chrome's helper processes outlive browser.close() by a moment. As a farm job's last step, leave them time to go before
// the runner deletes the job's temp dir (their profile): a locked file there once orphaned the whole job.
await new Promise(done => setTimeout(done, 5_000));
// A farm step must end: if a leftover handle (a preview socket, a Chrome pipe) keeps Node alive, leave after 10 s.
setTimeout(() => process.exit(), 10_000).unref();
