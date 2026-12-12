// C16 city animals smoke: pigeons, gulls, walked dogs and perched cats in the real game, played with real keys.
//   --player  on every tier: pigeons forage on the plaza; a sprint (Shift+W) at them scatters the flock before the player
//             is on top of it, and they land again; a pistol shot (1, right mouse to aim, left click) flushes the other
//             flock and a dog near by reacts; a dog walked on a leash by a pedestrian, and a cat on an Alderbank garden
//             wall that bolts when the player runs up. Fixed-camera screenshots (docs/evidence/c16 when --evidence),
//             programs checked after the first bird draw (no link while birds flush and fly).
//   --bench   uncapped Chrome: frame times per tier with animals off (?animals=off) and on, one machine, one browser:
//             a fixed view over the plaza with the flocks on the ground, and a walk with real keys.
// OPENCITY_SMOKE_GPU=1 node scripts/c16-animals-smoke.mjs [--player|--bench] [--dist=dist] [--out=test-results/c16/<mode>]
//   --tiers=minimal,low,medium,high  --seconds=10  --evidence (also copy the fixed-camera shots to docs/evidence/c16)
//   --profile (bench): a CPU profile of each fixed view, top self-time functions printed (build with --minify false)
// The run holds the shared .build-lock (one browser run at a time; OPENCITY_LOCK_ROOT shares it across worktrees).
import assert from 'node:assert/strict';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { freshPage } from './smoke-page.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { WORLD } from './lib/world.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const mode = ['bench', 'player'].find(name => process.argv.includes('--' + name)) ?? 'player';
const dist = resolve(root, arg('dist', 'dist'));
const out = resolve(root, arg('out', `test-results/c16/${mode}`));
const evidence = process.argv.includes('--evidence') ? resolve(root, 'docs/evidence/c16') : null;
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const tiers = arg('tiers', 'minimal,low,medium,high').split(',');
const profiling = process.argv.includes('--profile');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const report = { mode, renderer: hardware ? 'hardware' : 'swiftshader', checks: {}, errors: [], failures: [], rows: [], shots: [] };
let server, browser, page, unlock = () => {};
const HOLD = { start: 0, tiers: 12 * 60_000, hard: 14.5 * 60_000 };
const inBudget = tier => {
  if (Date.now() - HOLD.start < HOLD.tiers) return true;
  report.failures.push({ name: `${tier} not run`, error: 'lock hold budget spent; rerun with --tiers' });
  return false;
};

// The downtown plaza (seed 1704) is the block round (24, 24); its pigeon flocks forage north and south of the centre.
// SMOKE-FIX: the plaza-centre anchor (legacy: the plaza block centre, as before; real: the paving in front of the Wren plaza row,
// where the real world's plaza flocks are). It was the fixture yard, which in the real world is the spawn, 230 m from any plaza.
let PLAZA = [24, 0.16, 24];
const GROUND = 0.16;

const wait = (fn, timeout = 40_000, ...args) => page.waitForFunction(fn, { polling: 80, timeout }, ...args)
  .catch(error => { throw new Error(`${error.message} waiting for ${String(fn).slice(0, 110)}`); });
const T = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
const A = (name, ...args) => page.evaluate((name, args) => window.__opencityTest.animals[name](...args), name, args);
const birds = () => A('birds');
const pets = () => page.evaluate(() => window.__opencity.animals());
const programs = () => page.evaluate(() => window.__opencity.getState().memory.programs);
const frames = async count => {
  const start = await page.evaluate(() => window.__opencity.getFrameCount());
  await wait((start, count) => window.__opencity.getFrameCount() >= start + count, 40_000, start, count);
};
const shot = async (name, { fixed = false } = {}) => {
  const path = resolve(out, name + '.png');
  await page.screenshot({ path });
  report.shots.push(path);
  if (fixed && evidence) await copyFile(path, resolve(evidence, name + '.png'));
  return path;
};
const held = new Set();
const hold = async (code, on) => {
  if (on === held.has(code)) return;
  if (on) { held.add(code); await page.keyboard.down(code); } else { held.delete(code); await page.keyboard.up(code); }
};
const release = async () => { for (const code of [...held]) await hold(code, false); };
const teleport = (position, yaw) => page.evaluate((position, yaw) => window.__opencity.player.teleport({ position, yaw }), position, yaw);
const player = () => page.evaluate(() => window.__opencity.player.getPose().position);
const flockOf = (debug, prefix) => debug.flocks.find(f => f.key.startsWith(prefix));
/**
 * A camera position round [x, z] at height y with nothing solid between it and the target: tries each direction (unit
 * [dx, dz]; default eight round the compass) at each distance, sampling the city floor along the sight line.
 */
async function clearEye([x, z], y, distances, target, directions = null) {
  const dirs = directions ?? Array.from({ length: 8 }, (_, i) => [Math.cos(i * Math.PI / 4 + 0.4), Math.sin(i * Math.PI / 4 + 0.4)]);
  for (const d of distances) for (const [dx, dz] of dirs) {
    const eye = [x + dx * d, y, z + dz * d];
    const clear = await page.evaluate((eye, target) => {
      const { floorAt: floor, cars } = window.__opencityTest.animals;
      const traffic = cars();
      for (let i = 0; i <= 6; i++) {
        const t = i / 6, px = eye[0] + (target[0] - eye[0]) * t, py = eye[1] + (target[1] - eye[1]) * t, pz = eye[2] + (target[2] - eye[2]) * t;
        if (floor(px, pz) > py - 0.15) return false;
        // a car, bus or truck (and where it will be in a second) on the sight line
        if (t < 1 && traffic.some(([cx, , cz]) => Math.hypot(cx - px, cz - pz) < 5)) return false;
      }
      return true;
    }, eye, target);
    if (clear) return eye;
  }
  return [x + dirs[0][0] * distances[0], y, z + dirs[0][1] * distances[0]];
}

/** A fixed camera (ignores the follow rig) for one screenshot, then back to the chase camera. */
async function fixedShot(name, eye, target) {
  await T('lookAt', eye, target);
  await frames(4);
  const path = await shot(name, { fixed: true });
  await T('clearLookAt');
  await frames(2);
  return path;
}

async function check(name, run) {
  try { report.checks[name] = (await run()) ?? true; console.log('PASS ' + name); }
  catch (error) { report.failures.push({ name, error: error.message }); console.error('FAIL ' + name + ': ' + error.message); }
}

async function boot(quality, query = '') {
  page = await freshPage(browser, page);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  await page.goto(new URL(`?test=1&debug=1&seed=1704&quality=${quality}&hour=14&world=${WORLD}${query}`, server.resolvedUrls.local[0]).href);
  await wait(() => window.__opencityTest && window.__opencity.getFrameCount() > 0);
  await page.evaluate(() => window.__opencity.waitForActivation());
  PLAZA = await page.evaluate(() => window.__opencityTest.anchor('plaza-centre').position);
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
}

/** Pigeons on the plaza, a sprint at the north flock (real Shift+W), then they land again. */
async function sprintAtPigeons(tier) {
  // Face away from the plaza while the flocks are planned: a flock never pops in where the camera sees it (birds.js), and in the real
  // world the spawn is 230 m off, so the plaza flocks are first planned here (in legacy they already stand from the boot).
  await teleport([PLAZA[0] - 22, GROUND, PLAZA[2] - 4], -Math.PI / 2);
  await wait(() => {
    const b = window.__opencityTest.animals.birds();
    const north = b?.flocks.find(f => f.key.startsWith('pigeon:plaza:') && f.key.endsWith(':n'));
    return north && north.ground >= 6;
  });
  await frames(30);
  const before = await birds();
  // the plaza's north flock (legacy block 3:3; the same one the wait above found, never a sidewalk flock that also ends in :n)
  const north = flockOf(before, 'pigeon:plaza:3:3:n') ?? before.flocks.find(f => f.key.startsWith('pigeon:plaza:') && f.key.endsWith(':n'));
  const [cx, cz] = north.center;
  await fixedShot(`${tier}-01-plaza-pigeons`, [cx - 9, 3.4, cz - 9], [cx, 0.3, cz + 1]);
  await fixedShot(`${tier}-02-pigeons-close`, await clearEye([cx, cz], 0.95, [3.2, 2.6], [cx, 0.2, cz]), [cx, 0.2, cz]);
  const base = await programs();
  // run in from 14 m west of the flock, straight at it
  await teleport([cx - 14, GROUND, cz], Math.PI / 2);
  await frames(10);
  const log = [];
  let flushedAt = null, chase = null;
  await hold('ShiftLeft', true);
  await hold('KeyW', true);
  const t0 = Date.now();
  while (Date.now() - t0 < 4000) {
    const b = await birds();
    const f = b.flocks.find(x => x.key === north.key);
    const p = await player();
    const d = Math.hypot(p[0] - f.center[0], p[2] - f.center[1]);
    log.push(`${((Date.now() - t0) / 1000).toFixed(1)}s d=${d.toFixed(1)} air=${f.air}`);
    if (!flushedAt && f.air > 0) {
      flushedAt = { distance: d, seconds: (Date.now() - t0) / 1000 };
      await sleep(250);
      chase = await shot(`${tier}-03-sprint-scatter-chase`);
    }
    if (flushedAt && Date.now() - t0 > flushedAt.seconds * 1000 + 700) break;
    await sleep(60);
  }
  await release();
  const scatter = await fixedShot(`${tier}-04-scatter`, [cx - 10, 3.5, cz - 11], [cx, 3.2, cz]);
  const after = (await birds()).flocks.find(x => x.key === north.key);
  // walk away and let them come back
  await teleport([PLAZA[0] - 24, GROUND, PLAZA[2] - 20], Math.PI);
  let landed = null;
  const t1 = Date.now();
  while (Date.now() - t1 < 45_000) {
    const f = (await birds()).flocks.find(x => x.key === north.key);
    if (f && f.ground === north.ground + north.air + north.perch && f.air === 0) { landed = (Date.now() - t1) / 1000; break; }
    await sleep(500);
  }
  return { flushedAt, air: after.air, count: north.ground, log, chase, scatter, landed, base, programs: await programs() };
}

/** A pistol shot near the south flock (and a dog placed close by, on tiers with pets). */
async function shotScares(tier, withDog) {
  const b0 = await birds();
  const south = b0.flocks.find(f => f.key.startsWith('pigeon:plaza:') && f.key.endsWith(':s'));
  assert.ok(south, 'no south plaza flock');
  const [cx, cz] = south.center;
  await teleport([cx - 12, GROUND, cz + 3], Math.PI / 2 + 0.25);
  await wait(key => (window.__opencityTest.animals.birds().flocks.find(f => f.key === key)?.ground ?? 0) >= 4, 40_000, south.key);
  let dogId = null;
  if (withDog) {
    dogId = await A('place', { species: 'dog', position: [cx - 6, GROUND, cz - 3.5], heading: -Math.PI / 2 });
    await frames(20);
  }
  await page.keyboard.press('1');
  await page.mouse.down({ button: 'right' });
  await wait(() => window.__opencity.combat.getState().drawn, 10_000);
  await frames(8);
  await page.mouse.click(640, 300);
  await sleep(1000);
  await page.mouse.up({ button: 'right' });
  const chase = await shot(`${tier}-05-shot-chase`);
  const f = (await birds()).flocks.find(x => x.key === south.key);
  const dog = dogId && (await pets()).animals.find(a => a.id === dogId);
  const fixed = await fixedShot(`${tier}-06-shot-flee`, [cx - 13, 3, cz - 9], [cx - 3, 2, cz]);
  return { air: f.air, count: south.ground + south.air, dog: dog && { state: dog.state, gait: dog.gait, cue: dog.cue }, chase, fixed };
}

/** A dog walked on a leash by a pedestrian: wait for one to be paired with a walker round the plaza, then frame both. */
async function leashedDog(tier) {
  await A('clear', { stream: true });
  await teleport([PLAZA[0] - 2, GROUND, PLAZA[2] - 21.5], Math.PI / 2);
  let dog = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 60_000 && !dog) {
    dog = (await pets())?.animals.find(a => a.walker && a.species === 'dog') ?? null;
    if (!dog) {
      // a slow lap of the plaza block's sidewalk brings new walkers into range (real keys)
      await hold('KeyW', true); await sleep(1500); await release();
      const p = await player();
      if (Math.abs(p[0] - PLAZA[0]) > 30) await teleport([PLAZA[0] - 20, GROUND, PLAZA[2] - 21.5], Math.PI / 2);
    }
  }
  if (!dog) return null;
  await frames(20);
  dog = (await pets()).animals.find(a => a.id === dog.id);
  const [x, y, z] = dog.position;
  const walker = dog.walkerAt;
  const [wx, wz] = walker ? [walker[0], walker[2]] : [x, z];
  const [mx, mz] = [(x + wx) / 2, (z + wz) / 2];
  const h = dog.heading;
  const side = [Math.cos(h), -Math.sin(h)];
  // the leash is drawn in the render pass: read it while the fixed camera frames the pair (from the open side)
  const eye = await clearEye([mx, mz], y + 1.5, [4.2, 3.4, 2.6], [mx, y + 0.6, mz], [side, [-side[0], -side[1]]]);
  await T('lookAt', eye, [mx, y + 0.6, mz]);
  await frames(4);
  const fixed = await shot(`${tier}-07-leashed-dog`, { fixed: true });
  // the leash count is the last render's: take the most over a few frames (a crowd LOD swap can skip one frame)
  let d = await pets();
  for (let i = 0; i < 5 && !(d.leashes >= 1); i++) { await frames(1); d = await pets(); }
  const seen = d.animals.find(a => a.id === dog.id);
  await T('clearLookAt');
  await frames(2);
  return { id: dog.id, walker: dog.walker, leashes: d.leashes, visible: seen?.visible ?? false, state: dog.state,
    apart: walker ? +Math.hypot(x - wx, z - wz).toFixed(2) : null, fixed };
}

/** A cat on an Alderbank garden wall (or doorstep): spawned out of sight, framed, then a sprint at it. */
async function perchedCat(tier) {
  const spots = await A('catSpots');
  const spot = spots.find(s => s.kind === 'wall') ?? spots[0];
  const [sx, , sz] = spot.position;
  // stand 10 m off the wall on the street side; streaming puts cats on the spots nearest the player out of view, so
  // the test hook seats one on this wall spot for a fixed, repeatable shot
  const away = spot.heading;
  await teleport([sx + Math.sin(away) * 10, GROUND, sz + Math.cos(away) * 10], away);
  await A('clear', { stream: true });
  const placed = await A('perchCat', spot.key);
  let cat = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 10_000 && !cat) {
    cat = (await pets())?.animals.find(a => a.id === placed) ?? null;
    if (!cat) await sleep(200);
  }
  if (!cat) return { spot, cat: null };
  await frames(30);
  const streamed = (await pets()).animals.filter(a => a.perch && a.id !== placed).map(a => ({ kind: a.perch, perched: a.perched }));
  cat = (await pets()).animals.find(a => a.id === cat.id);
  const [x, y, z] = cat.position;
  const f = [Math.sin(cat.heading), Math.cos(cat.heading)];
  const sitting = await fixedShot(`${tier}-08-cat-${cat.perch}`, [x + f[0] * 2.4 + f[1] * 1.2, y + 0.9, z + f[1] * 2.4 - f[0] * 1.2], [x, y + 0.15, z]);
  // run at it from 12 m in front (real Shift+W)
  const yaw = Math.atan2(x - (x + f[0] * 12), z - (z + f[1] * 12));
  await teleport([x + f[0] * 12, GROUND, z + f[1] * 12], yaw);
  await frames(6);
  await hold('ShiftLeft', true);
  await hold('KeyW', true);
  let bolted = null;
  const t1 = Date.now();
  while (Date.now() - t1 < 3500 && !bolted) {
    const c = (await pets()).animals.find(a => a.id === cat.id);
    const p = await player();
    if (c && (c.state === 'flee' || c.state === 'backoff')) bolted = { distance: Math.hypot(p[0] - c.position[0], p[2] - c.position[2]), state: c.state };
    await sleep(60);
  }
  await sleep(450);
  await release();
  const after = (await pets()).animals.find(a => a.id === cat.id);
  const fled = await fixedShot(`${tier}-09-cat-bolts`, [x + f[0] * 5 + f[1] * 4, y + 2.2, z + f[1] * 5 - f[0] * 4], [x, y, z]);
  return { spot: spot.kind, streamed, perched: cat.perched, y: cat.position[1], bolted, after: after && { state: after.state, perched: after.perched, y: after.position[1] }, sitting, fled };
}

async function playerRun() {
  for (const tier of tiers) {
    if (!inBudget(tier)) break;
    await boot(tier);
    const pigeons = await sprintAtPigeons(tier);
    console.log(tier, 'pigeons', JSON.stringify({ ...pigeons, log: pigeons.log.slice(-4) }));
    await check(`${tier}: plaza pigeons scatter from a sprint before the player reaches them (real Shift+W), then land again`, () => {
      assert.ok(pigeons.flushedAt, `never flushed: ${pigeons.log.slice(-4).join(' | ')}`);
      assert.ok(pigeons.flushedAt.distance > 1.5, `flushed only at ${pigeons.flushedAt.distance.toFixed(1)} m`);
      assert.ok(pigeons.air >= pigeons.count - 1, `only ${pigeons.air} of ${pigeons.count} took off`);
      assert.ok(pigeons.landed != null, 'the flock did not land again within 45 s');
      return { flushedAt: pigeons.flushedAt, landedAfter: pigeons.landed };
    });
    await check(`${tier}: no program linked once the birds drew (flush, flight, landing)`, () => {
      assert.ok(pigeons.programs <= pigeons.base + 1, `programs ${pigeons.base} -> ${pigeons.programs}`);
      return { from: pigeons.base, to: pigeons.programs };
    });
    const hasPets = tier !== 'minimal';
    const shotRow = await shotScares(tier, hasPets);
    console.log(tier, 'shot', JSON.stringify(shotRow));
    await check(`${tier}: a pistol shot flushes the pigeons${hasPets ? ' and the dog near by reacts' : ''}`, () => {
      assert.ok(shotRow.air >= shotRow.count - 1, `only ${shotRow.air} of ${shotRow.count} flew`);
      if (hasPets) assert.ok(['flee', 'backoff', 'alert', 'hide'].includes(shotRow.dog?.state), `dog ${JSON.stringify(shotRow.dog)}`);
      return shotRow;
    });
    const birdsNow = await birds();
    await check(`${tier}: bird budget (${birdsNow.budget}) holds`, () => {
      assert.ok(birdsNow.birds <= birdsNow.budget + 12, `${birdsNow.birds} birds`); // + a test-placed flock
      return { birds: birdsNow.birds, budget: birdsNow.budget, drawn: birdsNow.drawn };
    });
    const row = { tier, pigeons: { ...pigeons, log: undefined }, shot: shotRow };
    if (hasPets) {
      const walked = await leashedDog(tier);
      console.log(tier, 'leash', JSON.stringify(walked));
      await check(`${tier}: a pedestrian walks a dog on a visible leash`, () => {
        assert.ok(walked, 'no walked dog within 60 s');
        assert.ok(walked.visible && walked.leashes >= 1, `no leash line drawn (${JSON.stringify(walked)})`);
        assert.ok(walked.apart <= 1.9, 'the dog is within its leash of the walker');
        return walked;
      });
      const cat = await perchedCat(tier);
      console.log(tier, 'cat', JSON.stringify(cat));
      await check(`${tier}: a cat sits on a garden wall or doorstep and bolts when the player runs at it`, () => {
        assert.ok(cat.cat !== null, 'no perched cat appeared');
        assert.ok(cat.perched, 'the cat was not on its perch');
        assert.ok(cat.bolted, `did not bolt: ${JSON.stringify(cat.after)}`);
        return cat;
      });
      Object.assign(row, { walked, cat });
    } else {
      const d = await pets();
      await check('minimal: birds only, no cat or dog models', () => {
        assert.equal(d?.animals.length ?? 0, 0);
        assert.equal(d?.ready ?? false, false);
      });
    }
    report.rows.push(row);
  }
}

async function frameStats(seconds, during = async () => sleep(seconds * 1000)) {
  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    const tick = now => { window.__frames.push(now - last); last = now; window.__frameLoop = requestAnimationFrame(tick); };
    window.__frameLoop = requestAnimationFrame(tick);
  });
  await during();
  return page.evaluate(() => {
    cancelAnimationFrame(window.__frameLoop);
    const sorted = window.__frames.slice(5).sort((a, b) => a - b);
    const at = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    return { frames: sorted.length, mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
      p50: at(.5), p95: at(.95), p99: at(.99), max: sorted.at(-1), over33: sorted.filter(value => value > 33).length };
  });
}

/** Top self-time functions of a CPU profile taken while `during` runs. */
async function cpuProfile(during) {
  const cdp = await page.createCDPSession();
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 250 });
  await cdp.send('Profiler.start');
  const result = await during();
  const { profile } = await cdp.send('Profiler.stop');
  await cdp.detach().catch(() => {});
  const byNode = new Map(profile.nodes.map(node => [node.id, node]));
  const self = new Map();
  let total = 0;
  profile.samples.forEach((id, i) => {
    const dt = profile.timeDeltas[i] ?? 0;
    total += dt;
    const { functionName, url, lineNumber } = byNode.get(id).callFrame;
    const key = `${functionName || '(anon)'} ${url.split('/').pop()}:${lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + dt);
  });
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([key, us]) => `${(us / 1000).toFixed(1).padStart(8)} ms ${(100 * us / total).toFixed(1).padStart(5)}% ${key}`);
  return { result, top, totalMs: total / 1000 };
}

async function bench() {
  const seconds = Number(arg('seconds', 10));
  const rounds = Number(arg('rounds', 2));
  report.bench = {};
  const round = value => +value.toFixed(3);
  for (const tier of tiers) {
    if (!inBudget(tier)) break;
    report.bench[tier] = { off: [], on: [] };
    // off, on, off, on: alternating rounds on one machine and one browser, so drift shows as noise
    for (let r = 0; r < rounds; r++) for (const animals of ['off', 'on']) {
      await boot(tier, animals === 'off' ? '&animals=off' : '');
      await T('benchmarkContinuousRender');
      await teleport([PLAZA[0] - 12, GROUND, PLAZA[2] - 6], Math.PI / 2);
      await frames(30);
      if (animals === 'on') {
        await page.waitForFunction(() => (window.__opencityTest.animals.birds()?.birds ?? 0) >= 10, { polling: 200, timeout: 30_000 }).catch(() => {});
        if (tier !== 'minimal') await page.waitForFunction(() => !window.__opencity.animals()?.loading, { polling: 200, timeout: 20_000 }).catch(() => {});
      }
      await sleep(2500);
      await T('lookAt', [PLAZA[0] - 14, 6, PLAZA[2] - 14], [PLAZA[0], 0.5, PLAZA[2]]);
      await frames(20);
      let view;
      if (profiling) {
        const p = await cpuProfile(() => frameStats(seconds));
        view = p.result;
        console.log(`--- ${tier} ${animals} ${r} cpu profile (${p.totalMs.toFixed(0)} ms)`);
        for (const line of p.top) console.log(line);
      } else view = await frameStats(seconds);
      const s = await page.evaluate(() => ({ calls: window.__opencity.getState().calls, birds: window.__opencityTest.animals.birds?.() ?? null,
        pets: window.__opencity.animals()?.animals.length ?? 0 }));
      Object.assign(view, { calls: s.calls, birds: s.birds?.birds ?? 0, drawn: s.birds?.drawn ?? null, pets: s.pets });
      await T('clearLookAt');
      await frames(10);
      const walk = await frameStats(seconds, async () => {
        await hold('KeyW', true);
        await sleep(seconds * 1000);
        await release();
      });
      const rounded = Object.fromEntries(Object.entries({ view, walk }).map(([name, stats]) => [name,
        Object.fromEntries(Object.entries(stats).map(([key, value]) => [key, typeof value === 'number' ? round(value) : value]))]));
      report.bench[tier][animals].push(rounded);
      console.log(tier, animals, r, JSON.stringify(rounded));
    }
    // the median of the rounds: one busy round on a shared machine does not move it
    const mean = (list, view, key) => { const v = list.map(row => row[view][key]).sort((a, b) => a - b); const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
    report.bench[tier].summary = Object.fromEntries(['view', 'walk'].map(view => [view, {
      offMean: round(mean(report.bench[tier].off, view, 'mean')), onMean: round(mean(report.bench[tier].on, view, 'mean')),
      offP95: round(mean(report.bench[tier].off, view, 'p95')), onP95: round(mean(report.bench[tier].on, view, 'p95')),
      offSpread: round(Math.max(...report.bench[tier].off.map(row => row[view].mean)) - Math.min(...report.bench[tier].off.map(row => row[view].mean))),
    }]));
    console.log(tier, 'summary', JSON.stringify(report.bench[tier].summary));
  }
}

try {
  assert.ok(chrome, 'Set CHROME_PATH');
  await mkdir(out, { recursive: true });
  if (evidence) await mkdir(evidence, { recursive: true });
  unlock = await acquireBuildLock(root, { timeoutMs: 120 * 60_000 });
  HOLD.start = Date.now();
  setTimeout(() => { report.failures.push({ name: 'hold', error: 'lock hold budget (14.5 min) spent' }); browser?.close(); }, HOLD.hard).unref();
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_C16_PORT ?? 5566), strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 180_000,
    args: chromeArgs({ uncapped: mode === 'bench' }),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  report.gpu = (await browser.target().createCDPSession().then(session => session.send('SystemInfo.getInfo'))).gpu?.devices?.[0];
  if (mode === 'bench') await bench(); else await playerRun();
  report.passed = report.failures.length === 0 && report.errors.length === 0;
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  report.failures.push({ name: 'run', error: error.stack });
  process.exitCode = 1;
  console.error(error);
} finally {
  await release().catch(() => {});
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2)).catch(() => {});
  await browser?.close().catch(() => {});
  if (server) { server.httpServer.closeAllConnections?.(); await new Promise(done => server.httpServer.close(done)); }
  unlock();
  console.log(report.passed ? `C16 animals ${mode} passed` : `C16 animals ${mode} FAILED: ` + JSON.stringify(report.failures.map(item => item.name)) + ' errors ' + report.errors.length);
}
