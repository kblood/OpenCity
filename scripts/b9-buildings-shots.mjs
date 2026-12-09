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
  // Just north of the M1 metro deck (T1: z -148.2 to -139.8, underside 6.6 m, pillars at x -130 and -106 on z -144): low
  // and pitched 3.5 degrees down, so the deck's far edge (28 degrees up) stays above the frame's top (26 degrees); the
  // pillars fall outside the frame and the lots (fronts at z -151.8) fill it.
  // The lock-up nearest the camera is bought and its roller door held open, so its lit inside is judged too.
  'cinder': { eye: [-119.5, 1.6, -138.8], target: [-119.5, 0.5, -156], stand: [-119.5, 0.2, -134], open: 'cinder-lockups' },
  // The same open lock-up seen from its own doorway, so street parking never hides its inside.
  'cinder-unit': { eye: [-119.5, 1.6, -138.8], target: [-119.5, 0.5, -156], stand: [-119.5, 0.2, -134], open: 'cinder-lockups', into: true },
  'gas-station': { eye: [-137, 6, -51], target: [-168, 2.4, -73], stand: [-132, 0.2, -46] },
  'motel': { eye: [-186, 8, -3], target: [-216, 3.4, -25], stand: [-181, 0.2, 2] },
  'parking-garage': { eye: [101, 11, -40], target: [72, 5, -72], stand: [106, 0.2, -36] },
  // On the ground-floor walkway at the north end, looking down the row of doors (player behind, in the car park).
  'motel-walk': { eye: [-220.8, 1.7, -10.6], target: [-221.4, 1.5, -30], stand: [-214, 0.2, -8] },
  // Under the canopy's street edge, down the lane between the pump islands to the store (columns out of frame).
  'gas-canopy': { eye: [-155.5, 1.7, -72], target: [-172, 1.6, -71], stand: [-154, 0.2, -66] },
  // The ramp mouth from the street: lit soffit, kerb lamps, arrow and ENTER sign. The eye stands south of the Foundry Dash
  // start beacon (a translucent curtain 2.4 m round 85, -47.5) and the mission marker at 82.3, -47.3, both behind it.
  'parking-entry': { eye: [84.5, 1.8, -51.2], target: [83, 2.4, -62], stand: [83.5, 0.2, -41] },
  // B9-2's storefront row on the plaza's south half (fronts face -z, the square); the four walk-in shops from inside.
  'plaza-wide': { eye: [17, 5, 8], target: [24.5, 3.4, 28], stand: [17, 0.2, 5] },
  'plaza-front': { eye: [25.2, 2.1, 16.5], target: [25.2, 2.7, 27], stand: [25.2, 0.2, 12] },
  'plaza-market': { eye: [24.4, 1.75, 26.3], target: [19.4, 1.2, 31.6], stand: [21, 0.2, 18] },
  'plaza-armory': { eye: [32, 1.75, 26.3], target: [37, 1.2, 31.6], stand: [35.25, 0.2, 18] },
  // Just inside the door, straight down the middle: the till on the left, the mirrors and the face-out bay ahead, the
  // fitting cubicle and open shelving on the right.
  'plaza-outfitter': { eye: [13.6, 1.7, 25.95], target: [13.6, 1.3, 30.9], stand: [13.5, 0.2, 18] },
  'plaza-barber': { eye: [25.6, 1.75, 26.3], target: [30.6, 1.3, 31.6], stand: [29, 0.2, 18] },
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
      let { eye, target, stand, open, into } = CAMERAS[name];
      await page.evaluate(stand => window.__opencity.player.teleport({ position: stand, yaw: 0 }), stand);
      if (open) {
        // Buy the site's garage whose entry is nearest the eye and hold its door open (the roller takes a moment).
        const unit = await page.evaluate((site, eye) => {
          const api = window.__opencityTest.buildings;
          const garages = api.sites().find(s => s.id === site).garages;
          const near = garages.map(g => ({ g, d: Math.hypot(g.entry[0] - eye[0], g.entry[2] - eye[2]) })).sort((a, b) => a.d - b.d)[0].g;
          try { api.grant(near.id); } catch { /* already owned on this page */ }
          api.open(api.doors().find(d => d.id.startsWith(near.id) && d.id.endsWith('-door')).id);
          return { id: near.id, entry: near.entry, slot: near.slots[0].at };
        }, open, eye);
        console.log(name, 'opened', unit.id);
        if (into) {
          // Eye in the doorway (0.6 m in from the apron entry, toward the bay), aimed past the bay at the back wall, so
          // cars parked at the kerb stay behind it.
          const [ex, , ez] = unit.entry, [sx, , sz] = unit.slot, len = Math.hypot(ex - sx, ez - sz) || 1;
          const [ux, uz] = [(ex - sx) / len, (ez - sz) / len];
          eye = [ex - ux * 0.6, 1.75, ez - uz * 0.6];
          target = [sx - ux * 2.5, 1.0, sz - uz * 2.5];
        }
        await delay(2500);
      }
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
