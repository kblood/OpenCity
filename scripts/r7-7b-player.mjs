// R7-7b world systems of ?world=real, verified as the player: real keys and mouse, the game's own chase camera, on each tier,
// by day and by night: downtown with its trees and street lights, the quay, the sea, the beach, the lake, the suburb's animals,
// the minimap, getting wanted and being chased, and a walk at night.
//
//   node scripts/gpu-run.mjs --lane=r7-7b -- node scripts/r7-7b-player.mjs
//   node scripts/gpu-run.mjs --lane=r7-7b -- node scripts/r7-7b-player.mjs --tiers minimal --hours 22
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
import { REAL_FRAME, generateRealCity } from '../src/game/city/real-city.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, hours: { type: 'string', default: '14,22' },
  'existing-dist': { type: 'boolean' }, sweep: { type: 'boolean' }, port: { type: 'string', default: '5777' }, query: { type: 'string' },
  out: { type: 'string', default: 'test-results/r7-7b/player' }, width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' },
} }).values;
const tiers = options.tiers.toUpperCase().split(',');
const hours = options.hours.split(',').map(Number);
const out = resolve(root, options.out);
const dist = resolve(root, 'node_modules/.cache/r7-7b-dist');
const width = Number(options.width), height = Number(options.height);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

const city = generateRealCity();
const near = (id) => {
  const d = REAL_FRAME.districts.find(x => x.id === id);
  const xs = d.polygon.map(p => p[0]), zs = d.polygon.map(p => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  return city.spawns.sidewalks.reduce((a, b) => Math.hypot(a.position[0] - cx, a.position[2] - cz) < Math.hypot(b.position[0] - cx, b.position[2] - cz) ? a : b);
};
const { quay } = city.water, [lakeX, lakeZ] = city.water.lake.centre, [, lakeRz] = city.water.lake.radius;
const spots = {
  downtown: { position: near('downtown').position, yaw: near('downtown').yaw },
  suburb: { position: near('suburb').position, yaw: near('suburb').yaw },
  midrise: { position: near('midrise').position, yaw: near('midrise').yaw },
  quay: { position: [quay - 5, 0.16, 120], yaw: Math.PI / 2 },
  beach: { position: [quay + 3, 0, -320], yaw: Math.PI / 2 },
  lake: { position: [lakeX, 0.16, lakeZ - lakeRz - 8], yaw: 0 },
  animals: { position: near('suburb').position, yaw: near('suburb').yaw },
};
const report = { world: 'real', runs: [] };
let server, browser;
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000,
    defaultViewport: { width, height }, args: chromeArgs() });
  for (const tier of tiers) for (const hour of hours) {
    const night = hour >= 18 || hour < 6;
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const run = { tier, hour, shots: [], errors: [], notes: {} };
    page.on('pageerror', error => { run.errors.push(error.stack ?? error.message); console.log('  [pageerror]', (error.stack ?? error.message).slice(0, 600)); });
    page.on('console', message => { if (message.type() === 'error') { run.errors.push(message.text()); console.log('  [console.error]', message.text().slice(0, 400)); } });
    page.on('response', response => { if (response.status() >= 400) run.errors.push(`${response.status()} ${response.url()}`); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', world: 'real', quality: tier, hour: String(hour), daySeconds: '1e15', tips: 'off',
      ...Object.fromEntries(options.query ? options.query.split('&').map(pair => pair.split('=')) : []) });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, timeout = 90_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, 180_000);
    await page.evaluate(() => window.__opencity.waitForActivation());
    const go = async spot => {
      await page.evaluate(start => window.__opencity.player.teleport({ position: start.position, yaw: start.yaw }), spot);
      await delay(2500);
    };
    const snap = async (spotName, name) => {
      await delay(600);
      const fps = await page.evaluate(() => new Promise(done => { let n = 0; const t0 = performance.now(); const tick = () => { n++; const t = performance.now() - t0; if (t > 1000) done(+(n / (t / 1000)).toFixed(1)); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); }));
      const state = await page.evaluate(() => {
        const { calls, triangles, quality } = window.__opencity.getState();
        return { calls, triangles, quality, player: window.__opencity.player.getPose()?.position ?? null };
      });
      const file = `${tier.toLowerCase()}-${night ? 'night' : 'day'}-${spotName}-${name}.png`;
      await page.screenshot({ path: resolve(out, file) });
      run.shots.push({ spot: spotName, name, file, fps, ...state });
      console.log(tier, hour, spotName, name, JSON.stringify({ fps, calls: state.calls, at: state.player?.map(v => +v.toFixed(1)) }));
    };
    if (options.sweep) {
      // far-tree sweep: from the suburb and midrise spots look along and across the street, with the player moved 0 and 60 m along it,
      // so trees sit between 30 and 120 m away
      for (const name of ['suburb', 'midrise']) for (const [label, turn] of [['along', 0], ['left', Math.PI / 2], ['right', -Math.PI / 2]]) for (const shift of [0, 60]) {
        const spot = spots[name], yaw = spot.yaw + turn;
        const position = [spot.position[0] - Math.sin(spot.yaw) * shift, spot.position[1], spot.position[2] - Math.cos(spot.yaw) * shift];
        await go({ position, yaw });
        await snap(name, `sweep-${label}-${shift}`);
      }
      report.runs.push(run);
      await context.close();
      continue;
    }
    await go(spots.downtown);
    await page.click('#capture');
    await wait(() => document.pointerLockElement, 10_000);
    await page.mouse.move(width / 2, height / 2);
    const hold = async (codes, ms) => {
      for (const code of codes) await page.keyboard.down(code);
      await delay(ms);
      for (const code of [...codes].reverse()) await page.keyboard.up(code);
    };
    let cursor = width / 2;
    const turn = async dx => { for (let i = 0; i < 12; i++) { cursor += dx / 12; await page.mouse.move(cursor, height / 2); await delay(16); } };
    // downtown: trees, verges, street lights
    await snap('downtown', 'start');
    await hold(['KeyW'], 3500);
    await snap('downtown', 'walk');
    // the minimap: the HUD map, then the full map
    await snap('downtown', 'hud-map');
    if (!night) {
      // the quay, the sea: walk off the quay edge into the water
      await go(spots.quay);
      await snap('quay', 'start');
      await hold(['KeyW'], 2200);
      await snap('quay', 'edge');
      await hold(['KeyW'], 7000);
      await snap('quay', 'swim');
      run.notes.water = await page.evaluate(() => { const w = window.__opencity.water; return w ? JSON.parse(JSON.stringify(w.inspect())) : null; }).catch(() => null);
      await go(spots.beach);
      await snap('beach', 'start');
      await go(spots.lake);
      await snap('lake', 'start');
      await hold(['KeyW'], 1600);
      await snap('lake', 'bank');
      // animals: a doorstep in the suburb, a few seconds for the fauna plan to fill
      await go(spots.animals);
      await delay(6000);
      await snap('animals', 'suburb');
      run.notes.animals = await page.evaluate(() => JSON.parse(JSON.stringify(window.__opencity.animals?.() ?? null))).catch(() => null);
    } else {
      await go(spots.quay);
      await snap('quay', 'night');
    }
    await go(spots.suburb);
    await snap('suburb', 'start');
    await hold(['KeyW'], 3500);
    await snap('suburb', 'walk');
    await go(spots.midrise);
    await snap('midrise', 'start');
    await hold(['KeyW'], 3000);
    await snap('midrise', 'walk');
    // wanted and chased: commit a crime, run on real keys while the patrols come
    await go(spots.downtown);
    await page.evaluate(() => window.__opencityTest.moneyFixture.wanted(2));
    run.notes.wantedStart = await page.evaluate(() => window.__opencityTest.wanted());
    await hold(['ShiftLeft', 'KeyW'], 5000);
    await snap('downtown', 'chase-run');
    try { await wait(() => window.__opencityTest.wanted().units > 0, 30_000); } catch { run.errors.push('no police unit was dispatched'); }
    await hold(['ShiftLeft', 'KeyW'], 4000);
    await snap('downtown', 'chase-units');
    run.notes.wanted = await page.evaluate(() => window.__opencityTest.wanted());
    // the full-screen map: Escape opens the pause menu, which holds the map
    await page.evaluate(() => window.__opencityTest.moneyFixture.wanted(0));
    await go(spots.downtown);
    await page.keyboard.press('Escape'); await delay(1500);
    run.notes.mapOpen = await page.evaluate(() => Boolean(document.querySelector('dialog[open]')));
    await snap('downtown', 'map-open');
    await page.evaluate(() => window.__opencityTest.moneyFixture.wanted(0));
    if (run.errors.length) console.warn(tier, hour, run.errors.slice(0, 5));
    report.runs.push(run);
    await context.close();
  }
} finally {
  const chromePid = browser?.process()?.pid;
  await Promise.race([browser?.close(), delay(8000)]).catch(() => {});
  if (chromePid) try { process.kill(chromePid, 'SIGKILL'); } catch { /* already gone */ }   // our own Chrome, by its recorded pid
  await Promise.race([server?.close(), delay(3000)]).catch(() => {});
}
await writeFile(resolve(out, 'player.json'), JSON.stringify(report, null, 2) + '\n');
console.log('wrote', out);
if (report.runs.some(run => run.errors.length)) process.exitCode = 1;
process.exit(process.exitCode ?? 0);
