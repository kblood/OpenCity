// R7-4 facades: fixed-camera photographs of the current (legacy) city on every tier, by day and by night, for the
// visual gate. The archetype lab has its own script (scripts/r7-3-shots.mjs).
//
//   node scripts/gpu-run.mjs --lane=r7-4 -- node scripts/r7-4-shots.mjs --label before
//   node scripts/gpu-run.mjs --lane=r7-4 -- node scripts/r7-4-shots.mjs --label after-off --query facades=off   (kill switch)
//   node scripts/gpu-run.mjs --lane=r7-4 -- node scripts/r7-4-shots.mjs --label after --existing-dist
//
// Pictures land in test-results/r7-4/<label>/<camera>-<tier>-<day|night>.png (farm jobs return test-results/ only)
// with shots.json beside them: draw calls, triangles, textures and programs per shot. Copy the keepers into
// docs/evidence/r7-4/.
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
import { freshPage } from './smoke-page.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  label: { type: 'string', default: 'before' }, tiers: { type: 'string', default: 'high,medium,low,minimal' },
  hours: { type: 'string', default: '14,21.5' }, cameras: { type: 'string' }, query: { type: 'string' },
  'existing-dist': { type: 'boolean' }, port: { type: 'string', default: '5761' }, out: { type: 'string' },
  width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' }, hud: { type: 'boolean' },
} }).values;
assert.match(options.label, /^[a-z0-9-]+$/);
// Eye and target in world metres (legacy grid: roads every 48 m, 12 m wide, 2.45 m sidewalks). `stand` is where the
// player waits, behind or beside the eye so the figure stays out of shot.
export const CAMERAS = {
  // On the east sidewalk of the x=0 avenue looking south: a downtown street wall, the 63 m tower on the right.
  'downtown-street': { eye: [7.3, 1.7, -2], target: [13, 12, -44], stand: [7.3, 0.2, 3] },
  // About 6.5 m from the tower's west face at eye height, looking up across it: windows at the size a player sees them.
  'downtown-detail': { eye: [4, 1.7, -21], target: [10.55, 8, -32], stand: [2, 0.2, -17] },
  // Across the street from the 40 m block (64.2, 16.2), over the corner, two storeys up.
  'downtown-corner': { eye: [46, 6.5, -8], target: [64, 14, 18], stand: [44, 0.2, -12] },
  // 45 m up over the north-west of downtown, looking across the core.
  'downtown-overview': { eye: [-40, 45, 50], target: [24, 8, -10], stand: [-48, 0.2, 48] },
  // Down a suburb street at the front doors (houses at z -209, fronts facing the z=-192 road).
  'suburb-street': { eye: [-188, 1.7, -194.5], target: [-150, 2.5, -207], stand: [-190, 0.2, -190] },
  // Industrial sheds from the z=-192 road.
  'industrial': { eye: [-93, 1.8, -195], target: [-60, 4, -212], stand: [-96, 0.2, -190] },
  // B9 lots (their shells ride the same mass batch): the motel and the parking garage.
  'motel': { eye: [-186, 8, -3], target: [-216, 3.4, -25], stand: [-181, 0.2, 2] },
  'parking-garage': { eye: [101, 11, -40], target: [72, 5, -72], stand: [106, 0.2, -36] },
};
const cameras = options.cameras ? options.cameras.split(',') : Object.keys(CAMERAS);
for (const name of cameras) assert.ok(CAMERAS[name], 'Unknown camera ' + name);
const tiers = options.tiers.toUpperCase().split(',');
const hours = options.hours.split(',').map(Number);
const outDir = resolve(root, options.out ?? `test-results/r7-4/${options.label}`);
// The build stays out of test-results/: farm jobs send every new file there back, and a bundle is hundreds of MB.
const dist = resolve(root, 'node_modules/.cache/r7-4-dist');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const started = Date.now();
let server, browser, page;
const rows = [];
try {
  await mkdir(outDir, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    defaultViewport: { width: Number(options.width), height: Number(options.height) }, args: chromeArgs() });
  for (const tier of tiers) for (const hour of hours) {
    page = await freshPage(browser, page);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', seed: '1704', quality: tier, hour: String(hour), daySeconds: '1e15',
      ...Object.fromEntries(options.query ? options.query.split('&').map(pair => pair.split('=')) : []) });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 90_000, polling: 50 }, ...args);
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0).catch(error => {
      throw new Error(`${tier} ${hour}: no frame (${error.message}); page errors: ${JSON.stringify(errors)}`);
    });
    await page.evaluate(() => window.__opencity.waitForActivation());
    // Click in, as the player does: before that the loop only renders on demand, so a fixed camera would get one frame.
    await page.click('#capture');
    await wait(() => document.pointerLockElement);
    const adapter = await page.evaluate(() => {
      const gl = document.querySelector('#game canvas').getContext('webgl2');
      return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
    });
    assert.match(adapter, /NVIDIA|AMD|Radeon|Intel/, 'hardware renderer required, got ' + adapter);
    assert.equal(await page.evaluate(() => window.__opencity.getState().quality), tier);
    // The facades are judged on the city alone: hide the HUD and overlays (`--hud` keeps them).
    if (!options.hud) await page.addStyleTag({ content: '#game > :not(canvas) { visibility: hidden !important; }' });
    for (const name of cameras) {
      const { eye, target, stand } = CAMERAS[name];
      await page.evaluate(stand => window.__opencity.player.teleport({ position: stand, yaw: 0 }), stand);
      await page.evaluate((eye, target) => window.__opencityTest.lookAt(eye, target), eye, target);
      const frames = await page.evaluate(() => window.__opencity.getFrameCount());
      await wait(frames => window.__opencity.getFrameCount() > frames + 40, frames);
      await delay(1500);
      const state = await page.evaluate(() => {
        const { calls, triangles, memory, visibleChunks } = window.__opencity.getState();
        return { calls, triangles, memory, visibleChunks, facades: window.__opencityTest.facades?.stats?.() ?? null };
      });
      const file = `${name}-${tier.toLowerCase()}-${hour < 18 ? 'day' : 'night'}.png`;
      await page.screenshot({ path: resolve(outDir, file) });
      rows.push({ camera: name, tier, hour, file, adapter, ...state });
      console.log(tier, hour, name, JSON.stringify({ calls: state.calls, triangles: state.triangles, textures: state.memory?.textures }));
    }
    if (errors.length) console.warn(tier, hour, 'page errors', errors);
    rows.push({ tier, hour, errors });
  }
} finally {
  await browser?.close();
  await server?.close();
}
await writeFile(resolve(outDir, 'shots.json'), JSON.stringify({ label: options.label, query: options.query ?? null,
  seconds: Math.round((Date.now() - started) / 1000), rows }, null, 2) + '\n');
console.log('wrote', outDir, 'in', Math.round((Date.now() - started) / 1000), 's');
// Exit now: a handle left open (a preview socket, a Chrome helper pipe) once kept this process alive until the farm's
// 15 min step cap.
process.exit(0);
