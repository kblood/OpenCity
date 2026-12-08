// R4-5 hitch bench: a long drive across the real city (?world=real) as the player, on each tier, measuring the frame-time
// spikes: p50/p95/p99, the worst frame, frames over 33 ms and 50 ms, and which of the slow frames had tile-streaming work in
// them (the city view's and the physics' tile streams, the R4-5 build queue). `--variants off,on` runs the same build with
// ?tileWorker=off (the synchronous boot-time tile build, today's behaviour) and on (tiles built in Workers, uploaded under a
// frame budget), interleaved per tier on one machine; `--first 1` swaps the order, so a pair of jobs covers both run orders.
//
//   node scripts/gpu-run.mjs --lane=r4-5 -- node scripts/r4-5-hitch.mjs --label ab1 --tiers HIGH,MEDIUM
//   node scripts/gpu-run.mjs --lane=r4-5 --same-machine-as=<job> -- node scripts/r4-5-hitch.mjs --label ab1r --first 1 --dist <dist>
//
// The route: three straight drives on the arterials, each from one edge of the city to the other (west to east, north to
// south, south to north; --legs overrides them), each in a fresh car the player walks up to and gets into with F, driven
// with real W/A/S/D key presses under pure-pursuit steering at up to --speed m/s (--seconds caps each drive). The recorder
// pauses between drives. Ambient traffic and pedestrians are off (?ambient=off), so the frame times measure the city and its
// streaming, not the crowd, and the route is the same every run.
//
// --shots <seconds>: a chase-camera screenshot every so many seconds (a separate pass: a screenshot stalls the frame, so a
// run that takes them is not timed). Writes test-results/r4-5/hitch/<label>.json and prints one row per run.
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { build, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { exitWith } from './gpu-farm/config.mjs';
import { generateRealCity } from '../src/game/city/real-city.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  label: { type: 'string', default: 'hitch' }, tiers: { type: 'string', default: 'HIGH,MEDIUM,LOW,MINIMAL' }, variants: { type: 'string', default: 'off,on' },
  first: { type: 'string', default: '0' }, dist: { type: 'string' }, port: { type: 'string', default: '5781' }, speed: { type: 'string', default: '24' },
  seconds: { type: 'string', default: '240' }, shots: { type: 'string', default: '0' }, out: { type: 'string', default: 'test-results/r4-5/hitch' },
  legs: { type: 'string', default: '' }, 'route-only': { type: 'boolean' }, extra: { type: 'string', default: '' }, width: { type: 'string', default: '1920' }, height: { type: 'string', default: '1080' },
} }).values;
const dist = resolve(root, options.dist ?? `test-results/r4-5/dist-${options.label}`);
const outDir = resolve(root, options.out);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const shotEvery = Number(options.shots) * 1000;

// --- The route ------------------------------------------------------------------------------------------------------------
const city = generateRealCity({ buildings: true, world: true });
const graph = city.laneGraph;
const nodes = new Map(graph.nodes.map(node => [node.id, node]));
const pointOf = p => Array.isArray(p) ? { x: p[0], z: p[1] } : p;
const out = new Map();
for (const edge of graph.edges) {
  const path = edge.path.map(pointOf);
  let length = 0;
  for (let i = 1; i < path.length; i++) length += Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z);
  // No U-turns (a car cannot turn round on a two-lane street under pure pursuit; the first runs stuck at the map edge).
  const cost = length + (edge.uTurn ? 1e6 : 0) + (edge.kind === 'connector' ? 6 : 0);
  if (!out.has(edge.from)) out.set(edge.from, []);
  out.get(edge.from).push({ edge, path, cost });
}
function nearestNode(x, z) {
  let best = null, bestD = Infinity;
  for (const node of graph.nodes) {
    if (!out.has(node.id)) continue;
    const d = Math.hypot(node.x - x, node.z - z);
    if (d < bestD) { bestD = d; best = node; }
  }
  return best;
}
function shortest(from, to) {
  const dist = new Map([[from, 0]]), prev = new Map(), done = new Set();
  const queue = [[0, from]];
  while (queue.length) {
    queue.sort((a, b) => a[0] - b[0]);
    const [d, id] = queue.shift();
    if (done.has(id)) continue;
    done.add(id);
    if (id === to) break;
    for (const step of out.get(id) ?? []) {
      const next = d + step.cost;
      if (next < (dist.get(step.edge.to) ?? Infinity)) { dist.set(step.edge.to, next); prev.set(step.edge.to, step); queue.push([next, step.edge.to]); }
    }
  }
  const steps = [];
  for (let id = to; id !== from; id = prev.get(id).edge.from) {
    if (!prev.has(id)) throw new Error(`no route ${from} -> ${to}`);
    steps.unshift(prev.get(id));
  }
  return steps;
}
// Straight drives on the arterials, each from one edge of the city to the other (no turns: a car under pure pursuit stuck at
// the junction turns and kerbside parking of every route with turns): west to east, north to south, south to north. Each
// drive starts in a fresh car the player walks up to and gets into; the recorder pauses between drives.
// --legs x:z,x:z/x:z,x:z: drives split by '/', waypoints by ',' (shell- and farm-safe characters only).
const DRIVES = options.legs ? options.legs.split('/').map(d => d.split(',').map(p => p.split(':').map(Number))) : [[[-585, 5], [585, 5]], [[4, 600], [4, -585]], [[-4, -600], [-4, 585]]];
let uTurns = 0;
function routePoints(legs) {
  const route = [];
  let at = nearestNode(...legs[0]);
  for (const [x, z] of legs.slice(1)) {
    const goal = nearestNode(x, z);
    for (const { edge, path } of shortest(at.id, goal.id)) {
      if (edge.uTurn) uTurns++;
      const limit = edge.kind !== 'connector' || edge.turn === 'straight' ? 99 : edge.uTurn ? 5 : 8;
      for (const p of path) {
        const last = route.at(-1);
        if (last && Math.hypot(last.x - p.x, last.z - p.z) < 0.5) { last.limit = Math.min(last.limit, limit); continue; }
        route.push({ x: p.x, z: p.z, limit });
      }
    }
    at = goal;
  }
  // Densify the long straights so pure pursuit has a point every 4 m.
  const points = [];
  for (let i = 0; i < route.length; i++) {
    const a = route[i], b = route[i + 1];
    points.push(a);
    if (!b) break;
    const length = Math.hypot(b.x - a.x, b.z - a.z), n = Math.floor(length / 4);
    // A long segment is a lane (connectors are short): its inside is not limited; the brake pass below slows for its end.
    for (let k = 1; k < n; k++) points.push({ x: a.x + (b.x - a.x) * k / n, z: a.z + (b.z - a.z) * k / n, limit: length > 20 ? 99 : Math.max(a.limit, b.limit) });
  }
  // Slow down ahead of a turn: the limit of a point is reached by the time the car gets there (brake ~6 m/s per 10 m).
  for (let i = points.length - 2; i >= 0; i--) {
    const d = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].z - points[i].z);
    points[i].limit = Math.min(points[i].limit, points[i + 1].limit + d * 0.45);
  }
  return points;
}
const drives = DRIVES.map(routePoints);
const totalPoints = drives.reduce((n, d) => n + d.length, 0);
let routeLength = 0;
for (const points of drives) for (let i = 1; i < points.length; i++) routeLength += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
console.log(`route: ${drives.length} drive(s), ${totalPoints} points, ${(routeLength / 1000).toFixed(2)} km, ${uTurns} U-turn(s)`);
if (options['route-only']) { console.log(JSON.stringify(drives.map(points => points.filter((p, i) => i % 20 === 0 || p.limit < 99).map(p => [Math.round(p.x), Math.round(p.z), Math.round(p.limit)])))); exitWith(0); }

// --- In the page ----------------------------------------------------------------------------------------------------------
/** Frame recorder: rAF timestamps, the tile-stream work stamps per frame, and long animation frames with script attribution. */
function installRecorder() {
  // `on` false pauses it (between drives: a null frame marks the gap); `alive` false stops it.
  const rec = { frames: [], work: [], loaf: [], on: true, alive: true };
  window.__r45 = rec;
  let lastView = null, lastPhysics = null, lastBuild = null;
  const tick = time => {
    if (!rec.alive) return;
    if (!rec.on) {
      if (rec.frames.at(-1) !== null) { rec.frames.push(null); rec.work.push(null); }
      requestAnimationFrame(tick);
      return;
    }
    const s = window.__opencity.getStreaming();
    const view = s.view?.lastWorkAt ?? null, physics = s.physics?.lastWorkAt ?? null;
    const buildAt = s.build?.lastWorkAt ?? null;
    // The work stamp of the frame that just ran (it ran before this callback, in the game's own rAF callback or a task).
    rec.frames.push(time);
    rec.work.push([view !== lastView ? 1 : 0, physics !== lastPhysics ? 1 : 0, buildAt !== lastBuild ? +(s.build?.lastWorkMs ?? 0).toFixed(2) : 0]);
    lastView = view; lastPhysics = physics; lastBuild = buildAt;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  try {
    rec.observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (!rec.on || entry.duration < 50) continue;
        rec.loaf.push({ start: entry.startTime, duration: entry.duration, blocking: entry.blockingDuration, render: entry.renderStart ? entry.startTime + entry.duration - entry.renderStart : 0,
          scripts: (entry.scripts ?? []).filter(s => s.duration > 4).map(s => ({ invoker: s.invoker, fn: s.sourceFunctionName, url: (s.sourceURL ?? '').split('/').pop(), char: s.sourceCharPosition, ms: +s.duration.toFixed(1) })) });
      }
    });
    rec.observer.observe({ type: 'long-animation-frame', buffered: false });
  } catch { /* no LoAF */ }
}

function summarise(rec) {
  const intervals = [];
  for (let i = 1; i < rec.frames.length; i++) {
    if (rec.frames[i] === null || rec.frames[i - 1] === null) continue;
    const [view, physics, build] = rec.work[i - 1] ?? [0, 0, 0];
    intervals.push({ at: rec.frames[i - 1], ms: rec.frames[i] - rec.frames[i - 1], tile: view || physics || build > 0 });
  }
  const values = intervals.map(f => f.ms).sort((a, b) => a - b);
  const q = p => values.length ? +values[Math.max(0, Math.ceil(values.length * p) - 1)].toFixed(2) : null;
  const slow = intervals.filter(f => f.ms > 50);
  // A slow frame is a tile-build frame when tile work ran in it (or in the frame just before: an upload lands in the next draw).
  const tileSlow = intervals.filter((f, i) => f.ms > 50 && (f.tile || intervals[i - 1]?.tile));
  return { frames: intervals.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1), over33: values.filter(v => v > 33.4).length,
    over50: slow.length, tileOver50: tileSlow.length, tileMax: tileSlow.length ? +Math.max(...tileSlow.map(f => f.ms)).toFixed(1) : 0,
    tileFrames: intervals.filter(f => f.tile).length,
    // The frames with tile-stream or build work in them (or just after it), against the rest: the cost of a tile coming in.
    tileFrameMs: (() => {
      const own = intervals.filter((f, i) => f.tile || intervals[i - 1]?.tile).map(f => f.ms).sort((a, b) => a - b);
      const at = p => own.length ? +own[Math.max(0, Math.ceil(own.length * p) - 1)].toFixed(1) : null;
      return { n: own.length, p50: at(0.5), p95: at(0.95), max: at(1) };
    })(),
    slow: slow.slice(0, 40).map(f => ({ at: +f.at.toFixed(0), ms: +f.ms.toFixed(1), tile: f.tile })),
    loaf: rec.loaf.slice(0, 40) };
}

// --- The runs -------------------------------------------------------------------------------------------------------------
const release = await acquireBuildLock(root);
const result = { label: options.label, routeKm: +(routeLength / 1000).toFixed(2), speed: Number(options.speed), runs: [] };
let server, browser, failed = false;
try {
  await mkdir(outDir, { recursive: true });
  if (!options.dist) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 240_000,
    defaultViewport: { width: Number(options.width), height: Number(options.height) }, args: chromeArgs({ extra: ['--use-angle=d3d11'] }) });
  const variants = options.variants.split(',');
  if (options.first === '1') variants.reverse();
  for (const tier of options.tiers.toUpperCase().split(',')) {
    for (const variant of variants) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', m => { if (m.type() === 'error' && !/404|favicon/.test(m.text())) errors.push(m.text().slice(0, 300)); });
      const url = new URL(server.resolvedUrls.local[0]);
      url.search = new URLSearchParams({ test: '1', debug: '1', world: 'real', quality: tier, hour: '14', daySeconds: '1e15', weather: 'clear', ambient: 'off',
        tileWorker: variant, ...Object.fromEntries(new URLSearchParams(options.extra)) });
      const t0 = Date.now();
      await page.goto(url.href, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, { timeout: 180_000, polling: 100 });
      const firstFrameMs = Date.now() - t0;
      const boot = await page.evaluate(() => Object.fromEntries(performance.getEntriesByType('measure').filter(m => m.name.startsWith('OpenCity'))
        .map(m => [m.name.replace('OpenCity ', ''), +(m.startTime + m.duration).toFixed(0)])));
      await page.evaluate(() => window.__opencity.waitForActivation());
      await page.evaluate(() => window.__opencityTest.farField?.ready());
      const adapter = await page.evaluate(() => {
        const gl = document.querySelector('#game canvas').getContext('webgl2');
        return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
      });
      if (!/NVIDIA|AMD|Intel/.test(adapter)) throw new Error('hardware renderer required, got ' + adapter);
      await page.click('#capture');
      await page.waitForFunction(() => document.pointerLockElement, { timeout: 30_000 });
      const timed = !shotEvery;
      const keys = { KeyW: false, KeyS: false, KeyA: false, KeyD: false };
      const press = async (code, down) => { if (keys[code] === down) return; keys[code] = down; await (down ? page.keyboard.down(code) : page.keyboard.up(code)); };
      let shots = 0, nextShot = Date.now() + 1500, maxSpeed = 0, distance = 0, unstuck = 0, done = 0, car = null;
      const started = Date.now();
      for (const [d, points] of drives.entries()) {
        if (car !== null) {
          // Out of the last car (stopped), as the player.
          await press('KeyS', true);
          await page.waitForFunction(() => Math.abs(window.__opencity.getDriveState().car?.speed ?? 0) < 0.5, { timeout: 20_000, polling: 100 });
          await press('KeyS', false);
          await page.keyboard.press('KeyF');
          await page.waitForFunction(() => { const p = window.__opencityTest.player(); return !p.car && !p.transfer; }, { timeout: 20_000, polling: 100 });
          await delay(800);
        }
        // As the player: a car set down at the start of the drive, F to get in, then the drive with real keys.
        const [p0, p1] = [points[0], points[3]];
        const yaw = Math.atan2(p1.x - p0.x, p1.z - p0.z);
        car = await page.evaluate((x, z, yaw) => window.__opencityTest.spawnCar([x, 0.4, z], { yaw, modelId: 'aster_sedan', paint: '#2d4664' }), p0.x, p0.z, yaw);
        await delay(600);
        await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), car);
        await page.waitForFunction(() => !document.getElementById('vehicle-prompt').hidden, { timeout: 15_000, polling: 50 });
        await page.keyboard.press('KeyF');
        await page.waitForFunction(id => { const p = window.__opencityTest.player(); return p.car === id && (!p.transfer || p.transfer.kind === 'seated'); },
          { timeout: 40_000, polling: 100 }, car).catch(async error => {
          throw new Error(`drive ${d}: not seated in car ${car}: ${JSON.stringify(await page.evaluate(() => window.__opencityTest.player()))}`, { cause: error });
        });
        console.log(`drive ${d}: seated at ${p0.x.toFixed(0)},${p0.z.toFixed(0)}`);
        await delay(2500);
        if (timed) await page.evaluate(d => { if (d === 0) return false; window.__r45.on = true; return true; }, d).then(resumed => resumed || page.evaluate(installRecorder));
        let index = 0, last = null, stuckSince = null;
        const start = Date.now();
        while (Date.now() - start < Number(options.seconds) * 1000) {
          const p = await page.evaluate(id => {
            const c = window.__opencityTest.car(id), [qx, qy, qz, qw] = c.quaternion;
            return { x: c.position[0], z: c.position[2], yaw: Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qy * qy + qx * qx)), speed: window.__opencity.getDriveState().car?.speed ?? 0 };
          }, car);
          if (last) distance += Math.hypot(p.x - last.x, p.z - last.z);
          last = p;
          maxSpeed = Math.max(maxSpeed, p.speed);
          while (index < points.length - 1 && Math.hypot(points[index].x - p.x, points[index].z - p.z) < 6) index++;
          // Do not fall behind a point the car has passed without coming within 6 m of it.
          for (let k = index + 1; k < Math.min(points.length, index + 8); k++) {
            if (Math.hypot(points[k].x - p.x, points[k].z - p.z) < Math.hypot(points[index].x - p.x, points[index].z - p.z)) index = k;
          }
          if (index >= points.length - 2) break;
          const lookAhead = Math.max(2, Math.round((5 + Math.abs(p.speed) * 0.55) / 4));
          const look = points[Math.min(points.length - 1, index + lookAhead)];
          let err = Math.atan2(look.x - p.x, look.z - p.z) - p.yaw;
          err = Math.atan2(Math.sin(err), Math.cos(err));
          await press('KeyA', err > 0.04);
          await press('KeyD', err < -0.04);
          const target = Math.min(Number(options.speed), points[index].limit, Math.abs(err) > 0.45 ? 7 : 99);
          // Stuck (a parked car or a kerb): back off for a second, steering the other way, then go on.
          stuckSince = Math.abs(p.speed) < 0.8 ? stuckSince ?? Date.now() : null;
          if (stuckSince && Date.now() - stuckSince > 1500) {
            unstuck++;
            await press('KeyW', false);
            await press('KeyA', err < 0); await press('KeyD', err >= 0);
            await press('KeyS', true);
            await delay(1300);
            await press('KeyS', false);
            stuckSince = null;
            continue;
          }
          await press('KeyW', p.speed < target);
          await press('KeyS', p.speed > target + 2.5);
          if (shotEvery && Date.now() > nextShot) {
            nextShot = Date.now() + shotEvery;
            await page.screenshot({ path: resolve(outDir, `${options.label}-${tier.toLowerCase()}-${variant}-${String(shots++).padStart(2, '0')}.jpg`), type: 'jpeg', quality: 82 });
          }
          await delay(45);
        }
        for (const code of Object.keys(keys)) await press(code, false);
        if (timed) await page.evaluate(() => { window.__r45.on = false; });
        done += index;
      }
      const driveSeconds = (Date.now() - started) / 1000;
      const summary = timed ? await page.evaluate(() => { window.__r45.alive = false; window.__r45.observer?.disconnect(); return window.__r45; }).then(summarise) : null;
      const streaming = await page.evaluate(() => window.__opencity.getStreaming());
      const row = { tier, variant, adapter, firstFrameMs, boot, driveSeconds: +driveSeconds.toFixed(1), km: +(distance / 1000).toFixed(2), routeDone: +(done / totalPoints).toFixed(2),
        maxSpeed: +maxSpeed.toFixed(1), unstuck, shots, ...summary, streaming, errors: errors.slice(0, 5) };
      result.runs.push(row);
      const { slow, loaf, ...brief } = row;
      console.log(JSON.stringify({ ...brief, streaming: undefined, boot: undefined }));
      await page.close();
    }
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await browser?.close();
  await server?.close();
  release();
}
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, `${options.label}.json`), JSON.stringify(result, null, 1) + '\n');
console.log('wrote', resolve(outDir, `${options.label}.json`));
exitWith(failed ? 1 : 0);
