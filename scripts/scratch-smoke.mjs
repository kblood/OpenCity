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
import './lib/polling-floor.mjs';
import { createServer, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';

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
  while (Date.now() - start < 5000) { if (speedOf(await car(id)) < 0.4) break; await sleep(100); }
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
  console.log(`${name}: worst frames [s, ms] ${JSON.stringify(run.worstFrames)}`);
  console.log(`${name}: ${JSON.stringify(run.cars)} pool ${JSON.stringify(run.pool)} programs ${run.programsBefore}->${run.programsAfter}`);
}

async function boot() {
  const url = new URL('?test=1&debug=1', server.resolvedUrls.local[0]);
  for (const key of ['damageRig', 'carVisual', 'scratches']) if (arg(key)) url.searchParams.set(key, arg(key));
  url.searchParams.set('quality', quality);
  if (cases.includes('ab')) {
    url.searchParams.set('ambient', 'off');
    url.searchParams.set('daySeconds', '1e15');
  }
  await page.goto(url.href);
  await wait(() => window.__opencityTest && window.__opencity.getFrameCount() > 0);
  await page.evaluate(() => window.__opencity.waitForActivation());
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
  for (let flat = 0, last = -1, tries = 0; flat < 6 && tries < 120; tries++) { const now = await programs(); flat = now === last ? flat + 1 : 0; last = now; await sleep(500); }
  const [tx, , tz] = (await car(target)).position;
  run.programsBefore = await programs();
  // Side swipe: hold the clear line 0.2 m wide of the parked car until the nose has passed its tail, then lean 0.15 m into it.
  const aim = aimOffset === null ? () => [tx, tz] : state => [tx + aimOffset + (state.position[2] > tz - 4.4 ? 0.3 : -0.1), state.position[2] + 8];
  const done = state => aimOffset === null ? (state.scratches?.length > 0 && speedOf(state) < 0.5) || state.position[2] > tz + 3
    : state.position[2] > (throughZ ?? tz + 9);
  // Frame times through the drive and the hit (rAF deltas), to compare a crash with and without --scratches=off.
  await page.evaluate(() => { window.__fr = []; let last = performance.now(); const step = now => { window.__fr.push([now, now - last]); last = now; if (!window.__frStop) requestAnimationFrame(step); }; window.__frStop = false; requestAnimationFrame(step); });
  run.trace = await drive(mine, aim, speedKmh, done, 16);
  run.worstFrames = await page.evaluate(() => { window.__frStop = true; const t0 = window.__fr[0][0]; return window.__fr.filter(f => f[1] > 40).sort((a, b) => b[1] - a[1]).slice(0, 5).map(f => [Math.round((f[0] - t0) / 100) / 10, Math.round(f[1])]); });
  await sleep(600);
  await halt(mine);
  if (process.env.OPENCITY_SMOKE_GLSPY === '1') {
    run.links = await page.evaluate(() => { const t0 = window.__fr?.[0]?.[0] ?? 0; const seen = new Set(window.__links.filter(l => l.at < t0).map(l => l.hash)); return window.__links.filter(l => l.at >= t0).map(l => ({ s: Math.round((l.at - t0) / 100) / 10, hash: l.hash, len: l.len, seenBefore: seen.has(l.hash), scratch: l.scratch })); });
    console.log(`${name}: links after the drive started ${JSON.stringify(run.links)}`);
  }
  await finish(run, name, mine, target);
  return run;
}

// Unscratched paint must render exactly as it did before the scratch system: parked clean cars from the catalogue under fixed
// light, photographed from the hood and roof side. Run once as is and once with --scratches=off (same --tag suffix), then scripts/scratch-ab.mjs.
async function abCase() {
  const run = { case: 'ab' };
  report.runs.push(run);
  const models = ['aster_sedan', 'vireo_coupe', 'mote_hatch', 'halden_suv', 'tolvan_box'];
  for (const group of [models.slice(0, 4), models.slice(4)]) {
    const { cars } = await T('run', 'vehicle-crash', { cars: group.map((modelId, i) => ({ modelId, at: [i * 4.2 - 6.3, 0], yaw: 0 })), watch: [0, -14] });
    await T('setEnvironment', { hour: 12, weather: 'clear' });
    await frames(30);
    for (const [index, id] of cars.entries()) {
      await wait(id => Number.isInteger(window.__opencityTest.visualLod(id)), id);
      const state = await car(id);
      const [x, y, z] = state.position;
      for (const [label, eye] of [['hood', [x - 1.4, y + 2.4, z + 5.2]], ['roof', [x + 2.2, y + 3.1, z - 2.6]]]) {
        await T('lookAt', eye, [x, y + 1, z]);
        await frames(12);
        await shot(`ab-${group[index]}-${label}`, run);
      }
      await T('clearLookAt');
    }
  }
  return run;
}

// A respray at the C8 garage covers the scratches: put the player's car in the respray zone, stroke its flank by hand, check the paint and the
// damage record, press U (respray), then check both are clean again. Scratches then are photographed before and after.
async function resprayCase() {
  const run = { case: 'respray' };
  report.runs.push(run);
  await T('run', 'perf-idle');
  await page.evaluate(() => window.__opencityTest.moneyFixture.stageRespray());
  await wait(() => Boolean(window.__opencityTest.player().car));
  const id = await page.evaluate(() => window.__opencityTest.player().car);
  await frames(20);
  const strokes = [
    { k: 0, a: [0.97, 0.62, 1.9], b: [0.97, 0.62, -1.9], n: [1, 0, 0], w: 0.05, s: 0.95, seed: 11 },
    { k: 0, a: [0.97, 0.84, 1.2], b: [0.97, 0.84, -1.4], n: [1, 0, 0], w: 0.04, s: 0.8, seed: 12 },
    { k: 1, a: [0.5, 0.95, 2.3], b: [0.5, 0.95, 2.3], n: [0, 0, 1], w: 0.18, s: 0.8, seed: 13 },
  ];
  run.added = await T('scratchAdd', id, strokes);
  await frames(30);
  run.before = { info: await T('scratchInfo', id), recorded: (await car(id)).scratches?.length ?? 0 };
  await T('lookAt', ...(await resprayEye(id)));
  await frames(10);
  await shot('respray-before', run);
  await T('clearLookAt');
  await wait(() => document.querySelector('.wallet-prompt')?.textContent.includes('Respray'));
  await page.keyboard.press('u');
  await wait(id => (window.__opencityTest.scratchInfo(id)?.strokes ?? 0) === 0 && !window.__opencityTest.car(id).scratches?.length, id);
  await frames(30);
  run.after = { info: await T('scratchInfo', id), recorded: (await car(id)).scratches?.length ?? 0 };
  await T('lookAt', ...(await resprayEye(id)));
  await frames(10);
  await shot('respray-after', run);
  await T('clearLookAt');
  assert.ok(run.before.recorded === strokes.length && (run.before.info?.strokes ?? 0) === strokes.length, `respray: strokes did not land ${JSON.stringify(run.before)}`);
  assert.equal(run.after.recorded, 0, 'respray: the damage record still holds scratches');
  console.log('respray:', JSON.stringify({ before: run.before, after: run.after }));
  return run;
}
async function resprayEye(id) {
  const state = await car(id);
  const [x, y, z] = state.position;
  const yaw = yawOf(state.quaternion);
  // The car's left flank (+x in its frame), from 3 m out and a little above.
  return [[x + 3 * Math.cos(yaw), y + 1.4, z - 3 * Math.sin(yaw)], [x, y + 0.7, z]];
}

// First-scratch hitch: frame times (rAF deltas) for 1.5 s around the first strokes on a visible car, then around a second batch. Run it with and
// without --scratches=off: the difference is what the scratch system costs the first time a car is scratched.
async function hitchCase() {
  const run = { case: 'hitch' };
  report.runs.push(run);
  const { cars: [first] } = await T('run', 'vehicle-crash', { cars: [{ modelId: model, at: [0, -2], yaw: 0 }], watch: [-6, -10] });
  await T('benchmarkContinuousRender');
  await T('setEnvironment', { hour: 12, weather: 'clear' });
  await frames(40);
  const [x, y, z] = (await car(first)).position;
  await T('lookAt', [x + 3.2, y + 1.6, z - 1], [x, y + 0.7, z]);
  await frames(40);
  // Let the scene finish compiling what it has not seen yet (the program count is flat for 3 s) so only the scratch cost is measured.
  for (let flat = 0, last = -1, tries = 0; flat < 6 && tries < 120; tries++) { const now = await programs(); flat = now === last ? flat + 1 : 0; last = now; await sleep(500); }
  const sample = () => page.evaluate(() => new Promise(done => {
    const deltas = []; let last = performance.now();
    const step = now => { deltas.push(now - last); last = now; if (now - window.__hitchStart < 1500) requestAnimationFrame(step); else done(deltas); };
    window.__hitchStart = performance.now();
    requestAnimationFrame(step);
  }));
  const stroke = (seed, zz) => ({ k: 0, a: [0.97, 0.62, zz], b: [0.97, 0.62, zz - 1.8], n: [1, 0, 0], w: 0.05, s: 0.9, seed });
  const measure = async (strokes) => {
    const programsBefore = await programs();
    const sampling = sample();
    await sleep(120);
    await T('scratchAdd', first, strokes);
    const deltas = await sampling;
    deltas.sort((a, b) => a - b);
    return { p95: round(deltas[Math.ceil(deltas.length * 0.95) - 1], 2), max: round(deltas.at(-1), 1), over25: deltas.filter(d => d > 25).length, frames: deltas.length, programs: (await programs()) - programsBefore };
  };
  run.quiet = await measure([]);
  run.first = await measure([stroke(21, 1.9)]);
  run.second = await measure([stroke(22, 0.2)]);
  console.log('hitch:', JSON.stringify({ quiet: run.quiet, first: run.first, second: run.second, pool: await T('scratchPool') }));
  return run;
}

const scenarios = {
  hitch: () => hitchCase(),
  respray: () => resprayCase(),
  ab: () => abCase(),
  wall: speed => wallCase(speed),
  // Parked car along the +z axis (yaw 0): the player passes it on its left side 1.8 m between centres, aimed to rub it.
  side: speed => parkedCase(`side-${speed}`, speed, { targetYaw: 0, aimOffset: -1.85, startX: -2.5, startZ: -30 }),
  nudge: () => parkedCase('nudge', 7, { targetYaw: 0 }),
  crash: () => parkedCase('crash', 70, { targetYaw: 0, startX: -2.5, startZ: -30 }),
};

try {
  assert.ok(chrome, 'Set CHROME_PATH');
  await mkdir(out, { recursive: true });
  if (!dist && !process.env.OPENCITY_LOCK_HELD && process.env.OPENCITY_SCRATCH_DEV !== '1') unlock = await acquireBuildLock(root);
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
    args: chromeArgs({ uncapped: flag('uncapped') }),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  page = await browser.newPage();
  if (process.env.OPENCITY_SMOKE_GLSPY === '1') {
    // Log every shader program link (time, whether it carries the scratch patch, its #define set) to see what compiles at a hit.
    await page.evaluateOnNewDocument(() => {
      const sources = new WeakMap(); window.__links = [];
      const proto = WebGL2RenderingContext.prototype, shaderSource = proto.shaderSource, attach = proto.attachShader, link = proto.linkProgram;
      proto.shaderSource = function (shader, text) { sources.set(shader, text); return shaderSource.call(this, shader, text); };
      proto.attachShader = function (program, shader) { (sources.get(program) ?? sources.set(program, []).get(program)).push(sources.get(shader) ?? ''); return attach.call(this, program, shader); };
      proto.linkProgram = function (program) { const t = performance.now(), out = link.call(this, program); const text = (sources.get(program) ?? []).join(String.fromCharCode(10));
        let h = 5381; for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0; window.__links.push({ at: Math.round(t), hash: h, len: text.length, scratch: text.includes('uScratchMap'), defines: [...text.matchAll(/#define (USE_[A-Z_]+|[A-Z_]*SCRATCH[A-Z_]*|NUM_[A-Z_]+ [0-9]+)/g)].map(m => m[1]).slice(0, 30).join(' ') }); return out; };
    });
  }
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
