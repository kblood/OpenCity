import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!chrome) throw new Error('Set CHROME_PATH to Chrome/Edge.');
const seconds = Number(process.argv.find(arg => arg.startsWith('--seconds='))?.split('=')[1] ?? 300);
let server, browser;
try {
  server = await preview({ root, preview: { host: '127.0.0.1', port: 5372, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs() });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(new URL('?quality=low&debug=1', server.resolvedUrls.local[0]).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { timeout: 36_000 });
  await page.evaluate(() => {
    const watch = window.__trafficWatch = { samples: 0, overlaps: [], minCenterDistance: Infinity };
    const halfWidth = 0.96, halfLength = 2.3;
    const intersects = (a, b) => {
      const ax = Math.sin(a.yaw), az = Math.cos(a.yaw), arx = Math.cos(a.yaw), arz = -Math.sin(a.yaw);
      const bx = Math.sin(b.yaw), bz = Math.cos(b.yaw), brx = Math.cos(b.yaw), brz = -Math.sin(b.yaw);
      const dx = b.position[0] - a.position[0], dz = b.position[2] - a.position[2];
      watch.minCenterDistance = Math.min(watch.minCenterDistance, Math.hypot(dx, dz));
      for (const [x, z] of [[ax, az], [arx, arz], [bx, bz], [brx, brz]]) {
        const distance = Math.abs(dx * x + dz * z);
        const ra = halfLength * Math.abs(ax * x + az * z) + halfWidth * Math.abs(arx * x + arz * z);
        const rb = halfLength * Math.abs(bx * x + bz * z) + halfWidth * Math.abs(brx * x + brz * z);
        if (distance >= ra + rb) return false;
      }
      return true;
    };
    const sample = () => {
      if (!window.__opencity) return requestAnimationFrame(sample);
      const cars = window.__opencity.life.getState().cars;
      watch.samples++;
      for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
        if (intersects(cars[i], cars[j]) && watch.overlaps.length < 100) watch.overlaps.push({ at: performance.now(),
          a: cars[i].id, b: cars[j].id, aPos: cars[i].position, bPos: cars[j].position });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const start = Date.now(), baseline = await page.evaluate(() => window.__opencity.life.getState());
  const samples = [baseline];
  for (let elapsed = 0; elapsed < seconds; elapsed += 60) {
    await new Promise(resolve => setTimeout(resolve, Math.min(60_000, (seconds - elapsed) * 1000)));
    samples.push(await page.evaluate(() => window.__opencity.life.getState()));
  }
  const watch = await page.evaluate(() => window.__trafficWatch);
  const durationMs = Date.now() - start;
  const final = samples.at(-1);
  const throughput = Object.keys(final.throughput).map(id => ({ id,
    values: samples.map(state => state.throughput[id] ?? 0) }))
    .filter(item => item.values.at(-1) > item.values[0]);
  const result = { commit: 'a6966b562013acda52c9dfc5eea33643544094e6', durationMs, tier: 'LOW', renderer: 'ANGLE SwiftShader',
    browser: await browser.version(), samples, intersectionsWithFlow: throughput, watch, errors,
    density: samples.map(state => state.active), recoveries: final.recoveries - baseline.recoveries,
    spawned: final.spawned - baseline.spawned, despawned: final.despawned - baseline.despawned };
  assert.ok(durationMs >= seconds * 1000, 'full requested traffic duration elapsed');
  console.log('SMOKE', JSON.stringify({throughput: throughput.length, overlaps: watch.overlaps.length, errors, spawned: result.spawned, despawned: result.despawned, active: result.density, samples: watch.samples}));
  assert.equal(watch.overlaps.length, 0, 'no sampled oriented car footprints overlapped');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify(result, null, 2));
} finally {
  if (browser) await browser.close();
  if (server) { server.httpServer.closeAllConnections(); await new Promise(resolve => server.httpServer.close(resolve)); }
}
