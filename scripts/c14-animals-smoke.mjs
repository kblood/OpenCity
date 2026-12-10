// C14 animals smoke: real-world cats and dogs (creature-kit) in the real game, played with real key events.
//   --player  on every tier with pets (MINIMAL is birds only since C16: there the player crosses the plaza and no cat or dog
//             streams in): a slow, pausing approach to a cat (short W steps, stand still to kneel, E to feed, E to pet)
//             succeeds; a sprint (Shift+W) at a dog makes it bolt before the player is close. Chase-camera screenshots of each
//             body-language cue as it happens, close / mid / far shots of a cat and a dog (LOD levels), and a check that no
//             program links once the first animal is prepared (A7g).
//   --bench   uncapped Chrome (no frame limit, no vsync): frame times per tier with animals off and on (same build): a fixed
//             view over the plaza while the population streams in, and a walk with real keys.
// OPENCITY_SMOKE_GPU=1 node scripts/c14-animals-smoke.mjs [--player|--bench] [--dist=dist] [--out=test-results/c14/<mode>]
//   --tiers=minimal,low,medium,high  --seconds=10
// The run holds the shared .build-lock (one browser run at a time; OPENCITY_LOCK_ROOT shares it across worktrees).
import { slotPort } from './lib/slot-port.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { capTiers } from './lib/tier-cap.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { WORLD } from './lib/world.mjs';
import { freshPage } from './smoke-page.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const mode = ['bench', 'player'].find(name => process.argv.includes('--' + name)) ?? 'player';
const dist = resolve(root, arg('dist', 'dist'));
const out = resolve(root, arg('out', `test-results/c14/${mode}`));
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const tiers = capTiers(arg('tiers', 'minimal,low,medium,high').split(','));
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const report = { mode, renderer: hardware ? 'hardware' : 'swiftshader', checks: {}, errors: [], failures: [], rows: [] };
let server, browser, page, unlock = () => {};
// The shared .build-lock may be held for at most 15 min: no tier starts after 12 min, and the browser is closed at 14.5.
const HOLD = { start: 0, tiers: 12 * 60_000, hard: 14.5 * 60_000 };
const inBudget = tier => {
  if (Date.now() - HOLD.start < HOLD.tiers) return true;
  report.failures.push({ name: `${tier} not run`, error: 'lock hold budget spent; rerun with --tiers' });
  return false;
};

// The downtown plaza (seed 1704): open paving round (24, 24), next to the player's spawn.
// R7-8: an anchor read from the page at boot, not typed in. SMOKE-FIX: `plaza-centre`, not `fixture-yard`. In the legacy world
// they are the same point (the plaza block centre). In the real world `fixture-yard` is the spawn on a downtown kerb, and the
// 10 m approach crossed the carriageway: passing traffic scared the cat off at about 7 m (low, medium) and moved it before the
// close shot (high). `plaza-centre` is open pavement for 14 m round, with no collider on the stage.
const STAGE = 'plaza-centre';
let PLAZA = [24, 0.16, 24];
const GROUND = 0.16;

const wait = (fn, ...args) => page.waitForFunction(fn, { polling: 60, timeout: 90_000 }, ...args)
  .catch(error => { throw new Error(`${error.message} waiting for ${String(fn).slice(0, 110)}`); });
const T = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
const A = (name, ...args) => page.evaluate((name, args) => window.__opencityTest.animals[name](...args), name, args);
const state = () => page.evaluate(() => {
  const s = window.__opencity.getState();
  return { programs: s.memory.programs, calls: s.calls, triangles: s.triangles, player: s.player.position, animals: window.__opencity.animals() };
});
const frames = async count => {
  const start = await page.evaluate(() => window.__opencity.getFrameCount());
  await wait((start, count) => window.__opencity.getFrameCount() >= start + count, start, count);
};
const shot = async name => { const path = resolve(out, name + '.png'); await page.screenshot({ path }); return path; };
const held = new Set();
const hold = async (code, on) => {
  if (on === held.has(code)) return;
  if (on) { held.add(code); await page.keyboard.down(code); } else { held.delete(code); await page.keyboard.up(code); }
};
const release = async () => { for (const code of [...held]) await hold(code, false); };
const teleport = (position, yaw) => page.evaluate((position, yaw) => window.__opencity.player.teleport({ position, yaw }), position, yaw);
const animal = (debug, id) => debug.animals.animals.find(entry => entry.id === id);

async function check(name, run) {
  try { report.checks[name] = (await run()) ?? true; console.log('PASS ' + name); }
  catch (error) { report.failures.push({ name, error: error.message }); console.error('FAIL ' + name + ': ' + error.message); }
}

// Every boot (each tier, and each bench pass) gets a page of its own: a second load in the old tab kept the first alive
// and took the machine's commit from 75 to 91 GB in 25 s (docs/GPU_FARM.md, "First trial").
const watch = tab => {
  tab.on('pageerror', error => report.errors.push(error.message));
  tab.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
};

async function boot(quality, query = '') {
  // Let go of the keys on the old page, but never wait on it: after a renderer crash keyboard.up throws or hangs, and
  // the next tier still needs its fresh page. The held keys belong to the old page's keyboard either way.
  if (page && !page.isClosed() && held.size) await Promise.race([release(), delay(2000)]).catch(() => {});
  held.clear();
  page = await freshPage(browser, page, { setup: watch });
  await page.goto(new URL(`?test=1&debug=1&seed=1704&quality=${quality}&hour=14&world=${WORLD}${query}`, server.resolvedUrls.local[0]).href);
  await wait(() => window.__opencityTest && window.__opencity.getFrameCount() > 0);
  await page.evaluate(() => window.__opencity.waitForActivation());
  PLAZA = await page.evaluate(name => window.__opencityTest.anchor(name).position, STAGE);
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
}

/**
 * A close-up of animal `id` from the test camera, which ignores the follow rig, then back to the chase camera. Alone, a
 * three-quarter profile from its heading, so ears, tail and crouch read. With `withPlayer`, a side view of the player and
 * the animal together (a feed or a pet). The chase-camera shots stay the player's view; these show the body language.
 */
async function closeUp(name, id, { withPlayer = false } = {}) {
  const s = await state();
  const a = animal(s, id);
  if (!a) return null;
  const [ax, ay, az] = a.position;
  let eye, target;
  if (withPlayer) {
    const [px, , pz] = s.player;
    const d = Math.hypot(ax - px, az - pz) || 1;
    const [ux, uz] = [(ax - px) / d, (az - pz) / d];
    const [cx, cz] = [(ax + px) / 2, (az + pz) / 2];
    const side = 1.7 + d * 0.7;
    eye = [cx - uz * side - ux * 0.4, ay + 1.0, cz + ux * side - uz * 0.4];
    target = [cx, ay + 0.45, cz];
  } else {
    const near = a.species === 'dog' ? 1.9 : 1.2;
    const [fx, fz] = [Math.sin(a.heading), Math.cos(a.heading)];
    eye = [ax + (fz * 0.85 + fx * 0.5) * near, ay + near * 0.4, az + (-fx * 0.85 + fz * 0.5) * near];
    target = [ax, ay + (a.species === 'dog' ? 0.32 : 0.18), az];
  }
  await T('lookAt', eye, target);
  await frames(3);
  const path = await shot(name);
  await T('clearLookAt');
  await frames(2);
  return path;
}

/** Screenshots the first time each body-language cue shows on `id`: the chase camera, then a close-up. */
function cueCamera(tier, label, id) {
  const seen = new Map();
  return async debug => {
    const a = animal(debug, id);
    if (!a || seen.has(a.cue)) return;
    const name = `${tier}-${label}-${a.cue}-${a.clip}`;
    seen.set(a.cue, await shot(name));
    await closeUp(`${name}-close`, id);
    report.rows.push({ tier, label, cue: a.cue, state: a.state, clip: a.clip, fear: +a.fear.toFixed(3), trust: +a.trust.toFixed(3), shot: name });
  };
}

async function slowApproach(tier) {
  await A('clear');
  const start = [PLAZA[0] - 10, GROUND, PLAZA[2]];
  await teleport(start, Math.PI / 2);
  await frames(10);
  const id = await A('place', { species: 'cat', model: 'cat-ginger-3', position: [PLAZA[0] - 1, GROUND, PLAZA[2]], heading: -Math.PI / 2 });
  await frames(20);
  const base = await state();
  const snap = cueCamera(tier, 'cat', id);
  const log = [];
  let fed = false, petted = false, kneeled = false, fled = null, t0 = Date.now(), lastStep = 0;
  while (Date.now() - t0 < 75_000 && !petted) {
    const s = await state();
    const cat = animal(s, id);
    if (!cat) throw new Error('the cat despawned');
    await snap(s);
    kneeled ||= s.animals.kneeling;
    const [px, , pz] = s.player;
    const d = Math.hypot(cat.position[0] - px, cat.position[2] - pz);
    if (cat.state === 'flee') { fled = { distance: +d.toFixed(2), fear: +cat.fear.toFixed(2) }; log.push(`fled d=${d.toFixed(1)}`); break; }
    const target = s.animals.target;
    if (target?.ready && s.animals.keyShown && target.distance < 2.6) {
      const action = target.action;
      await page.keyboard.press('KeyE');
      await frames(8);
      const after = animal(await state(), id);
      log.push(`${action} at ${((Date.now() - t0) / 1000).toFixed(1)} s d=${d.toFixed(2)} -> ${after.state}`);
      await sleep(500);
      await shot(`${tier}-cat-${action}`);
      // the side view once the cat has walked its last steps and settled into the action (eating, or standing to be petted)
      const settled = action === 'feed' ? 'eat' : 'idle';
      for (const t = Date.now(); Date.now() - t < 2500 && animal(await state(), id)?.gait !== settled;) await sleep(100);
      await closeUp(`${tier}-cat-${action}-side`, id, { withPlayer: true });
      if (action === 'feed') { fed = true; await sleep(5200); } else if (action === 'pet') { petted = after.state === 'pet'; await sleep(1200); }
      continue;
    }
    // A careful player: short walking steps with pauses while the cat is far and not coming; inside about 4 m (its
    // comfort radius is about 3 m) stand still, which kneels, and let it come. A tiny step only if it stalls, calm.
    const coming = cat.state === 'curious';
    const since = Date.now() - lastStep;
    const step = !coming && d > 4.2 && since > 2000 ? 450 : !coming && d > 2.2 && cat.fear < 0.1 && since > 10_000 ? 200 : 0;
    if (step) {
      await teleport([px, s.player[1], pz], Math.atan2(cat.position[0] - px, cat.position[2] - pz));
      await frames(2);
      await hold('KeyW', true);
      await sleep(step);
      await hold('KeyW', false);
      lastStep = Date.now();
      log.push(`step ${step} ms d=${d.toFixed(1)} fear=${cat.fear.toFixed(2)} cue=${cat.cue} state=${cat.state}`);
    }
    await sleep(100);
  }
  const end = await state();
  return { id, fed, petted, kneeled, fled, log, base, end, seconds: (Date.now() - t0) / 1000, hint: end.animals.hint };
}

async function sprintAtDog(tier) {
  await A('clear');
  await teleport([PLAZA[0] - 13, GROUND, PLAZA[2]], Math.PI / 2);
  await frames(10);
  const id = await A('place', { species: 'dog', model: 'dog-labrador-yellow-4', position: [PLAZA[0] + 1, GROUND, PLAZA[2]], heading: -Math.PI / 2 });
  await frames(20);
  await sleep(1200);
  const snap = cueCamera(tier, 'dog', id);
  let fled = null;
  const t0 = Date.now();
  await hold('ShiftLeft', true);
  await hold('KeyW', true);
  while (Date.now() - t0 < 7000) {
    const s = await state();
    const dog = animal(s, id);
    await snap(s);
    const d = Math.hypot(dog.position[0] - s.player[0], dog.position[2] - s.player[2]);
    if (dog.state === 'flee' && !fled) fled = { distance: d, seconds: (Date.now() - t0) / 1000, fear: dog.fear };
    if (fled && Date.now() - t0 > fled.seconds * 1000 + 700) break;
    if (!fled && d < 1.2) break;
    await sleep(50);
  }
  await release();
  await sleep(300);
  await shot(`${tier}-dog-bolting`);
  await closeUp(`${tier}-dog-bolting-close`, id);
  const end = animal(await state(), id);
  return { fled, end: { state: end.state, gait: end.gait, clip: end.clip, rate: end.rate } };
}

async function distanceShots(tier) {
  await A('clear');
  await teleport([PLAZA[0], GROUND, PLAZA[2] - 16], 0);
  await frames(10);
  const cat = await A('place', { species: 'cat', model: 'cat-tuxedo-5', position: [PLAZA[0] - 0.8, GROUND, PLAZA[2]], heading: 2.2 });
  const dog = await A('place', { species: 'dog', model: 'dog-border-collie-3', position: [PLAZA[0] + 0.8, GROUND, PLAZA[2] + 0.4], heading: 1.2 });
  await frames(20);
  const rows = {};
  // SMOKE-FIX: the close camera stands 2 m from the pair (the cat about 2.65 m from the lens). At 2.6 m the cat was 3.17 m away,
  // on LOW's full-detail edge: 6 m x the cat's size, 0.516-0.559 with the per-key 4 % size jitter (logic.js sizeJitter), is
  // 3.10-3.35 m, so a test-placed cat drew at LOD 1 now and then (legacy low, real high).
  for (const [label, distance, height] of [['close', 2.0, 0.9], ['mid', 10, 2.2], ['far', 28, 5]]) {
    const s = await state();
    const a = animal(s, cat), b = animal(s, dog);
    const centre = [(a.position[0] + b.position[0]) / 2, GROUND + 0.3, (a.position[2] + b.position[2]) / 2];
    await T('lookAt', [centre[0] + distance * 0.5, centre[1] + height, centre[2] - distance * 0.866], centre);
    await frames(20);
    await sleep(500);
    await frames(4);
    const after = await state();
    rows[label] = { shot: await shot(`${tier}-${label}`), cat: animal(after, cat)?.lod, dog: animal(after, dog)?.lod,
      visible: after.animals.visible, programs: after.programs, calls: after.calls };
  }
  await T('clearLookAt');
  return rows;
}

async function player() {
  for (const tier of tiers) {
    if (!inBudget(tier)) break;
    try { await playerTier(tier); } catch (error) {
      await release().catch(() => {});
      report.failures.push({ name: `${tier}: run`, error: error.stack });
      console.error(`FAIL ${tier}: ${error.message}`);
    }
  }
}

/** MINIMAL is birds only (C16_TIERS.MINIMAL.pets 0): walk across the plaza with the stream on and see no cat or dog come. */
async function birdsOnly() {
  await teleport([PLAZA[0] - 10, GROUND, PLAZA[2]], Math.PI / 2);
  await frames(10);
  await hold('KeyW', true);
  await sleep(3000);
  await hold('KeyW', false);
  await sleep(2000);
  const s = await state();
  return { pets: s.animals?.pets, ready: s.animals?.ready, animals: s.animals?.animals.length ?? 0, models: s.animals?.models,
    hint: s.animals?.hint ?? null, walked: +Math.hypot(s.player[0] - PLAZA[0] + 10, s.player[2] - PLAZA[2]).toFixed(1) };
}

async function playerTier(tier) {
  // SMOKE-FIX: the cat, dog, LOD and program checks below need cats and dogs, and since C16 (e6fe1bbc) MINIMAL has none: the
  // animals never load their models there, so a test-placed cat stood frozen (no fear, never fed) and the dog never fled. They
  // are replaced on MINIMAL by the C16 rule itself, checked as the player walks across the plaza.
  if (tier === 'minimal') {
    await boot(tier);
    const row = await birdsOnly();
    console.log(tier, 'birds only', JSON.stringify(row));
    await check('minimal: birds only, no cat or dog streams in as the player crosses the plaza', () => {
      assert.ok(row.walked > 3, `the player only moved ${row.walked} m`);
      assert.equal(row.pets, 0);
      assert.equal(row.ready, false, 'the cat and dog models loaded');
      assert.equal(row.animals, 0, `${row.animals} cats or dogs streamed in`);
      assert.equal(row.hint, null, `the hud offered ${row.hint}`);
      return row;
    });
    report.rows.push({ tier, birdsOnly: row });
    return;
  }
  {
    await boot(tier);
    const cat = await slowApproach(tier);
    console.log(tier, 'cat', cat.log.slice(-4).join(' | '));
    await check(`${tier}: a slow, pausing approach feeds and then pets the cat (real W steps, E)`, () => {
      assert.equal(cat.fled, null, `the cat fled: ${cat.log.slice(-5).join(' | ')}`);
    assert.ok(cat.fed, `not fed: ${cat.log.slice(-5).join(' | ')}`);
      assert.ok(cat.petted, `not petted: ${cat.log.slice(-5).join(' | ')}`);
      return { seconds: +cat.seconds.toFixed(1), kneeled: cat.kneeled };
    });
    const dog = await sprintAtDog(tier);
    console.log(tier, 'dog', JSON.stringify(dog));
    await check(`${tier}: a sprint at the dog makes it bolt before the player is close`, () => {
      assert.ok(dog.fled, 'the dog never fled');
      assert.ok(dog.fled.distance > 3, `fled only at ${dog.fled.distance.toFixed(1)} m`);
      assert.equal(dog.end.gait, 'run');
      return dog.fled;
    });
    const shots = await distanceShots(tier);
    console.log(tier, 'shots', JSON.stringify(Object.fromEntries(Object.entries(shots).map(([k, v]) => [k, { cat: v.cat, dog: v.dog, programs: v.programs }]))));
    // The close cat is about 2.65 m away; on every tier that draws pets (MINIMAL draws none, see above) it and the dog are at LOD 0.
    await check(`${tier}: close / mid / far use coarser LOD levels`, () => {
      assert.equal(shots.close.cat, 0, `close cat at LOD ${shots.close.cat}`);
      assert.equal(shots.close.dog, 0);
      assert.ok(shots.far.cat >= shots.mid.cat && shots.mid.cat >= shots.close.cat);
      assert.ok(shots.far.dog >= shots.mid.dog && shots.mid.dog >= shots.close.dog);
      assert.equal(shots.far.cat, 2);
    });
    const end = await state();
    await check(`${tier}: no program linked after the first animal was prepared (approach, feeding, flight, LOD switches)`, () => {
      assert.ok(end.programs <= cat.base.programs + 1, `programs ${cat.base.programs} -> ${end.programs}`);
      return { from: cat.base.programs, to: end.programs };
    });
    report.rows.push({ tier, cat: { seconds: cat.seconds, kneeled: cat.kneeled, log: cat.log }, dog, shots });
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

async function bench() {
  const seconds = Number(arg('seconds', 10));
  report.bench = {};
  const round = value => +value.toFixed(3);
  for (const tier of tiers) {
    if (!inBudget(tier)) break;
    report.bench[tier] = {};
    for (const animals of ['off', 'on']) {
      await boot(tier, animals === 'off' ? '&animals=off' : '');
      await T('benchmarkContinuousRender');
      await teleport([PLAZA[0] - 12, GROUND, PLAZA[2] - 6], Math.PI / 2);
      await frames(30);
      // let the population stream in (models load and prepare outside the measured window)
      if (animals === 'on') {
        await page.waitForFunction(() => (window.__opencity.animals()?.animals.length ?? 0) >= 2 && !window.__opencity.animals().loading,
          { polling: 200, timeout: 30_000 }).catch(() => {});
      }
      await sleep(2500);
      await T('lookAt', [PLAZA[0] - 20, 7, PLAZA[2] - 14], [PLAZA[0], 0.5, PLAZA[2]]);
      await frames(20);
      const view = await frameStats(seconds);
      const s = await state();
      view.animals = s.animals?.animals.length ?? 0;
      view.visible = s.animals?.visible ?? 0;
      view.calls = s.calls;
      await T('clearLookAt');
      await frames(10);
      const walk = await frameStats(seconds, async () => {
        await hold('KeyW', true);
        await sleep(seconds * 1000);
        await release();
      });
      const w = await state();
      walk.animals = w.animals?.animals.length ?? 0;
      walk.visible = w.animals?.visible ?? 0;
      report.bench[tier][animals] = Object.fromEntries(Object.entries({ view, walk }).map(([name, stats]) => [name,
        Object.fromEntries(Object.entries(stats).map(([key, value]) => [key, typeof value === 'number' ? round(value) : value]))]));
      console.log(tier, animals, JSON.stringify(report.bench[tier][animals]));
    }
  }
}

try {
  assert.ok(chrome, 'Set CHROME_PATH');
  await mkdir(out, { recursive: true });
  unlock = await acquireBuildLock(root, { timeoutMs: 120 * 60_000 });
  HOLD.start = Date.now();
  setTimeout(() => { report.failures.push({ name: 'hold', error: 'lock hold budget (14.5 min) spent' }); browser?.close(); }, HOLD.hard).unref();
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_C14_PORT ?? slotPort(5564)), strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 180_000,
    args: chromeArgs({ uncapped: mode === 'bench' }),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  report.gpu = (await browser.target().createCDPSession().then(session => session.send('SystemInfo.getInfo'))).gpu?.devices?.[0];
  if (mode === 'bench') await bench(); else await player();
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
  console.log(report.passed ? `C14 animals ${mode} passed` : `C14 animals ${mode} FAILED: ` + JSON.stringify(report.failures.map(item => item.name)) + ' errors ' + report.errors.length);
}
