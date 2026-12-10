// B8 smashable-street-props smoke: boots the real game on each quality tier and drives into every kind of street prop with held W/A/D
// key events (a lamp post, a hydrant, a bin, a bench, a fence, a bollard), then walks into a bin with W + Shift. Setup only places the
// car or the player at rest; the keys do the driving. Chase-camera screenshots are saved before, at, and after each hit, plus a
// close-up of the aftermath, a night shot of a snapped lamp, and a reset check (the street is whole again).
//   OPENCITY_SMOKE_GPU=1 node scripts/b8-props-smoke.mjs [--tiers=minimal,low,medium,high] [--kinds=lamp,hydrant,bin,bench,fence,bollard]
//     [--physics=jolt|cannon] [--tag=name] [--speed=55]
// Needs a dist/ build (or OPENCITY_CRASH_DIST=<private build dir>, which skips the lock). Holds .build-lock otherwise.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquirePatiently } from './a7f-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { freshPage } from './smoke-page.mjs';
import { WORLD } from './lib/world.mjs';
import { freshPage } from './smoke-page.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const tiers = arg('tiers', 'minimal,low,medium,high').split(',');
const kinds = arg('kinds', 'lamp,hydrant,bin,bench,fence,bollard').split(',');
const backend = arg('physics', process.env.OPENCITY_PHYSICS ?? '');
const targetKmh = Number(arg('speed', '55'));
const tag = arg('tag', backend || 'jolt');
const out = resolve(root, 'test-results/b8-props', WORLD === 'real' ? `${tag}-real` : tag); // a matrix run keeps both worlds' shots
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
const dist = process.env.OPENCITY_CRASH_DIST;
const LEVEL = { lamp: 0, bollard: 0, hydrant: 1, bin: 1, bench: 2, fence: 2 };
const RANK = { minimal: 0, low: 1, medium: 2, high: 3 };
const report = { renderer: hardware ? 'hardware' : 'swiftshader', backend: backend || 'jolt', speedKmh: targetKmh, tiers: [], errors: [] };
const sleep = ms => new Promise(done => setTimeout(done, ms));
const seconds = since => ((Date.now() - since) / 1000).toFixed(1);
let server, browser, page, unlock = () => {};

const wait = (predicate, ...args) => page.waitForFunction(predicate, { polling: 80, timeout: 40_000 }, ...args)
  .catch(error => { throw new Error(`${error.message} waiting for ${String(predicate).slice(0, 90)}`); });
const frames = async count => {
  const start = await page.evaluate(() => window.__opencity.getFrameCount());
  await wait((start, count) => window.__opencity.getFrameCount() >= start + count, start, count);
};
const T = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
const P = (name, ...args) => page.evaluate((name, args) => window.__opencityTest.props[name](...args), name, args);
const car = id => T('car', id);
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
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

let shots;
async function shot(name) {
  const path = resolve(out, `${shots.dir}/${name}.png`);
  await page.screenshot({ path });
  shots.files.push(path);
  return path;
}

async function installLog() {
  await page.evaluate(() => {
    window.__props = [];
    for (const name of ['prop:smash', 'prop:clatter', 'prop:reset', 'prop:gone', 'vehicle:crumple', 'vehicle:damaged', 'vehicle:impact', 'wanted:reported']) {
      window.__opencity.on(name, detail => window.__props.push({ event: name, frame: window.__opencity.getFrameCount(), t: performance.now(), id: detail.id,
        kind: detail.kind, mode: detail.mode, speed: detail.speed, deltaV: detail.deltaV, major: detail.major, owner: detail.owner,
        surface: detail.surface, jetSeconds: detail.jetSeconds, damage: detail.damage, type: detail.type }));
    }
  });
}

async function takeCar(id) {
  if (await page.evaluate(() => window.__opencityTest.player().car)) {
    await tap('KeyF');
    await wait(() => !window.__opencityTest.player().car).catch(() => {});
    await sleep(600);
  }
  await T('approachSeat', id, 'driver');
  await page.waitForFunction(() => document.getElementById('vehicle-prompt')?.hidden === false, { polling: 80, timeout: 3000 }).catch(() => {});
  await frames(4);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!await page.evaluate(() => Boolean(document.pointerLockElement))) {
      await page.click('#capture').catch(() => {});
      await wait(() => Boolean(document.pointerLockElement)).catch(() => {});
      await frames(4);
    }
    await tap('KeyF');
    if (await page.waitForFunction(id => window.__opencityTest.player().car === id, { polling: 80, timeout: 4000 }, id).then(() => true, () => false)) break;
  }
  await wait(id => window.__opencityTest.player().car === id, id);
  await wait(() => { const { transfer } = window.__opencityTest.player(); return !transfer || transfer.kind === 'seated'; });
}

const smashed = id => page.evaluate(id => window.__props.some(item => item.event === 'prop:smash' && item.id === id), id);
const log = () => page.evaluate(() => window.__props.slice());

// Floor it with W, steering with A/D to keep the nose on the prop, until it breaks, or the car has been stopped by it (a bollard).
async function driveInto(id, prop, { limitS = 12, stopOnSmash = true } = {}) {
  const start = Date.now();
  let peak = 0, contact = null, lastSpeed = 0, last;
  await hold('KeyW', true);
  while (Date.now() - start < limitS * 1000) {
    const state = await car(id);
    last = state;
    const speed = speedOf(state) * 3.6;
    peak = Math.max(peak, speed);
    const error = wrap(Math.atan2(prop.x - state.position[0], prop.z - state.position[2]) - yawOf(state.quaternion));
    await hold('KeyA', error > 0.04);
    await hold('KeyD', error < -0.04);
    await hold('KeyW', speed < targetKmh);
    if (!contact && await smashed(prop.id)) {
      contact = { kmh: round(speed, 1), at: (Date.now() - start) / 1000, preSpeed: round(lastSpeed, 1) };
      if (stopOnSmash) { await hold('KeyW', false); break; }
    }
    // A bollard never breaks: the car arrives and stops against it.
    if (!stopOnSmash && peak > 25 && Math.hypot(state.position[0] - prop.x, state.position[2] - prop.z) < 4.5 && speed < 3) {
      contact = { kmh: round(peak, 1), at: (Date.now() - start) / 1000, stoppedAtM: round(Math.hypot(state.position[0] - prop.x, state.position[2] - prop.z)) };
      break;
    }
    lastSpeed = speed;
    await sleep(25);
  }
  return { peakKmh: round(peak, 1), contact, last };
}

const watch = tab => {
  tab.on('pageerror', error => report.errors.push(error.message));
  tab.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
};

// Every tier gets a page of its own; a second load in one tab keeps the first alive (docs/GPU_FARM.md, C16 pattern).
async function bootTier(tier) {
  page = await freshPage(browser, page, { setup: watch });
  const url = new URL('?test=1&debug=1&ambient=off&world=' + WORLD, server.resolvedUrls.local[0]);
  url.searchParams.set('quality', tier);
  if (backend) url.searchParams.set('physics', backend);
  await page.goto(url.href);
  await wait(() => window.__opencityTest?.props && window.__opencity.getFrameCount() > 0);
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await installLog();
  const info = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return { quality: document.getElementById('quality')?.textContent, renderer: ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
      backend: document.getElementById('physics-backend')?.value };
  });
  if (hardware) assert.ok(info.renderer && !/swiftshader|llvmpipe|software/i.test(info.renderer), 'Hardware WebGL required');
  return info;
}

async function waitSettled(limitS = 16) {
  const start = Date.now();
  let stats;
  while (Date.now() - start < limitS * 1000) {
    stats = await P('stats');
    if (!stats.awake) break;
    await sleep(250);
  }
  return { settledAfterS: round((Date.now() - start) / 1000, 1), stats };
}

// Pick a prop of this kind near the plaza.
async function pickProp(kind, skip) {
  const plaza = await T('plaza');
  const prop = await P('find', kind, [plaza[0], plaza[2]], { skip, minGap: 20 });
  assert.ok(prop, `no ${kind} prop in the city`);
  return prop;
}

// SMOKE-FIX: the props near the plaza whose diagonal run-up (props.stage: 26 m along the street, 6.2 m out on the road) crosses no
// parked car, each with the side it is clear on. The real streets park most of their kerbs, so the run at the nearest lamp ended in
// the parked row (peak 36 km/h on every tier and attempt, the lamp untouched), and the legacy lamps took four retries a tier. A slot
// counts as parked when the parking manager plans an occupant for it (its cars stream in only near the player, so the live cars alone
// miss the row at a prop the player has not reached yet), and every live parked car counts where it stands.
const RUN = 26, LATERAL = 6.2;
async function clearStagings(kind, skip) {
  const plaza = await T('plaza');
  const live = (await T('parking')).cars.map(car => car.position).filter(Boolean);
  let parked = live;
  const clear = (prop, side) => {
    const nx = Math.sin(prop.yaw), nz = Math.cos(prop.yaw);
    const sx = prop.x + nx * LATERAL + nz * RUN * side, sz = prop.z + nz * LATERAL - nx * RUN * side;
    const dx = prop.x - sx, dz = prop.z - sz, length2 = dx * dx + dz * dz;
    return parked.every(([px, , pz]) => {
      const t = Math.max(0, Math.min(1, ((px - sx) * dx + (pz - sz) * dz) / length2));
      return Math.hypot(px - sx - t * dx, pz - sz - t * dz) > 3; // a car's half width plus a parked car's half length, and a margin
    });
  };
  const found = [];
  for (let i = skip; found.length < 8 && i < skip + 40; i++) {
    const prop = await P('find', kind, [plaza[0], plaza[2]], { skip: i, minGap: 20 });
    if (!prop) break;
    const slots = await T('parkingSlots', prop.x, prop.z, RUN + 8);
    parked = [...live, ...slots.filter(slot => slot.occupant || slot.car).map(slot => slot.position)];
    for (const side of [1, -1]) if (clear(prop, side)) found.push({ prop, side });
  }
  return found;
}

// SMOKE-FIX: the stagings in the order they are driven: clean run-ups first. Each is staged and, once its streamed physics tiles are
// in, asked what stands in the way (props.runUp: the static city along the car's middle and sides, and the other props within reach
// of the line). A legacy fence stands in a row of three, 2.55 m apart along the very line the run takes, so from the row's side the
// car met a neighbour or a bollard and the target fence took four retries on medium and high, past the matrix timeout. A blocked run
// is still driven, after every clean one, so the order never removes a prop the old pick would have reached.
async function rankStagings(stagings) {
  const ranked = [];
  for (const staging of stagings) {
    await P('stage', staging.prop.id, { run: RUN, lateral: LATERAL, side: staging.side });
    await frames(4);
    const { blocked } = await P('runUp', staging.prop.id, { run: RUN, lateral: LATERAL, side: staging.side });
    ranked.push({ ...staging, blocked });
  }
  return ranked.sort((a, b) => Math.sign(a.blocked.length) - Math.sign(b.blocked.length));
}

async function driveCase(tier, kind, index = 0) {
  const name = `${kind}`;
  const available = LEVEL[kind] <= RANK[tier];
  const run = { kind, tier, available };
  shots.cases.push(run);
  if (!available) { console.log(`${tier} ${kind}: not drawn on this tier (kinds from level ${LEVEL[kind]})`); return run; }
  // SMOKE-FIX: the real world lays out lamps, hydrants, bins and benches only (real-props.js: no bollards, no fences); legacy still
  // must have every kind. A real layout that gains one is driven into like the rest.
  if (WORLD === 'real' && !(await P('list', kind)).length) {
    run.laidOut = false;
    console.log(`${tier} ${kind}: not laid out in the real world`);
    return run;
  }
  const { cars: [mine] } = await T('run', 'vehicle-crash', { cars: [{ modelId: 'mote_hatch', at: [0, -24], yaw: 0 }], watch: [-6, -26] });
  await takeCar(mine);
  let prop, staged, result;
  const stagings = await rankStagings(await clearStagings(kind, index));
  assert.ok(stagings.length, `${tier} ${kind}: no ${kind} near the plaza with a run-up clear of parked cars`);
  run.blocked = stagings.filter(staging => staging.blocked.length)
    .map(({ prop: { id }, side, blocked }) => ({ id, side, blocked: blocked.map(item => item.id ?? `static ${item.point.join(',')}`) }));
  run.cleanRuns = stagings.filter(staging => !staging.blocked.length).length;
  if (!run.cleanRuns) console.log(`${tier} ${kind}: no clean run-up; blocked ${JSON.stringify(run.blocked.slice(0, 4))}`);
  for (let attempt = 0; attempt < stagings.length; attempt++) {
    prop = stagings[attempt].prop;
    staged = await P('stage', prop.id, { run: RUN, lateral: LATERAL, side: stagings[attempt].side });
    await frames(10);
    await page.evaluate(() => { window.__props.length = 0; });
    await shot(`${name}-1-before`);
    const before = await car(mine);
    run.id = prop.id;
    run.start = { x: round(before.position[0]), z: round(before.position[2]) };
    result = await driveInto(mine, prop, { stopOnSmash: kind !== 'bollard' });
    await releaseAll();
    if (result.contact) break;
    run.retries = (run.retries ?? 0) + 1;
    await P('reset');
  }
  run.drive = result;
  // Speed per rendered frame straight after the break, throttle already released: the prop's own cost shows as a step.
  run.speedTrace = await page.evaluate(id => new Promise(done => {
    const trace = [];
    const sample = () => {
      const state = window.__opencityTest.car(id);
      trace.push(Math.round(Math.hypot(state.linear[0], state.linear[2]) * 3.6 * 10) / 10);
      if (trace.length >= 10) done(trace); else requestAnimationFrame(sample);
    };
    sample();
  }), mine);
  const speedAfterStart = await car(mine);
  if (kind === 'bollard') {
    await releaseAll();
    await frames(3);
    await shot(`${name}-2-impact`);
    await sleep(900);
    await shot(`${name}-3-after`);
    await T('lookAt', [prop.x + 5, 2.2, prop.z - 5], [prop.x, 0.9, prop.z]);
    await frames(8);
    await shot(`${name}-4-side`);
    await T('clearLookAt');
    const state = await car(mine);
    run.afterSpeedKmh = round(speedOf(state) * 3.6, 1);
    run.broke = await smashed(prop.id);
    run.crumples = (await log()).filter(item => item.event === 'vehicle:crumple').length;
    assert.ok(result.contact, `${tier} bollard: the car never reached the bollard`);
    assert.ok(!run.broke, `${tier} bollard: a bollard must not break`);
    assert.ok(run.afterSpeedKmh < 12, `${tier} bollard: car still moving ${run.afterSpeedKmh} km/h`);
    console.log(`${tier} bollard: arrived at ${result.contact.kmh} km/h, stopped (${run.afterSpeedKmh} km/h after), crumples ${run.crumples}`);
    return run;
  }
  assert.ok(result.contact, `${tier} ${kind}: the car never broke the prop (peak ${result.peakKmh} km/h)`);
  const postSpeed = speedOf(speedAfterStart) * 3.6;
  await frames(2);
  await shot(`${name}-2-impact`);
  await sleep(500);
  const mid = await car(mine);
  await shot(`${name}-3-after-half-second`);
  await releaseAll();
  await sleep(1200);
  await shot(`${name}-4-after`);
  let nightView = null;
  const status = await P('state', prop.id);
  const stats = await P('stats');
  run.contact = result.contact;
  run.speedAtContactKmh = result.contact.kmh;
  run.speedAfterHalfSecondKmh = round(speedOf(mid) * 3.6, 1);
  run.speedImmediatelyAfterKmh = round(postSpeed, 1);
  run.state = status?.state;
  run.statsAfterHit = stats;
  const events = await log();
  run.smash = events.find(item => item.event === 'prop:smash' && item.id === prop.id);
  run.lossKmh = round(run.smash.speed * 3.6 - run.speedTrace[0], 1);
  run.crumples = events.filter(item => item.event === 'vehicle:crumple').map(item => round(item.deltaV ?? 0, 2));
  run.clatters = events.filter(item => item.event === 'prop:clatter').length;
  run.wanted = events.filter(item => item.event === 'wanted:reported').map(item => item.type);
  if (kind === 'hydrant') {
    const jets = await P('jets');
    run.jets = jets;
    run.jetPoints = stats.jetPoints;
    assert.ok(jets.length === 1 && jets[0].left >= 18 && jets[0].left <= 30, `${tier} hydrant: expected one 20-30 s jet, got ${JSON.stringify(jets)}`);
    if (RANK[tier] > 0) assert.ok(stats.jetPoints > 0, `${tier} hydrant: no jet particles are drawn`);
    // The jet must be seen: a close-up from the road side.
    const eye = [prop.x + Math.sin(prop.yaw) * 5, 1.7, prop.z + Math.cos(prop.yaw) * 5];
    await T('lookAt', eye, [prop.x, 1.4, prop.z]);
    await frames(10);
    await shot(`${name}-5-jet-closeup`);
    await T('clearLookAt');
  }
  // Loose pieces settle and sleep; nothing stays awake afterwards (idle cost).
  const settled = await waitSettled();
  run.settle = settled;
  assert.equal(settled.stats.awake, 0, `${tier} ${kind}: ${settled.stats.awake} props still awake after ${settled.settledAfterS} s`);
  if (RANK[tier] > 0) {
    const resting = await P('state', prop.id);
    run.rest = resting;
    if (kind !== 'hydrant' || resting.pose) assert.ok(resting.pose, `${tier} ${kind}: no loose body to draw`);
    if (resting.pose) {
      const lying = resting.pose.position;
      run.restAtM = round(Math.hypot(lying[0] - prop.x, lying[2] - prop.z));
      if (kind === 'lamp') assert.ok(lying[1] < 2.2, `${tier} lamp: the pole should lie low, y=${round(lying[1])}`);
    }
  } else assert.ok(!stats.loose, `${tier}: MINIMAL keeps no loose debris`);
  await shot(`${name}-6-settled`);
  if (kind === 'lamp' || kind === 'hydrant') {
    await T('lookAt', [prop.x + Math.sin(prop.yaw) * 7, 3.2, prop.z + Math.cos(prop.yaw) * 7 + 4], [prop.x, 1.2, prop.z]);
    await frames(8);
    await shot(`${name}-7-overview`);
    await T('clearLookAt');
  }
  if (kind === 'lamp' && RANK[tier] >= 2) {
    await T('setEnvironment', { hour: 22, weather: 'clear' });
    await T('lookAt', [prop.x + Math.sin(prop.yaw) * 9, 4.5, prop.z + Math.cos(prop.yaw) * 9 - 6], [prop.x, 2.5, prop.z]);
    await sleep(900);
    await frames(8);
    await shot(`${name}-8-night-light-out`);
    await T('clearLookAt');
    nightView = [[prop.x + Math.sin(prop.yaw) * 9, 4.5, prop.z + Math.cos(prop.yaw) * 9 - 6], [prop.x, 2.5, prop.z]];
  }
  // Put the street back together: the picture must return to its batch and the state to intact.
  await P('reset');
  await frames(3);
  if (nightView) {
    await T('lookAt', ...nightView);
    await sleep(600);
    await frames(8);
    await shot(`${name}-9-night-restored`);
    await T('clearLookAt');
    await T('setEnvironment', { hour: 12, weather: 'clear' });
    await sleep(500);
  }
  const whole = await P('state', prop.id);
  const after = await P('stats');
  run.afterReset = { state: whole.state, loose: after.loose, meshes: after.meshes, jets: after.jets, lampsOut: after.lampsOut };
  assert.equal(whole.state, 'intact', `${tier} ${kind}: not whole after reset`);
  assert.ok(!after.loose && !after.jets && !after.lampsOut, `${tier} ${kind}: reset left debris ${JSON.stringify(after)}`);
  console.log(`${tier} ${kind}: broke at ${run.speedAtContactKmh} km/h, ${run.smash?.mode}, ${round(speedOf(speedAfterStart) * 3.6, 1)} km/h after, ` +
    `loss ${run.lossKmh} km/h, crumples [${run.crumples}], settled in ${settled.settledAfterS} s, rest ${run.restAtM ?? '-'} m away`);
  return run;
}

async function walkCase(tier) {
  const run = { kind: 'bin-walk', tier };
  shots.cases.push(run);
  if (RANK[tier] < 1) { console.log(`${tier} bin-walk: bins are not drawn on MINIMAL`); return run; }
  if (await page.evaluate(() => window.__opencityTest.player().car)) { await tap('KeyF'); await sleep(900); }
  await T('reset');
  const prop = await pickProp('bin', 1);
  await P('stand', prop.id, { distance: 8 });
  await frames(12);
  await page.evaluate(() => { window.__props.length = 0; });
  await shot('bin-walk-1-before');
  await hold('KeyW', true);
  await hold('ShiftLeft', true);
  const start = Date.now();
  while (Date.now() - start < 6000 && !await smashed(prop.id)) await sleep(100);
  await sleep(250);
  await shot('bin-walk-2-impact');
  await sleep(700);
  await shot('bin-walk-3-after');
  await releaseAll();
  const events = await log();
  run.smash = events.find(item => item.event === 'prop:smash' && item.id === prop.id);
  assert.ok(run.smash, `${tier}: walking (running) into a bin did not knock it over`);
  assert.equal(run.smash.owner, 'player');
  const settled = await waitSettled();
  assert.equal(settled.stats.awake, 0, `${tier}: bin still awake after the walk`);
  run.settle = settled;
  await shot('bin-walk-4-settled');
  await P('reset');
  console.log(`${tier} bin-walk: ${run.smash.mode} at ${round(run.smash.speed, 1)} m/s, settled in ${settled.settledAfterS} s`);
  return run;
}

async function idleCase(tier) {
  // Nothing is near, nothing is loose: the system must cost nothing. Measure frames rendered over 3 s with the player standing still.
  await T('reset');
  await frames(5);
  const before = await page.evaluate(() => window.__opencity.getFrameCount());
  await sleep(3000);
  const after = await page.evaluate(() => window.__opencity.getFrameCount());
  const stats = await P('stats');
  const run = { kind: 'idle', tier, framesIn3s: after - before, stats };
  shots.cases.push(run);
  assert.ok(!stats.armed && !stats.loose && !stats.jets, `${tier}: idle street holds armed or loose props ${JSON.stringify(stats)}`);
  console.log(`${tier} idle: ${after - before} frames in 3 s, armed ${stats.armed}, loose ${stats.loose}`);
}

try {
  assert.ok(chrome, 'Set CHROME_PATH');
  await mkdir(out, { recursive: true });
  if (!dist) unlock = await acquirePatiently(root);
  server = await preview({ root, build: dist ? { outDir: dist } : undefined,
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_PROPS_PORT ?? 5483), strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 180_000,
    args: chromeArgs(),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  for (const tier of tiers) {
    shots = { tier, dir: tier, files: [], cases: [] };
    report.tiers.push(shots);
    await mkdir(resolve(out, tier), { recursive: true });
    const bootStarted = Date.now();
    Object.assign(shots, await bootTier(tier));
    console.log(`booted ${tier} -> ${shots.quality} (${shots.backend}) in ${seconds(bootStarted)} s`);
    await page.evaluate(() => { window.__opencityTest.setEnvironment({ hour: 12, weather: 'clear' }); });
    for (const kind of kinds) {
      await page.waitForFunction(() => !window.__opencityTest.player().dead, { polling: 250, timeout: 90_000 }).catch(() => {});
      const caseStarted = Date.now();
      try { const run = await driveCase(tier, kind); console.log(`${tier} ${kind}: ${seconds(caseStarted)} s, ${run.retries ?? 0} retries, ${run.cleanRuns ?? '-'} clean run-ups`); }
      catch (error) {
        console.log(`FAIL ${tier} ${kind}: ${error.message}`);
        shots.cases.push({ kind, tier, failure: error.message });
        process.exitCode = 1;
        await releaseAll().catch(() => {});
        await page.screenshot({ path: resolve(out, `${tier}/${kind}-FAILED.png`) }).catch(() => {});
        await T('clearLookAt').catch(() => {});
      }
    }
    const walkStarted = Date.now();
    try { await walkCase(tier); await idleCase(tier); console.log(`${tier} walk+idle: ${seconds(walkStarted)} s`); }
    catch (error) {
      console.log(`FAIL ${tier} walk/idle: ${error.message}`);
      shots.cases.push({ kind: 'walk-idle', tier, failure: error.message });
      process.exitCode = 1;
      await releaseAll().catch(() => {});
      await page.screenshot({ path: resolve(out, `${tier}/walk-FAILED.png`) }).catch(() => {});
    }
  }
  if (report.errors.length) { console.log(`page errors: ${[...new Set(report.errors)].slice(0, 6).join(' | ')}`); process.exitCode = 1; }
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n').catch(() => {});
  await browser?.close();
  if (server) { server.httpServer.closeAllConnections?.(); await new Promise(done => server.httpServer.close(done)); }
  unlock();
  console.log(`report: ${resolve(out, 'report.json')}`);
}
