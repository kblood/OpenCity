import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';
import { WORLD, cityFor } from './lib/world.mjs';
import { createSidewalkGraph } from '../src/systems/population/index.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = new URL('../test-results/pedestrian-smoke.json', import.meta.url);
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
const city = await cityFor();
const { seed, spawns } = city;
// The observer stands at the spawn, then about one and two blocks (48 and 96 m) further on, on the pavement, so walkers recycle
// and travel hidden. Legacy: the spawn's own sidewalk at z + 48 and z + 96 (one grid pitch). The real city has no grid pitch
// (0) and no pavement 48 m due north of the spawn, so it takes the walk node whose distance from the spawn is nearest 48 / 96 m.
const walk = createSidewalkGraph(city.laneGraph, city.grid, city.parkPaths);
const observerAt = metres => {
  const [x, y, z] = spawns.player.position;
  const straight = walk.nearest({ x, z: z + metres });
  if (straight.gap < 12) return [straight.position.x, y, straight.position.z];
  const nodes = [...walk.nodes.values()].filter(node => node.links?.length);
  const node = nodes.reduce((best, node) => Math.abs(Math.hypot(node.x - x, node.z - z) - metres) <
    Math.abs(Math.hypot(best.x - x, best.z - z) - metres) ? node : best);
  return [node.x, y, node.z];
};
// SMOKE-FIX: the observer looks along the pavement it stands on (of the walk's two directions, the one nearest `prefer`).
// Walkers off-screen are simulated hidden and draw no speed (`meanSpeed` counts the drawn ones), so the motion windows need
// walkers in view. Legacy: the spawn and its sidewalk run along z, so the yaws stay the spawn's PI and the old 0 / PI. Real:
// the spawn's sidewalk runs along x, and the spawn yaw 0 looked across it at the shopfronts, with no walker in view in the
// first 40 s (meanSpeed 0.00 in every sample: "motion and route coverage at 0 ms").
const alongWalk = ([x, , z], prefer) => {
  const { edge } = walk.nearest({ x, z });
  const yaw = Math.atan2(edge.to.x - edge.from.x, edge.to.z - edge.from.z);
  const turn = a => Math.abs(Math.atan2(Math.sin(a - prefer), Math.cos(a - prefer)));
  const best = turn(yaw) <= turn(yaw + Math.PI) ? yaw : yaw + Math.PI;
  return Math.atan2(Math.sin(best), Math.cos(best));
};
const report = { seed, tier: 'MEDIUM', renderer: 'ANGLE SwiftShader', durationMs: 125_000, samples: [], errors: [] };
let browser, server;
try {
  assert.ok(chrome, 'Set CHROME_PATH to a Chrome or Edge executable');
  server = await preview({ root, preview: { host: '127.0.0.1', port: 0 } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs() });
  report.browser = await browser.version();
  const page = await browser.newPage({ viewport: { width: 800, height: 520 } });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(new URL(`?test=1&quality=medium&debug=1&seed=${seed}&world=${WORLD}`, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0, { timeout: 36_000 });
  const snapshot = () => page.evaluate(() => {
    const { population, actors } = window.__opencityTest.pedestrians();
    return { ...population, time: performance.now(), activeActors: actors.filter(actor => !actor.expired && actor.health > 0) };
  });
  const teleport = (position, yaw) => page.evaluate(
    (position, yaw) => window.__opencity.player.teleport({ position, yaw }), position, yaw);
  report.startup = await snapshot();
  await page.click('#capture');
  await page.waitForFunction(() => Boolean(document.pointerLockElement));
  const start = Date.now();
  const observerChanges = [
    { after: 0, position: observerAt(0), yaw: spawns.player.yaw ?? 0 },
    { after: 40_000, position: observerAt(0), yaw: 0 },
    { after: 80_000, position: observerAt(48), yaw: 0 },
    { after: 101_000, position: observerAt(96), yaw: Math.PI },
  ].map(change => ({ ...change, yaw: alongWalk(change.position, change.yaw) }));
  report.observer = observerChanges.map(change => change.position);
  while (Date.now() - start < report.durationMs) {
    if (Date.now() - start >= observerChanges[0]?.after) {
      const { position, yaw } = observerChanges.shift();
      await teleport(position, yaw);
    }
    report.samples.push(await snapshot());
    await delay(2_000);
  }
  const final = report.final = await snapshot();
  // The whole crowd is out at start-up. It was six walkers when every person was a rig; since L1 the cap is the tier's
  // `people` (COMBAT_QUALITY, MEDIUM 36) times the time-of-day and district density, reported as `cap`.
  assert.ok(report.startup.cap > 6, `the MEDIUM crowd cap is ${report.startup.cap}`);
  assert.equal(report.startup.active, report.startup.cap, 'start-up seeds the whole crowd');
  assert.ok(report.startup.routes >= 3, 'startup needs at least three sidewalk routes');
  assert.ok(report.startup.activeActors.every(actor => actor.destination), 'every walker needs a destination');
  assert.equal(final.stallEvents, 0, 'a walker tried to advance for over three seconds without displacement');
  assert.ok(final.destinationsReached >= 3, 'walkers should finish multiple trips');
  assert.ok(final.crossings > 0, 'unprompted trips should complete signal-controlled crossings');
  assert.ok(final.recycled > 0 && final.hiddenDistance > 30, 'exercise recycling and hidden travel');
  assert.ok(report.samples.some(sample => sample.hiddenSimulated > 0));
  for (const window of [0, 40_000, 80_000]) {
    const samples = report.samples.filter(sample => {
      const elapsed = sample.time - report.samples[0].time;
      return elapsed >= window && elapsed < window + 40_000;
    });
    assert.ok(samples.some(sample => sample.meanSpeed > 0.3 && sample.routes >= 3), `motion and route coverage at ${window} ms`);
  }
  assert.ok(report.samples.every(sample => Math.abs(sample.meanSpeed - sample.meanClipSpeed) < 0.011));
  assert.ok(final.footSlide.samples >= 100, 'collect at least 100 continuous planted-foot samples');
  assert.ok(final.footSlide.meanMetersPerSecond < 0.04 && final.footSlide.maxMeters < 0.01,
    'planted foot drift exceeds limits');
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  console.error(error);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server) { server.httpServer.closeAllConnections(); await new Promise(resolve => server.httpServer.close(resolve)); }
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  console.log(`Pedestrian smoke report: ${fileURLToPath(out)}`);
}
