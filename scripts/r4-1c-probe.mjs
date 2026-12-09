// R4-1c probe: a few targeted player screenshots with in-page variants, for diagnosing the far field, the haze and the
// water (which uniform, which tier feature, which time of day). A plan (JSON, path relative to the repo) lists game loads,
// and in each load the spots to shoot and the variants to shoot them with:
//
//   { "loads": [ { "world": "real", "tier": "HIGH", "params": "farField=off", "hour": 14,
//       "shots": [ { "name": "wf", "spot": { "position": [605.3, 0.16, 95], "yaw": 1.5708, "walk": 700 },
//                    "hour": 14, "eval": "<js returning data to log>",
//                    "variants": [ { "name": "base" }, { "name": "nodetail", "js": "<js run before the shot>" } ] } ] } ] }
//
// Variants run in order on the same load (each one's js sees the previous ones' changes; reset them yourself).
//   node scripts/gpu-run.mjs --lane=r4-1c -- node scripts/r4-1c-probe.mjs --plan scripts/r4-1c-plans/water.json --label w1
// Shots land in test-results/r4-1c/probe/<label>/<load>-<shot>-<variant>.jpg with probe.json beside them.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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
  plan: { type: 'string' }, label: { type: 'string', default: 'probe' }, dist: { type: 'string' },
  port: { type: 'string', default: '5767' }, width: { type: 'string', default: '1920' }, height: { type: 'string', default: '1080' },
  tiers: { type: 'string', default: '' },
} }).values;
assert.match(options.label, /^[a-z0-9-]+$/);
const plan = JSON.parse(readFileSync(resolve(root, options.plan), 'utf8'));
const outDir = resolve(root, `test-results/r4-1c/probe/${options.label}`);
const dist = resolve(root, options.dist ?? `test-results/r4-1c/dist-probe`);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

const release = await acquireBuildLock(root);
const started = Date.now();
let server, browser, failed = false;
const rows = [];
try {
  await mkdir(outDir, { recursive: true });
  if (!options.dist) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 180_000,
    defaultViewport: { width: Number(options.width), height: Number(options.height) }, args: chromeArgs({ extra: ['--use-angle=d3d11'] }) });
  for (const [li, load] of plan.loads.entries()) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(`${message.type()}: ${message.text()}`); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', seed: '1704', quality: load.tier ?? 'HIGH', hour: String(load.hour ?? 14),
      daySeconds: '1e15', weather: 'clear', ...(load.world === 'real' ? { world: 'real' } : {}),
      ...Object.fromEntries(new URLSearchParams(load.params ?? '')) });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, timeout = 90_000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args)
      .catch(error => { throw new Error(`${error.message}; page errors: ${JSON.stringify(errors.slice(0, 8))}`); });
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, 180_000);
    await page.evaluate(() => window.__opencity.waitForActivation());
    await page.evaluate(() => window.__opencityTest.farField?.ready());
    await page.evaluate(() => window.__opencityTest.facades?.ready());
    await page.addStyleTag({ content: '#build-label, .build-label, #fps { visibility: hidden !important; }' });
    await page.click('#capture');
    await wait(() => document.pointerLockElement);
    const frames = async (count, ms) => {
      const start = await page.evaluate(() => window.__opencity.getFrameCount());
      await wait(target => window.__opencity.getFrameCount() > target, 30_000, start + count);
      if (ms) await delay(ms);
    };
    const tag = load.name ?? `${load.world}-${(load.tier ?? 'HIGH').toLowerCase()}-${li}`;
    for (const shot of load.shots) {
      await page.evaluate(h => window.__opencityTest.setEnvironment({ hour: h, weather: 'clear' }), shot.hour ?? load.hour ?? 14);
      const { position, yaw, walk = 700 } = shot.spot;
      await page.evaluate(({ position, yaw }) => { window.__opencityTest.reset?.(); window.__opencity.player.teleport({ position, yaw }); }, { position, yaw });
      await frames(50, 1800);
      if (walk > 0) {
        await page.keyboard.down('KeyW');
        await delay(walk);
        await page.keyboard.up('KeyW');
      }
      await frames(30, 1400);
      for (const variant of shot.variants ?? [{ name: 'base' }]) {
        let result = null;
        if (variant.js) result = await page.evaluate(variant.js).catch(error => `variant error: ${error.message}`);
        await frames(8, variant.wait ?? 500);
        const file = `${tag}-${shot.name}-${variant.name}.jpg`;
        await page.screenshot({ path: resolve(outDir, file), type: 'jpeg', quality: 90 });
        const data = shot.eval && !variant.skipEval ? await page.evaluate(shot.eval).catch(error => `eval error: ${error.message}`) : null;
        const camera = await page.evaluate(() => ({ position: window.__opencity.camera.position.toArray().map(v => +v.toFixed(2)),
          fov: window.__opencity.camera.fov, far: window.__opencity.camera.far, calls: window.__opencity.getState().calls }));
        rows.push({ file, load: tag, shot: shot.name, variant: variant.name, result, data, camera });
        console.log(file, JSON.stringify({ result, camera }).slice(0, 400));
        if (data) console.log('  data', JSON.stringify(data).slice(0, 3000));
      }
    }
    if (errors.length) console.warn(tag, 'page errors', errors.slice(0, 8));
    await page.close();
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await browser?.close();
  await server?.close();
  release();
}
await writeFile(resolve(outDir, 'probe.json'), JSON.stringify({ label: options.label, plan: options.plan, seconds: Math.round((Date.now() - started) / 1000), rows }, null, 2) + '\n');
console.log('wrote', outDir, 'in', Math.round((Date.now() - started) / 1000), 's');
exitWith(failed ? 1 : 0);
