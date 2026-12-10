// R5 gate smoke for a milestone preview deploy: one page load at MEDIUM, played with real keys and mouse.
//   node scripts/gpu-run.mjs -- node scripts/milestone-gate-smoke.mjs --expect-milestone=0.2 --expect-sha=3f3d43c
//
// Steps: boot (hardware GPU, no console or page errors), read the build label, walk, enter the nearest parked car and drive
// it, get out, fire the pistol, open the pause menu and read its build footer. The one fixture is `approachSeat`, which puts
// the player at the parked car's door, as r1-player-smoke does. One page for the whole run, so no freshPage is needed.
// Writes <out>/report.json and the screenshots; look at them. Exit code 0 only when every step passed.
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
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
const out = resolve(root, option('out', 'test-results/milestones/gate'));
const tier = option('tier', 'medium');
const port = Number(option('port', '5412'));
const expectMilestone = option('expect-milestone');
const expectSha = option('expect-sha');
// --model=<id>: enter the nearest car of that model (for example the default car, mote_hatch) instead of the nearest of any.
const wantModel = option('model');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const report = { schema: 1, dist, tier, steps: [], errors: [], shots: [], passed: false };
let server, browser, page;

const wait = (fn, timeout = 20_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
const state = () => page.evaluate(() => window.__opencity.getState());
const me = () => page.evaluate(() => window.__opencityTest.player());
const car = id => page.evaluate(id => window.__opencityTest.car(id), id);
const shot = async name => { const path = resolve(out, `${name}.png`); await page.screenshot({ path }); report.shots.push(path); };
const step = (name, detail = {}) => { report.steps.push({ name, ...detail }); console.log(`gate: ${name}`, JSON.stringify(detail)); };
const hold = async (key, ms) => { await page.keyboard.down(key); await delay(ms); await page.keyboard.up(key); };
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
// The HUD ammo readout is "14 / 30 · semi": rounds left in the magazine first.
const rounds = () => page.$eval('#ammo', el => parseInt(el.textContent, 10));

try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 800 } });
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.stack ?? error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', response => { if (response.status() >= 400) report.errors.push(`${response.status()} ${response.url()}`); });

  await page.goto(`${server.resolvedUrls.local[0]}?test=1&debug=1&quality=${tier}`);
  await wait(() => window.__opencity?.getFrameCount() > 30 && window.__opencityTest && !document.querySelector('#capture').disabled, 120_000);
  const renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  const boot = await state();
  step('booted', { quality: boot.quality, renderer });
  assert.ok(!/SwiftShader/i.test(renderer), 'not on the hardware GPU');
  assert.equal(String(boot.quality).toUpperCase(), tier.toUpperCase(), 'the game did not start at the requested tier');

  const label = await page.$eval('#build-label', el => el.textContent).catch(() => null);
  step('label', { label });
  assert.ok(label, 'the build label is missing');
  if (expectMilestone) assert.ok(label.startsWith(`${expectMilestone} `), `label "${label}" is not milestone ${expectMilestone}`);
  if (expectSha) assert.ok(label.includes(` ${expectSha.slice(0, 7)}`), `label "${label}" does not carry sha ${expectSha.slice(0, 7)}`);
  await page.click('#capture');
  await wait(() => document.pointerLockElement, 10_000);
  await shot('01-spawn');

  const start = (await me()).position;
  await page.keyboard.down('ShiftLeft');
  await hold('KeyW', 1800);
  await page.keyboard.up('ShiftLeft');
  await delay(300);
  const walked = flat(start, (await me()).position);
  step('walked', { metres: +walked.toFixed(2) });
  assert.ok(walked > 2, `the player did not move (${walked.toFixed(2)} m)`);
  await shot('02-walked');

  const position = (await me()).position;
  const cars = (await state()).vehicles.cars.filter(c => c.position && !c.destroyed && (!wantModel || c.modelId === wantModel));
  cars.sort((a, b) => flat(a.position, position) - flat(b.position, position));
  assert.ok(cars.length, `no ${wantModel ?? 'car'} in the city`);
  // The nearest kerb car, whatever its model (kerb cars keep the `aster-N` id series, which is a serial, not the model).
  const { id, modelId } = cars[0];
  await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), id);
  await wait(() => !document.getElementById('vehicle-prompt').hidden, 10_000);
  await page.keyboard.press('KeyF');
  await wait(id => { const p = window.__opencityTest.player(); return p.car === id && p.transfer?.kind === 'seated'; }, 20_000, id);
  await delay(500);
  step('entered', { car: id, modelId });
  await shot('03-seated');

  const before = (await car(id)).position;
  await page.keyboard.down('KeyW');
  await delay(3000);
  await page.keyboard.up('KeyW');
  const moved = flat(before, (await car(id)).position);
  step('drove', { metres: +moved.toFixed(1) });
  assert.ok(moved > 5, `the car did not drive (${moved.toFixed(1)} m)`);
  await shot('04-driving');
  await page.keyboard.down('KeyS');
  await wait(id => Math.abs(window.__opencityTest.car(id).speed) < 0.5, 15_000, id);
  await page.keyboard.up('KeyS');
  await delay(400);
  // The exit can be refused for a moment (a wall or another car at the door), so press F again a few times.
  for (let attempt = 1; attempt <= 4; attempt++) {
    await page.keyboard.press('KeyF');
    const out = await page.waitForFunction(() => window.__opencityTest.player().car === null, { timeout: 6000, polling: 100 }).then(() => true, () => false);
    if (out) break;
    assert.ok(attempt < 4, 'the player could not get out of the car');
  }
  // `car` is null as soon as the exit starts, but the avatar is still climbing out (the exit clip runs 2 to 4 s). The
  // weapon layer only draws once the avatar stands (player.js renderPose returns early while a rider clip plays), so a
  // pistol drawn and clicked inside the clip fired 0 or 1 rounds: the flaky fire step. Wait until the player stands.
  const climbing = Date.now();
  await wait(() => { const p = window.__opencityTest.player(); return p.car === null && !p.transfer; }, 15_000);
  const standMs = Date.now() - climbing;
  await delay(500);
  step('exited', { standMs });

  // Fire the pistol: slot 1, right mouse aims, left mouse fires. The HUD magazine count must drop.
  // The mouse goes to the click point first, so the first click is not also a 300 px look jerk.
  await page.mouse.move(640, 400);
  await page.keyboard.press('Digit1');
  const drawing = Date.now();
  // A player waits for the pistol to be in the hand (the 0.48 s draw); a press during the draw is only kept for 1 s.
  await wait(() => { const p = window.__opencity.player; return Boolean(p.weapon?.selected) && p.weaponReady; }, 10_000);
  const drawMs = Date.now() - drawing;
  const rounds0 = await rounds();
  await page.mouse.down({ button: 'right' });
  await wait(() => !document.getElementById('crosshair').hidden, 10_000);
  await delay(300);
  for (let i = 0; i < 5; i++) { await page.mouse.click(640, 400, { delay: 30 }); await delay(250); }
  await page.mouse.up({ button: 'right' });
  await delay(400);
  const fired = rounds0 - await rounds();
  step('fired', { rounds: fired, drawMs, hud: await page.$eval('#ammo', el => el.textContent) });
  assert.ok(fired >= 2, `the weapon fired ${fired} rounds (magazine ${rounds0})`);
  await shot('05-fired');

  await page.keyboard.press('Escape');
  await wait(() => document.querySelector('dialog.pause-menu')?.open, 5000);
  const footer = await page.$eval('dialog.pause-menu .build-info p', el => el.textContent).catch(() => null);
  step('pause menu', { footer });
  assert.ok(footer?.includes(label), `pause menu footer "${footer}" does not show the label`);
  await shot('06-pause-menu');

  assert.deepEqual(report.errors, [], 'console, page or asset errors');
  const end = await state();
  report.final = { quality: end.quality, fps: end.fps };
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
  console.log(`gate: ${report.passed ? 'PASSED' : 'FAILED'}; ${report.errors.length} error(s); report ${resolve(out, 'report.json')}`);
}
