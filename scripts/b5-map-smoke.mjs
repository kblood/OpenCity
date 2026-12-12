import { slotPort } from './lib/slot-port.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { fileURLToPath } from 'node:url';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD, cityFor } from './lib/world.mjs';
import { freshPage } from './smoke-page.mjs';

const root = new URL('../', import.meta.url);
const out = new URL('test-results/b5/', root);
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const unlock = await acquireBuildLock(fileURLToPath(root));
const city = await cityFor({ expanded: true });
const port = Number(process.env.OPENCITY_B5_PORT ?? slotPort(5531));
const report = { tiers: {}, errors: [] };
let server, browser;
try {
  await mkdir(out, { recursive: true });
  server = await preview({ build: { outDir: process.env.OPENCITY_SMOKE_BUILD ?? 'dist' },
    preview: { host: '127.0.0.1', port, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1280, height: 800 } });
  const session = await browser.target().createCDPSession();
  const { gpu } = await session.send('SystemInfo.getInfo');
  report.gpu = gpu.devices;
  report.renderer = gpu.auxAttributes?.glRenderer;
  const setup = async tab => {
    tab.on('pageerror', error => report.errors.push(error.message));
    await tab.evaluateOnNewDocument(() => {
      const buttons = Array.from({ length: 17 }, () => ({ value: 0, pressed: false }));
      const pad = { index: 0, mapping: 'standard', axes: [0, 0, 0, 0], buttons };
      window.virtualPad = pad;
      Object.defineProperty(navigator, 'getGamepads', { value: () => [pad] });
    });
  };
  let page = await freshPage(browser, null, { setup });
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 30000 }, ...args);
  const state = () => page.evaluate(() => window.__opencity.getState());
  const pressPad = async (id, value) => page.evaluate((id, value) => {
    Object.assign(window.virtualPad.buttons[id], { pressed: value > .5, value });
  }, id, value);
  await page.goto(`http://127.0.0.1:${port}/?debug=1&test=1&ambient=off&seed=1704&world=${WORLD}`);
  await wait(() => window.__opencity?.getFrameCount() > 0);
  await page.click('#capture');
  await wait(() => window.__opencity.getState().pointerLocked);
  for (const tier of ['MEDIUM', 'LOW', 'MINIMAL', 'HIGH']) {
    await wait(tier => window.__opencity.getState().quality === tier, tier);
    const initial = await page.evaluate(() => window.__opencity.getFrameCount());
    await page.keyboard.down('w');
    await wait(frame => window.__opencity.getFrameCount() >= frame + 18, initial);
    const before = await page.evaluate(() => ({ ...window.__opencity.navigation.metrics(), frames: window.__opencity.getFrameCount() }));
    await delay(1200);
    await page.keyboard.up('w');
    const after = await page.evaluate(() => ({ ...window.__opencity.navigation.metrics(), frames: window.__opencity.getFrameCount() }));
    report.tiers[tier] = { redraws: after.redraws - before.redraws, frames: after.frames - before.frames,
      msPerFrame: (after.cpuMs - before.cpuMs) / (after.frames - before.frames) };
    await page.screenshot({ path: fileURLToPath(new URL(tier.toLowerCase() + '.png', out)) });
    await page.keyboard.press('q');
  }
  await pressPad(4, 1);
  await wait(() => document.querySelector('#weapon').textContent !== 'Holstered');
  await pressPad(4, 0);
  await pressPad(6, 1);
  await wait(() => !document.querySelector('#crosshair').hidden);
  await pressPad(6, 0);
  await wait(() => document.querySelector('#crosshair').hidden);
  report.padAim = true;
  await page.evaluate(pose => window.__opencity.player.teleport(pose), (await cityFor({ seed: 1704 })).spawns.player);
  await page.keyboard.down('s');
  await wait(() => !document.querySelector('#vehicle-prompt').hidden);
  await page.keyboard.up('s');
  await page.keyboard.press('f');
  await wait(() => window.__opencity.getDriveState().car?.occupants.driver === 'player');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.pause-menu[open]').catch(async error => {
    const status = await page.evaluate(() => ({ pointerLock: Boolean(document.pointerLockElement),
      focused: document.hasFocus(), active: document.activeElement?.outerHTML.slice(0, 100) }));
    throw new Error(error.message + ' ' + JSON.stringify(status), { cause: error });
  });
  const paused = (await state()).steps;
  await delay(500);
  assert.equal((await state()).steps, paused);
  const map = await page.$eval('.pause-menu canvas', (c, edge) => {
    const r = c.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, scale: r.height / (edge * 2.12) };
  }, city.cityEdge);
  const destination = await page.evaluate(() => {
    const { car } = window.__opencity.getDriveState();
    const [x, y, z, w] = car.quaternion;
    return { x: car.position[0] + 52 * (x * z + w * y),
      z: car.position[2] + 26 * (1 - 2 * (x * x + y * y)) };
  });
  await page.mouse.click(map.x + destination.x * map.scale, map.y + destination.z * map.scale);
  report.selectedWaypoint = await page.evaluate(() => window.__opencity.navigation.waypoint());
  assert.ok(report.selectedWaypoint, 'a click set the waypoint on the pause map');
  assert.ok(Math.hypot(report.selectedWaypoint.x - destination.x, report.selectedWaypoint.z - destination.z) < 2);
  await page.screenshot({ path: fileURLToPath(new URL('pause-map.png', out)) });
  await page.click('[data-tab="resume"]');
  await wait(() => window.__opencity.navigation.route().length > 1);
  report.route = await page.evaluate(() => ({ points: window.__opencity.navigation.route(), waypoint: window.__opencity.navigation.waypoint() }));
  report.route.metres = report.route.points.reduce((length, point, index, points) => {
    const previous = points[index - 1];
    return length + (previous ? Math.hypot(point.x - previous.x, point.z - previous.z) : 0);
  }, 0);
  assert.ok(report.route.metres < 33, 'the waypoint uses the straight approach to the junction');
  await page.screenshot({ path: fileURLToPath(new URL('gps-driving.png', out)) });
  await page.keyboard.down('w');
  await delay(600);
  await page.keyboard.up('w');
  const padStart = await page.evaluate(() => window.__opencity.getDriveState().car.position);
  // Where the car went while RT was held (in the report, so a car that stops short shows where and how).
  await page.evaluate(() => {
    window.__b5Trace = [];
    window.__b5Timer = setInterval(() => {
      const car = window.__opencity.getDriveState().car;
      window.__b5Trace.push(car && { x: +car.position[0].toFixed(2), z: +car.position[2].toFixed(2), speed: +(car.speed ?? 0).toFixed(2),
        gear: car.gear, rpm: Math.round(car.rpm ?? 0), throttle: car.throttle, brake: car.brake, waypoint: Boolean(window.__opencity.navigation.waypoint()) });
    }, 500);
  });
  // RT drives and LS steers along the GPS route, as a pad driver would. Since T2 a kerb car can stand in a slot on the route ahead
  // (the legacy start's next kerb slot is 9 m on), so where one does the driver pulls out and keeps one lane (the lane graph's 2.65 m
  // spacing) to the left of the route line; on a clear route the line itself. The old straight-ahead drive ran into that car.
  report.padLane = await page.evaluate(spacing => {
    const test = window.__opencityTest, route = window.__opencity.navigation.route(), car = window.__opencity.getDriveState().car;
    const near = ([x, , z]) => Math.hypot(x - car.position[0], z - car.position[2]) < 1;
    const parked = [...test.parking().cars.map(entry => entry.position), ...test.parked().kerb.map(id => test.car(id)?.position)]
      .filter(position => position && !near(position));
    const offRoute = ([x, , z]) => Math.min(...route.slice(1).map((b, i) => {
      const a = route[i], dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
      return Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
    }));
    const blocking = parked.filter(position => offRoute(position) < 2.1);
    const shift = blocking.length ? spacing : 0;
    window.__b5Steer = setInterval(() => {
      const drive = window.__opencity.getDriveState().car, points = window.__opencity.navigation.route();
      if (!drive || points.length < 2) { window.virtualPad.axes[0] = 0; return; }
      const [x, , z] = drive.position, [qx, qy, qz, qw] = drive.quaternion;
      const yaw = Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qy * qy + qx * qx));
      // the point 8 m on along the (shifted) route from the point of it nearest the car
      const lines = points.slice(1).map((b, i) => {
        const a = points[i], dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz) || 1;
        const ox = dz / length * shift, oz = -dx / length * shift;   // left of the direction of travel
        return { a: { x: a.x + ox, z: a.z + oz }, b: { x: b.x + ox, z: b.z + oz }, length };
      });
      let at = 0, best = Infinity, t0 = 0;
      lines.forEach(({ a, b, length }, i) => {
        const t = Math.max(0, Math.min(1, ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / length ** 2));
        const d = Math.hypot(a.x + (b.x - a.x) * t - x, a.z + (b.z - a.z) * t - z);
        if (d < best) { best = d; at = i; t0 = t; }
      });
      let left = 8, target = lines.at(-1).b;
      for (let i = at, t = t0; i < lines.length; i++, t = 0) {
        const { a, b, length } = lines[i], rest = length * (1 - t);
        if (rest >= left) { const u = t + left / length; target = { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u }; break; }
        left -= rest;
      }
      const error = Math.atan2(target.x - x, target.z - z) - yaw;
      // LS right (+x) steers right, which turns the heading clockwise (yaw down)
      window.virtualPad.axes[0] = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(error), Math.cos(error)) * 2.5));
    }, 50);
    return { shift, blocking };
  }, 2.65);
  await pressPad(7, 1);
  await wait(() => !window.__opencity.navigation.waypoint()).catch(() => {});
  await pressPad(7, 0);
  await page.evaluate(() => { clearInterval(window.__b5Steer); window.virtualPad.axes[0] = 0; });
  report.padTrace = await page.evaluate(() => { clearInterval(window.__b5Timer); return window.__b5Trace; });
  await page.screenshot({ path: fileURLToPath(new URL('pad-drive.png', out)) });
  const end = await page.evaluate(() => window.__opencity.getDriveState().car.position);
  report.padDistance = Math.hypot(end[0] - padStart[0], end[2] - padStart[2]);
  assert.ok(report.padDistance > 2);
  report.arrived = await page.evaluate(() => !window.__opencity.navigation.waypoint());
  assert.ok(report.arrived, 'the car reached the waypoint');
  await pressPad(9, 1);
  await page.waitForSelector('.pause-menu[open]');
  await pressPad(9, 0);
  await page.click('[data-tab="settings"]');
  await page.select('.pause-menu select', 'HIGH');
  await page.$eval('.pause-menu input[type=checkbox]', input => input.click());
  await page.click('[data-tab="controls"]');
  // Rebind the first action to 8, a key the game leaves free (every letter is taken: I became Pistol-whip, 7 is V1's Talk, and the menu refuses a
  // key another action holds).
  await page.click('[data-page="controls"] label button');
  await page.keyboard.press('8');
  assert.equal(await page.$eval('[data-page="controls"] label button', button => button.textContent), '8');
  // The settings must survive a new load. A new page in the same browser context (same localStorage) instead of a
  // reload, which would keep the first load alive in the tab (docs/GPU_FARM.md, the C16 pattern).
  const again = page.url();
  page = await freshPage(browser, page, { setup });
  await page.goto(again);
  await wait(() => window.__opencity?.getState().quality === 'HIGH');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.pause-menu[open]');
  await page.click('[data-tab="settings"]');
  assert.equal(await page.$eval('.pause-menu input[type=checkbox]', input => input.checked), true);
  await page.click('[data-tab="controls"]');
  assert.equal(await page.$eval('[data-page="controls"] label button', button => button.textContent), '8');
  assert.deepEqual(report.errors, []);
  report.persisted = true;
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise(resolve => server ? server.httpServer.close(resolve) : resolve());
  unlock();
  await writeFile(new URL('report.json', out), JSON.stringify(report, null, 2));
  console.log(report);
}
