import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD } from './lib/world.mjs';
import { freshPage } from './smoke-page.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = join(root, 'test-results/c7-activities');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const cases = new Set(process.argv.slice(2));
const run = name => cases.size === 0 || cases.has(name);
const report = { checks: [], errors: [], passed: false };
const release = await acquireBuildLock(root);
let server, browser, page;

try {
  await mkdir(out, { recursive: true });
  if (!process.env.OPENCITY_C7_EXISTING_DIST && !process.env.OPENCITY_SMOKE_BUILD) {
    const npm = join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
    const args = existsSync(npm) ? [npm, '--ignore-scripts', 'run', 'build'] : ['node_modules/vite/bin/vite.js', 'build'];
    const build = spawnSync(process.execPath, args, { windowsHide: true, cwd: root, stdio: 'inherit' });
    assert.equal(build.status, 0, 'Vite build');
  }
  server = await preview({ root, build: { outDir: process.env.OPENCITY_SMOKE_BUILD ?? 'dist' },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_SMOKE_PORT ?? 5577), strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1280, height: 800 },
  });
  // Every load (and the one that replaces the save test's reload) gets a page of its own in the same browser context
  // (same localStorage): a second load in one tab keeps the first alive (docs/GPU_FARM.md, the C16 pattern).
  const watch = tab => {
    tab.on('pageerror', error => { report.errors.push(error.message); console.error(error); });
    tab.on('response', response => {
      if (response.status() >= 400) report.errors.push(`${response.status()} ${response.url()}`);
    });
    tab.setDefaultTimeout(20000);
  };
  const normal = new URL('?test=1&debug=1&world=' + WORLD, server.resolvedUrls.local[0]);
  const url = new URL(normal);
  url.searchParams.set('ambient', 'off');
  url.searchParams.set('activationWarmup', 'off');
  const inspect = () => page.evaluate(() => window.__opencityTest.activities());
  const snap = name => page.screenshot({ path: join(out, name + '.png') });
  const press = key => page.keyboard.press(key);
  const locked = () => page.waitForFunction(() => Boolean(document.pointerLockElement));
  const fixture = (method, ...args) => page.evaluate(({ method, args }) => window.__opencityTest[method](...args), { method, args });
  const walkFrom = (position, yaw) => page.evaluate(({ position, yaw }) => window.__opencity.player.teleport({ position, yaw }), { position, yaw });
  const stop = async () => {
    await page.keyboard.down('s');
    await page.keyboard.down('w');
    await page.keyboard.down('Space');
    try { await page.waitForFunction(() => Math.abs(window.__opencity.getDriveState().car.speed) < .24); }
    finally {
      await page.keyboard.up('w');
      await page.keyboard.up('s');
      await page.keyboard.up('Space');
    }
  };
  async function approachStop(point, yaw) {
    await page.keyboard.down('w');
    try {
      await page.waitForFunction(({ point, yaw }) => {
        const { position: [x, , z], speed } = window.__opencity.getDriveState().car;
        const remaining = (point.x - x) * Math.sin(yaw) + (point.z - z) * Math.cos(yaw);
        return remaining <= 1 + speed ** 2 / 15;
      }, {}, { point, yaw });
    } finally { await page.keyboard.up('w'); }
    await stop();
  }
  // the Wren Flat save phone (the missions' safehouse), by anchor: [position, yaw] in either world
  const safehouse = async () => { const { position } = await fixture('anchor', 'safehouse'); return [position, 0]; };
  const click = label => page.locator(`::-p-xpath(//dialog[@open]//button[contains(.,'${label}')])`).click();
  // R7-8b: `enter('drive-downtown')` sets the car on a lane anchor (the same name in both worlds); a position still works.
  async function enter(place, yaw) {
    const anchor = typeof place === 'string' ? await fixture('anchor', place) : null;
    const car = await fixture('spawnCar', anchor ? anchor.position : place, { yaw: anchor ? anchor.yaw : yaw });
    await fixture('approachSeat', car, 'driver');
    await press('f');
    await page.waitForFunction(id => window.__opencityTest.player().car === id, {}, car);
    await delay(700);
    return car;
  }
  async function exit() {
    await stop();
    await press('f');
    await page.waitForFunction(() => !window.__opencityTest.player().car);
  }
  async function capture() {
    await page.waitForFunction(() => window.__opencity?.getFrameCount() > 2);
    await page.click('#capture');
    await locked();
  }
  async function moveToCar(id, at, yaw) {
    await fixture('placeCar', id, at, yaw);
    await delay(350);
  }
  async function taxiToggle() {
    await page.keyboard.down('Shift');
    try { await press('j'); } finally { await page.keyboard.up('Shift'); }
  }

  page = await freshPage(browser, page, { setup: watch });
  await page.goto(normal.href);
  await capture();
  assert.equal(await page.$eval('#quality', node => node.textContent), 'MEDIUM');
  const cdp = await browser.target().createCDPSession();
  const info = await cdp.send('SystemInfo.getInfo');
  report.renderer = info.gpu.auxAttributes.glRenderer;
  assert.ok(report.renderer && !/swiftshader|software|basic render/i.test(report.renderer), report.renderer);
  await page.keyboard.down('w');
  try {
    await page.waitForFunction(() => window.__opencityTest.activities().progress.stats.walked > 2);
  } finally { await page.keyboard.up('w'); }
  await snap('default-city');
  console.log('Default MEDIUM, hardware GPU:', report.renderer);
  page = await freshPage(browser, page, { setup: watch });
  await page.goto(url.href);
  await capture();
  const { courses } = await inspect();

  if (run('taxi')) {
    const car = await enter('drive-downtown');
    const riders = new Set();
    await taxiToggle();
    for (let fare = 1; fare <= 2; fare++) {
      await page.waitForFunction(() => window.__opencityTest.activities().taxi.leg === 'pickup');
      const { pickup, drop, rider } = (await inspect()).taxi;
      assert.ok(!riders.has(rider), 'The previous rider stays in the scene while the next passenger hails.');
      riders.add(rider);
      console.log('Taxi pickup', fare, pickup, drop, rider);
      await approachStop(pickup, 0);
      await snap('taxi-hail-' + fare);
      await page.waitForFunction(() => window.__opencityTest.activities().taxi.leg === 'dropoff');
      const passengers = (await fixture('car', car)).occupants;
      assert.equal(passengers['front-passenger'], rider);
      assert.deepEqual(await page.evaluate(() => window.__opencity.navigation.waypoint()), drop);
      await page.mouse.move(840, 395, { steps: 6 });
      await snap('taxi-passenger-' + fare);
      await page.keyboard.down('c');
      try {
        await delay(250);
        await snap('taxi-windscreen-' + fare);
      } finally { await page.keyboard.up('c'); }
      await approachStop(drop, 0);
      await page.waitForFunction(count => window.__opencityTest.activities().progress.stats.fares === count, {}, fare);
      await snap('taxi-paid-' + fare);
    }
    assert.equal((await inspect()).taxi.streak, 2);
    assert.match(await page.$eval('.activity-hud [role=status]', el => el.textContent), /\$12 streak bonus/);
    await taxiToggle();
    await exit();
    report.checks.push('Drove two connected taxi fares with an actual pedestrian seat claim and collected the streak bonus.');
    console.log(report.checks.at(-1));
  }

  if (run('race')) {
    for (const race of courses.races) {
      const { grid, yaw, gates } = race;
      const car = await enter([grid.x, .05, grid.z], yaw);
      await press('j');
      await page.waitForFunction(() => window.__opencityTest.activities().race.countdown > 0);
      assert.equal((await inspect()).race.opponents.length, 2);
      const start = (await inspect()).race.opponentPositions;
      await snap(race.id + '-grid');
      await page.keyboard.down('w');
      try {
        await page.waitForFunction(() => window.__opencityTest.activities().race.gate === 1);
        const after = (await inspect()).race.opponentPositions;
        assert.ok(after.some((point, index) => point &&
          Math.hypot(point.x - start[index].x, point.z - start[index].z) > 5), 'A rival drove off the grid.');
        await snap(race.id + '-checkpoint');
        await page.waitForFunction(() => !window.__opencityTest.activities().race.id);
      } finally { await page.keyboard.up('w'); }
      await stop();
      await snap(race.id + '-result');
      assert.ok((await inspect()).progress.races.includes(race.id), race.name + ' was not won');
      await moveToCar(car, [grid.x, .05, grid.z], yaw);
      await press('j');
      await page.waitForFunction(() => window.__opencityTest.activities().race.countdown > 0);
      await press('j');
      assert.equal((await inspect()).race.id, undefined);
      await exit();
      // Check the staged last gate even though driving the course above used only keyboard input.
      assert.ok(gates.length >= 4);
      report.checks.push(`Won, reentered and left ${race.name}.`);
      console.log(report.checks.at(-1));
    }
  }

  if (run('jump') || run('tiers')) {
    const levels = run('tiers') ? ['MEDIUM', 'LOW', 'MINIMAL', 'HIGH', 'HIGH', 'HIGH'] : ['MEDIUM'];
    for (const [i, tier] of levels.entries()) {
      if (i && tier !== levels[i - 1]) {
        await press('q');
        assert.equal(await page.$eval('#quality', node => node.textContent), tier);
      }
      const ramp = courses.jumps[i];
      const { x, z, forward, yaw } = ramp;
      const car = await enter([x - 31 * forward.x, .05, z - 31 * forward.z], yaw);
      const label = tier + '-' + ramp.id;
      await snap(label + '-ramp');
      await page.keyboard.down('w');
      try {
        await page.waitForFunction(() => window.__opencityTest.activities().jump.airborne);
        assert.equal((await inspect()).cameraCue, tier === 'HIGH' || tier === 'MEDIUM');
        await snap(label + '-airborne');
        await page.waitForFunction(id => window.__opencityTest.activities().progress.jumps.includes(id), {}, ramp.id);
      } finally {
        await page.keyboard.up('w');
      }
      await snap(label + '-landing');
      // Park away from map limits before the next staged approach.
      await moveToCar(car, [x - 19 * forward.x, .05, z - 19 * forward.z], yaw);
      await exit();
      report.checks.push(`Drove the ${ramp.name} ramp and landed cleanly on ${tier}.`);
      console.log(report.checks.at(-1));
    }
  }

  if (run('collect')) {
    const earned = (await inspect()).progress.stats.earned;
    for (const [index, token] of courses.finds.slice(0, 6).entries()) {
      await walkFrom([token.x - 3, token.y, token.z], Math.PI / 2);
      if (!index) await snap('atlas-in-alley');
      await page.keyboard.down('w');
      try {
        await page.waitForFunction(id => window.__opencityTest.activities().progress.finds.includes(id), {}, token.id);
      } finally { await page.keyboard.up('w'); }
    }
    assert.equal((await inspect()).progress.stats.earned - earned, 40);
    await snap('atlas-milestone');
    report.checks.push('Walked through six alleys, collected six atlas tabs and received the $40 milestone.');
    console.log(report.checks.at(-1));
  }

  if (run('save')) {
    await delay(350);
    const before = (await inspect()).progress;
    await press('k');
    await press('o');
    await click('Quick-save to slot 1');
    await locked();
    const again = page.url();
    page = await freshPage(browser, page, { setup: watch });
    await page.goto(again);
    await capture();
    await press('l');
    assert.deepEqual((await inspect()).progress, before);
    await walkFrom(...await safehouse());
    await press('j');
    await click('Load slot 1');
    await locked();
    assert.deepEqual((await inspect()).progress, before);
    await press('Escape');
    await click('Stats');
    assert.match(await page.$eval('[data-page=stats]', node => node.textContent), /Distance driven.*Taxi fares/s);
    await snap('restored-stats');
    await click('Map');
    await snap('activity-map');
    report.progress = before;
    report.checks.push('Keyboard quick-load and Wren Flat slot load both restored every stat and completion set after reload.');
    await click('Resume');
    await locked();
    // Emulate an older save taken away from newly placed atlas pickups.
    await walkFrom(...await safehouse());
    await press('k');
    await page.evaluate(() => {
      const key = 'opencity:quicksave:1704';
      const saved = JSON.parse(localStorage.getItem(key));
      delete saved.state.activities;
      localStorage.setItem(key, JSON.stringify(saved));
    });
    await press('l');
    const legacy = (await inspect()).progress;
    assert.ok(Object.values(legacy.stats).every(value => value === 0));
    assert.deepEqual([legacy.jumps, legacy.races, legacy.finds], [[], [], []]);
    report.checks.push('A pre-C7 quick-save loaded with empty activity progress.');
    console.log(report.checks.at(-1));
  }
  report.progress ??= (await inspect()).progress;
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.error = error.message;
  if (page) {
    report.failure = await page.evaluate(() => ({
      activity: window.__opencityTest?.activities(), drive: window.__opencity?.getDriveState(),
      hud: document.querySelector('.activity-hud')?.textContent,
    })).catch(() => undefined);
    await page.screenshot({ path: join(out, 'failed.png') }).catch(() => undefined);
  }
  throw error;
} finally {
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await server?.close();
  release();
}
