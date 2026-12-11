// U7b reference: the browser build's pedestrians around the player, as the player sees them, for the side-by-side with the
// Unity player-crowd smoke (PlayerRoute.Crowd.cs walks the same route with the same keys). Real keys and mouse through the
// game's own input (pointer lock, W, a 420 pixel mouse move = 1.05 rad of camera yaw at player.js LOOK_GAIN), the game's own
// chase camera, the HUD hidden, noon (the browser's crowd density is 1.0 at noon), clear sky. Traffic stays on: in the browser
// the pedestrians and the traffic are one switch (ambient). social=off and animals=off take out the NPCs that walk up to
// the player and the animals.
// The route: the sidewalk spawn nearest the downtown district's centre (the export anchor downtown-street, as U7a), wait for
// the crowd, look right and back, walk south over the zebra of street u2 to 4 m past the far kerb, stop; then the plaza
// (anchor plaza-centre): wait, look, walk 2.5 s, stop. Shot names match the Unity route's.
//
// It runs inside an OpenCity checkout (it imports the city generator and the vite build from there), so copy it to
// <OpenCity checkout>/scripts/u7b-browser-crowd.mjs and run it through the GPU lock or farm, never Chrome directly:
//   node scripts/gpu-run.mjs --lane=u7b --local -- node scripts/u7b-browser-crowd.mjs --tiers high,medium,low,minimal
// Writes <out>/<tier>-<name>.png and <out>/browser-crowd.json (pose, fps and the pedestrian counters per shot).
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { build, preview } from 'vite';
import { chromeArgs, requireGpu } from './lib/chrome-args.mjs';
import { slotPort } from './lib/slot-port.mjs';
import './lib/polling-floor.mjs';
import { REAL_FRAME, generateRealCity } from '../src/game/city/real-city.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, port: { type: 'string', default: String(slotPort(5793)) },
  out: { type: 'string', default: 'test-results/u7b-browser-crowd' }, width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' },
  fill: { type: 'string', default: '10' }, 'existing-dist': { type: 'boolean' },
} }).values;
const tiers = options.tiers.toUpperCase().split(',');
const out = resolve(root, options.out);
const dist = resolve(root, 'node_modules/.cache/u7b-browser-crowd-dist');
const width = Number(options.width), height = Number(options.height), fillSeconds = Number(options.fill);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
requireGpu('The U7b browser crowd shots');

// The same marks as PlayerRoute.City.cs (JS frame): kerbs where tile 1_1's slabs end and start again around road u2.
const KERB_SOUTH = 246.93, CROSSING = 252.68, STOP_SPEED = 0.05, LOOK_PIXELS = 420;
const PLAZA = { position: [72.97, 0.16, 90.791], yaw: 0 };
const city = generateRealCity();
const near = (id) => {
  const d = REAL_FRAME.districts.find(x => x.id === id);
  const xs = d.polygon.map(p => p[0]), zs = d.polygon.map(p => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  return city.spawns.sidewalks.reduce((a, b) => Math.hypot(a.position[0] - cx, a.position[2] - cz) < Math.hypot(b.position[0] - cx, b.position[2] - cz) ? a : b);
};
const spawn = near('downtown');
const spot = { position: spawn.position, yaw: Math.PI };
const report = { spot, plaza: PLAZA, hour: 12, marks: { kerbSouth: KERB_SOUTH, crossing: CROSSING, stopSpeed: STOP_SPEED, lookPixels: LOOK_PIXELS }, runs: [] };
const HIDE_HUD = 'body *:not(canvas) { visibility: hidden !important; } canvas { visibility: visible !important; } ' +
  '.minimap, .minimap * { display: none !important; }';
let server, browser, failed = false;
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000,
    defaultViewport: { width, height }, args: chromeArgs() });
  for (const tier of tiers) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const run = { tier, shots: [], errors: [], problems: [] };
    page.on('pageerror', error => run.errors.push(error.stack ?? error.message));
    page.on('console', message => { if (message.type() === 'error') run.errors.push(message.text()); });
    try {
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', world: 'real', seed: '1704', quality: tier, hour: '12', daySeconds: '1e15', tips: 'off',
      social: 'off', weather: 'clear', animals: 'off' });
    await page.goto(url.href, { waitUntil: 'load' });
    // Polled every 100 ms, not per animation frame: the game draws on demand, so a page with nothing moving yet calls back no
    // frame-polled wait (u2-anchor-shots.mjs does the same).
    const wait = (fn, timeout = 90_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
    try {
      await wait(() => {
        if (window.__opencityTest && window.__opencity?.getFrameCount() > 30 && !document.getElementById('capture').disabled) return true;
        window.dispatchEvent(new Event('resize'));
        return false;
      }, 150_000);
    } catch (error) {
      // What the page got to: the test API, frames drawn, the capture button, the first visible text.
      run.boot = await page.evaluate(() => ({ test: Boolean(window.__opencityTest), api: Boolean(window.__opencity),
        frames: window.__opencity?.getFrameCount?.() ?? null, capture: document.getElementById('capture')?.disabled ?? 'missing',
        gl: (() => { try { const c = document.createElement('canvas'); const g = c.getContext('webgl2'); return g ? g.getParameter(g.VERSION) : 'no webgl2'; } catch (e) { return String(e); } })(),
        text: document.body?.innerText?.slice(0, 300) ?? '' })).catch(e => ({ probe: e.message }));
      console.error(tier, 'boot', JSON.stringify(run.boot), 'errors', JSON.stringify(run.errors.slice(0, 8)));
      throw error;
    }
    await page.evaluate(() => window.__opencity.waitForActivation());
    await page.evaluate(start => window.__opencity.player.teleport({ position: start.position, yaw: start.yaw }), spot);
    await delay(2500);
    // Click the capture button where it is and keep that pointer position: every later move is horizontal from there, so it
    // arrives as a pure yaw delta (a move from anywhere else would also pitch the camera).
    const button = await page.$eval('#capture', el => { const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
    await page.mouse.click(button[0], button[1]);
    await wait(() => document.pointerLockElement, 10_000);
    await page.addStyleTag({ content: HIDE_HUD });
    await page.evaluate(yaw => window.__opencity.player.setView(yaw, 0.17), spot.yaw);
    const start = Date.now();
    const pose = () => page.evaluate(() => window.__opencity.player.getPose());
    const snap = async name => {
      const state = await page.evaluate(() => {
        const s = window.__opencity.getState();
        return { pose: s.player, fps: s.fps ?? null, pedestrians: s.combat?.pedestrians ?? null, camera: s.camera };
      });
      const file = `${tier.toLowerCase()}-${name}.png`;
      await page.screenshot({ path: resolve(out, file) });
      const p = state.pose?.position ?? null;
      const v = state.pose?.velocity ?? [0, 0, 0];
      run.shots.push({ name, file, t: (Date.now() - start) / 1000, position: p, speed: Math.hypot(v[0], v[2]), fps: state.fps,
        camera: state.camera, pedestrians: state.pedestrians });
      console.log(tier, name, JSON.stringify(p?.map(x => +x.toFixed(2))));
    };
    let pointerX = button[0];
    const look = async (pixels, seconds = 0.8) => {
      const steps = 16, from = pointerX;
      for (let i = 1; i <= steps; i++) { await page.mouse.move(from + pixels * i / steps, button[1]); await delay(seconds * 1000 / steps); }
      pointerX = from + pixels;
    };
    const untilZ = async (z, what, timeout = 15_000) => {
      try { await wait(limit => window.__opencity.player.getPose().position[2] <= limit, timeout, z); }
      catch { run.problems.push(`did not ${what} within ${timeout / 1000} s (z ${(await pose()).position[2].toFixed(2)})`); }
    };
    const untilStopped = async () => {
      const t0 = Date.now();
      try {
        await wait(limit => { const v = window.__opencity.player.getPose().velocity; return Math.hypot(v[0], v[2]) < limit; }, 3000, STOP_SPEED);
        return (Date.now() - t0) / 1000;
      } catch { run.problems.push('did not stop within 3 s'); return -1; }
    };
    const anchor = async (where, at) => {
      if (at) {
        await page.evaluate(a => window.__opencity.player.teleport({ position: a.position, yaw: a.yaw }), at);
        await page.evaluate(yaw => window.__opencity.player.setView(yaw, 0.17), at.yaw);
      }
      await delay(fillSeconds * 1000);
      await snap(`crowd-${where}`);
      await look(LOOK_PIXELS);
      await delay(300);
      await snap(`crowd-${where}-side`);
      await look(-LOOK_PIXELS);
      await delay(300);
    };
    await anchor('downtown');
    await page.keyboard.down('KeyW');
    await delay(2000);
    await snap('crowd-downtown-walk');
    await untilZ(CROSSING, 'reach the crossing');
    await snap('crowd-crossing');
    await untilZ(KERB_SOUTH - 4.0, 'cross the street', 8000);
    await page.keyboard.up('KeyW');
    run.secondsToStop = await untilStopped();
    await snap('crowd-downtown-stop');
    await anchor('plaza', PLAZA);
    await page.keyboard.down('KeyW');
    await delay(2500);
    await snap('crowd-plaza-walk');
    await page.keyboard.up('KeyW');
    run.plazaSecondsToStop = await untilStopped();
    await snap('crowd-plaza-stop');
    } catch (error) {
      run.problems.push(`aborted: ${error.message}`);
      console.error(tier, error);
    }
    report.runs.push(run);
    await writeFile(resolve(out, 'browser-crowd.json'), JSON.stringify(report, null, 2) + '\n').catch(() => {});
    if (run.errors.length || run.problems.length) failed = true;
    await context.close().catch(() => {});
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await writeFile(resolve(out, 'browser-crowd.json'), JSON.stringify(report, null, 2) + '\n').catch(() => {});
  await browser?.close();
  await new Promise(done => server?.httpServer?.close(done) ?? done());
}
process.exit(failed ? 1 : 0);
