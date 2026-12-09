// CAR-SPORT player check: the Skarv GT (or --model) as the player meets it, with real keys on every quality tier. Per tier: park
// it on the perf-drive street at midday and photograph it close (front 3/4, rear 3/4, side, the cabin through the door glass),
// get in (F), hold W to 60 km/h (time to 50 recorded), chase-camera shot at speed, steer, brake to a stop, get out (F); then a
// fresh one parked in the lane with a parked car 34 m ahead, driven into from rest (the crash is the physics' own; front
// damage asserted) and the crumpled nose photographed; then the clock goes to 22:00 for night shots (parked close-ups and a
// chase shot driving with the lamps). Writes <out>/<tier>-*.png and report.json. Build first (or OPENCITY_SMOKE_BUILD).
// Through the GPU farm only:
//   node scripts/gpu-run.mjs --lane=car-sport -- node scripts/car-sport-smoke.mjs [--tiers=HIGH,MEDIUM,LOW,MINIMAL] [--world=real]
//     [--model=skarv_gt] [--out=test-results/car-sport/<world>]
import { slotPort } from './lib/slot-port.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { freshPage } from './smoke-page.mjs';

const root = process.cwd();
const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const world = arg('world') ?? 'legacy';
const model = arg('model') ?? 'skarv_gt';
const out = resolve(root, arg('out') ?? `test-results/car-sport/${world}`);
const build = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const TIERS = (arg('tiers') ?? 'HIGH,MEDIUM,LOW,MINIMAL').split(',');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync);
// Close-up cameras in the car's frame (x right, y up, z forward): eye, target. The side and cabin views look from the +x side:
// the player waits at the door on the other side, and a cabin camera there stood inside the avatar's chest.
const CLOSE = {
  front34: [[-3.4, 1.25, 3.9], [0, 0.55, 0.2]],
  rear34: [[3.3, 1.35, -4.0], [0, 0.6, -0.3]],
  side: [[5.6, 0.9, 0], [0, 0.6, 0]],
  cabin: [[1.75, 1.05, 0.15], [-0.2, 0.62, 0.25]],
};
const release = await acquireBuildLock(root);
const report = { model, world, tiers: {}, errors: [], passed: false };
let server, browser, page;
const wait = (fn, timeout = 15000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args);
const T = (method, ...args) => page.evaluate((method, args) => window.__opencityTest[method](...args), method, args);

async function start(tier) {
  const params = new URLSearchParams({ test: '1', debug: '1', seed: '1704', quality: tier });
  if (world !== 'legacy') params.set('world', world);
  page = await freshPage(browser, page);
  page.on('pageerror', error => report.errors.push(`${tier} pageerror ${error.stack || error.message}`));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(`${tier} console ${message.text()}`); });
  await page.goto(new URL('?' + params, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 2 && window.__opencityTest, { timeout: 60_000 });
  await page.evaluate(() => window.__opencity.waitForActivation?.());
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000) {
    const a = await page.evaluate(() => window.__opencity.getFrameCount());
    await delay(1000);
    if (await page.evaluate(() => window.__opencity.getFrameCount()) - a >= 24) break;
  }
}

const frames = async n => {
  const f0 = await page.evaluate(() => window.__opencity.getFrameCount());
  await wait(target => window.__opencity.getFrameCount() > target, 30_000, f0 + n);
};
const read = car => page.evaluate(car => {
  const c = window.__opencityTest.car(car), p = window.__opencityTest.player();
  return { modelId: c.modelId, kmh: +(Math.hypot(c.linear[0], c.linear[2]) * 3.6).toFixed(1), position: c.position,
    quaternion: c.quaternion, health: c.health, zones: c.zones ?? c.damage ?? null, lod: c.lod, visual: c.visual,
    driving: p.car, transfer: p.transfer?.kind ?? null };
}, car);
const kmh = car => page.evaluate(car => { const l = window.__opencityTest.car(car).linear; return Math.hypot(l[0], l[2]) * 3.6; }, car);
async function until(label, car, fn, timeout, ...args) {
  try { await wait(fn, timeout, car, ...args); } catch (error) { throw new Error(`${label}: ${error.message} (${JSON.stringify(await read(car))})`); }
}
async function shot(tier, name, result) {
  await frames(3);
  await delay(250);
  const file = `${tier.toLowerCase()}-${name}.png`;
  await writeFile(resolve(out, file), await page.screenshot({ encoding: 'base64' }), 'base64');
  (result.shots ??= []).push(file);
}
const avatar = visible => page.evaluate(visible => {
  const root = window.__opencity.player.character?.root;
  if (root) root.visible = visible;
}, visible);
async function closeUps(tier, car, result, tag) {
  await avatar(false);                       // the car alone in its portraits
  try {
    for (const [name, [eye, at]] of Object.entries(CLOSE)) {
      await T('followCar', car, eye, at);
      await shot(tier, `${tag}-${name}`, result);
    }
  } finally {
    await avatar(true);
    await T('clearLookAt');
  }
}
// The car's forward (+z in its frame) on the ground plane.
const forward = q => {
  const [x, y, z, w] = q;
  return [2 * (x * z + w * y), 0, 1 - 2 * (x * x + y * y)];
};

try {
  assert.ok(chrome, 'Set CHROME_PATH to Chrome or Edge');
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: build },
    preview: { host: '127.0.0.1', port: slotPort(5512), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11'],
    defaultViewport: { width: 1280, height: 720, deviceScaleFactor: 1 } });
  for (const tier of TIERS) {
    const result = report.tiers[tier] = {};
    try {
      await start(tier);
      if (!report.renderer) {
        report.renderer = await page.evaluate(() => {
          const gl = document.querySelector('#game canvas').getContext('webgl2');
          const info = gl.getExtension('WEBGL_debug_renderer_info');
          return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
        });
        assert.ok(report.renderer && !/swiftshader|llvmpipe|basic render/i.test(report.renderer), report.renderer);
        console.log(JSON.stringify({ renderer: report.renderer }));
      }
      await T('setEnvironment', { hour: 13, weather: 'clear' });
      const { car } = await T('run', 'vehicle', { modelId: model, road: true });
      await frames(20);
      const parked = await read(car);
      assert.equal(parked.modelId, model, `${tier}: the scenario car is a ${model}`);
      await closeUps(tier, car, result, 'day');

      // Get in, drive, steer, brake, get out: real keys only.
      await delay(400);
      await page.keyboard.press('KeyF');
      await until('seated', car, car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 40_000);
      await delay(400);
      const t0 = Date.now();
      await page.keyboard.down('KeyW');
      await until('50 km/h', car, car => { const l = window.__opencityTest.car(car).linear; return Math.hypot(l[0], l[2]) > 50 / 3.6; }, 30_000);
      result.to50s = +((Date.now() - t0) / 1000).toFixed(2);
      await until('60 km/h', car, car => { const l = window.__opencityTest.car(car).linear; return Math.hypot(l[0], l[2]) > 60 / 3.6; }, 20_000).catch(() => {});
      const driving = await read(car);
      assert.equal(driving.driving, car, `${tier}: the player drives the ${model}`);
      assert.equal(driving.lod, 0, `${tier}: the driven car is at mesh level 0 (got ${driving.lod})`);
      assert.ok(driving.visual?.shown && driving.visual?.inScene, `${tier}: the driven car's model is in the drawn scene`);
      result.kmh = driving.kmh;
      await shot(tier, 'day-chase', result);
      await page.keyboard.up('KeyW');
      await page.keyboard.down('KeyD');
      await delay(700);
      await page.keyboard.up('KeyD');
      await page.keyboard.down('KeyS');
      await until('stopped', car, car => { const l = window.__opencityTest.car(car).linear; return Math.hypot(l[0], l[2]) < 1; }, 20_000);
      await page.keyboard.up('KeyS');
      const q = (await read(car)).quaternion;
      result.upright = +(1 - 2 * (q[0] * q[0] + q[2] * q[2])).toFixed(3);
      assert.ok(result.upright > 0.9, `${tier}: the car stays upright after steering and braking (${result.upright})`);
      await delay(500);
      await page.keyboard.press('KeyF');
      await until('on foot', car, () => !window.__opencityTest.player().car && !window.__opencityTest.player().transfer, 20_000);

      // Crash: a fresh car parked in the lane (the one just driven was left at whatever heading the turn gave it, and a
      // target set along that heading stood in a shop front) and a parked car in the same lane 34 m ahead, driven into
      // with the keys.
      const { car: crash } = await T('run', 'vehicle', { modelId: model, road: true });
      await frames(20);
      const here = await read(crash);
      const f = forward(here.quaternion);
      const target = await T('spawnCar', [here.position[0] + f[0] * 34, here.position[1] + 0.1, here.position[2] + f[2] * 34],
        { modelId: 'mote_hatch', yaw: Math.atan2(f[0], f[2]) });
      await frames(10);
      await page.keyboard.press('KeyF');
      await until('seated again', crash, car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 40_000);
      const before = await read(crash);
      const parkedAt = (await read(target)).position;
      await page.evaluate(() => { window.__carSportApproach = 0; });
      await page.keyboard.down('KeyW');
      // the impact: the car takes damage or the parked car is shoved (a traffic car that pulls into the lane first counts
      // too: the crash is the point, not the target). The approach speed is the fastest the car went before it.
      await until('impact', crash, (car, target, health, parked) => {
        const c = window.__opencityTest.car(car), t = window.__opencityTest.car(target);
        const hit = c.health < health - 1e-4 || (t && Math.hypot(t.position[0] - parked[0], t.position[2] - parked[2]) > 0.3);
        if (!hit) window.__carSportApproach = Math.max(window.__carSportApproach, Math.hypot(c.linear[0], c.linear[2]) * 3.6);
        return hit;
      }, 30_000, target, before.health, parkedAt);
      result.impactKmh = +(await page.evaluate(() => window.__carSportApproach)).toFixed(1);
      await delay(150);
      await page.keyboard.up('KeyW');
      // brake to a stop: the car shoves the parked one on for a while, and F on the move only offers a held jump-out
      await page.keyboard.down('KeyS');
      await until('stopped after crash', crash, car => { const l = window.__opencityTest.car(car).linear; return Math.hypot(l[0], l[2]) < 0.5; }, 20_000);
      await page.keyboard.up('KeyS');
      await delay(800);
      const after = await read(crash);
      const shoved = (await read(target)).position;
      result.hitParkedCar = Math.hypot(shoved[0] - parkedAt[0], shoved[2] - parkedAt[2]) > 0.3;
      result.health = [before.health, after.health];
      result.zones = after.zones;
      assert.ok(result.impactKmh > 25, `${tier}: crashed at ${result.impactKmh} km/h`);
      assert.ok(after.health < before.health || JSON.stringify(after.zones) !== JSON.stringify(before.zones),
        `${tier}: the crash damaged the car (${JSON.stringify(result.health)})`);
      await T('followCar', crash, [-2.4, 1.1, 4.2], [0, 0.5, 1.3]);
      await shot(tier, 'crash-nose', result);
      await T('clearLookAt');
      await page.keyboard.press('KeyF');
      try {
        await until('out after crash', crash, () => !window.__opencityTest.player().car && !window.__opencityTest.player().transfer, 20_000);
      } catch (error) {
        const said = await page.evaluate(() => document.getElementById('vehicle-message')?.textContent ?? '');
        throw new Error(`${error.message} [the game said: ${JSON.stringify(said)}]`);
      }

      // Night: a fresh car parked on the street, close-ups, then a chase shot driving with the lamps.
      await T('setEnvironment', { hour: 22, weather: 'clear' });
      const { car: night } = await T('run', 'vehicle', { modelId: model, road: true });
      await frames(20);
      await closeUps(tier, night, result, 'night');
      await page.keyboard.press('KeyF');
      await until('seated at night', night, car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 40_000);
      await page.keyboard.down('KeyW');
      await until('30 km/h at night', night, car => { const l = window.__opencityTest.car(car).linear; return Math.hypot(l[0], l[2]) > 30 / 3.6; }, 30_000);
      await shot(tier, 'night-chase', result);
      await page.keyboard.up('KeyW');
      result.passed = true;
      console.log(`PASS ${tier}: 0-50 ${result.to50s} s, ${result.kmh} km/h, crash at ${result.impactKmh} km/h${result.hitParkedCar ? ' into the parked car' : ' into traffic'}, health ${result.health.map(h => h?.toFixed?.(2)).join(' -> ')}`);
    } catch (error) {
      result.error = error.message;
      console.log(`FAIL ${tier}: ${error.message}`);
      if (page) await writeFile(resolve(out, `${tier.toLowerCase()}-fail.png`), await page.screenshot({ encoding: 'base64' }), 'base64').catch(() => {});
    }
  }
  report.passed = TIERS.every(tier => report.tiers[tier].passed);
} catch (error) {
  report.error = error.stack || error.message;
  console.log('FAIL', error.message);
} finally {
  await mkdir(out, { recursive: true }).catch(() => {});
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  await release?.();
  console.log(report.passed ? 'CAR-SPORT SMOKE PASS' : 'CAR-SPORT SMOKE FAIL');
  process.exitCode = report.passed ? 0 : 1;
}
