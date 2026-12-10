// R4-3: the spawn view on every quality tier, both worlds, for one built game (--dist). The game is booted as a player boots it
// (no teleport), the entry button is clicked, the chase camera settles, and a PNG is taken at a fixed hour, clear weather, seed 1704.
// Run it on a "before" and an "after" dist, then compare the pictures (scripts/r43-image-diff.py).
//
//   node scripts/gpu-run.mjs --lane=r4-3 -- node scripts/r43-spawn-shots.mjs --label after --dist test-results/r43/dist-after
//
// Pictures land in test-results/r43/shots/<label>/<world>/<tier>.png, with shots.json (render stats) beside them.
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
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { exitWith } from './gpu-farm/config.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  label: { type: 'string', default: 'after' }, dist: { type: 'string' }, tiers: { type: 'string', default: 'minimal,low,medium,high' },
  worlds: { type: 'string', default: 'legacy,real' }, port: { type: 'string', default: '5847' }, width: { type: 'string', default: '1600' },
  height: { type: 'string', default: '900' }, hour: { type: 'string', default: '14' },
} }).values;
assert.match(options.label, /^[a-z0-9-]+$/);
assert.ok(options.dist, '--dist is required');
const dist = resolve(root, options.dist);
const outDir = resolve(root, `test-results/r43/shots/${options.label}`);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);

const release = await acquireBuildLock(root);
let server, browser, failed = false;
const rows = [];
try {
  assert.ok(existsSync(resolve(dist, 'index.html')), 'no build at ' + dist);
  server = await preview({ root, logLevel: 'error', build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 180_000,
    defaultViewport: { width: Number(options.width), height: Number(options.height) }, args: chromeArgs({ extra: ['--use-angle=d3d11'] }) });
  for (const world of options.worlds.split(',')) {
    for (const tier of options.tiers.toUpperCase().split(',')) {
      await mkdir(resolve(outDir, world), { recursive: true });
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const url = new URL(server.resolvedUrls.local[0]);
      url.search = new URLSearchParams({ test: '1', debug: '1', seed: '1704', quality: tier, hour: options.hour, daySeconds: '1e15',
        weather: 'clear', world, activationGate: 'on' }).toString();
      const wait = (fn, timeout = 120_000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args)
        .catch(error => { throw new Error(`${error.message}; page errors: ${JSON.stringify(errors.slice(0, 8))}`); });
      const booted = Date.now();
      await page.goto(url.href, { waitUntil: 'load' });
      await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, 240_000);
      await page.evaluate(() => window.__opencity.waitForActivation());
      await page.evaluate(() => window.__opencityTest.farField?.ready());
      await page.evaluate(() => window.__opencityTest.facades?.ready());
      const ready = Date.now() - booted;
      await page.addStyleTag({ content: '#build-label, .build-label, #fps { visibility: hidden !important; }' });
      await page.click('#capture');
      await wait(() => document.pointerLockElement);
      const adapter = await page.evaluate(() => {
        const gl = document.querySelector('#game canvas').getContext('webgl2');
        return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
      });
      assert.match(adapter, /NVIDIA|AMD|Intel/, 'hardware renderer required, got ' + adapter);
      assert.equal(await page.evaluate(() => window.__opencity.getState().quality), tier);
      const start = await page.evaluate(() => window.__opencity.getFrameCount());
      await wait(target => window.__opencity.getFrameCount() > target, 30_000, start + 90);
      await delay(1500);
      const file = `${world}/${tier.toLowerCase()}.png`;
      await page.screenshot({ path: resolve(outDir, file), type: 'png' });
      const stats = await page.evaluate(() => {
        const state = window.__opencity.getState();
        return { calls: state.calls, triangles: state.triangles, programs: state.memory?.programs, pose: window.__opencity.player.getPose()?.position ?? null };
      });
      rows.push({ world, tier, file, readyMs: ready, ...stats, errors });
      console.log(world, tier, `ready ${ready} ms`, JSON.stringify(stats), errors.length ? `ERRORS ${errors.slice(0, 3)}` : '');
      await page.close();
    }
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await browser?.close();
  await new Promise(done => server ? server.httpServer.close(done) : done());
  release();
}
await writeFile(resolve(outDir, 'shots.json'), JSON.stringify({ label: options.label, dist, rows }, null, 2) + '\n');
exitWith(failed ? 1 : 0);
