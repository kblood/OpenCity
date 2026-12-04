// Car scratch smoke (A3d): boots the real game, takes a car with the F key and drives it with held W/A/D key events through four
// scratch scenarios, then photographs the result from the normal chase camera, mouse-look orbits and close-ups aimed at the strokes.
//   wall   - scrape along a building wall at --speeds km/h (default 30,50), at a shallow angle, nothing but the keys steering
//   side   - sideswipe a parked car at speed
//   nudge  - bump a parked car's tail at ~7 km/h
//   crash  - hit it hard (70 km/h)
// OPENCITY_SMOKE_GPU=1 node scripts/scratch-smoke.mjs [--cases=wall,side,nudge,crash] [--speeds=30,50] [--quality=medium]
//   [--model=aster_sedan] [--carVisual=raw] [--tag=name] [--respray]
// Needs a build in OPENCITY_CRASH_DIST (private dist, no lock) or dist/ (holds .build-lock). Logs stroke counts, the strokes' car-frame
// points and the renderer program count before and after the first scratch.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const flag = name => process.argv.includes(`--${name}`);
const cases = arg('cases', 'wall,side,nudge,crash').split(',');
const speeds = arg('speeds', '30,50').split(',').map(Number);
const quality = arg('quality', 'medium');
const model = arg('model', 'aster_sedan');
const visualMode = arg('carVisual');
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const tag = arg('tag', [quality, model, visualMode ?? 'catalog'].join('-'));
const out = resolve(root, 'test-results/scratch', tag);
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
const dist = process.env.OPENCITY_CRASH_DIST;
const report = { renderer: hardware ? 'hardware' : 'swiftshader', quality, model, visualMode: visualMode ?? 'catalog', runs: [], errors: [] };
const sleep = ms => new Promise(done => setTimeout(done, ms));
let server, browser, page, unlock = () => {};

const wait = (predicate, ...args) => page.waitForFunction(predicate, { polling: 80, timeout: 40_000 }, ...args)
  .catch(error => { throw new Error(`${error.message} waiting for ${String(predicate).slice(0, 90)}`); });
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
};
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
const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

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
    if (!(await page.evaluate(() => Boolean(document.pointerLockElement)))) {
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

// Steer with A/D towards `aim()` (world [x, z]) and hold `speedKmh` with W until `done(state)` or `limitS`. Logs scratch counts every
// 250 ms so a scrape's growth is visible. Returns the trace.
async function drive(id, aim, speedKmh, done, limitS = 16) {
  const start = Date.now(), trace = [];
  let nextLog = 0;
  await hold('KeyW', true);
  while (Date.now() - start < limitS * 1000) {
    const state = await car(id);
    const speed = speedOf(state) * 3.6;
    const [tx, tz] = aim(state);
    const error = wrap(Math.atan2(tx - state.position[0], tz - state.position[2]) - yawOf(state.quaternion));
    await hold('KeyA', error > 0.03);
    await hold('KeyD', error < -0.03);
    await hold('KeyW', speed < speedKmh);
    if (Date.now() - start >= nextLog) {
      nextLog += 250;
      trace.push({ t: round((Date.now() - start) / 1000), kmh: round(speed, 1), strokes: state.scratches?.length ?? 0 });
    }
    if (done(state)) break;
    await sleep(30);
  }
  await releaseAll();
  return trace;
}

// Stop the car with the real keys (S brakes, then W to hold it) so the camera can look at it.
async function halt(id) {
  await hold('KeyS', true);
  const start = Date.now();
  while (Date.now() - start < 5000) { if (speedOf(await car(id)) < 0.4) break; await sleep(80); }
  await hold('KeyS', false);
  await sleep(500);
}

async function orbit(name, run, dx) {
  await page.mouse.move(640, 400);
  for (let i = 0; i < 12; i++) await page.evaluate(dx => document.dispatchEvent(new MouseEvent('mousemove', { movementX: dx / 12, movementY: 0 })), dx);
  await frames(6);
  await shot(name, run);
}

// Camera at `distance` metres out from a world point along the stroke's outward normal, looking at it.
async function lookAtStroke(name, run, id, stroke, { distance = 2.2, lift = 0.35, sideways = 0, hide } = {}) {
  const state = await car(id);
  const yaw = yawOf(state.quaternion), c = Math.cos(yaw), s = Math.sin(yaw);
  const toWorld = ([x, y, z]) => [state.position[0] + x * c + z * s, state.position[1] + y, state.position[2] - x * s + z * c];
  const mid = stroke.a.map((v, i) => (v + stroke.b[i]) / 2);
  const point = toWorld(mid);
  const [nx, , nz] = stroke.n, wnx = nx * c + nz * s, wnz = -nx * s + nz * c;
  const along = [stroke.b[0] - stroke.a[0], 0, stroke.b[2] - stroke.a[2]];
  const length = Math.hypot(...along) || 1, [ax, , az] = along, wax = (ax * c + az * s) / length, waz = (-ax * s + az * c) / length;
  if (hide) await T('setHidden', hide, true);
  try {
    await T('lookAt', [point[0] + wnx * distance + wax * sideways, point[1] + lift, point[2] + wnz * distance + waz * sideways], point);
    await frames(8);
    await shot(name, run);
  } finally {
    if (hide) await T('setHidden', hide, false);
    await T('clearLookAt');
  }
}

async function firstScratchPrograms() {
  const first = await page.evaluate(() => window.__scratchProbe?.first);
  if (!first || report.firstScratch) return report.firstScratch;
  await frames(6);
  const after = await programs();
  report.firstScratch = { programsAtEvent: first.programs, programsAfter: after, compiled: after - first.programs };
  console.log(`first scratch: programs ${first.programs} -> ${after}`);
  return report.firstScratch;
}
async function programs() { return page.evaluate(() => window.__opencity.getState().memory.programs); }

async function summarise(run, name, ids) {
  run.cars = {};
  for (const id of ids) {
    const state = await car(id);
    if (!state) continue;
    const info = await T('scratchInfo', id);
    run.cars[id] = { modelId: state.modelId, health: round(state.health, 3), strokes: state.scratches?.length ?? 0, info,
      kinds: [0, 1, 2].map(k => (state.scratches ?? []).filter(s => s.k === k).length) };
    run.cars[id].sample = (state.scratches ?? []).slice(0, 3).map(s => ({ k: s.k, a: s.a.map(v => round(v)), b: s.b.map(v => round(v)), n: s.n.map(v => round(v)) }));
  }
  await firstScratchPrograms();
  run.log = await page.evaluate(() => { const l = window.__scratchProbe.log.slice(-40); window.__scratchProbe.log.length = 0; return l; });
  run.pool = await T('scratchPool');
  run.programsAfter = await programs();
  console.log(`${name}: ${JSON.stringify(run.cars)} pool ${JSON.stringify(run.pool)} programs ${run.programsBefore}->${run.programsAfter}`);
}

async function boot() {
  const url = new URL('?test=1&debug=1', server.resolvedUrls.local[0]);
  for (const key of ['damageRig', 'carVisual', 'scratches']) if (arg(key)) url.searchParams.set(key, arg(key));
  url.searchParams.set('quality', quality);
  await page.goto(url.href);
  await wait(() => window.__opencityTest && window.__opencity.getFrameCount() > 0);
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  report.bootQuality = await page.evaluate(() => document.getElementById('quality')?.textContent);
  // Renderer program count at the first scratch event and a few frames later: a new program would be a shader compile hitch.
  await page.evaluate(() => {
    window.__scratchProbe = { first: null, log: [] };
    window.__opencity.on('vehicle:scrape', d => window.__scratchProbe.log.push({ e: 'scrape', f: window.__opencity.getFrameCount(), id: d.id, other: d.other?.userData?.vehicleId ?? d.other?.userData?.surface ?? d.surface ?? null, v: Math.round(d.speed * 10) / 10 }));
    window.__opencity.on('vehicle:scratch', d => window.__scratchProbe.log.push({ e: 'scratch', f: window.__opencity.getFrameCount(), id: d.id, n: d.strokes.length, k: d.strokes[0]?.k, ext: d.extended }));
    window.__opencity.on('vehicle:scratch', () => {
      if (window.__scratchProbe.first) return;
      window.__scratchProbe.first = { programs: window.__opencity.getState().memory.programs, frame: window.__opencity.getFrameCount() };
    });
  });
  report.webglRenderer = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  });
  if (hardware) assert.ok(report.webglRenderer && !/swiftshader|llvmpipe|software/i.test(report.webglRenderer), 'Hardware WebGL required');
}

// The longest flat building facade in the city with clear ground 4 m in front of it, from the building rectangles. Returns the face
// as { axis, face, from, to, side } (face = the wall's coordinate on `axis`; `side` is +1 when the open ground lies at larger coordinates).
const MIN_WALL = 12;
async function findWall() {
  const plaza = await T('plaza');
  const rects = await T('buildingRects');
  const faces = new Map();
  for (const r of rects) {
    const sides = [['z', r.z - r.depth / 2, r.x - r.width / 2, r.x + r.width / 2, -1], ['z', r.z + r.depth / 2, r.x - r.width / 2, r.x + r.width / 2, 1],
      ['x', r.x - r.width / 2, r.z - r.depth / 2, r.z + r.depth / 2, -1], ['x', r.x + r.width / 2, r.z - r.depth / 2, r.z + r.depth / 2, 1]];
    for (const [axis, face, from, to, side] of sides) {
      const key = `${axis}:${side}:${Math.round(face * 10)}`;
      if (!faces.has(key)) faces.set(key, { axis, face, side, spans: [] });
      faces.get(key).spans.push([from, to]);
    }
  }
  const covered = (axis, coord, along) => rects.some(r => axis === 'z'
    ? Math.abs(along - r.x) < r.width / 2 && Math.abs(coord - r.z) < r.depth / 2 : Math.abs(along - r.z) < r.depth / 2 && Math.abs(coord - r.x) < r.width / 2);
  let best = null, longest = null;
  for (const { axis, face, side, spans } of faces.values()) {
    spans.sort((a, b) => a[0] - b[0]);
    const runs = [];
    for (const [from, to] of spans) {
      if (runs.length && from - runs.at(-1)[1] < 0.4) runs.at(-1)[1] = Math.max(runs.at(-1)[1], to); else runs.push([from, to]);
    }
    for (const [from, to] of runs) {
      if (!longest || to - from > longest.to - longest.from) longest = { axis, face, side, from, to };
      if (to - from < MIN_WALL || (best && to - from <= best.to - best.from)) continue;
      // Clear strip 0.8..4.5 m in front of the wall for the whole run, and a clear run-up 14 m before it.
      let clear = true;
      for (let a = from - 14; a <= to && clear; a += 2) for (const d of [0.8, 2, 3.2, 4.5]) if (covered(axis, face + side * d, a)) { clear = false; break; }
      if (clear) best = { axis, face, side, from, to };
    }
  }
  report.wallSearch = { buildings: rects.length, longest };
  return { plaza, found: best };
}

async function wallCase(speedKmh) {
  const name = `wall-${speedKmh}`;
  const run = { case: 'wall', speedKmh, launched: true };
  report.runs.push(run);
  // A 40 m static concrete wall on the plaza's central path with the car beside it, launched along it (a physics scrape through the
  // real contact path; the key-driven cases are side, nudge and crash). The wall is drawn as a grey box.
  const lengthM = 90;
  const setup = await T('run', 'scratch-scrape', { modelId: model, speedKmh, lengthM, at: 'highway' });
  const { wall, car: mine } = setup;
  await page.evaluate(({ center, size }) => {
    const { scene, THREE } = window.__opencity;
    for (const old of scene.children.filter(child => child.name === 'ScratchTestWall')) scene.remove(old);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshStandardMaterial({ color: '#9a978f', roughness: 0.9 }));
    mesh.position.fromArray(center);
    mesh.name = 'ScratchTestWall';
    scene.add(mesh);
  }, wall);
  run.wall = wall;
  run.setup = { car: mine, start: setup.start, face: setup.face };
  await frames(20);
  run.carAfterSetup = await car(mine);
  await shot(`${name}-before`, run);
  run.programsBefore = await programs();
  // The real keys: sit in the car, hold W, and steer a shallow angle into the wall (aim at the wall face 25 m ahead) so the car rubs it.
  await takeCar(mine);
  const end = wall.center[2] + wall.size[2] / 2 - 2;
  // Cruise straight to speed, then lean 1 m into the wall (about 4 degrees) like a player drifting onto it.
  let leaning = false;
  const aim = state => {
    if (!leaning && speedOf(state) * 3.6 >= speedKmh * 0.92) leaning = true;
    return leaning ? [setup.face + 1.0, state.position[2] + 25] : [setup.start[0], state.position[2] + 25];
  };
  const trace = await drive(mine, aim, speedKmh, state => state.position[2] > end, lengthM / (speedKmh / 3.6) + 12);
  run.trace = trace;
  run.sd = await page.evaluate(() => ({ probes: (globalThis.__sd ?? []).filter(e => e[0] === 'probe').length, other: (globalThis.__sd ?? []).filter(e => e[0] !== 'probe').slice(0, 40) }));
  await frames(6);
  await finish(run, name, mine, undefined, { seated: true, wall });
  return run;
}

async function finish(run, name, mine, target, { seated = true, wall } = {}) {
  const state = await car(mine);
  const strokes = state.scratches ?? [];
  await frames(10);
  if (seated) {
    await shot(`${name}-chase`, run);
    await orbit(`${name}-orbit-left`, run, -420);
    await orbit(`${name}-orbit-right`, run, 840);
    await orbit(`${name}-orbit-front`, run, 480);
  } else {
    // Unseated (launched): wide views from the open side of the car and from above, then the strokes close up.
    const { position: [x, y, z] } = await car(mine);
    for (const [label, eye, at] of [['wide-open-side', [x - 7, y + 2.2, z - 3], [x, y + 0.6, z]], ['wide-high', [x - 3, y + 7, z - 5], [x, y, z]],
      ['wide-along', [x - 2.5, y + 1.4, z - 9], [x + 0.5, y + 0.6, z]]]) {
      try { await T('lookAt', eye, at); await frames(8); await shot(`${name}-${label}`, run); } finally { await T('clearLookAt'); }
    }
  }
  if (wall) {
    // The rubbed (wall) side, seen over the wall from above, then the wall is hidden so the close-ups can look straight at the strokes.
    const { position: [x, y, z] } = await car(mine);
    for (const [label, eye, at] of [['wide-wall-side', [x + 3.5, y + 7, z - 6], [x, y + 0.6, z]], ['wide-wall-along', [x + 4, y + 5.5, z - 13], [x, y + 0.6, z]]]) {
      try { await T('lookAt', eye, at); await frames(8); await shot(`${name}-${label}`, run); } finally { await T('clearLookAt'); }
    }
    await page.evaluate(() => { const wall = window.__opencity.scene.getObjectByName('ScratchTestWall'); if (wall) wall.visible = false; });
  }
  const scrape = strokes.filter(s => s.k === 0).sort((a, b) => Math.hypot(...b.a.map((v, i) => v - b.b[i])) - Math.hypot(...a.a.map((v, i) => v - a.b[i])))[0];
  const feature = scrape ?? strokes.at(-1);
  if (feature) {
    await lookAtStroke(`${name}-closeup-near`, run, mine, feature, { distance: 1.7, lift: 0.3, hide: target });
    await lookAtStroke(`${name}-closeup-oblique`, run, mine, feature, { distance: 2.6, lift: 0.9, sideways: 1.4, hide: target });
    await lookAtStroke(`${name}-closeup-far`, run, mine, feature, { distance: 4.2, lift: 1.4, sideways: -1.2, hide: target });
  }
  if (target) {
    const other = (await car(target)).scratches ?? [];
    if (other.length) await lookAtStroke(`${name}-closeup-target`, run, target, other.at(-1), { distance: 2.2, lift: 0.5, hide: mine });
  }
  await summarise(run, name, [mine, ...(target ? [target] : [])]);
  run.strokeCount = strokes.length;
  assert.ok(strokes.length > 0, `${name}: no scratches were recorded`);
}

async function parkedCase(name, speedKmh, { targetYaw, aimOffset = null, startX = 0, startZ = -24, throughZ = null } = {}) {
  const run = { case: name, speedKmh };
  report.runs.push(run);
  const targetModel = 'vireo_coupe';
  const { cars: [target, mine] } = await T('run', 'vehicle-crash', {
    cars: [{ modelId: targetModel, at: [0, -2], yaw: targetYaw }, { modelId: model, at: [startX, startZ], yaw: 0 }], watch: [-6, -26] });
  await takeCar(mine);
  await frames(10);
  await shot(`${name}-before`, run);
  const [tx, , tz] = (await car(target)).position;
  run.programsBefore = await programs();
  // Side swipe: hold the clear line 0.2 m wide of the parked car until the nose has passed its tail, then lean 0.15 m into it.
  const aim = aimOffset === null ? () => [tx, tz] : state => [tx + aimOffset + (state.position[2] > tz - 4.4 ? 0.3 : -0.1), state.position[2] + 8];
  const done = state => aimOffset === null ? (state.scratches?.length > 0 && speedOf(state) < 0.5) || state.position[2] > tz + 3
    : state.position[2] > (throughZ ?? tz + 9);
  run.trace = await drive(mine, aim, speedKmh, done, 16);
  await sleep(600);
  await halt(mine);
  await finish(run, name, mine, target);
  return run;
}

const scenarios = {
  wall: speed => wallCase(speed),
  // Parked car along the +z axis (yaw 0): the player passes it on its left side 1.8 m between centres, aimed to rub it.
  side: speed => parkedCase(`side-${speed}`, speed, { targetYaw: 0, aimOffset: -1.85, startX: -2.5, startZ: -30 }),
  nudge: () => parkedCase('nudge', 7, { targetYaw: 0 }),
  crash: () => parkedCase('crash', 70, { targetYaw: 0 }),
};

try {
  assert.ok(chrome, 'Set CHROME_PATH');
  await mkdir(out, { recursive: true });
  if (!dist && process.env.OPENCITY_SCRATCH_DEV !== '1') unlock = await acquireBuildLock(root);
  // OPENCITY_SCRATCH_DEV=1 serves through the Vite dev server (no build, no lock): fine for looking, not for timings.
  const port = Number(process.env.OPENCITY_SCRATCH_PORT ?? 5482);
  if (process.env.OPENCITY_SCRATCH_DEV === '1') {
    server = await createServer({ root, server: { host: '127.0.0.1', port, strictPort: true }, logLevel: 'warn' });
    await server.listen();
    server.httpServer ??= server.httpServer;
    server.resolvedUrls ??= { local: [`http://127.0.0.1:${port}/`] };
  } else server = await preview({ root, build: dist ? { outDir: dist } : undefined, preview: { host: '127.0.0.1', port, strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 180_000,
    args: hardware ? ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu']
      : ['--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  await boot();
  console.log(`booted at ${report.bootQuality} on ${report.webglRenderer}`);
  report.programsAtBoot = await programs();
  const alive = () => page.waitForFunction(() => !window.__opencityTest.player().dead, { polling: 250, timeout: 90_000 }).catch(() => {});
  for (const name of cases) {
    if (!scenarios[name]) continue;
    for (const speed of name === 'wall' || name === 'side' ? speeds : [0]) {
      await alive();
      try { await scenarios[name](speed); }
      catch (error) {
        await page.screenshot({ path: resolve(out, `${name}-${speed}-FAILED.png`) }).catch(() => {});
        report.runs.push({ case: name, speed, failure: error.message });
        console.log(`FAIL ${name} ${speed}: ${(error.stack ?? error.message).split(/\r?\n/).slice(0, 3).join(' | ')}`);
        process.exitCode = 1;
        await releaseAll().catch(() => {});
      }
    }
  }
  report.pool = await T('scratchPool');
  if (report.errors.length) console.log(`page errors: ${[...new Set(report.errors)].slice(0, 6).join(' | ')}`);
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n').catch(() => {});
  await browser?.close();
  if (server?.close) await server.close(); else if (server) { server.httpServer.closeAllConnections?.(); await new Promise(done => server.httpServer.close(done)); }
  unlock();
  console.log(`report: ${resolve(out, 'report.json')}`);
}
