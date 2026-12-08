// T2: where the frame time goes on a parked street. Boots a tier, stands on the downtown street, runs the V8 CPU profiler for a
// few seconds and prints the heaviest functions (self time) plus frame-time percentiles.
//   node scripts/gpu-run.mjs -- node scripts/t2-profile.mjs --tier=HIGH [--seconds=6] [--out=test-results/t2/profile]
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const option = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const dist = option('dist', 'dist');
const out = resolve(root, option('out', 'test-results/t2/profile'));
const tier = option('tier', 'HIGH');
const seconds = Number(option('seconds', 6));
const query = option('query', '').replaceAll('+', '&');
const spot = option('spot', '-40.8,84').split(',').map(Number);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

await mkdir(out, { recursive: true });
const server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(option('port', 5423)), strictPort: true } });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 240_000,
  args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 720 } });
try {
  const page = await browser.newPage();
  await page.goto(new URL(`?test=1&debug=1&quality=${tier}&ambient=off${query}`, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 30 && window.__opencityTest, { timeout: 120_000, polling: 100 });
  await page.click('#capture');
  await page.waitForFunction(() => document.pointerLockElement, { timeout: 10_000, polling: 100 });
  await page.evaluate(([x, z]) => window.__opencity.player.teleport({ position: [x, 0.2, z], yaw: 0 }), spot);
  await delay(Number(option('settle', 15)) * 1000);
  const cdp = await page.createCDPSession();
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
  await page.evaluate(() => window.__opencityTest.frameTimes?.());
  await cdp.send('Profiler.start');
  await delay(seconds * 1000);
  const { profile } = await cdp.send('Profiler.stop');
  const frames = await page.evaluate(() => window.__opencityTest.frameTimes?.() ?? {});
  const state = await page.evaluate(() => window.__opencity.getState());
  const parking = await page.evaluate(() => window.__opencityTest.parking?.());
  const byId = new Map(profile.nodes.map(node => [node.id, node]));
  const self = new Map();
  for (let i = 0; i < profile.samples.length; i++) {
    const node = byId.get(profile.samples[i]);
    const { functionName, url, lineNumber } = node.callFrame;
    const key = `${functionName || '(anonymous)'} ${url.split('/').slice(-2).join('/')}:${lineNumber}`;
    self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0));
  }
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 28).map(([key, us]) => `${(100 * us / total).toFixed(1).padStart(5)}%  ${key}`);
  const summary = { tier, query, frames: frames.samples, medianMs: frames.medianMs, p95Ms: frames.p95Ms, maxMs: frames.maxMs, live: parking?.live, draws: state.calls ?? state.draws,
    triangles: state.triangles, fps: state.fps };
  console.log('t2 profile', JSON.stringify(summary));
  console.log(top.join('\n'));
  await writeFile(resolve(out, `${tier}${query ? '-' + query.replace(/\W+/g, '_') : ''}.json`), JSON.stringify({ summary, top }, null, 2));
} finally {
  await browser.close();
  await new Promise(done => server.httpServer.close(done));
}
