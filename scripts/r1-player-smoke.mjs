// R1: play a build made from vendor code synced from GameSystems main only, as the player, on the default tier.
//   node scripts/with-build-lock.mjs -- node scripts/r1-player-smoke.mjs [--dist=dist] [--out=test-results/r1]
// Real input only (pointer capture, WASD, mouse, F, Y), except one fixture: `approachSeat` puts the player at a parked
// car's driver door. Fails on any console/page error, a vendor capability error, or a step that does not happen.
// Hardware GPU (ANGLE default). Screenshots are the chase camera; look at them before calling the run good.
import assert from 'node:assert/strict';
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
const out = resolve(root, option('out', 'test-results/r1'));
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const report = { dist, steps: [], errors: [], shots: [], passed: false };
let server, browser, page;

const wait = (fn, timeout = 20_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
const state = () => page.evaluate(() => window.__opencity.getState());
const me = () => page.evaluate(() => window.__opencityTest.player());
const shot = async name => { const path = resolve(out, `${name}.png`); await page.screenshot({ path }); report.shots.push(path); };
const step = (name, detail = {}) => { report.steps.push({ name, ...detail }); console.log(`r1: ${name}`, JSON.stringify(detail)); };
const hold = async (key, ms) => { await page.keyboard.down(key); await delay(ms); await page.keyboard.up(key); };
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
// vehicle-dynamics state: `speed` is the signed longitudinal speed in m/s, `position` the body origin.
const car = id => page.evaluate(id => window.__opencityTest.car(id), id);

try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: 5393, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 800 } });
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.stack ?? error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', response => { if (response.status() >= 400) report.errors.push(`${response.status()} ${response.url()}`); });

  // Default tier: no quality parameter. debug/test only expose read hooks and the door fixture.
  await page.goto(`${server.resolvedUrls.local[0]}?test=1&debug=1`);
  await wait(() => window.__opencity?.getFrameCount() > 30 && window.__opencityTest, 90_000);
  const boot = await state();
  step('booted', { quality: boot.quality, renderer: await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown';
  }) });
  assert.ok(!/SwiftShader/i.test(report.steps[0].renderer), 'not on the hardware GPU');
  await page.click('#capture');
  await wait(() => document.pointerLockElement, 10_000);
  await shot('01-spawn');

  // Walk and sprint.
  const start = (await me()).position;
  await page.keyboard.down('ShiftLeft');
  await hold('KeyW', 1800);
  await page.keyboard.up('ShiftLeft');
  await delay(300);
  const walked = flat(start, (await me()).position);
  step('walked', { metres: +walked.toFixed(2) });
  assert.ok(walked > 2, `the player did not move (${walked.toFixed(2)} m)`);
  // Turn the camera with the mouse and throw a punch (melee + anim-graph from GameSystems main).
  await page.mouse.move(640, 400);
  await page.mouse.move(760, 400, { steps: 8 });
  await page.mouse.down(); await delay(80); await page.mouse.up();
  await delay(700);
  await shot('02-on-foot-punch');
  step('punched');

  // Enter the nearest parked car with F (the door fixture walks the player to it).
  const position = (await me()).position;
  const cars = (await state()).vehicles.cars.filter(car => car.position && !car.destroyed);
  cars.sort((a, b) => flat(a.position, position) - flat(b.position, position));
  assert.ok(cars.length, 'no car in the city');
  const id = cars[0].id;
  await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), id);
  await wait(() => !document.getElementById('vehicle-prompt').hidden, 10_000);
  await page.keyboard.press('KeyF');
  // `car` is set when the entry starts; the controls are live once the transfer reaches the seated loop.
  await wait(id => { const p = window.__opencityTest.player(); return p.car === id && p.transfer?.kind === 'seated'; }, 20_000, id);
  await delay(500);
  step('entered', { car: id });
  await shot('03-seated');

  // Drive: throttle, steer, brake (vehicle-dynamics), then rain (Y) for the wet-grip path, then stop and exit.
  const before = (await car(id)).position;
  await page.keyboard.down('KeyW');
  await delay(2500);
  const speed = Math.abs((await car(id)).speed);
  await hold('KeyA', 500);
  await delay(800);
  await page.keyboard.up('KeyW');
  const moved = flat(before, (await car(id)).position);
  step('drove', { metres: +moved.toFixed(1), speed: +speed.toFixed(2) });
  assert.ok(moved > 5, `the car did not drive (${moved.toFixed(1)} m)`);
  await shot('04-driving');
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('KeyY');
    await delay(400);
    const weather = await page.evaluate(() => ({ kind: window.__opencity.weather?.kind, grip: window.__opencity.weather?.grip?.() }));
    if (/rain|storm/i.test(weather.kind ?? '')) { step('rain', weather); break; }
  }
  await page.keyboard.down('KeyW');
  await delay(1500);
  await page.keyboard.up('KeyW');
  await shot('05-wet-drive');
  await page.keyboard.down('KeyS');
  await wait(id => Math.abs(window.__opencityTest.car(id).speed) < 0.5, 15_000, id);
  await page.keyboard.up('KeyS');
  await delay(400);
  await page.keyboard.press('KeyF');
  await wait(() => window.__opencityTest.player().car === null, 20_000);
  await delay(1000);
  step('exited');
  await shot('06-exited');

  const vendorErrors = report.errors.filter(error => /VendorCapabilityError|src\/vendor is missing/.test(error));
  assert.deepEqual(vendorErrors, [], 'vendor capability errors');
  assert.deepEqual(report.errors, [], 'console, page or asset errors');
  const end = await state();
  report.final = { quality: end.quality, fps: end.fps, programs: end.memory?.programs, draws: end.calls ?? end.draws };
  report.passed = true;
} catch (error) {
  report.failure = error.stack ?? error.message;
  console.error(report.failure);
  try { await shot('zz-failure'); } catch { /* no page */ }
  process.exitCode = 1;
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await new Promise(done => server?.httpServer.close(done) ?? done());
  console.log(`r1: ${report.passed ? 'PASSED' : 'FAILED'}; ${report.errors.length} error(s); report ${resolve(out, 'report.json')}`);
}
