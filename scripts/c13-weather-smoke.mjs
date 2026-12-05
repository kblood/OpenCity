// C13 weather smoke: boots the real game and plays it with real key events.
//   --shots   every weather kind on every quality tier from the chase camera: a screenshot each, the program count (must not grow
//             after the first frame: weather is uniforms only, A7g), the rain/snow instance counts, the grip the car feels
//   --brake   stopping distance from the same speed in clear, rain, storm and snow (the grip a player feels)
//   --all     shots then brake in one lock hold (the shared lock is contended)
//   --bench   drives a car on an uncapped Chrome (no frame limit, no vsync) and reports the frame-time distribution per tier in
//             clear against a weather kind, interleaved (the vsync-capped p95 of 16.8 ms says nothing)
// OPENCITY_SMOKE_GPU=1 node scripts/c13-weather-smoke.mjs [--shots|--brake|--bench] [--dist=dist] [--out=test-results/c13/<mode>]
//   --tiers=minimal,low,medium,high  --weathers=clear,rain,storm,fog,snow  --hour=14  --seconds=15 --pairs=2 --weather=storm
// The run holds the shared .build-lock (one browser run at a time) and serves the build in --dist (default dist/).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const mode = ['all', 'bench', 'brake', 'shots'].find(name => process.argv.includes('--' + name)) ?? 'shots';
const dist = resolve(root, arg('dist', 'dist'));
const out = resolve(root, arg('out', `test-results/c13/${mode}`));
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const tiers = arg('tiers', 'minimal,low,medium,high').split(',');
const weathers = arg('weathers', 'clear,cloudy,overcast,rain,storm,fog,snow').split(',');
const hour = Number(arg('hour', 14));
const legacy = process.argv.includes('--legacy'); // a build of the old weather: only clear / overcast / rain exist
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const report = { mode, renderer: hardware ? 'hardware' : 'swiftshader', checks: {}, errors: [], failures: [], rows: [] };
let server, browser, page, unlock = () => {};

const wait = (fn, ...args) => page.waitForFunction(fn, { polling: 60, timeout: 40_000 }, ...args)
  .catch(error => { throw new Error(`${error.message} waiting for ${String(fn).slice(0, 110)}`); });
const T = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
const frames = async count => {
  const start = await page.evaluate(() => window.__opencity.getFrameCount());
  await wait((start, count) => window.__opencity.getFrameCount() >= start + count, start, count);
};
const shot = async name => { const path = resolve(out, name + '.png'); await page.screenshot({ path }); return path; };
const held = new Set();
const hold = async (code, on) => {
  if (on === held.has(code)) return;
  if (on) { held.add(code); await page.keyboard.down(code); } else { held.delete(code); await page.keyboard.up(code); }
};

async function check(name, run) {
  try { report.checks[name] = (await run()) ?? true; console.log('PASS ' + name); }
  catch (error) { report.failures.push({ name, error: error.message }); console.error('FAIL ' + name + ': ' + error.message); }
}

async function boot(quality, query = '') {
  await page.goto(new URL(`?test=1&debug=1&seed=1704&ambient=off&quality=${quality}&hour=${hour}${query}`, server.resolvedUrls.local[0]).href);
  await wait(() => window.__opencityTest && window.__opencity.getFrameCount() > 0);
  await page.evaluate(() => window.__opencity.waitForActivation());
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
}

async function enterCar(at = [0, -26]) {
  const { cars: [car] } = await T('run', 'vehicle-crash', { cars: [{ modelId: 'aster_sedan', at }] });
  await T('approachSeat', car, 'driver');
  await wait(() => !document.getElementById('vehicle-prompt').hidden && document.getElementById('vehicle-action').textContent.trim() === 'enter');
  await page.keyboard.press('f');
  try { await wait(id => window.__opencity.getDriveState().car?.id === id, car); }
  catch (error) {
    await shot('enter-failed').catch(() => {});
    const info = await page.evaluate(() => ({ message: document.getElementById('vehicle-message')?.textContent, prompt: document.getElementById('vehicle-action')?.textContent, car: window.__opencity.getDriveState().car, locked: Boolean(document.pointerLockElement) }));
    throw new Error(error.message + ' ' + JSON.stringify(info));
  }
  return car;
}

const setWeather = async (weather, extra = {}) => {
  await T('setEnvironment', { hour, weather });
  await frames(6);
};
const probe = () => page.evaluate(() => {
  const w = window.__opencity.weather;
  const s = window.__opencity.getState();
  if (!w) return { kind: 'legacy', programs: s.memory.programs, calls: s.calls, triangles: s.triangles };
  const p = w.precipitation;
  return { kind: w.kind, grip: w.grip(), wetness: w.wetness, puddles: w.puddles, snowCover: w.snowCover, fog: w.fog,
    programs: s.memory.programs, calls: s.calls, triangles: s.triangles,
    rain: p?.counts?.rain ?? null, snow: p?.counts?.snow ?? null, splashes: p?.counts?.splashes ?? null };
});

async function shots() {
  for (const tier of tiers) {
    await boot(tier);
    await enterCar();
    await hold('KeyW', true);
    await sleep(2500);
    const baseline = await probe();
    for (const weather of weathers) {
      await setWeather(weather);
      await sleep(1600);
      const state = await probe();
      const name = `${tier}-${weather}`;
      const path = await shot(name);
      report.rows.push({ tier, weather, ...state, shot: path });
      console.log(name, JSON.stringify(state));
      await check(`${name}: no program was linked by the weather`, () => assert.ok(state.programs <= baseline.programs,
        `programs ${baseline.programs} -> ${state.programs}`));
    }
    await hold('KeyW', false);
  }
}

// Stopping distance from the same speed: accelerate on the straight, release, brake, count metres until the car is nearly still.
async function stoppingDistance(car) {
  const position = () => page.evaluate(id => window.__opencity.getState().vehicles.cars.find(item => item.id === id).position, car);
  await hold('KeyW', true);
  await sleep(4200);
  await hold('KeyW', false);
  await hold('KeyS', true);
  const start = await position();
  let last = start, still = 0, travelled = 0, steps = 0;
  const began = Date.now();
  while (Date.now() - began < 9000) {
    await sleep(100);
    const now = await position();
    const step = Math.hypot(now[0] - last[0], now[2] - last[2]);
    travelled += step;
    still = step < 0.01 ? still + 1 : 0;
    last = now;
    steps++;
    if (still >= 4) break;
  }
  await hold('KeyS', false);
  return +travelled.toFixed(2);
}

async function brake() {
  await boot('medium');
  for (const weather of ['clear', 'rain', 'storm', 'snow']) {
    const car = await enterCar([0, -26 - 140 * 0]);
    await setWeather(weather);
    // Let the surfaces settle: wetness and snow cover build over a minute or two of weather time, so settle the system.
    await page.evaluate(() => window.__opencity.weather.system.step(240));
    await frames(4);
    const grip = (await probe()).grip;
    const distance = await stoppingDistance(car);
    report.rows.push({ weather, grip, stoppingMetres: distance });
    console.log(weather, 'grip', grip.toFixed(3), 'stopping distance', distance, 'm');
    await page.keyboard.press('f');
    await sleep(900);
  }
  const clear = report.rows.find(row => row.weather === 'clear');
  await check('rain stops longer than clear and snow longer than rain', () => {
    const by = Object.fromEntries(report.rows.map(row => [row.weather, row.stoppingMetres]));
    assert.ok(by.rain > by.clear * 1.04, JSON.stringify(by));
    assert.ok(by.snow > by.rain, JSON.stringify(by));
    void clear;
  });
}

// Uncapped frame-time: the car weaves along the street for `seconds`, interleaved clear / weather runs.
async function drive(seconds) {
  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    const tick = now => { window.__frames.push(now - last); last = now; window.__frameLoop = requestAnimationFrame(tick); };
    window.__frameLoop = requestAnimationFrame(tick);
  });
  const t0 = Date.now();
  await hold('KeyW', true);
  while (Date.now() - t0 < seconds * 1000) {
    const phase = Math.floor((Date.now() - t0) / 1800) % 4;
    await hold('KeyA', phase === 1);
    await hold('KeyD', phase === 3);
    await sleep(120);
  }
  await hold('KeyA', false); await hold('KeyD', false); await hold('KeyW', false);
  return page.evaluate(() => {
    cancelAnimationFrame(window.__frameLoop);
    const sorted = window.__frames.slice(5).sort((a, b) => a - b);
    const at = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    return { frames: sorted.length, mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
      p50: at(.5), p95: at(.95), p99: at(.99), max: sorted.at(-1), over33: sorted.filter(value => value > 33).length };
  });
}

async function bench() {
  const seconds = Number(arg('seconds', 15)), pairs = Number(arg('pairs', 2)), weather = arg('weather', 'storm');
  const mean = (list, key) => list.reduce((sum, item) => sum + item[key], 0) / list.length;
  report.bench = {};
  for (const tier of tiers) {
    const results = { clear: [], [weather]: [] };
    for (let pair = 0; pair < pairs; pair++) {
      for (const variant of pair % 2 ? [weather, 'clear'] : ['clear', weather]) {
        await boot(tier);
        await enterCar();
        await T('setEnvironment', { hour, weather: variant });
        await frames(30);
        if (!legacy) await page.evaluate(() => window.__opencity.weather.system.step(240));
        await sleep(1500);
        const stats = await drive(seconds);
        stats.state = await probe();
        results[variant].push(stats);
        console.log(tier, variant, JSON.stringify(Object.fromEntries(Object.entries(stats).filter(([, v]) => typeof v === 'number').map(([k, v]) => [k, +v.toFixed(2)]))));
      }
    }
    report.bench[tier] = Object.fromEntries(Object.entries(results).map(([variant, list]) => [variant,
      Object.fromEntries(['mean', 'p50', 'p95', 'p99', 'max', 'over33'].map(key => [key, +mean(list, key).toFixed(3)]))]));
    console.log(tier, JSON.stringify(report.bench[tier]));
  }
}

try {
  assert.ok(chrome, 'Set CHROME_PATH');
  await mkdir(out, { recursive: true });
  unlock = await acquireBuildLock(root, { timeoutMs: 120 * 60_000 });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_C13_PORT ?? 5533), strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 180_000,
    args: hardware ? ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', ...(mode === 'bench' ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : [])]
      : ['--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  report.gpu = (await browser.target().createCDPSession().then(session => session.send('SystemInfo.getInfo'))).gpu?.devices?.[0];
  if (mode === 'bench') await bench(); else if (mode === 'brake') await brake(); else if (mode === 'all') { await shots(); await brake(); } else await shots();
  // Another lane's water materials fail to link (toneMappingExposure redefinition); that is not the weather's error.
  report.foreignErrors = report.errors.filter(text => /Material Name: Water/.test(text));
  report.errors = report.errors.filter(text => !/Material Name: Water/.test(text));
  report.passed = report.failures.length === 0 && report.errors.length === 0;
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  report.failures.push({ name: 'run', error: error.stack });
  process.exitCode = 1;
  console.error(error);
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2)).catch(() => {});
  await browser?.close().catch(() => {});
  if (server) { server.httpServer.closeAllConnections?.(); await new Promise(done => server.httpServer.close(done)); }
  unlock();
  console.log(report.passed ? `C13 weather ${mode} passed` : `C13 weather ${mode} FAILED: ` + JSON.stringify(report.failures.map(item => item.name)) + ' errors ' + report.errors.length);
}
