import { slotPort } from './lib/slot-port.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD, gameCity } from './lib/world.mjs';
import { freshPage } from './smoke-page.mjs';
import { buildingBoxes, colliderBoxes, segmentHitsBox } from './lib/spots.mjs';
import { insideAny, surfaceAt } from '../src/game/city/anchors.js';
import { shopCollisionLayout } from '../src/game/economy/locations.js';
import { PARKED_SLOT_POOL, districtParking, parkedCars } from '../src/game/vehicles/parking.js';
import { SIGNAL_POLE, signalPoles, streetProps } from '../src/game/props/layout.js';

const release = await acquireBuildLock(process.cwd());
// The parked crash needs 30 m of open ground from the rammer to the parked car. The legacy fixture yard's (0, 4) is now inside
// the R7-6 plaza shop row, so both cars go on the nearest open run from the yard's (0, -26) (unchanged where it is open, as in the
// real world), written as yard offsets for 'vehicle-crash'.
const city = await gameCity();
const yard = city.anchors['fixture-yard'].position;
const solids = [...colliderBoxes(city), ...(city.real && !city.economy ? [] : shopCollisionLayout(city).flatMap(shop => shop.boxes))];
// The car scenarios load with ?parking=off: the street parking (T2) lines every kerb, and these runs (written for an empty street)
// crossed its rows and rammed a parked car instead of their target. The legacy kerb cars stay with parking=off, so they are solids.
const VEHICLE_QUERY = '&ambient=off&parking=off';
const yawQuaternion = yaw => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
// Every kerb slot a car can stand in: the starting kerb cars are the pool's first ten, and the city refills the other pool slots
// while the smoke runs (aster-15 and up stood in the wall run and the parked run on the 5090).
const fixed = [...parkedCars(city, PARKED_SLOT_POOL), ...districtParking(city, PARKED_SLOT_POOL + 1)];
// The solid metal posts the physics adds (physics.js: bollards and signal poles) stand outside the tile colliders: a legacy wall run
// that passed 1.3 m from signal-165 clipped it at 17.5 m/s and never reached the wall.
const posts = [...streetProps(city).bollards, ...signalPoles(city).map(({ x, z }) => ({ center: [x, city.grid.curb + SIGNAL_POLE.collider[1] / 2, z], size: SIGNAL_POLE.collider }))];
const obstacles = [...solids, ...posts, ...fixed.map(car => ({ center: car.position, size: [1.9, 1.5, 4.6], orientation: yawQuaternion(car.yaw ?? 0) }))];
/**
 * The start nearest `from` with `ahead` metres of carriageway in front (and `behind` behind), `clearance` either side of the centre
 * line on road too, and no solid or kerb slot in the way. Road only: a run over the pavement met walking pedestrians and its kerb
 * (concrete) stopped or threw the car before it reached the parked target. Returns yard offsets and the heading.
 */
function roadRun(from, ahead, { behind = 3, radius = 40, clearance = 1.6 } = {}) {
  const reach = radius + ahead + behind + 8;
  const near = obstacles.filter(box => Math.abs(box.center[0] - from[0]) < reach + Math.max(box.size[0], box.size[2]) &&
    Math.abs(box.center[2] - from[2]) < reach + Math.max(box.size[0], box.size[2]));
  const offsets = [];
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) if (Math.hypot(dx, dz) <= radius) offsets.push([dx, dz]);
  offsets.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
  const open = (x, z, yaw) => {
    const [sx, sz] = [Math.sin(yaw), Math.cos(yaw)];
    for (let d = -behind; d <= ahead; d += 0.5) {
      const px = x + sx * d, pz = z + sz * d;
      if ([-clearance, 0, clearance].some(side => surfaceAt(city, px + sz * side, pz - sx * side) !== 'road')) return false;
      if (insideAny(near, px, 0.3, pz, 1.4, clearance)) return false;
    }
    return true;
  };
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    for (const [dx, dz] of offsets) if (open(from[0] + dx, from[2] + dz, yaw)) return { dx: from[0] + dx - yard[0], dz: from[2] + dz - yard[2], yaw };
  }
  throw new Error(`no ${ahead} m road run within ${radius} m of ${from}`);
}
/** `metres` along the run's heading from its start, as yard offsets. */
const along = (run, metres) => [run.dx + Math.sin(run.yaw) * metres, run.dz + Math.cos(run.yaw) * metres];
const crashRun = roadRun([yard[0], 0, yard[2] - 26], 36);
// The drive holds W for 4.6 s and then turns with the handbrake: 48 m of open road ahead (the legacy (0, -26) now runs into the
// R7-6 shop row after 27 m).
const driveRun = roadRun([yard[0], 0, yard[2] - 26], 48);
// The wall crash needs a building at least 45 m straight ahead, with nothing else on the way: first gear now runs to 14 m/s
// (5000 rpm), which takes about 30 m, so a 30 m run (legacy, 5090) hit the wall still in first and failed the gear-shift check.
// The first 36 m stay on one surface too (a kerb is the edge of a tile's concrete slab box): the legacy run that went from road to
// pavement at 9.5 m and back at 33 m met concrete twice on the way (contact_concrete_hard; 6.1 to 0.7 m/s, then 8.1 to 2.1 m/s,
// 5090) and never got out of first (14 m/s, 5000 rpm). The run is the start nearest the yard's (0, -26) straight out from the middle of a
// building's face (head on, so the car meets the wall square): searched face by face, as a point-by-point search for a building
// ahead of every start took minutes on the legacy fixture.
const WALL_RUN = 45, SHIFT_RUN = 36;
function wallRun() {
  const from = [yard[0], yard[2] - 26];
  const sites = buildingBoxes(city, []);
  const blockers = [...obstacles, ...sites].filter(box => box.center[1] - box.size[1] / 2 < 1.4 && box.center[1] + box.size[1] / 2 > 0.3);
  const buildings = [...solids, ...sites].filter(box => !box.orientation && box.size[0] > 4 && box.size[2] > 4 && box.size[1] > 4 &&
    box.center[1] - box.size[1] / 2 < 0.5 && Math.hypot(box.center[0] - from[0], box.center[2] - from[1]) < 140);
  let best = null;
  for (const box of buildings) {
    for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const face = [box.center[0] + nx * box.size[0] / 2, box.center[2] + nz * box.size[2] / 2];
      for (let run = WALL_RUN; run <= WALL_RUN + 12; run += 2) {
        const x = face[0] + nx * run, z = face[1] + nz * run, away = Math.hypot(x - from[0], z - from[1]);
        if (away > 60 || best && away >= best.away) continue;
        const first = surfaceAt(city, x, z);
        if (!['slab', 'road'].includes(first) || insideAny(obstacles, x, 0.3, z, 1.4, 1.6)) continue;
        let open = true;
        for (let d = 0.5; d < run - 1 && open; d += 0.5) {
          const surface = surfaceAt(city, x - nx * d, z - nz * d);
          open = d < SHIFT_RUN ? surface === first : ['slab', 'road'].includes(surface);
        }
        // the car's half width and a little: nothing but the target stands within 1.4 m of the line (1 m short of the face)
        const end = [face[0] + nx, face[1] + nz];
        if (open) open = !blockers.some(other => other !== box && segmentHitsBox([x, z], end, other, 1.4));
        if (open) best = { away, x, z, yaw: Math.atan2(-nx, -nz), face: run, box };
      }
    }
  }
  if (!best) throw new Error(`no building face near the fixture yard with ${WALL_RUN} m of open ground straight out from it, its first ${SHIFT_RUN} m on one surface`);
  const { box } = best;
  return { dx: best.x - yard[0], dz: best.z - yard[2], yaw: best.yaw, face: best.face,
    building: { x: box.center[0], z: box.center[2], width: box.size[0], depth: box.size[2], height: box.size[1] } };
}
const wall = wallRun();
const out = process.env.OPENCITY_B2_OUT ?? 'test-results/b2-audio' + (WORLD === 'legacy' ? '' : '-' + WORLD);
let server, browser, page, graphSession, audioContext;
const audioNodes = new Map();
const report = { errors: [], failures: {}, traces: {}, tiers: {} };
const read = () => page.evaluate(() => window.__opencity.combat.audioStats());
const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 25000 }, ...args);
async function readGraph() {
  const nodes = {};
  for (const { contextId, nodeType } of audioNodes.values()) {
    if (contextId === audioContext?.contextId) nodes[nodeType] = (nodes[nodeType] ?? 0) + 1;
  }
  if (!audioContext) return { nodes };
  try {
    const { realtimeData } = await graphSession.send('WebAudio.getRealtimeData', { contextId: audioContext.contextId });
    return { context: audioContext, nodes, realtimeData };
  } catch {
    return { context: audioContext, nodes };
  }
}
const scenario = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
// In the driver's seat: since B1 the entry is an animated walk-in, and the drive state names the car from its first step. Keys
// pressed before the latch (the 'vehicle:seated' event) drive nothing, so the drive's 4.6 s of throttle all fell inside the clip.
async function enter(car) {
  await page.evaluate(() => {
    window.__b2Seated = null;
    window.__opencity.on('vehicle:seated', ({ vehicleId }) => { window.__b2Seated = vehicleId; });
  });
  await scenario('approachSeat', car, 'driver');
  await wait(() => !document.getElementById('vehicle-prompt').hidden &&
    document.getElementById('vehicle-prompt').dataset.action === 'enter');
  await page.keyboard.press('f');
  await wait(id => window.__opencity.getDriveState().car?.id === id && window.__b2Seated === id, car);
}
/**
 * Holds W into `target` (a car id or a surface). With `steerTo` ([x, z], world) the driver keeps the nose on that point with A and
 * D, as a player does: the legacy wall run crosses 24 m of pavement at a slant, and its kerb and a walking pedestrian (a 3.3 m/s
 * hit at 9 m, 5090) turned the car 12 degrees off a held-straight line, past the wall and off the map's edge.
 */
async function ram(car, target, { steerTo = null } = {}) {
  await page.evaluate(({ car, target }) => {
    window.__b2Impact = null;
    window.__b2Hits = [];
    window.__opencity.on('vehicle:impact', hit => {
      const other = hit.other?.userData;
      if (hit.id === car) window.__b2Hits.push({ other: other?.vehicleId ?? other?.surface ?? null, speed: hit.speed,
        at: window.__opencity.getDriveState().car?.position?.map(v => +v.toFixed(1)) });
      if (hit.id === car && (other?.vehicleId ?? other?.surface) === target) window.__b2Impact = hit.speed;
    });
  }, { car, target });
  await page.keyboard.down('w');
  let steering = Boolean(steerTo), held = null;
  const steer = (async () => {
    while (steering) {
      const pose = await page.evaluate(() => {
        const car = window.__opencity.getDriveState().car;
        return car && { position: car.position, quaternion: car.quaternion };
      }).catch(() => null);
      let key = null;
      if (pose) {
        const [x, , z] = pose.position, [qx, qy, qz, qw] = pose.quaternion;
        const yaw = Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qy * qy + qx * qx));
        const error = Math.atan2(steerTo[0] - x, steerTo[1] - z) - yaw, wrapped = Math.atan2(Math.sin(error), Math.cos(error));
        // A turns left: the heading turns anticlockwise seen from above (yaw up, yaw = atan2(x, z))
        key = wrapped > 0.03 ? 'a' : wrapped < -0.03 ? 'd' : null;
      }
      if (key !== held) {
        if (held) await page.keyboard.up(held);
        if (key) await page.keyboard.down(key);
        held = key;
      }
      await delay(60);
    }
    if (held) await page.keyboard.up(held);
  })();
  try {
    await wait(() => window.__b2Impact > 1.4).catch(async error => {
      const hits = await page.evaluate(() => window.__b2Hits.slice(0, 12));
      const at = await page.evaluate(() => window.__opencity.getDriveState().car?.position);
      // what stood in the way: the other cars near the run (id, position, how the game holds them) and the live pedestrians
      const near = await page.evaluate(([x, , z]) => {
        const state = window.__opencity.getState();
        const flat = position => Math.hypot(position[0] - x, position[2] - z);
        return {
          cars: state.vehicles.cars.filter(car => flat(car.position) < 40).map(car => {
            const read = window.__opencityTest.car(car.id);
            return { id: car.id, at: car.position.map(v => +v.toFixed(1)), model: car.modelId, ambient: read?.ambient, driver: read?.driver };
          }),
          people: state.combat.pedestrians.actors.filter(actor => !actor.expired && flat(actor.position) < 40)
            .map(actor => ({ id: actor.id, at: actor.position.map(v => +v.toFixed(1)), mode: actor.mode })),
        };
      }, at ?? [0, 0, 0]);
      throw new Error(`${error.message}: never hit ${target} above 1.4 m/s; hits ${JSON.stringify(hits)}; car at ${JSON.stringify(at)}; `
        + `near ${JSON.stringify(near)}`, { cause: error });
    });
  } finally {
    steering = false;
    await steer;
    await page.keyboard.up('w');
  }
  await delay(250);
}

async function check(name, run) {
  try {
    await run();
    console.log('PASS ' + name);
  } catch (error) {
    report.failures[name] = error.stack;
    console.error(name + ' ' + error.message);
  }
}
async function capture(name, run, expected) {
  const beginning = (await read()).events.at(-1)?.time ?? 0;
  const samples = [], fired = new Map();
  let running = true, seen = beginning;
  const track = (async () => {
    while (running) {
      // every event since the last sample (the mixer keeps 100): a busy street fires more than 16 between two samples
      const { events, ...sample } = await page.evaluate(seen => {
        const { rms, active, buses, voiceCap, events, audioTime, loopState } = window.__opencity.combat.audioStats();
        const car = window.__opencity.getDriveState().car;
        return { t: performance.now(), audioTime, rms, active, buses, voiceCap, loopState, events: events.filter(event => event.time >= seen),
          rpm: car?.rpm, gear: car?.gear, speed: car?.speed };
      }, seen);
      samples.push(sample);
      for (const event of events) if (event.time > beginning) fired.set(JSON.stringify(event), event);
      if (events.length) seen = Math.max(seen, events.at(-1).time);
      await delay(55);
    }
  })();
  try { await run(); }
  finally {
    running = false;
    await track;
    const graph = await read();
    const voices = [...fired.values()];
    report.traces[name] = { samples, graph, voices, webAudio: await readGraph() };
    await page.screenshot({ path: out + '/' + name + '.png' });
  }
  const { graph, voices } = report.traces[name];
  assert.equal(graph.loadErrors, 0);
  assert.ok(samples.every(value => value.active <= value.voiceCap), name + ' voice cap');
  for (const key of expected) assert.ok(voices.some(voice => voice.key.startsWith(key) && voice.gain > .01), name + ' missing ' + key);
  assert.ok(samples.some(value => value.rms > .001), name + ' audible output');
}
try {
  await mkdir(out, { recursive: true });
  const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  server = await preview({ preview: { host: '127.0.0.1', port: slotPort(5525), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, ignoreDefaultArgs: ['--mute-audio'],
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 800 } });
  const session = await browser.target().createCDPSession();
  report.gpu = (await session.send('SystemInfo.getInfo')).gpu;
  // Every load gets a page of its own (and its own WebAudio session); a second load in one tab keeps the first alive
  // (docs/GPU_FARM.md, the C16 pattern). The page stays in the same browser context, so localStorage carries over.
  const watch = async tab => {
    audioContext = undefined;
    audioNodes.clear();
    graphSession = await tab.target().createCDPSession();
    graphSession.on('WebAudio.contextCreated', ({ context }) => { audioContext = context; });
    graphSession.on('WebAudio.contextChanged', ({ context }) => { audioContext = context; });
    graphSession.on('WebAudio.audioNodeCreated', ({ node }) => audioNodes.set(node.nodeId, node));
    graphSession.on('WebAudio.audioNodeWillBeDestroyed', ({ nodeId }) => audioNodes.delete(nodeId));
    await graphSession.send('WebAudio.enable');
    tab.on('pageerror', error => report.errors.push(error.message));
  };
  const open = async (query = '', checkSettings = false) => {
    page = await freshPage(browser, page, { setup: watch });
    const loading = Date.now();
    await page.goto(new URL('?test=1&debug=1&seed=1704&world=' + WORLD + query, server.resolvedUrls.local[0]).href);
    // Building the city is the page load, not an in-game wait: the real world's generation is CPU-bound and on a capped farm job it
    // can take longer than the 25 s the in-game waits get, so the load gets the same budget the other smokes give it (and is reported).
    await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0 && !document.querySelector('#capture').disabled, { timeout: 120_000 })
      .catch(async error => {
        const state = await page.evaluate(() => ({ frames: window.__opencity?.getFrameCount?.(), capture: document.querySelector('#capture')?.textContent?.trim() }));
        throw new Error(`${error.message}: page never became playable ${JSON.stringify(state)}`, { cause: error });
      });
    (report.loadSeconds ??= []).push(Number(((Date.now() - loading) / 1000).toFixed(2)));
    assert.equal((await read()).unlocked, false);
    await page.click('#capture');
    await wait(() => Boolean(document.pointerLockElement)).catch(error => { throw new Error(`${error.message}: no pointer lock`, { cause: error }); });
    await wait(() => window.__opencity.combat.audioStats().ready).catch(async error => {
      const { unlocked, ready, loadErrors, decoded } = await read();
      throw new Error(`${error.message}: audio not ready ${JSON.stringify({ unlocked, ready, loadErrors, decoded })}`, { cause: error });
    });
    if (checkSettings) {
      // The sound panel lives on the pause menu's Settings page (navigation/menu.js), no longer on the entry card.
      await page.keyboard.press('Escape');
      await page.waitForSelector('.pause-menu[open]');
      await page.click('.pause-menu [data-tab="settings"]');
      await page.click('.pause-menu .sound-settings summary');
      await page.focus('.pause-menu .sound-settings input[type=range]');
      await page.keyboard.press('ArrowLeft');
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('opencity.sound')));
      assert.equal(saved.levels.master, .69);
      await page.keyboard.press('ArrowRight');
      await page.screenshot({ path: out + '/settings.png' });
      await page.click('.pause-menu .sound-settings summary');
      await page.click('.pause-menu [data-tab="resume"]');
      await wait(() => Boolean(document.pointerLockElement) && !document.querySelector('.pause-menu[open]'));
    }
  };
  await open('&ambient=off', true);
  for (const [tier, cap] of Object.entries({ HIGH: 48, MEDIUM: 32, LOW: 16, MINIMAL: 8 })) {
    for (let i = 0; i < 4; i++) {
      if (await page.$eval('#quality', value => value.textContent) === tier) break;
      await page.keyboard.press('q');
      await delay(130);
    }
    const before = await read();
    await delay(800);
    const after = await read();
    report.tiers[tier] = { before, after, idleMixMs: after.mixMs - before.mixMs,
      idleUpdates: after.mixUpdates - before.mixUpdates, webAudio: await readGraph() };
    await page.screenshot({ path: out + '/idle-' + tier.toLowerCase() + '.png' });
    assert.equal(after.voiceCap, cap);
    assert.equal(after.active, 0);
    assert.equal(after.rays - before.rays, 0);
  }
  await check('footsteps', async () => {
    await capture('footsteps', async () => {
      await page.keyboard.down('w');
      await delay(800);
      await page.keyboard.up('w');
      await page.keyboard.down('a');
      await delay(1700);
      await page.keyboard.up('a');
      await delay(200);
    }, ['footstep_concrete', 'footstep']);
    await page.keyboard.press('m');
    assert.equal((await read()).muted, true);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('opencity.sound')).muted), true);
    await page.keyboard.press('m');
    assert.equal((await read()).muted, false);
  });
  await check('drive', async () => {
    await open(VEHICLE_QUERY);
    await capture('drive', async () => {
      const { cars: [car] } = await scenario('run', 'vehicle-crash', {
        cars: [{ modelId: 'mote_hatch', at: [driveRun.dx, driveRun.dz], yaw: driveRun.yaw }],
      });
      await enter(car);
      await delay(350);
      await page.keyboard.press('h');
      await page.keyboard.down('w');
      await delay(4600);
      await page.keyboard.down('Space');
      await page.keyboard.down('a');
      await delay(800);
      await page.keyboard.up('a');
      await page.keyboard.up('Space');
      await page.keyboard.up('w');
    }, ['door_hinge_creak', 'engine', 'honk', 'skid']);
  });
  await check('parked-crash', async () => {
    await open(VEHICLE_QUERY);
    await capture('parked-crash', async () => {
      const { cars: [target, car] } = await scenario('run', 'vehicle-crash', { cars: [
        { modelId: 'vireo_coupe', at: along(crashRun, 30), yaw: crashRun.yaw + Math.PI / 2 },
        { modelId: 'mote_hatch', at: along(crashRun, 2), yaw: crashRun.yaw },
      ] });
      await enter(car);
      await ram(car, target);
    }, ['contact_metal_']);
  });
  await check('wall-crash', async () => {
    await open(VEHICLE_QUERY);
    report.wallRun = wall;
    await capture('wall-crash', async () => {
      const { cars: [car] } = await scenario('run', 'vehicle-crash', {
        cars: [{ modelId: 'mote_hatch', at: [wall.dx, wall.dz], yaw: wall.yaw }],
      });
      await enter(car);
      await ram(car, 'concrete', { steerTo: [wall.building.x, wall.building.z] });
      // what the car met on the way (surface or car, speed, where): a run that never shifts names its kerbs and bumps
      report.wallRun.hits = await page.evaluate(() => window.__b2Hits);
    }, ['contact_concrete_']);
    assert.ok(report.traces['wall-crash'].samples.some(sample => sample.gear >= 2), 'gear shift');
    assert.ok(report.traces['wall-crash'].samples.some(sample => sample.rpm >= 3500), 'engine rev');
  });
  // The siren ('pursuit') sounds once a dispatched unit is within 70 m (sound/city.js). The unit drives through the signals (the
  // 44.5 s cycle; wanted units are not reckless), so a fixed 62 s allowed one red and the drive: real (5090) heard no siren in it.
  // As the opencity smoke's arrival check: a unit must be dispatched, may stand still for at most one cycle (and 8 s) and must be in
  // earshot within two cycles of driving and queueing.
  const SIGNAL_CYCLE = 44.5;
  async function siren() {
    const started = Date.now();
    let last = new Map(), movedAt = Date.now();
    const why = () => page.evaluate(() => {
      const round = value => JSON.parse(JSON.stringify(value ?? null, (key, item) => typeof item === 'number' ? +item.toFixed(1) : item));
      const ids = (window.__b2Police['police:dispatched'] ?? []).map(unit => unit.id);
      const cars = window.__opencity.life.getState().cars;
      return round({ events: window.__b2Police, wanted: window.__b2Wanted, player: window.__opencity.player.getPose().position,
        units: cars.filter(car => ids.includes(car.id)).map(({ id, edge, s, position, speed, stationary }) => ({ id, edge, s, position, speed, stationary })) });
    });
    for (;;) {
      const { heard, units } = await page.evaluate(() => {
        const ids = (window.__b2Police['police:dispatched'] ?? []).map(unit => unit.id);
        return { heard: window.__opencity.combat.audioStats().events.some(event => event.key === 'pursuit'),
          units: window.__opencity.life.getState().cars.filter(car => ids.includes(car.id)).map(car => [car.id, car.position]) };
      });
      if (heard) return;
      for (const [id, position] of units) {
        const before = last.get(id);
        if (!before || Math.hypot(position[0] - before[0], position[2] - before[2]) > 0.5) { last.set(id, position); movedAt = Date.now(); }
      }
      const elapsed = Date.now() - started;
      const fail = !units.length && !last.size && elapsed > 25_000 ? 'no police unit was dispatched'
        : Date.now() - movedAt > (SIGNAL_CYCLE + 8) * 1000 ? 'every dispatched unit stood still for over a signal cycle'
          : elapsed > (2 * SIGNAL_CYCLE + 30) * 1000 ? 'the units kept driving but no siren came within 70 m' : null;
      if (fail) throw new Error(`${fail}: ${JSON.stringify(await why()).slice(0, 8000)}`);
      await delay(500);
    }
  }
  await check('police', async () => {
    await open('&quality=high');
    // The S1 gunshot bank decodes after the unlock, apart from the sample bank 'ready' covers: a shot fired before it is
    // silent (mixer.gunshot returns false), which the police check did right after the load.
    await wait(() => window.__opencity.combat.audioStats().gunshots.ready);
    await wait(() => window.__opencity.combat.getState().pedestrians.actors.length >= 4);
    await page.evaluate(() => {
      window.__b2Wanted = [];
      window.__b2Shots = 0;
      window.__opencity.on('wanted:state', change => window.__b2Wanted.push(change.state));
      window.__opencity.on('combat:shot', () => { window.__b2Shots++; });
      window.__b2Police = {};
      for (const event of ['wanted:reported', 'police:dispatched', 'police:arrived']) {
        window.__opencity.on(event, detail => { (window.__b2Police[event] ??= []).push(detail); });
      }
    });
    await capture('police', async () => {
      await page.keyboard.press('1');
      await page.evaluate(() => {
        const [x, , z] = window.__opencity.player.getPose().position;
        window.__opencity.combat.aimAt([x, 2.1, z - 15]);
      });
      await page.mouse.down({ button: 'right' });
      // The gun has to be up: a press during the draw is kept for only a second (combat tick).
      await wait(() => !document.getElementById('crosshair').hidden && (window.__opencity.combat.getState().weaponPose?.ready ?? true));
      await page.mouse.click(640, 400);
      // Aim stays up until the shot leaves: the press is latched for the next combat frame, and releasing the right button
      // clears it (input.js). Released straight after the click, a frame slower than the two CDP events (real world, 5090)
      // dropped the shot (15 / 30 left in the magazine) and the wanted level came from brandishing instead.
      await wait(() => window.__b2Shots > 0);
      await page.mouse.up({ button: 'right' });
      await siren();
      await delay(2500);
    }, ['shot', 'pursuit']);
    report.traces.police.wanted = await page.evaluate(() => window.__b2Wanted);
    assert.ok(report.traces.police.wanted.includes('pursuit'));
  });
  assert.deepEqual(report.errors, []);
  if (Object.keys(report.failures).length) throw new Error('Some sound scenarios failed');
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
  console.error(error);
} finally {
  await browser?.close();
  if (server) {
    server.httpServer.closeAllConnections();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
  release();
}
