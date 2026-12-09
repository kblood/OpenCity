// AST-0 evidence: the Aster Sedan is gone. Two modes, both on the GPU farm:
//   node scripts/gpu-run.mjs --lane=ast0 -- npx vite build '&&' node scripts/ast0-shots.mjs --mode=lineup --out=test-results/ast0
//   node scripts/gpu-run.mjs --lane=ast0 -- npx vite build '&&' node scripts/ast0-shots.mjs --mode=player --out=test-results/ast0
// lineup: every remaining model, four close views from outside (rear three-quarter from above, side through the door glass, front
//   three-quarter, rear window close-up), on each quality tier by day and by night, composed into one contact sheet per tier and hour.
//   Looking for seats or interior parts through the glass or body.
// player: both worlds on every tier. Parked cars and street traffic from a still camera, then the player's own car from the chase
//   camera after F and W with real keys. Fails when any car in the scene is not one of the remaining models.
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';
import { chromeArgs, requireGpu } from './lib/chrome-args.mjs';
import './lib/polling-floor.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values: options } = parseArgs({ options: {
  mode: { type: 'string', default: 'lineup' }, tiers: { type: 'string', default: 'HIGH,MEDIUM,LOW,MINIMAL' },
  hours: { type: 'string', default: '14,23' }, worlds: { type: 'string', default: 'legacy,real' },
  out: { type: 'string', default: 'test-results/ast0' }, 'free-clock': { type: 'boolean', default: false }, port: { type: 'string', default: '5791' },
} });
const MODELS = ['tolvan_box', 'vireo_coupe', 'mote_hatch', 'halden_suv'];
const SLOT_X = [24, 38, 52, 10]; // free yard spots next to the plaza; 66 is inside a wall
const out = resolve(root, options.out);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
requireGpu('The AST-0 shots');
const report = { mode: options.mode, shots: [], seen: {}, errors: [] };
let server, browser;

async function open(world, tier, hour) {
  const page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(`${world} ${tier}: ${error.message}`));
  const wait = (fn, timeout = 60_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
  const url = new URL(server.resolvedUrls.local[0]);
  // real world + MINIMAL never reaches 30 frames with the frozen clock (hour + daySeconds=1e15 + tips=off), on master too; --free-clock drops them
  url.search = new URLSearchParams(options['free-clock'] ? { test: '1', debug: '1', world, quality: tier, seed: '1704' }
    : { test: '1', debug: '1', world, quality: tier, hour: String(hour), daySeconds: '1e15', tips: 'off', seed: '1704' });
  await page.goto(url.href, { waitUntil: 'load' });
  await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 30 && !document.getElementById('capture').disabled, 240_000);
  await page.evaluate(() => window.__opencity.waitForActivation());
  await page.mouse.move(640, 400);
  const T = (method, ...args) => page.evaluate((m, a) => window.__opencityTest[m](...a), method, args);
  const frames = async n => { const f = await page.evaluate(() => window.__opencity.getFrameCount()); await wait((f, n) => window.__opencity.getFrameCount() >= f + n, 30_000, f, n); };
  const lock = async () => { if (!await page.evaluate(() => Boolean(document.pointerLockElement))) { await page.click('#capture'); await wait(() => document.pointerLockElement, 10_000); } };
  return { page, wait, T, frames, lock };
}

const VIEWS = {
  'rear-high': { eye: [-3.2, 2.5, -5.2], at: [0, 1.0, -1.0] },
  side: { eye: [-4.6, 1.35, 0.2], at: [0, 1.0, 0] },
  front34: { eye: [3.2, 1.9, 5.6], at: [0, 1.0, 0.4] },
  'rear-close': { eye: [0.5, 1.55, -3.4], at: [0, 1.1, -1.6] },
};

async function lineup() {
  for (const hour of options.hours.split(',')) for (const tier of options.tiers.split(',')) {
    const { page, T, frames, lock } = await open('legacy', tier, hour);
    await lock();
    const tiles = [];
    for (const [i, modelId] of MODELS.entries()) {
      const id = await page.evaluate((m, x) => window.__opencityTest.spawnCar(window.__opencityTest.yard([x, 0.05, 24]), { modelId: m, yaw: 0 }), modelId, SLOT_X[i]);
      await frames(25);
      // at night the car stands dark: switch its lights on so the cabin and the glass read
      await page.evaluate(id => window.__opencityTest.setLights?.(id, true), id).catch(() => {});
      for (const [view, v] of Object.entries(VIEWS)) {
        const k = modelId === 'tolvan_box' ? 1.9 : 1; // the box truck is far bigger: stand further back
        const eye = v.eye.map((n, j) => (j === 1 && k > 1 ? n * 1.3 : n * k)), at = v.at.map((n, j) => (j === 1 && k > 1 ? n * 1.4 : n * k));
        await page.evaluate((id, eye, at) => window.__opencityTest.followCar(id, eye, at), id, eye, at);
        await frames(10);
        await delay(350);
        tiles.push({ modelId, view, data: (await page.screenshot({ type: 'jpeg', quality: 82, clip: { x: 0, y: 0, width: 1280, height: 800 } })).toString('base64') });
      }
    }
    await T('clearLookAt');
    await sheet(tiles, `lineup-${tier}-${hour === '14' ? 'day' : 'night'}.jpg`);
    await page.close();
  }
}

// One contact sheet: a row per model, a column per view.
async function sheet(tiles, name) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1200 });
  await page.setContent(`<body style="margin:0;background:#111;display:grid;grid-template-columns:repeat(4,480px);grid-auto-rows:300px">${tiles.map(t =>
    `<div style="position:relative"><img style="width:480px;height:300px" src="data:image/jpeg;base64,${t.data}"><span style="position:absolute;left:4px;top:2px;color:#ff0;font:12px monospace">${t.modelId} ${t.view}</span></div>`).join('')}</body>`);
  await delay(400);
  await page.screenshot({ path: resolve(out, name), type: 'jpeg', quality: 88 });
  report.shots.push(name);
  await page.close();
}

async function player() {
  for (const world of options.worlds.split(',')) for (const tier of options.tiers.split(',')) {
    const { page, wait, T, frames, lock } = await open(world, tier, 14);
    const tag = `${world}-${tier.toLowerCase()}`;
    const shot = async name => {
      await frames(8); await delay(400);
      await page.screenshot({ path: resolve(out, `${tag}-${name}.jpg`), type: 'jpeg', quality: 82 });
      report.shots.push(`${tag}-${name}.jpg`);
    };
    const census = async () => {
      const cars = await page.evaluate(() => window.__opencity.getState().vehicles.cars.map(car => ({ id: car.id, model: car.core?.definitionId ?? null, position: car.position,
        speed: car.speed ?? 0, parked: Boolean(car.parkedSlot) })));
      for (const car of cars) report.seen[car.model] = (report.seen[car.model] ?? 0) + 1;
      return cars;
    };
    // Street traffic and parked cars come to the player: stand at the mid-rise lane and let the city run.
    await T('goto', 'drive-midrise');
    await lock();
    let cars = [];
    for (let i = 0; i < 40 && !cars.some(car => car.id.startsWith('traffic-')); i++) { await delay(1500); cars = await census(); }
    const me = (await T('player')).position;
    const dist = car => Math.hypot(car.position[0] - me[0], car.position[2] - me[2]);
    const near = cars.filter(car => car.position).sort((a, b) => dist(a) - dist(b));
    const parked = near.find(car => !car.id.startsWith('traffic-') && dist(car) < 90);
    const moving = near.find(car => car.id.startsWith('traffic-') && Math.abs(car.speed) > 1.5) ?? near.find(car => car.id.startsWith('traffic-'));
    if (parked) {
      await page.evaluate(id => window.__opencityTest.followCar(id, [3.4, 1.7, -4.4], [0, 0.9, 0]), parked.id);
      await shot(`parked-${parked.model}`);
    }
    if (moving) {
      await page.evaluate(id => window.__opencityTest.followCar(id, [-3.2, 1.8, -7.5], [0, 1.0, 0.5]), moving.id);
      await shot(`traffic-${moving.model}`);
    }
    await census();
    await T('clearLookAt');
    // The player's own car, chase camera, real keys.
    const id = await page.evaluate(() => window.__opencityTest.carAt('drive-midrise', {}));
    await frames(20);
    await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), id);
    await page.keyboard.press('KeyF');
    await wait(id => window.__opencityTest.player().car === id, 10_000, id);
    await delay(600);
    await page.keyboard.down('KeyW');
    try { await wait(id => Math.abs(window.__opencityTest.car(id)?.speed ?? 0) > 5, 15_000, id); await delay(600); await shot('chase'); } finally { await page.keyboard.up('KeyW'); }
    const mine = await T('car', id);
    report.seen[`player:${mine.modelId}`] = 1;
    await census();
    await page.close();
  }
}

try {
  await mkdir(out, { recursive: true });
  const dist = resolve(root, 'dist');
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 600_000, defaultViewport: { width: 1280, height: 800 }, args: chromeArgs() });
  if (options.mode === 'lineup') await lineup(); else await player();
} catch (error) {
  report.fatal = String(error.stack ?? error);
  console.error(report.fatal);
} finally {
  const bad = Object.keys(report.seen).filter(key => /aster/i.test(key));
  report.passed = !report.fatal && !bad.length && !report.errors.length;
  await writeFile(resolve(out, `report-${options.mode}.json`), JSON.stringify(report, null, 1)).catch(() => {});
  console.log(JSON.stringify(report, null, 1));
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  process.exit(report.passed ? 0 : 1);
}
