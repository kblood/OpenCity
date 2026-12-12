// Player-view crash smoke: boots the real game at its default quality (unless --quality=), takes a car with the F key and drives it
// with held W/A/S/D key events into a parked car, a wall, a moving traffic car and a parked truck. Nothing is teleported or launched
// during a run: setup places the cars at rest, then the keys do the driving. Screenshots come from the normal chase camera before and
// after each hit, plus orbit views (the game's own mouse-look) of both cars. It also checks S: brake, then reverse; W brakes reversing.
//   OPENCITY_SMOKE_GPU=1 node scripts/player-crash-smoke.mjs [--cases=parked,corner,wall,traffic,truck,reverse,roof,roof-all]
//     [--speeds=40,70] [--quality=medium] [--physics=jolt|cannon] [--trafficAt=highway] [--tag=name]
// Needs a dist/ build (or OPENCITY_CRASH_DIST=<private build dir>, which skips the lock). Holds .build-lock otherwise.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { WORLD } from './lib/world.mjs';
import { waitForBoot } from './lib/boot.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const cases = arg('cases', 'parked,corner,wall,traffic,truck,reverse').split(',');
const speeds = arg('speeds', '40,70').split(',').map(Number);
const quality = arg('quality', '');
const backend = arg('physics', process.env.OPENCITY_PHYSICS ?? '');
// R7-8b: a real-world run gets its own folder (world-matrix runs both worlds; the second report used to overwrite the first).
const tag = arg('tag', [quality || 'default', backend || 'jolt', ...(WORLD === 'legacy' ? [] : [WORLD])].join('-'));
const out = resolve(root, 'test-results/player-crash', tag);
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const visualMode = arg('carVisual');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
const dist = process.env.OPENCITY_CRASH_DIST;
const report = { renderer: hardware ? 'hardware' : 'swiftshader', quality: quality || 'default', backend: backend || 'jolt',
  visualMode: visualMode ?? 'catalog', damageRig: arg('damageRig', 'default'), runs: [], errors: [] };
const sleep = ms => new Promise(done => setTimeout(done, ms));
let server, browser, page, unlock = () => {};

const wait = (predicate, ...args) => page.waitForFunction(predicate, { polling: 80, timeout: 40_000 }, ...args)
  .catch(error => { throw new Error(`${error.message} waiting for ${String(predicate).slice(0, 90)}`); });
// On a failed case: where the player and their car are, and a screenshot.
async function failure(name, error) {
  // What stood within 9 m of the player when it failed (parked, fixture and traffic cars): a run stopped short names what stopped it.
  const state = await page.evaluate(() => {
    const p = window.__opencityTest.player(), O = window.__opencity, at = p.position ?? [0, 0, 0];
    const r = v => Math.round(v * 10) / 10, near = ([x, , z]) => Math.hypot(x - at[0], z - at[2]) < 9;
    const traffic = new Set(O.life.getState().cars.map(c => c.id));
    const nearby = [...O.getState().vehicles.cars.filter(c => c.id !== p.car && !traffic.has(c.id) && near(c.position)).map(c => `${c.id}/${c.modelId}@${r(c.position[0])},${r(c.position[2])}`),
      ...O.life.getState().cars.filter(c => near(c.position)).map(c => `${c.id}/traffic@${r(c.position[0])},${r(c.position[2])}`)];
    return { car: p.car, entry: p.entry, message: p.message, position: p.position?.map(r), dead: p.dead, nearby };
  }).catch(e => e.message);
  await page.screenshot({ path: resolve(out, `${name}-FAILED.png`) }).catch(() => {});
  return `${error.message} | player ${JSON.stringify(state)}`;
}
const frames = async count => {
  const start = await page.evaluate(() => window.__opencity.getFrameCount());
  await wait((start, count) => window.__opencity.getFrameCount() >= start + count, start, count);
};
const T = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
const car = id => T('car', id);
const shot = async (name, run) => {
  const path = resolve(out, `${name}.png`);
  await page.screenshot({ path });
  (run.screenshots ??= []).push(path);
  (run.screenshotFrames ??= {})[name] = await page.evaluate(() => window.__opencity.getFrameCount());
};

// Held keys. Puppeteer key events go through the page's keydown/keyup listeners like a real keyboard.
const held = new Set();
async function hold(code, on) {
  if (on === held.has(code)) return;
  if (on) { held.add(code); await page.keyboard.down(code); } else { held.delete(code); await page.keyboard.up(code); }
}
async function releaseAll() { for (const code of [...held]) await hold(code, false); }
async function tap(code) { await page.keyboard.down(code); await sleep(90); await page.keyboard.up(code); }

const yawOf = ([x, y, z, w]) => Math.atan2(2 * (w * y + x * z), 1 - 2 * (y * y + x * x));
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const speedOf = state => Math.hypot(state.linear[0], state.linear[2]);

async function installLog() {
  await page.evaluate(() => {
    window.__crash = [];
    for (const name of ['vehicle:impact', 'vehicle:crumple', 'vehicle:damaged', 'damage:glass', 'damage:lamp', 'damage:part-detached']) {
      window.__opencity.on(name, detail => window.__crash.push({ event: name, frame: window.__opencity.getFrameCount(), id: detail.id, speed: detail.speed, deltaV: detail.deltaV,
        damage: detail.damage, zone: detail.zone, crash: detail.crash, other: detail.other?.userData?.vehicleId ?? detail.other?.userData?.surface ?? null,
        localPoint: detail.localPoint?.map(v => Math.round(v * 100) / 100), localNormal: detail.localNormal?.map(v => Math.round(v * 100) / 100), part: detail.part, state: detail.state,
        // The other car's own speed as the contact is reported (a rear hit on moving traffic: was it still at speed?).
        otherKmh: name === 'vehicle:impact' && detail.other?.userData?.vehicleId ? (state => state && Math.round(Math.hypot(state.linear[0], state.linear[2]) * 36) / 10)(window.__opencityTest.car(detail.other.userData.vehicleId)) : undefined }));
    }
  });
}

// Take the car with the real F key from beside its driver door.
async function takeCar(id) {
  // Still seated from the previous case (its car was replaced by the new scenario): leave it with F first.
  if (await page.evaluate(() => window.__opencityTest.player().car)) {
    await tap('KeyF');
    await wait(() => !window.__opencityTest.player().car).catch(() => {});
    await sleep(600);
  }
  await T('approachSeat', id, 'driver');
  // A player presses F once the entry prompt shows (right after a teleport the game has not offered the door yet).
  await page.waitForFunction(() => document.getElementById('vehicle-prompt')?.hidden === false,
    { polling: 80, timeout: 3000 }).catch(() => {});
  await frames(4);
  // Like a player: click back into the game if the pointer lock (and with it the input) was lost, then press F. Logged per try.
  for (let attempt = 0; attempt < 4; attempt++) {
    const before = await page.evaluate(() => ({ locked: Boolean(document.pointerLockElement), paused: Boolean(document.querySelector('dialog[open]')),
      hud: document.getElementById('vehicle-prompt')?.hidden === false }));
    if (!before.locked) {
      await page.click('#capture').catch(() => {});
      await wait(() => Boolean(document.pointerLockElement)).catch(() => {});
      await frames(4);
    }
    await tap('KeyF');
    const entered = await page.waitForFunction(id => window.__opencityTest.player().car === id, { polling: 80, timeout: 4000 }, id).then(() => true, () => false);
    (report.entries ??= []).push({ id, attempt, ...before, entered });
    if (entered) break;
  }
  await wait(id => window.__opencityTest.player().car === id, id);
  await wait(() => {
    const { transfer } = window.__opencityTest.player();
    return !transfer || transfer.kind === 'seated';
  });
}

// Drive at `target` (world [x, z]) with W and A/D, aiming the nose at it, until `speedKmh` is reached, then keep W held (a player
// floors it) until the first impact or `limitS`. Returns the speed at contact and the contact frames.
async function driveInto(id, target, speedKmh, { limitS = 14, impactOn = () => true, refresh } = {}) {
  const start = Date.now();
  let impact = null, peak = 0, last;
  await page.evaluate(() => { window.__crash.length = 0; });
  await hold('KeyW', true);
  while (Date.now() - start < limitS * 1000) {
    const state = await car(id);
    last = state;
    const speed = speedOf(state) * 3.6;
    peak = Math.max(peak, speed);
    if (refresh) target = await refresh();
    const [tx, tz] = target;
    const error = wrap(Math.atan2(tx - state.position[0], tz - state.position[2]) - yawOf(state.quaternion));
    // Steering: A turns left (positive yaw), D right; small dead band.
    await hold('KeyA', error > 0.04);
    await hold('KeyD', error < -0.04);
    // Throttle management: hold the target speed (W off above it).
    await hold('KeyW', speed < speedKmh);
    const log = (await page.evaluate(id => window.__crash.filter(item => item.event === 'vehicle:impact' && item.id === id), id)).filter(impactOn);
    if (log.length) { impact = { speedKmh: Math.round(log[0].speed * 3.6), at: (Date.now() - start) / 1000, log: log[0] }; break; }
    await sleep(30);
  }
  await releaseAll();
  return { impact, peakKmh: Math.round(peak), last };
}

// Mouse-look orbit around the current car (chase camera yaw), then a screenshot. Pointer lock is held by the page click.
async function orbit(name, run, dx) {
  await page.mouse.move(640, 400);
  for (let i = 0; i < 12; i++) await page.evaluate(dx => document.dispatchEvent(new MouseEvent('mousemove', { movementX: dx / 12, movementY: 0 })), dx);
  await frames(6);
  await shot(name, run);
}

async function inspect(id) {
  return page.evaluate(id => {
    const test = window.__opencityTest;
    const state = test.car(id);
    return state && { id, modelId: state.modelId, health: Math.round(state.health * 1000) / 1000, zones: state.zones,
      position: state.position.map(v => Math.round(v * 100) / 100), lod: test.visualLod(id), stats: test.visualStats(id) ?? null,
      dent: test.dentField(id) ?? null };
  }, id);
}

async function boot() {
  const url = new URL(`?test=1&debug=1${arg('ambient', 'on') === 'off' ? '&ambient=off' : ''}&world=${WORLD}`, server.resolvedUrls.local[0]);
  for (const key of ['damageRig', 'carVisual', 'farGlass', 'carMaterials']) if (arg(key)) url.searchParams.set(key, arg(key));
  if (quality) url.searchParams.set('quality', quality);
  if (backend) url.searchParams.set('physics', backend);
  await page.goto(url.href);
  await waitForBoot(page);
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await installLog();
  report.bootQuality = await page.evaluate(() => document.getElementById('quality')?.textContent);
  report.webglRenderer = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  });
  report.backend = await page.$eval('#physics-backend', element => element.value);
  if (hardware) assert.ok(report.webglRenderer && !/swiftshader|llvmpipe|software/i.test(report.webglRenderer), 'Hardware WebGL required');
}

// A parked car side-on on the plaza; the player's car 22 m off, nose towards its doors. The target stands at dz -2: at dz +4 (the old spot)
// its tail ran through the market kiosk's wall, so the cannon world threw it into the floor (32 m/s impact, wrecked and sunk 0.4 m before
// the first key press) and Jolt shoved it out of the kiosk.
async function parkedCase(speedKmh, { modelId = 'mote_hatch', targetModel = 'vireo_coupe', name = 'parked', aimX = 0, targetYaw = Math.PI / 2 } = {}) {
  const run = { case: name, speedKmh };
  report.runs.push(run);
  // The parked target 22 m ahead of the rammer, as the old [0, -2] / [0, -24] (R7-8b): on a line out of the yard with nothing on the
  // run-up and pavement under the target (runway 'park'). The old line ran across the real city's yard street, where ambient
  // traffic drove into the target and the rammer, and past its street trees.
  const line = await T('runway', { kind: 'park' });
  assert.ok(line, 'no clear run-up to a parked car out of the yard');
  const { heading: [hx, hz], side, back } = line;
  const along = (ahead, right = side) => [hx * ahead + hz * right, hz * ahead - hx * right];
  const yaw = Math.atan2(hx, hz);
  run.line = line;
  const { cars: [target, mine] } = await T('run', 'vehicle-crash', {
    cars: [{ modelId: targetModel, at: along(back + 22), yaw: yaw + targetYaw }, { modelId, at: along(back), yaw }], watch: along(back + 1, side - 5),
    // A line that starts off the pavement crosses a street (legacy: the plaza's west street): its lanes close for the run, or passing
    // traffic meets the player's car in the run-up (legacy parked-40 hit a traffic car 4 m from the start at 12 km/h).
    closeRoads: !line.level });
  await takeCar(mine);
  const [tx, , tz] = (await car(target)).position;
  await frames(10);
  await shot(`${name}-${speedKmh}-before`, run);
  await closeup(`${name}-${speedKmh}-before-closeup-target`, run, target, [1, 0], -2.1);
  await closeup(`${name}-${speedKmh}-before-closeup-mine`, run, mine, [0, 1], -2.1);
  const drive = await driveInto(mine, [tx + hz * aimX, tz - hx * aimX], speedKmh, { impactOn: item => item.other === target });
  run.drive = { peakKmh: drive.peakKmh, impact: drive.impact };
  await aftermath(run, `${name}-${speedKmh}`, mine, target);
  return run;
}

async function closeup(name, run, id, [right, forward], offset, hide) {
  const { position: [x, y, z], quaternion } = await car(id);
  const yaw = yawOf(quaternion), fx = Math.sin(yaw), fz = Math.cos(yaw);
  const dx = right * fz + forward * fx, dz = forward * fz - right * fx;
  const reach = right ? 4.1 : 4.4, focus = right ? 0.7 : 1.4;
  if (hide) await T('setHidden', hide, true);
  try {
    await T('lookAt', [x + dx * reach - dz * offset, y + 1.6, z + dz * reach + dx * offset],
      [x + dx * focus, y + 0.5, z + dz * focus]);
    await frames(6);
    await shot(name, run);
  } finally {
    if (hide) await T('setHidden', hide, false);
    await T('clearLookAt');
  }
}

// "From every angle": the rammer and the rammed car hide each other's damaged panels from the chase and low side views. Like a player,
// back off with the real S key until the cars stand clear, then photograph each damaged face from the gap between them, from above it,
// and the pair from a high 3/4 on both sides. `wall` is the rammer's heading when it hit a wall (no second car).
async function separatedViews(run, name, mine, target, { wall } = {}) {
  const apart = Number(arg('apartM', run.case === 'truck' ? '10.5' : '8.5'));
  const start = (await car(mine)).position;
  const separation = async () => {
    const a = (await car(mine)).position;
    if (target) { const b = (await car(target))?.position ?? a; return Math.hypot(a[0] - b[0], a[2] - b[2]); }
    return Math.hypot(a[0] - start[0], a[2] - start[2]) * apart / 7;
  };
  const t0 = Date.now();
  let backed = await separation();
  if (backed < apart) {
    await hold('KeyS', true);
    while (backed < apart && Date.now() - t0 < 5000) { await sleep(100); backed = await separation(); }
    await hold('KeyS', false);
    await hold('KeyW', true); // a player taps W to brake a reversing car (W brakes while moving backwards)
    await sleep(500);
    await hold('KeyW', false);
  }
  await sleep(800);
  const m = (await car(mine)).position;
  const t = target ? (await car(target))?.position : null;
  const yaw = yawOf((await car(mine)).quaternion);
  let dx, dz;
  if (t) { dx = t[0] - m[0]; dz = t[2] - m[2]; } else { dx = wall?.[0] ?? Math.sin(yaw); dz = wall?.[1] ?? Math.cos(yaw); }
  const length = Math.hypot(dx, dz) || 1;
  dx /= length; dz /= length;
  const sx = -dz, sz = dx; // 90° to the line between the cars
  const separationM = t ? Math.hypot(m[0] - t[0], m[2] - t[2]) : null;
  run.apart = { apartM: apart, separationM: separationM && Math.round(separationM * 100) / 100, reversedM: Math.round(Math.hypot(m[0] - start[0], m[2] - start[2]) * 100) / 100 };
  const view = async (label, eye, at) => {
    try {
      await T('lookAt', eye, at);
      await frames(8);
      await shot(`${name}-sep-${label}`, run);
    } finally { await T('clearLookAt'); }
  };
  const mineNose = [m[0] + dx * 2.2, m[1] + 0.6, m[2] + dz * 2.2];
  // The rammer's nose, from the gap in front of it, from above, and from a high side 3/4.
  await view('mine-face', [m[0] + dx * 6.2 - sx * 1.4, m[1] + 2.0, m[2] + dz * 6.2 - sz * 1.4], mineNose);
  await view('mine-high', [m[0] + dx * 4.6 + sx * 1.0, m[1] + 5.6, m[2] + dz * 4.6 + sz * 1.0], mineNose);
  // Diagonals from the gap show the panel's concavity in raking light better than a head-on view.
  await view('mine-diag-left', [m[0] + dx * 5.0 + sx * 3.2, m[1] + 1.7, m[2] + dz * 5.0 + sz * 3.2], mineNose);
  await view('mine-diag-right', [m[0] + dx * 5.0 - sx * 3.2, m[1] + 1.7, m[2] + dz * 5.0 - sz * 3.2], mineNose);
  if (t) {
    const hit = [t[0] - dx * 1.0, t[1] + 0.7, t[2] - dz * 1.0];
    // The rammed car's panel that faces the rammer: from the gap, from above, and from a high 3/4.
    await view('target-face', [t[0] - dx * 6.0 + sx * 1.4, t[1] + 2.0, t[2] - dz * 6.0 + sz * 1.4], hit);
    await view('target-high', [t[0] - dx * 4.4 - sx * 1.0, t[1] + 5.6, t[2] - dz * 4.4 - sz * 1.0], hit);
    await view('target-diag-left', [t[0] - dx * 5.0 + sx * 3.2, t[1] + 1.7, t[2] - dz * 5.0 + sz * 3.2], hit);
    await view('target-diag-right', [t[0] - dx * 5.0 - sx * 3.2, t[1] + 1.7, t[2] - dz * 5.0 - sz * 3.2], hit);
    const mid = [(m[0] + t[0]) / 2, (m[1] + t[1]) / 2, (m[2] + t[2]) / 2];
    await view('overview-a', [mid[0] + sx * 8.5, mid[1] + 8.5, mid[2] + sz * 8.5], [mid[0], mid[1] + 0.5, mid[2]]);
    await view('overview-b', [mid[0] - sx * 8.5, mid[1] + 8.5, mid[2] - sz * 8.5], [mid[0], mid[1] + 0.5, mid[2]]);
  }
}

// Every damaged corner as a driver or a passer-by sees it: the car's own frame (x right, y up, z forward), so a struck car that drives
// on (a highway rear hit) stays in shot. Six views a car: the four 3/4 quarters at 5.6 m, the nose and the tail at 6.5 m.
const QUARTERS = {
  'front-left': [[-3.6, 2.0, 4.4], [-0.5, 0.6, 1.6]], 'front-right': [[3.6, 2.0, 4.4], [0.5, 0.6, 1.6]],
  'rear-left': [[-3.6, 2.0, -4.4], [-0.5, 0.6, -1.6]], 'rear-right': [[3.6, 2.0, -4.4], [0.5, 0.6, -1.6]],
  front: [[0.8, 2.0, 6.5], [0, 0.6, 2]], rear: [[0.8, 2.0, -6.5], [0, 0.6, -2]],
};
async function quarterViews(run, name, cars) {
  for (const [who, id] of Object.entries(cars)) {
    if (!id) continue;
    for (const [label, [eye, at]] of Object.entries(QUARTERS)) {
      if (!await car(id)) break;
      try {
        await T('followCar', id, eye, at);
        await frames(6);
        await shot(`${name}-quarter-${who}-${label}`, run);
      } finally { await T('clearLookAt'); }
    }
  }
}

// After a hit: let things settle and photograph both cars through the chase camera, mouse-look orbits and close-ups.
async function aftermath(run, name, mine, target, { wallHeading } = {}) {
  const quarters = arg('quarters', 'on') !== 'off';
  // A struck car that is still rolling (traffic) is photographed first, before it drives out of range; the rest after things settle.
  const rolling = run.case === 'traffic';
  if (quarters && rolling) { await sleep(500); await quarterViews(run, name, { target, mine }); }
  await sleep(rolling ? 2000 : 2500);
  const log = await page.evaluate(() => window.__crash.slice());
  run.events = log.filter(item => item.event !== 'vehicle:impact').slice(0, 24);
  run.crumples = log.filter(item => item.event === 'vehicle:crumple').length;
  // M1-E: what the hit did to the materials (strokes painted into the wear field, uploads, glass, bakes); null when off.
  run.materials = await page.evaluate(() => window.__opencityTest.vehicleMaterials?.() ?? null);
  if (target) {
    const a = (await car(mine)).position, b = (await car(target)).position;
    run.separationM = Math.round(Math.hypot(a[0] - b[0], a[2] - b[2]) * 100) / 100;
    run.targetLift = Math.round((b[1] - a[1]) * 100) / 100;
  }
  await frames(4);
  await shot(`${name}-after-chase`, run);
  await orbit(`${name}-after-orbit-left`, run, -420);
  await orbit(`${name}-after-orbit-right`, run, 840);
  await orbit(`${name}-after-orbit-front`, run, 480);
  if (target) {
    const contact = log.find(item => item.event === 'vehicle:crumple' && item.id === target && item.other === mine);
    const outward = run.case === 'traffic' || run.case === 'rear' ? [0, -1] : run.case === 'headon' ? [0, 1]
      : [Math.sign(contact?.localPoint?.[0] ?? 1) || 1, 0];
    await closeup(`${name}-closeup-target`, run, target, outward, -2.1, mine);
    await closeup(`${name}-closeup-target-opposite`, run, target, outward, 2.1, mine);
  }
  await closeup(`${name}-closeup-mine`, run, mine, [0, 1], -2.1, target);
  if (target) await closeup(`${name}-closeup-mine-opposite`, run, mine, [0, 1], 2.1, target);
  if (arg('separate', 'on') !== 'off') await separatedViews(run, name, mine, target, { wall: wallHeading });
  // With the cars apart: every corner of each, in its own frame.
  if (quarters && !rolling) await quarterViews(run, name, { mine, target });
  // The probes flush pending dent jobs. Photograph the live result before calling either probe.
  run.mine = await inspect(mine);
  if (target) run.target = await inspect(target);
  const dent = item => item?.dent ? `${item.dent.vertices} v / ${item.dent.peak} m` : 'none';
  console.log(`${name}: impact ${run.drive?.impact?.speedKmh ?? '-'} km/h (peak ${run.drive?.peakKmh}), crumples ${run.crumples}, ` +
    `sep ${run.separationM ?? '-'} m lift ${run.targetLift ?? '-'}, mine ${dent(run.mine)}, target ${dent(run.target)}`);
  assert.ok(run.drive?.impact, `${name}: the driver missed the intended target`);
  assert.ok(run.mine?.dent?.vertices > 0 && (!target || run.target?.dent?.vertices > 0), `${name}: impact left no deformed vertices`);
  if (visualMode === 'raw') {
    for (const { modelId } of [run.mine, run.target].filter(Boolean)) {
      assert.ok(report.rawModels.includes(modelId), `${name}: did not load the raw ${modelId} GLB`);
    }
  }
}

// Drive across the yard into the first building wall beyond it.
async function wallCase(speedKmh, attempt = 0) {
  const name = `wall-${speedKmh}`;
  const run = { case: 'wall', speedKmh };
  report.runs.push(run);
  const plaza = await T('plaza');
  // A line out of the yard (north first, then east, south, west, at a few offsets to the side) whose first obstacle at bumper
  // height is a building wall 56 m or more from the start, 26 m behind the yard (runway 'wall'). R7-8b: the old search looked for a
  // block building north of the plaza at single points; the real city's buildings are all sites, and its line ran into a street
  // tree 10 m after the start (a trunk between two of the points). The retry after traffic got in the way takes the next line.
  const line = await T('runway', { kind: 'wall', skip: attempt });
  assert.ok(line, 'no wall with a clear run-up out of the yard');
  const { heading: [hx, hz], side } = line;
  // Yard offsets [dx, dz] `ahead` metres along the line and `right` metres to its right.
  const along = (ahead, right = side) => [hx * ahead + hz * right, hz * ahead - hx * right];
  const { cars: [mine] } = await T('run', 'vehicle-crash', { cars: [{ modelId: 'mote_hatch', at: along(-26), yaw: Math.atan2(hx, hz) }],
    watch: along(-29, side - 5), clear: [along(line.wall)],
    // A 56 m run-up to a wall leaves the yard across a street (legacy: both lines crossed the plaza's east street and met traffic on it).
    closeRoads: true });
  await takeCar(mine);
  await frames(10);
  await shot(`${name}-before`, run);
  const [tx, tz] = along(line.wall + 5);
  const target = [plaza[0] + tx, plaza[2] + tz];
  run.line = line;
  run.wallZ = line.wall; // metres ahead of the yard centre along the line
  const drive = await driveInto(mine, target, speedKmh, { limitS: 20, impactOn: item => item.other === 'concrete' });
  run.drive = { peakKmh: drive.peakKmh, impact: drive.impact };
  const [mx, , mz] = (await car(mine)).position;
  run.stoppedAtWall = (mx - plaza[0]) * hx + (mz - plaza[2]) * hz < line.wall + 0.2;
  // Where the car was when the impact registered: at the wall (its centre about half a car length short of the face), not on
  // something it met on the way, which also reports as 'concrete'.
  if (drive.impact) {
    const [ix, , iz] = drive.last.position;
    run.impactAhead = Math.round(((ix - plaza[0]) * hx + (iz - plaza[2]) * hz) * 10) / 10;
    assert.ok(run.impactAhead > line.wall - 4, `${name}: the car hit something ${(line.wall - run.impactAhead).toFixed(1)} m before the wall`);
  }
  await aftermath(run, name, mine, null, { wallHeading: [hx, hz] });
  return run;
}

// A moving traffic car: rear-end it on its lane at the test speed.
async function trafficCase(speedKmh) {
  const name = `traffic-${speedKmh}`;
  const run = { case: 'traffic', speedKmh };
  report.runs.push(run);
  const gap = Number(arg('trafficGap', '34'));
  assert.ok(Number.isFinite(gap) && gap >= 8, 'Traffic gap must be at least 8 metres');
  const trafficSpeed = Number(arg('trafficSpeed', '8'));
  // The entry animation takes a couple of seconds, and the traffic car often reaches its stop line meanwhile. `--movingTarget=<km/h>`
  // repeats the setup (as a player would walk to another car) until the lead car is still rolling at least that fast once the player sits.
  const needKmh = Number(arg('movingTarget', '0'));
  // `--trafficAt=highway`: the lead car cruises the Outer Reach's long east straight (no junction to brake for), so the rear hit
  // lands on a car still at speed. Chase it with `--speeds` above its cruise (about 80-100 km/h).
  const trafficAt = arg('trafficAt');
  let setup, traffic, mine;
  for (let attempt = 0; attempt < (needKmh ? 8 : 1); attempt++) {
    setup = await T('run', 'traffic-crash', { role: 'victim', gap, speed: trafficSpeed, testModel: 'mote_hatch',
      ...(trafficAt ? { at: trafficAt === 'highway' ? 'highway' : trafficAt.split(':').map(Number) } : {}) });
    ({ traffic, other: mine } = setup);
    await takeCar(mine);
    await frames(6);
    const rolling = speedOf(await car(traffic)) * 3.6;
    (run.setupAttempts ??= []).push(Math.round(rolling * 10) / 10);
    if (rolling >= needKmh) break;
  }
  assert.ok(speedOf(await car(traffic)) * 3.6 >= needKmh, `no setup left the lead car rolling at ${needKmh} km/h: ${run.setupAttempts}`);
  await shot(`${name}-before`, run);
  let target = await car(traffic);
  let approachSpeed = speedOf(target);
  const approach = run.approach = [];
  const approachStart = Date.now();
  let lastSample = null;
  // On the highway a player hits whichever car is ahead of them: the lead, or ambient traffic it is catching up with.
  const struck = item => trafficAt === 'highway' ? typeof item.other === 'string' && item.other.startsWith('traffic-') && item.other !== mine
    : item.other === traffic;
  const drive = await driveInto(mine, [target.position[0], target.position[2]], speedKmh, { limitS: 24, impactOn: struck,
    refresh: async () => {
      approachSpeed = speedOf(target);
      const fresh = await car(traffic);
      // A lead car that leaves the traffic range is despawned: chasing its last position would drive into the barrier.
      if (!fresh) throw new Error(`the lead car ${traffic} despawned during the chase`);
      target = fresh;
      const me = await car(mine);
      lastSample = { mineKmh: speedOf(me) * 3.6, targetKmh: speedOf(target) * 3.6 };
      if (approach.length === 0 || Date.now() - approachStart - approach.at(-1).ms > 400) {
        approach.push({ ms: Date.now() - approachStart, mineKmh: Math.round(speedOf(me) * 36) / 10, targetKmh: Math.round(speedOf(target) * 36) / 10,
          gapM: Math.round(Math.hypot(me.position[0] - target.position[0], me.position[2] - target.position[2]) * 10) / 10 });
      }
      return [target.position[0], target.position[2]];
    } });
  run.targetKmhBeforeImpact = Math.round(approachSpeed * 36) / 10;
  // Closing speed at contact: both cars' speeds at the last sample before the impact (about 30 ms apart).
  if (drive.impact && lastSample) {
    run.lastSampleKmh = { mine: Math.round(lastSample.mineKmh * 10) / 10, target: Math.round(lastSample.targetKmh * 10) / 10 };
    run.closingKmh = Math.round((lastSample.mineKmh - lastSample.targetKmh) * 10) / 10;
  }
  console.log(`${name}: target travelling at ${run.targetKmhBeforeImpact} km/h at the last pre-impact sample, closing ${run.closingKmh ?? '-'} km/h`);
  run.drive = { peakKmh: drive.peakKmh, impact: drive.impact };
  run.trafficId = drive.impact?.log.other ?? traffic;
  if (drive.impact) {
    // The contact's normal speed is the closing speed at impact; otherKmh the struck car's speed in that step.
    run.contact = { closingKmh: Math.round(drive.impact.log.speed * 36) / 10, struckKmh: drive.impact.log.otherKmh, struck: drive.impact.log.other };
    console.log(`${name}: struck ${run.contact.struck} (${run.contact.struckKmh} km/h) closing at ${run.contact.closingKmh} km/h`);
  }
  await aftermath(run, name, mine, run.trafficId);
  return run;
}

// S brakes, then reverses; W brakes a reversing car.
async function reverseCase() {
  const run = { case: 'reverse' };
  report.runs.push(run);
  const { cars: [mine] } = await T('run', 'vehicle-crash', { cars: [{ modelId: 'mote_hatch', at: [0, -24], yaw: 0 }], watch: [-5, -27] });
  await takeCar(mine);
  await hold('KeyW', true);
  const until = Date.now() + 8000;
  let state;
  while (Date.now() < until) { state = await car(mine); if (speedOf(state) * 3.6 > 30) break; await sleep(40); }
  await hold('KeyW', false);
  const signed = s => s.speed;
  run.cruiseKmh = Math.round(signed(await car(mine)) * 3.6);
  await hold('KeyS', true);
  const trace = [];
  const t0 = Date.now();
  // Hold S through the stop and into reverse, then let go once it backs up at ~11 km/h (before it reaches anything behind it).
  while (Date.now() - t0 < 6000) {
    state = await car(mine);
    trace.push({ t: (Date.now() - t0) / 1000, speed: Math.round(state.speed * 100) / 100, gear: state.controls?.gear, brake: state.controls?.brake });
    if (state.speed < -3) break;
    await sleep(100);
  }
  run.sTrace = trace.filter((_, i) => i % 2 === 0 || i === trace.length - 1);
  run.minSpeed = Math.min(...trace.map(item => item.speed));
  run.braked = trace.some(item => item.brake === 1 && item.speed > 1);
  run.reversed = run.minSpeed < -1.5;
  await shot('reverse-holding-s', run);
  await hold('KeyS', false);
  await hold('KeyW', true);
  const wTrace = [];
  const t1 = Date.now();
  while (Date.now() - t1 < 2500) { state = await car(mine); wTrace.push({ speed: Math.round(state.speed * 100) / 100, brake: state.controls?.brake, gear: state.controls?.gear }); await sleep(100); }
  await releaseAll();
  run.wTrace = wTrace.filter((_, i) => i % 2 === 0);
  run.wBraked = wTrace.some(item => item.brake === 1 && item.speed < -0.35);
  run.forwardAgain = wTrace.at(-1).speed > 0.5;
  console.log(`reverse: cruise ${run.cruiseKmh} km/h, S braked ${run.braked}, reversed ${run.reversed} (min ${run.minSpeed} m/s), W braked ${run.wBraked}, forward again ${run.forwardAgain}`);
  assert.ok(run.braked && run.reversed && run.wBraked && run.forwardAgain, 'S brake/reverse or W brake failed');
}

// The player's own Mote from every side, on foot and seated: is the roof drawn? Also records the live body mesh (roof vertices,
// material, visibility) so a missing roof can be told apart from a camera or material problem.
async function roofInfo(id) {
  return page.evaluate(id => {
    const { scene, THREE } = window.__opencity;
    const at = new THREE.Vector3().fromArray(window.__opencityTest.car(id).position);
    const found = [];
    scene.traverse(node => {
      if (!node.isMesh || !/Paint/.test(node.name) || !/Sedan__|Body/.test(node.name)) return;
      const world = node.getWorldPosition(new THREE.Vector3());
      if (world.distanceTo(at) > 3) return;
      let shown = true;
      for (let o = node; o; o = o.parent) shown &&= o.visible;
      const position = node.geometry.attributes.position;
      let roof = 0, top = -Infinity;
      for (let i = 0; i < position.count; i++) { const y = position.getY(i); top = Math.max(top, y); if (y > 1.35 && Math.abs(position.getX(i)) < 0.3) roof++; }
      const m = Array.isArray(node.material) ? node.material[0] : node.material;
      found.push({ name: node.name, shown, roofVertices: roof, topY: Math.round(top * 100) / 100, vertices: position.count,
        index: node.geometry.index?.count ?? null, drawRange: node.geometry.drawRange.count, groups: node.geometry.groups.length,
        material: { name: m.name, side: m.side, transparent: m.transparent, opacity: m.opacity, visible: m.visible, colorWrite: m.colorWrite,
          clipping: m.clippingPlanes?.length ?? 0, alphaTest: m.alphaTest, alphaHash: m.alphaHash }, scale: node.getWorldScale(new THREE.Vector3()).toArray() });
    });
    const { camera } = window.__opencity;
    return { lod: window.__opencityTest.visualLod(id), meshes: found, camera: camera.position.toArray().map(v => Math.round(v * 100) / 100), near: camera.near };
  }, id);
}
async function roofCase() {
  const run = { case: 'roof' };
  report.runs.push(run);
  const { cars: [mine] } = await T('run', 'vehicle-crash', { cars: [{ modelId: 'mote_hatch', at: [0, -24], yaw: 0 }], watch: [-5, -27] });
  await T('approachSeat', mine, 'driver');
  await frames(12);
  run.onFoot = await roofInfo(mine);
  await shot('roof-onfoot', run);
  await takeCar(mine);
  await frames(12);
  run.seated = await roofInfo(mine);
  await shot('roof-chase', run);
  await orbit('roof-orbit-left', run, -700);
  await orbit('roof-orbit-back', run, -700);
  await orbit('roof-orbit-right', run, -700);
  for (let i = 0; i < 12; i++) await page.evaluate(() => document.dispatchEvent(new MouseEvent('mousemove', { movementX: 0, movementY: 40 })));
  await frames(6);
  await shot('roof-orbit-high', run);
  // Every mesh of the car (and anything else drawn within 3 m) with the flags that decide what draws over the roof.
  run.drawOrder = await page.evaluate(id => {
    const { scene, THREE } = window.__opencity;
    const at = new THREE.Vector3().fromArray(window.__opencityTest.car(id).position);
    const rows = [];
    scene.traverse(node => {
      if (!(node.isMesh || node.isSkinnedMesh || node.isInstancedMesh) || !node.visible) return;
      const box = new THREE.Box3().setFromObject(node);
      if (box.isEmpty() || box.distanceToPoint(at) > 2.5) return;
      for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
        if (m.depthTest && m.depthWrite && !m.transparent && !node.renderOrder && m.side !== THREE.BackSide) continue;
        rows.push({ name: node.name, parent: node.parent?.name, material: m.name, depthTest: m.depthTest, depthWrite: m.depthWrite,
          transparent: m.transparent, opacity: m.opacity, renderOrder: node.renderOrder, side: m.side, top: Math.round(box.max.y * 100) / 100 });
      }
    });
    return rows;
  }, mine);
  // The body alone: hide every other mesh of the car, then photograph the same view.
  const body = await page.evaluate(id => {
    const { scene, THREE } = window.__opencity;
    const at = new THREE.Vector3().fromArray(window.__opencityTest.car(id).position);
    window.__hiddenForRoof = [];
    scene.traverse(node => {
      if (!node.isMesh || !node.visible || /Sedan__Paint/.test(node.name)) return;
      const box = new THREE.Box3().setFromObject(node);
      if (box.isEmpty() || box.distanceToPoint(at) > 2.5) return;
      node.visible = false; window.__hiddenForRoof.push(node);
    });
    return window.__hiddenForRoof.map(node => node.name);
  }, mine);
  run.hiddenForBodyShot = body.length;
  await frames(4);
  await shot('roof-orbit-high-body-only', run);
  await page.evaluate(() => { for (const node of window.__hiddenForRoof) node.visible = true; });
  console.log('roof:', JSON.stringify({ onFoot: run.onFoot, seated: run.seated, drawOrder: run.drawOrder, hidden: body }));
}

// Every catalog model parked on the plaza, photographed from a chase-height 3/4 behind, from straight above and from a high front 3/4:
// does any of them read open-topped (a short roof panel, see-through glass)?
async function roofAllCase() {
  const run = { case: 'roof-all' };
  report.runs.push(run);
  const models = ['vireo_coupe', 'mote_hatch', 'halden_suv', 'tolvan_box'];
  for (const group of [models.slice(0, 3), models.slice(3)]) {
    const { cars } = await T('run', 'vehicle-crash', { cars: group.map((modelId, i) => ({ modelId, at: [(i - (group.length - 1) / 2) * 5.5, -6], yaw: 0 })),
      watch: [0, -18] });
    await frames(30);
    for (const [i, id] of cars.entries()) {
      const { position: [x, y, z] } = await car(id);
      const views = { chase: [[x, y + 3.4, z - 7.2], [x, y + 0.9, z]], top: [[x + 0.01, y + 9, z - 0.4], [x, y, z]],
        front: [[x + 3.5, y + 4.5, z + 5.5], [x, y + 0.8, z]] };
      for (const [label, [eye, at]] of Object.entries(views)) {
        try { await T('lookAt', eye, at); await frames(8); await shot(`roof-${group[i]}-${label}`, run); } finally { await T('clearLookAt'); }
      }
    }
  }
}

const scenarios = {
  parked: speed => parkedCase(speed),
  truck: speed => parkedCase(speed, { targetModel: 'tolvan_box', name: 'truck' }),
  // Nose to nose (the parked car faces the rammer) and into a parked car's tail.
  headon: speed => parkedCase(speed, { name: 'headon', targetYaw: Math.PI }),
  rear: speed => parkedCase(speed, { name: 'rear', targetYaw: 0 }),
  // Aimed 1.9 m off the parked car's middle, along its length: the player's front corner meets the target's corner.
  corner: speed => parkedCase(speed, { name: 'corner', aimX: 1.9 }),
  // Every catalog model as both rammer and target (with `--damageRig=off` this proves the generic crumple on each model).
  ...Object.fromEntries(['vireo_coupe', 'mote_hatch', 'halden_suv', 'tolvan_box'].map(model => [`model-${model}`,
    speed => parkedCase(speed, { modelId: model, targetModel: model, name: `model-${model}` })])),
  // Ambient traffic can cross the line to the wall (seen on HIGH): retry on the next line, up to three lines.
  wall: async speed => {
    for (let attempt = 0; ; attempt++) {
      try { return await wallCase(speed, attempt); }
      catch (error) {
        if (attempt >= 2 || !/missed the intended target/.test(error.message)) throw error;
        console.log(`wall-${speed}: missed the wall (attempt ${attempt + 1}), retrying on another line`);
        const miss = report.runs.pop();
        (report.wallRetries ??= []).push({ attempt, speed, peakKmh: miss?.drive?.peakKmh });
        await releaseAll();
      }
    }
  },
  traffic: trafficCase,
};

try {
  assert.ok(chrome, 'Set CHROME_PATH');
  await mkdir(out, { recursive: true });
  if (!dist) unlock = await acquireBuildLock(root);
  server = await preview({ root, build: dist ? { outDir: dist } : undefined,
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_CRASH_PORT ?? 5471), strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 180_000,
    args: chromeArgs(),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  page = await browser.newPage();
  if (visualMode === 'raw') {
    report.rawModels = [];
    page.on('response', response => {
      const match = /\/raw-vehicles\/([^/]+)\.glb$/.exec(new URL(response.url()).pathname);
      if (match && response.ok() && !report.rawModels.includes(match[1])) report.rawModels.push(match[1]);
    });
  }
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  await boot();
  console.log(`booted at ${report.bootQuality}`);
  // A hard crash can kill the player (wrecked car): wait out the hospital respawn before setting up the next case, as a player would.
  const alive = () => page.waitForFunction(() => !window.__opencityTest.player().dead, { polling: 250, timeout: 90_000 }).catch(() => {});
  for (const name of cases) {
    await alive();
    if (name === 'roof-all') { try { await roofAllCase(); } catch (error) { console.log(`FAIL roof-all: ${await failure('roof-all', error)}`); process.exitCode = 1; } continue; }
    if (name === 'roof') { try { await roofCase(); } catch (error) { console.log(`FAIL roof: ${await failure('roof', error)}`); process.exitCode = 1; } continue; }
    if (name === 'reverse') {
      try { await reverseCase(); } catch (error) { const why = await failure('reverse', error); report.runs.push({ case: 'reverse', failure: why }); console.log(`FAIL reverse: ${why}`); process.exitCode = 1; await releaseAll().catch(() => {}); }
      continue;
    }
    if (!scenarios[name]) continue;
    for (const speed of speeds) {
      await alive();
      try { await scenarios[name](speed); }
      catch (error) { const why = await failure(`${name}-${speed}`, error); report.runs.push({ case: name, speed, failure: why }); console.log(`FAIL ${name} ${speed}: ${why}`); process.exitCode = 1; await releaseAll().catch(() => {}); }
    }
  }
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n').catch(() => {});
  await browser?.close();
  if (server) { server.httpServer.closeAllConnections?.(); await new Promise(done => server.httpServer.close(done)); }
  unlock();
  console.log(`report: ${resolve(out, 'report.json')}`);
}
