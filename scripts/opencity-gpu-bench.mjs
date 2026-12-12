import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { hostname, release } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { build, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { desktopProblem, headedProblem } from './lib/chrome-args.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  angles: { type: 'string', default: 'd3d11' }, tiers: { type: 'string', default: 'high,medium,low,minimal' },
  scenarios: { type: 'string', default: 'idle,walk,drive,firefight,lineup' }, headed: { type: 'boolean' },
  warmup: { type: 'string', default: '5' }, duration: { type: 'string', default: '30' },
  seed: { type: 'string', default: '1704' }, chrome: { type: 'string' },
  uncapped: { type: 'boolean' }, hour: { type: 'string' }, weather: { type: 'string' },
  'existing-dist': { type: 'boolean' }, 'activation-trace': { type: 'boolean' }, port: { type: 'string' },
  'cold-activation': { type: 'boolean' }, 'browser-timeline': { type: 'boolean' },
  'separate-roofs': { type: 'boolean' }, 'draw-profile': { type: 'boolean' }, screenshots: { type: 'boolean' },
  'compare-vehicles': { type: 'boolean' }, 'out-dir': { type: 'string' }, 'emergency-continuous': { type: 'boolean' },
  'legacy-render-wake': { type: 'boolean' }, 'freeze-idle-lighting': { type: 'boolean' },
  'compare-city': { type: 'boolean' }, 'ambient-off': { type: 'boolean' }, repeat: { type: 'string', default: '1' },
  'compare-traffic-batches': { type: 'boolean' },
  'results-dir': { type: 'string' }, 'trace-categories': { type: 'string' }, 'cpu-profile': { type: 'boolean' }, 'cdp-probes': { type: 'boolean' },
  'overlap-activation': { type: 'boolean' },
  query: { type: 'string' },
} }).values;
// No browser window on anyone's screen (docs/GPU_FARM.md "No windows on the user's desktop"). --headed runs only on a
// private desktop (gpu-run: this PC's with --local, or a Windows runner's) or with OPENCITY_ALLOW_VISIBLE=1 outside the
// farm; any Chrome on Windows only through gpu-run (private desktop, farm job) or with that opt-in. Checked before any
// build or lock, so a refused run starts nothing.
{
  const problem = options.headed ? headedProblem() : desktopProblem();
  if (problem) { console.error(`opencity-gpu-bench: REFUSED (nothing was started): ${problem}`); process.exit(2); }
}
const existingDist = options['existing-dist'];
const bundleDir = resolve(root, options['out-dir'] ?? 'dist');
if (options['out-dir'] !== undefined) {
  const subdirectory = relative(resolve(root, 'test-results'), bundleDir);
  assert.ok(subdirectory && subdirectory !== '..' && !subdirectory.startsWith(`..${sep}`) && !isAbsolute(subdirectory),
    '--out-dir must point to a dedicated directory within test-results');
}
const resultsDir = resolve(root, options['results-dir'] ?? (existingDist ? 'test-results/t6a/c' : 'test-results/gpu'));
const warmupMs = Number(options.warmup) * 1000;
const durationMs = Number(options.duration) * 1000;
const repeats = Number(options.repeat);
const seed = Number(options.seed);
const selection = (value, allowed) => {
  const names = [...new Set(value.toLowerCase().split(','))];
  for (const name of names) assert.ok(allowed.includes(name), `Choose from ${allowed.join(', ')} (got ${name})`);
  return names;
};
const angles = selection(options.angles, ['default', 'd3d11', 'vulkan']);
const tiers = selection(options.tiers, ['high', 'medium', 'low', 'minimal']);
const scenarios = selection(options.scenarios, ['idle', 'walk', 'drive', 'firefight', 'lineup', 'emergency', 'crowd', 'melee', 'takedown']);
assert.ok(!(options['compare-vehicles'] && options['compare-traffic-batches']), 'Choose one vehicle comparison');
assert.ok(Number.isFinite(warmupMs) && warmupMs >= 0 && warmupMs <= 60_000, 'Warm-up must be 0–60 seconds');
assert.ok(Number.isFinite(durationMs) && durationMs >= 1_000 && durationMs <= 60_000, 'Duration must be 1–60 seconds');
assert.ok(Number.isInteger(repeats) && repeats >= 1 && repeats <= 10, 'Repeat must be 1–10');
assert.ok(Number.isSafeInteger(seed), 'Seed must be an integer');

const executablePath = options.chrome || process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(executablePath && existsSync(executablePath), 'Set CHROME_PATH or --chrome to the installed Chrome or Edge executable');

const machine = hostname();
const date = new Date().toISOString();
const stop = new AbortController();
const interrupt = () => stop.abort(new Error('Benchmark interrupted'));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
const delay = ms => sleep(ms, undefined, { signal: stop.signal });
const stem = resolve(resultsDir, `${existingDist ? 'gpu-bench-' : ''}${machine.replace(/[^\w.-]/g, '_')}-${date.replaceAll(':', '-')}`);
const viewport = { width: 1280, height: 800, deviceScaleFactor: 1 };
const DRIVE_LEG_MS = 2500;
const report = { schema: 1, machine, os: `${process.platform} ${release()}`, date, seed, viewport, warmupMs, durationMs,
  physicsBackend: process.env.OPENCITY_PHYSICS ?? null,
  headed: Boolean(options.headed), uncapped: Boolean(options.uncapped), activationTrace: Boolean(options['activation-trace']),
  activationWarmup: !options['cold-activation'], separateRoofs: Boolean(options['separate-roofs']),
  overlapActivation: Boolean(options['overlap-activation']),
  emergencyContinuous: Boolean(options['emergency-continuous']),
  legacyRenderWake: Boolean(options['legacy-render-wake']), freezeIdleLighting: Boolean(options['freeze-idle-lighting']),
  compareCity: Boolean(options['compare-city']), ambientOff: Boolean(options['ambient-off']), repeats,
  executablePath, backends: [], errors: [] };

const git = (...args) => execFileSync('git', args, { windowsHide: true, cwd: root, encoding: 'utf8' }).trimEnd();
const sourcePaths = ['src', 'public', 'index.html', 'package.json', 'package-lock.json', 'vite.config.js'];

async function sourceIdentity() {
  const commit = git('rev-parse', 'HEAD');
  const dirtyPaths = git('status', '--porcelain', '--untracked-files=all', '--', ...sourcePaths);
  const paths = git('ls-files', '-z', '-co', '--exclude-standard', '--', ...sourcePaths).split('\0').filter(Boolean);
  const vendor = await readdir(resolve(root, 'src/vendor/extensions'));
  const manifests = vendor.map(name => `src/vendor/extensions/${name}/SYNCED.json`);
  paths.push(...manifests, 'public/avatar-assets/SYNCED.txt');
  const hash = createHash('sha256');
  const syncedExtensions = {};
  for (const path of paths.sort()) {
    hash.update(`${path}\0`);
    try {
      const data = await readFile(resolve(root, path));
      hash.update(data);
      if (manifests.includes(path)) syncedExtensions[path.split('/')[3]] = JSON.parse(data).gameSystemsCommit;
    } catch (error) { if (error.code !== 'ENOENT') throw error; hash.update('(missing)'); }
    hash.update('\0');
  }
  return { commit, dirtyPaths: dirtyPaths ? dirtyPaths.split('\n') : [], sourceSha256: hash.digest('hex'), syncedExtensions };
}

function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const at = p => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

function summarize(capture, events) {
  const { samples } = capture;
  const keys = selector => [...new Set(samples.flatMap(row => Object.keys(selector(row) ?? {})))];
  const group = selector => Object.fromEntries(keys(selector).map(key => [key, distribution(samples.map(row => selector(row)?.[key]))]));
  const explosions = events.filter(event => event.type === 'combat:explosion' && event.atMs >= 0 && event.atMs <= capture.elapsedMs);
  const activationEvents = new Set(['police:on-foot', 'vehicle:lod', 'traffic:route']);
  const spikes = samples.flatMap((row, index) => row.frameMs > 25 ? [{ index, atMs: row.atMs, ms: row.frameMs,
    events: events.filter(event => event.atMs >= (samples[index - 1]?.atMs ?? row.atMs - row.frameMs) && event.atMs <= row.atMs) }] : []);
  // The drive fixture teleports the car back to the start of its straight every 2.5 s, which reveals a new stretch of city in one
  // frame (about 28 ms, GPU-bound). Real driving never does that, so the spikes it causes are counted apart as well.
  const jumps = events.filter(event => event.type === 'fixture:action' && event.atMs >= 0).map(event => event.atMs);
  const atJump = spike => jumps.some(at => spike.atMs >= at - 5 && spike.atMs - at < 90);
  const steady = spikes.filter(spike => !atJump(spike));
  return {
    frameMs: distribution(samples.map(row => row.frameMs)), callbackMs: distribution(samples.map(row => row.callbackMs)),
    spikes, framesOver25: spikes.length, framesOver33: spikes.filter(row => row.ms > 33).length,
    steadyFramesOver25: steady.length, steadyFramesOver33: steady.filter(row => row.ms > 33).length,
    cpuMs: group(row => row.cpuMs), gpuMs: distribution(samples.map(row => row.gpuMs)), gpuPassesMs: group(row => row.gpuPassesMs),
    renderer: group(row => row.renderer),
    activationWindows: options['activation-trace'] ? events.filter(event => activationEvents.has(event.type))
      .flatMap(event => {
        if (event.atMs < 0 || event.atMs > capture.elapsedMs) return [];
        const index = samples.findIndex(row => row.atMs >= event.atMs);
        if (index < 0) return [];
        const before = samples.slice(Math.max(0, index - 6), index);
        const baseline = distribution(before.map(row => row.cpuMs.renderSubmit)).p50;
        const row = samples[index];
        return [{ event, sample: index, precedingRenderSubmitP50Ms: baseline,
          renderSubmitDeltaMs: baseline == null ? null : row.cpuMs.renderSubmit - baseline }];
      }) : [],
    explosionWindows: explosions.map(event => {
      const nearby = samples.filter(row => row.atMs >= event.atMs).slice(0, 6);
      return { event, frameMs: distribution(nearby.map(row => row.frameMs)), callbackMs: distribution(nearby.map(row => row.callbackMs)),
        effectsMs: distribution(nearby.map(row => row.cpuMs.effects)), gpuMs: distribution(nearby.map(row => row.gpuMs)) };
    }),
  };
}

async function prepareEmergency(page, fixture) {
  const { person, aim } = fixture;
  const hasCall = id => window.__opencityTest.emergency().calls.some(call => call.id === id);
  await page.keyboard.press('1');
  for (let attempt = 0; attempt < 5; attempt++) {
    await page.mouse.down({ button: 'right' });
    await page.evaluate(point => window.__opencityTest.aimAt(point), aim);
    await page.waitForFunction(() => window.__opencity.camera.fov === 46);
    await delay(170);
    await page.mouse.down({ button: 'left' });
    await delay(65);
    await page.mouse.up({ button: 'left' });
    await page.mouse.up({ button: 'right' });
    if (await page.evaluate(hasCall, person)) break;
    await delay(220);
  }
  assert.ok(await page.evaluate(hasCall, person), 'The casualty triggered an ambulance call');
  await page.waitForFunction(id => window.__opencityTest.emergency().calls.some(call =>
    call.id === id && call.phase === 'working'), { timeout: 55_000, polling: 25 }, person);
  await page.evaluate(id => {
    const test = window.__opencityTest;
    const { position: at } = test.emergency().calls.find(call => call.id === id);
    test.lookAt([1.2, 3.4, at.z - 9], [at.x, 1, at.z + 2]);
  }, person);
}

async function prepareTakedown(page, person) {
  const idle = () => window.__opencity.combat.getState().melee.move === null;
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });
  await page.waitForFunction(id => window.__opencityTest.person(id)?.health < 100, { timeout: 5000 }, person);
  await page.waitForFunction(idle, { timeout: 5000 });
  await page.keyboard.press('n');
  await page.waitForFunction(id => window.__opencity.combat.getState().pedestrians.actors.some(actor =>
    actor.id === id && actor.reaction === 'downed'), { timeout: 5000 }, person);
  await page.waitForFunction(idle, { timeout: 5000 });
  await page.evaluate(id => {
    const [x, y, z] = window.__opencity.player.getPose().position;
    const target = window.__opencityTest.person(id).position;
    const focus = [(x + target[0]) / 2, y + .95, (z + target[2]) / 2];
    window.__opencityTest.lookAt([focus[0] + 3.3, y + 1.65, focus[2] - .5], focus);
  }, person);
}

async function benchmark(page, base, tier, scenario, backend, vehicleMode, cityMode, repeat, startTimeline) {
  const url = new URL(base);
  if (options['activation-trace']) url.searchParams.set('activationTrace', '1');
  if (options['cold-activation']) url.searchParams.set('activationWarmup', 'off');
  if (options['separate-roofs']) url.searchParams.set('cityRoofBatch', 'off');
  if (vehicleMode === 'control') url.searchParams.set('vehicleBatch', 'off');
  if (vehicleMode === 'a7c') {
    url.searchParams.set('vehiclePivots', 'off');
    url.searchParams.set('vehicleLamps', 'off');
  }
  if (cityMode === 'core') url.searchParams.set('cityMap', 'core');
  if (options['draw-profile']) url.searchParams.set('trace', '1');
  if (options['legacy-render-wake']) url.searchParams.set('renderWake', 'legacy');
  if (options['freeze-idle-lighting'] && scenario === 'idle') url.searchParams.set('daySeconds', '1e15');
  // Extra page parameters for an A/B on one build, e.g. --query=scratches=off.
  for (const [key, value] of new URLSearchParams(options.query ?? '')) url.searchParams.set(key, value);
  const ambient = scenario !== 'lineup' && !options['ambient-off'];
  url.search = new URLSearchParams({ ...Object.fromEntries(url.searchParams), test: '1', perf: '1', debug: '1', quality: tier, seed,
    ambient: ambient ? 'on' : 'off' });
  if (options.hour !== undefined) url.searchParams.set('hour', options.hour);
  if (options.weather !== undefined) url.searchParams.set('weather', options.weather);
  if (process.env.OPENCITY_PHYSICS) url.searchParams.set('physics', process.env.OPENCITY_PHYSICS);
  await page.goto(url.href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencityTest && window.__opencityPerf && window.__opencity?.getFrameCount() > 0,
    { timeout: 90_000, polling: 100 }); // a HIGH boot is ~22 s alone, longer beside another lane's job
  const startupMs = await page.evaluate(() => Object.fromEntries(
    performance.getEntriesByType('measure').filter(entry => entry.name.startsWith('OpenCity '))
      .map(entry => [entry.name, entry.duration]),
  ));
  await page.evaluate(() => {
    window.__opencity.waitForActivation().then(() => {
      performance.mark('OpenCity activation ready');
    });
  });
  if (!options['overlap-activation']) await page.evaluate(() => window.__opencity.waitForActivation());
  const device = await page.evaluate(() => window.__opencityPerf.snapshot().device);
  assert.ok(device.hardware && device.renderer, `Hardware WebGL2 required, got ${device.renderer}`);
  if (backend.angle !== 'default') assert.equal(device.backend?.toLowerCase(), backend.angle, `ANGLE fallback: ${device.renderer}`);
  // On Linux the inventory's string carries the Mesa version ("... Mesa driver-25.2.8)") and the renderer does not, so
  // the PCI device id in the renderer ("(0x00005916)") identifies the adapter too.
  const pciId = item => `(0x${Number(item.deviceId).toString(16).padStart(8, '0')})`;
  const adapter = backend.devices.find(item => item.deviceString && device.renderer.includes(item.deviceString))
    ?? backend.devices.find(item => item.deviceId && device.renderer.toLowerCase().includes(pciId(item)));
  assert.ok(adapter, `Chrome GPU inventory does not identify the WebGL renderer: ${device.renderer}`);
  backend.device = { ...device, name: adapter.deviceString, driver: adapter.driverVersion, driverVendor: adapter.driverVendor };

  const fixture = await page.evaluate(name => {
    window.__gpuBench = { events: [], start: Infinity };
    for (const type of ['combat:explosion', 'police:dispatched', 'police:arrived', 'police:on-foot', 'vehicle:lod', 'traffic:route',
      'emergency:dispatched', 'emergency:arrived', 'emergency:treated', 'vehicle:impact', 'combat:melee-contact']) {
      window.__opencity.on(type, detail => window.__gpuBench.events.push({ type, id: detail.vehicleId ?? detail.id,
        atMs: performance.now(), stars: detail.stars, from: detail.from, to: detail.to, speed: detail.speed, kind: detail.kind }));
    }
    if (name === 'melee' || name === 'takedown') {
      window.__opencity.player.teleport({ position: [22, .16, 16.8], yaw: 0 });
      return { person: window.__opencityTest.moneyFixture.person([22, .16, name === 'melee' ? 17.84 : 17.58], 3) };
    }
    const fixture = name === 'crowd' ? 'perf-walk' : `perf-${name}`;
    return window.__opencityTest.run(name === 'emergency' ? 'emergency-patient' : fixture);
  }, scenario);
  const action = options => page.evaluate(options => {
    const atMs = performance.now();
    window.__opencityTest.benchmarkAction(options);
    window.__gpuBench.events.push({ type: 'fixture:action', ...options, atMs, elapsedMs: performance.now() - atMs });
  }, options);

  if (['walk', 'drive', 'firefight', 'emergency', 'crowd', 'melee', 'takedown'].includes(scenario)) {
    await page.click('#capture');
    await page.waitForFunction(() => document.pointerLockElement?.tagName === 'CANVAS', { timeout: 10_000, polling: 100 });
  }
  if (scenario === 'walk') await page.keyboard.down('w');
  if (scenario === 'drive') await page.keyboard.down('ArrowUp');
  if (scenario === 'lineup') await page.waitForFunction(ids => ids.every(id => window.__opencityTest.car(id)?.lod != null),
    { timeout: 30_000, polling: 100 }, fixture.cars);
  if (scenario === 'melee' || scenario === 'takedown') {
    await page.waitForFunction(id => window.__opencityTest.person(id)?.visible, {}, fixture.person);
    if (scenario === 'melee') await page.mouse.down({ button: 'right' });
  }
  if (scenario === 'firefight') {
    await page.evaluate(() => window.__opencityTest.moneyFixture.grantWeapon('tern'));
    await page.keyboard.press('2');
    const auto = await page.evaluate(() => window.__opencity.combat.getState().weapons
      .some(weapon => weapon.id === 'tern' && weapon.mode === 'auto'));
    if (!auto) await page.keyboard.press('b');
    await page.mouse.down({ button: 'right' });
    await page.mouse.down({ button: 'left' });
    await delay(800);
    await page.mouse.up({ button: 'left' });
    await page.keyboard.press('r');
  }

  if (scenario === 'emergency') {
    await delay(warmupMs);
    await prepareEmergency(page, fixture);
  } else if (scenario === 'takedown') {
    await delay(warmupMs);
    await prepareTakedown(page, fixture.person);
  } else if (scenario === 'drive') {
    for (let remaining = warmupMs; remaining > 0; remaining -= DRIVE_LEG_MS) {
      await delay(Math.min(DRIVE_LEG_MS, remaining));
      if (remaining > DRIVE_LEG_MS) await action();
    }
  } else await delay(warmupMs);
  const state = ({ ids, patient }) => {
    const { player, traffic, combat, steps, pointerLocked, camera, streaming } = window.__opencity.getState();
    const car = window.__opencity.getDriveState().car;
    return { player: player.position, steps, camera, streaming, pointerLocked, car: car && { id: car.id, position: car.position, speed: car.speed },
      lod: window.__opencityTest.lod?.() ?? null,
      traffic: traffic.cars.length, wanted: traffic.wanted, shots: combat.shots, deaths: combat.deaths, health: combat.health,
      crowd: combat.pedestrians && { detailed: combat.pedestrians.detailed, visible: combat.pedestrians.visible },
      emergency: patient ? window.__opencityTest.emergency().calls.find(call => call.id === patient) : undefined,
      cars: ids.map(id => { const { modelId, lod, destroyed } = window.__opencityTest.car(id); return { id, modelId, lod, destroyed }; }) };
  };
  const stateArgs = { ids: fixture.cars ?? [], patient: scenario === 'emergency' ? fixture.person : undefined };
  const before = await page.evaluate(state, stateArgs);
  if (scenario === 'walk' || scenario === 'drive') await action();
  await startTimeline?.();
  // The legs and probes of a walk or drive run on page timers: a CDP evaluate every few seconds delays a frame by itself
  // (A7e measured a 28-30 ms frame at every probe), which the capture would then blame on the game.
  const legs = scenario === 'walk' || scenario === 'drive'
    ? { probe: scenario === 'drive' ? DRIVE_LEG_MS : 4000, leg: scenario === 'drive' ? DRIVE_LEG_MS : 8000, inPage: !options['cdp-probes'] } : undefined;
  await page.evaluate(({ timeline, continuous, legs }) => {
    const startTime = window.__opencityPerf.beginCapture();
    window.__gpuBench.start = startTime ?? performance.now();
    if (timeline) performance.mark('OpenCity capture start', { startTime: window.__gpuBench.start });
    if (continuous) window.__opencityTest.benchmarkContinuousRender();
    if (legs?.inPage) {
      window.__gpuBench.legPeaks = [];
      let offset = 0;
      window.__gpuBench.legTimer = setInterval(() => {
        offset += legs.probe;
        const car = window.__opencity.getDriveState().car;
        window.__gpuBench.legPeaks.push(car ? { position: car.position, speed: car.speed } : window.__opencity.player.getPose().position);
        if (offset % legs.leg === 0) {
          const atMs = performance.now();
          window.__opencityTest.benchmarkAction();
          window.__gpuBench.events.push({ type: 'fixture:action', atMs, elapsedMs: performance.now() - atMs });
        }
      }, legs.probe);
    }
  }, { timeline: Boolean(options['browser-timeline']), continuous: scenario === 'emergency' && Boolean(options['emergency-continuous']), legs });
  const start = performance.now();
  const until = offset => delay(Math.max(0, start + offset - performance.now()));
  const legPeaks = [];

  if (legs && !legs.inPage) {
    const probeInterval = scenario === 'drive' ? DRIVE_LEG_MS : 4000;
    const legInterval = scenario === 'drive' ? DRIVE_LEG_MS : 8000;
    for (let offset = probeInterval; offset < durationMs; offset += probeInterval) {
      await until(offset);
      legPeaks.push(await page.evaluate(() => {
        const car = window.__opencity.getDriveState().car;
        return car ? { position: car.position, speed: car.speed } : window.__opencity.player.getPose().position;
      }));
      if (offset % legInterval === 0) await action();
    }
  }
  if (scenario === 'firefight') {
    for (let offset = 0; offset + 800 < durationMs; offset += 5000) {
      await until(offset);
      await action({ ignite: offset === 0 || offset === 15_000 });
      await page.mouse.down({ button: 'left' });
      await until(offset + 800);
      await page.mouse.up({ button: 'left' });
      await page.keyboard.press('r');
    }
  }
  if (scenario === 'melee') {
    await page.mouse.down({ button: 'left' });
    await delay(65);
    await page.mouse.up({ button: 'left' });
  }
  if (scenario === 'takedown') await page.keyboard.press('c');

  // The paramedic treats for 1.65 seconds. Keep the capture inside that phase.
  await until(scenario === 'emergency' || scenario === 'takedown' ? Math.min(durationMs, 1100) : durationMs);
  const capture = await page.evaluate(() => window.__opencityPerf.finishCapture());
  if (legs?.inPage) legPeaks.push(...await page.evaluate(() => { clearInterval(window.__gpuBench.legTimer); return window.__gpuBench.legPeaks; }));
  const after = await page.evaluate(state, stateArgs);
  const events = await page.evaluate(() => {
    const { events, start } = window.__gpuBench;
    const ready = performance.getEntriesByName('OpenCity activation ready', 'mark').at(-1);
    if (ready) events.push({ type: 'activation:ready', atMs: ready.startTime });
    return events.map(event => ({ ...event, atMs: event.atMs - start }));
  });
  const summary = summarize(capture, events);
  const checks = [[capture.droppedRows === 0, 'retained every rendered frame']];
  if (scenario === 'idle' || scenario === 'lineup') checks.push([!after.pointerLocked, 'mouse stayed released']);
  if (scenario === 'idle') checks.push([after.steps === before.steps, 'zero idle physics steps']);
  if (scenario === 'idle' && options['freeze-idle-lighting'] && !options['legacy-render-wake']) {
    checks.push([capture.renderCount === 0, 'settled static viewport submitted zero renders']);
  }
  if (scenario === 'walk') checks.push([[after.player, ...legPeaks].some(p => Math.hypot(p[0] - fixture.position[0], p[2] - fixture.position[2]) > 1), 'walked at least one metre']);
  if (scenario === 'drive') {
    checks.push([[after.car, ...legPeaks].some(car => car?.speed > 2), 'drove the straight legs'],
      [ambient ? after.traffic > 0 : after.traffic === 0, ambient ? 'ambient traffic active' : 'ambient traffic suspended'],
      [after.car?.id === fixture.car && after.pointerLocked && before.deaths === after.deaths, 'stayed in the driver seat']);
  }
  if (scenario === 'lineup') checks.push([after.cars.length === fixture.models.length && after.cars.every(car => car.lod != null),
    'all lineup model LODs streamed']);
  if (scenario === 'emergency') checks.push([before.pointerLocked && before.emergency?.phase === 'working' && Boolean(before.emergency.unit),
    'started capture with the ambulance and treating paramedic on scene']);
  if (scenario === 'crowd') checks.push([before.pointerLocked && before.crowd?.visible > before.crowd?.detailed,
    'started capture with distant pedestrians in the crowd']);
  if (scenario === 'melee') checks.push([events.some(event => event.type === 'combat:melee-contact'), 'landed a melee strike']);
  if (scenario === 'takedown') checks.push([events.some(event => event.type === 'combat:melee-contact' && event.kind === 'takedown'),
    'landed the takedown']);
  if (scenario === 'firefight') {
    checks.push([after.shots - before.shots > 1, 'fired a rifle burst during capture'], [after.deaths === before.deaths, 'survived the firefight'],
      [events.some(event => event.type === 'police:dispatched') && before.wanted.stars > 0 && after.wanted.stars > 0, 'active police pursuit'],
      [summary.explosionWindows.length > 0 || durationMs < 5000, 'explosion during capture']);
  }
  if (scenario !== 'idle') checks.push([capture.renderCount > 0, 'rendered frames']);
  if (capture.timerQuery && capture.renderCount > 0) checks.push([summary.gpuMs.n > 0, 'received GPU query results']);
  const drawProfile = options['draw-profile'] && await page.evaluate(async () => {
    const { renderer, scene: world } = window.__opencityTrace;
    const original = renderer.renderBufferDirect;
    const updateWorld = world.updateMatrixWorld;
    const sections = new Map(), cityParts = new Map(), materials = new Set(), programs = new Set();
    const shadowFrames = new Set(), walkerDraws = new Map(), anonymousGroups = new Map(), worldMatrixMs = [];
    const startFrame = window.__opencity.getFrameCount();
    world.updateMatrixWorld = function (force) {
      const start = performance.now();
      updateWorld.call(this, force);
      worldMatrixMs.push(performance.now() - start);
    };
    renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
      original.call(this, camera, scene, geometry, material, object, group);
      let root = object;
      while (root.parent && !root.parent.isScene) root = root.parent;
      const walker = /^pedestrian-\d+$/.test(root.name);
      const key = walker ? 'Detailed pedestrians' : root.name || object.name || root.type;
      if (key === 'City' && object.name) cityParts.set(object.name, (cityParts.get(object.name) ?? 0) + 1);
      if (key === 'Group' && !root.name) {
        const usage = anonymousGroups.get(root.id) ?? { children: root.children.length, calls: 0, boxes: 0 };
        usage.calls++;
        if (geometry.type === 'BoxGeometry') usage.boxes++;
        anonymousGroups.set(root.id, usage);
      }
      const section = sections.get(key) ?? { calls: 0, shadowCalls: 0, materials: new Set() };
      section.calls++;
      const shadow = scene === null;
      if (shadow || walker) {
        const frame = window.__opencity.getFrameCount();
        if (shadow) {
          section.shadowCalls++;
          shadowFrames.add(frame);
        }
        if (walker) {
          const id = `${root.name}:${frame}:${shadow}`;
          const draw = walkerDraws.get(id) ?? { calls: 0, shadow };
          draw.calls++;
          walkerDraws.set(id, draw);
        }
      }
      section.materials.add(material.id);
      sections.set(key, section);
      materials.add(material.id);
      const program = renderer.properties.get(material).currentProgram;
      if (program) programs.add(program.id);
    };
    try { await new Promise(resolve => setTimeout(resolve, 750)); }
    finally {
      renderer.renderBufferDirect = original;
      world.updateMatrixWorld = updateWorld;
    }
    const frames = window.__opencity.getFrameCount() - startFrame;
    const walkerCalls = [...walkerDraws.values()];
    const walkPass = shadow => walkerCalls.filter(draw => draw.shadow === shadow).map(draw => draw.calls);
    return { frames, shadowFrames: shadowFrames.size, walkerCalls: { scene: walkPass(false), shadow: walkPass(true) },
      materials: materials.size, programs: programs.size, residentPrograms: renderer.info.programs.length,
      worldMatrixMs, anonymousGroups: [...anonymousGroups.values()]
        .map(({ children, calls, boxes }) => ({ children, callsPerFrame: calls / frames, boxesPerFrame: boxes / frames })),
      cityParts: Object.fromEntries([...cityParts].map(([name, calls]) => [name, calls / frames])),
      sections: [...sections].sort((a, b) => b[1].calls - a[1].calls).map(([name, section]) => ({
        name, callsPerFrame: section.calls / frames, shadowCallsPerFrame: section.shadowCalls / frames,
        materials: section.materials.size,
      })) };
  });
  return { commit: report.build.commit, tier, scenario, vehicleMode, cityMode, repeat, startupMs, fixture, before, after, events, legPeaks,
    checks: checks.map(([pass, name]) => ({ name, pass })), summary, capture, drawProfile };
}

const fmt = value => value == null ? '—' : value.toFixed(2);

function markdown() {
  const lines = [`# OpenCity GPU benchmark`, '', `${report.machine} · ${date} · ${report.os}`,
    '', `Build commit \`${report.build?.commit ?? 'unavailable'}\` · ${viewport.width}×${viewport.height} CSS pixels · DPR 1`,
    '', `Seed ${seed} · ${warmupMs / 1000} s warm-up · ${durationMs / 1000} s capture · ${report.headed ? 'headed' : 'new headless'}`];
  if (options.uncapped) lines.push('', 'Chrome frame-rate limit and GPU vsync disabled.');
  if (report.ambientOff) lines.push('', 'Ambient traffic and population are suspended for the city-geometry control.');
  if (scenarios.includes('emergency')) lines.push('', `Emergency uses ${report.emergencyContinuous ? 'continuous test renders' : 'the game render schedule'} during treatment.`);
  if (options.hour || options.weather) lines.push('', `Start at ${options.hour ?? '12'}:00 in ${options.weather ?? 'clear'} weather.`);
  if (existingDist) lines.push('', 'Measured the existing dist. Bundle hashes are in the JSON report.');
  if (report.physicsBackend) lines.push('', `Physics engine ${report.physicsBackend}`);
  if (report.build?.dirtyPaths?.length) lines.push('', 'Build included local changes listed in the JSON report.');
  for (const { angle, browser, device, runs } of report.backends) {
    const fixtureLabel = (scenario, ...labels) => [scenario, ...labels.filter(Boolean)].join(' / ');
    lines.push('', `## ANGLE ${angle}`, '', `${browser ?? ''} · ${device?.renderer ?? 'no verified GPU'} · driver ${device?.driver ?? '—'}`,
      '', '| Tier | Scenario | Renders / s | Frame p50 / p95 / p99 / max ms | Over 25 / 33 ms | JS p95 ms | GPU p50 / p95 / p99 ms (n) | Shadow p95 ms (n) | Draws / tris p50 |',
      '|---|---|---:|---:|---:|---:|---:|---:|---:|');
    const percentiles = stats => [stats.p50, stats.p95, stats.p99].map(fmt).join(' / ');
    for (const { tier, scenario, vehicleMode, cityMode, repeat, capture, summary: s } of runs) {
      const shadow = s.gpuPassesMs.shadows;
      lines.push(`| ${tier} | ${fixtureLabel(scenario, vehicleMode, cityMode, repeat)} | ${fmt(capture.renderCount * 1000 / capture.elapsedMs)} | ${percentiles(s.frameMs)} / ${fmt(s.frameMs.max)} | ${s.framesOver25} / ${s.framesOver33}${s.framesOver25 === s.steadyFramesOver25 ? '' : ` (${s.steadyFramesOver25} / ${s.steadyFramesOver33} away from fixture jumps)`} | ${fmt(s.callbackMs.p95)} | ${percentiles(s.gpuMs)} (${s.gpuMs.n}) | ${fmt(shadow?.p95)} (${shadow?.n ?? 0}) | ${s.renderer.calls?.p50 ?? '—'} / ${s.renderer.triangles?.p50 ?? '—'} |`);
    }
    lines.push('', 'CPU p95 per rendered frame in milliseconds.', '',
      '| Tier | Scenario | Physics | Vehicles | Traffic | Pedestrians | Police | Effects | Animation | Traffic visuals | Emergency | City view | Tile physics | Render submit |',
      '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const { tier, scenario, vehicleMode, cityMode, repeat, summary: { cpuMs } } of runs) {
      const columns = ['physics', 'vehicles', 'traffic', 'pedestrians', 'police', 'effects', 'animation',
        'trafficVisuals', 'emergency', 'cityView', 'tilePhysics', 'renderSubmit'];
      lines.push(`| ${tier} | ${fixtureLabel(scenario, vehicleMode, cityMode, repeat)} | ${columns.map(name => fmt(cpuMs[name]?.p95)).join(' | ')} |`);
    }
  }
  if (report.errors.length) lines.push('', '## Failures', '', ...report.errors.map(error => `- ${error.replaceAll('\n', ' ')}`));
  return `${lines.join('\n')}\n`;
}

async function save() {
  const json = JSON.stringify(report);
  await Promise.all([writeFile(`${stem}.json`, json + '\n'), writeFile(`${stem}.md`, markdown())]);
}

async function runBackend(base, angle) {
  const backend = { angle, runs: [] };
  report.backends.push(backend);
  const flags = ['--enable-gpu', '--enable-webgl', '--ignore-gpu-blocklist'];
  if (options.uncapped) flags.push('--disable-frame-rate-limit', '--disable-gpu-vsync');
  if (angle !== 'default') flags.push(`--use-angle=${angle}`);
  if (angle === 'vulkan') flags.push('--enable-features=Vulkan');
  const browser = await puppeteer.launch({ executablePath, headless: !options.headed, defaultViewport: viewport,
    protocolTimeout: 75_000, args: flags });
  try {
    backend.browser = await browser.version();
    const cdp = await browser.target().createCDPSession();
    const { gpu } = await cdp.send('SystemInfo.getInfo');
    backend.devices = gpu.devices;
    backend.featureStatus = gpu.featureStatus;
    await cdp.detach();
    const modes = options['compare-vehicles'] ? ['control', 'optimized'] :
      options['compare-traffic-batches'] ? ['a7c', 'a7d'] : [null];
    const cities = options['compare-city'] ? ['core', 'expanded'] : [null];
    const trials = Array.from({ length: repeats }, (_, index) => repeats > 1 ? index + 1 : undefined);
    for (const tier of tiers) for (const scenario of scenarios) for (const repeat of trials)
    for (const cityMode of cities) for (const mode of modes) {
      stop.signal.throwIfAborted();
      const labels = [angle, tier, scenario, cityMode, mode, repeat].filter(Boolean);
      const label = labels.join(' ');
      const filename = labels.join('-');
      const context = await browser.createBrowserContext();
      try {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
        page.on('requestfailed', request => errors.push(`${request.failure()?.errorText} ${request.url()}`));
        page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
        const timeline = options['browser-timeline'] && `${stem}-${filename}.trace.json`;
        let tracing = false;
        const profilePath = options['cpu-profile'] && `${stem}-${filename}.cpuprofile`;
        let profiler, profileOrigin;
        const startTimeline = timeline || profilePath ? async () => {
          if (timeline) {
            await page.tracing.start({ path: timeline,
              categories: (options['trace-categories'] ?? 'devtools.timeline,blink.user_timing,disabled-by-default-v8.gc,toplevel').split(',') });
            tracing = true;
          }
          if (profilePath) {
            profiler = await page.createCDPSession();
            await profiler.send('Profiler.enable');
            await profiler.send('Profiler.setSamplingInterval', { interval: 200 });
            await profiler.send('Profiler.start');
            profileOrigin = await page.evaluate(() => performance.now());
          }
        } : undefined;
        let result;
        try { result = await benchmark(page, base, tier, scenario, backend, mode, cityMode, repeat, startTimeline); }
        finally {
          if (tracing) await page.tracing.stop();
          if (profiler) {
            const { profile } = await profiler.send('Profiler.stop');
            await writeFile(profilePath, JSON.stringify({ ...profile, pageStartMs: profileOrigin }));
            if (result) result.cpuProfile = profilePath;
          }
        }
        if (timeline) result.timeline = timeline;
        result.browserErrors = [...new Set(errors)];
        backend.runs.push(result);
        if (existingDist || options.screenshots) {
          result.screenshot = `${stem}-${filename}.png`;
          await page.screenshot({ path: result.screenshot });
          for (const check of result.checks) console.log(`${check.pass ? 'PASS' : 'FAIL'} ${label} ${check.name}`);
          console.log(`${errors.length ? 'FAIL' : 'PASS'} ${label} browser errors`);
        }
        const { summary, capture } = result;
        console.log(`${label}: ${capture.renderCount} renders, GPU p95 ${fmt(summary.gpuMs.p95)} ms, frame p95 ${fmt(summary.frameMs.p95)} ms`);
        report.errors.push(...result.checks.filter(check => !check.pass).map(check => `${label}: ${check.name}`),
          ...result.browserErrors.map(error => `${label}: ${error}`));
      } catch (error) {
        console.error(`FAIL ${label}: ${error.message}`);
        report.errors.push(`${label}: ${error.message}`);
      } finally { await context.close(); }
      await save();
      if (!backend.device) return;
    }
  } finally { await browser.close(); }
}

let unlock, server;
try {
  await mkdir(resultsDir, { recursive: true });
  if (!process.env.OPENCITY_LOCK_HELD) unlock = await acquireBuildLock(root, { signal: stop.signal });
  if (existingDist) {
    assert.ok(existsSync(resolve(bundleDir, 'index.html')), `Existing bundle required at ${bundleDir}`);
    report.build = { existingDist: true };
  } else {
    execFileSync(process.execPath, ['tools/sync.mjs'], { windowsHide: true, cwd: root, stdio: 'inherit' });
    report.build = await sourceIdentity();
    await build({ root, build: { outDir: bundleDir } });
    const afterBuild = await sourceIdentity();
    assert.equal(afterBuild.sourceSha256, report.build.sourceSha256,
      'Game source changed during the build. Rerun to measure an identifiable snapshot.');
  }
  const files = (await readdir(resolve(bundleDir, 'assets'), { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name);
  report.build.bundles = Object.fromEntries(await Promise.all(files.sort().map(async file => [file,
    createHash('sha256').update(await readFile(resolve(bundleDir, 'assets', file))).digest('hex')])));
  server = await preview({ root, build: { outDir: bundleDir }, preview: { host: '127.0.0.1',
    port: options.port ? Number(options.port) : existingDist ? 5403 : 5347, strictPort: Boolean(options.port || existingDist) } });
  for (const angle of angles) {
    stop.signal.throwIfAborted();
    try { await runBackend(server.resolvedUrls.local[0], angle); }
    catch (error) { report.errors.push(`${angle}: ${error.message}`); console.error(error); }
  }
} catch (error) {
  console.error(error);
  report.errors.push(error.message);
} finally {
  try {
    if (server) {
      server.httpServer.closeAllConnections();
      await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
    }
  } finally { await unlock?.(); }
  report.elapsedMs = Date.now() - Date.parse(date);
  await save();
  console.log(`Reports: ${stem}.json and .md`);
  if (report.errors.length) process.exitCode = 1;
}
