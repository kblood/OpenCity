// M1-E player-view shots: car paint, glass, lamps and crash marks as the player sees them, on every tier, day and night, in either
// world. Real keys only for the driving: F gets into the car, W/A/D drive it into a parked car ahead (nothing is launched or
// teleported once the run starts; setup places both cars at rest). Per boot (one tier, one side):
//   street-mine / street-target   eye-height (1.6 m) 3/4 views of the two parked cars, before anything happens
//   chase-drive                   the chase camera at speed
//   chase-crash, chase-orbit      the chase camera after the hit, then swung round with mouse-look to the crushed nose
//   crash-mine / crash-target     eye-height 3/4 views of both crushed ends (the other car hidden for the shot)
// then the hour is set to night and every view is taken again. `--sides=lane,off` shoots each tier twice: `off` adds
// `?carMaterials=off` (the cars as before M1-E, same build), the control side of the blind A/B.
//   node scripts/gpu-run.mjs --lane=m1e -- npx vite build '&&' node scripts/m1e-shots.mjs --tiers=HIGH,MEDIUM [--world=real]
//     [--sides=lane,off] [--mine=vireo_coupe] [--target=halden_suv] [--out=test-results/m1e/shots] [--soft] [--retries=1] [--no-warm]
// Writes JPEGs and report.json to <out>/<world>/. Needs a dist/ build (or OPENCITY_SMOKE_BUILD).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs, requireGpu } from './lib/chrome-args.mjs';
import { capTiers } from './lib/tier-cap.mjs';
import { freshPage } from './smoke-page.mjs';

requireGpu('m1e-shots');
const root = process.cwd();
const arg = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const world = arg('world', 'legacy');
const out = resolve(root, arg('out', 'test-results/m1e/shots'), world);
const build = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const TIERS = capTiers(arg('tiers', 'HIGH,MEDIUM,LOW,MINIMAL').split(','));
const SIDES = arg('sides', 'lane').split(',');
const HOURS = arg('hours', '14,22').split(',').map(Number);
const MINE = arg('mine', 'vireo_coupe');
const TARGET = arg('target', 'halden_suv');
const SPEED = Number(arg('speed', '38'));
// The still views are framed for a Halden-sized car. A bigger one (the Tolvan box truck, 3.1 x 7.6 m) put the eye inside its body,
// so the offsets scale with the car's own width and length (never below the Halden framing).
const FRAME_DIMS = [2.316, 1.731, 4.767];
const dimsOf = model => JSON.parse(readFileSync(resolve(root, 'src/vendor/vehicles', `${model}.vehicle.json`), 'utf8')).dimensionsM;
const scaleFor = model => dimsOf(model).map((value, i) => Math.max(1, value / FRAME_DIMS[i]));
const framed = (model, [x, y, z]) => { const [sx, , sz] = scaleFor(model); return [x * sx, y, z * sz]; };
const RETRIES = Number(arg('retries', '1'));
// --soft: report failures but exit 0, so a farm job's later steps still run (the report says what failed).
const SOFT = process.argv.includes('--soft');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync);
const release = await acquireBuildLock(root);
const report = { world, mine: MINE, target: TARGET, runs: [], errors: [] };
let server, browser, page;

const T = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
const wait = (fn, timeout = 15000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args);
const frames = n => page.evaluate(n => new Promise(done => {
  const target = window.__opencity.getFrameCount() + n;
  (function poll() { window.__opencity.getFrameCount() >= target ? done() : requestAnimationFrame(poll); })();
}), n);
const car = id => page.evaluate(id => window.__opencityTest.car(id), id);
const programs = () => page.evaluate(() => window.__opencity.water?.programs?.() ?? null).catch(() => null);
const yawOf = ([x, y, z, w]) => Math.atan2(2 * (w * y + x * z), 1 - 2 * (y * y + x * x));
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const speedOf = state => Math.hypot(state.linear[0], state.linear[2]);
// The kit bakes grime/AO and uploads wear a slice a frame; a still waits for that queue to drain (the `off` side has none).
const settled = (timeout = 20000) => wait(() => !window.__opencityTest.vehicleMaterials?.()?.busy, timeout).then(() => true, () => false);

const held = new Set();
async function hold(code, on) {
  if (on === held.has(code)) return;
  if (on) { held.add(code); await page.keyboard.down(code); } else { held.delete(code); await page.keyboard.up(code); }
}
async function releaseAll() { for (const code of [...held]) await hold(code, false); }
async function tap(code) { await page.keyboard.down(code); await sleep(90); await page.keyboard.up(code); }

// The HUD is hidden for the shot only (the review judges the cars; both sides lose the same overlay).
async function shot(run, name) {
  const file = `${run.tier.toLowerCase()}-${run.side}-h${String(run.hour).padStart(2, '0')}-${name}.jpg`;
  await page.evaluate(() => document.body.classList.add('m1e-shot'));
  try {
    await writeFile(resolve(out, file), await page.screenshot({ type: 'jpeg', quality: 88 }));
  } finally {
    await page.evaluate(() => document.body.classList.remove('m1e-shot'));
  }
  run.shots.push(file);
}

async function boot(tier, side, hour) {
  const params = new URLSearchParams({ test: '1', debug: '1', seed: '1704', quality: tier, hour: String(hour), weather: 'clear' });
  if (world !== 'legacy') params.set('world', world);
  if (side === 'off') params.set('carMaterials', 'off');
  page = await freshPage(browser, page);
  page.on('pageerror', error => report.errors.push(`${tier}/${side} pageerror ${error.stack || error.message}`));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(`${tier}/${side} console ${message.text()}`); });
  await page.goto(new URL('?' + params, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 2 && window.__opencityTest, { timeout: 90_000 });
  await page.evaluate(() => window.__opencity.waitForActivation?.());
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  // Let the warm-up settle (physics catches up at most 6 steps a frame, so a slow start runs the game slow).
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000) {
    const a = await page.evaluate(() => window.__opencity.getFrameCount());
    await sleep(1000);
    if (await page.evaluate(() => window.__opencity.getFrameCount()) - a >= 24) break;
  }
  await page.evaluate(() => {
    const main = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
    main?.setAttribute('data-m1e-main', '');
    const style = document.createElement('style');
    style.textContent = 'body.m1e-shot * { visibility: hidden !important; } body.m1e-shot canvas[data-m1e-main] { visibility: visible !important; }';
    document.head.append(style);
    window.__crash = [];
    window.__opencity.on('vehicle:impact', detail => window.__crash.push({ id: detail.id, speed: detail.speed,
      other: detail.other?.userData?.vehicleId ?? detail.other?.userData?.surface ?? null }));
  });
}

// Take the car with the real F key from beside its driver door (as player-crash-smoke).
async function takeCar(id) {
  await T('approachSeat', id, 'driver');
  await page.waitForFunction(() => document.getElementById('vehicle-prompt')?.hidden === false, { polling: 80, timeout: 3000 }).catch(() => {});
  await frames(4);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!await page.evaluate(() => Boolean(document.pointerLockElement))) {
      await page.click('#capture').catch(() => {});
      await wait(() => Boolean(document.pointerLockElement)).catch(() => {});
      await frames(4);
    }
    await tap('KeyF');
    if (await page.waitForFunction(id => window.__opencityTest.player().car === id, { polling: 80, timeout: 4000 }, id).then(() => true, () => false)) break;
  }
  await wait(id => window.__opencityTest.player().car === id, 15000, id);
  await wait(() => { const { transfer } = window.__opencityTest.player(); return !transfer || transfer.kind === 'seated'; }, 15000);
}

// Eye-height views of a car in its own frame (x right, y up, z forward).
async function eyeView(run, name, id, eye, at, hide) {
  if (hide) await T('setHidden', hide, true);
  try {
    await T('followCar', id, eye, at);
    await frames(8);
    await shot(run, name);
  } finally {
    await T('clearLookAt');
    if (hide) await T('setHidden', hide, false);
  }
}

async function orbit(dx) {
  for (let i = 0; i < 12; i++) await page.evaluate(dx => document.dispatchEvent(new MouseEvent('mousemove', { movementX: dx / 12, movementY: 0 })), dx);
  await frames(8);
}

// The still views of one hour (before the drive or after the crash).
// Cars pick their mesh level from the player, not from the test camera: parked 30 m ahead for the drive, the target was a far
// level (HIGH, MEDIUM) or an impostor (LOW, MINIMAL) in its street view, a pixel mosaic seen from 5 m. So it is set down just in
// front of the player's car for its street view (the player's car hidden), at the level a car that close is drawn at in play,
// and put back for the drive.
async function stills(run, phase, mine, target, near) {
  if (phase === 'before') {
    await eyeView(run, 'street-mine', mine, framed(MINE, [2.7, 1.6, 4.1]), framed(MINE, [0, 0.75, 0.5]));
    await T('placeCar', target, near.at, near.yaw);
    // Its near mesh loads (and the impostor dithers out) over a few frames.
    await wait(id => { const c = window.__opencityTest.car(id); return c?.lod !== 'impostor' && c?.visual?.inScene && c.visual.shown; }, 8000, target)
      .catch(() => {});
    await frames(20);
    await settled(8000);
    run.targetLod ??= {};
    run.targetLod[run.hour] = (await car(target))?.lod ?? null;
    await eyeView(run, 'street-target', target, framed(TARGET, [-2.7, 1.6, -4.1]), framed(TARGET, [0, 0.75, -0.5]), mine);
    await T('placeCar', target, near.back, near.yaw);
    await frames(10);
  } else {
    // The mesh level each car is drawn at after the crash and the paint marks it carries: a marked car keeps its full mesh
    // (the marks' atlas) out to the middle range (vehicles/parking.js visualLOD).
    run.after ??= {};
    run.after[run.hour] = {};
    for (const [role, id] of [['mine', mine], ['target', target]]) {
      run.after[run.hour][role] = { lod: (await car(id))?.lod ?? null, recorded: (await car(id))?.scratches?.length ?? 0,
        drawn: await T('scratchInfo', id).catch(() => null) };
    }
    await eyeView(run, 'crash-mine', mine, framed(MINE, [2.4, 1.6, 4.0]), framed(MINE, [0, 0.6, 1.4]), target);
    await eyeView(run, 'crash-target', target, framed(TARGET, [-2.4, 1.6, -4.0]), framed(TARGET, [0, 0.6, -1.4]), mine);
  }
}

async function session(tier, side) {
  const run = { tier, side, hour: HOURS[0], shots: [] };
  report.runs.push(run);
  await boot(tier, side, HOURS[0]);
  const { car: mine } = await T('run', 'vehicle', { modelId: MINE, road: true });
  await frames(20);
  const start = await car(mine);
  const yaw = yawOf(start.quaternion), fx = Math.sin(yaw), fz = Math.cos(yaw);
  const ahead = Number(arg('gap', '30'));
  const back = [start.position[0] + fx * ahead, start.position[1], start.position[2] + fz * ahead];
  const target = await T('spawnCar', back, { modelId: TARGET, yaw });
  const gap = (dimsOf(MINE)[2] + dimsOf(TARGET)[2]) / 2 + 1;
  const near = { at: [start.position[0] + fx * gap, start.position[1], start.position[2] + fz * gap], back, yaw };
  await frames(30);
  run.settledBefore = await settled();
  const warmPrograms = await programs();
  for (const hour of HOURS) {
    run.hour = hour;
    await page.evaluate(hour => window.__opencity.weather.setHour(hour), hour);
    await frames(20);
    await stills(run, 'before', mine, target, near);
  }
  run.hour = HOURS[0];
  await page.evaluate(hour => window.__opencity.weather.setHour(hour), HOURS[0]);
  await takeCar(mine);
  await frames(10);
  // Drive at the parked car's tail with W and A/D, aiming the nose at it; a chase shot on the way at speed.
  const goal = await car(target);
  const t0 = Date.now();
  let impact = null, peak = 0, chased = false, cleared = 0;
  await page.evaluate(() => { window.__crash.length = 0; });
  while (Date.now() - t0 < 20_000) {
    // Ambient traffic crossing the junction by the parked car hit it or blocked the run (HIGH legacy, both sides, twice in a
    // row with the fixed seed), so the drive keeps the road round the parked car clear. The stills keep their traffic.
    if (Date.now() - cleared > 400) { cleared = Date.now(); await T('clearTraffic', goal.position[0], goal.position[2], 28); }
    const state = await car(mine);
    const kmh = speedOf(state) * 3.6;
    peak = Math.max(peak, kmh);
    const error = wrap(Math.atan2(goal.position[0] - state.position[0], goal.position[2] - state.position[2]) - yawOf(state.quaternion));
    await hold('KeyA', error > 0.04);
    await hold('KeyD', error < -0.04);
    await hold('KeyW', kmh < SPEED);
    const gap = Math.hypot(goal.position[0] - state.position[0], goal.position[2] - state.position[2]);
    if (!chased && kmh > 25 && gap > 9) { chased = true; await shot(run, 'chase-drive'); }
    const hits = await page.evaluate((mine, target) => window.__crash.filter(item => item.id === mine && item.other === target), mine, target);
    if (hits.length) { impact = { kmh: Math.round(hits[0].speed * 3.6), at: (Date.now() - t0) / 1000 }; break; }
    await sleep(30);
  }
  await releaseAll();
  run.peakKmh = Math.round(peak);
  run.impact = impact;
  await sleep(2500);
  await frames(6);
  run.settledAfter = await settled();
  for (const hour of HOURS) {
    run.hour = hour;
    await page.evaluate(hour => window.__opencity.weather.setHour(hour), hour);
    await frames(20);
    await shot(run, 'chase-crash');
    await orbit(560);
    await shot(run, 'chase-orbit');
    await orbit(-560);
    await stills(run, 'after', mine, target);
  }
  run.materials = await page.evaluate(() => window.__opencityTest.vehicleMaterials?.() ?? null);
  // Programs linked after the warm-up (the night switch, the crash marks, broken glass): the kit's switches are uniforms, so
  // the lane side should link no more than the off side.
  const endPrograms = await programs();
  if (warmPrograms && endPrograms) {
    const seen = new Set(warmPrograms);
    run.programs = { warm: warmPrograms.length, end: endPrograms.length, linkedInPlay: endPrograms.filter(name => !seen.has(name)) };
  }
  run.dent = { mine: await T('dentField', mine).catch(() => null), target: await T('dentField', target).catch(() => null) };
  assert.ok(impact, `${tier}/${side}: the car never reached the parked ${TARGET} (peak ${run.peakKmh} km/h)`);
  run.passed = true;
  console.log(`PASS ${world} ${tier} ${side}: impact ${impact.kmh} km/h, ${run.shots.length} shots`);
}

try {
  assert.ok(chrome, 'Set CHROME_PATH to Chrome or Edge');
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: build },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_SMOKE_PORT ?? 5497), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs(), defaultViewport: { width: 1280, height: 720, deviceScaleFactor: 1 } });
  // A throwaway first boot: the first page of a fresh browser drew a hazier frame (the first run of every legacy job read ~15
  // levels brighter on sky, road and car alike), which would land on one side of the A/B.
  if (!process.argv.includes('--no-warm')) {
    await boot(TIERS[0], SIDES[0], HOURS[0]).catch(error => report.errors.push(`warm-up: ${error.message}`));
    await frames(60).catch(() => {});
  }
  for (const tier of TIERS) {
    for (const side of SIDES) {
      // One retry: the drive steers by feel, and a traffic car can cut in between the two cars on the denser tiers.
      for (let attempt = 1; attempt <= RETRIES + 1; attempt++) {
        try { await session(tier, side); break; } catch (error) {
          report.errors.push(`${tier}/${side} attempt ${attempt}: ${error.message}`);
          console.log(`FAIL ${world} ${tier} ${side} (attempt ${attempt}): ${error.message}`);
          const failed = report.runs.at(-1);
          if (failed && failed.tier === tier && failed.side === side) failed.attempt = attempt;
        }
      }
    }
  }
  report.passed = TIERS.every(tier => SIDES.every(side => report.runs.some(run => run.tier === tier && run.side === side && run.passed)));
} catch (error) {
  report.error = error.stack || error.message;
  console.log('FAIL', error.message);
} finally {
  await writeFile(resolve(out, `report-${TIERS.join('-').toLowerCase()}.json`), JSON.stringify(report, null, 2)).catch(() => {});
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  await release?.();
  console.log(report.passed ? 'M1E SHOTS PASS' : 'M1E SHOTS FAIL');
  process.exitCode = report.passed || SOFT ? 0 : 1;
}
