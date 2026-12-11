import { slotPort } from './lib/slot-port.mjs';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { freshPage } from './lib/fresh-page.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD } from './lib/world.mjs';
import { WALK_SPEED } from '../src/game/player-speeds.js';

const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const out = 'test-results/c1-missions';
// Case names only: `--world=real` (scripts/lib/world.mjs) is a flag, not a case, and once made every case skip (a fake pass).
const selectedCases = new Set(process.argv.slice(2).filter(arg => !arg.startsWith('--')));
const release = await acquireBuildLock(process.cwd());
let server, browser;
try {
  if (!process.env.OPENCITY_SMOKE_BUILD) {
    const build = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { windowsHide: true, stdio: 'inherit' });
    assert.equal(build.status, 0, 'Vite build');
  }
  await mkdir(out, { recursive: true });
  server = await preview({ build: { outDir: process.env.OPENCITY_SMOKE_BUILD ?? 'dist' },
    preview: { host: '127.0.0.1', port: slotPort(5564), strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1280, height: 800 },
  });
  const errors = [];
  const watch = tab => {
    tab.on('pageerror', error => { errors.push(error.message); console.error(error); });
    tab.setDefaultTimeout(25000);
  };
  let page = await freshPage(browser, null, watch);
  let loads = 0;
  const url = new URL('?test=1&debug=1&seed=1704&quality=MEDIUM&world=' + WORLD, server.resolvedUrls.local[0]);
  const locked = () => page.waitForFunction(() => Boolean(document.pointerLockElement));
  async function boot({ emptyStreets = false } = {}) {
    const start = new URL(url);
    if (emptyStreets) start.searchParams.set('ambient', 'off');
    if (loads++) page = await freshPage(browser, page, watch); // one document per tab (docs/GPU_FARM.md, Mint)
    const started = Date.now();
    await page.goto(start.href);
    // The first frames wait for every shader program to compile: the same 45 s boot budget as c3 (the 25 s step default is too short
    // for a cold load on the 3080 Ti farm machine).
    await page.waitForFunction(() => window.__opencity?.getFrameCount() > 2, { timeout: 45000 });
    console.log('boot', loads, Date.now() - started, 'ms');
    await page.click('#capture');
    await locked();
  }
  const action = key => page.keyboard.press(key);
  const inspect = () => page.evaluate(() => window.__opencity.missions());
  const cash = () => page.evaluate(() => window.__opencity.economy.cash);
  const objective = type => page.waitForFunction(type => window.__opencity.missions().objective === type, {}, type);
  const result = type => page.waitForSelector(`.mission-hud[data-result="${type}"]`, { visible: true });
  const snap = name => page.screenshot({ path: `${out}/${name}.png` });
  const place = (position, yaw = 0) => page.evaluate(({ position, yaw }) => window.__opencity.player.teleport({ position, yaw }), { position, yaw });
  const fixture = (method, ...args) => page.evaluate(({ method, args }) => window.__opencityTest[method](...args), { method, args });
  const missionFixture = method => page.evaluate(method => window.__opencityTest.missionFixture[method](), method);
  async function click(text) {
    await page.locator(`::-p-xpath(//dialog[contains(@class,'mission-phone')]//button[contains(.,'${text}')])`).click();
  }
  async function call(contact) {
    await action('o');
    await page.waitForSelector('.mission-phone[open]');
    await click(contact);
    await locked();
  }
  async function failure(name) {
    await missionFixture('wreck');
    await result('failed');
    await snap(name + '-failed');
    await action('j');
    await page.waitForFunction(() => window.__opencity.missions().state === 'active');
  }
  async function enter() {
    const { vehicle } = await inspect();
    await fixture('approachSeat', vehicle, 'driver');
    await action('f');
    await page.waitForFunction(id => window.__opencityTest.player().car === id, {}, vehicle);
    await page.keyboard.down('w');
    await delay(350);
    await page.keyboard.up('w');
    return vehicle;
  }
  async function driveAt(vehicle, x, z) {
    await fixture('placeCar', vehicle, [x + 2.4, .05, z - 11], 0);
    await page.keyboard.down('w');
    try {
      await page.waitForFunction(z => window.__opencity.getDriveState().car?.position[2] >= z - 7, {}, z);
    } finally { await page.keyboard.up('w'); }
    await page.keyboard.down('s');
    try {
      await page.waitForFunction(() => Math.abs(window.__opencity.getDriveState().car?.speed) < 1.25);
    } finally { await page.keyboard.up('s'); }
  }
  // B10 gave sprinting a stamina meter (business kit vitals: 14 points/s drain, 9 points/s back, no sprint at 3 or less), so a held
  // Shift sprints about 7 s and then alternates with walking; the 42 s a leg used to get assumed a sprint the whole way. A leg now gets
  // the time to walk it plus 10 s, and logs how long it took.
  async function sprintTo(key, axis, coordinate, sign) {
    const from = await page.evaluate(axis => window.__opencity.player.getPose().position[axis], axis);
    const budget = (Math.abs(coordinate - from) / WALK_SPEED + 10) * 1000;
    const started = Date.now();
    await page.keyboard.down('Shift');
    await page.keyboard.down(key);
    try {
      await page.waitForFunction(({ axis, coordinate, sign }) =>
        (window.__opencity.player.getPose().position[axis] - coordinate) * sign >= 0,
      { timeout: budget }, { axis, coordinate, sign });
    } finally {
      await page.keyboard.up(key);
      await page.keyboard.up('Shift');
      console.log('sprint', key, axis ? 'z' : 'x', coordinate, 'stopped at', await page.evaluate(() => window.__opencity.player.getPose().position.map(v => +v.toFixed(2))),
        'after', ((Date.now() - started) / 1000).toFixed(1), 's of', (budget / 1000).toFixed(1));
    }
  }
  async function pass(name, mission, count = 1) {
    await result('passed');
    const savedCount = await page.evaluate(mission => {
      const prefix = 'opencity:slots:1704:';
      const slot = localStorage.getItem(prefix + 'active');
      return JSON.parse(localStorage.getItem(prefix + slot))?.profile.completed[mission];
    }, mission);
    assert.equal(savedCount, count, 'Mission completion is autosaved');
    await snap(name + '-passed');
    console.log(name, 'passed, cash', await cash());
  }

  await boot();
  console.log('GPU', await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  }));
  for (const tier of ['MEDIUM', 'LOW', 'MINIMAL', 'HIGH']) {
    await page.waitForFunction(tier => document.querySelector('#quality').textContent === tier, {}, tier);
    await snap('city-' + tier.toLowerCase());
    await action('q');
  }

  const failures = [];
  async function attempt(name, run) {
    if (selectedCases.size && !selectedCases.has(name)) return;
    try { await run(); }
    catch (error) {
      failures.push(name);
      console.error(name, await inspect(), error);
      await snap(name + '-last');
    }
  }

  await attempt('glass', async () => {
    await call('Iona Vale');
    await failure('glass');
    await place([55.3, .16, -76]);
    await objective('eliminate');
    await page.waitForFunction(() => {
      const { actor } = window.__opencity.missions();
      return actor && window.__opencityTest.person(actor)?.visible;
    });
    const { actor } = await inspect();
    const guard = await fixture('person', actor);
    await place([guard.position[0], .16, guard.position[2] + 5], Math.PI);
    await action('1');
    await page.mouse.down({ button: 'right' });
    for (let shot = 0; shot < 8 && (await inspect()).objective === 'eliminate'; shot++) {
      await fixture('aimAt', [guard.position[0], guard.position[1] + 1.35, guard.position[2]]);
      await page.mouse.down();
      await page.mouse.up();
      await delay(330);
    }
    await page.mouse.up({ button: 'right' });
    await objective('enter');
    const coupe = await enter();
    await driveAt(coupe, -96, 48);
    await objective('deliver');
    await driveAt(coupe, -96, 95);
    await pass('glass', 'glass-invoice');

  });
  await attempt('address', async () => {
    await boot();
    await call('Neri Moss');
    await failure('address');
    await place([-40.7, .16, 20]);
    await objective('follow');
    await place([-40.7, .16, 7]);
    await objective('enter');
    const halden = await enter();
    await objective('survive');
    await driveAt(halden, 144, 48);
    await objective('escape');
    await driveAt(halden, 96, -96);
    if ((await inspect()).objective === 'loseWanted') await missionFixture('clearWanted');
    await objective('deliver');
    await driveAt(halden, 96, 48);
    await pass('address', 'last-address');

  });
  await attempt('manifest', async () => {
    await boot();
    await call('Mara Silt');
    await failure('manifest');
    await place([103.3, .16, 68]);
    await objective('enter');
    const truck = await enter();
    await driveAt(truck, -96, -96);
    await objective('deliver');
    await driveAt(truck, -96, 96);
    await pass('manifest', 'night-manifest');

  });
  await attempt('courier-and-slots', async () => {
    await boot({ emptyStreets: true });
    const before = await cash();
    for (let index = 0; index < 2; index++) {
      await call('Pax Reed');
      if (index) {
        await sprintTo('w', 2, -88.5, -1);
        await sprintTo('a', 0, 7.4, -1);
        await sprintTo('s', 2, 20, 1);
      }
      await page.waitForFunction(() => document.querySelector('.mission-hud').textContent.includes('courier drop'));
      await sprintTo('w', 2, -88.5, -1);
      await sprintTo('d', 0, 55.2, 1);
      await sprintTo('s', 2, -80, 1);
      await pass('courier-' + (index + 1), 'corner-courier', index + 1);
    }
    assert.equal(await cash() - before, 265);
    await place([-40.7, .16, -33], Math.PI / 2);
    const beforeRest = await page.$eval('time[aria-label="City time"]', element => element.textContent);
    await action('j');
    await page.waitForFunction(() => document.querySelector('.mission-hud').textContent.includes('Rested for six hours'));
    const afterRest = await page.$eval('time[aria-label="City time"]', element => element.textContent);
    const minutes = value => value.split(':').reduce((hours, minute) => 60 * hours + Number(minute), 0);
    const advance = (minutes(afterRest) - minutes(beforeRest) + 1440) % 1440;
    assert.ok(advance >= 360 && advance <= 364, `Clock advanced ${advance} minutes`);
    await snap('safehouse-bed');
    await place([-40.7, .16, -28]);
    await action('j');
    await page.waitForSelector('.mission-phone[open]');
    await click('Save in slot 3');
    await click('Save in slot 2');
    await snap('save-slots');
    const savedMoney = await cash();
    await boot();
    await place([-40.7, .16, -28]);
    await action('j');
    await click('Load slot 2');
    await locked();
    assert.equal(await cash(), savedMoney);
    await action('o');
    assert.match(await page.$eval('.mission-phone', dialog => dialog.textContent), /Quick-save to slot 2/);
    await snap('phone-reloaded');
    await click('Map');
    await page.waitForSelector('.pause-menu[open]');
    await snap('phone-map');
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(failures, []);
} finally {
  try { await browser?.close(); }
  finally {
    try {
      if (server) {
        server.httpServer.closeAllConnections();
        await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
      }
    } finally { release(); }
  }
}
