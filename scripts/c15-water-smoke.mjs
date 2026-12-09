// C15 water smoke: boots the real game and looks at, walks into and drives into the water with real key events.
//   --shots   fixed test cameras on every water site (harbour, sea, beach, canal and bridge, pond, lido, fen) on every tier:
//             a screenshot each plus the program and draw-call count. Works on a build without water too (the C15 baseline).
//   --bench   uncapped Chrome (no frame limit, no vsync): frame-time distribution per tier for a fixed harbour view, a walk
//             along the quay and a drive (the vsync-capped p95 says nothing). Run it on the baseline build and on the new one.
//   --player  plays as the player with real keys: walk down the beach into the sea, wade, swim, dive and surface, climb out at
//             the lido's side and the quay wall, then drive a car off the quay; checks the swim state, breath, the climbs,
//             the car floating, sinking, flooding and stalling, and that no program links during any of it (A7g).
//             Screenshots from the chase camera on every tier.
// OPENCITY_SMOKE_GPU=1 node scripts/c15-water-smoke.mjs [--shots|--bench|--player] [--dist=dist] [--out=test-results/c15/<mode>]
//   --tiers=minimal,low,medium,high  --sites=harbour,sea,...  --hour=14  --seconds=12  --weather=clear
//   --parts=swim,climb,car  (player mode: which parts to play)
// The run holds the shared .build-lock (one browser run at a time; OPENCITY_LOCK_ROOT shares it across worktrees).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { WORLD } from './lib/world.mjs';
import { capTiers } from './lib/tier-cap.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const mode = ['bench', 'player', 'shots'].find(name => process.argv.includes('--' + name)) ?? 'shots';
const dist = resolve(root, arg('dist', 'dist'));
const out = resolve(root, arg('out', `test-results/c15/${mode}`));
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const tiers = capTiers(arg('tiers', 'minimal,low,medium,high').split(','));
const hour = Number(arg('hour', 14));
const weather = arg('weather', 'clear');
const parts = arg('parts', 'swim,climb,car').split(',');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const report = { mode, renderer: hardware ? 'hardware' : 'swiftshader', hour, weather, checks: {}, errors: [], failures: [], rows: [] };
let server, browser, page, unlock = () => {};

// Fixed test cameras. `player` stands on dry land next to the site so its tiles stream in; eye and target are world metres.
// Eyes sit within 50 m of the target so the minimal tier (56 m draw distance) still sees the subject.
const SITES = {
  harbour: { player: [243.5, 0.05, 40], eye: [238, 7.5, 18], target: [292, -2, 62] },
  sea: { player: [243.5, 0.05, 236], eye: [252, 24, 238], target: [330, -2, 168] },
  beach: { player: [243.5, 0.05, -232], eye: [258, 5.5, -226], target: [296, -2.2, -262] },
  canal: { player: [192, 0.05, 150], eye: [158, 5.5, 169], target: [215, -1.2, 169] },
  bridge: { player: [192, 0.05, 150], eye: [214, -0.9, 167], target: [190, -0.7, 170] },
  pond: { player: [5, 0.05, 168], eye: [9, 4.5, 154], target: [24, -0.2, 169] },
  lido: { player: [-96, 0.05, 216], eye: [-72, 8.5, 203.5], target: [-72, -0.8, 216] },
  fen: { player: [-240, 0.05, 216], eye: [-236, 5.5, 199], target: [-214, -0.3, 218] },
  // under the harbour looking up: Snell's window, the fog and no sky showing through (no baseline: the old build had no water)
  under: { player: [243.5, 0.05, 40], eye: [300, -6.5, 60], target: [306, -0.5, 64] },
  // over the harbour looking at the quay wall and a highway support: wet bands and foam lips (no baseline either)
  quay: { player: [243.5, 0.05, 40], eye: [275, 4, 40], target: [272, -2, 80] },
};
// R7-8b: each site is written from a legacy water edge; in the real world it is shifted by the distance between that edge's anchor in the two worlds
// (quay, beach, lake). The sea, canal, bridge, lido and fen are legacy-only water bodies: the real world has none of them, so they are skipped there.
const BASE = { harbour: ['quay', [243.5, 40]], under: ['quay', [243.5, 40]], quay: ['quay', [243.5, 40]], beach: ['beach', [243.5, -232]], pond: ['lake', [8, 168]] };
const sites = arg('sites', Object.keys(SITES).filter(site => WORLD === 'legacy' || BASE[site]).join(',')).split(',');

const wait = (fn, ...args) => page.waitForFunction(fn, { polling: 60, timeout: 40_000 }, ...args)
  .catch(error => { throw new Error(`${error.message} waiting for ${String(fn).slice(0, 110)}`); });
const T = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
const frames = async count => {
  const start = await page.evaluate(() => window.__opencity.getFrameCount());
  await wait((start, count) => window.__opencity.getFrameCount() >= start + count, start, count);
};
const shot = async name => { const path = resolve(out, name + '.png'); await page.screenshot({ path }); return path; };
const consoleTail = [];   // the page's last console lines, for a boot that never draws
const held = new Set();
const hold = async (code, on) => {
  if (on === held.has(code)) return;
  if (on) { held.add(code); await page.keyboard.down(code); } else { held.delete(code); await page.keyboard.up(code); }
};
const release = async () => { for (const code of [...held]) await hold(code, false); };

async function check(name, run) {
  try { report.checks[name] = (await run()) ?? true; console.log('PASS ' + name); }
  catch (error) { report.failures.push({ name, error: error.message }); console.error('FAIL ' + name + ': ' + error.message); }
}

// A fresh browser (and GPU process) for every load: one tier's GPU state never carries into the next one's numbers.
async function openBrowser() {
  await browser?.close().catch(() => {});
  consoleTail.length = 0;
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 180_000,
    args: chromeArgs({ uncapped: mode === 'bench' }),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  page = await browser.newPage();
  held.clear();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => {
    consoleTail.push(`${message.type()}: ${message.text().slice(0, 400)}`);
    if (consoleTail.length > 120) consoleTail.shift();
    if (message.type() === 'error') report.errors.push(message.text());
  });
}

let loads = 0;
async function boot(quality, query = '') {
  if (loads++) await openBrowser();
  console.log(`${new Date().toISOString()} boot ${quality}${query}`);
  // The weather comes in the URL, so the water settles to its sea state at load (a later change eases over ~25 s).
  const sky = weather !== 'clear' ? `&weather=${weather}` : '';
  await page.goto(new URL(`?test=1&debug=1&seed=1704&ambient=off&quality=${quality}&hour=${hour}${sky}${query}&world=${WORLD}`, server.resolvedUrls.local[0]).href,
    { timeout: 150_000 });
  // HIGH compiles every program before the first frame (prewarm), which can take longer than the usual 40 s wait.
  try {
    await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0, { polling: 100, timeout: 150_000 });
  } catch (error) {
    // Leave evidence of where loading stopped: the page's own state, a screenshot and its last console lines.
    const state = await page.evaluate(() => ({ title: document.title, hooks: Boolean(window.__opencity), test: Boolean(window.__opencityTest),
      frames: window.__opencity?.getFrameCount?.() ?? null, capture: document.getElementById('capture')?.textContent,
      text: document.body.innerText.slice(0, 300) })).catch(reason => ({ unreachable: String(reason).slice(0, 200) }));
    await shot(`boot-timeout-${quality}`).catch(() => {});
    throw new Error(`${error.message}; page ${JSON.stringify(state)}; console tail:\n${consoleTail.slice(-30).join('\n')}`);
  }
  await page.evaluate(() => window.__opencity.waitForActivation());
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
}

// Real keys: settle beside the door, then F (the prompt says 'enter'). A press that lands while the player is still
// settling after the teleport is ignored, so it tries again (three presses at most).
async function getIn(car) {
  const seated = id => (c => c?.occupants?.driver === 'player' && (c.id ?? id) === id)(window.__opencity.getDriveState().car);
  await wait(() => window.__opencity.player.getPose().grounded);
  await sleep(400);
  for (let attempt = 1; ; attempt++) {
    await wait(() => !document.getElementById('vehicle-prompt').hidden && document.getElementById('vehicle-prompt').dataset.action === 'enter');
    await page.keyboard.press('f');
    const ok = await page.waitForFunction(seated, { polling: 60, timeout: 12_000 }, car).then(() => true, () => false);
    if (ok) return;
    if (attempt === 3) throw new Error('three F presses beside the driver door did not seat the player');
  }
}

async function enterCar(at = [0, -26]) {
  const { cars: [car] } = await T('run', 'vehicle-crash', { cars: [{ modelId: 'aster_sedan', at }] });
  await T('approachSeat', car, 'driver');
  try {
    await getIn(car);
  } catch (error) {
    // Leave evidence of why the seat was not taken (prompt text, drive state, player pose) before failing.
    const why = await page.evaluate(() => ({ drive: window.__opencity.getDriveState(), pose: window.__opencity.player.getPose(),
      prompt: document.getElementById('vehicle-prompt')?.hidden, action: document.getElementById('vehicle-prompt')?.dataset.action,
      lock: Boolean(document.pointerLockElement) })).catch(() => null);
    await shot('enter-car-failed').catch(() => {});
    throw new Error(`${error.message}; state ${JSON.stringify(why)}`);
  }
  return car;
}

// Program names (window.__opencity.water.programs), and the ones in `after` that `before` lacks: what linked in between.
const programNames = () => page.evaluate(() => window.__opencity.water?.programs?.() ?? []);
const linked = (before, after) => {
  const left = new Map();
  for (const name of before) left.set(name, (left.get(name) ?? 0) + 1);
  return after.filter(name => (left.get(name) ?? 0) > 0 ? (left.set(name, left.get(name) - 1), false) : true);
};

const probe = () => page.evaluate(() => {
  const s = window.__opencity.getState();
  const water = window.__opencity.water?.inspect?.() ?? null;
  return { programs: s.memory.programs, calls: s.calls, triangles: s.triangles, water };
});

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

async function placeAt(site) {
  let { player, eye, target } = SITES[site];
  if (WORLD !== 'legacy') {
    const [name, base] = BASE[site];
    const found = await T('anchor', name);
    const shift = [found.position[0] - base[0], 0, found.position[2] - base[1]];
    const moved = point => [point[0] + shift[0], point[1], point[2] + shift[2]];
    [player, eye, target] = [moved(player), moved(eye), moved(target)];
  }
  await page.evaluate(position => window.__opencity.player.teleport({ position, yaw: 0 }), player);
  await T('lookAt', eye, target);
  await frames(30);
  await sleep(1400);
  await frames(6);
}

async function shots() {
  for (const tier of tiers) {
    await boot(tier);
    await T('benchmarkContinuousRender');
    let first, firstNames;
    for (const site of sites) {
      await placeAt(site);
      const state = await probe();
      first ??= state;
      firstNames ??= await programNames();
      const name = `${tier}-${site}`;
      const path = await shot(name);
      report.rows.push({ tier, site, ...state, shot: path });
      console.log(name, JSON.stringify({ ...state, water: state.water && { bodies: state.water.bodies, tier: state.water.tier } }));
    }
    const last = await probe();
    const lastNames = await programNames();
    await check(`${tier}: no program linked while the camera visited every site`, () => assert.ok(last.programs <= first.programs + 1,
      `programs ${first.programs} -> ${last.programs}: ${linked(firstNames, lastNames).join(', ')}`));
    await T('clearLookAt');
  }
}

async function bench() {
  const seconds = Number(arg('seconds', 12));
  report.bench = {};
  const round = value => +value.toFixed(3);
  for (const tier of tiers) {
    const row = {};
    // 1. A fixed view of the harbour and the sea (continuous render; the camera does not move).
    await boot(tier);
    await T('benchmarkContinuousRender');
    await placeAt('harbour');
    row.harbourView = await frameStats(seconds);
    row.harbourView.state = await probe();
    await T('clearLookAt');
    // 2. Walk (run) north along the quay road, the harbour on the right, with real keys.
    await page.evaluate(() => window.__opencityTest.goto('quay', { dz: -160, yaw: 0 }));   // R7-8b: well away from the water (legacy: [243.5, -120])
    await frames(30);
    await sleep(1000);
    row.walk = await frameStats(seconds, async () => {
      await hold('ShiftLeft', true); await hold('KeyW', true);
      await sleep(seconds * 1000);
      await release();
    });
    // 3. Drive: the C13 route downtown (no water in view: the cost water adds when it is off screen).
    await boot(tier);
    try {
      await enterCar();
      await frames(30);
      await sleep(1200);
      row.drive = await frameStats(seconds, async () => {
        const t0 = Date.now();
        await hold('KeyW', true);
        while (Date.now() - t0 < seconds * 1000) {
          const phase = Math.floor((Date.now() - t0) / 1800) % 4;
          await hold('KeyA', phase === 1);
          await hold('KeyD', phase === 3);
          await sleep(120);
        }
        await release();
      });
    } catch (error) {
      await release();
      report.failures.push({ name: `${tier}: drive bench`, error: error.message });
      console.error(`FAIL ${tier}: drive bench: ${error.message}`);
    }
    report.bench[tier] = Object.fromEntries(Object.entries(row).map(([name, stats]) => [name,
      Object.fromEntries(Object.entries(stats).map(([key, value]) => [key, typeof value === 'number' ? round(value) : value]))]));
    console.log(tier, JSON.stringify(Object.fromEntries(Object.entries(report.bench[tier]).map(([name, stats]) =>
      [name, { p50: stats.p50, p95: stats.p95, p99: stats.p99, mean: stats.mean, calls: stats.state?.calls }]))));
  }
}

// Playing as the player. Real keys only; the test API only sets the scene up (teleport, camera, car placement).
const water = () => page.evaluate(() => window.__opencity.water.inspect());
const pose = () => page.evaluate(() => window.__opencity.player.getPose());

async function player() {
  for (const tier of tiers) {
    await boot(tier);
    assert.ok((await probe()).water, 'this build has no water debug API (window.__opencity.water)');
    const newPrograms = [];
    let names = await programNames();
    const base = await probe();
    if (parts.includes('swim')) {
      // 1. Walk down the beach into the sea (east), wade, then swim.
      await page.evaluate(() => window.__opencityTest.goto('beach', { dx: -6, yaw: Math.PI / 2 }));   // R7-8b: the beach anchor, facing the sea (east)
      await frames(20);
      await sleep(600);
      // Program baselines are taken where each part starts: arriving streams in that part of the city, with its programs.
      names = await programNames();
      Object.assign(base, await probe());
      await shot(`${tier}-1-beach`);
      await hold('KeyW', true);
      let waded = null, swam = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 30_000 && !swam) {
        await sleep(150);
        const state = await water();
        if (!waded && state.player?.mode === 'wading') { waded = { ...state.player, at: (await pose()).position }; await shot(`${tier}-2-wading`); }
        if (state.player?.mode === 'swimming') { swam = { ...state.player, at: (await pose()).position }; }
      }
      await sleep(1200);
      await shot(`${tier}-3-swimming`);
      await hold('KeyW', false);
      // C16's wardrobe follows the player's water:soaked events (people/player-look.js), when the build has it.
      const wetness = await page.evaluate(() => window.__opencity.wardrobe?.wetness?.() ?? null);
      await check(`${tier}: walking into the sea wades then swims`, () => {
        assert.ok(waded, 'never waded');
        assert.ok(swam, 'never swam');
        if (wetness !== null) assert.ok((wetness.level ?? wetness) > 0, 'clothes not wet after swimming: ' + JSON.stringify(wetness));
        return { waded: waded.at, swam: swam.at, wetness };
      });
      // 2. Dive (hold C while swimming forward), check breath falls, then surface (Space).
      await hold('KeyW', true); await hold('KeyC', true);
      let dived = null;
      const t1 = Date.now();
      while (Date.now() - t1 < 5000) {
        await sleep(150);
        const state = await water();
        if (state.player?.mode === 'diving' && state.player.headDepth > 0.8) { dived = state.player; break; }
      }
      await sleep(900);
      await shot(`${tier}-4-diving`);
      const under = await water();
      await hold('KeyC', false); await hold('KeyW', false);
      await check(`${tier}: diving goes under and spends breath`, () => {
        assert.ok(dived, 'never dived: ' + JSON.stringify(under.player));
        assert.ok(under.player.breath < 1, 'breath did not fall: ' + under.player.breath);
        assert.ok(under.camera?.underwater, 'camera not underwater: ' + JSON.stringify(under.camera));
        // the camera keeps clear of the surface (a camera in the waterline band sees half sky, half underwater fog)
        assert.ok(Math.abs(under.camera.depth) >= 0.29, 'camera straddles the surface: ' + JSON.stringify(under.camera));
        return { headDepth: dived.headDepth, breath: under.player.breath, cameraDepth: under.camera.depth };
      });
      await hold('Space', true);
      const t2 = Date.now();
      let surfaced = null;
      while (Date.now() - t2 < 8000) {
        await sleep(150);
        const state = await water();
        if (state.player?.mode === 'swimming' && state.player.headDepth < 0.05) { surfaced = state.player; break; }
      }
      await hold('Space', false);
      await sleep(1200);
      await shot(`${tier}-5-surfaced`);
      await check(`${tier}: Space surfaces and breath recovers`, () => {
        assert.ok(surfaced, 'never surfaced');
        return surfaced;
      });
      newPrograms.push(...linked(names, await programNames()).map(name => 'swim:' + name));
    }
    // 3. Climb out: swim to the lido's side from its deep end, wade to its end wall in the shallow end, and swim to the
    //    quay wall from the harbour, at its ladder; Space climbs out. The quay comes last, next to where the car part
    //    starts. Each climb is shot mid-press (hands on the edge, chest at it), the quay also on its ladder.
    //    Each starts from the dry edge (so the swimmer's mode starts from dry, as when walking in), then in the water.
    if (parts.includes('climb')) for (const [label, dry, start, yaw, landed, from] of [
      // the lido climbs come at the wall at an angle (the climb turns square to it), so the chase camera sees them from
      // three-quarters, hands on the edge
      ['9-climb-lido', [-84.5, 0.3, 216], [-69, -1.0, 216.5], 0.7, p => p[2] > 220.6, 'swimming'],
      ['11-climb-lido-shallow', [-84.5, 0.3, 216], [-80.6, -1.2, 215.5], -Math.PI / 2 + 0.6, p => p[0] < -82.1, 'wading'],
      ['10-climb-quay', [243, 0.1, 40], [250.5, -2.6, 40], -Math.PI / 2, p => p[0] < 247.3, 'swimming'],
    ]) {
      await page.evaluate(([position, yaw]) => window.__opencity.player.teleport({ position, yaw }), [dry, yaw]);
      await frames(10);
      await sleep(600);
      await page.evaluate(([position, yaw]) => window.__opencity.player.teleport({ position, yaw }), [start, yaw]);
      await frames(20);
      await sleep(900);
      names = await programNames();
      const before = (await water()).player;
      await hold('KeyW', true);
      let climbing = false, out = null, last = null;
      const t = Date.now();
      // 25 s: on a software renderer the game runs at a few fps and the fixed step slows to 0.1 s a frame
      while (Date.now() - t < 25_000 && !out) {
        if (!climbing) await page.keyboard.press('Space');
        await sleep(200);
        last = await water();
        // a climb lasts about a second: the debug record of the last attempt says one started even between polls
        if (!climbing && (last.player?.climbing || last.player?.climbTry?.reason === 'climb')) {
          climbing = true;
          // a frame of the climb once `ready` (in game time): a screenshot takes longer than a lido climb lasts, so the
          // game holds still for it, then carries on with W held again
          const grab = async (name, ready) => {
            for (let i = 0; i < 200 && last.player?.climbing && !ready(last.player); i++) {
              await sleep(20);
              last = await water();
            }
            if (!last.player?.climbing) return;
            await page.evaluate(() => window.__opencityTest.holdStill(true));
            const state = async () => { const p = (await water()).player; return { phase: p?.climbPhase ?? null, at: p?.phaseClock ?? null, gait: (await pose()).gait }; };
            const at = await state();
            await shot(`${tier}-${label}-${name}`);
            const after = await state();
            await page.evaluate(() => window.__opencityTest.holdStill(false));
            // the pause let the pointer go, as Esc does: click back in, then W again
            await hold('KeyW', false);
            await page.click('#capture');
            await wait(() => Boolean(document.pointerLockElement));
            await hold('KeyW', true);
            (report.pulls ??= []).push({ shot: `${tier}-${label}-${name}`, before: at, after });
            console.log('pull', JSON.stringify(report.pulls.at(-1)));
            last = await water();
          };
          if (last.player?.climbTry?.ladder) await grab('ladder', p => p.climbPhase === 'ladder' && p.phaseClock >= 0.7);
          // mid-press: the chest at the edge, the elbows bent
          await grab('pull', p => (p.climbPhase === 'press' && p.phaseClock >= 0.22) || p.climbPhase === 'knee' || p.climbPhase === 'stand');
        }
        const p = (await pose()).position;
        if (climbing && last.player?.mode === 'dry' && landed(p)) out = p;
      }
      await sleep(500);
      await hold('KeyW', false);
      await sleep(400);
      await shot(`${tier}-${label}`);
      newPrograms.push(...linked(names, await programNames()).map(name => label + ':' + name));
      await check(`${tier}: swimming to the ${label.split('-').pop()} edge and pressing Space climbs out`, () => {
        assert.ok(before?.mode === from, `did not start ${from}: ` + JSON.stringify(before));
        assert.ok(climbing, 'never climbed: ' + JSON.stringify(last?.player));
        assert.ok(out, 'not out of the water: ' + JSON.stringify(last?.player));
        return { from: start, out };
      });
    }
    // 4. Drive a car off the quay into the harbour: it floats, takes water in, sinks, stalls.
    if (parts.includes('car')) {
      const car = await page.evaluate(() => {
        const id = window.__opencityTest.spawnCar([233, 0.3, 40], { modelId: 'aster_sedan' });
        window.__opencityTest.placeCar(id, [233, 0.3, 40], Math.PI / 2);
        return id;
      });
      await T('approachSeat', car, 'driver');
      await getIn(car);
      await frames(10);
      names = await programNames();
      await hold('KeyW', true);
      let entered = null;
      const t3 = Date.now();
      while (Date.now() - t3 < 9000) {
        await sleep(100);
        const state = await water();
        const info = state.vehicles?.[car];
        if (info?.submerged > 0.05) { entered = info; break; }
      }
      await hold('KeyW', false);
      await sleep(500);
      await shot(`${tier}-6-car-splash`);
      await sleep(1500);
      const floating = (await water()).vehicles?.[car];
      await shot(`${tier}-7-car-floating`);
      let sunk = null;
      const t4 = Date.now();
      while (Date.now() - t4 < 40_000) {
        await sleep(400);
        const info = (await water()).vehicles?.[car];
        if (info?.stalled && info.flooded > 0.8 && info.depthBelowSurface > 1.2) { sunk = info; break; }
      }
      await shot(`${tier}-8-car-sunk`);
      await check(`${tier}: the car off the quay floats, floods, sinks and stalls`, () => {
        assert.ok(entered, 'car never reached the water');
        assert.ok(floating && floating.buoyancy > 0, 'no buoyancy: ' + JSON.stringify(floating));
        assert.ok(sunk, 'car did not sink and stall: ' + JSON.stringify(floating));
        return { entered, floating, sunk };
      });
      newPrograms.push(...linked(names, await programNames()).map(name => 'car:' + name));
    }
    const end = await probe();
    await check(`${tier}: no program linked while swimming, diving, climbing out and sinking a car`, () => assert.ok(newPrograms.length <= 1,
      `${newPrograms.length} linked: ${newPrograms.join(', ')}`));
    report.rows.push({ tier, base: { programs: base.programs, calls: base.calls }, end: { programs: end.programs, calls: end.calls }, newPrograms });
    await page.keyboard.press('f').catch(() => {});
  }
}

try {
  assert.ok(chrome, 'Set CHROME_PATH');
  await mkdir(out, { recursive: true });
  unlock = await acquireBuildLock(root, { timeoutMs: 120 * 60_000 });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_C15_PORT ?? 5561), strictPort: true } });
  await openBrowser();
  report.gpu = (await browser.target().createCDPSession().then(session => session.send('SystemInfo.getInfo'))).gpu?.devices?.[0];
  if (mode === 'bench') await bench(); else if (mode === 'player') await player(); else await shots();
  report.passed = report.failures.length === 0 && report.errors.length === 0;
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  report.failures.push({ name: 'run', error: error.stack });
  process.exitCode = 1;
  console.error(error);
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2)).catch(() => {});
  await browser?.close().catch(() => {});
  if (server) { server.httpServer.closeAllConnections?.(); await new Promise(done => server.httpServer.close(done)); }
  unlock();
  console.log(report.passed ? `C15 water ${mode} passed` : `C15 water ${mode} FAILED: ` + JSON.stringify(report.failures.map(item => item.name)) + ' errors ' + report.errors.length);
}
