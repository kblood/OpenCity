// P1: measure sustained frame time the way a player plays, on the built game (dist/).
//   node scripts/gpu-run.mjs -- npx vite build '&&' node scripts/p1-player-lag.mjs --tiers=medium --seconds=120 --out=test-results/p1/lag/x
// Per tier, a fresh page at the player's settings (the activation gate on, like the public build), real input only:
//   walk: Shift+W with a mouse turn every few seconds (a turn-around when the player is stuck), for --seconds;
//   drive: walk to the nearest parked car's door (the one fixture), press F, then drive a loop of city blocks for --seconds
//          with W/A/D/S pulses steering towards the next corner (a key-driven autopilot, the same keys a player uses).
// The page runs with ?perf=1, so every frame records its interval, per-system CPU, GPU passes, draws and physics steps.
// --uncapped removes vsync; --auto leaves the quality on the AUTO preference (no ?quality) and reports the tier it ends on;
// --cpu-throttle=N slows the page's CPU N times (a weaker laptop CPU); --width/--height/--dpr set the window.
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const option = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const flag = name => process.argv.includes(`--${name}`);
const dist = option('dist', 'dist');
const out = resolve(root, option('out', 'test-results/p1/lag'));
const tiers = option('tiers', 'medium').split(',');
const seconds = Number(option('seconds', '120'));
const phases = option('phases', 'walk,drive').split(',');
const width = Number(option('width', '1920')), height = Number(option('height', '1080')), dpr = Number(option('dpr', '1'));
const throttle = Number(option('cpu-throttle', '1'));
const extra = option('query', '');
const label = option('label', 'run');
const port = Number(option('port', '5397'));
const uncapped = flag('uncapped');
const auto = flag('auto');
const shots = !flag('no-shots');
const profile = flag('cpu-profile');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const report = { schema: 1, label, machine: hostname(), date: new Date().toISOString(), uncapped, auto, throttle,
  window: { width, height, dpr }, seconds, query: extra, runs: [], errors: [] };
let server, browser;

const pct = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null;
const round = (value, digits = 2) => value == null ? null : +value.toFixed(digits);

function summarise(capture, longTasks) {
  const rows = capture.samples.filter(row => row.frameMs != null);
  const frames = rows.map(row => row.frameMs).sort((a, b) => a - b);
  const mean = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
  const cpu = {};
  for (const row of rows) for (const [name, ms] of Object.entries(row.cpuMs)) cpu[name] = (cpu[name] ?? 0) + ms;
  for (const name in cpu) cpu[name] = round(cpu[name] / Math.max(1, rows.length), 3);
  const gpu = rows.map(row => row.gpuMs).filter(Number.isFinite);
  const passes = {};
  for (const row of rows) for (const [name, ms] of Object.entries(row.gpuPassesMs ?? {})) (passes[name] ??= []).push(ms);
  return {
    elapsedS: round(capture.elapsedMs / 1000, 1), renders: capture.renderCount, rafs: capture.rafCount,
    fps: round(1000 * capture.renderCount / capture.elapsedMs, 1),
    frameMs: { mean: round(mean(frames)), p50: round(pct(frames, 0.5)), p95: round(pct(frames, 0.95)), p99: round(pct(frames, 0.99)),
      max: round(frames.at(-1)) },
    over: { ms20: frames.filter(ms => ms > 20).length, ms33: frames.filter(ms => ms > 33.4).length, ms50: frames.filter(ms => ms > 50).length,
      ms100: frames.filter(ms => ms > 100).length },
    jsMs: { mean: round(mean(rows.map(row => row.callbackMs ?? 0))), p95: round(pct(rows.map(row => row.callbackMs ?? 0).sort((a, b) => a - b), 0.95)) },
    gpuMs: { mean: round(mean(gpu)), p95: round(pct(gpu.sort((a, b) => a - b), 0.95)) },
    gpuPassesMs: Object.fromEntries(Object.entries(passes).map(([name, list]) => [name, round(mean(list), 3)])),
    physicsSteps: { mean: round(mean(rows.map(row => row.physicsSteps)), 2), max: Math.max(0, ...rows.map(row => row.physicsSteps)) },
    draws: { mean: round(mean(rows.map(row => row.renderer.calls)), 0), max: Math.max(0, ...rows.map(row => row.renderer.calls)) },
    triangles: round(mean(rows.map(row => row.renderer.triangles)), 0),
    cpuMsPerFrame: Object.fromEntries(Object.entries(cpu).sort((a, b) => b[1] - a[1])),
    heapMiB: { start: round((rows[0]?.renderer.heapBytes ?? 0) / 1048576, 1), end: round((rows.at(-1)?.renderer.heapBytes ?? 0) / 1048576, 1) },
    longTasks: { count: longTasks.length, totalMs: round(longTasks.reduce((a, b) => a + b, 0), 0), max: round(Math.max(0, ...longTasks), 0) },
    viewport: capture.viewport, quality: capture.quality,
  };
}

// Self time per function from a CDP .cpuprofile, top N, plus totals per script (three, jolt, game).
function profileSummary(data, top = 40) {
  const self = new Map(), total = data.endTime - data.startTime;
  const byId = new Map(data.nodes.map(node => [node.id, node]));
  const counts = new Map();
  for (const id of data.samples) counts.set(id, (counts.get(id) ?? 0) + 1);
  const deltas = data.timeDeltas;
  const sampleUs = deltas.reduce((a, b) => a + b, 0) / Math.max(1, deltas.length);
  const files = new Map();
  for (const [id, count] of counts) {
    const node = byId.get(id);
    const frame = node.callFrame;
    const file = (frame.url.split('/').pop() || '(native)').replace(/-[\w-]{8}\.js$/, '.js');
    const key = `${frame.functionName || '(anonymous)'} ${file}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + count * sampleUs / 1000);
    files.set(file, (files.get(file) ?? 0) + count * sampleUs / 1000);
  }
  const rows = [...self].sort((a, b) => b[1] - a[1]).slice(0, top).map(([name, ms]) => [name, round(ms, 1), round(100 * ms * 1000 / total, 2)]);
  return { totalMs: round(total / 1000, 0), byFile: Object.fromEntries([...files].sort((a, b) => b[1] - a[1]).map(([f, ms]) => [f, round(ms, 0)])), top: rows };
}

async function runTier(tier) {
  const page = await browser.newPage();
  const run = { tier, phases: {}, errors: [] };
  page.on('pageerror', error => run.errors.push(error.stack ?? error.message));
  page.on('console', message => { if (message.type() === 'error') run.errors.push(message.text()); });
  page.on('response', response => { if (response.status() >= 400) run.errors.push(`${response.status()} ${response.url()}`); });
  const wait = (fn, timeout = 20_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
  const me = () => page.evaluate(() => window.__opencityTest.player());
  const shot = async name => { if (shots) await page.screenshot({ path: resolve(out, `${label}-${tier}-${name}.png`) }); };
  if (throttle > 1) {
    const session = await page.createCDPSession();
    await session.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  }
  const quality = auto ? '' : `&quality=${tier}`;
  await page.goto(`${server.resolvedUrls.local[0]}?test=1&debug=1&perf=1&activationGate=on${quality}${extra ? `&${extra}` : ''}`);
  // The player's entry: the button opens once the warm-up behind the loading screen is done.
  const bootStart = Date.now();
  await wait(() => window.__opencity && !document.getElementById('capture').disabled, 180_000);
  run.entryWaitS = round((Date.now() - bootStart) / 1000, 1);
  run.renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  assert.ok(!/SwiftShader/i.test(run.renderer), 'not on the hardware GPU');
  await page.evaluate(() => {
    window.__p1Long = [];
    new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__p1Long.push(entry.duration); })
      .observe({ type: 'longtask', buffered: false });
  });
  await page.click('#capture');
  await wait(() => document.pointerLockElement, 10_000);
  await delay(3000);
  const begin = () => page.evaluate(() => { window.__p1Long.length = 0; return window.__opencityPerf.beginCapture(); });
  const finish = async () => {
    const capture = await page.evaluate(async () => {
      const result = await window.__opencityPerf.finishCapture();
      return { ...result, quality: window.__opencity.getState().quality };
    });
    const longTasks = await page.evaluate(() => window.__p1Long.slice());
    return summarise(capture, longTasks);
  };

  if (phases.includes('walk')) {
    await page.mouse.move(width / 2, height / 2);
    await begin();
    const started = Date.now();
    let last = (await me()).position, stuckFor = 0, turn = 1, tick = 0, path = 0;
    await page.keyboard.down('ShiftLeft');
    await page.keyboard.down('KeyW');
    while (Date.now() - started < seconds * 1000) {
      await delay(1000);
      tick++;
      const now = (await me()).position;
      const moved = Math.hypot(now[0] - last[0], now[2] - last[2]);
      path += moved;
      last = now;
      stuckFor = moved < 1.2 ? stuckFor + 1 : 0;
      if (stuckFor >= 2) { await page.mouse.move(width / 2 + 700 * turn, height / 2, { steps: 10 }); turn = -turn; stuckFor = 0; }
      else if (tick % 6 === 0) await page.mouse.move(width / 2 + (tick % 12 ? 160 : -160), height / 2, { steps: 6 });
      if (tick === Math.floor(seconds / 2)) await shot('walk');
    }
    await page.keyboard.up('KeyW');
    await page.keyboard.up('ShiftLeft');
    run.phases.walk = { ...(await finish()), metres: round(path, 0) };
    console.log(`p1-lag ${label} ${tier} walk`, JSON.stringify(run.phases.walk));
  }

  if (phases.includes('drive')) {
    const position = (await me()).position;
    const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
    const cars = (await page.evaluate(() => window.__opencity.getState().vehicles.cars))
      .filter(car => car.position && !car.destroyed && !car.ambient && !/^traffic/.test(car.id))
      .sort((a, b) => flat(a.position, position) - flat(b.position, position));
    assert.ok(cars.length, 'no parked car');
    let id;
    for (const candidate of cars.slice(0, 4)) {
      await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), candidate.id);
      try { await wait(() => !document.getElementById('vehicle-prompt').hidden, 20_000); }
      catch { continue; }
      await page.keyboard.press('KeyF');
      try {
        await wait(id => { const p = window.__opencityTest.player(); return p.car === id && p.transfer?.kind === 'seated'; }, 30_000, candidate.id);
        id = candidate.id;
        break;
      } catch { /* try the next car */ }
    }
    assert.ok(id, 'could not get into any of the four nearest cars');
    await delay(800);
    await begin();
    let cdp = null;
    if (profile) {
      cdp = await page.createCDPSession();
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
      await cdp.send('Profiler.start');
    }
    const started = Date.now();
    const pitch = 48, lane = 3;
    // A loop of road corners around the start, driven anticlockwise; the car keeps the right-hand lane.
    let target = null, path = 0, stuck = 0, last = null, reversing = 0, crashes = 0;
    const read = () => page.evaluate(id => {
      const car = window.__opencityTest.car(id);
      return { position: car.position, speed: car.speed, quaternion: car.quaternion ?? car.rotation ?? null, velocity: car.velocity ?? null };
    }, id);
    const keys = new Set();
    const set = async (code, on) => {
      if (on && !keys.has(code)) { keys.add(code); await page.keyboard.down(code); }
      if (!on && keys.has(code)) { keys.delete(code); await page.keyboard.up(code); }
    };
    let heading = null;
    while (Date.now() - started < seconds * 1000) {
      const car = await read();
      const [x, , z] = car.position;
      if (car.quaternion?.length === 4) {
        const [qx, qy, qz, qw] = car.quaternion;
        // forward is local +Z
        heading = Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy));
      } else if (last && Math.hypot(x - last[0], z - last[2]) > 0.3) heading = Math.atan2(x - last[0], z - last[2]);
      if (last) path += Math.hypot(x - last[0], z - last[2]);
      const movedRecently = last && Math.hypot(x - last[0], z - last[2]) > 0.05;
      last = car.position;
      if (!target || Math.hypot(target[0] - x, target[1] - z) < 7) {
        // Next corner: snap to the road grid and turn left at each intersection (a block loop).
        const rx = Math.round(x / pitch) * pitch, rz = Math.round(z / pitch) * pitch;
        const h = heading ?? 0;
        const fx = Math.round(Math.sin(h)), fz = Math.round(Math.cos(h));
        const dir = Math.abs(fx) >= Math.abs(fz) ? [Math.sign(fx) || 1, 0] : [0, Math.sign(fz) || 1];
        const turnNow = target !== null;
        const next = turnNow ? [dir[1], -dir[0]] : dir; // left turn in this world (x right, z forward, y up)
        const baseX = Math.abs(next[0]) ? rx : rx, baseZ = rz;
        target = [baseX + next[0] * pitch - next[1] * lane, baseZ + next[1] * pitch + next[0] * lane];
      }
      if (reversing > 0) {
        reversing--;
        await set('KeyW', false); await set('KeyS', true);
        await set('KeyA', false); await set('KeyD', true);
        await delay(120);
        continue;
      }
      if (!movedRecently && Math.abs(car.speed) < 0.4 && Date.now() - started > 3000) stuck++;
      else stuck = 0;
      if (stuck > 12) { reversing = 12; stuck = 0; crashes++; target = null; continue; }
      const want = Math.atan2(target[0] - x, target[1] - z);
      let error = want - (heading ?? want);
      error = Math.atan2(Math.sin(error), Math.cos(error));
      const speed = Math.abs(car.speed);
      const cruise = Math.abs(error) > 0.5 ? 5 : 11;
      await set('KeyS', speed > cruise + 2);
      await set('KeyW', speed < cruise);
      await set('KeyA', error > 0.08);
      await set('KeyD', error < -0.08);
      if (Date.now() - started > seconds * 500 && !run.driveShot) { run.driveShot = true; await shot('drive'); }
      await delay(100);
    }
    for (const code of [...keys]) await set(code, false);
    if (cdp) {
      const { profile: data } = await cdp.send('Profiler.stop');
      await writeFile(resolve(out, `${label}-${tier}-drive.cpuprofile`), JSON.stringify(data));
      run.driveProfile = profileSummary(data);
    }
    run.phases.drive = { ...(await finish()), metres: round(path, 0), stuckRecoveries: crashes, car: id };
    console.log(`p1-lag ${label} ${tier} drive`, JSON.stringify(run.phases.drive));
  }
  run.finalQuality = await page.evaluate(() => window.__opencity.getState().quality);
  run.scene = await page.evaluate(() => {
    let objects = 0, meshes = 0, skinned = 0, lights = 0, autoUpdate = 0;
    window.__opencity.scene.traverse(object => {
      objects++;
      if (object.isMesh) meshes++;
      if (object.isSkinnedMesh) skinned++;
      if (object.isLight) lights++;
      if (object.matrixAutoUpdate) autoUpdate++;
    });
    // Per top-level child of the scene: objects, meshes drawn last frame (visible and in the frustum is not tracked, so
    // `visible` counts meshes whose whole parent chain is visible), skinned meshes and objects that update their matrix.
    const groups = {};
    for (const child of window.__opencity.scene.children) {
      const name = (child.name || child.type).slice(0, 40);
      const entry = groups[name] ??= { count: 0, objects: 0, visibleMeshes: 0, skinned: 0, autoUpdate: 0, instances: 0 };
      entry.count++;
      child.traverseVisible(object => {
        if (object.isMesh) entry.visibleMeshes++;
        if (object.isSkinnedMesh) entry.skinned++;
        if (object.isInstancedMesh) entry.instances += object.count;
      });
      child.traverse(object => { entry.objects++; if (object.matrixAutoUpdate) entry.autoUpdate++; });
    }
    const top = Object.fromEntries(Object.entries(groups).sort((a, b) => b[1].objects - a[1].objects).slice(0, 30));
    return { objects, meshes, skinned, lights, autoUpdate, top };
  });
  await page.close();
  return run;
}

try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port, strictPort: true } });
  const args = ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', `--window-size=${width},${height}`];
  if (uncapped) args.push('--disable-frame-rate-limit', '--disable-gpu-vsync');
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000, args,
    defaultViewport: { width, height, deviceScaleFactor: dpr } });
  for (const tier of tiers) {
    const run = await runTier(tier);
    report.runs.push(run);
    report.errors.push(...run.errors);
  }
} catch (error) {
  report.failure = error.stack ?? error.message;
  console.error(report.failure);
  process.exitCode = 1;
} finally {
  const file = resolve(out, `${label}.json`);
  await writeFile(file, JSON.stringify(report, null, 2));
  await browser?.close();
  await new Promise(done => server?.httpServer.close(done) ?? done());
  console.log(`p1-lag: ${report.failure ? 'FAILED' : 'done'}; ${report.errors.length} error(s); ${file}`);
}
