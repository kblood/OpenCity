// The 'explosion-chain' fixture on every quality tier: one ignition must destroy all four cars, each on its own frame.
// vehicle-damage-smoke, scenario-smoke and t6a-b-regression all end on this fixture, so a shop or prop built on its spawn
// row (C16's outfitter did, 2026-12-05) fails all three at once; this isolates it. Run with a build in dist/:
//   node scripts/gpu-run.mjs -- npx vite build '&&' node scripts/explosion-chain-tiers.mjs
// OPENCITY_CHAIN_BUILD names another build folder, OPENCITY_CHAIN_PORT the preview port.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(root, 'test-results/explosion-chain-tiers');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find(existsSync);
const TIERS = ['high', 'medium', 'low', 'minimal'];
const report = { passed: false, tiers: {}, errors: [] };
let server, browser;

async function run() {
  assert.ok(chrome, 'Set CHROME_PATH to a Chrome or Edge executable');
  const outDir = process.env.OPENCITY_CHAIN_BUILD ?? 'dist';
  assert.ok(existsSync(resolve(root, outDir, 'index.html')), 'Run npm run build first');
  server = await preview({ root, build: { outDir }, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_CHAIN_PORT ?? 5443), strictPort: true } });
  const gpu = process.env.OPENCITY_SMOKE_GPU === '1';
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: gpu ? ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu']
      : ['--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  report.browser = await browser.version();
  for (const tier of TIERS) {
    const page = await browser.newPage();
    page.on('pageerror', error => report.errors.push(`${tier}: ${error.message}`));
    try {
      await page.goto(new URL(`?test=1&debug=1&ambient=off&quality=${tier}`, server.resolvedUrls.local[0]).href);
      await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0, { polling: 120, timeout: 36_000 });
      await page.evaluate(() => {
        window.__chainFrames = {};
        window.__opencity.on('combat:explosion', ({ id }) => { window.__chainFrames[id] = window.__opencity.getFrameCount(); });
      });
      const { cars } = await page.evaluate(() => window.__opencityTest.run('explosion-chain', { count: 4 }));
      try {
        await page.waitForFunction(ids => ids.every(id => window.__opencityTest.car(id)?.destroyed) &&
          window.__opencityTest.effects().vehicleEffects.exploded >= ids.length, { polling: 150, timeout: 36_000 }, cars);
      } catch (error) {
        await mkdir(out, { recursive: true });
        await page.screenshot({ path: resolve(out, `failure-${tier}.png`) });
        report.tiers[tier] = { cars: await page.evaluate(ids => ids.map(id => window.__opencityTest.car(id)), cars) };
        throw error;
      }
      const frames = await page.evaluate(ids => ids.map(id => window.__chainFrames[id]), cars);
      assert.ok(frames.every(Number.isInteger), `${tier}: every car reported its explosion`);
      assert.equal(new Set(frames).size, cars.length, `${tier}: the explosions land on separate frames`);
      report.tiers[tier] = { cars: cars.length, frames };
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(report.errors, []);
}

await mkdir(out, { recursive: true });
try {
  await run();
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  console.error(error);
} finally {
  await browser?.close();
  if (server) await new Promise(resolvePromise => server.httpServer.close(resolvePromise));
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(`Explosion chain on every tier ${report.passed ? 'passed' : 'failed'}: ${out}`);
if (!report.passed) process.exitCode = 1;
