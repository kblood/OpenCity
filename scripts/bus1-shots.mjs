// BUS-1: the 12 m city bus photographed as the player meets it on ?world=real, per quality tier, day and night.
//   node scripts/gpu-run.mjs --lane=bus-1 -- node scripts/bus1-shots.mjs [--tiers high,medium,low,minimal] [--hours 14,21.5]
// At the stop whose bus is due soonest: the game's chase camera while the bus pulls in and stands with its doors open, then fixed
// cameras beside the standing bus (kerb side at 10 m, a front three-quarter, the door, the road side, the rear and a far view at
// 150 m along the road), then the player boards with F and the chase camera rides along. Every shot records the fleet's levels,
// draw calls and triangles (window.__opencityTest.transit.busView()).
import { slotPort } from './lib/slot-port.mjs';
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
import { generateRealCity } from '../src/game/city/real-city.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, hours: { type: 'string', default: '14,21.5' },
  'existing-dist': { type: 'boolean' }, port: { type: 'string', default: String(slotPort(5781)) }, ride: { type: 'boolean', default: true },
  out: { type: 'string', default: 'test-results/bus-1/shots' }, dist: { type: 'string' }, width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' },
} }).values;
const tiers = options.tiers.toUpperCase().split(',');
const hours = options.hours.split(',').map(Number);
const out = resolve(root, options.out);
// --dist=<dir> --existing-dist serves a build made elsewhere (slot-batch's shared one); the default is this script's own cache.
const dist = resolve(root, options.dist ?? 'node_modules/.cache/bus1-dist');
const width = Number(options.width), height = Number(options.height);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

// mid-line stops only (a terminus holds a bus in layover in the lane), as in r7-7a-player.mjs
const city = generateRealCity();
const midStops = city.transitData.lines.flatMap(l => { const legs = new Map(); for (const id of l.stops) { const k = id.replace(/d+$/, ''); (legs.get(k) ?? legs.set(k, []).get(k)).push(id); } return l.id === 'D1' ? l.stops.slice(1, -1) : [...legs.values()].flatMap(ids => ids.slice(1, -1)); });
midStops.push('r1-b1', 'r2-b1', 'r2-b2');

// fixed cameras in the bus's frame: [right of travel (the kerb side), up, forward] for the eye, then the target
const VIEWS = {
  'side-10m': [[10, 1.7, 0], [0, 1.5, 0]],
  'front-34': [[5.5, 1.6, 10.5], [0, 1.5, 1]],
  door: [[3.6, 1.6, 6.4], [0, 1.2, 4.2]],
  'road-side': [[-10, 1.7, -1], [0, 1.5, 0]],
  'rear-34': [[5, 1.8, -11], [0, 1.4, -2]],
  'far-150m': [[-3.5, 3.5, 150], [0, 1.5, 0]],
};
const world = (pose, [r, u, f]) => {
  const s = Math.sin(pose.yaw), c = Math.cos(pose.yaw);
  // the bus's right of travel is its local -X: (-cos yaw, 0, sin yaw) in the world
  return [pose.x - c * r + s * f, (pose.y ?? 0) + u, pose.z + s * r + c * f];
};

const report = { runs: [] };
let server, browser;
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 600_000, defaultViewport: { width, height }, args: chromeArgs() });
  for (const tier of tiers) for (const hour of hours) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const run = { tier, hour, shots: [], errors: [] };
    page.on('pageerror', error => { run.errors.push(error.stack ?? error.message); console.log('  [pageerror]', (error.stack ?? error.message).slice(0, 600)); });
    page.on('console', message => { if (message.type() === 'error') { run.errors.push(message.text()); console.log('  [console.error]', message.text().slice(0, 400)); } });
    page.on('response', response => { if (response.status() >= 400) run.errors.push(`${response.status()} ${response.url()}`); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', world: 'real', quality: tier, hour: String(hour), daySeconds: '1e15', tips: 'off' });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, timeout = 90_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, 120_000);
    await page.evaluate(() => window.__opencity.waitForActivation());
    const tag = `${tier.toLowerCase()}-${hour < 18 ? 'day' : 'night'}`;
    const view = () => page.evaluate(() => {
      const v = window.__opencityTest.transit.busView(), s = window.__opencity.getState();
      return { ...v, calls: s.calls ?? s.renderer?.calls ?? null, frameTriangles: s.triangles ?? s.renderer?.triangles ?? null };
    });
    const snap = async (name, settle = 500) => {
      await delay(settle);
      const file = `${tag}-${name}.png`;
      await page.screenshot({ path: resolve(out, file) });
      const v = await view();
      run.shots.push({ name, file, levels: v.levels, draws: v.draws, calls: v.calls, door: v.pose ? +v.pose.door.toFixed(2) : null, lod: v.pose?.lod ?? null, cutaway: v.pose?.cutaway ?? null });
      console.log(tag, name, JSON.stringify(run.shots.at(-1)));
      return v;
    };
    await page.click('#capture');
    await wait(() => document.pointerLockElement, 10_000);
    await page.mouse.move(width / 2, height / 2);

    // the stop whose bus is due soonest; a bus held up in traffic for 150 s sends the player to the next soonest stop
    run.tried = [];
    let soon = null, arriving = false, boardable = false;
    for (let attempt = 0; attempt < 3 && !boardable; attempt++) {
      soon = await page.evaluate((ids, skip) => { const t = window.__opencityTest.transit; let best = null; for (const id of ids) { if (skip.includes(id)) continue; const n = t.core.arrivals(id, 1)[0]; if (n && (!best || n.eta < best.eta)) best = { id, eta: n.eta }; } return best; }, midStops, run.tried.map(x => x.id));
      if (!soon) break;
      run.tried.push({ id: soon.id, eta: Math.round(soon.eta) });
      await page.evaluate(id => window.__opencityTest.transit.goToStop(id), soon.id);
      for (let i = 0; i < 150 && !boardable; i++) {
        boardable = Boolean(await page.evaluate(() => window.__opencityTest.transit.boardable()));
        if (boardable) break;
        // the chase camera as the bus comes in (once, when it is 25-60 m off)
        if (!arriving) {
          const v = await view();
          const p = await page.evaluate(() => window.__opencity.player.getPose().position);
          const d = v.pose ? Math.hypot(v.pose.x - p[0], v.pose.z - p[2]) : Infinity;
          if (d < 60 && d > 25) { arriving = true; await snap('0-arriving', 0); continue; }
        }
        await delay(1000);
      }
      if (!boardable) arriving = false;
    }
    run.stop = soon?.id ?? null;
    if (!soon && !run.tried.length) { run.errors.push('no bus stop with a bus due'); report.runs.push(run); await context.close(); continue; }
    run.boardable = boardable;
    if (!boardable) { run.errors.push(`no bus came to ${run.tried.map(x => x.id).join(', ')}`); report.runs.push(run); await context.close(); continue; }
    await delay(1200); // the doors finish opening
    const first = await snap('1-stop-chase');
    run.fleet = { triangles: first.triangles, signRows: first.signRows, sign: first.pose?.sign ?? null };
    for (const [name, [eye, target]] of Object.entries(VIEWS)) {
      const v = await view();
      if (!v.pose) break;
      await page.evaluate((e, t) => window.__opencityTest.lookAt(e, t), world(v.pose, eye), world(v.pose, target));
      await snap(`2-${name}`, 700);
    }
    await page.evaluate(() => window.__opencityTest.clearLookAt());
    if (options.ride && await page.evaluate(() => Boolean(window.__opencityTest.transit.boardable()))) {
      await page.keyboard.press('KeyF');
      await delay(1000);
      await page.mouse.move(width / 2, height / 2 + 90, { steps: 6 }); // a passenger looks down into the bus
      await delay(1500);
      run.riding = await page.evaluate(() => Boolean(window.__opencityTest.transit.stats().riding));
      await snap('3-riding-board', 0);
      await delay(9000);
      await snap('4-riding', 0);
      await page.keyboard.press('KeyE');
      await delay(6000);
      await snap('5-next-stop', 0);
      await page.keyboard.press('KeyF');
      await delay(2500);
      run.alighted = await page.evaluate(() => !window.__opencityTest.transit.stats().riding);
    } else if (options.ride) run.errors.push('the bus left before the player could board');
    report.runs.push(run);
    await context.close();
  }
} finally {
  await browser?.close();
  await server?.close();
}
await writeFile(resolve(out, 'shots.json'), JSON.stringify(report, null, 2) + '\n');
console.log('wrote', out);
if (report.runs.some(run => run.errors.length)) process.exitCode = 1;
await new Promise(done => setTimeout(done, 3_000));
setTimeout(() => process.exit(), 8_000).unref();
