// R7-5 real-scale core, verified as the player: ?world=real built and played on each tier, real keys and mouse, the game's own
// chase camera, in downtown, the mid-rise district and the suburb, day and night.
//
//   node scripts/gpu-run.mjs --lane=r7-5 -- node scripts/r7-5-player.mjs
//   node scripts/gpu-run.mjs --lane=r7-5 -- node scripts/r7-5-player.mjs --tiers minimal --spots downtown --hours 14 --boot
//
// Per tier, hour and spot: stand on a sidewalk of that district, click in, hold W, turn with the mouse, walk on, sprint, and
// photograph what the chase camera shows after each leg. --drive adds: enter the nearest parked car with F and drive it.
// Pictures and a report (draw calls, page errors) go to test-results/r7-5/player/.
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
import { REAL_FRAME, generateRealCity } from '../src/game/city/real-city.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, hours: { type: 'string', default: '14,21.5' },
  spots: { type: 'string', default: 'downtown,midrise,suburb' }, world: { type: 'string', default: 'real' },
  query: { type: 'string' }, 'existing-dist': { type: 'boolean' }, port: { type: 'string', default: '5775' },
  boot: { type: 'boolean' }, drive: { type: 'boolean' },
  out: { type: 'string', default: 'test-results/r7-5/player' }, width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' },
} }).values;
const tiers = options.tiers.toUpperCase().split(',');
const hours = options.hours.split(',').map(Number);
const out = resolve(root, options.out);
const dist = resolve(root, 'node_modules/.cache/r7-5-dist');
const width = Number(options.width), height = Number(options.height);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

// The sidewalk point nearest each district's middle, facing along the street it stands on.
const city = generateRealCity();
const spotFor = id => {
  const d = REAL_FRAME.districts.find(x => x.id === id);
  const xs = d.polygon.map(p => p[0]), zs = d.polygon.map(p => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  const best = city.spawns.sidewalks.reduce((a, b) => Math.hypot(a.position[0] - cx, a.position[2] - cz) < Math.hypot(b.position[0] - cx, b.position[2] - cz) ? a : b);
  return { position: best.position, yaw: best.yaw };
};
const spots = options.spots.split(',').map(id => [id, spotFor(id)]);
const report = { world: options.world, query: options.query ?? null, runs: [] };
let server, browser;
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000,
    defaultViewport: { width, height }, args: chromeArgs() });
  for (const tier of tiers) for (const hour of hours) for (const [spotName, spot] of spots) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const run = { tier, hour, spot: spotName, shots: [], errors: [] };
    page.on('pageerror', error => { run.errors.push(error.stack ?? error.message); console.log('  [pageerror]', (error.stack ?? error.message).slice(0, 600)); });
    page.on('console', message => { if (message.type() === 'error') { run.errors.push(message.text()); console.log('  [console.error]', message.text().slice(0, 400)); } else if (process.env.R75_LOG) console.log('  [page]', message.text().slice(0, 200)); });
    page.on('response', response => { if (response.status() >= 400) run.errors.push(`${response.status()} ${response.url()}`); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', world: options.world, quality: tier, hour: String(hour), daySeconds: '1e15', tips: 'off',
      ...Object.fromEntries(options.query ? options.query.split('&').map(pair => pair.split('=')) : []) });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, timeout = 90_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
    try { await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, 120_000); }
    catch (error) {
      console.log('  boot did not finish:', await page.evaluate(() => document.getElementById('entry-message')?.textContent ?? '').catch(() => '(page busy)'));
      throw error;
    }
    await page.evaluate(() => window.__opencity.waitForActivation());
    await page.evaluate(start => window.__opencity.player.teleport({ position: start.position, yaw: start.yaw }), spot);
    await delay(2500);
    const snap = async name => {
      await delay(600);
      const state = await page.evaluate(() => {
        const { calls, triangles, quality } = window.__opencity.getState();
        return { calls, triangles, quality, player: window.__opencity.player.getPose()?.position ?? null,
          heap: performance.memory?.usedJSHeapSize ?? null };
      });
      const file = `${tier.toLowerCase()}-${hour < 18 ? 'day' : 'night'}-${spotName}-${name}.png`;
      await page.screenshot({ path: resolve(out, file) });
      run.shots.push({ name, file, ...state });
      console.log(tier, hour, spotName, name, JSON.stringify({ calls: state.calls, at: state.player }));
    };
    if (options.boot) { await snap('boot'); report.runs.push(run); await context.close(); continue; }
    await page.click('#capture');
    await wait(() => document.pointerLockElement, 10_000);
    await page.mouse.move(width / 2, height / 2);
    const hold = async (codes, ms) => {
      for (const code of codes) await page.keyboard.down(code);
      await delay(ms);
      for (const code of [...codes].reverse()) await page.keyboard.up(code);
    };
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
    if (options.drive) {
      const near = await page.evaluate(() => {
        const s = window.__opencity.getState(); const p = window.__opencity.player.getPose().position;
        const cars = s.vehicles.cars.filter(c => c.position && !c.destroyed && !String(c.id).startsWith('traffic'));
        cars.sort((a, b) => Math.hypot(a.position[0] - p[0], a.position[2] - p[2]) - Math.hypot(b.position[0] - p[0], b.position[2] - p[2]));
        return cars[0]?.id ?? null;
      });
      run.car = near;
      if (near != null) {
        await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), near);
        await delay(500);
        await page.keyboard.press('KeyF');
        await delay(1500);
        await page.keyboard.down('KeyW');
        let top = 0;
        for (let i = 0; i < 10; i++) {
          await delay(500);
          const v = await page.evaluate(id => window.__opencityTest.car(id), near).catch(() => null);
          top = Math.max(top, Math.abs(v?.speed ?? 0));
          // A queue at a signal can hold the car: pull out round it into the opposing lane, like a driver would.
          if (i === 3 && top < 3) { await page.keyboard.down('KeyA'); await delay(450); await page.keyboard.up('KeyA'); await page.keyboard.down('KeyD'); await delay(250); await page.keyboard.up('KeyD'); }
          if (i === 8) await snap('drive');
        }
        await page.keyboard.up('KeyW');
        run.topSpeed = +top.toFixed(1);
        if (!(top > 3)) run.errors.push(`the car reached only ${top.toFixed(1)} m/s`);
        run.drove = await page.evaluate(() => window.__opencity.getDriveState().car != null);
        if (!run.drove) run.errors.push('did not enter a car');
      } else run.errors.push('no parked car near the player');
    }
    if (run.errors.length) console.warn(tier, hour, spotName, run.errors.slice(0, 5));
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
await new Promise(done => setTimeout(done, 5_000));
setTimeout(() => process.exit(), 10_000).unref();
