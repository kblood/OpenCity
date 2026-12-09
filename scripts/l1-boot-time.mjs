// L1-perf: time from navigation to the smokes' ready() (the test hooks are up and the third frame is drawn), with the same
// Chrome flags and window as the C8/W2/C16/B10 smokes, for one or more builds back to back, so a boot regression is measured
// the way the smokes see it.
//
//   node scripts/gpu-run.mjs --lane=l1 --local -- node scripts/l1-boot-time.mjs --port 5797 --reps 3 \
//     test-results/l1/dist-base2 test-results/l1/dist-smoke [--query quality=HIGH]
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values: options, positionals: dists } = parseArgs({ allowPositionals: true, options: {
  port: { type: 'string', default: '5797' }, reps: { type: 'string', default: '3' }, query: { type: 'string', multiple: true },
} });
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const release = await acquireBuildLock(root);
const results = {};
try {
  for (let rep = 0; rep < Number(options.reps); rep++) {
    for (const dist of dists) {
      const server = await preview({ root, build: { outDir: resolve(root, dist) },
        preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
      const browser = await puppeteer.launch({ executablePath: chrome, headless: true,
        args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 800 } });
      try {
        const page = await browser.newPage();
        const url = new URL('?debug=1&test=1', server.resolvedUrls.local[0]);
        for (const pair of options.query ?? []) url.searchParams.set(...pair.split('='));
        const start = Date.now();
        await page.goto(url.href);
        const loaded = Date.now() - start;
        await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 2, { timeout: 90_000, polling: 30 });
        const ready = Date.now() - start;
        const measures = await page.evaluate(() => performance.getEntriesByType('measure')
          .filter(entry => /OpenCity/.test(entry.name)).map(entry => `${entry.name} ${(entry.duration / 1000).toFixed(1)}`));
        (results[dist] ??= []).push(ready / 1000);
        console.log(`${dist} rep ${rep}: goto ${(loaded / 1000).toFixed(1)} s, ready ${(ready / 1000).toFixed(1)} s`);
        for (const line of measures) console.log(`    ${line}`);
      } finally {
        await browser.close();
        await new Promise(done => server.httpServer.close(done));
      }
    }
  }
  for (const [dist, times] of Object.entries(results)) {
    const sorted = [...times].sort((a, b) => a - b);
    console.log(`${dist}: ready ${times.map(t => t.toFixed(1)).join(' / ')} s, median ${sorted[sorted.length >> 1].toFixed(1)} s`);
  }
} finally {
  await release();
}
