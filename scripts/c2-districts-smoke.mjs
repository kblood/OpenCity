import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { generateCity } from '../src/game/city/generate.js';
import { districtAt } from '../src/game/city/districts.js';
import { districtParking, parkedCars } from '../src/game/vehicles/parking.js';
import { createTrafficGraph, projectArc, sampleArc } from '../src/systems/traffic/graph.js';
import { acquireBuildLock } from './build-lock.mjs';

const city = generateCity({ seed: 1704, expanded: true });
const legacyParking = parkedCars(city);
const curbLanes = new Set([...legacyParking, ...districtParking(city, legacyParking.length + 1)].map(car => car.lane));
const graph = createTrafficGraph(city.laneGraph, { parallelSpacing: 2.65, laneOffsets: edge => curbLanes.has(edge.id) ? [-1.25] : undefined });
const out = resolve(process.env.OPENCITY_C2_OUTPUT ?? 'test-results/c2-districts');
const port = Number(process.env.OPENCITY_C2_PORT ?? 5663);
const outDir = process.env.OPENCITY_C2_BUILD ?? 'dist';
const executablePath = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const photosOnly = process.argv.includes('--photos-only');
const ambient = process.argv.includes('--ambient');
const report = { errors: [], assets: [], photos: [], checks: {}, visited: {}, drive: [] };
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const keys = new Map();
await mkdir(out, { recursive: true });
const release = await acquireBuildLock(process.cwd());
let server, browser, page;

function nearest(point, yaw, filter = () => true) {
  let best, low = Infinity;
  for (const lane of graph.lanes) {
    if (!filter(lane)) continue;
    const at = projectArc(lane, point);
    const score = at.distance + 18 * (1 - Math.cos(at.yaw - yaw));
    if (score < low) { best = lane; low = score; }
  }
  return best;
}

function plan() {
  const start = { x: 25, y: 0, z: -1.7 };
  const stages = [
    { name: 'Alderbank', point: { x: -211, z: -3 }, yaw: -Math.PI / 2 },
    { name: 'Brindle Quay', point: { x: 211, z: 51 }, yaw: Math.PI / 2 },
    { name: 'Mallowmere Park', point: { x: 26, z: 189 }, yaw: -Math.PI / 2 },
    { name: 'Outer Reach', id: 'reach:ramp:1:inner:on', ratio: 0.99 },
    { name: 'North exit', id: 'reach:ramp:-1:inner:off', ratio: 0.98 },
    { name: 'Cinderworks', point: { x: -3, z: -217 }, yaw: 0 },
  ];
  const first = nearest(start, -Math.PI / 2);
  const position = sampleArc(first, projectArc(first, start).s);
  const parts = [];
  let previous = first;
  let from = projectArc(first, start).s;
  for (const stage of stages) {
    const lane = stage.id ? graph.byId.get(stage.id) : nearest(stage.point, stage.yaw, edge => !edge.type);
    if (!stage.id && parts.length < 3) for (const ramp of city.rampEnds) graph.setClosed(ramp.id);
    else for (const ramp of city.rampEnds) graph.setClosed(ramp.id, false);
    const route = graph.route(previous.id, lane.id);
    assert.ok(route, `route to ${stage.name}`);
    const to = stage.ratio === undefined ? projectArc(lane, stage.point).s : lane.length * stage.ratio;
    parts.push({ stage, lane, route, from, to });
    previous = lane;
    from = to;
  }
  const segments = [];
  let end = 0;
  for (const { stage, route, from, to } of parts) {
    for (const [i, id] of route.entries()) {
      const edge = graph.byId.get(id);
      const lo = i ? 0 : from;
      const hi = i === route.length - 1 ? to : edge.length;
      const points = [sampleArc(edge, lo), ...edge.segments.filter(segment => segment.start > lo && segment.start < hi)
        .map(segment => segment.a), sampleArc(edge, hi)];
      const limit = edge.type === 'mainline' ? 22 : edge.type === 'ramp' ? 10 : edge.turn && edge.turn !== 'straight' ? 4.7 : 12.5;
      for (let j = 1; j < points.length; j++) {
        const a = points[j - 1], b = points[j], size = distance(a, b);
        if (size < 0.001) continue;
        segments.push({ a, b, size, offset: end, limit, stage: stage.name });
        end += size;
      }
    }
  }
  return { position, segments, end };
}

async function setKey(key, down) {
  if ((keys.get(key) ?? false) === down) return;
  if (down) await page.keyboard.down(key);
  else await page.keyboard.up(key);
  keys.set(key, down);
}

const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 30_000 }, ...args);
const state = () => page.evaluate(() => {
  const game = window.__opencity;
  const { car } = game.getDriveState();
  if (!car) return null;
  const [x, y, z] = car.position, [qx, qy, qz, qw] = car.quaternion;
  return { x, y, z, speed: car.speed, yaw: Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy)),
    district: document.querySelector('.district-label')?.textContent };
});

async function capture(name) {
  const filename = resolve(out, `${name}.png`);
  await page.screenshot({ path: filename });
  report.photos.push(filename);
}

async function photos() {
  const shots = [
    ['ledger', [16, 30, -26], [[19, 5, 47], [-48, 29, 55]]],
    ['alderbank', [-215, 0, -72], [[-188, 3.9, -42], [-231, 15, -29]]],
    ['brindle-quay', [216, 14, 24], [[181, 5, 1], [268, 21, 77]]],
    ['cinderworks', [75, 18, -213], [[44, 5, -188], [132, 22, -256]]],
    ['mallowmere', [24, 0, 168], [[4, 4.2, 139], [47, 21, 205]]],
    ['outer-reach', [35, 5.4, -296], [[-43, 9.5, -294], [69, 25, -315]]],
  ];
  for (const [name, at, eyes] of shots) {
    for (const [i, eye] of eyes.entries()) {
      await page.evaluate(({ at, eye }) => {
        window.__opencity.player.teleport({ position: [eye[0], eye[1] > 4 ? 0.16 : 0, eye[2]], yaw: 0 });
        window.__opencityTest.lookAt(eye, [at[0], at[1] + 2.4, at[2]]);
      }, { at, eye });
      await delay(700);
      await capture(`${name}-${i + 1}`);
    }
  }
  await page.evaluate(() => window.__opencityTest.clearLookAt());
}

async function drive() {
  const { position, segments, end } = plan();
  const id = await page.evaluate(at => {
    const fixture = window.__opencityTest;
    const id = fixture.spawnCar([at.x, 0.02, at.z], { yaw: at.yaw });
    fixture.approachSeat(id, 'driver');
    return id;
  }, position);
  await page.keyboard.press('f');
  await wait(id => window.__opencityTest.player().car === id, id);
  await delay(350);
  await page.evaluate(() => {
    let last = performance.now();
    window.__c2Frames = [];
    window.__c2SlowFrames = [];
    window.__c2LongTasks = [];
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.__c2LongTasks.push([entry.startTime, entry.duration]);
    });
    observer.observe({ type: 'longtask' });
    window.__c2Observer = observer;
    window.__c2Capture = true;
    function frame(now) {
      if (!window.__c2Capture) return;
      const interval = now - last;
      window.__c2Frames.push(interval);
      if (interval > 40) {
        const debug = window.__opencity;
        const car = debug.getDriveState().car;
        window.__c2SlowFrames.push({ start: last, end: now, position: car?.position, speed: car?.speed,
          district: document.querySelector('.district-label')?.textContent, streaming: debug.getStreaming?.() });
      }
      last = now;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
  const started = Date.now();
  let latest = started, lastAdvance = started, checkedDistance = 0, cursor = 0, progress = 0, checkpoint;
  report.drive.push({ at: 0, ...await state() });
  while (Date.now() - started < 205_000) {
    const at = await state();
    assert.ok(at, 'player remains at the wheel');
    report.visited[districtAt(city, at)] = true;
    let best = Infinity, chosen = cursor, advance = progress;
    for (let i = Math.max(0, cursor - 2); i < segments.length; i++) {
      const s = segments[i];
      if (s.offset > progress + 30) break;
      const dx = s.b.x - s.a.x, dz = s.b.z - s.a.z;
      const t = Math.max(0, Math.min(1, ((at.x - s.a.x) * dx + (at.z - s.a.z) * dz) / s.size ** 2));
      const along = s.offset + s.size * t;
      const height = (s.a.y ?? 0) + ((s.b.y ?? 0) - (s.a.y ?? 0)) * t;
      const gap = Math.hypot(at.x - s.a.x - dx * t, at.z - s.a.z - dz * t, (at.y - height) * 2);
      if (gap < best) { best = gap; chosen = i; advance = along; }
    }
    cursor = Math.max(cursor, chosen);
    progress = Math.max(progress, advance);
    if (progress - checkedDistance > 2) {
      checkedDistance = progress;
      lastAdvance = Date.now();
    }
    if (!checkpoint && at.y > 5.3) {
      checkpoint = { x: at.x, y: at.y, z: at.z };
      await page.keyboard.press('k');
    }
    if (Date.now() - latest > 1200) {
      report.drive.push({ at: Date.now() - started, progress, stage: segments[cursor].stage, ...at });
      latest = Date.now();
    }
    if (progress > end - 3 && best < 4) break;
    assert.ok(Date.now() - lastAdvance < 12_000, `stalled at ${progress.toFixed(1)} m, ${JSON.stringify(at)}`);
    assert.ok(best < 10, `left planned route at ${progress.toFixed(1)} m, ${JSON.stringify(at)}`);
    const look = Math.min(end, progress + 3.2 + Math.max(0, at.speed) * 0.51);
    let i = cursor, speed = segments[cursor].limit;
    while (i + 1 < segments.length && segments[i].offset + segments[i].size < look) i++;
    for (let j = cursor; j < segments.length && segments[j].offset < progress + 40; j++) {
      const left = Math.max(0, segments[j].offset - progress);
      speed = Math.min(speed, Math.sqrt(segments[j].limit ** 2 + 2 * 4.0 * left));
    }
    const s = segments[i], t = Math.min(1, Math.max(0, (look - s.offset) / s.size));
    const yaw = Math.atan2(s.a.x + (s.b.x - s.a.x) * t - at.x, s.a.z + (s.b.z - s.a.z) * t - at.z);
    const angle = wrap(yaw - at.yaw);
    await setKey('a', angle > 0.048);
    await setKey('d', angle < -0.048);
    await setKey('w', at.speed < speed - 0.25);
    await setKey('s', at.speed > speed + 1.15);
    await delay(38);
  }
  for (const key of keys.keys()) await setKey(key, false);
  report.checks.metres = progress;
  report.checks.plannedMetres = end;
  report.checks.reachedGoal = progress > end - 3;
  report.checks.frames = await page.evaluate(() => {
    window.__c2Capture = false;
    window.__c2Observer.disconnect();
    const ordered = window.__c2Frames.slice(1).sort((a, b) => a - b);
    return { samples: ordered.length, p95: ordered[Math.ceil(ordered.length * 0.95) - 1],
      max: ordered.at(-1), over50: ordered.filter(ms => ms > 50).length,
      slow: window.__c2SlowFrames, longTasks: window.__c2LongTasks };
  });
  report.checks.streaming = await page.evaluate(() => window.__opencity.getState().streaming);
  await capture('keyboard-drive-finish');
  if (checkpoint && report.checks.reachedGoal) {
    await page.keyboard.press('l');
    await wait(expected => {
      const position = window.__opencity.getDriveState().car?.position;
      return position && Math.hypot(position[0] - expected.x, position[2] - expected.z) < 7 && position[1] > 4.9;
    }, checkpoint);
    report.checks.highwayQuickLoad = await state();
  }
}

try {
  server = await preview({ build: { outDir }, preview: { host: '127.0.0.1', port, strictPort: true } });
  browser = await puppeteer.launch({ executablePath, headless: true,
    args: ['--enable-gpu', '--enable-webgl', '--ignore-gpu-blocklist'], defaultViewport: { width: 1280, height: 800 } });
  const session = await browser.target().createCDPSession();
  const { gpu } = await session.send('SystemInfo.getInfo');
  report.renderer = gpu.auxAttributes?.glRenderer;
  assert.ok(report.renderer && !/swiftshader|llvmpipe/i.test(report.renderer));
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', response => { if (response.status() >= 400) report.assets.push(response.url()); });
  await page.goto(`http://127.0.0.1:${port}/?debug=1&test=1&seed=1704&hour=12${ambient ? '' : '&ambient=off'}`);
  await wait(() => window.__opencity?.getFrameCount() > 0);
  report.quality = await page.evaluate(() => window.__opencity.getState().quality);
  assert.equal(report.quality, 'MEDIUM');
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await page.mouse.move(640, 396);
  await page.evaluate(() => window.__opencity.waitForActivation());
  let driveError;
  if (!photosOnly) {
    try { await drive(); }
    catch (error) {
      driveError = error;
      await capture('keyboard-drive-failure');
    }
    for (const key of keys.keys()) await setKey(key, false);
    await page.evaluate(() => {
      window.__c2Capture = false;
      window.__opencityTest.reset();
    });
  }
  await photos();
  await page.evaluate(pose => window.__opencity.player.teleport(pose), city.spawns.player);
  await delay(250);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.pause-menu[open]');
  await capture('pause-map');
  const map = await page.$eval('.pause-menu canvas', (canvas, edge) => {
    const r = canvas.getBoundingClientRect();
    return { x: r.x + r.width / 2, z: r.y + r.height / 2, scale: r.height / (edge * 2.12) };
  }, city.cityEdge);
  await page.mouse.click(map.x - 26 * map.scale, map.z + (city.highway.edge - 5) * map.scale);
  await page.click('[data-tab="resume"]');
  await wait(() => window.__opencity.navigation.route().some(point => point.y > 4));
  report.checks.gps = await page.evaluate(() => ({
    points: window.__opencity.navigation.route().length,
    maxHeight: Math.max(...window.__opencity.navigation.route().map(point => point.y ?? 0)),
  }));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.pause-menu[open]');
  await capture('pause-gps');
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.assets, []);
  if (driveError) throw driveError;
  if (!photosOnly) {
    assert.ok(report.checks.reachedGoal, 'continuous keyboard drive reached the north exit');
    assert.ok(Object.keys(report.visited).length === 6, 'all five districts and the highway were visited');
    assert.equal(report.checks.frames.over50, 0, 'no frame above 50 ms during the drive');
  }
} catch (error) {
  report.failure = error.stack;
  if (page) await capture('failure').catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.close();
  release();
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ renderer: report.renderer, quality: report.quality, visited: report.visited, checks: report.checks,
    last: report.drive.at(-1), failure: report.failure }, null, 2));
}
