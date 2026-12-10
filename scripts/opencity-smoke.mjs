import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { freshPage } from './lib/fresh-page.mjs';
import { preview } from 'vite';
import { cityCollisionLayout } from '../src/game/city/generate.js';
import { activityCourses } from '../src/game/activities/courses.js';
import { shopCollisionLayout } from '../src/game/economy/locations.js';
import { signalPoles, streetProps } from '../src/game/props/layout.js';
import { smokeDriving } from './driving-smoke.mjs';
import { smokeCombat } from './combat-smoke.mjs';
import { smokeScenarios } from './scenario-smoke.mjs';
import { smokeVehicleModels } from './vehicle-model-smoke.mjs';
import { smokeVehicleCamera } from './vehicle-camera-smoke.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { WORLD, gameCity } from './lib/world.mjs';
import { colliderBoxes, insideCollider, kerbBeside, wallFacingEast } from './lib/spots.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const out = resolve(root, process.env.OPENCITY_SMOKE_OUT ?? 'test-results/opencity');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find(existsSync);
const report = { checks: [], tiers: {}, errors: [], passed: false };
const startupTimeout = 60_000;
const waitTimeout = process.env.OPENCITY_SMOKE_GPU === '1' ? 14_000 : 45_000;
let page, browser, server;
const state = () => page.evaluate(() => window.__opencity.getState());
const viewport = { width: 1280, height: 800, deviceScaleFactor: 1 };
// The world as the game builds it (legacy: with the B9 sites, which replaced some of the old block buildings).
const city = await gameCity();
// The fixed bodies, made as the game makes them. physics.js: the ground, the perimeter, the C15 water beds (a box compound and each
// heightfield), the shop compounds (none in the real world without an economy), a compound per city tile and one per tile with
// posts (B8 bollards and, since, signal poles).
const layout = cityCollisionLayout(city);
const waterBodies = layout.waterBeds.reduce((n, bed) => n + (bed.colliders.some(c => c.size) ? 1 : 0) + bed.colliders.filter(c => c.heightfield).length, 0);
const persistent = 2 + waterBodies + (city.real && !city.economy ? 0 : shopCollisionLayout(city).length);
const postBodies = new Set([...streetProps(city).bollards, ...signalPoles(city)].map(post => post.tile)).size;
const staticBodies = persistent + postBodies + layout.chunks.filter(tile => tile.surfaces.length || tile.buildings.length).length;
// Outside physics.js: the stunt ramps (activities/visuals.js), a blocker per B9 site door (buildings/index.js) and a shutter per
// business doorway (business/index.js; the businesses run on the B10 lot slots).
const siteDoors = (city.buildingSites ?? []).reduce((n, site) => n + (site.doors?.length ?? 0), 0);
const shutters = (city.businessLots?.slots ?? []).filter(slot => slot.entrances?.[0]).length;
// The real world mounts no activities (main.js: legacy only), so it has no stunt-ramp bodies.
const fixedBodies = staticBodies + (city.real ? 0 : activityCourses(city).jumps.length) + siteDoors + shutters;
const [spawnX, , spawnZ] = city.spawns.player.position;
// The start's heading (legacy faces -z, real +z): walking checks measure metres along it, not along a world axis.
const spawnYaw = city.spawns.player.yaw ?? 0;
const ahead = [Math.sin(spawnYaw), Math.cos(spawnYaw)];
const colliders = colliderBoxes(city);
const kerb = kerbBeside(city);
const testWall = wallFacingEast(city);

/** Is the camera inside one of the game's building colliders? */
const cameraInsideBuilding = position => insideCollider(colliders, position);
/** Metres from `from` to `to` along the start's heading. */
const along = (from, to) => (to[0] - from[0]) * ahead[0] + (to[2] - from[2]) * ahead[1];

async function newestFile(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  let latest = 0;
  for (const entry of entries) {
    const path = resolve(dir, entry.name);
    latest = Math.max(latest, entry.isDirectory() ? await newestFile(path) : (await stat(path)).mtimeMs);
  }
  return latest;
}

async function waitFor(condition, ...args) {
  await page.waitForFunction(condition, { polling: 50, timeout: waitTimeout }, ...args);
}

async function waitFrames(count, tier) {
  const { frames } = await state();
  await waitFor((frames, tier) => {
    const now = window.__opencity.getState();
    return now.frames >= frames && now.quality === tier;
  }, frames + count, tier);
}

async function teleport(pose) {
  await page.evaluate(pose => window.__opencity.player.teleport(pose), pose);
  await waitFor(() => window.__opencity.getState().player.grounded);
}

// Settled: no frame since `before`, and no impostor bake or far-people program link still running between frames (each draws
// a frame when it lands, so a quiet stretch during one is not the end).
const settledSince = (before, now) => now.frames === before.frames && !now.vehicles?.impostorsBaking &&
  !(now.combat?.pedestrians?.farLinking > 0);

async function captureTier(tier, first) {
  const old = await state();
  if (!first) await page.keyboard.press('q');
  await waitFor((tier, frames) => {
    const now = window.__opencity.getState();
    return now.quality === tier && now.frames > frames;
  }, tier, first ? 0 : old.frames);
  await waitFor(() => window.__opencity.getState().player.grounded);
  await delay(350);
  // A switch rebakes the far-car impostors a bake turn apart (about a second for the four models), and the game draws the
  // frame that hands the cars to them once they are in: the idle window is the first 750 ms with no frame and nothing baking,
  // within the wait timeout. (A fixed 350 ms ended before the bakes, which then went unseen: far cars stayed meshes.)
  let baseline = await state(), sample;
  for (const until = Date.now() + waitTimeout; ;) {
    await delay(750);
    sample = await state();
    if (settledSince(baseline, sample) || Date.now() > until) break;
    baseline = sample;
  }
  assert.ok(sample.calls > 0 && sample.triangles > 0);
  assert.ok(sample.staticBodies > persistent && sample.staticBodies < staticBodies);
  assert.equal(sample.bodies, fixedBodies + 1 + sample.vehicles.cars.filter(car => car.tier !== 'minimal').length);
  assert.equal(sample.steps - baseline.steps, 0, 'idle physics must stop');
  assert.equal(sample.vehicles.rays - baseline.vehicles.rays, 0, 'parked suspension must idle with the world');
  assert.equal(sample.camera.sweeps, 0);
  assert.equal(sample.frames - baseline.frames, 0, `idle rendering must stop in the static fixture (${tier}: last frame woken by ${sample.wake?.join(', ')})`);
  if (tier === 'HIGH' || tier === 'MEDIUM') assert.ok(sample.shadowDraw?.calls > 0, 'include the shadow-map refresh in the report');
  else assert.equal(sample.shadowDraw, null);
  report.tiers[tier] = {
    calls: sample.calls, triangles: sample.triangles, shadowRefresh: sample.shadowDraw,
    staticBodies: sample.staticBodies, bodies: sample.bodies, visibleChunks: sample.visibleChunks,
    idleSampleMs: 750, idleFrames: sample.frames - baseline.frames,
    idleSteps: sample.steps - baseline.steps, idleCameraSweepsPerFrame: sample.camera.sweeps,
  };
  await page.screenshot({ path: resolve(out, `opencity-${tier.toLowerCase()}.png`) });
}

async function sampleFrameTimes(durationMs = 900) {
  return page.evaluate(async durationMs => {
    const samples = [];
    let previousFrame = -1;
    let previousTime;
    const end = performance.now() + durationMs;
    while (performance.now() < end) {
      await new Promise(requestAnimationFrame);
      const frames = window.__opencity.getFrameCount();
      const now = performance.now();
      if (frames !== previousFrame) {
        if (previousTime !== undefined) samples.push(now - previousTime);
        previousFrame = frames;
        previousTime = now;
      }
    }
    samples.sort((a, b) => a - b);
    const percentile = p => samples[Math.min(samples.length - 1, Math.floor(samples.length * p))] ?? 0;
    return {
      renders: samples.length + 1,
      medianMs: Number(percentile(0.5).toFixed(2)),
      p95Ms: Number(percentile(0.95).toFixed(2)),
      maxMs: Number((samples.at(-1) ?? 0).toFixed(2)),
    };
  }, durationMs);
}

function taskChanges(before, after, count) {
  const tasks = Object.fromEntries(Object.entries(after.simulation.tasks).map(([id, task]) => {
    const previous = before.simulation.tasks[id];
    return [id, { calls: task.calls - previous.calls, msPerRender: (task.ms - previous.ms) / count }];
  }));
  return { ...tasks, paths: { msPerRender: (after.simulation.pathMs - before.simulation.pathMs) / count },
    visuals: { msPerRender: (after.traffic.visualMs - before.traffic.visualMs) / count } };
}

async function smokeLife(base, fresh) {
  const life = report.life = { tiers: {} };
  const open = async tier => {
    // One document per tab: the fourth load into one tab (measureFlow) sat at "Loading city..." for 60 s in the real world
    // while the three earlier documents were still alive (docs/GPU_FARM.md, fresh-page.mjs).
    page = await fresh();
    await page.goto(new URL(`?quality=${tier}&debug=1&world=${WORLD}`, base).href, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { polling: 120, timeout: startupTimeout });
    // A page without ?test=1 gates its entry button behind the activation warm-up (1a3a411b): wait for it as the main flow
    // does, or the click lands on a disabled button and pointer lock never comes.
    await page.evaluate(() => window.__opencity.waitForActivation());
    await page.click('#capture');
    await waitFor(() => window.__opencity.getState().pointerLocked);
  };
  const waitCity = (condition, ...args) => page.waitForFunction(condition, { polling: 120, timeout: 36_000 }, ...args);
  const capture = name => page.screenshot({ path: resolve(out, `life-${name}.png`) });

  await open('high');
  for (const tier of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) {
    if (tier !== 'HIGH') await page.keyboard.press('q');
    await waitFor(tier => window.__opencity.getState().quality === tier && window.__opencity.life.getState().active > 0, tier);
    await delay(2400);
    const before = await state();
    const times = await sampleFrameTimes(3100);
    const after = await state();
    life.tiers[tier] = { ...times, calls: after.calls, triangles: after.triangles,
      cars: after.traffic.active, physical: after.traffic.physical, drawn: after.traffic.drawn,
      drivers: after.traffic.drivers, occupants: after.traffic.seated + after.traffic.drivers,
      people: after.combat.pedestrians.visible, systems: taskChanges(before, after, Math.max(1, after.frames - before.frames)) };
    await capture(tier.toLowerCase());
  }
  assert.ok(Object.values(life.tiers).every(tier => tier.cars > 0 && tier.calls > 0));
  assert.ok(Object.values(life.tiers).some(tier => tier.occupants > 0), 'the active sample includes visible occupants');
  report.checks.push('Measured live traffic, pedestrian counts, frame intervals, draw calls and system times in each tier');

  async function measureFlow() {
    await open('low');
    // The junctions within 70 m of where the player stands: the start on the legacy grid (seven of them). The real world's start
    // is mid-block, its nearest junctions 76 m out, past where LOW keeps its traffic (TRAFFIC_QUALITY.LOW.outer, 80 m), so no
    // car came through them in a minute; there the player stands at the walk anchor with the most junctions within 70 m (a bus
    // stop, its nearest junction 28 m away).
    const near = ([x, , z]) => city.laneGraph.intersections.filter(at => Math.hypot(at.x - x, at.z - z) < 70);
    let stand = city.spawns.player;
    if (!near(stand.position).length) {
      stand = Object.values(city.anchors).filter(anchor => anchor.kind === 'walk')
        .reduce((best, anchor) => near(anchor.position).length > near(best.position).length ? anchor : best);
      await teleport({ position: stand.position, yaw: stand.yaw });
    }
    const intersections = near(stand.position);
    const away = at => Math.hypot(at.x - stand.position[0], at.z - stand.position[2]);
    const radius = 70;
    assert.ok(intersections.length, `a junction within 70 m of a walk anchor (${stand.name ?? 'the start'})`);
    // Initial spawn and a signal cycle can consume most of the first window. Measure established flow.
    await page.waitForFunction(ids => {
      const { throughput } = window.__opencity.life.getState();
      return ids.some(id => (throughput[id] ?? 0) > 0);
    }, { polling: 120, timeout: 60_000 }, intersections.map(({ id }) => id)).catch(async error => {
      // which junctions carried traffic instead, and how far they are from the start
      const { throughput, active, completed } = await page.evaluate(() => window.__opencity.life.getState());
      const at = new Map(city.laneGraph.intersections.map(junction => [junction.id, junction]));
      const busiest = Object.entries(throughput).sort((a, b) => b[1] - a[1]).slice(0, 8)
        .map(([id, count]) => ({ id, count, away: at.has(id) ? +away(at.get(id)).toFixed(0) : null }));
      throw new Error(`${error.message}: no junction within ${radius.toFixed(0)} m of the start (${intersections.map(({ id }) => id).join(', ')}) ` +
        `passed a car: ${JSON.stringify({ active, completed, busiest })}`, { cause: error });
    });
    const start = await page.evaluate(() => window.__opencity.life.getState());
    const progress = [start];
    for (let i = 0; i < 3; i++) {
      await delay(20_000);
      progress.push(await page.evaluate(() => window.__opencity.life.getState()));
    }
    const last = progress.at(-1);
    const flow = intersections.map(({ id }) => ({ id, completed: progress.map(sample => sample.throughput[id] ?? 0) }))
      .sort((a, b) => b.completed.at(-1) - a.completed.at(-1));
    life.intersection = { elapsedSeconds: last.time - start.time, localFlow: flow, total: progress.map(t => t.completed),
      recoveries: last.recoveries - start.recoveries };
    assert.ok(life.intersection.elapsedSeconds >= 59.5, 'the browser ran traffic for 60 seconds');
    assert.ok(progress.slice(1).every((sample, i) => sample.completed > progress[i].completed),
      `traffic progressed in every 20 second window: ${JSON.stringify(life.intersection)}`);
    assert.ok(flow.some(({ completed }) => completed.at(-1) - completed[0] >= 2 &&
      completed.slice(1).filter((value, i) => value > completed[i]).length >= 2), 'a nearby intersection carried recurring traffic');
    await capture('intersection');
    report.checks.push('A nearby intersection carried live traffic across the 60-second run');
  }

  await open('minimal');
  // The lanes into the junctions nearest the start, nearest junction first (legacy: i:3:3, the plaza corner).
  const laneNodes = new Map(city.laneGraph.nodes.map(node => [node.id, node]));
  const intoJunction = city.laneGraph.edges.filter(edge => edge.kind === 'lane' && laneNodes.get(edge.to)?.intersection)
    .map(edge => ({ id: edge.id, end: laneNodes.get(edge.to) }));
  const junctions = [...new Set(intoJunction.sort((a, b) => Math.hypot(a.end.x - spawnX, a.end.z - spawnZ) - Math.hypot(b.end.x - spawnX, b.end.z - spawnZ))
    .map(lane => lane.end.intersection))].slice(0, 3);
  const lanes = junctions.flatMap(junction => intoJunction.filter(lane => lane.end.intersection === junction).map(lane => lane.id));
  const victim = await page.evaluate(lanes => {
    const game = window.__opencity;
    for (const lane of lanes) {
      const fixture = game.life.spawnStopped(lane);
      if (!fixture) continue;
      window.__lifeEvents = {};
      game.on('vehicle:carjacked', event => { window.__lifeEvents.carjack = event; });
      // B1: the pull-out is an animated pair; its clip markers drive the release and the climb-in
      window.__lifeEvents.markers = [];
      game.on('vehicle:transfer-marker', event => window.__lifeEvents.markers.push(event));
      game.on('vehicle:carjack-landed', event => { window.__lifeEvents.landed = event; });
      game.player.teleport(fixture);
      return fixture;
    }
    return null;
  }, lanes);
  assert.ok(victim, 'an occupied car waited at a red signal');
  await waitCity(() => document.getElementById('vehicle-prompt').dataset.action === 'carjack' &&
    !document.getElementById('vehicle-prompt').hidden && window.__opencity.getState().traffic.drivers > 0);
  await capture('occupied-car');
  await page.keyboard.press('f');
  await waitCity(id => window.__lifeEvents.carjack?.id === id && window.__opencity.getDriveState().car?.id === id, victim.id);
  // The animated pull-out (B1) replaces the old push-and-hit-reaction: the jack clip's release marker frees the driver,
  // the player climbs in from the clip's sit point, and the dragged driver gets up and is handed to the pedestrians.
  await waitCity(() => Boolean(window.__lifeEvents.landed) && !window.__opencity.getState().vehicles.transfer?.victim);
  const jack = await page.evaluate(() => window.__lifeEvents);
  const marks = jack.markers.map(event => `${event.kind}:${event.name}`);
  assert.equal(jack.carjack.animated, true, 'the carjack played animated');
  assert.ok(marks.includes('jack:release') && marks.includes('enter:seat_contact'), 'pull-out markers: ' + marks);
  assert.equal(jack.landed.id, victim.id);
  const car = (await state()).vehicles.cars.find(item => item.id === victim.id);
  const [lx, ly, lz] = jack.landed.exit;
  assert.ok([lx, ly, lz].every(Number.isFinite) && Math.abs(ly - car.position[1]) < 1.5 &&
    Math.hypot(lx - car.position[0], lz - car.position[2]) < 6, 'the driver got up beside the car: ' + JSON.stringify(jack.landed.exit));
  await capture('carjack');
  await page.keyboard.down('w');
  try { await waitCity(() => window.__opencity.getDriveState().car?.speed > 2.4); }
  finally { await page.keyboard.up('w'); }
  const driven = await state();
  life.carjack = { id: victim.id, speed: driven.vehicles.cars.find(car => car.id === victim.id).speed,
    reaction: await page.evaluate(() => window.__lifeEvents.carjack) };
  await capture('stolen-car');
  report.checks.push('F played the animated pull-out: release marker, driver back on their feet beside the car, player at the wheel');

  await open('minimal');
  await page.evaluate(() => {
    const game = window.__opencity;
    window.__lifeEvents = {};
    for (const event of ['wanted:reported', 'police:dispatched', 'police:arrived', 'wanted:escaped']) {
      game.on(event, detail => { window.__lifeEvents[event] = detail; });
    }
  });
  await page.keyboard.press('1');
  await page.mouse.down({ button: 'right' });
  const shotAt = [spawnX, 2.1, spawnZ - 15];
  try {
    await page.evaluate(position => window.__opencity.combat.aimAt(position), shotAt);
    // The gun has to be up: a press during the draw is kept for only a second (combat tick).
    await waitFor(() => !document.getElementById('crosshair').hidden && (window.__opencity.combat.getState().weaponPose?.ready ?? true));
    await page.mouse.click(640, 400);
    await waitFor(() => window.__opencity.combat.getState().shots === 1);
  } finally { await page.mouse.up({ button: 'right' }); }
  await waitFor(() => window.__opencity.combat.getState().pedestrians.actors.some(actor => actor.fleeing));
  await waitCity(() => window.__lifeEvents['wanted:reported']?.type === 'gunshot' &&
    window.__opencity.life.getState().wanted.stars >= 1);
  await capture('wanted');
  // The unit's track every 2 s, for a unit that never arrives (where it stopped, and since when).
  await page.evaluate(() => {
    window.__unitTrack = [];
    const timer = setInterval(() => {
      const id = window.__lifeEvents['police:dispatched']?.id;
      if (window.__lifeEvents['police:arrived']) return clearInterval(timer);
      const unit = id && window.__opencity.life.getState().cars.find(car => car.id === id);
      // with the cars within 25 m of it: id, edge, s, speed
      const others = unit ? window.__opencity.life.getState().cars.filter(car => car.id !== id &&
        Math.hypot(car.position[0] - unit.position[0], car.position[2] - unit.position[2]) < 25)
        .map(car => [car.id, car.edge, +car.s.toFixed(1), +car.speed.toFixed(1)]) : [];
      if (unit) window.__unitTrack.push([Math.round(performance.now() / 100) / 10, ...unit.position.map(v => +v.toFixed(1)),
        +unit.speed.toFixed(1), unit.edge, +unit.s.toFixed(1), others]);
    }, 2000);
  });
  // The responding unit obeys the signals (the 44.5 s cycle; wanted units are not reckless). A fixed 50 s from the report
  // allowed it one cycle in all, drive included: legacy (this PC) queued 20 s behind a car at the red, reached the line a
  // second after its green ended and waited out the next cycle. It may now stand still for at most one cycle (and 8 s) and
  // must arrive within two cycles of driving and queueing; a unit that stops for good still fails at its first stall.
  const SIGNAL_CYCLE = 44.5;
  const arrival = async () => {
    const started = Date.now();
    let last = null, movedAt = Date.now();
    for (;;) {
      const { arrived, position } = await page.evaluate(() => {
        const id = window.__lifeEvents['police:dispatched']?.id;
        const unit = id && window.__opencity.life.getState().cars.find(car => car.id === id);
        return { arrived: Boolean(window.__lifeEvents['police:arrived']), position: unit?.position ?? null };
      });
      if (arrived) return;
      if (position && (!last || Math.hypot(position[0] - last[0], position[2] - last[2]) > 0.5)) { last = position; movedAt = Date.now(); }
      if (Date.now() - movedAt > (SIGNAL_CYCLE + 8) * 1000) throw new Error(`the unit stood still for over a signal cycle at ${JSON.stringify(last)}`);
      if (Date.now() - started > (2 * SIGNAL_CYCLE + 30) * 1000) throw new Error('the unit kept driving but never arrived');
      await delay(500);
    }
  };
  await arrival().catch(async error => {
    // where the responding unit is and what it is doing, for a unit that never arrived
    const why = await page.evaluate(() => {
      const life = window.__opencity.life.getState();
      const id = window.__lifeEvents['police:dispatched']?.id;
      const unit = life.cars.find(car => car.id === id);
      const round = value => JSON.parse(JSON.stringify(value, (key, item) => typeof item === 'number' ? +item.toFixed(2) : item));
      const near = unit ? life.cars.filter(car => car.id !== id &&
        Math.hypot(car.position[0] - unit.position[0], car.position[2] - unit.position[2]) < 30) : [];
      const parked = unit ? window.__opencity.getState().vehicles.cars.filter(car =>
        Math.hypot(car.position[0] - unit.position[0], car.position[2] - unit.position[2]) < 15) : [];
      return { events: window.__lifeEvents, wanted: life.wanted, unit: unit && round(unit), track: window.__unitTrack,
        near: round(near.map(({ id, role, edge, s, position, speed, stationary, physics }) => ({ id, role, edge, s, position, speed, stationary, physics }))),
        parked: round(parked.map(({ id, position, tier, speed }) => ({ id, position, tier, speed }))),
        player: window.__opencity.player.getPose().position };
    });
    throw new Error(`${error.message}: no police unit arrived ${JSON.stringify(why).slice(0, 12000)}`, { cause: error });
  });
  await page.evaluate(() => {
    const game = window.__opencity;
    const { id } = window.__lifeEvents['police:arrived'];
    const unit = game.life.getState().cars.find(car => car.id === id);
    if (unit) game.combat.aimAt([unit.position[0], 1.5, unit.position[2]]);
  });
  await waitFrames(2, 'MINIMAL');
  await capture('police');
  life.wanted = { pursuit: (await state()).traffic.wanted };
  // Out of sight: the suburb's pavement anchor (legacy ~170 m from the shot, real ~800 m).
  await teleport({ position: city.anchors['suburb-street'].position, yaw: city.anchors['suburb-street'].yaw });
  await waitCity(() => window.__opencity.life.getState().wanted.state === 'search');
  await capture('search');
  await waitCity(() => window.__lifeEvents['wanted:escaped'] && window.__opencity.life.getState().wanted.stars === 0);
  life.wanted.escape = (await state()).traffic.wanted;
  life.wanted.events = await page.evaluate(() => window.__lifeEvents);
  await capture('escaped');
  report.checks.push('A witnessed shot made pedestrians flee, police reached the scene and wanted stars cleared after escape');
  await measureFlow();
}

async function openSmokePage(context, previous = null) {
  const page = await freshPage(context, previous);
  if (process.env.OPENCITY_PHYSICS) {
    await page.evaluateOnNewDocument(backend => localStorage.setItem('opencity.physics', backend), process.env.OPENCITY_PHYSICS);
  }
  page.setDefaultTimeout(14_000);
  page.setDefaultNavigationTimeout(startupTimeout);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', response => {
    const url = new URL(response.url());
    const asset = extname(url.pathname);
    if (response.status() >= 400 || asset && asset !== '.html' && response.headers()['content-type']?.includes('text/html')) {
      report.errors.push(`Invalid response ${response.status()} for ${response.url()}`);
    }
  });
  return page;
}

async function smoke() {
  assert.ok(chrome, 'Set CHROME_PATH to the Chrome or Edge executable');
  const index = resolve(root, outDir, 'index.html');
  assert.ok(existsSync(index), 'Run npm run build first');
  const entryFiles = ['index.html', 'vite.config.js', 'package.json'];
  const timestamps = await Promise.all(entryFiles.map(file => stat(resolve(root, file)).then(info => info.mtimeMs)));
  timestamps.push(await newestFile(resolve(root, 'src/game')));
  timestamps.push(await newestFile(resolve(root, 'src/systems')));
  if (!process.env.OPENCITY_SMOKE_BUILD) {
    assert.ok(Math.max(...timestamps) <= (await stat(index)).mtimeMs, 'dist is older than the game source. Run npm run build.');
  }
  server = await preview({ root, build: { outDir }, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_SMOKE_PORT ?? 5328), strictPort: true } });
  const base = server.resolvedUrls.local[0];
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 120_000,
    // OPENCITY_SMOKE_GPU=1 runs on the hardware GPU (ANGLE default backend); otherwise SwiftShader for CI parity.
    args: chromeArgs(),
    defaultViewport: viewport,
  });
  // The single-feature modes reload the game several times; each load gets its own tab (docs/GPU_FARM.md, Mint).
  let legacyScript = null; // set below; a fresh tab needs it too
  const fresh = async () => {
    page = await openSmokePage(browser, page);
    if (legacyScript) await page.evaluateOnNewDocument(legacyScript);
    return page;
  };
  report.browser = await browser.version();
  report.viewport = viewport;
  report.renderer = process.env.OPENCITY_SMOKE_GPU === '1' ? 'hardware (ANGLE default)' : 'ANGLE SwiftShader';
  page = await openSmokePage(browser);
  const started = Date.now();
  if (process.argv.includes('--camera-only')) {
    await smokeVehicleCamera({ page, state, waitFor, report, base, startupTimeout });
    assert.deepEqual(report.errors, []);
    report.checks.push('No console, page or asset errors');
    return;
  }
  if (process.argv.includes('--vehicles-only')) {
    await smokeVehicleModels({ page, waitFor, report, base, startupTimeout });
    assert.deepEqual(report.errors, []);
    report.checks.push('No console, page or asset errors');
    return;
  }
  if (process.argv.includes('--scenarios-only')) {
    await smokeScenarios({ page, waitFor, report, base, startupTimeout, fresh });
    assert.deepEqual(report.errors, []);
    report.checks.push('No console, page or asset errors');
    return;
  }
  if (process.argv.includes('--life-only')) {
    await smokeLife(base, fresh);
    assert.deepEqual(report.errors, []);
    report.checks.push('No console, page or asset errors');
    return;
  }
  legacyScript = () => {
    const url = new URL(location.href);
    if (!url.searchParams.has('debug')) return;
    url.searchParams.set('ambient', 'off');
    history.replaceState(null, '', url.href);
  };
  const legacy = await page.evaluateOnNewDocument(legacyScript);
  if (process.argv.includes('--combat-only')) {
    await smokeCombat({ page, state, waitFor, sampleFrameTimes, city, report, out, base, startupTimeout, fresh });
    assert.deepEqual(report.errors, []);
    report.checks.push('No console, page or asset errors');
    return;
  }
  await page.goto(new URL('?quality=high&debug=1&daySeconds=1e15&world=' + WORLD, base).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { polling: 120, timeout: startupTimeout });
  assert.equal((await state()).quality, 'HIGH');
  assert.equal(await page.evaluate(() => window.__opencityTest), undefined);
  report.loadSeconds = Number(((Date.now() - started) / 1000).toFixed(2));
  report.checks.push('Production build loaded with CharacterCreator and HIGH selected by query');
  await page.evaluate(() => window.__opencity.waitForActivation());
  for (const tier of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) await captureTier(tier, tier === 'HIGH');
  const drawn = JSON.stringify(Object.fromEntries(Object.entries(report.tiers).map(([tier, t]) => [tier, { calls: t.calls, triangles: t.triangles }])));
  assert.ok(report.tiers.HIGH.calls > report.tiers.MINIMAL.calls, `HIGH draws more calls than MINIMAL: ${drawn}`);
  assert.ok(report.tiers.HIGH.triangles > report.tiers.MINIMAL.triangles, `HIGH draws more triangles than MINIMAL: ${drawn}`);
  report.checks.push('Q switched all tiers at runtime and idle physics stayed stopped');

  // What each top-level scene group holds: names the group that grew when the counts differ.
  const inventory = () => page.evaluate(() => {
    const groups = {};
    for (const child of window.__opencity.scene.children) {
      const geometries = new Set(), materials = new Set();
      let meshes = 0;
      child.traverse(object => {
        if (object.geometry) geometries.add(object.geometry);
        for (const material of [object.material].flat()) if (material) materials.add(material);
        if (object.isMesh) meshes++;
      });
      const name = child.name || child.type;
      const group = groups[name] ??= { count: 0, meshes: 0, geometries: 0, materials: 0 };
      group.count++;
      group.meshes += meshes;
      group.geometries += geometries.size;
      group.materials += materials.size;
    }
    return groups;
  });
  // The renderer's counts, with the scene's materials split: the people's rigs apart. Even in the ambient-free fixture the
  // pedestrians walk and are reseeded at a tier's people cap, and a rig (its own 14 materials) follows whoever is within rig
  // range: one who walked in during the switches holds one by right (real world, pedestrian-43 at 10 m). Everything else in
  // the scene, and the renderer's geometries, textures and programs, must come back to the baseline.
  const resources = () => page.evaluate(() => {
    const { scene } = window.__opencity;
    const memory = window.__opencity.getState().memory;
    const outside = new Set(), people = new Set();
    const walk = (object, under) => {
      const own = under || /^pedestrian-\d+$/.test(object.name);
      for (const material of [object.material].flat()) if (material) (own ? people : outside).add(material);
      for (const child of object.children) walk(child, own);
    };
    walk(scene, false);
    const rigMaterials = [...people].filter(material => !outside.has(material)).length;
    if (outside.size + rigMaterials !== memory.materials) throw new Error(`material split ${outside.size} + ${rigMaterials} != ${memory.materials}`);
    return { ...memory, materials: outside.size, rigMaterials };
  });
  const { rigMaterials: baselineRigMaterials, ...resourceBaseline } = await resources();
  const baselinePrograms = await page.evaluate(() => window.__opencity.programs());
  const baselineGroups = await inventory();
  // Which scene objects hold a geometry or material the baseline did not (by uuid), and how many distinct ones the scene holds: a
  // count that grows while every group's own count stays the same is a shared resource cloned per group, or one left undisposed.
  const census = () => page.evaluate(() => {
    const { scene } = window.__opencity;
    const base = window.__leakBaseline ??= null;
    const geometries = new Set(), materials = new Set(), fresh = {};
    const path = object => { const names = []; for (let at = object; at && at !== scene; at = at.parent) names.push(at.name || at.type); return names.reverse().slice(0, 3).join('/'); };
    scene.traverse(object => {
      if (object.geometry) geometries.add(object.geometry.uuid);
      const own = [object.material].flat().filter(Boolean);
      for (const material of own) materials.add(material.uuid);
      if (!base) return;
      const newGeometry = object.geometry && !base.geometries.has(object.geometry.uuid);
      const newMaterials = own.filter(material => !base.materials.has(material.uuid));
      if (!newGeometry && !newMaterials.length) return;
      const key = `${path(object)} ${newGeometry ? 'geometry ' : ''}${newMaterials.map(material => `${material.type}:${material.name}`).join(',')}`;
      fresh[key] = (fresh[key] ?? 0) + 1;
    });
    if (!base) window.__leakBaseline = { geometries, materials };
    // the people holding a rig: one that walked into rig range since the baseline holds one by right
    const [px, , pz] = window.__opencity.player.getPose().position;
    const rigs = window.__opencity.combat.getState().pedestrians.actors.filter(actor => actor.rig).map(actor => [actor.id,
      +Math.hypot(actor.position[0] - px, actor.position[2] - pz).toFixed(1), actor.mode, actor.reaction, +actor.impostor.toFixed(2), actor.visible]);
    return { geometries: geometries.size, materials: materials.size, rigs,
      fresh: Object.fromEntries(Object.entries(fresh).sort((a, b) => b[1] - a[1]).slice(0, 25)) };
  });
  const baselineCensus = await census();
  // Every geometry and material made from here on, with where it was made (the first setAttribute / setValues), until disposed: the
  // ones still undisposed at the end that the scene no longer holds are the leak (the renderer keeps their buffers).
  await page.evaluate(() => {
    const { THREE } = window.__opencity;
    const born = window.__leakBorn = { geometries: new Map(), materials: new Map(), switchOf: new Map() };
    const where = () => new Error().stack.split(String.fromCharCode(10)).slice(3, 10).map(line => line.trim().replace(/^at /, '').replace(/\(?https?:\/\/[^/]+\//, '(')).join(' < ');
    const track = (proto, method, list) => {
      const original = proto[method];
      proto[method] = function (...args) {
        if (!list.has(this)) {
          list.set(this, where());
          if (list === born.geometries) born.switchOf.set(this, window.__leakSwitch ?? -1);
        }
        return original.apply(this, args);
      };
    };
    track(THREE.BufferGeometry.prototype, 'setAttribute', born.geometries);
    track(THREE.BufferGeometry.prototype, 'setIndex', born.geometries);
    track(THREE.Material.prototype, 'setValues', born.materials);
    for (const [proto, list] of [[THREE.BufferGeometry.prototype, born.geometries], [THREE.Material.prototype, born.materials]]) {
      const dispose = proto.dispose;
      proto.dispose = function () { list.delete(this); born.uploaded.delete(this); return dispose.call(this); };
    }
    // Every geometry the renderer uploads from here on (WebGLGeometries.get gives it its first 'dispose' listener), born before
    // the switches or after: the renderer's count grows by the ones still undisposed at the end.
    born.uploaded = new Set();
    const addEventListener = THREE.EventDispatcher.prototype.addEventListener;
    THREE.BufferGeometry.prototype.addEventListener = function (type, listener) {
      if (type === 'dispose' && !this._listeners?.dispose?.length) born.uploaded.add(this);
      return addEventListener.call(this, type, listener);
    };
  });
  const cycles = [];
  for (let index = 0; index < 24; index++) {
    const previous = await state();
    await page.evaluate(at => { window.__leakSwitch = at; }, `${index} from ${previous.quality}`);
    await page.keyboard.press('q');
    await waitFor((tier, frames) => {
      const now = window.__opencity.getState();
      return now.quality !== tier && now.frames > frames;
    }, previous.quality, previous.frames);
    if (index % 4 === 3) cycles.push((await state()).memory);
  }
  await teleport(city.spawns.player);
  // Compare once the game is idle again, as the baseline was (captureTier): a switch rebakes the far-car impostors in the
  // background, and the snapshot one frame after the last switch caught their batches gone.
  for (let previous = await state(), until = Date.now() + waitTimeout; ;) {
    await delay(750);
    const now = await state();
    if (settledSince(previous, now)) break;
    assert.ok(Date.now() < until, `the game kept rendering after the tier switches (woken by ${now.wake?.join(', ')}; impostor bakes ` +
      `${now.vehicles?.impostorsBaking}, far-people links ${now.combat?.pedestrians?.farLinking})`);
    previous = now;
  }
  const { rigMaterials: repeatedRigMaterials, ...repeatedResources } = await resources();
  const groups = await inventory();
  const grown = Object.fromEntries(Object.keys({ ...baselineGroups, ...groups })
    .filter(name => JSON.stringify(baselineGroups[name]) !== JSON.stringify(groups[name]))
    .map(name => [name, { before: baselineGroups[name] ?? null, after: groups[name] ?? null }]));
  const afterCensus = await census();
  afterCensus.born = await page.evaluate(() => {
    const { scene } = window.__opencity;
    const held = { geometries: new Set(), materials: new Set() };
    scene.traverse(object => {
      if (object.geometry) held.geometries.add(object.geometry);
      for (const material of [object.material].flat()) if (material) held.materials.add(material);
    });
    const out = {};
    for (const kind of ['geometries', 'materials']) {
      // the dropped ones (out of the scene, never disposed) are the leak; the ones the scene holds are its current resources
      const groups = { dropped: {}, held: {} };
      for (const [item, stack] of window.__leakBorn[kind]) {
        const group = groups[held[kind].has(item) ? 'held' : 'dropped'], key = `${item.type}:${item.name} ${stack}`;
        group[key] = (group[key] ?? 0) + 1;
      }
      const top = (group, count) => Object.fromEntries(Object.entries(group).sort((a, b) => b[1] - a[1]).slice(0, count));
      out[kind] = { distinctInScene: held[kind].size, dropped: top(groups.dropped, 12), held: top(groups.held, 6) };
    }
    // The rig mesh levels made during the switches and dropped: whose rig (the person holding it now, by its source geometry) and
    // when (the switch, from which tier), so a level built for one more rig per rebake names the rig and the switch.
    const holderOf = new Map();
    scene.traverse(object => {
      if (!object.isMesh || !object.geometry) return;
      let at = object;
      while (at && !/^pedestrian-\d+$/.test(at.name)) at = at.parent;
      holderOf.set(object.geometry.userData.lodOf ?? object.geometry, at ? at.name : 'scene');
    });
    const levels = {};
    for (const [item] of window.__leakBorn.geometries) {
      const source = item.userData?.lodOf;
      if (!source || held.geometries.has(item)) continue;
      const key = `${holderOf.get(source) ?? 'out of the scene'} switch ${window.__leakBorn.switchOf.get(item)}`;
      levels[key] = (levels[key] ?? 0) + 1;
    }
    out.droppedRigLevels = levels;
    // the geometries uploaded during the switches and not disposed, by kind and by who holds them now (a rig's levels by its
    // source's holder): the renderer's count grew by these
    const uploaded = {};
    for (const item of window.__leakBorn.uploaded) {
      const source = item.userData?.lodOf;
      const where = held.geometries.has(item) ? 'in scene' : source ? `rig level, ${holderOf.get(source) ?? 'out of the scene'}` : 'out of the scene';
      const key = `${item.type}:${item.name} ${where}${window.__leakBorn.geometries.has(item) ? ' (born in the switches)' : ''}`;
      uploaded[key] = (uploaded[key] ?? 0) + 1;
    }
    out.uploadedUndisposed = Object.fromEntries(Object.entries(uploaded).sort((x, y) => y[1] - x[1]).slice(0, 15));
    return out;
  });
  // A person's rig keeps its mesh levels for its life (rig-lod.js): built for a cast's bakes in the activation warm-up, or the
  // first time the rig stands that far off, and each level uploaded the first time it is drawn. A tier's rig distance moves
  // where LOD 1 and 2 begin (MINIMAL: 3.6 and 6.6 m), so a switch draws some built levels for the first time (51 LOD 2 levels
  // in legacy): uploads of resources the baseline already held, counted apart. A level built during the switches is not.
  const firstDrawnRigLevels = await page.evaluate(() => [...window.__leakBorn.uploaded]
    .filter(geometry => geometry.userData?.lodOf && !window.__leakBorn.geometries.has(geometry)).length);
  // The same for programs: three keeps a program on a material for each light setup and mesh level it has been drawn with,
  // until the material is disposed, and a rig's materials outlive the switches. A person who walks to another LOD distance
  // under another tier's lights links one for a rig's material (real world: Skin, Eye, Cornea, Eyebrow, Cloth_* with a tier's 4
  // spot lights and no spot shadow, the flashlight being lit on HIGH and MEDIUM only, or a mesh level without morph targets):
  // the count rises over the first cycles and then stays flat. The programs linked since the baseline that a rig's material
  // holds are counted apart; every other program must come back to the baseline.
  const firstLinkedRigPrograms = await page.evaluate(before => {
    const { combat, programs, programsOf } = window.__opencity;
    const old = new Set(before), rig = new Set();
    for (const root of combat.rigRoots()) {
      root.traverse(object => { for (const material of [object.material].flat()) if (material) for (const id of programsOf(material)) rig.add(id); });
    }
    return programs().filter(program => !old.has(program.id) && rig.has(program.id)).map(program => program.name);
  }, baselinePrograms.map(program => program.id));
  const comparedResources = { ...repeatedResources, geometries: repeatedResources.geometries - firstDrawnRigLevels,
    programs: repeatedResources.programs - firstLinkedRigPrograms.length };
  // The programs linked since the baseline: each by name, with the cache-key fields that differ from the closest program of that
  // name the baseline held (a tier's define or renderer setting), and the ones the baseline held that are gone.
  const programsAfter = await page.evaluate(() => window.__opencity.programs());
  const keyed = list => new Set(list.map(({ name, key }) => `${name}|${key}`));
  const before = keyed(baselinePrograms), after = keyed(programsAfter);
  const keyDiff = ({ name, key }) => {
    const fields = key.split(',');
    let best = null;
    for (const other of baselinePrograms.filter(program => program.name === name)) {
      const theirs = other.key.split(',');
      const diff = [];
      for (let i = 0; i < Math.max(fields.length, theirs.length); i++) if (fields[i] !== theirs[i]) diff.push(`${i}:${theirs[i] ?? '-'}->${fields[i] ?? '-'}`);
      if (!best || diff.length < best.length) best = diff;
    }
    return `${name} [${best ? best.slice(0, 6).join(' ') : 'no program of that name before'}]`;
  };
  const programChanges = {
    added: programsAfter.filter(program => !before.has(`${program.name}|${program.key}`)).map(keyDiff),
    removed: baselinePrograms.filter(program => !after.has(`${program.name}|${program.key}`)).map(({ name }) => name),
  };
  report.qualityResources = { baseline: resourceBaseline, cycles, after24Switches: repeatedResources, grown, census: { before: baselineCensus, after: afterCensus },
    rigMaterials: { before: baselineRigMaterials, after: repeatedRigMaterials }, firstDrawnRigLevels, firstLinkedRigPrograms, programChanges };
  assert.deepEqual(comparedResources, resourceBaseline,
    `tier switching must not leak geometries, textures or materials: baseline ${JSON.stringify(resourceBaseline)}, after the switches ` +
    `${JSON.stringify(repeatedResources)} less ${firstDrawnRigLevels} rig levels built before them and first drawn in them and ` +
    `${firstLinkedRigPrograms.length} programs first linked for a rig's materials; ` +
    `after each cycle ${JSON.stringify(cycles)}; scene groups that changed ${JSON.stringify(grown)}; ` +
    `people's rig materials ${baselineRigMaterials} -> ${repeatedRigMaterials}; programs ${JSON.stringify(programChanges)}; ` +
    `distinct in the scene before ${JSON.stringify({ geometries: baselineCensus.geometries, materials: baselineCensus.materials })}, after ${JSON.stringify(afterCensus)}`);
  report.checks.push('Renderer geometry, texture and material counts stayed stable after 24 tier switches');

  report.frameTimesByTier = {};
  let measuredTier = (await state()).quality;
  for (const tier of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) {
    if (measuredTier !== tier) {
      const beforeSwitch = await state();
      await page.keyboard.press('q');
      await waitFor((quality, frames) => {
        const now = window.__opencity.getState();
        return now.quality === quality && now.frames > frames;
      }, tier, beforeSwitch.frames);
      measuredTier = tier;
    }
    await page.keyboard.down('w');
    report.frameTimesByTier[tier] = await sampleFrameTimes(900);
    await page.keyboard.up('w');
  }
  await teleport(city.spawns.player);
  report.checks.push('Frame intervals sampled during active walking in every quality tier');

  await page.click('#capture');
  await waitFor(() => window.__opencity.getState().pointerLocked);
  const initialAim = (await state()).player.cameraYaw;
  await page.mouse.move(640, 400);
  await page.mouse.move(670, 400);
  await waitFor(yaw => Math.abs(window.__opencity.getState().player.cameraYaw - yaw) > 0.025, initialAim);
  report.checks.push('Click captured the pointer and mouse movement rotated the camera');
  await teleport(city.spawns.player);

  // W walks along the start's heading (legacy -z, real +z)
  await page.keyboard.down('w');
  await waitFor((from, a) => {
    const { player } = window.__opencity.getState();
    return player.gait === 'walk' && (player.position[0] - from[0]) * a[0] + (player.position[2] - from[2]) * a[1] > 0.65;
  }, city.spawns.player.position, ahead);
  const walked = await state();
  await page.keyboard.down('Shift');
  await waitFor((from, a) => {
    const { player } = window.__opencity.getState();
    return player.gait === 'run' && (player.position[0] - from[0]) * a[0] + (player.position[2] - from[2]) * a[1] > 0.85;
  }, walked.player.position, ahead);
  const ran = await state();
  await page.keyboard.up('Shift');
  await page.keyboard.up('w');
  assert.equal(ran.camera.sweeps, 1, 'a moving camera uses one obstacle sweep per frame');
  report.movement = {
    walkMetres: Number(along(city.spawns.player.position, walked.player.position).toFixed(2)),
    sprintMetres: Number(along(walked.player.position, ran.player.position).toFixed(2)),
    movingCameraSweepsPerFrame: ran.camera.sweeps,
  };

  await page.keyboard.press('Space');
  await waitFor(() => {
    const { player } = window.__opencity.getState();
    return !player.grounded && player.position[1] > 0.6 && player.gait === 'fall';
  });
  report.movement.jumpSampleY = Number((await state()).player.position[1].toFixed(2));
  await waitFor(() => window.__opencity.getState().player.grounded);
  report.checks.push('W walked, Shift selected the run clip and Space jumped and landed');

  // The kerb nearest the start (lib/spots.mjs), the road on the player's left: A steps down onto it, D back up onto the pavement.
  await teleport({ position: kerb.stand, yaw: kerb.yaw });
  report.movement.kerb = kerb;
  await page.keyboard.down('a');
  await waitFor((from, a, metres) => (p => (p[0] - from[0]) * a[0] + (p[2] - from[2]) * a[1])(window.__opencity.getState().player.position) > metres,
    kerb.stand, kerb.toward, kerb.metres + 0.75);
  await waitFor(() => window.__opencity.getState().player.position[1] < 0.08);
  await page.keyboard.up('a');
  await page.keyboard.down('d');
  await waitFor((from, a) => {
    const { player } = window.__opencity.getState();
    return player.grounded && (player.position[0] - from[0]) * a[0] + (player.position[2] - from[2]) * a[1] <= 0.4 && player.position[1] > 0.12;
  }, kerb.stand, kerb.toward);
  await page.keyboard.up('d');
  report.checks.push('Capsule walked down and back up a physical curb');

  // A building the game really has (a collider box), with open pavement east of its wall (lib/spots.mjs).
  const wall = testWall.wall;
  report.movement.wall = { x: testWall.x, z: testWall.z, wall };
  const wallSpawn = { position: [wall + 0.54, city.grid.curb, testWall.z], yaw: Math.PI / 2 };
  await teleport(wallSpawn);
  await waitFor(() => window.__opencity.getState().camera.obstructed);
  const wallCameraState = await state();
  report.movement.obstructedCameraMetres = Number(wallCameraState.camera.distance.toFixed(2));
  assert.ok(report.movement.obstructedCameraMetres < 1);
  assert.equal(cameraInsideBuilding(wallCameraState.camera.position), false, 'obstructed camera must remain outside the test building');
  await teleport({ ...wallSpawn, yaw: -Math.PI / 2 });
  await page.keyboard.down('w');
  const beforeWall = await state();
  await waitFor(steps => window.__opencity.getState().steps >= steps + 45, beforeWall.steps);
  await page.keyboard.up('w');
  const stopped = await state();
  assert.ok(stopped.player.position[0] >= wall + 0.29 && stopped.player.position[0] < wall + 0.46);
  report.movement.wallClearanceMetres = Number((stopped.player.position[0] - wall).toFixed(2));
  report.checks.push('Camera shortened against a building and the capsule was stopped by its wall');

  await page.evaluate(() => window.__opencity.player.setInputEnabled(false));
  await waitFor(() => !window.__opencity.getState().pointerLocked);
  await teleport(city.spawns.player);
  await page.keyboard.down('w');
  await delay(400);
  await page.keyboard.up('w');
  const still = (await state()).player.position;
  assert.ok(Math.hypot(still[0] - spawnX, still[2] - spawnZ) < 0.01);
  await page.evaluate(() => window.__opencity.player.setInputEnabled(true));
  const poseContract = (await state()).player;
  assert.deepEqual(Object.keys(poseContract).sort(), ['cameraYaw', 'gait', 'grounded', 'pitch', 'position', 'velocity', 'yaw'].sort());
  assert.equal(poseContract.position.length, 3);
  assert.equal(poseContract.velocity.length, 3);
  assert.equal(await page.evaluate(() => {
    try { window.__opencity.player.teleport({ position: [1, 2], yaw: 0 }); return false; }
    catch (error) { return error instanceof TypeError && /teleport needs/.test(error.message); }
  }), true, 'teleport must reject malformed poses');
  report.checks.push('Controller toggled input and teleported in world coordinates');

  await page.keyboard.down('w');
  const beforeBlur = await state();
  await waitFor((from, a) => (p => (p[0] - from[0]) * a[0] + (p[2] - from[2]) * a[1])(window.__opencity.getState().player.position) > 0.25, beforeBlur.player.position, ahead);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.keyboard.up('w');
  const afterBlur = await state();
  await delay(500);
  const settledAfterBlur = await state();
  const coast = Math.hypot(settledAfterBlur.player.position[0] - afterBlur.player.position[0], settledAfterBlur.player.position[2] - afterBlur.player.position[2]);
  assert.ok(coast < 0.16, 'window blur must clear held movement');
  report.focusLoss = {
    coastMetres: Number(coast.toFixed(3)),
    pointerLocked: settledAfterBlur.pointerLocked,
  };
  await page.click('#capture');
  await waitFor(() => window.__opencity.getState().pointerLocked);
  await page.keyboard.down('w');
  await waitFor((from, a) => (p => (p[0] - from[0]) * a[0] + (p[2] - from[2]) * a[1])(window.__opencity.getState().player.position) > 0.15,
    (await state()).player.position, ahead);
  await page.evaluate(() => document.exitPointerLock());
  await waitFor(() => !window.__opencity.getState().pointerLocked);
  await page.keyboard.up('w');
  await page.waitForSelector('.pause-menu[open]');
  await page.click('[data-tab="resume"]');
  report.checks.push('Window blur and pointer-lock loss cleared held movement, and Resume closed the pause map');

  await page.evaluate(spawn => {
    window.__opencity.player.teleport({ position: [spawn[0], 2.2, spawn[1]], yaw: 0 });
    const until = performance.now() + 550;
    while (performance.now() < until) { /* simulate a long main-thread frame */ }
  }, [spawnX, spawnZ]);
  await waitFor(() => window.__opencity.getState().player.grounded);
  report.longFrameLandingY = Number((await state()).player.position[1].toFixed(3));
  assert.ok(report.longFrameLandingY > 0.13 && report.longFrameLandingY < 0.19,
    'a long frame must not let the player fall through the ground');
  report.checks.push('Player landed after a 550 ms main-thread stall');

  const finalPose = await state();
  assert.equal(cameraInsideBuilding(finalPose.camera.position), false, 'follow camera must stay outside building volumes');
  report.checks.push('Follow camera stayed outside building volumes');
  await smokeDriving({ page, state, waitFor, sampleFrameTimes, city, report, out });
  // The combat part reloads the game: in a fresh tab, as every other reload here (fresh-page.mjs); a fresh tab carries the
  // legacy script of its own, and the life part's next fresh tab (legacyScript null) closes it.
  const legacyPage = page;
  await smokeCombat({ page, state, waitFor, sampleFrameTimes, city, report, out, base, startupTimeout, fresh });
  if (page === legacyPage) await page.removeScriptToEvaluateOnNewDocument(legacy.identifier);
  legacyScript = null; // life and the scenarios run with ambient traffic
  if (!process.argv.includes('--legacy-only')) {
    await smokeLife(base, fresh);
    await smokeScenarios({ page, waitFor, report, base, startupTimeout, fresh });
    await page.close();
    page = await openSmokePage(await browser.createBrowserContext());
    await smokeVehicleModels({ page, waitFor, report, base, startupTimeout });
    // the camera part loads the game again: in a fresh tab of the same context, as the camera-only mode does (fresh-page.mjs); in
    // the models' tab the capture click never got the pointer lock
    page = await openSmokePage(page.browserContext(), page);
    await smokeVehicleCamera({ page, state, waitFor, report, base, startupTimeout });
  }
  assert.deepEqual(report.errors, []);
  report.checks.push('No console, page or asset errors');
}

await mkdir(out, { recursive: true });
try {
  await smoke();
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  if (page) {
    try { report.lastState = await state(); } catch { /* Startup may have failed. */ }
    try { await page.screenshot({ path: resolve(out, 'failure.png') }); } catch { /* Browser may have exited. */ }
  }
  console.error(error);
} finally {
  const cleanup = [];
  if (server) {
    server.httpServer.closeAllConnections();
    cleanup.push(new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve())));
  }
  if (browser) cleanup.push(browser.close());
  for (const result of await Promise.allSettled(cleanup)) {
    if (result.status === 'rejected') {
      report.errors.push(String(result.reason));
      report.passed = false;
    }
  }
  const path = resolve(out, 'report.json');
  await writeFile(path, JSON.stringify(report, null, 2) + '\n');
  console.log(`OpenCity smoke ${report.passed ? 'passed' : 'failed'}. Report: ${path}`);
  if (!report.passed) process.exitCode = 1;
}
