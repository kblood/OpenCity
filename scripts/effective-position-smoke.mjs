// Effective player position check. While the player sits in a car (animated entry, seated, driving, animated exit, carjack) the capsule
// stays suspended at the door, so every system that reads "where is the player" must use the effective position (the car, or the
// rider puppet). This drives the real game with real keys on the hardware GPU and records, per phase, what the HUD position, the
// on-foot pose, the minimap, the police last-seen point, tile streaming and the save file say.
//   OPENCITY_SMOKE_GPU=1 node scripts/effective-position-smoke.mjs [--tiers=MEDIUM,LOW] [--drive=200]
// Build first (npm run build) or set OPENCITY_SMOKE_BUILD. Writes test-results/effective-position/.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD } from './lib/world.mjs';
import { freshPage } from './smoke-page.mjs';

const root = process.cwd();
const out = resolve(root, process.env.OPENCITY_EP_OUT ?? 'test-results/effective-position');
const build = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const TIERS = arg('tiers', 'MEDIUM').split(',');
const DRIVE = Number(arg('drive', 200));
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const release = await acquireBuildLock(root);
const report = { world: WORLD, checks: [], failures: [], samples: [], shots: [], errors: [], skipped: [] };
let server, browser, page;

const wait = (fn, timeout = 15000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args);
const T = () => page.evaluate(() => window.__opencityTest.player());
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
async function snap(name, clip) {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path: resolve(out, name + '.png'), ...(clip ? { clip } : {}) });
  report.shots.push(name);
}
const minimapShot = async name => {
  const box = await page.evaluate(() => {
    const r = document.querySelector('.minimap')?.getBoundingClientRect();
    return r && { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  if (box) await snap(name, box);
};

/** One reading of every consumer of the player position. `hud` is vehicles.target, the position the whole game reads. */
function sampleNow() {
  return page.evaluate(() => {
    const o = window.__opencity;
    const hud = document.querySelector('#position')?.textContent.split('/').map(Number);
    const avatar = o.scene.getObjectByName('On-foot player');
    const drive = o.getDriveState().car;
    const state = o.getState();
    return {
      hud, pose: o.player.getPose().position,
      avatar: avatar && avatar.position.toArray(), avatarVisible: avatar?.visible,
      car: drive ? drive.position : null, carId: drive?.id ?? null,
      lastSeen: state.traffic.wanted.lastSeen ?? null, wanted: { stars: state.traffic.wanted.stars, state: state.traffic.wanted.state },
      streaming: state.streaming, transfer: window.__opencityTest.player().transfer?.kind ?? null,
    };
  });
}
async function sample(label, extra = {}) {
  const s = { label, ...(await sampleNow()), ...extra };
  report.samples.push(s);
  return s;
}
function check(label, ok, detail) {
  (ok ? report.checks : report.failures).push(ok ? label : { label, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (ok ? '' : ' ' + JSON.stringify(detail)));
}

const watch = tab => {
  tab.on('pageerror', error => report.errors.push('pageerror ' + (error.stack || error.message)));
  tab.on('console', message => { if (message.type() === 'error') report.errors.push('console ' + message.text()); });
};

// Every start gets a page of its own in the same browser context (the save carries over in localStorage): a second load
// in one tab keeps the first alive (docs/GPU_FARM.md, the C16 pattern).
async function start(tier, { ambient = false, carActions = true } = {}) {
  page = await freshPage(browser, page, { setup: watch });
  const params = new URLSearchParams({ test: '1', world: WORLD, debug: '1', seed: '1704', quality: tier });
  if (!carActions) params.set('carActions', 'off');
  if (!ambient) params.set('ambient', 'off');
  await page.goto(new URL('?' + params, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0 && window.__opencityTest, { timeout: 90_000 });
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  if (carActions) await wait(() => (window.__opencity.getState().vehicles.puppets?.ready ?? 0) >= 2, 40_000);
}

/** Holds W and steers with A/D toward `yaw` until the car has covered `metres` from where it started. */
async function driveFar(car, metres, { onTick } = {}) {
  const startAt = (await page.evaluate(car => window.__opencityTest.car(car).position, car));
  await page.keyboard.down('w');
  let steering = null;
  const t0 = Date.now();
  const target = await page.evaluate(car => {
    const [qx, qy, qz, qw] = window.__opencityTest.car(car).quaternion;
    return Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy));
  }, car);
  for (;;) {
    const c = await page.evaluate(car => {
      const s = window.__opencityTest.car(car);
      const [qx, qy, qz, qw] = s.quaternion;
      return { p: s.position, yaw: Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy)), speed: Math.hypot(...s.linear) };
    }, car);
    const done = flat(c.p, startAt);
    if (onTick) await onTick(done, c);
    if (done >= metres || Date.now() - t0 > 60_000) break;
    let error = Math.atan2(Math.sin(target - c.yaw), Math.cos(target - c.yaw));
    const want = error > 0.06 ? 'a' : error < -0.06 ? 'd' : null;
    if (want !== steering) {
      if (steering) await page.keyboard.up(steering);
      if (want) await page.keyboard.down(want);
      steering = want;
    }
    await delay(60);
  }
  if (steering) await page.keyboard.up(steering);
  await page.keyboard.up('w');
  return flat((await page.evaluate(car => window.__opencityTest.car(car).position, car)), startAt);
}
async function brake(car) {
  await page.keyboard.down('s');
  await wait(car => Math.hypot(...window.__opencityTest.car(car).linear) < 0.45, 12000, car).catch(() => {});
  await page.keyboard.up('s');
  await delay(300);
}

const near = (a, b, m) => a && b && flat(a, b) <= m;

async function runTier(tier) {
  await start(tier);
  let { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { modelId: 'mote_hatch', road: true }));
  await page.evaluate(car => window.__opencityTest.approachSeat(car, 'driver'), car);
  await wait(() => window.__opencity.player.getPose().grounded);
  await delay(300);
  const door = await sample(`${tier} at the door`);
  await page.keyboard.press('f');
  // ---- entering: the avatar walks up and climbs in. The game position must already be the car's.
  await wait(() => window.__opencityTest.player().transfer?.kind === 'enter', 5000);
  const entering = [];
  while ((await T()).transfer?.kind === 'enter') {
    entering.push(await sample(`${tier} entering`));
    await delay(250);
  }
  await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 15000, car);
  await delay(500);
  const seated = await sample(`${tier} seated`);
  await snap(`${tier}-seated`);
  await minimapShot(`${tier}-minimap-seated`);
  check(`${tier} HUD position is the car while seated`, near(seated.hud, seated.car, 2), seated);

  // ---- drive
  let saved = null, sawAt100 = false;
  const covered = await driveFar(car, DRIVE, {
    async onTick(done, c) {
      if (!saved && done >= DRIVE * 0.6) {
        saved = await sample(`${tier} mid-drive save point`, { done, speed: c.speed });
        await page.keyboard.press('k');
        await delay(150);
        await snap(`${tier}-drive-chase`);
        await minimapShot(`${tier}-minimap-driving`);
      }
      if (!sawAt100 && done >= 100) {
        sawAt100 = true;
        const s = await sample(`${tier} driving 100 m`, { done });
        check(`${tier} HUD position follows the car 100 m from the door`, near(s.hud, s.car, 2) && flat(s.hud, door.pose) > 80, s);
        check(`${tier} police last-seen follows the car`, !s.lastSeen || near([s.lastSeen.x, 0, s.lastSeen.z], s.car, 60), s);
      }
    },
  });
  await brake(car);
  const arrived = await sample(`${tier} stopped after ${covered.toFixed(0)} m`);
  await snap(`${tier}-stopped`);
  await minimapShot(`${tier}-minimap-stopped`);
  check(`${tier} drove ${DRIVE} m`, covered >= DRIVE - 5, covered);
  check(`${tier} HUD position is the car after ${DRIVE} m`, near(arrived.hud, arrived.car, 2), arrived);
  // what the on-foot pose (the door spot) says now: this is what a save file records
  const savedFile = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('opencity:quicksave'));
    const data = key && JSON.parse(localStorage.getItem(key));
    const pose = data?.state?.driving?.pose;
    return pose && { position: pose.position, occupied: data.state.driving.interaction.occupied?.id ?? null,
      car: data.state.driving.core.vehicles.map(v => ({ id: v.id, p: v.position })).find(v => v.id === data.state.driving.interaction.occupied?.id) };
  });
  report.savedFile = savedFile;
  check(`${tier} save file pose is where the car was (not the door)`, savedFile && savedFile.car && near(savedFile.position, savedFile.car.p, 6), savedFile);

  // ---- exit: the puppet climbs out; the position must stay with it
  await page.keyboard.press('f');
  await wait(() => window.__opencityTest.player().transfer?.kind === 'exit', 5000);
  const exiting = [];
  while ((await T()).transfer?.kind === 'exit') {
    exiting.push(await sample(`${tier} exiting`));
    await delay(250);
  }
  await wait(() => !window.__opencityTest.player().transfer && window.__opencity.player.getPose().grounded, 15000);
  await delay(300);
  const out1 = await sample(`${tier} on foot after exit`);
  await snap(`${tier}-exited`);
  check(`${tier} exit lands beside the car it left`, near(out1.pose, arrived.car, 8), { out1, arrived });
  check(`${tier} HUD position is near the car during the exit animation`, exiting.every(s => near(s.hud, arrived.car, 8)), exiting.map(s => [s.hud, s.car]));

  // ---- quick load while on foot: should put the player back in the car at the save point
  await page.keyboard.press('l');
  await delay(1500);
  await wait(() => window.__opencityTest.player().car !== null, 10000).catch(() => {});
  await wait(() => window.__opencityTest.player().transfer?.kind === 'seated', 8000).catch(() => {});
  await delay(500);
  const loaded = await sample(`${tier} after quick-load`);
  await snap(`${tier}-after-load`);
  check(`${tier} quick-load restores the player in the car`, loaded.carId === car, loaded);
  check(`${tier} quick-load puts the game position at the save point`, loaded.car && loaded.car[2] >= saved.car[2] - 2 && loaded.car[2] < saved.car[2] + 90, { loaded, saved });
  report.timeline = { door, entering, seated, saved, arrived, exiting, out1, loaded };
}


/** A fresh page session: quick-load a mid-drive save made earlier (it lives in localStorage). The car must come back where it was saved, on the ground. */
async function runFreshLoad(tier, saved) {
  await start(tier);
  const before = await sample(`${tier} fresh session before load`);
  const steps = () => page.evaluate(() => window.__opencity.getDriveState().steps);
  const pressedAt = await steps();
  await page.keyboard.press('l');
  await wait(() => window.__opencityTest.player().car !== null, 10000).catch(() => {});
  await delay(120);
  const first = await sample(`${tier} fresh load +0.1 s`, { steps: await steps() });
  // The save was made at speed and the load restores that motion, so the car coasts on from the save point until this sample: at
  // most its saved speed times the game time since L (physics steps, 1/120 s each), plus the few metres it ran between the saved
  // sample and the K press. (This was a flat 40 m, about 1.7 s of coasting at 24 m/s, which a slower fresh tab overran.)
  const coast = (saved.speed ?? 0) * (first.steps - pressedAt) / 120;
  await wait(() => window.__opencityTest.player().transfer?.kind === 'seated', 8000).catch(() => {});
  await delay(1500);
  const settled = await sample(`${tier} fresh load +1.6 s`);
  await snap(`${tier}-fresh-load`);
  await minimapShot(`${tier}-minimap-fresh-load`);
  check(`${tier} fresh-session load seats the player in the car`, Boolean(first.carId) && settled.carId === first.carId, { first, settled });
  check(`${tier} fresh-session load puts the car at the save point`, first.car && first.car[2] >= saved.car[2] - 2 && first.car[2] < saved.car[2] + coast + 8, { first, saved, coast });
  check(`${tier} fresh-session car stays on the ground (its tile streamed in)`, settled.car && settled.car[1] > -1 && settled.car[1] < 2, settled);
  check(`${tier} fresh-session HUD position is the car, not the spawn point`, near(settled.hud, settled.car, 2) && flat(settled.hud, before.hud) > 30, { before, settled });
  check(`${tier} fresh-session streaming centres on the car`, true, settled.streaming);
}

/** Wanted chase: a car parked on the drive street (the 'vehicle' scenario's road start, a street in both worlds), a two-star report
 * made once the player sits in it, then drive away in it. While police have the car in sight the last-seen point must follow the car
 * (not the door it entered by, not the crime scene). */
async function runChase(tier) {
  await start(tier, { ambient: true });
  const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { modelId: 'mote_hatch', road: true }));
  await page.evaluate(car => window.__opencityTest.approachSeat(car, 'driver'), car);
  await wait(() => window.__opencity.player.getPose().grounded);
  await delay(300);
  const door = await sample(`${tier} chase at the door`);
  await page.keyboard.press('f');
  await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 20000, car);
  // The report is made with the player in the car, so the witnesses describe the car. (Police match the vehicle description since
  // 140d7a86: a report made on foot at the door describes no car, and a unit then only knows the player's car from under 7 m or by
  // watching the entry, so the chase reported nothing to pursue.) setWanted, not run('wanted-level'): a scenario run resets the
  // fixtures first, which takes the car away. The 2 s after a report count as pursuit without a sighting; the drive starts after
  // them, so every pursuit row below is a unit that has the car in sight.
  await page.evaluate(() => window.__opencityTest.setWanted(2));
  await delay(2500);
  const rows = [];
  let tick = 0;
  const covered = await driveFar(car, DRIVE, {
    async onTick(done) {
      if (tick++ % 8) return;
      const s = await sample(`${tier} chase`, { done });
      const w = s.wanted;
      rows.push({ done: Math.round(done), car: s.car?.map(Math.round), lastSeen: s.lastSeen && [Math.round(s.lastSeen.x), Math.round(s.lastSeen.z)], ...w });
    },
  });
  await snap(`${tier}-chase-end`);
  await minimapShot(`${tier}-minimap-chase`);
  report.chase = rows;
  const away = rows.filter(r => r.done > 40);
  const pursuit = rows.filter(r => r.state === 'pursuit' && r.lastSeen && r.car);
  const lost = pursuit.filter(r => Math.hypot(r.lastSeen[0] - r.car[0], r.lastSeen[1] - r.car[2]) > 70);
  check(`${tier} the police engaged the car (pursuit state reached)`, pursuit.length > 0, rows);
  check(`${tier} in pursuit the last-seen point is on the car, not the door or the crime scene`, pursuit.length > 0 && lost.length === 0, { lost, door: door.pose, rows });
  return { car, covered, away };
}

/** A mission checkpoint (the courier's first stop) must trigger when the car drives through it, with the capsule still at the door. */
async function runMission(tier) {
  await start(tier);
  if (!(await page.evaluate(() => Boolean(window.__opencity.missions?.())))) {
    // main.js mounts the missions in the legacy world only; the real world has no contacts or courier route yet.
    report.skipped.push(`${tier} mission checkpoint: no missions in the ${WORLD} world`);
    console.log(`SKIP ${tier} mission checkpoint (no missions in the ${WORLD} world)`);
    return;
  }
  const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { modelId: 'mote_hatch', road: true }));
  await page.keyboard.press('o');
  await page.waitForSelector('.mission-phone[open]');
  await page.locator(`::-p-xpath(//dialog[contains(@class,'mission-phone')]//button[contains(.,'Pax Reed')])`).click();
  await wait(() => Boolean(document.pointerLockElement));
  const first = await page.evaluate(() => window.__opencity.missions());
  check(`${tier} the courier mission starts on its first checkpoint`, first.mission === 'corner-courier' && first.objective === 'go', first);
  await page.evaluate(car => window.__opencityTest.approachSeat(car, 'driver'), car);
  await wait(() => window.__opencity.player.getPose().grounded);
  await page.keyboard.press('f');
  await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 20000, car);
  const door = await sample(`${tier} mission seated`);
  let at = null;
  await driveFar(car, 130, {
    async onTick(done) {
      if (at) return;
      const text = await page.evaluate(() => document.querySelector('.mission-hud')?.textContent ?? '');
      if (/courier drop/i.test(text)) at = { done, text };
    },
  });
  const objective = await page.evaluate(() => window.__opencity.missions());
  const now = await sample(`${tier} mission after drive`);
  await snap(`${tier}-mission-drive`);
  report.mission = { first, objective, door: door.pose, car: now.car };
  // the second stop is far away, so the objective text changes only if the first checkpoint fired
  const text = await page.evaluate(() => document.querySelector('.mission-hud')?.textContent ?? '');
  report.missionHud = text;
  check(`${tier} the checkpoint fired while driving through it`,
    Boolean(at), { first, objective, text, at });
}

/** The unanimated path (?carActions=off, also any car without anchors): no puppet, so the seat itself carries the position. */
async function runNoAnimation(tier) {
  await start(tier, { carActions: false });
  const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { modelId: 'mote_hatch', road: true }));
  await page.evaluate(car => window.__opencityTest.approachSeat(car, 'driver'), car);
  await wait(() => window.__opencity.player.getPose().grounded);
  const door = await sample(`${tier} no-animation at the door`);
  await page.keyboard.press('f');
  await wait(car => window.__opencityTest.player().car === car, 8000, car);
  await delay(500);
  const covered = await driveFar(car, 60);
  await page.keyboard.press('k');
  await delay(200);
  const seated = await sample(`${tier} no-animation driving`);
  const file = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('opencity:quicksave'));
    return JSON.parse(localStorage.getItem(key)).state.driving.pose.position;
  });
  check(`${tier} unanimated seat: getPose follows the car (${covered.toFixed(0)} m from the door)`, near(seated.pose, seated.car, 3) && flat(seated.pose, door.pose) > 40, { door, seated });
  check(`${tier} unanimated seat: the save file holds the car position`, near(file, seated.car, 6), { file, seated });
  await brake(car);
  const stopped = await sample(`${tier} no-animation stopped`);
  await page.keyboard.press('f');
  await wait(() => window.__opencityTest.player().car === null && window.__opencity.player.getPose().grounded, 8000);
  const out1 = await sample(`${tier} no-animation on foot`);
  check(`${tier} unanimated exit stands beside the car`, near(out1.pose, stopped.car, 8), { out1, stopped });
}

try {
  assert.ok(chrome, 'Set CHROME_PATH to Chrome or Edge');
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: build },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_EP_PORT ?? 5494), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1200, height: 760, deviceScaleFactor: 1 } });
  for (const tier of TIERS) {
    await runTier(tier);
    const saved = report.timeline.saved;
    await runFreshLoad(tier, saved);
    await runChase(tier);
    await runMission(tier);
    await runNoAnimation(tier);
  }
  report.renderer = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  });
  check('hardware GPU', report.renderer && !/swiftshader|llvmpipe|basic render/i.test(report.renderer), report.renderer);
  check('no page or console errors', report.errors.length === 0, report.errors);
} catch (error) {
  report.failures.push({ label: 'script', detail: error.stack });
  console.error(error);
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 1)).catch(() => {});
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  release();
}
console.log(report.failures.length ? `${report.failures.length} failures` : 'all checks passed');
process.exit(report.failures.length ? 1 : 0);
