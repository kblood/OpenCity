import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { freshPage } from './lib/fresh-page.mjs';
import { capTiers } from './lib/tier-cap.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD } from './lib/world.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(root, 'test-results/c3-emergency');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
// Case names only: `--world=real` (scripts/lib/world.mjs) is a flag, not a case, and once made every case skip (a fake pass).
const cases = new Set(process.argv.slice(2).filter(arg => !arg.startsWith('--')));
const run = name => !cases.size || cases.has(name);
const reportFile = cases.size ? `report-${[...cases].join('-')}.json` : 'report.json';
const release = await acquireBuildLock(root);
const report = { checks: [], errors: [], failures: [], passed: false };
let server, browser, page;

try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: process.env.OPENCITY_SMOKE_BUILD ?? 'dist' },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_SMOKE_PORT ?? 5593), strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  const cdp = await browser.target().createCDPSession();
  report.gpu = (await cdp.send('SystemInfo.getInfo')).gpu;
  assert.ok(report.gpu.auxAttributes.glRenderer && !/swiftshader|llvmpipe/i.test(report.gpu.auxAttributes.glRenderer),
    'C3 player checks require a hardware graphics renderer');
  const watch = tab => {
    tab.on('pageerror', error => report.errors.push(error.message));
    tab.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
    tab.on('response', response => {
      if (response.status() >= 400) report.errors.push(`${response.status()} ${response.url()}`);
    });
    tab.setDefaultTimeout(22000);
  };
  page = await freshPage(browser, null, watch);
  let loads = 0;
  const invoke = (method, ...args) => page.evaluate(({ method, args }) => window.__opencityTest[method](...args), { method, args });
  const getJob = async () => (await invoke('activities')).emergency;
  const cash = () => page.evaluate(() => window.__opencity.economy.cash);
  const shot = async aim => {
    await page.mouse.down({ button: 'right' });
    await invoke('aimAt', aim);
    await page.waitForFunction(() => window.__opencity.camera.fov === 46);
    await delay(170);
    await page.mouse.down({ button: 'left' });
    await delay(65);
    await page.mouse.up({ button: 'left' });
    await page.mouse.up({ button: 'right' });
  };
  const picture = name => page.screenshot({ path: resolve(out, name + '.png') });
  async function boot(tier, ambient = true) {
    const url = new URL('?test=1&debug=1&world=' + WORLD, server.resolvedUrls.local[0]);
    if (tier !== 'MEDIUM') url.searchParams.set('quality', tier.toLowerCase());
    if (tier !== 'MEDIUM' || !ambient) url.searchParams.set('activationWarmup', 'off');
    if (!ambient) url.searchParams.set('ambient', 'off');
    if (loads++) page = await freshPage(browser, page, watch); // one document per tab (docs/GPU_FARM.md, Mint)
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__opencityTest?.emergency && window.__opencity?.getFrameCount() > 2, { timeout: 45000 });
    assert.equal(await page.evaluate(() => window.__opencity.getState().quality), tier);
    await page.click('#capture');
    await page.waitForFunction(() => Boolean(document.pointerLockElement));
  }
  async function photographResponse(id, label) {
    await page.waitForFunction(id => window.__opencityTest.emergency().calls.some(call => call.id === id && call.phase === 'working'),
      { timeout: 35000 }, id);
    const { position: at } = (await invoke('emergency')).calls.find(call => call.id === id);
    await picture(label + '-player');
    await invoke('lookAt', [1.2, 3.4, at.z - 9], [at.x, 1, at.z + 2]);
    await delay(70);
    await picture(label + '-street');
    await invoke('lookAt', [-4.6, 4.2, at.z + 8], [at.x, 1, at.z]);
    await delay(70);
    await picture(label + '-opposite');
    await invoke('clearLookAt');
  }
  async function response(tier, kind) {
    await boot(tier);
    const ambulance = kind === 'ambulance';
    const fixture = await invoke('run', ambulance ? 'emergency-patient' : 'emergency-fire');
    const id = fixture.person ?? fixture.car;
    await delay(450);
    await page.keyboard.press('1');
    for (let i = 0; i < 5; i++) {
      await shot(fixture.aim);
      if ((await invoke('emergency')).calls.some(call => call.id === id)) break;
      await delay(220);
    }
    const snapshot = await invoke('emergency');
    assert.ok(snapshot.calls.some(call => call.id === id), JSON.stringify({ fixture, snapshot, state: await invoke(ambulance ? 'person' : 'car', id) }));
    await photographResponse(id, tier.toLowerCase() + '-' + kind);
    const result = ambulance ? 'revived' : 'extinguished';
    await page.waitForFunction(({ id, result }) => window.__opencityTest.emergency().done.some(call => call.id === id && call.result === result),
      { timeout: 27000 }, { id, result });
    const state = await invoke(ambulance ? 'person' : 'car', id);
    if (ambulance) assert.ok(state.health >= 55);
    else assert.equal(state.engineStage, 'dark');
    report.checks.push({ tier, kind, result, cap: snapshot.cap });
    console.log(tier, kind, result);
  }
  async function shift() {
    await page.keyboard.down('Shift');
    try { await page.keyboard.press('j'); }
    finally { await page.keyboard.up('Shift'); }
  }
  const position = p => [p.x, p.y, p.z];
  async function approach(point, yaw, lead = 2.2) {
    await page.keyboard.down('w');
    try {
      await page.waitForFunction(({ point, yaw, lead }) => {
        const { position: [x, , z], speed } = window.__opencity.getDriveState().car;
        const remaining = (point.x - x) * Math.sin(yaw) + (point.z - z) * Math.cos(yaw);
        return remaining <= lead + speed ** 2 / 15;
      }, {}, { point, yaw, lead });
    } finally { await page.keyboard.up('w'); }
    await page.keyboard.down('s');
    await page.keyboard.down('w');
    await page.keyboard.down('Space');
    try { await page.waitForFunction(() => Math.abs(window.__opencity.getDriveState().car.speed) < .24); }
    finally {
      await page.keyboard.up('Space');
      await page.keyboard.up('w');
      await page.keyboard.up('s');
    }
  }
  async function job(kind) {
    await boot('MEDIUM', false);
    const { sites } = await getJob();
    const openingCash = await cash();
    const { position: start, yaw } = sites[kind];
    const id = kind === 'ambulance' ? 'aster-900001' : 'aster-900002';
    await page.evaluate(({ position, yaw }) => window.__opencity.player.teleport({ position, yaw }), { position: position(start), yaw });
    await delay(350);
    await page.keyboard.press('j');
    await delay(400);
    console.log(kind, 'after J:', JSON.stringify(await page.evaluate(() => ({ hud: document.querySelector('.activity-hud')?.textContent,
      player: window.__opencityTest.player().position, frames: window.__opencity.getFrameCount() }))));
    await page.waitForFunction(id => Boolean(window.__opencityTest.car(id)), {}, id);
    await invoke('approachSeat', id, 'driver');
    await delay(300);
    await page.keyboard.press('f');
    await page.waitForFunction(id => window.__opencityTest.player().car === id, {}, id);
    await shift();
    await page.waitForFunction(() => window.__opencityTest.activities().emergency.call);
    const { call, hospital } = await getJob();
    // Align the test route in the clear lane. Pedal input covers the approach and the stop.
    await invoke('placeCar', id, [call.x, 0, call.z + 24], Math.PI);
    await delay(350);
    await approach(call, Math.PI, kind === 'fire' ? 6.6 : 1.8);
    if (kind === 'ambulance') {
      await page.waitForFunction(() => window.__opencityTest.activities().emergency.objective === 'hospital');
      await picture('paramedic-patient-on-board');
      await invoke('placeCar', id, [hospital.x, 0, hospital.z - 22], 0);
      await delay(350);
      await approach(hospital, 0);
    } else {
      await page.waitForFunction(() => window.__opencityTest.activities().emergency.spraying);
      await picture('firefighter-water');
    }
    await page.waitForFunction(() => window.__opencityTest.activities().emergency.level === 1);
    const counter = kind === 'ambulance' ? 'medicLevels' : 'fireLevels';
    assert.equal((await invoke('activities')).progress.stats[counter], 1);
    const pay = (await cash()) - openingCash;
    assert.equal(pay, kind === 'ambulance' ? 135 : 115);
    await picture(kind + '-level-paid');
    await page.waitForFunction(() => window.__opencityTest.activities().emergency.call);
    assert.notDeepEqual((await getJob()).call, call);
    await shift();
    await page.waitForFunction(() => !window.__opencityTest.activities().emergency.role);
    await page.keyboard.press('k');
    await page.keyboard.press('l');
    assert.equal((await invoke('activities')).progress.stats[counter], 1);
    await page.keyboard.press('Escape');
    await page.locator('dialog[open] [data-tab="stats"]').click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('dialog[open] dt')).some(term => /Paramedic levels/.test(term.textContent)));
    await picture(kind + '-stats');
    report.checks.push({ kind, level: 1, counter, pay, chained: true, restored: true });
    console.log(kind, 'level completed');
  }
  async function carjackReaction() {
    await boot('MEDIUM');
    const { car } = await invoke('run', 'carjack', { variant: 'fighting' });
    await page.evaluate(() => {
      window.__c3Retaliated = false;
      window.__opencity.on('combat:player-damaged', ({ cause }) => {
        if (cause === 'fight') window.__c3Retaliated = true;
      });
    });
    await delay(350);
    await page.keyboard.press('f');
    await page.waitForFunction(id => window.__opencityTest.player().car === id, {}, car);
    await page.waitForFunction(id => {
      const state = window.__opencityTest.car(id);
      return Math.hypot(...state.linear) <= .5 && Math.hypot(...state.angular) <= .6;
    }, {}, car);
    // B1: the carjack is an animated transfer and F is ignored until it ends (vehicles.toggle returns while carjack.state or
    // carEntry.transferring is set); the player counts as in the car from its start, so wait for the seat as scenario-smoke does.
    // The dragged-out driver (transfer.victim) holds the car too, and `entry` is the carjack itself.
    await page.waitForFunction(() => {
      const { car, entry, transfer } = window.__opencityTest.player();
      return Boolean(car) && !entry && (!transfer || transfer.kind === 'seated' && !transfer.victim);
    });
    await page.keyboard.press('f');
    await delay(400);
    console.log('compatibility after F:', JSON.stringify(await page.evaluate(() => {
      const { car, entry, transfer } = window.__opencityTest.player();
      return { car, entry, transfer: transfer && { kind: transfer.kind, phase: transfer.phase, victim: transfer.victim } };
    })));
    await page.waitForFunction(() => window.__c3Retaliated);
    report.checks.push({ carjack: 'driver retaliated after zero-damage ejection' });
    console.log('Fighting carjack retaliation verified');
  }
  async function check(name, play) {
    try { await play(); }
    catch (error) {
      console.error(name, error.message);
      await picture(name + '-failed').catch(() => {});
      const state = await page.evaluate(() => {
        const { __opencity: game, __opencityTest: fixtures } = window;
        return {
          player: fixtures?.player(), drive: game?.getDriveState(), job: fixtures?.activities().emergency,
          emergency: fixtures?.emergency(), wanted: fixtures?.wanted(), lastShot: game?.combat.getState().lastShot,
          units: game?.life.getState().cars.filter(car => car.role === 'ambulance' || car.role === 'fire'),
          hud: document.querySelector('.activity-hud')?.textContent,
        };
      }).catch(() => null);
      report.failures.push({ name, error: error.stack, state });
    }
  }
  for (const tier of capTiers(['MEDIUM', 'HIGH', 'LOW', 'MINIMAL'])) if (run(tier.toLowerCase())) {
    for (const kind of ['ambulance', 'fire']) await check(`${tier.toLowerCase()}-${kind}`, () => response(tier, kind));
  }
  if (run('paramedic')) await check('paramedic', () => job('ambulance'));
  if (run('firefighter')) await check('firefighter', () => job('fire'));
  if (run('compatibility')) await check('compatibility', carjackReaction);
  report.passed = !report.failures.length && !report.errors.length;
} catch (error) {
  report.failures.push({ error: error.stack });
  console.error(error);
} finally {
  try {
    await browser?.close();
    await server?.close();
    await writeFile(resolve(out, reportFile), JSON.stringify(report, null, 2) + '\n');
  } finally { release(); }
}
if (!report.passed) process.exitCode = 1;
