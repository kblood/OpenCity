// R7-7b A/B bench: the current real mode (?world=real&realWorld=off) against the new real world systems (?world=real) on one
// machine, per quality tier. Boots each, from the real downtown spawn, walks and sprints for a fixed time on real keys, and records
// frame times (rAF deltas), draw calls, triangles, JS heap and boot time.
//
//   node scripts/gpu-run.mjs --lane=r7-7b -- node scripts/r7-7b-bench.mjs [--tiers high,medium,low,minimal] [--seconds 12]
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
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, seconds: { type: 'string', default: '12' },
  'existing-dist': { type: 'boolean' }, hour: { type: 'string', default: '14' }, port: { type: 'string', default: '5778' }, out: { type: 'string', default: 'test-results/r7-7b/bench' },
} }).values;
const out = resolve(root, options.out);
const dist = resolve(root, 'node_modules/.cache/r7-7b-dist');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
const rows = [];
let server, browser;
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000,
    defaultViewport: { width: 1600, height: 900 }, args: chromeArgs({ extra: ['--enable-precise-memory-info'] }) });
  for (const tier of options.tiers.toUpperCase().split(',')) for (const world of ['real-old', 'real-blocks', 'real-new']) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.log('  [pageerror]', error.message.slice(0, 300)); });
    page.on('console', message => { if (message.type() === 'error') console.log('  [console.error]', message.text().slice(0, 300)); });
    page.on('response', response => { if (/.(json|glb)$/.test(response.url()) && /html/.test(response.headers()['content-type'] ?? '')) console.log('  [html for]', response.url()); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', world: 'real', ...(world === 'real-old' ? { realWorld: 'off' } : world === 'real-blocks' ? { trees: 'blocks' } : {}), quality: tier, hour: options.hour, daySeconds: '1e15', tips: 'off', seed: '1704' });
    const t0 = Date.now();
    await page.goto(url.href, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled,
      { timeout: 240_000, polling: 200 });
    await page.evaluate(() => window.__opencity.waitForActivation());
    const bootMs = Date.now() - t0;
    await page.click('#capture');
    await page.waitForFunction(() => document.pointerLockElement, { timeout: 10_000, polling: 100 });
    await delay(1500);
    await page.evaluate(() => {
      window.__frames = [];
      let last = performance.now();
      const tick = now => { window.__frames.push(now - last); last = now; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    const end = Date.now() + Number(options.seconds) * 1000;
    await page.keyboard.down('ShiftLeft'); await page.keyboard.down('KeyW');
    const samples = [];
    while (Date.now() < end) {
      await delay(1000);
      samples.push(await page.evaluate(() => { const s = window.__opencity.getState(); return { calls: s.calls, triangles: s.triangles, heap: performance.memory?.usedJSHeapSize ?? 0 }; }));
    }
    await page.keyboard.up('KeyW'); await page.keyboard.up('ShiftLeft');
    const frames = (await page.evaluate(() => window.__frames)).slice(10).sort((a, b) => a - b);
    const mean = key => samples.reduce((n, s) => n + s[key], 0) / samples.length;
    const row = { tier, world, bootMs, frames: frames.length, p50: +pct(frames, 0.5).toFixed(2), p95: +pct(frames, 0.95).toFixed(2), p99: +pct(frames, 0.99).toFixed(2),
      calls: Math.round(mean('calls')), callsMax: Math.max(...samples.map(s => s.calls)), triangles: Math.round(mean('triangles')),
      heapMB: +(Math.max(...samples.map(s => s.heap)) / 1048576).toFixed(0), errors: errors.length };
    rows.push(row);
    console.log(JSON.stringify(row));
    await context.close();
  }
} finally {
  await browser?.close();
  await server?.close();
}
await writeFile(resolve(out, 'bench.json'), JSON.stringify(rows, null, 2) + '\n');
process.exit(0);
