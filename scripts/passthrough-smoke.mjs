// Browser check: the player's car must never drive through another car. Boots the game (Vite dev server, hardware GPU with
// OPENCITY_SMOKE_GPU=1), seats the player in a car with the real F key, drives at each target class with real W/A/S/D key events
// at about 30 and 60 km/h, and samples the footprint overlap of the player's car and the target every frame.
//   node scripts/passthrough-smoke.mjs [--tiers=MEDIUM,HIGH,LOW,MINIMAL] [--physics=jolt] [--speeds=30,60]
//     [--targets=parked,moving,stopped,police,tolvan,side] [--sidemodels=vireo_coupe,mote_hatch] [--trials=2] [--attempts=3] [--port=5501] [--probe] [--shots=dir]
//     [--fromrest] [--crashtilt=off]
// --fromrest drives the run-up from a standstill with W (no launch); --crashtilt=off boots with ?crashTilt=off (no pitch/roll limit during
// car-to-car contact, the behaviour before the head-on ride-over fix). Every trial also saves a chase-camera frame just after the impact.
// A trial passes when the cars come into contact (so the test is real) and the footprints never interpenetrate by more than
// MAX_DEPTH metres. `--probe` only logs (target class, body, overlap) and never fails; without it any pass-through fails the run.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { createServer } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { WORLD } from './lib/world.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const flag = name => process.argv.includes(`--${name}`);
// OPENCITY_PASSTHROUGH_TIERS picks the tiers when the run comes through world-matrix (which passes only --world): 80 trials over all four
// tiers run longer than one matrix step may.
const tiers = arg('tiers', process.env.OPENCITY_PASSTHROUGH_TIERS ?? 'MEDIUM,HIGH,LOW,MINIMAL').split(',');
const physicsList = arg('physics', 'jolt').split(',');
const speeds = arg('speeds', '30,60').split(',').map(Number);
const attempts = Number(arg('attempts', '3'));
const targets = arg('targets', 'parked,moving,stopped,police,tolvan').split(',');
const trials = Number(arg('trials', '2'));
const port = Number(arg('port', '5501'));
const sideModels = arg('sidemodels', 'vireo_coupe,mote_hatch').split(','); // models struck on the flank by --targets=side
const proxiesList = arg('proxies', 'on').split(','); // 'off' boots with ?trafficProxies=off (the behaviour before the proxy colliders)
const probe = flag('probe');
const fromRest = flag('fromrest');
const crashTilt = arg('crashtilt', 'on');
const out = resolve(root, arg('shots', 'test-results/passthrough'));
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const SOLID_DEPTH = 0.6; // metres of footprint overlap that is a plain contact (a soft contact settles within a few cm)
const MAX_DEPTH = 1.4; // beyond this (a third of a car length) the cars have gone through each other; between the two it is crumple-zone crush
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const report = { renderer: hardware ? 'hardware GPU' : 'SwiftShader', trials: [], errors: [] };
let server, browser, page, unlock;

// Page-side helpers: footprints, target discovery, per-frame overlap sampler.
const PAGE = () => {
  const T = window.__opencityTest, O = window.__opencity;
  const yawOf = ([qx, qy, qz, qw]) => Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qx ** 2 + qy ** 2));
  // Half extents (width, length) by model, from the vehicle definitions' chassis sizes (m).
  const HALF = { aster_sedan: [0.9, 2.3], vireo_coupe: [0.9, 2.2], mote_hatch: [0.85, 1.95], halden_suv: [0.95, 2.4], tolvan_box: [1.05, 3.9] };
  const corners = (x, z, yaw, [hw, hl]) => {
    const s = Math.sin(yaw), c = Math.cos(yaw);
    return [[-hw, -hl], [hw, -hl], [hw, hl], [-hw, hl]].map(([a, b]) => [x + a * c + b * s, z - a * s + b * c]);
  };
  // Penetration depth of two convex quads along the separating-axis test (<= 0 means apart).
  const depth = (A, B) => {
    let best = Infinity;
    for (const poly of [A, B]) {
      for (let i = 0; i < 4; i++) {
        const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % 4];
        const nx = z2 - z1, nz = x1 - x2, n = Math.hypot(nx, nz);
        const project = P => { let lo = Infinity, hi = -Infinity; for (const [x, z] of P) { const d = (x * nx + z * nz) / n; lo = Math.min(lo, d); hi = Math.max(hi, d); } return [lo, hi]; };
        const [a0, a1] = project(A), [b0, b1] = project(B);
        best = Math.min(best, Math.min(a1, b1) - Math.max(a0, b0));
      }
    }
    return best;
  };
  const trafficCars = () => O.life.getState().cars;
  const parkedCars = () => {
    const live = new Set(trafficCars().map(car => car.id));
    return O.getState().vehicles.cars.filter(car => !live.has(car.id)).map(car => ({
      id: car.id, modelId: car.modelId, position: car.position, yaw: yawOf(car.quaternion), speed: Math.hypot(car.linear[0], car.linear[2]), tier: car.tier }));
  };
  const pose = id => {
    const t = trafficCars().find(car => car.id === id);
    if (t) {
      // A bodied traffic car is judged by its live vehicle state (the traffic list only refreshes its pose at the traffic rate).
      const live = T.car(id);
      const body = live && live.tier !== 'minimal' && live.physicalMassKg !== undefined;
      return { x: body ? live.position[0] : t.position[0], z: body ? live.position[2] : t.position[2], yaw: body ? yawOf(live.quaternion) : t.yaw,
        model: t.modelId, speed: t.speed, physics: t.physics ?? (t.proxy ? 'proxy' : null), kind: t.role };
    }
    const p = parkedCars().find(car => car.id === id);
    return p && { x: p.position[0], z: p.position[2], yaw: p.yaw, model: p.modelId, speed: p.speed, physics: p.tier, kind: 'parked' };
  };
  window.__pt = {
    HALF, depth, corners, trafficCars, parkedCars, pose, yawOf,
    // Read a car's body state from the vehicle system (real body tier, position).
    bodyState(id) { const car = T.car(id); return car && { tier: car.tier, position: car.position, linear: car.linear }; },
    sampler: null,
    start(playerId, targetId) {
      const s = this.sampler = { playerId, targetId, max: -Infinity, min: Infinity, minCenter: Infinity, samples: 0, contact: false,
        playerSpeedAtContact: 0, firstContactSpeed: null, targetPhysics: new Set(), targetBody: new Set(), trace: [], life: [], series: [], stop: false };
      const frame = () => {
        if (s.stop) return;
        const p = T.car(playerId), q = pose(targetId);
        if (p && q) {
          const d = depth(corners(p.position[0], p.position[2], yawOf(p.quaternion), HALF[p.modelId] ?? HALF.aster_sedan),
            corners(q.x, q.z, q.yaw, HALF[q.model] ?? HALF.aster_sedan));
          const center = Math.hypot(p.position[0] - q.x, p.position[2] - q.z);
          s.samples++; s.max = Math.max(s.max, d); s.minCenter = Math.min(s.minCenter, center);
          s.targetPhysics.add(String(q.physics));
          // The target's real vehicle body, as the vehicle system reports it: tier and whether a physics body (and what mass) exists.
          const tb = T.car(targetId);
          if (tb) if (!s.frozen) s.targetBody.add(`${tb.tier}/${tb.physicalMassKg === undefined ? 'no-body' : Math.round(tb.physicalMassKg) + 'kg'}`);
          if (s.samples % 8 === 1) {
            const L = O.life.getState(), c = L.cars.find(c => c.id === targetId);
            s.life.push(c && { proxy: c.proxy, proxyBody: c.proxyBody, observer: L.observer?.map(Math.round), pos: c.position.map(Math.round), physics: c.physics, stationary: c.stationary, dist: +Math.hypot(c.position[0] - p.position[0], c.position[2] - p.position[2]).toFixed(1), proxies: L.proxies, cars: L.cars.length, running: L.running, diag: L.proxyDiag });
            if (s.life.length > 14) s.life.shift();
          }
          if (d > 0.6 && !s.deepAt) s.deepAt = { d: +d.toFixed(2), playerV: +p.speed.toFixed(1), body: tb && { tier: tb.tier, kg: tb.physicalMassKg, ambient: tb.ambient, speed: +tb.speed.toFixed(1) } };
          // Riding over (one car lifted well clear of the ground while their footprints overlap) and flipping count as failures too.
          if (d > 0) {
            s.lift = Math.max(s.lift ?? 0, p.position[1], tb?.position?.[1] ?? 0);
            const up = qq => 1 - 2 * (qq[0] ** 2 + qq[2] ** 2);
            s.upright = Math.min(s.upright ?? 1, up(p.quaternion), tb?.quaternion ? up(tb.quaternion) : 1);
          }
          if (d > -0.15 && !s.contact) { s.contact = true; s.firstContactSpeed = p.speed; }
          if (s.series.length < 4000 && center < 25) s.series.push([+d.toFixed(2), +p.speed.toFixed(1), +q.speed.toFixed(1)]);
          s.trace.push([+p.position[0].toFixed(2), +p.position[2].toFixed(2), +q.x.toFixed(2), +q.z.toFixed(2), +d.toFixed(2), +p.speed.toFixed(1), +q.speed.toFixed(1), tb ? tb.tier : null, performance.now() | 0]);
          if (s.trace.length > 40 && !s.deepFrom) s.trace.shift();
          if (d > 0.9 && !s.deepFrom) s.deepFrom = s.trace.length;
          if (s.deepFrom && s.trace.length - s.deepFrom > 25) s.frozen = true;
        }
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    },
    stopSampler() { const s = this.sampler; s.stop = true; return { ...s, series: undefined, targetPhysics: [...s.targetPhysics], targetBody: [...s.targetBody], tail: s.series.slice(-12), trace: s.trace }; },
  };
  return true;
};

async function boot(quality, physics, proxies) {
  page?.close().catch(() => {});
  page = await browser.newPage();
  page.setDefaultTimeout(150_000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  const url = new URL(`http://127.0.0.1:${port}/?test=1&world=${WORLD}&debug=1&seed=1704&quality=${quality.toLowerCase()}&physics=${physics}${proxies === 'off' ? '&trafficProxies=off' : ''}${crashTilt === 'off' ? '&crashTilt=off' : ''}`);
  await page.goto(url.href);
  const stage = async (name, wait) => wait.catch(async error => {
    await page.screenshot({ path: resolve(out, `boot-fail-${name}.png`) }).catch(() => {});
    throw new Error(`boot ${quality} stuck at ${name}: ${error.message}; page errors: ${JSON.stringify(report.errors.slice(-3))}`);
  });
  await stage('game-start', page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0, { polling: 100 }));
  await page.click('#capture');
  await stage('pointer-lock', page.waitForFunction(() => Boolean(document.pointerLockElement), { polling: 100 }));
  await page.evaluate(PAGE);
}

const state = () => page.evaluate(() => {
  const d = window.__opencity.getDriveState();
  return { car: d.car && { id: d.car.id, position: d.car.position, speed: d.car.speed, quaternion: d.car.quaternion, modelId: d.car.modelId },
    impacts: d.impacts };
});

// Seat the player in a fresh test car with the real F key.
async function seat(start) {
  const info = await page.evaluate(start => {
    const T = window.__opencityTest;
    const [x, , z] = T.plaza();
    const id = T.spawnCar(start ?? [x, 0.05, z - 8], { modelId: 'aster_sedan' });
    T.approachSeat(id, 'driver');
    return { id };
  }, start);
  await sleep(300);
  for (let attempt = 0; ; attempt++) {
    await page.keyboard.press('KeyF');
    try { await page.waitForFunction(id => window.__opencity.getDriveState().car?.id === id, { timeout: 10_000 }, info.id); break; }
    catch (error) {
      if (attempt >= 3) throw error;
      await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), info.id);
      await sleep(500);
    }
  }
  return info.id;
}

const held = new Set();
async function key(code, down) {
  if (held.has(code) === down) return;
  if (down) { held.add(code); await page.keyboard.down(code); } else { held.delete(code); await page.keyboard.up(code); }
}
const releaseAll = async () => { for (const code of [...held]) await key(code, false); };

// Targets of the requested class, nearest the plaza first. Straight lane edges only (a turn edge has no clear run-up).
function candidates(playerId, kind, model) {
  return page.evaluate(({ playerId, kind, model }) => {
    const pt = window.__pt, [px, , pz] = window.__opencityTest.plaza();
    let list;
    if (kind === 'parked') list = pt.parkedCars().filter(car => car.id !== playerId && !(car.id.startsWith('traffic-1000') && !model) && car.speed < 0.1 && (!model || car.modelId === model))
      .map(car => ({ id: car.id, x: car.position[0], z: car.position[2], yaw: car.yaw, model: car.modelId, physics: car.tier, kind: 'parked', speed: 0 }));
    else list = pt.trafficCars().filter(car => {
      if (!car.edge.startsWith('lane:') || (model && car.modelId !== model)) return false;
      if (kind === 'police') return car.role === 'police';
      if (car.role !== 'civilian') return false;
      if (kind === 'moving') return car.speed > 4;
      if (kind === 'stopped') return car.speed < 0.3;
      return true;
    }).map(car => ({ id: car.id, x: car.position[0], z: car.position[2], yaw: car.yaw, model: car.modelId, physics: car.physics ?? (car.proxy ? 'proxy' : null), kind: car.role,
      speed: car.speed, edge: car.edge }));
    return list.sort((a, b) => Math.hypot(a.x - px, a.z - pz) - Math.hypot(b.x - px, b.z - pz));
  }, { playerId, kind, model });
}

// Drive the player's car at the target with real key presses until the cars touch and settle (or the trial times out).
// The game pauses when the pointer lock is lost (a screenshot or a focus change can drop it): take it back before every run.
async function relock() {
  if (await page.evaluate(() => Boolean(document.pointerLockElement))) return;
  await page.click('#capture').catch(() => {});
  await page.waitForFunction(() => Boolean(document.pointerLockElement), { polling: 100, timeout: 5000 }).catch(() => {});
}

async function run(playerId, target, kmh, headOn, runUp, shot) {
  await relock();
  const limit = kmh / 3.6;
  // From rest the car needs the run-up to reach the speed (about 4 s and 35 m to 60 km/h), so it starts further away.
  const dist = runUp ?? (fromRest ? (limit > 12 ? 70 : 34) : limit > 12 ? 62 : 38);
  await page.evaluate(({ playerId, target, headOn, dist, limit, fromRest }) => {
    const T = window.__opencityTest, pt = window.__pt;
    const h = [Math.sin(target.yaw), Math.cos(target.yaw)];
    const sign = headOn ? 1 : -1;
    const x = target.x + sign * h[0] * dist, z = target.z + sign * h[1] * dist;
    const yaw = headOn ? target.yaw + Math.PI : target.yaw;
    T.placeCar(playerId, [x, target.y ?? 0.06, z], yaw);
    T.launchCar(playerId, fromRest ? 0 : limit * 0.95);
    pt.start(playerId, target.id);
  }, { playerId, target, headOn, dist, limit, fromRest });
  const began = Date.now();
  let contactAt = 0, result, stalled, shotTaken = !shot;
  for (;;) {
    const now = await page.evaluate(({ playerId, targetId }) => {
      const pt = window.__pt, p = window.__opencityTest.car(playerId), q = pt.pose(targetId);
      if (!p || !q) return null;
      const s = pt.sampler;
      return { p: p.position, yaw: pt.yawOf(p.quaternion), speed: p.speed, q, contact: s.contact, max: s.max, minCenter: s.minCenter };
    }, { playerId, targetId: target.id });
    if (!now || now.p[1] < -3) { result = 'lost'; break; } // off the edge of the map (the run-up left the city): next target
    const dx = now.q.x - now.p[0], dz = now.q.z - now.p[2];
    const error = Math.atan2(Math.sin(Math.atan2(dx, dz) - now.yaw), Math.cos(Math.atan2(dx, dz) - now.yaw));
    const centre = Math.hypot(dx, dz);
    await key('KeyA', centre > 3 && error > 0.05);
    await key('KeyD', centre > 3 && error < -0.05);
    await key('KeyW', now.speed < limit);
    await key('KeyS', now.speed > limit + 1.2);
    if (now.contact && !contactAt) contactAt = Date.now();
    // The chase camera a moment after the impact, while the cars are still in contact (the end-of-trial frame shows them settled).
    if (contactAt && !shotTaken && Date.now() - contactAt > 120) { shotTaken = true; await page.screenshot({ path: shot }).catch(() => {}); }
    if (contactAt && (Date.now() - contactAt > 2500 || centre > now.minCenter + 7)) { result = 'contact'; break; }
    // Something else (a third car, a kerb) has stopped the run before the target: try the next target instead of waiting it out.
    if (now.speed < 0.6 && !now.contact && Date.now() - began > 3500) stalled = (stalled ?? Date.now());
    else stalled = undefined;
    if (stalled && Date.now() - stalled > 1500) { result = 'timeout'; break; }
    if (Date.now() - began > (fromRest ? 22000 : 16000)) { result = now.contact ? 'contact' : 'timeout'; break; }
    await sleep(25);
  }
  await releaseAll();
  const sample = await page.evaluate(() => window.__pt.stopSampler());
  return { result, ...sample };
}

// A fixture target (the side trials' car, a Tolvan when none is out in traffic) stands 20 m along the yard's runway line (runway 'park':
// a run-up clear of every solid at bumper height, onto pavement, in either world), and the player's car comes in along that line. `turn` is
// the target's yaw off the line (pi / 2 for a flank). R7-8b: the old spot, the plaza centre + (6, 0) with the run-up from 20 m west or south,
// is open plaza in the legacy city; in the real one it is the spawn's pavement, with street trees in both run-ups (a 0.34 m trunk at
// (6.8, -14.3) and (-5.9, -0.9) from the yard) and ambient traffic across the south one.
// The fixture goes down through the 'vehicle-crash' scenario, as player-crash's do, so the whole run is a cleared yard: parked cars off it,
// its kerb held clear (the legacy line, z 18 from x 0, runs between the west kerb slots at x 4.55, whose cars the parking manager builds as
// the viewer nears them) and, where the line is not on level pavement (legacy: it starts across the west arterial), its road lanes closed
// to traffic until the next scenario. `start` is the run's start, where the player's test car is made (the old spot, the plaza + (0, -8),
// is (24, 16) in the legacy city, a metre from a fixture at (20, 18)).
const FIXTURE_RUN = 20;
async function placeFixture(model, turn) {
  return page.evaluate(async ({ model, turn, ahead }) => {
    const T = window.__opencityTest, [x, y, z] = T.plaza();
    const line = T.runway({ kind: 'park' });
    const { heading: [hx, hz], side, back } = line;
    const along = (a, r = side) => [hx * a + hz * r, hz * a - hx * r];
    const yaw = Math.atan2(hx, hz);
    const { cars: [id] } = await T.run('vehicle-crash', { cars: [{ modelId: model, at: along(back + ahead), yaw: yaw + turn }],
      watch: along(back - 4, side - 5), clear: [along(back - 3)], closeRoads: !line.level });
    const [sx, sz] = along(back);
    return { id, y: y + 0.06, start: [x + sx, y + 0.05, z + sz] };
  }, { model, turn, ahead: FIXTURE_RUN });
}

// A side impact (a T-bone): a car of `model` stands across the runway line and the player's car comes in at its flank from 20 m. Every side
// trial boots a fresh page: the yard is small, so the previous trial's wrecks and the player's damaged car would otherwise skew the next one.
async function sideTrial(spec) {
  const { tier, physics, kind, model, kmh } = spec;
  const label = `${physics}/${tier}/${kind}:${model}@${kmh}`;
  const { id, y, start } = await placeFixture(model, -Math.PI / 2);
  await sleep(1200);
  const before = await page.evaluate(id => window.__pt.pose(id), id);
  if (!before) return { label, ...spec, result: 'no-target' };
  const playerId = await ensureSeated(start);
  const r = await run(playerId, { id, x: before.x, z: before.z, y, yaw: before.yaw + Math.PI / 2 }, kmh, false, FIXTURE_RUN, impactShot(spec));
  return { label, ...spec, fixture: true, target: { id, model, physicsAtStart: before.physics }, ...r };
}

async function trial(spec) {
  if (spec.kind === 'side') return sideTrial(spec);
  const { tier, physics, kind, model, kmh } = spec;
  const label = `${physics}/${tier}/${kind}${model ? `:${model}` : ''}@${kmh}`;
  let list = [];
  for (let wait = 0; wait < 12 && !list.length; wait++) { list = await candidates(playerCar ?? null, kind, model); if (!list.length) await sleep(1500); }
  let fixture = false, start;
  if (!list.length && kind === 'police') {
    // No patrol is out: the scenario puts a police car on the plaza lane (it is held with a full body, as a pursuit unit would be).
    await page.evaluate(() => window.__opencityTest.run('carjack', { variant: 'police' }));
    playerCar = undefined;
    await sleep(800);
    list = await candidates(playerCar ?? null, 'police', model);
  }
  if (!list.length && model) {
    // No organic car of this model is out (a Tolvan is 6% of traffic): park one on the runway line as a fixture, as the side trials do.
    const { id: spawned, y, start: from } = await placeFixture(model, 0);
    start = from;
    await sleep(600);
    list = (await page.evaluate(id => { const p = window.__pt.pose(id); return p && [{ id, x: p.x, z: p.z, yaw: p.yaw, model: p.model, physics: p.physics, kind: 'parked' }]; }, spawned)) ?? [];
    for (const item of list) item.y = y;
    fixture = true;
  }
  if (!list.length) return { label, ...spec, result: 'no-target' };
  const headOn = (kind === 'moving' || kind === 'police') && !fixture;
  let last;
  for (const target of list.slice(0, 6)) {
    const playerId = await ensureSeated(start);
    const before = await page.evaluate(id => window.__pt.pose(id), target.id);
    if (!before) continue;
    const r = await run(playerId, { ...target, ...before, yaw: before.yaw }, kmh, headOn, fixture ? FIXTURE_RUN : undefined, impactShot(spec));
    last = { label, ...spec, fixture, target: { id: target.id, model: target.model, physicsAtStart: target.physics, edge: target.edge }, ...r };
    if (r.result === 'contact') break;
  }
  return last ?? { label, ...spec, result: 'no-target' };
}

const impactShot = ({ tier, physics, kind, model, kmh, index }) =>
  resolve(out, `impact-${physics}-${tier}-${kind}${model ? `-${model}` : ''}-${kmh}-${index}${fromRest ? '-rest' : ''}${crashTilt === 'off' ? '-tiltoff' : ''}.png`);

let playerCar;
async function ensureSeated(start) {
  const cur = await state();
  if (cur.car?.id && cur.car.id === playerCar) return playerCar;
  if (cur.car?.id) await page.keyboard.press('KeyF');
  playerCar = await seat(start);
  return playerCar;
}

async function main() {
  await mkdir(out, { recursive: true });
  unlock = await acquireBuildLock(root);
  server = await createServer({ root, logLevel: 'warn', server: { host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null } });
  await server.listen();
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 180_000,
    args: chromeArgs(),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 } });
  try {
    for (const proxies of proxiesList) for (const physics of physicsList) for (const tier of tiers) {
      await boot(tier, physics, proxies);
      playerCar = undefined;
      await sleep(6000);
      for (const kind of targets) for (const kmh of speeds) for (const sideModel of kind === 'side' ? sideModels : [undefined]) for (let index = 0; index < trials; index++) {
        let r;
        // A trial that never touched the target, or touched it only at a crawl (something else stopped the run-up), proves nothing: try again.
        for (let attempt = 0; attempt < attempts; attempt++) {
          if (kind === 'side' || kind === 'tolvan') { await boot(tier, physics, proxies); playerCar = undefined; await sleep(5000); } // fixtures and wrecks of a previous trial must not be on the plaza
          const model = kind === 'tolvan' ? 'tolvan_box' : sideModel;
          const trialKind = kind === 'tolvan' ? 'moving' : kind;
          r = await trial({ tier, physics, kind: trialKind, model, kmh, index }).catch(error => ({ result: `error: ${error.message}`, label: `${physics}/${tier}/${kind}@${kmh}` }));
          await releaseAll().catch(() => {});
          if (r.result === 'contact' && (r.firstContactSpeed ?? 0) < 0.6 * kmh / 3.6) r.result = 'weak-contact';
          r.attempt = attempt;
          if (r.result === 'contact') break;
        }
        r.label = `proxies-${proxies}/${r.label ?? `${physics}/${tier}/${kind}@${kmh}`}`;
        report.trials.push(r);
        const verdict = r.result === 'contact' ? (r.max > MAX_DEPTH ? 'PASS-THROUGH' : r.lift > 0.55 ? 'ROSE-OVER' : r.upright < 0.2 ? 'FLIPPED' : r.max > SOLID_DEPTH ? 'crushed' : 'solid') : r.result;
        console.log(`${verdict.padEnd(13)} ${r.label} #${index} target=${r.target?.id}/${r.target?.model} body=${(r.targetPhysics ?? []).join(',')}`
          + ` bodyState=${(r.targetBody ?? []).join('|')} depth=${r.max?.toFixed?.(2)} minCentre=${r.minCenter?.toFixed?.(1)} v@contact=${r.firstContactSpeed?.toFixed?.(1)}`);
        await page.screenshot({ path: resolve(out, `${proxies}-${physics}-${tier}-${kind}-${kmh}-${index}.png`) }).catch(() => {});
      }
    }
    for (const mode of proxiesList) {
      const judged = report.trials.filter(item => item.label.startsWith(`proxies-${mode}/`));
      const through = judged.filter(item => (item.result === 'contact' || item.result === 'weak-contact') && (item.max > MAX_DEPTH || item.lift > 0.55 || item.upright < 0.2));
      const inconclusive = judged.filter(item => item.result !== 'contact');
      console.log(`SUMMARY proxies-${mode}: ${judged.length} trials, ${judged.length - through.length - inconclusive.length} solid, `
        + `${through.length} PASS-THROUGH, ${inconclusive.length} inconclusive (${inconclusive.map(item => item.result).join(',')})`);
      for (const item of through) console.log(`   pass-through: ${item.label} target ${item.target?.id}/${item.target?.model} body=${item.targetPhysics} depth ${item.max.toFixed(2)} bodyState=${(item.targetBody ?? []).join('|')} deepAt=${JSON.stringify(item.deepAt)}`);
      if (mode === 'on' && !probe) {
        assert.equal(through.length, 0, `${through.length} trials drove through a car`);
        assert.ok(inconclusive.length <= Math.ceil(judged.length * 0.3), `${inconclusive.length} of ${judged.length} trials never made contact`);
      }
    }
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.failure = error.stack;
    console.log(`FAIL ${error.message}`);
    process.exitCode = 1;
  } finally {
    await releaseAll().catch(() => {});
    await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 1)).catch(() => {});
    await browser?.close();
    await server?.close();
    unlock?.();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
