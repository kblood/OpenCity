import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { generateCity } from '../src/game/city/generate.js';
import { acquireBuildLock } from './build-lock.mjs';
import { freshPage } from './smoke-page.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';

const root = process.cwd();
const out = resolve(root, process.env.OPENCITY_B7_RESULTS ?? 'test-results/b7-police');
const build = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const bench = process.argv.includes('--bench');
const tiers = (process.argv.find(arg => arg.startsWith('--tiers='))?.split('=')[1] ??
  (bench ? 'HIGH,MEDIUM' : 'HIGH,MEDIUM,LOW,MINIMAL')).split(',');
const filter = process.argv.find(arg => arg.startsWith('--cases='))?.split('=')[1]?.split(',');
const useCase = name => !filter || filter.includes(String(name));
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(chrome && process.env.OPENCITY_SMOKE_GPU === '1', 'Run with Chrome and OPENCITY_SMOKE_GPU=1');
const city = generateCity({ seed: 1704, expanded: true });
const highway = [city.highway.edge - 2.15, city.highway.height + .025, -175];
const report = { mode: bench ? 'uncapped bench' : 'real-key smoke', seed: 1704, tiers: {}, errors: [], failures: [] };
await mkdir(out, { recursive: true });
let server, browser, page;

const wait = (fn, timeout = 12000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args);
const fixture = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
const wanted = (stars, origin) => page.evaluate((stars, origin) => window.__opencityTest.moneyFixture.wanted(stars, origin), stars, origin);
const drive = () => page.evaluate(() => window.__opencity.getDriveState().car);
const read = () => fixture('wanted');
const yawOf = ([x, y, z, w]) => Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));
const kmh = speed => Math.abs(speed) * 3.6;
const travel = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
async function shot(name) {
  await page.screenshot({ path: resolve(out, `${name}.png`) });
  return `${name}.png`;
}
async function key(keyName, check, timeout, ...args) {
  await page.keyboard.down(keyName);
  try { await wait(check, timeout, ...args); }
  finally { await page.keyboard.up(keyName); }
}
async function sit(id, stageAtDoor = true) {
  if (stageAtDoor) await fixture('approachSeat', id, 'driver');
  await wait(() => !document.getElementById('vehicle-prompt').hidden);
  await page.keyboard.press('f');
  await wait(id => {
    const player = window.__opencityTest.player();
    return player.car === id && (!player.transfer || player.transfer.kind === 'seated');
  }, 14000, id);
}
async function walkTo(point) {
  let held = new Set();
  const deadline = performance.now() + 14000;
  try {
    while (performance.now() < deadline) {
      const { position, cameraYaw } = await fixture('player');
      const dx = point[0] - position[0], dz = point[2] - position[2];
      if (Math.hypot(dx, dz) < .75) return;
      const forward = dx * Math.sin(cameraYaw) + dz * Math.cos(cameraYaw);
      const right = -dx * Math.cos(cameraYaw) + dz * Math.sin(cameraYaw);
      const next = new Set();
      if (Math.abs(forward) > .28) next.add(forward > 0 ? 'w' : 's');
      if (Math.abs(right) > .28) next.add(right > 0 ? 'd' : 'a');
      for (const key of held) if (!next.has(key)) await page.keyboard.up(key);
      for (const key of next) if (!held.has(key)) await page.keyboard.down(key);
      held = next;
      await delay(55);
    }
    throw new Error('Did not reach replacement driver door');
  } finally { for (const key of held) await page.keyboard.up(key); }
}
async function stage(position, yaw = 0, paint = '#2d4664', modelId = 'mote_hatch') {
  await fixture('run', 'vehicle', { modelId });
  const car = await fixture('spawnCar', position, { yaw, paint, modelId });
  await sit(car);
  return car;
}
const watchFor = tier => tab => {
  tab.on('pageerror', error => report.errors.push({ tier, message: error.message }));
  tab.on('console', message => { if (message.type() === 'error') report.errors.push({ tier, message: message.text() }); });
};

// Every start gets a page of its own; a second load in one tab keeps the first alive (docs/GPU_FARM.md, C16 pattern).
async function start(tier, { ambient = true, hour = 21 } = {}) {
  page = await freshPage(browser, page, { setup: watchFor(tier) });
  const query = new URLSearchParams({ test: '1', debug: '1', physics: 'jolt', quality: tier, seed: '1704', hour: '15',
    daySeconds: '1e10', ambient: ambient ? 'on' : 'off', ...(bench ? { perf: '1' } : {}) });
  await page.goto(new URL('?' + query, server.resolvedUrls.local[0]).href);
  await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, 90000);
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await page.evaluate(() => Promise.race([window.__opencity.waitForActivation(), new Promise(done => setTimeout(done, 4000))]));
  if (hour !== 15) await fixture('setEnvironment', { hour, weather: 'clear' });
  const device = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return { renderer: gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
      physics: document.getElementById('physics-backend').value, tier: document.getElementById('quality').textContent };
  });
  assert.doesNotMatch(device.renderer, /swiftshader|basic render|llvmpipe/i);
  assert.equal(device.physics, 'jolt');
  assert.equal(device.tier.toUpperCase(), tier);
  report.device = device;
  await page.evaluate(() => {
    window.__b7 = { impacts: [], dispatch: [], reports: [] };
    window.__opencity.on('vehicle:impact', detail => window.__b7.impacts.push({ id: detail.id,
      other: detail.other?.userData?.vehicleId, speed: detail.speed, surface: detail.other?.userData?.surface }));
    window.__opencity.on('police:dispatched', event => window.__b7.dispatch.push(event));
    window.__opencity.on('wanted:reported', event => window.__b7.reports.push(event));
  });
  await wait(() => window.__opencity.combat.audioStats().ready, 12000);
}

async function patrol(tier, stars) {
  const car = await stage(highway);
  const start = (await drive()).position;
  const audioFrom = await page.evaluate(() => window.__opencity.combat.audioStats().audioTime);
  const state = await wanted(stars);
  assert.equal(state.description.color, 'blue');
  assert.equal(state.description.modelId, 'mote_hatch');
  await key('w', (car, z) => window.__opencityTest.car(car).position[2] > z + 12 &&
    window.__opencityTest.wanted().units > 0, 18000, car, start[2]);
  const end = await drive();
  const status = await read();
  assert.equal(status.stars, stars);
  assert.equal(status.roadblocks, 0);
  assert.ok(!status.strip && !status.air);
  assert.match(await page.$eval('#wanted-description', element => element.textContent), /blue Mote Hatch/);
  await wait(at => window.__opencity.combat.audioStats().events.some(event => event.time >= at && event.key === 'scanner_mote_hatch'),
    10000, audioFrom);
  const audio = await page.evaluate(at => window.__opencity.combat.audioStats().events
    .filter(event => event.time >= at && event.bus === 'voice').map(event => event.key), audioFrom);
  for (const word of ['suspect', 'blue', 'mote_hatch']) assert.ok(audio.includes('scanner_' + word), JSON.stringify(audio));
  return { stars, metres: travel(start, end.position), kmh: kmh(end.speed), units: status.units, audio,
    shot: await shot(`${tier}-${stars}-patrol`) };
}

async function spike(tier) {
  const car = await stage(highway);
  await page.keyboard.down('w');
  try {
    await wait(id => window.__opencityTest.car(id).speed > 4, 12000, car);
    await wanted(3);
    await wait(() => Boolean(window.__opencityTest.wanted().strip), 12000);
    const placed = (await read()).strip;
    const before = await drive();
    const approach = await shot(`${tier}-3-strip-approach`);
    await wait(() => window.__opencityTest.wanted().strip?.hits.length >= 2, 12000);
    await page.keyboard.up('w');
    const hit = await drive();
    await delay(800);
    const pull = await drive();
    const capture = await shot(`${tier}-3-tyre-burst`);
    const status = await read();
    const damaged = Object.entries(pull.tires).filter(([, tyre]) => tyre.pressure === 0).map(([name]) => name);
    assert.ok(damaged.length && damaged.length < 4, JSON.stringify(pull.tires));
    assert.ok(pull.id === car && status.stars === 3 && status.strip.hits.every(name => damaged.includes(name)));
    const yawChange = Math.abs(yawOf(pull.quaternion) - yawOf(before.quaternion));
    const lateral = pull.position[0] - before.position[0];
    assert.ok(yawChange > .006 || Math.abs(lateral) > .12, `No pull: ${yawChange} rad, ${lateral} m`);
    const clean = await stage(highway);
    await key('w', (id, speed) => window.__opencityTest.car(id).speed >= speed, 12000, clean, hit.speed);
    const controlStart = await drive();
    await delay(800);
    const controlEnd = await drive();
    const burstLoss = kmh(hit.speed) - kmh(pull.speed);
    const cleanLoss = kmh(controlStart.speed) - kmh(controlEnd.speed);
    assert.ok(burstLoss > cleanLoss, `Burst lost ${burstLoss.toFixed(2)} km/h, clean lost ${cleanLoss.toFixed(2)} km/h`);
    return { stripAt: placed.position, damaged, beforeKmh: kmh(before.speed), atHitKmh: kmh(hit.speed),
      afterKmh: kmh(pull.speed), burstLoss, cleanLoss, yawChange, lateralM: lateral, shots: [approach, capture] };
  } finally { await page.keyboard.up('w'); }
}

async function roadblock(tier) {
  const car = await stage(highway);
  await wanted(4);
  await page.keyboard.down('w');
  try {
    await wait(() => window.__opencityTest.wanted().roadblockCars.some(car => car.modelId === 'tolvan_box') &&
      window.__b7.dispatch.some(unit => unit.heavy), 16000);
    const formation = (await read()).roadblockCars;
    assert.equal(formation.filter(actor => actor.modelId === 'halden_suv').length, 2);
    const heavyUnit = await page.evaluate(() => window.__b7.dispatch.find(unit => unit.heavy));
    assert.equal(heavyUnit.modelId, 'tolvan_box');
    const lead = formation.find(actor => actor.modelId === 'halden_suv' && Math.abs(actor.position[0] - highway[0]) < 1);
    assert.ok(lead, JSON.stringify(formation));
    await page.keyboard.up('w');
    const strip = (await read()).strip;
    const startZ = Math.max(lead.position[2] - 22, (strip?.position[2] ?? -Infinity) + 3);
    await fixture('placeCar', car, [lead.position[0], lead.position[1] + .025, startZ], 0);
    await page.keyboard.down('w');
    await wait(z => window.__opencity.getDriveState().car.position[2] > z - 22, 16000, lead.position[2]);
    const approach = await shot(`${tier}-4-roadblock-approach`);
    await wait((car, ids) => window.__b7.impacts.some(hit => hit.id === car && ids.includes(hit.other)),
      12000, car, formation.map(actor => actor.id));
    const impact = await page.evaluate(() => window.__b7.impacts.filter(hit => hit.surface === 'police-car').at(-1));
    return { formation, heavyUnit, impact, shots: [approach, await shot(`${tier}-4-roadblock-hit`)] };
  } finally { await page.keyboard.up('w'); }
}

async function helicopter(tier) {
  const car = await stage(highway);
  await wanted(5);
  await key('w', car => window.__opencityTest.car(car).speed > 5 && Boolean(window.__opencityTest.wanted().air), 12000, car);
  const air = (await read()).air;
  assert.equal(air.shadow, tier === 'HIGH');
  assert.equal(air.blocked, false);
  await page.mouse.move(640, 225, { steps: 4 });
  await wait(() => {
    const { THREE, camera } = window.__opencity;
    const air = window.__opencityTest.wanted().air;
    const projected = new THREE.Vector3(...air.position).project(camera);
    return Math.abs(projected.x) < .92 && Math.abs(projected.y) < .91 && projected.z < 1;
  }, 3500);
  const capture = await shot(`${tier}-5-spotlight`);
  const under = await stage([-2.8, .025, city.highway.edge], 0);
  await wanted(5);
  await wait(() => window.__opencityTest.wanted().air?.blocked, 12000);
  const covered = (await read()).air;
  const bridge = await shot(`${tier}-5-under-bridge`);
  await key('w', id => window.__opencityTest.car(id).position[2] > 305, 10000, under);
  return { ...air, coverBlocked: covered.blocked, shots: [capture, bridge] };
}

async function witness(tier) {
  const { car } = await fixture('run', 'carjack', { variant: 'full', modelId: 'vireo_coupe' });
  await sit(car);
  await wait(id => window.__b7.reports.some(event => event.type === 'carjack' && event.description?.id === id), 16000, car);
  const result = await page.evaluate(() => window.__b7.reports.find(event => event.type === 'carjack'));
  assert.equal(result.description.modelId, 'vireo_coupe');
  assert.ok(!result.witness.startsWith('scenario-'));
  return { ...result, shot: await shot(`${tier}-witness-carjack`) };
}

async function swap(tier) {
  const old = await stage(highway);
  const replacement = await fixture('spawnCar', [highway[0], highway[1], highway[2] + 8],
    { yaw: 0, modelId: 'vireo_coupe', paint: '#a1493d' });
  await wanted(1);
  const start = performance.now();
  await page.keyboard.press('f');
  await wait(() => window.__opencityTest.player().car === null && !window.__opencityTest.player().transfer, 14000);
  const door = await fixture('seat', replacement, 'driver');
  const { position: exit } = await fixture('player');
  const middle = highway[2] + 4;
  const clearX = door.entry[0] + Math.sign(door.entry[0] - highway[0]) * .18;
  await walkTo([exit[0], exit[1], middle]);
  await walkTo([clearX, exit[1], middle]);
  await walkTo([clearX, door.entry[1], door.entry[2]]);
  await sit(replacement, false);
  const changed = await read();
  assert.ok(changed.changedDescription && changed.stars === 1 && changed.description.id === old, JSON.stringify(changed));
  const capture = await shot(`${tier}-swap-new-description`);
  await key('w', () => window.__opencityTest.wanted().stars === 0, 20000);
  return { previous: old, replacement, elapsedMs: performance.now() - start, radius: changed.searchRadius,
    shots: [capture, await shot(`${tier}-swap-escaped`)] };
}

async function respray(tier) {
  const car = await stage(city.repairLot, Math.PI);
  await wait(() => document.querySelector('.wallet-prompt').textContent.includes('Repair / Respray'));
  await page.keyboard.press('j');
  await page.waitForSelector('.shop-dialog[open] [data-command="#81475e"]');
  // Start with a last sighting on the approach and no officer looking into the bay.
  await wanted(1, { x: city.repairLot[0], y: city.repairLot[1], z: city.repairLot[2] + 6 });
  await page.click('.shop-dialog[open] [data-command="#81475e"]');
  await wait(() => document.querySelector('.shop-feedback')?.textContent.includes('$120'));
  await page.click('.shop-dialog[open] > button:last-child');
  await wait(() => Boolean(document.pointerLockElement));
  await wait(() => window.__opencityTest.wanted().changedDescription);
  const changed = await read();
  const capture = await shot(`${tier}-respray-new-description`);
  await key('w', () => window.__opencityTest.wanted().stars === 0, 22000);
  const result = await drive();
  assert.equal(result.id, car);
  return { car, lastSeen: changed.lastSeen, travelled: travel(city.repairLot, result.position),
    shots: [capture, await shot(`${tier}-respray-escaped`)] };
}

function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const percentile = p => sorted[Math.ceil(sorted.length * p) - 1];
  return { n: sorted.length, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), max: sorted.at(-1) };
}
async function benchmark(stars) {
  await stage([-2.8, .025, -107]);
  await wanted(stars);
  if (stars) await wait(() => window.__opencityTest.wanted().units > 0, 16000);
  if (stars === 5) await wait(() => Boolean(window.__opencityTest.wanted().air));
  await delay(1200);
  const before = (await drive()).position;
  await page.evaluate(() => window.__opencityPerf.beginCapture());
  await page.keyboard.down('w');
  const capture = await page.evaluate(async () => {
    const heat = [];
    for (let i = 0; i < 16; i++) {
      heat.push(window.__opencityTest.wanted().stars);
      await new Promise(done => setTimeout(done, 500));
    }
    return { heat, perf: await window.__opencityPerf.finishCapture() };
  });
  await page.keyboard.up('w');
  const after = await drive();
  assert.ok(capture.heat.every(heat => heat === stars), JSON.stringify(capture.heat));
  const rows = capture.perf.samples;
  assert.ok(rows.length > 120 && travel(before, after.position) > 15);
  return { stars, elapsedMs: capture.perf.elapsedMs, metres: travel(before, after.position), fps: rows.length * 1000 / capture.perf.elapsedMs,
    frameMs: distribution(rows.map(row => row.frameMs)), gpuMs: distribution(rows.map(row => row.gpuMs)),
    policeMs: distribution(rows.map(row => row.cpuMs?.police)), draws: distribution(rows.map(row => row.renderer?.calls)),
    over33Ms: rows.filter(row => row.frameMs > 33).length, device: capture.perf.device };
}

const cases = { 1: tier => patrol(tier, 1), 2: tier => patrol(tier, 2), 3: spike, 4: roadblock, 5: helicopter, swap, respray, witness };
const casesInOrder = ['1', 'witness', '2', '5', '3', 'swap', 'respray', '4'];
for (const tier of tiers) {
  const release = await acquireBuildLock(root, { timeoutMs: 45 * 60_000 });
  let deadlineReached = false;
  const deadline = setTimeout(() => {
    deadlineReached = true;
    browser?.close().catch(() => {});
  }, 13 * 60_000);
  try {
    server = await preview({ root, build: { outDir: build }, preview: { host: '127.0.0.1',
      port: Number(process.env.OPENCITY_B7_PORT ?? 5597), strictPort: true } });
    browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 45_000,
      args: chromeArgs({ uncapped: bench, extra: ['--use-angle=d3d11'] }),
      defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 } });
    const results = report.tiers[tier] = {};
    page = undefined; // start() opens one in this tier's browser
    let activeAmbient;
    const runs = bench ? [0, 4, 5].map(stars => [stars, () => benchmark(stars)]) : casesInOrder.map(name => [name, cases[name]]);
    for (const [name, run] of runs) {
      assert.ok(!deadlineReached, 'B7 reached its build-lock deadline');
      if (!useCase(name)) continue;
      try {
        const ambient = bench || !['2', '3', '4', '5', 'swap', 'respray'].includes(String(name));
        const hour = name === '5' ? 21 : 15;
        if (bench || ambient !== activeAmbient) await start(tier, { ambient, hour });
        else await fixture('setEnvironment', { hour, weather: 'clear' });
        activeAmbient = ambient;
        await page.evaluate(() => { window.__b7 = { impacts: [], dispatch: [], reports: [] }; });
        results[name] = await run(tier);
        console.log('PASS', tier, name, JSON.stringify(results[name]));
      } catch (error) {
        activeAmbient = undefined;
        const diagnostics = await read().catch(() => null);
        report.failures.push({ tier, name, error: error.message, diagnostics,
          screenshot: await shot(`${tier}-${name}-failure`).catch(() => null) });
        console.error('FAIL', tier, name, error.stack, JSON.stringify(diagnostics));
      } finally {
        await writeFile(resolve(out, bench ? 'bench.json' : 'report.json'), JSON.stringify(report, null, 2) + '\n');
      }
    }
    await page?.close(); // no page when no case ran in this tier (a --cases list that skips them all)
  } finally {
    clearTimeout(deadline);
    try { await browser?.close(); } finally { try { await server?.close(); } finally { release(); } }
    server = browser = null;
  }
}
if (report.failures.length || report.errors.length) process.exitCode = 1;
