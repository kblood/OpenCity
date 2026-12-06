// B9 buildings: fixed-camera photographs of the kit lots on every tier, by day and by night, for the visual gate.
//
//   node scripts/b9-buildings-shots.mjs --label baseline            build, then shoot (before the kit lands)
//   node scripts/b9-buildings-shots.mjs --label after --query buildings=off   the same build without the kit (A/B)
//   node scripts/b9-buildings-shots.mjs --label after --existing-dist          reuse test-results/b9/dist
//
// GPU runs go through the shared lock (OPENCITY_LOCK_ROOT) and hold it for one build plus one shoot (about 6 minutes).
// Pictures land in docs/evidence/b9/<label>/<camera>-<tier>-<day|night>.png with a JSON sidecar of the render stats.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { build, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  label: { type: 'string', default: 'baseline' }, tiers: { type: 'string', default: 'high,medium,low,minimal' },
  hours: { type: 'string', default: '14,21.5' }, cameras: { type: 'string' }, query: { type: 'string' },
  'existing-dist': { type: 'boolean' }, port: { type: 'string', default: '5747' }, out: { type: 'string' },
  // Unminified build, so a hang's stack (printed on any timeout) names the functions.
  readable: { type: 'boolean' },
} }).values;
assert.match(options.label, /^[a-z0-9-]+$/);
// Eye and target per lot (world metres). The lots are provisional until W0's district plan (B9_BUILDINGS_PLAN.md §3).
export const CAMERAS = {
  'wren-garage': { eye: [-53, 4.2, -47], target: [-33, 2.4, -33], stand: [-56, 0.2, -50] },
  // Just inside the roller door, looking to the back wall; the player waits outside on the driveway, out of shot.
  'wren-inside': { eye: [-37.6, 1.75, -36.1], target: [-26.8, 1.0, -36.1], stand: [-40.6, 0.2, -36.1] },
  'cinder': { eye: [-108, 7, -133], target: [-120, 2.2, -156], stand: [-104, 0.2, -129] },
  'gas-station': { eye: [-137, 6, -51], target: [-168, 2.4, -73], stand: [-132, 0.2, -46] },
  'motel': { eye: [-186, 8, -3], target: [-216, 3.4, -25], stand: [-181, 0.2, 2] },
  'parking-garage': { eye: [101, 11, -40], target: [72, 5, -72], stand: [106, 0.2, -36] },
  // On the ground-floor walkway at the north end, looking down the row of doors (player behind, in the car park).
  'motel-walk': { eye: [-220.8, 1.7, -10.6], target: [-221.4, 1.5, -30], stand: [-214, 0.2, -8] },
  // Under the canopy's street edge, down the lane between the pump islands to the store (columns out of frame).
  'gas-canopy': { eye: [-155.5, 1.7, -72], target: [-172, 1.6, -71], stand: [-154, 0.2, -66] },
};
const cameras = options.cameras ? options.cameras.split(',') : Object.keys(CAMERAS);
for (const name of cameras) assert.ok(CAMERAS[name], 'Unknown camera ' + name);
const tiers = options.tiers.toUpperCase().split(',');
const hours = options.hours.split(',').map(Number);
const outDir = resolve(root, options.out ?? `docs/evidence/b9/${options.label}`);
const dist = resolve(root, 'test-results/b9/dist');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const release = await acquireBuildLock(root);
const started = Date.now();
let server, browser;
const rows = [];
/** Pauses a page whose main thread no longer answers and returns its JS stack (or why there is none). */
async function hangStack(page) {
  try {
    const cdp = await page.createCDPSession();
    const paused = new Promise(resolve => cdp.once('Debugger.paused', resolve));
    await Promise.race([cdp.send('Debugger.enable'), delay(10_000)]);
    await Promise.race([cdp.send('Debugger.pause'), delay(10_000)]);
    const event = await Promise.race([paused, delay(20_000).then(() => null)]);
    if (!event) return 'no pause within 20 s: the main thread is blocked outside JS (a GPU or sync call)';
    const frames = event.callFrames.slice(0, 24).map(f => `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.location.lineNumber + 1}:${(f.location.columnNumber ?? 0) + 1}`);
    cdp.send('Debugger.resume').catch(() => {});
    return frames;
  } catch (error) {
    return 'no stack: ' + error.message;
  }
}
try {
  await mkdir(outDir, { recursive: true });
  if (!options['existing-dist']) {
    await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true, ...(options.readable ? { minify: false } : {}) } });
  }
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, defaultViewport: { width: 1280, height: 800 }, protocolTimeout: 90_000,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11'] });
  for (const tier of tiers) for (const hour of hours) {
    const page = await browser.newPage();
    let where = 'boot';
    try {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', seed: '1704', quality: tier, hour: String(hour), daySeconds: '1e15',
      ...Object.fromEntries(options.query ? options.query.split('&').map(pair => pair.split('=')) : []) });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 60_000, polling: 50 }, ...args);
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0);
    await page.evaluate(() => window.__opencity.waitForActivation());
    // Click in, as the player does: the loop only renders on demand before that, so a fixed camera would get one frame.
    await page.click('#capture');
    await wait(() => document.pointerLockElement);
    const adapter = await page.evaluate(() => {
      const gl = document.querySelector('#game canvas').getContext('webgl2');
      return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
    });
    assert.match(adapter, /NVIDIA|AMD|Intel/, 'hardware renderer required, got ' + adapter);
    assert.equal(await page.evaluate(() => window.__opencity.getState().quality), tier);
    for (const name of cameras) {
      where = name;
      const { eye, target, stand } = CAMERAS[name];
      await page.evaluate(stand => window.__opencity.player.teleport({ position: stand, yaw: 0 }), stand);
      await page.evaluate((eye, target) => window.__opencityTest.lookAt(eye, target), eye, target);
      const frames = await page.evaluate(() => window.__opencity.getFrameCount());
      await wait(frames => window.__opencity.getFrameCount() > frames + 30, frames);
      await delay(1200);
      const state = await page.evaluate(() => {
        const { calls, triangles, memory, visibleChunks } = window.__opencity.getState();
        return { calls, triangles, programs: memory?.programs, visibleChunks, b9: window.__opencityTest.buildings?.stats() ?? null };
      });
      const file = `${name}-${tier.toLowerCase()}-${hour < 18 ? 'day' : 'night'}.png`;
      await page.screenshot({ path: resolve(outDir, file) });
      rows.push({ camera: name, tier, hour, file, ...state });
      console.log(tier, hour, name, JSON.stringify(state));
    }
    if (errors.length) console.warn(tier, hour, 'page errors', errors);
    rows.push({ tier, hour, errors });
    await page.close();
    } catch (error) {
      console.error(tier, hour, 'stuck at', where, '; main-thread stack:', JSON.stringify(await hangStack(page), null, 1));
      throw error;
    }
  }
} finally {
  await browser?.close();
  await server?.close();
  release();
}
await writeFile(resolve(outDir, 'shots.json'), JSON.stringify({ label: options.label, query: options.query ?? null,
  seconds: Math.round((Date.now() - started) / 1000), rows }, null, 2) + '\n');
console.log('wrote', outDir, 'in', Math.round((Date.now() - started) / 1000), 's');
