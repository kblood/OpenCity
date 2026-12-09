import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(root, 'test-results/edge-cases.json');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!chrome) throw new Error('Set CHROME_PATH to Chrome/Edge.');
const report = { commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), cases: [], errors: [] };
let server, browser, page;
const record = (name, status, data = {}) => report.cases.push({ name, status, ...data });
const state = () => page.evaluate(() => window.__opencity.getState());
const combat = () => page.evaluate(() => window.__opencity.combat.getState());
const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 15_000, polling: 50 }, ...args);
const key = async code => page.keyboard.press(({ Digit1: '1', Digit2: '2', KeyR: 'r', KeyF: 'f', KeyK: 'k', KeyL: 'l', KeyB: 'b' })[code] ?? code);
const teleport = async position => { await page.evaluate(position => window.__opencity.player.teleport({ position, yaw: Math.PI }), position); await wait(() => window.__opencity.getState().player.grounded); };
try {
  server = await preview({ root, build: { outDir: 'dist-test' }, preview: { host: '127.0.0.1', port: 5332, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs() });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(new URL('?quality=high&debug=1&test=1', server.resolvedUrls.local[0]).href, { waitUntil: 'load' });
  await wait(() => window.__opencity?.getState().frames > 0);
  await page.evaluate(() => window.__opencityTest.moneyFixture.grantWeapon('tern'));
  const initial = await state();
  const cars = initial.vehicles.cars;
  const car = cars[0];
  const carAt = (x, y, z) => {
    const [qx, qy, qz, qw] = car.quaternion;
    const ix = qw * x + qy * z - qz * 0, iy = qw * 0 + qz * x - qx * z,
      iz = qw * z + qx * 0 - qy * x, iw = -qx * x - qy * 0 - qz * z;
    return [ix * qw + iw * -qx + iy * -qz - iz * -qy + car.position[0],
      iy * qw + iw * -qy + iz * -qx - ix * -qz + car.position[1],
      iz * qw + iw * -qz + ix * -qy - iy * -qx + car.position[2]];
  };

  // Weapon switching during reload cancels the old reload but must leave each weapon state coherent.
  await page.click('#capture'); await wait(() => window.__opencity.getState().pointerLocked);
  await key('Digit1'); await page.mouse.down({ button: 'right' });
  await page.mouse.down({ button: 'left' }); await page.mouse.up({ button: 'left' });
  await wait(() => window.__opencity.combat.getState().weapons[0].shots > 0);
  await page.mouse.up({ button: 'right' }); await key('KeyR');
  await wait(() => window.__opencity.combat.getState().weapons[0].reloadAt !== null);
  const reloading = await combat();
  await key('Digit2');
  const switched = await combat();
  record('switch weapon during reload', switched.selected === 'tern' && switched.weapons[0].rounds === reloading.weapons[0].rounds
    ? 'pass' : 'fail', { before: reloading.weapons, after: switched.weapons });
  await page.evaluate(() => document.exitPointerLock());

  // Vehicle door/entry, exit movement guard, and quicksave reload paths.
  await teleport(carAt(-3, 0.16, -1.55));
  await key('KeyF');
  await wait(() => window.__opencity.getState().vehicles.currentId);
  const occupied = await state();
  await key('KeyK');
  const checkpointOriginal = await page.evaluate(() => localStorage.getItem(`opencity:quicksave:${window.__opencity.getState().seed}`));
  await page.evaluate(() => {
    const id = window.__opencity.getState().vehicles.currentId;
    const k = `opencity:quicksave:${window.__opencity.getState().seed}`;
    const saved = JSON.parse(localStorage.getItem(k));
    const car = saved.state.driving.dynamics.vehicles.find(v => v.id === id);
    car.motion.linear = [0, 0, 2];
    localStorage.setItem(k, JSON.stringify(saved));
  });
  await key('KeyL');
  await wait(id => window.__opencity.getState().vehicles.currentId === id, occupied.vehicles.currentId);
  await key('KeyF');
  const rollingExit = await state();
  record('exit while rolling', rollingExit.vehicles.currentId === occupied.vehicles.currentId ? 'pass' : 'fail',
    { velocity: rollingExit.vehicles.cars.find(c => c.id === occupied.vehicles.currentId)?.linear,
      message: await page.$eval('#vehicle-message', e => e.textContent) });
  // Restore a stopped state via saved snapshot, then exercise the normal exit route.
  await page.evaluate(original => localStorage.setItem(`opencity:quicksave:${window.__opencity.getState().seed}`, original), checkpointOriginal);
  await key('KeyL'); await wait(id => window.__opencity.getState().vehicles.currentId === id, occupied.vehicles.currentId);
  await key('KeyF'); await wait(() => !window.__opencity.getState().vehicles.currentId);
  await wait(() => window.__opencity.getState().player.grounded);
  const exit = await state();
  record('exit adjacent geometry', exit.player.grounded ? 'pass' : 'fail', { position: exit.player.position });

  // Ammo cap is inspected while exercising repeated pickups and reload boundary.
  await key('Digit1');
  const ammoBefore = (await combat()).weapons;
  record('ammo capacity boundary', ammoBefore.every(w => w.rounds <= (w.id === 'pistol' ? 15 : 30) && w.reserve <= (w.id === 'pistol' ? 60 : 90))
    ? 'pass' : 'fail', { weapons: ammoBefore });

  // Save/load mid-drive, then burn/save/load through the same authoritative checkpoint.
  await teleport(carAt(-3, 0.16, -1.55)); await key('KeyF'); await wait(() => window.__opencity.getState().vehicles.currentId);
  await wait(() => Object.values(window.__opencity.getState().vehicles.cars.find(c => c.id === window.__opencity.getState().vehicles.currentId).core.parts)
    .every(part => !part.fraction && !part.target));
  await page.keyboard.down('ArrowUp');
  await wait(() => Math.abs(window.__opencity.getDriveState().car.speed) > 0.5);
  await page.keyboard.up('ArrowUp');
  const beforeDriveSave = await state();
  await key('KeyK'); const drivingSave = await state();
  await page.keyboard.down('ArrowDown'); await new Promise(r => setTimeout(r, 1200)); await page.keyboard.up('ArrowDown');
  await key('KeyL');
  await wait(id => window.__opencity.getState().vehicles.currentId === id, drivingSave.vehicles.currentId);
  const drivingLoad = await state();
  const savedCar = drivingSave.vehicles.cars.find(c => c.id === drivingSave.vehicles.currentId);
  const loadedCar = drivingLoad.vehicles.cars.find(c => c.id === drivingSave.vehicles.currentId);
  const poseErrorM = Math.hypot(...loadedCar.position.map((v, i) => v - savedCar.position[i]));
  record('quick-save/load mid-drive', Math.abs(savedCar.speed) > 0.5 && poseErrorM < 0.1 ? 'pass' : 'fail',
    { entryPosition: beforeDriveSave.vehicles.cars.find(c => c.id === drivingSave.vehicles.currentId).position,
      savedPosition: savedCar.position, savedSpeedMps: savedCar.speed, loadedPosition: loadedCar.position,
      loadedSpeedMps: loadedCar.speed, poseErrorM });

  // Record live caps after many scripted physical hits through API-supported car impacts are unavailable;
  // combat stats still expose configured/active ragdoll and gore maxima during the browser session.
  const caps = await page.evaluate(() => ({ quality: window.__opencity.combat.getState().quality,
    actors: window.__opencity.combat.getState().pedestrians.actors.length,
    ragdolls: window.__opencity.combat.getState().pedestrians.ragdolls,
    gore: window.__opencity.combat.getState().gore, bodies: window.__opencity.getState().bodies }));
  record('ragdoll and gore cap under many hits', 'not exercised', { observed: caps, configuredCaps: { HIGH: { ragdolls: 3, blood: 96, decals: 24 } } });
  record('rollover/stuck recovery', 'not exercised', { reason: 'No debug control can set vehicle angular state directly; requires physics-driven rollover reproduction.' });
  record('wall/adjacent-car exit, burning/destroyed entry refusal, entry under fire', 'not exercised', {});
  record('burning quick-save/load and explosion chain frame spike', 'not exercised', {});
  record('death while seated: respawn/car/camera', 'not exercised', {});
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server) { server.httpServer.closeAllConnections(); await new Promise(resolve => server.httpServer.close(resolve)); }
  await mkdir(resolve(root, 'test-results'), { recursive: true });
  await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  console.log(`Edge report: ${out}`);
}
