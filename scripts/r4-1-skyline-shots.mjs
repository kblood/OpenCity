// R4-1 Skyline evidence: player screenshots (real keys, chase camera) on every tier, by day and by night, from downtown, a
// mid-rise street, the waterfront and a high viewpoint (a garage roof or a tower top), in ?world=real and the legacy city,
// with the render stats and the far field's state beside each picture.
//
//   node scripts/r4-1-skyline-shots.mjs --label after                          build test-results/r4-1/dist-after, then shoot
//   node scripts/r4-1-skyline-shots.mjs --label before --params farField=off --dist test-results/r4-1/dist-after
//   --mask   hides the build label and the FPS readout (blind-review sets: no build hash, no frame-rate tell)
//   --out    the shots folder under test-results (default r4-1/shots)
//
// Run it through the GPU farm client, one job at a time: node scripts/gpu-run.mjs --lane=r4-1 -- node scripts/r4-1-skyline-shots.mjs ...
// Pictures land in test-results/r4-1/shots/<label>/<world>/<tier>/<spot>-<day|night>.jpg with shots.json beside them.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { build, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { exitWith } from './gpu-farm/config.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  label: { type: 'string', default: 'after' }, tiers: { type: 'string', default: 'high,medium,low,minimal' },
  worlds: { type: 'string', default: 'real,legacy' }, spots: { type: 'string', default: 'downtown,midrise,waterfront,high' },
  hours: { type: 'string', default: '14,22' }, dist: { type: 'string' }, params: { type: 'string', default: '' },
  port: { type: 'string', default: '5763' }, width: { type: 'string', default: '1920' }, height: { type: 'string', default: '1080' },
  mask: { type: 'boolean', default: false }, out: { type: 'string', default: 'r4-1/shots' },
} }).values;
assert.match(options.label, /^[a-z0-9-]+$/);
const tiers = options.tiers.toUpperCase().split(',');
const worlds = options.worlds.split(',');
const spots = options.spots.split(',');
const hours = options.hours.split(',').map(Number);
assert.match(options.out, /^[a-z0-9/-]+$/);
const outDir = resolve(root, `test-results/${options.out}/${options.label}`);
const dist = resolve(root, options.dist ?? `test-results/r4-1/dist-${options.label}`);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

// Where the player stands and which way they face (yaw 0 faces +z). Sidewalks from city.spawns, roofs from the site boxes.
// Yaw: the facing direction is (sin yaw, cos yaw) in (x, z). Street spots stand in the right-hand lane looking down a
// street that runs out of the city; high spots stand at a roof edge.
const SPOTS = {
  legacy: {
    downtown: { position: [2.5, 0.16, -76], yaw: Math.PI, note: 'downtown avenue towards the north edge' },
    midrise: { position: [-150, 0.16, 45.5], yaw: -Math.PI / 2, note: 'mid-rise street towards the west edge' },
    waterfront: { position: [240, 0.16, 0], yaw: Math.PI / 2, note: 'the quay, east over Brindle Basin' },
    high: { position: [112.2, 56.4, -112.2], yaw: 2.0, note: 'downtown tower roof (56 m), east-north-east over the basin', walk: 250 },
  },
  real: {
    downtown: { position: [445.9, 0.16, 150], yaw: 0, note: 'downtown street south towards the city edge' },
    midrise: { position: [-330, 0.16, 313.5], yaw: -Math.PI / 2, note: 'mid-rise street towards the west edge' },
    waterfront: { position: [605.3, 0.16, 95], yaw: Math.PI / 2, note: 'the waterfront, east over the bay' },
    high: { position: [476, 107.7, 60.2], yaw: -Math.PI / 2, note: 'tower roof edge (107 m), west over the city to the ranges', walk: 250 },
  },
};

const release = await acquireBuildLock(root);
const started = Date.now();
let server, browser, failed = false;
const rows = [];
try {
  if (!options.dist) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  assert.ok(existsSync(resolve(dist, 'index.html')), 'no build at ' + dist);
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 180_000,
    defaultViewport: { width: Number(options.width), height: Number(options.height) }, args: chromeArgs({ extra: ['--use-angle=d3d11'] }) });
  for (const world of worlds) {
    for (const tier of tiers) {
      const dir = resolve(outDir, world, tier.toLowerCase());
      await mkdir(dir, { recursive: true });
      const page = await browser.newPage(); // a fresh page per game load
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error' || /far field/i.test(message.text())) errors.push(`${message.type()}: ${message.text()}`); });
      const url = new URL(server.resolvedUrls.local[0]);
      url.search = new URLSearchParams({ test: '1', debug: '1', seed: '1704', quality: tier, hour: String(hours[0]), daySeconds: '1e15',
        weather: 'clear', ...(world === 'real' ? { world: 'real' } : {}), ...Object.fromEntries(new URLSearchParams(options.params)) });
      const booted = Date.now();
      await page.goto(url.href, { waitUntil: 'load' });
      const wait = (fn, timeout = 90_000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args)
        .catch(error => { throw new Error(`${error.message}; page errors: ${JSON.stringify(errors.slice(0, 8))}`); });
      await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, 180_000);
      await page.evaluate(() => window.__opencity.waitForActivation());
      await page.evaluate(() => window.__opencityTest.farField?.ready());
      await page.evaluate(() => window.__opencityTest.facades?.ready());
      console.log(world, tier, 'ready after', Date.now() - booted, 'ms');
      // Blind sets: no build label (its hash tells the builds apart) and no frame-rate readout.
      if (options.mask) await page.addStyleTag({ content: '#build-label, .build-label, #fps { visibility: hidden !important; }' });
      await page.click('#capture');
      await wait(() => document.pointerLockElement);
      const adapter = await page.evaluate(() => {
        const gl = document.querySelector('#game canvas').getContext('webgl2');
        return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
      });
      assert.match(adapter, /NVIDIA|AMD|Intel/, 'hardware renderer required, got ' + adapter);
      assert.equal(await page.evaluate(() => window.__opencity.getState().quality), tier);
      const frames = async (count, ms) => {
        const start = await page.evaluate(() => window.__opencity.getFrameCount());
        await wait(target => window.__opencity.getFrameCount() > target, 30_000, start + count);
        if (ms) await delay(ms);
      };
      for (const hour of hours) {
        await page.evaluate(h => window.__opencityTest.setEnvironment({ hour: h, weather: 'clear' }), hour);
        for (const spot of spots) {
          const place = SPOTS[world][spot];
          await page.evaluate(({ position, yaw }) => {
            window.__opencityTest.reset?.();
            window.__opencity.player.teleport({ position, yaw });
          }, place);
          await frames(50, 1800);
          // As the player: a few steps forward with W, so the chase camera settles behind them.
          await page.keyboard.down('KeyW');
          await delay(place.walk ?? 700);
          await page.keyboard.up('KeyW');
          await frames(30, 1400);
          const name = `${spot}-${hour >= 19 || hour < 6 ? 'night' : 'day'}`;
          const file = `${name}.jpg`;
          await page.screenshot({ path: resolve(dir, file), type: 'jpeg', quality: 88 });
          const stats = await page.evaluate(() => {
            const state = window.__opencity.getState();
            const pose = window.__opencity.player.getPose();
            return { calls: state.calls, triangles: state.triangles, fps: state.fps, programs: state.memory?.programs,
              far: window.__opencityTest.farField?.stats() ?? null, player: pose?.position ?? null };
          });
          rows.push({ world, tier, spot, hour, file: `${world}/${tier.toLowerCase()}/${file}`, note: place.note, ...stats });
          console.log(world, tier, name, JSON.stringify({ calls: stats.calls, triangles: stats.triangles, far: stats.far && { batches: stats.far.batches, near: stats.far.nearTiles, fog: stats.far.fog.map(Math.round) }, player: stats.player?.map?.(v => Math.round(v)) }));
        }
      }
      if (errors.length) console.warn(world, tier, 'page errors', errors.slice(0, 8));
      rows.push({ world, tier, errors, adapter });
      await page.close();
    }
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await browser?.close();
  await server?.close();
  release();
}
await writeFile(resolve(outDir, 'shots.json'), JSON.stringify({ label: options.label, params: options.params, dist, seconds: Math.round((Date.now() - started) / 1000), rows }, null, 2) + '\n');
console.log('wrote', outDir, 'in', Math.round((Date.now() - started) / 1000), 's');
exitWith(failed ? 1 : 0);
