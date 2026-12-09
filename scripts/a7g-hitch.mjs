// A7g: reproduce and attribute the long frame intervals seen in the B7 uncapped bench.
//   OPENCITY_SMOKE_GPU=1 node scripts/a7g-hitch.mjs --build=test-results/a7g/dist-control --out=test-results/a7g/x \
//     --scenario=b7|long --tiers=HIGH,MEDIUM [--runs=1] [--trace-gl] [--cpu-profile] [--weather=rain] [--hour=22]
// b7: the B7 bench fixture exactly (fresh page per heat level, stage an Aster at [-2.8, .025, -107], sit, set heat,
//     hold W for 8 s). long: a fresh page, night and rain by default, and a real-key drive round the ring highway
//     past every district (held W, A/D steering from the lane line), 75 s by default.
// Every interval over 50 ms is written out with the frames around it, so a stall can be told from a cadence wait.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { generateCity } from '../src/game/city/generate.js';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';

const { values: opt } = parseArgs({ options: {
  build: { type: 'string', default: 'dist' }, out: { type: 'string', default: 'test-results/a7g/run' },
  scenario: { type: 'string', default: 'b7' }, tiers: { type: 'string', default: 'HIGH,MEDIUM' },
  runs: { type: 'string', default: '1' }, stars: { type: 'string', default: '0,4,5' },
  'trace-gl': { type: 'boolean' }, 'cpu-profile': { type: 'boolean' }, timeline: { type: 'boolean' },
  weather: { type: 'string' }, hour: { type: 'string' }, seconds: { type: 'string' },
  port: { type: 'string', default: '5611' }, label: { type: 'string', default: '' }, shots: { type: 'boolean' }, 'program-keys': { type: 'boolean' }, gate: { type: 'boolean' },
} });
const root = fileURLToPath(new URL('../', import.meta.url));
const lockRoot = process.env.OPENCITY_LOCK_ROOT ?? resolve(root, '../../OpenCity');
const out = resolve(root, opt.out);
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
assert.ok(existsSync(chrome) && process.env.OPENCITY_SMOKE_GPU === '1', 'Run with Chrome and OPENCITY_SMOKE_GPU=1');
assert.ok(existsSync(resolve(root, opt.build, 'index.html')), 'Build first');
const tiers = opt.tiers.split(','), runs = Number(opt.runs);
const city = generateCity({ seed: 1704, expanded: true });
await mkdir(out, { recursive: true });

// The inside lane of the clockwise carriageway: the stations offset 2.15 m to the right, as in city/highway.js.
function ringLane() {
  const { stations } = city.highway;
  const right = (a, b) => { const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz); return [-dz / l, dx / l]; };
  return stations.map((p, i) => {
    const prev = stations.at(i - 1), next = stations[(i + 1) % stations.length];
    const a = right(prev, p), b = right(p, next);
    const scale = 2.15 / (1 + a[0] * b[0] + a[1] * b[1]);
    return [p.x + (a[0] + b[0]) * scale, p.z + (a[1] + b[1]) * scale];
  });
}
const lane = ringLane();
const highway = [city.highway.edge - 2.15, city.highway.height + .025, -175];

let page;
const wait = (fn, timeout = 12000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args);
const fixture = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);

async function sit(id) {
  await fixture('approachSeat', id, 'driver');
  await wait(() => !document.getElementById('vehicle-prompt').hidden);
  await page.keyboard.press('f');
  await wait(id => { const p = window.__opencityTest.player(); return p.car === id && (!p.transfer || p.transfer.kind === 'seated'); }, 14000, id);
}
async function stage(position, yaw = 0) {
  await fixture('run', 'vehicle', { modelId: 'aster_sedan' });
  const car = await fixture('spawnCar', position, { yaw, paint: '#2d4664', modelId: 'aster_sedan' });
  await sit(car);
  return car;
}

async function start(server, tier, { hour = 15, weather } = {}) {
  const query = new URLSearchParams({ test: '1', debug: '1', physics: 'jolt', quality: tier, seed: '1704', hour: '15',
    daySeconds: '1e10', ambient: 'on', perf: '1', ...(opt['trace-gl'] ? { activationTrace: '1' } : {}), ...(opt['program-keys'] ? { trace: '1' } : {}), ...(opt.gate ? { activationGate: 'on' } : {}) });
  const t0 = Date.now();
  await page.goto(new URL('?' + query, server.resolvedUrls.local[0]).href);
  await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, 90000);
  // A7h: with ?activationGate=on the entry button opens once the activation warm-up has finished (a build without the gate is already open).
  const gateStart = Date.now();
  await wait(() => !document.getElementById('capture').disabled, 150000);
  const gateMs = Date.now() - gateStart;
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  const activation = await page.evaluate(async () => {
    const t = performance.now();
    window.__opencity.waitForActivation().then(() => { window.__a7gActivatedAt = performance.now(); window.__a7gWarmed = window.__opencityTrace?.renderer.info.programs.map(p => p.id); });
    const done = await Promise.race([window.__opencity.waitForActivation().then(() => true), new Promise(r => setTimeout(() => r(false), 4000))]);
    return { done, ms: performance.now() - t };
  });
  if (hour !== 15 || weather) await fixture('setEnvironment', { hour, weather: weather ?? 'clear' });
  await wait(() => window.__opencity.combat.audioStats().ready, 12000);
  return { loadMs: Date.now() - t0, gateMs, activation };
}

// Slim per-frame rows plus a full record of every slow interval and its neighbours.
function digest(perf, marks) {
  const rows = perf.samples;
  const slim = rows.map(r => ({ at: +r.atMs.toFixed(1), f: r.frameMs == null ? null : +r.frameMs.toFixed(1),
    cb: r.callbackMs == null ? null : +r.callbackMs.toFixed(1), gpu: r.gpuMs == null ? null : +r.gpuMs.toFixed(1), calls: r.renderer?.calls }));
  const spikes = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!(r.frameMs > 50)) continue;
    const prev = rows[i - 1];
    // Idle gap: time between the previous callback ending and this one starting.
    const gap = r.startMs - (prev.startMs + (prev.callbackMs ?? 0));
    const detail = row => row && ({ at: row.atMs, frameMs: row.frameMs, callbackMs: row.callbackMs, gpuMs: row.gpuMs,
      gpuPassesMs: row.gpuPassesMs, steps: row.physicsSteps,
      cpu: Object.fromEntries(Object.entries(row.cpuMs).filter(([, v]) => v > 1).map(([k, v]) => [k, +v.toFixed(1)])),
      delta: row.resourceDelta, newPrograms: row.newPrograms, calls: row.renderer?.calls, streaming: row.streaming,
      webgl: row.webgl && Object.fromEntries(Object.entries(row.webgl).filter(([, s]) => s.ms > 1 || s.count > 20)) });
    spikes.push({ index: i, frameMs: r.frameMs, gapMs: gap, prev: detail(prev), row: detail(r), next: detail(rows[i + 1]),
      marks: marks.filter(m => Math.abs(m.at - r.atMs) < 600) });
  }
  return { slim, spikes };
}

function stats(values) {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  const q = p => s[Math.max(0, Math.ceil(s.length * p) - 1)];
  return { n: s.length, p50: q(.5), p95: q(.95), p99: q(.99), max: s.at(-1),
    over50: s.filter(v => v > 50).length, over100: s.filter(v => v > 100).length };
}

async function captureWhile(body) {
  await page.evaluate(() => {
    window.__a7gMarks = [];
    window.__a7gProgramsAtStart = new Set(window.__opencityTrace?.renderer.info.programs.map(p => p.id));
    const t0 = window.__opencityPerf.beginCapture();
    window.__a7gT0 = t0;
    const mark = (name) => detail => window.__a7gMarks.push({ name, at: performance.now() - t0,
      info: detail && typeof detail === 'object' ? Object.fromEntries(Object.entries(detail).filter(([, v]) => typeof v !== 'object').slice(0, 6)) : undefined });
    for (const ev of ['vehicle:impact', 'police:dispatched', 'wanted:reported', 'tile:loaded', 'tile:unloaded']) {
      try { window.__opencity.on(ev, mark(ev)); } catch { /* not every event exists */ }
    }
  });
  const extra = await body();
  const { perf, marks, created, audio, activatedAt } = await page.evaluate(async () => {
    const perf = await window.__opencityPerf.finishCapture();
    const audio = window.__opencity.combat.audioStats().events.map(e => ({ key: e.key, bus: e.bus }));
    // Programs linked during the capture, each with the positions where its cache key differs from the closest older program of the name.
    const info = window.__opencityTrace?.renderer.info.programs ?? [];
    const created = info.filter(p => !window.__a7gProgramsAtStart.has(p.id)).map(p => {
      const a = p.cacheKey.split(',');
      const diffs = info.filter(q => q !== p && q.name === p.name && window.__a7gProgramsAtStart.has(q.id)).map(q => {
        const b = q.cacheKey.split(',');
        return a.map((v, i) => v !== b[i] ? i + ':' + b[i] + '>' + v : null).filter(Boolean);
      }).sort((x, y) => x.length - y.length)[0];
      return { id: p.id, name: p.name, closestDiff: diffs, key: p.cacheKey.slice(0, 300) };
    });
    return { perf, marks: window.__a7gMarks, created, audio: audio.slice(-40), activatedAt: window.__a7gActivatedAt == null ? null : window.__a7gActivatedAt - window.__a7gT0 };
  });
  return { perf, marks, created, audio, extra, activatedAt };
}

async function b7Run(stars) {
  await stage([-2.8, .025, -107]);
  await page.evaluate(stars => window.__opencityTest.moneyFixture.wanted(stars), stars);
  if (stars) await wait(() => window.__opencityTest.wanted().units > 0, 16000);
  if (stars === 5) await wait(() => Boolean(window.__opencityTest.wanted().air));
  await delay(1200);
  return captureWhile(async () => {
    await page.keyboard.down('w');
    await delay(8000);
    await page.keyboard.up('w');
  });
}

// Steer round the ring with real keys: A/D from the heading error to a point 18 m ahead on the lane.
async function longRun(seconds) {
  const car = await stage(highway, 0);
  const pose = () => page.evaluate(id => { const c = window.__opencityTest.car(id); return { p: c.position, q: c.quaternion ?? c.rotation, v: c.speed }; }, car);
  return captureWhile(async () => {
    const held = new Set();
    const set = async want => {
      for (const k of held) if (!want.has(k)) { await page.keyboard.up(k); held.delete(k); }
      for (const k of want) if (!held.has(k)) { await page.keyboard.down(k); held.add(k); }
    };
    const end = Date.now() + seconds * 1000;
    let cursor = 0, metres = 0, last, offLane = 0;
    try {
      while (Date.now() < end) {
        const { p, q, v } = await pose();
        if (last) metres += Math.hypot(p[0] - last[0], p[2] - last[2]);
        last = p;
        let best = Infinity;
        for (let k = 0; k < 6; k++) {
          const j = (cursor + k) % lane.length, d = Math.hypot(lane[j][0] - p[0], lane[j][1] - p[2]);
          if (d < best) { best = d; if (k) cursor = j; }
        }
        // Aim at a point a fixed distance down the lane polyline.
        let need = 22, j = cursor, from = [p[0], p[2]], target = lane[(cursor + 1) % lane.length];
        for (let n = 0; n < lane.length; n++) {
          const b = lane[(j + 1) % lane.length], seg = Math.hypot(b[0] - from[0], b[1] - from[1]);
          if (seg >= need) { target = [from[0] + (b[0] - from[0]) * need / seg, from[1] + (b[1] - from[1]) * need / seg]; break; }
          need -= seg; from = b; j = (j + 1) % lane.length;
        }
        const [x, y, z, w] = q;
        const yaw = Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));
        const want = Math.atan2(target[0] - p[0], target[1] - p[2]);
        let err = want - yaw;
        err = Math.atan2(Math.sin(err), Math.cos(err));
        offLane = Math.max(offLane, best);
        const keys = new Set();
        if (Math.abs(v) < 24) keys.add('w');
        if (err > .04) keys.add('a'); else if (err < -.04) keys.add('d');
        await set(keys);
        await delay(40);
      }
    } finally { await set(new Set()); }
    return { metres, offLaneMax: offLane, endPosition: last };
  });
}

const report = { opt, build: opt.build, startedAt: new Date().toISOString(), runs: [], errors: [] };
for (let rep = 0; rep < runs; rep++) for (const tier of tiers) {
  const release = await acquireBuildLock(lockRoot, { timeoutMs: 60 * 60_000 });
  let server, browser;
  const killer = setTimeout(() => browser?.close().catch(() => {}), 14 * 60_000);
  try {
    server = await preview({ root, logLevel: 'warn', build: { outDir: opt.build },
      preview: { host: '127.0.0.1', port: Number(opt.port), strictPort: true } });
    browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
      args: chromeArgs({ uncapped: true, extra: ['--use-angle=d3d11'] }),
      defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 } });
    const cases = opt.scenario === 'b7' ? opt.stars.split(',').map(Number) : ['long'];
    for (const name of cases) {
      page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      const stem = `${opt.label}${tier}-${opt.scenario}-${name}-r${rep + 1}`;
      try {
        const hour = Number(opt.hour ?? (opt.scenario === 'long' ? 22 : 15));
        const weather = opt.weather ?? (opt.scenario === 'long' ? 'rain' : undefined);
        const boot = await start(server, tier, { hour, weather });
        let profiler;
        if (opt.timeline) await page.tracing.start({ path: resolve(out, stem + '.trace.json'),
          categories: (process.env.A7G_TRACE_CATEGORIES ??
            'devtools.timeline,blink.user_timing,disabled-by-default-v8.gc,toplevel,gpu,gpu.angle,gpu.service,viz,cc').split(',') });
        if (opt['cpu-profile']) {
          profiler = await page.createCDPSession();
          await profiler.send('Profiler.enable');
          await profiler.send('Profiler.setSamplingInterval', { interval: 250 });
          await profiler.send('Profiler.start');
        }
        const t0 = await page.evaluate(() => performance.now());
        const result = name === 'long' ? await longRun(Number(opt.seconds ?? 75)) : await b7Run(name);
        if (opt.timeline) await page.tracing.stop();
        if (profiler) {
          const { profile } = await profiler.send('Profiler.stop');
          const captureT0 = await page.evaluate(() => window.__a7gT0);
          await writeFile(resolve(out, stem + '.cpuprofile'), JSON.stringify({ ...profile, captureT0, t0 }));
        }
        const { slim, spikes } = digest(result.perf, result.marks);
        const frames = result.perf.samples.map(r => r.frameMs);
        // rAF timestamps lag the real callback start, so a stall before a callback shows up in the next row's frameMs only when the
        // two disagree. The stall is the callback start to start distance minus nothing: a long task between callbacks counts.
        const starts = result.perf.samples.map(r => r.startMs);
        const startGaps = starts.slice(1).map((t, i) => t - starts[i]);
        const summary = { tier, scenario: opt.scenario, case: name, rep: rep + 1, boot, extra: result.extra, activatedAtMs: result.activatedAt,
          elapsedMs: result.perf.elapsedMs, frameMs: stats(frames),
          startGapMs: stats(startGaps), callbackMs: stats(result.perf.samples.map(r => r.callbackMs)), gpuMs: stats(result.perf.samples.map(r => r.gpuMs)),
          draws: stats(result.perf.samples.map(r => r.renderer?.calls)), errors };
        if (opt['program-keys']) summary.lateKeys = await page.evaluate(() => { const warmed = new Set(window.__a7gWarmed ?? []); return window.__opencityTrace.renderer.info.programs.filter(p => !warmed.has(p.id)).map(p => p.name + ' ' + p.cacheKey); });
        if (opt.shots) await page.screenshot({ path: resolve(out, stem + '.png') });
        await writeFile(resolve(out, stem + '.json'), JSON.stringify({ summary, createdPrograms: result.created, spikes, marks: result.marks, audio: result.audio, slim }, null, 1));
        report.runs.push(summary);
        const f = summary.frameMs;
        console.log(`${stem}: n ${f.n} p95 ${f.p95?.toFixed(1)} p99 ${f.p99?.toFixed(1)} max ${f.max?.toFixed(1)} >100 ${f.over100} >50 ${f.over50} · start-gap >100 ${summary.startGapMs.over100} >50 ${summary.startGapMs.over50} max ${summary.startGapMs.max?.toFixed(0)}` +
          ` · activated ${summary.activatedAtMs == null ? "after capture" : (summary.activatedAtMs / 1000).toFixed(1) + " s into capture"} · ${spikes.length} spikes >50`);
      } catch (error) {
        report.errors.push({ stem, error: error.stack });
        console.error('FAIL', stem, error.stack);
        await page.screenshot({ path: resolve(out, stem + '-fail.png') }).catch(() => {});
      } finally { await page.close().catch(() => {}); }
    }
  } finally {
    clearTimeout(killer);
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
    release();
    await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 1));
  }
}
if (report.errors.length) process.exitCode = 1;
