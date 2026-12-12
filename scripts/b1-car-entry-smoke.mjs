// B1 player check: animated car entry, exit, carjack, bail-out, police extraction and an NPC carjack in the built game,
// with real keyboard input (F, Shift+F, W, held F) on every model and quality tier, screenshots from the chase camera and
// from fixed side cameras. Writes test-results/b1-car-entry/. Build first (npm run build) or set OPENCITY_SMOKE_BUILD.
//   node scripts/b1-car-entry-smoke.mjs [case ...]   cases: tiers passengers emergency carjack bail extraction npc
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
const out = resolve(root, 'test-results/b1-car-entry');
const build = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
// OPENCITY_B1_MODELS=linden_saloon limits the per-model cases to those models and shoots them on every tier.
const MODELS = process.env.OPENCITY_B1_MODELS?.split(',') ?? ['vireo_coupe', 'mote_hatch', 'halden_suv', 'tolvan_box', 'linden_saloon'];
const SHOT_EVERY_TIER = new Set(process.env.OPENCITY_B1_MODELS ? MODELS : ['mote_hatch']);
const TIERS = process.env.OPENCITY_B1_TIERS?.split(',') ?? ['MEDIUM', 'HIGH', 'LOW', 'MINIMAL'];
const release = await acquireBuildLock(root);
const report = { checks: [], errors: [], shots: [], timings: {}, passed: false };
const cases = new Set(process.argv.slice(2));
let server, browser, page;

const wait = (fn, timeout = 15000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args);
const T = () => page.evaluate(() => window.__opencityTest.player());
async function snap(name) {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path: resolve(out, name + '.png') });
  report.shots.push(name);
}
async function press(key, shift = false) {
  if (shift) await page.keyboard.down('Shift');
  await page.keyboard.press(key);
  if (shift) await page.keyboard.up('Shift');
}
const events = type => page.evaluate(type => window.__b1.filter(e => e.type === type), type);

const watch = tab => {
  tab.on('pageerror', error => report.errors.push('pageerror ' + (error.stack || error.message)));
  tab.on('console', message => { if (message.type() === 'error') report.errors.push('console ' + message.text()); });
};

// Every start gets a page of its own; a second load in one tab keeps the first alive (docs/GPU_FARM.md, C16 pattern).
async function start(tier, { ambient = false } = {}) {
  page = await freshPage(browser, page, { setup: watch });
  const params = new URLSearchParams({ test: '1', debug: '1', seed: '1704' });
  if (tier) params.set('quality', tier);
  if (!ambient) params.set('ambient', 'off');
  await page.goto(new URL('?' + params, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0 && window.__opencityTest, { timeout: 40_000 });
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await page.evaluate(() => {
    window.__b1 = [];
    for (const type of ['vehicle:transfer-marker', 'vehicle:seated', 'vehicle:transfer-done', 'vehicle:bailed', 'vehicle:carjacked',
      'vehicle:carjack-landed', 'vehicle:occupant-landed', 'vehicle:extraction', 'vehicle:exited', 'vehicle:entered', 'vehicle:entry-started']) {
      window.__opencity.on(type, detail => window.__b1.push({ type, ...JSON.parse(JSON.stringify(detail ?? {})) }));
    }
  });
  // the carjack / officer puppets load 6 s after start-up
  await wait(() => (window.__opencity.getState().vehicles.puppets?.ready ?? 0) >= 2, 40_000);
}

/** Side camera on a car: `side` +1/-1 picks the flank, `ahead` slides along the car. */
async function sideCamera(car, { side = -1, ahead = 0, distance = 4.2, height = 1.55 } = {}) {
  await page.evaluate((car, side, ahead, distance, height) => {
    const test = window.__opencityTest;
    const c = test.car(car);
    const [qx, qy, qz, qw] = c.quaternion;
    const yaw = Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy));
    const right = [Math.cos(yaw), 0, -Math.sin(yaw)], fwd = [Math.sin(yaw), 0, Math.cos(yaw)];
    const [x, y, z] = c.position;
    const focus = [x + fwd[0] * ahead * 0.3, y + 0.9, z + fwd[2] * ahead * 0.3];
    test.lookAt([x + right[0] * side * distance + fwd[0] * ahead, y + height, z + right[2] * side * distance + fwd[2] * ahead], focus);
  }, car, side, ahead, distance, height);
}
/** Camera outside a seat's door looking in at the occupant (scales to the truck's high cab). */
async function seatCamera(car, seat = 'driver', { distance = 3.2, lift = 0.5, back = 0.6 } = {}) {
  await page.evaluate((car, seat, distance, lift, back) => {
    const test = window.__opencityTest, s = test.seat(car, seat);
    const p = s.position;
    let ox = s.exit[0] - p[0], oz = s.exit[2] - p[2];
    const length = Math.hypot(ox, oz) || 1;
    ox /= length; oz /= length;
    // a little toward the car's rear (perpendicular to the door direction) so the face and the wheel both show
    test.lookAt([p[0] + ox * distance - oz * back, p[1] + lift, p[2] + oz * distance + ox * back], [p[0], p[1] + 0.3, p[2]]);
  }, car, seat, distance, lift, back);
}
const clearCamera = () => page.evaluate(() => window.__opencityTest.clearLookAt());

async function register(name, label, fn) {
  if (cases.size && !cases.has(name)) return;
  console.log('RUN ' + label);
  const t0 = Date.now();
  try {
    await fn();
    report.checks.push(label);
    console.log('PASS ' + label + ` (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (error) {
    report.errors.push(label + '\n' + error.stack);
    report[label] = { player: await T().catch(() => null), events: await page.evaluate(() => window.__b1).catch(() => null) };
    await snap('failure-' + label.replace(/\W+/g, '-')).catch(() => {});
    console.error('FAIL ' + label, error.message);
  } finally {
    await clearCamera().catch(() => {});
  }
}

/** F at the door: walk-up, entry, seated loop. Returns the car id. */
async function enterWithF(car, { seat = 'driver', shift = false, tag = null } = {}) {
  await page.evaluate((car, seat) => window.__opencityTest.approachSeat(car, seat), car, seat);
  await wait(() => window.__opencity.player.getPose().grounded);
  // A parked car, as the player finds one: a car spawned a moment ago may still be settling on its springs (the first
  // spawn after a tier change loads and compiles the model, so the drop can still be on when F comes), and F on a moving
  // car is refused ("Too fast to get in"). Wait until it stands (the entry's own stopped test), then record its motion.
  await wait(car => { const c = window.__opencityTest.car(car);
    return c && Math.hypot(...c.linear) <= 0.4 && Math.hypot(...c.angular) <= 0.5; }, 8000, car);
  (report.entryMotion ??= []).push(await page.evaluate(car => { const c = window.__opencityTest.car(car);
    return { car, modelId: c.modelId, linear: Math.hypot(...c.linear), angular: Math.hypot(...c.angular) }; }, car));
  await press('f', shift);
  await wait(() => window.__opencityTest.player().transfer?.kind === 'enter', 5000);
  if (tag) {
    await wait(() => window.__opencityTest.player().transfer?.events.includes('door_open'), 8000);
    await delay(250);
    await snap(tag + '-enter-chase');
  }
  await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 15000, car);
  const p = await T();
  assert.equal(p.car, car);
  return p;
}

async function exitWithF(car, tag = null) {
  await delay(400);
  await press('f');
  await wait(() => ['exit'].includes(window.__opencityTest.player().transfer?.kind), 5000);
  if (tag) {
    await wait(() => (window.__opencityTest.player().transfer?.t ?? 0) > 1.3, 8000);
    await snap(tag + '-exit-chase');
  }
  await wait(() => !window.__opencityTest.player().transfer && !window.__opencityTest.player().car && window.__opencity.player.getPose().grounded, 15000);
  const doors = await page.evaluate(car => Object.entries(window.__opencityTest.car(car).parts ?? {}).filter(([k]) => k.startsWith('door'))
    .map(([k, v]) => [k, v.fraction ?? v]), car);
  return doors;
}

try {
  assert.ok(chrome, 'Set CHROME_PATH to Chrome or Edge');
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: build },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_B1_PORT ?? 5493), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1200, height: 760, deviceScaleFactor: 1 } });
  // The first tier of the list is the one the page boots at (OPENCITY_B1_TIERS=LOW,MINIMAL runs LOW on a LOW page).
  await start(TIERS[0]);
  report.renderer = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  });
  assert.ok(report.renderer && !/swiftshader|llvmpipe|basic render/i.test(report.renderer), report.renderer);

  // ------------------------------------------------------------------ every model, every tier: driver entry and exit
  for (const [index, tier] of TIERS.entries()) {
    if (index && (!cases.size || cases.has('tiers') || cases.has('bail') || cases.has('carjack'))) await start(tier);
    for (const modelId of MODELS) {
      await register('tiers', `${tier} ${modelId} driver entry and exit`, async () => {
        const { car } = await page.evaluate(modelId => window.__opencityTest.run('vehicle', { modelId, yaw: 0.6 }), modelId);
        const tag = `${tier}-${modelId}`;
        const shots = tier === 'MEDIUM' || SHOT_EVERY_TIER.has(modelId);
        await enterWithF(car, { tag: shots ? tag : null });
        const markers = (await events('vehicle:transfer-marker')).map(e => e.name);
        for (const name of ['door_open', 'seat_contact', 'door_close']) assert.ok(markers.includes(name), name + ' in ' + markers);
        if (shots) {
          await delay(600);
          await snap(tag + '-seated-chase');
          await seatCamera(car, 'driver');
          await snap(tag + '-seated-driver-side');
          await sideCamera(car, { side: -0.35, ahead: 4.5, distance: 1, height: 1.7 });
          await snap(tag + '-seated-front');
          await clearCamera();
        }
        const doors = await exitWithF(car, shots ? tag : null);
        assert.ok(doors.every(([, f]) => f < 0.05), 'doors shut after exit: ' + JSON.stringify(doors));
        await page.evaluate(() => { window.__b1.length = 0; });
      });
    }

    // ---------------------------------------------------------------- bail-out at speed (real W, held F), every model
    for (const modelId of MODELS) {
      await register('bail', `${tier} ${modelId} bail out at speed`, async () => {
        const { car } = await page.evaluate(modelId => window.__opencityTest.run('vehicle', { modelId, road: true }), modelId);
        await enterWithF(car);
        await page.keyboard.down('w');
        await wait(car => Math.hypot(...window.__opencityTest.car(car).linear ?? [0, 0, 0]) > 7, 9000, car).catch(() => {});
        const speed = await page.evaluate(car => Math.hypot(...window.__opencityTest.car(car).linear), car);
        await page.keyboard.down('f');
        await delay(700);
        await page.keyboard.up('f');
        await page.keyboard.up('w');
        await wait(() => window.__b1.some(e => e.type === 'vehicle:bailed'), 4000);
        const shots = tier === 'MEDIUM' || SHOT_EVERY_TIER.has(modelId);
        if (shots) {
          await delay(350);
          await snap(`${tier}-${modelId}-bail-tumble-chase`);
        }
        await wait(() => !window.__opencityTest.player().transfer && window.__opencity.player.getPose().grounded, 12000);
        const [bailed] = await events('vehicle:bailed');
        report.timings[`${tier}-${modelId}-bail`] = { speed, bailed: bailed.speed };
        assert.ok(bailed.speed > 1.2);
        const p = await T();
        assert.equal(p.car, null);
        assert.ok(!p.dead, 'survived the bail');
        if (shots) await snap(`${tier}-${modelId}-bail-landed-chase`);
        await page.evaluate(() => { window.__b1.length = 0; });
      });
    }

    // ---------------------------------------------------------------- player carjack: driver pulled, passengers climb out
    await register('carjack', `${tier} carjack pulls a rolling driver out`, async () => {
      // B11 makes this a running carjack: the driver rolls on (some drivers floor it; b11-moving-car-smoke covers that)
      const { car } = await page.evaluate(() => { window.__opencityTest.jackReaction('coast'); return window.__opencityTest.run('carjack', { variant: 'moving' }); });
      await wait(() => window.__opencity.player.getPose().grounded);
      await press('f');
      await wait(() => window.__opencityTest.player().transfer?.kind === 'jack', 5000);
      await wait(() => window.__opencityTest.player().transfer?.victim && window.__opencityTest.player().transfer?.t > 1.6, 12000);
      await snap(`${tier}-carjack-pull-chase`);
      await sideCamera(car, { side: -1, ahead: -1.5, distance: 5.5, height: 1.8 });
      await snap(`${tier}-carjack-pull-side`);
      await clearCamera();
      await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 15000, car);
      await wait(() => window.__b1.some(e => e.type === 'vehicle:carjack-landed'), 6000);
      const [landed] = await events('vehicle:carjack-landed');
      assert.ok(landed.exit.every(Number.isFinite));
      await exitWithF(car);
      await page.evaluate(() => { window.__b1.length = 0; });
    });
    for (const modelId of MODELS) {
      await register('carjack', `${tier} ${modelId} carjack with passengers`, async () => {
        const { car } = await page.evaluate(modelId => window.__opencityTest.run('carjack', { variant: 'full', modelId }), modelId);
        // the front passenger, plus someone behind the driver on the four-door models
        const expected = modelId === 'halden_suv' || modelId === 'linden_saloon' ? 2 : 1;
        await wait(() => window.__opencity.player.getPose().grounded);
        await press('f');
        await wait(() => window.__opencityTest.player().transfer?.kind === 'jack', 5000);
        const shots = tier === 'MEDIUM' || SHOT_EVERY_TIER.has(modelId);
        if (shots) {
          await wait(() => window.__opencityTest.player().transfer?.victim && window.__opencityTest.player().transfer?.t > 1.6, 12000);
          await sideCamera(car, { side: -1, ahead: -1.2, distance: 6, height: 2 });
          await snap(`${tier}-${modelId}-carjack-full-pull-left`);
          await delay(900);
          await sideCamera(car, { side: 1, ahead: 0.5, distance: 6, height: 2 });
          await snap(`${tier}-${modelId}-carjack-full-right`);
          await clearCamera();
        }
        await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 15000, car);
        await wait(() => window.__b1.some(e => e.type === 'vehicle:carjack-landed'), 8000);
        await wait(n => window.__b1.filter(e => e.type === 'vehicle:occupant-landed').length >= n, 10000, expected);
        const [jacked] = await events('vehicle:carjacked');
        assert.equal(jacked.flee.length, 0, 'every other occupant got out animated: ' + JSON.stringify(jacked.flee));
        report.timings[`${tier}-${modelId}-carjack-full`] = { others: (await events('vehicle:occupant-landed')).map(e => e.seat) };
        if (shots) {
          await sideCamera(car, { side: 1, ahead: 0.5, distance: 7, height: 2.4 });
          await snap(`${tier}-${modelId}-carjack-full-after`);
          await clearCamera();
        }
        await exitWithF(car);
        await page.evaluate(() => { window.__b1.length = 0; });
      });
    }
    // the front passenger's door (the attacker slides to the wheel) and a rear door (the attacker stays out)
    for (const [modelId, seat] of [['mote_hatch', 'front-passenger'], ['halden_suv', 'rear-left']]) {
      await register('carjack', `${tier} ${modelId} carjack from the ${seat} door`, async () => {
        const { car } = await page.evaluate(modelId => window.__opencityTest.run('carjack', { variant: 'full', modelId }), modelId);
        await page.evaluate((car, seat) => window.__opencityTest.approachSeat(car, seat), car, seat);
        await wait(() => window.__opencity.player.getPose().grounded);
        await press('f');
        await wait(() => window.__opencityTest.player().transfer?.kind === 'jack', 5000);
        const transfer = (await T()).transfer;
        assert.equal(transfer.seat, seat, 'pulls the occupant at this door');
        if (tier === 'MEDIUM') {
          await wait(() => window.__opencityTest.player().transfer?.victim && window.__opencityTest.player().transfer?.t > 1.6, 12000);
          await sideCamera(car, { side: seat === 'front-passenger' ? 1 : -1, ahead: seat.startsWith('rear') ? -1.6 : 0, distance: 5.5, height: 1.9 });
          await snap(`${tier}-${modelId}-carjack-${seat}-pull`);
          // the pulled occupant's own door is the one the clip opens
          const door = { 'front-passenger': 'door_fr', 'rear-left': 'door_rl' }[seat];
          const parts = await page.evaluate(car => window.__opencityTest.car(car).parts, car);
          const fraction = part => part?.fraction ?? part ?? 0;
          report.timings[`${tier}-${modelId}-carjack-${seat}-doors`] = Object.fromEntries(Object.entries(parts)
            .filter(([name]) => name.startsWith('door')).map(([name, part]) => [name, fraction(part)]));
          assert.ok(fraction(parts[door]) > 0.4, `${door} open during the pull: ` + JSON.stringify(parts[door]));
          await sideCamera(car, { side: seat === 'front-passenger' ? 1 : -1, ahead: seat.startsWith('rear') ? -4 : 3, distance: 4.5, height: 2.6 });
          await snap(`${tier}-${modelId}-carjack-${seat}-pull-quarter`);
          await clearCamera();
        }
        if (seat.startsWith('rear')) {
          await wait(() => !window.__opencityTest.player().transfer && window.__opencity.player.getPose().grounded, 15000);
          assert.equal((await T()).car, null, 'stays on foot after a rear pull');
          await wait(() => window.__b1.some(e => e.type === 'vehicle:carjack-landed'), 8000);
          await wait(() => window.__b1.filter(e => e.type === 'vehicle:occupant-landed').length >= 2, 10000);
          await enterWithF(car); // the emptied car: in through the driver's door
        } else {
          await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 15000, car);
          assert.equal((await T()).transfer.seat, 'driver', 'took the wheel');
          // the others climb out where their own exit ends: the pulled passenger is not one of them, so the two-seat Mote has one
          const others = modelId === 'halden_suv' ? 2 : 1;
          await wait(n => window.__b1.filter(e => e.type === 'vehicle:occupant-landed').length >= n, 10000, others);
        }
        await exitWithF(car);
        await page.evaluate(() => { window.__b1.length = 0; });
      });
    }
  }

  // ------------------------------------------------------------------ passengers (front and rear), Halden + Vireo fold
  await start('MEDIUM');
  for (const [modelId, seat] of [['halden_suv', 'front-passenger'], ['halden_suv', 'rear-left'], ['mote_hatch', 'rear-right'],
    ['vireo_coupe', 'rear-left'], ['tolvan_box', 'front-passenger'], ['linden_saloon', 'front-passenger'],
    ['linden_saloon', 'rear-left'], ['linden_saloon', 'rear-right']].filter(([modelId]) => MODELS.includes(modelId))) {
    await register('passengers', `MEDIUM ${modelId} ${seat} entry and exit`, async () => {
      const { car } = await page.evaluate(modelId => window.__opencityTest.run('vehicle', { modelId, yaw: -0.4 }), modelId);
      const tag = `MEDIUM-${modelId}-${seat}`;
      await enterWithF(car, { seat, shift: true, tag });
      await delay(500);
      await seatCamera(car, seat);
      await snap(tag + '-seated-side');
      await clearCamera();
      await exitWithF(car, tag);
    });
  }

  // ------------------------------------------------------------------ emergency variants (ambulance Halden, fire Tolvan)
  for (const [modelId, paint, name] of [['halden_suv', '#f1ebda', 'ambulance'], ['tolvan_box', '#9e2931', 'fire']]) {
    await register('emergency', `MEDIUM ${name} ${modelId} entry and exit`, async () => {
      const car = await page.evaluate(({ modelId, paint }) => {
        const test = window.__opencityTest;
        test.run('vehicle', { modelId });
        const pose = window.__opencity.player.getPose().position;
        const id = test.spawnCar([pose[0] + 6, pose[1], pose[2] + 6], { modelId, paint, yaw: 1.2 });
        return id;
      }, { modelId, paint });
      await enterWithF(car, { tag: `MEDIUM-${name}` });
      await delay(500);
      await seatCamera(car, 'driver', { distance: 3.6 });
      await snap(`MEDIUM-${name}-seated-side`);
      await clearCamera();
      await exitWithF(car);
    });
  }

  // ------------------------------------------------------------------ police extraction (busted in a stopped car)
  for (const tier of ['MEDIUM', 'LOW']) {
    await register('extraction', `${tier} police extraction`, async () => {
      if (tier !== 'MEDIUM') await start(tier);
      const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { modelId: 'mote_hatch', yaw: 0.3 }));
      await enterWithF(car);
      await page.evaluate(() => window.__opencityTest.moneyFixture?.arrestOfficer?.() ?? window.__opencityTest.arrestOfficer?.());
      await wait(() => window.__b1.some(e => e.type === 'vehicle:extraction'), 15000);
      await wait(() => window.__opencityTest.player().transfer?.phase === 'extract', 9000);
      await delay(1500);
      await snap(`${tier}-extraction-chase`);
      await sideCamera(car, { side: -1, ahead: -1, distance: 5.5, height: 1.8 });
      await snap(`${tier}-extraction-side`);
      await clearCamera();
      await wait(() => window.__b1.some(e => e.type === 'vehicle:transfer-done' && e.kind === 'extract'), 12000);
      await snap(`${tier}-extraction-landed-chase`);
    });
  }

  // ------------------------------------------------------------------ interrupted entry, save and load during an action
  await register('interrupt', 'MEDIUM a hit before the seat contact sends the entry back out', async () => {
    await start('MEDIUM');
    const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { modelId: 'halden_suv', yaw: 0.2 }));
    await page.evaluate(car => window.__opencityTest.approachSeat(car, 'driver'), car);
    await wait(() => window.__opencity.player.getPose().grounded);
    await press('f');
    await wait(() => window.__opencityTest.player().transfer?.events.includes('door_open'), 8000);
    const before = (await T()).transfer;
    assert.ok(!before.events.includes('seat_contact'), 'still outside the seat');
    await page.evaluate(() => window.__opencityTest.moneyFixture.hurt(8));
    await wait(() => !window.__opencityTest.player().transfer && window.__opencity.player.getPose().grounded, 6000);
    const p = await T();
    assert.equal(p.car, null, 'not seated after the interruption');
    await delay(1200);
    const doors = await page.evaluate(car => window.__opencityTest.car(car).parts.door_fl, car);
    assert.ok((doors.fraction ?? doors) < 0.05, 'door shut again: ' + JSON.stringify(doors));
    await snap('MEDIUM-interrupted-entry');
    // a second F still works
    await enterWithF(car);
    await exitWithF(car);
  });
  await register('saveload', 'MEDIUM quick-save refuses mid-entry, quick-load mid-exit restores the seated loop', async () => {
    const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { modelId: 'mote_hatch', yaw: 0.9 }));
    await enterWithF(car);
    await delay(500);
    await press('k'); // checkpoint seated
    await wait(() => /saved/i.test(window.__opencityTest.player().message ?? ''), 3000);
    await press('f');
    await wait(() => window.__opencityTest.player().transfer?.kind === 'exit', 5000);
    await delay(400);
    await press('k');
    await wait(() => /finish getting/i.test(window.__opencityTest.player().message ?? ''), 3000);
    await press('l'); // load mid-exit: back in the seated loop
    await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 8000, car);
    await delay(600);
    await snap('MEDIUM-loaded-mid-exit-seated');
    await exitWithF(car);
    // load while on foot after an entry was saved: seated again
    await press('l');
    await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 8000, car);
    await exitWithF(car);
  });

  // ------------------------------------------------------------------ NPC carjack near the player (ambient on)
  await register('npc', 'MEDIUM NPC carjack plays with puppets', async () => {
    await start('MEDIUM', { ambient: true });
    await page.evaluate(() => window.__opencityTest.crime.setRate(0));
    await delay(4000);
    let scene = null;
    for (let seed = 1; seed < 40 && !scene; seed++) {
      const result = await page.evaluate(seed => window.__opencityTest.crime.trigger('carjack', { seed }), seed);
      if (result.error) { await delay(800); continue; }
      const id = result.id;
      // the thief walks to the door; the scene starts at the door when the car is near enough to animate
      scene = await page.waitForFunction(id => {
        const s = window.__opencity.getState().vehicles.npcScenes;
        const incident = window.__opencityTest.crime.incidents().find(item => item.id === id);
        return s.length ? s[0] : incident && incident.state !== 'planned' ? 'timed' : false;
      }, { timeout: 25000, polling: 100 }, id).then(h => h.jsonValue()).catch(() => null);
      if (scene === 'timed' || !scene) {
        (report.npcAttempts ??= []).push(await page.evaluate(id => ({ seed: id, incident: window.__opencityTest.crime.incidents().find(item => item.id === id),
          refusal: window.__opencity.getState().vehicles.npcRefusal, puppets: window.__opencity.getState().vehicles.puppets }), id));
        scene = null;
        await page.evaluate(() => window.__opencityTest.crime.abandonAll());
      }
    }
    assert.ok(scene, 'an NPC carjack played animated');
    report.npcScene = scene;
    await page.evaluate(() => {
      const s = window.__opencity.getState().vehicles.npcScenes[0];
      if (s?.position) {
        const [x, y, z] = s.position;
        window.__opencityTest.lookAt([x + 4.5, y + 2.2, z + 4.5], [x, y + 0.8, z]);
      }
    });
    await wait(() => window.__opencity.getState().vehicles.npcScenes[0]?.phase === 'pull', 12000).catch(() => {});
    await delay(1500);
    await snap('MEDIUM-npc-carjack-pull');
    await wait(() => !window.__opencity.getState().vehicles.npcScenes.length, 15000);
  });

  report.passed = report.errors.filter(e => !e.startsWith('console')).length === 0;
} catch (error) {
  report.errors.push(error.stack);
  console.error(error);
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await server?.close();
  release();
  console.log(report.passed ? 'B1 PASS' : 'B1 FAIL', report.checks.length, 'checks', report.errors.length, 'errors');
  process.exit(report.passed ? 0 : 1);
}
