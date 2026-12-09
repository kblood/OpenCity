// T2: parked cars seen from street level. Boots the real game on each quality tier, puts a fixed street-level camera on each
// of several streets, counts the parked cars the game holds and draws, and takes a screenshot.
//   node scripts/gpu-run.mjs -- node scripts/t2-parked-shots.mjs --tiers=HIGH,MEDIUM,LOW,MINIMAL --out=test-results/t2/before
// The numbers are `__opencityTest.parked()` (legacy kerb pool) plus every non-ambient car in the vehicle table.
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
const out = resolve(root, option('out', 'test-results/t2/before'));
const tiers = option('tiers', 'HIGH,MEDIUM,LOW,MINIMAL').split(',');
const ambient = option('ambient', 'off');
const port = Number(option('port', 5421));
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);

// Each spot is a street with its kerb on both sides: the eye stands on the sidewalk and looks along the road.
const SPOTS = [
  { name: 'downtown-ns', district: 'downtown', eye: [-40.5, 1.7, 112], at: [-46, 1.1, 30] },
  { name: 'downtown-ew', district: 'downtown', eye: [118, 1.7, 5.5], at: [30, 1.1, 2] },
  { name: 'suburbs', district: 'suburbs', eye: [-185.5, 1.7, 96], at: [-190, 1.1, 20] },
  { name: 'docks', district: 'docks', eye: [198.5, 1.7, 100], at: [194, 1.1, 30] },
  { name: 'industrial', district: 'industrial', eye: [-10, 1.7, -185.5], at: [60, 1.1, -190] },
  { name: 'park', district: 'park', eye: [-30, 1.7, 217], at: [40, 1.1, 214] },
];
const report = { tiers: {}, errors: [], passed: false };
let server, browser, page;
const wait = (fn, timeout = 120_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);

try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 180_000,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 720 } });
  for (const tier of tiers) {
    page = await browser.newPage();
    page.on('pageerror', error => report.errors.push(`${tier}: ${error.stack ?? error.message}`));
    page.on('console', message => { if (message.type() === 'error') report.errors.push(`${tier}: ${message.text()}`); });
    const url = new URL(`?test=1&debug=1&quality=${tier}&ambient=${ambient}`, server.resolvedUrls.local[0]);
    await page.goto(url.href);
    await wait(() => window.__opencity?.getFrameCount() > 30 && window.__opencityTest);
    await page.click('#capture');
    await wait(() => document.pointerLockElement, 10_000);
    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown';
    });
    const record = { renderer, spots: {} };
    report.tiers[tier] = record;
    for (const spot of SPOTS) {
      await page.evaluate(spot => {
        window.__opencity.player.teleport({ position: [spot.eye[0], 0.2, spot.eye[2]], yaw: 0 });
        window.__opencityTest.lookAt(spot.eye, spot.at);
      }, spot);
      await delay(3500);
      const data = await page.evaluate(spot => {
        const state = window.__opencity.getState();
        const cars = state.vehicles.cars.filter(car => !car.destroyed);
        const near = cars.filter(car => Math.hypot(car.position[0] - spot.eye[0], car.position[2] - spot.eye[2]) < 70);
        return { totalCars: cars.length, nearCars: near.length, nearWithMesh: near.filter(car => car.mesh !== null).length,
          draws: state.calls ?? state.draws, triangles: state.triangles, programs: state.memory?.programs, fps: state.fps,
          kerb: window.__opencityTest.parked?.().population?.length };
      }, spot);
      record.spots[spot.name] = data;
      await page.screenshot({ path: resolve(out, `${tier}-${spot.name}.png`) });
      console.log(`t2 ${tier} ${spot.name}`, JSON.stringify(data));
    }
    await page.close();
  }
  report.passed = true;
} catch (error) {
  report.failure = error.stack ?? error.message;
  console.error(report.failure);
  process.exitCode = 1;
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await new Promise(done => server?.httpServer.close(done) ?? done());
  console.log(`t2 shots: ${report.passed ? 'PASSED' : 'FAILED'}; ${report.errors.length} error(s); ${resolve(out, 'report.json')}`);
}
