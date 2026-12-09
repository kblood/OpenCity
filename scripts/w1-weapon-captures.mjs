// W1 visual gate: drive the player with real keys and mouse through every firearm state and photograph each one from fixed
// cameras (side, front three-quarter, over the shoulder = the game camera, first person = the aiming eye), with the pose
// probes of the weapon-pose layer next to every picture (docs/W1_WEAPON_ANIMATION_NOTES.md section 4).
//
//   OPENCITY_SMOKE_GPU=1 node scripts/w1-weapon-captures.mjs [--existing-dist] [--tiers=MEDIUM,HIGH,LOW,MINIMAL] [--evidence]
//     [--bench] [--no-firearms] [--src=test-results/w1/src-head]
//
// Builds into test-results/w1/dist under the shared build lock (or reuses it with --existing-dist). --evidence copies the
// first tier's PNGs into docs/evidence/w1/. Every tier also spawns the four reserved police officers around the player and
// photographs one holding and aiming its pistol (R11). --bench then measures uncapped frame time on the first tier with the
// armed player and the alerted officers, alternating `?w1=off` (no weapon layer) and on.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cpus } from 'node:os';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { build, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';

const { values: opt } = parseArgs({ options: {
  'existing-dist': { type: 'boolean' }, tiers: { type: 'string', default: 'MEDIUM' }, evidence: { type: 'boolean' },
  out: { type: 'string', default: 'test-results/w1/captures' }, port: { type: 'string', default: '5613' },
  only: { type: 'string', default: '' }, bench: { type: 'boolean' }, 'bench-tier': { type: 'string' }, 'no-firearms': { type: 'boolean' },
  src: { type: 'string', default: '' },
} });
const root = process.cwd();
// --src builds another source tree (a clean `git archive HEAD` export with its own vendor) when the shared checkout has
// other lanes' half-written work in it.
const srcRoot = opt.src ? resolve(root, opt.src) : root;
const dist = resolve(root, 'test-results/w1/dist');
const out = resolve(root, opt.out);
const evidence = resolve(root, 'docs/evidence/w1');
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
assert.ok(existsSync(chrome) && process.env.OPENCITY_SMOKE_GPU === '1', 'Run with Chrome and OPENCITY_SMOKE_GPU=1');
const origin = [22, 0.16, 16.8];
const report = { renderer: null, tiers: {}, errors: [] };
const only = new Set(opt.only.split(',').filter(Boolean));
let server, browser, page;
// The lock is a polling queue shared by every lane; W1_LOCK_WAIT_MIN raises the wait when many smokes are queued.
const release = await acquireBuildLock(root, { timeoutMs: Number(process.env.W1_LOCK_WAIT_MIN || 105) * 60_000 });
const started = Date.now();

const wait = (fn, timeout = 15_000, ...args) => page.waitForFunction(fn, { timeout, polling: 'raf' }, ...args);
async function key(code, hold = 0) {
  await page.keyboard.down(code);
  if (hold) await delay(hold);
  await page.keyboard.up(code);
}

/** A fresh tab: page loads in one tab pile up (the fourth bench reload once took over 40 s to draw a frame). */
async function freshPage() {
  await page?.close();
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
}

async function stage(tier, extra = '') {
  const query = `?debug=1&trace=1&test=1&ambient=off&seed=1704${tier === 'MEDIUM' ? '' : '&quality=' + tier}${extra}`;
  await page.goto(new URL(query, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { timeout: 90_000 });
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await page.evaluate(origin => {
    window.__opencityTest.moneyFixture.grantWeapon('tern');
    window.__opencity.player.teleport({ position: origin, yaw: 0 });
    window.__opencity.player.setView(0, 0.12);
    window.__opencityTest.benchmarkContinuousRender();
  }, origin);
  await wait(() => window.__opencity.player.getPose().grounded);
  assert.equal(await page.evaluate(() => window.__opencity.getState().quality), tier);
}

/** Back to the open start point facing +Z, so each sequence is photographed in the same place (runs and strafes move). */
async function home() {
  await page.evaluate(origin => {
    window.__opencity.player.teleport({ position: origin, yaw: 0 });
    window.__opencity.player.setView(0, 0.12);
  }, origin);
  await wait(() => window.__opencity.player.getPose().grounded);
  await delay(500);
}

// Probes + four cameras from one live animation sample. The camera clones never steer the game.
async function capture(tier, name, when = 'true', timeout = 15_000) {
  const handle = await page.waitForFunction(new Function(`
    const game = window.__opencity, player = game.player, layer = player.weapon;
    if (!(${when})) return false;
    const { renderer, scene } = window.__opencityTrace;
    const character = player.character.root;
    const { position, yaw } = player.getPose();
    const [x, y, z] = position;
    const cam = game.camera.clone();
    const shots = [];
    const views = { side: -Math.PI / 2, front34: -Math.PI / 4 };
    for (const [view, a] of Object.entries(views)) {
      cam.position.set(x + Math.sin(yaw + a) * 2.7, y + 1.45, z + Math.cos(yaw + a) * 2.7);
      cam.lookAt(x, y + 1.15, z);
      renderer.render(scene, cam);
      shots.push([view, renderer.domElement.toDataURL('image/png').split(',')[1]]);
    }
    renderer.render(scene, game.camera);
    shots.push(['ots', renderer.domElement.toDataURL('image/png').split(',')[1]]);
    if (layer) {
      const o = layer.out, eye = character.localToWorld(new game.camera.position.constructor().fromArray(o.eye));
      const fp = game.camera.clone();
      fp.near = 0.02; fp.fov = 55; fp.updateProjectionMatrix();
      const ahead = game.combat.aiming ? new game.camera.position.constructor().fromArray(game.combat.aimPoint)
        : eye.clone().add(layer.world.direction.clone().multiplyScalar(5));
      fp.position.copy(eye).add(ahead.clone().sub(eye).normalize().multiplyScalar(0.03));
      fp.lookAt(ahead);
      renderer.render(scene, fp);
      shots.push(['fp', renderer.domElement.toDataURL('image/png').split(',')[1]]);
    }
    const st = game.combat.getState();
    const probe = layer && { ...st.weaponPose, weights: { ...layer.out.weights }, draw: layer.wp.state.draw, u: layer.wp.state.u,
      reload: layer.wp.state.reload.on ? layer.wp.state.reload.u : null, recoil: layer.wp.state.recoil.pitch ?? null };
    return { shots, probe, aiming: game.combat.aiming, gait: player.getPose().gait };
  `), { timeout, polling: 'raf' }).catch(async error => {
    // what the game was doing instead, so a missed state says why
    const seen = await page.evaluate(() => {
      const game = window.__opencity, layer = game.player.weapon, st = game.combat.getState();
      return { quality: game.getState().quality, selected: st.selected, drawn: st.drawn, aiming: st.aiming, weaponReady: game.player.weaponReady,
        shots: st.shots, recoil: layer?.wp.state.recoil.pitch ?? null,
        layer: layer && { draw: layer.wp.state.draw, u: layer.wp.state.u, weapon: layer.wp.weapon?.id ?? null, active: layer.active }, gait: game.player.getPose().gait };
    }).catch(() => null);
    throw new Error(`${tier} ${name}: ${error.message}; saw ${JSON.stringify(seen)}`);
  });
  const result = await handle.jsonValue();
  await handle.dispose();
  const entry = { name, probe: result.probe, aiming: result.aiming, gait: result.gait, files: [] };
  for (const [view, png] of result.shots) {
    const file = `${tier.toLowerCase()}-${name}-${view}.png`;
    await writeFile(resolve(out, file), Buffer.from(png, 'base64'));
    entry.files.push(file);
  }
  report.tiers[tier].captures.push(entry);
  return entry;
}

/** Planted-foot drift while aim-walking: per contact, the largest horizontal travel of a foot that stays on the ground. */
async function footDrift(ms) {
  return page.evaluate(ms => new Promise(done => {
    const bones = window.__opencity.player.character.humanoid.bones;
    const feet = { left: bones.leftFoot, right: bones.rightFoot }, runs = { left: [], right: [] }, cur = {};
    const v = bones.leftFoot.position.clone();
    const start = performance.now();
    let floor = Infinity, samples = [];
    function tick(now) {
      for (const side of ['left', 'right']) {
        feet[side].getWorldPosition(v);
        samples.push([side, v.x, v.y, v.z]);
        floor = Math.min(floor, v.y);
      }
      if (now - start < ms) requestAnimationFrame(tick);
      else {
        for (const [side, x, y, z] of samples) {
          if (y < floor + 0.025) {
            cur[side] ??= { x, z, max: 0, n: 0 };
            cur[side].max = Math.max(cur[side].max, Math.hypot(x - cur[side].x, z - cur[side].z));
            cur[side].n++;
          } else if (cur[side]) { if (cur[side].n > 2) runs[side].push(cur[side].max); cur[side] = null; }
        }
        for (const side of ['left', 'right']) if (cur[side]?.n > 2) runs[side].push(cur[side].max);
        const all = [...runs.left, ...runs.right];
        done({ contacts: all.length, maxDrift: all.length ? Math.max(...all) : null, runs });
      }
    }
    requestAnimationFrame(tick);
  }), ms);
}

async function firearm(tier, slot, id) {
  const want = name => !only.size || only.has(name) || only.has(`${id}-${name}`);
  await home();
  await key(`Digit${slot}`);
  // the draw: mid-way out of the holster, then in the hand at low ready
  // u > 0.3 leaves most of the draw to catch it in: a loaded machine can skip 0.3 s between two frames
  if (want('draw')) await capture(tier, `${id}-draw`, "layer && layer.wp.state.draw === 'drawing' && layer.wp.state.u > 0.3");
  await wait(() => window.__opencity.player.weaponReady && window.__opencity.player.weapon?.wp.state.draw === 'ready');
  await delay(700);
  if (want('carry')) await capture(tier, `${id}-carry`);
  // run with the weapon (real keys)
  if (want('run')) {
    await page.keyboard.down('ShiftLeft');
    await page.keyboard.down('KeyW');
    await delay(1100);
    await capture(tier, `${id}-run`, "player.getPose().gait === 'run'");
    await page.keyboard.up('KeyW');
    await page.keyboard.up('ShiftLeft');
    await delay(900);
    await home();
  }
  // aim (right mouse) and hold
  await page.mouse.down({ button: 'right' });
  await wait(() => window.__opencity.combat.aiming);
  await delay(900);
  if (want('ads')) await capture(tier, `${id}-ads`, 'layer.out.weights.ads > 0.98');
  // aim-walk: strafe left with A while aimed, measure foot drift
  if (want('strafe')) {
    await page.keyboard.down('KeyA');
    await delay(400);
    const drift = await footDrift(1600);
    await capture(tier, `${id}-strafe`);
    await page.keyboard.up('KeyA');
    report.tiers[tier][`${id}StrafeDrift`] = drift;
    await delay(700);
  }
  // fire: one click, photograph near the recoil peak, then measure the return
  if (want('fire')) {
    // the kick is above 0.6 degrees for about 0.2 s: a loaded machine can skip past it, so click again (up to 3 shots)
    for (let attempt = 1; ; attempt++) {
      await page.evaluate(() => { window.__w1Shots = window.__opencity.combat.getState().shots; });
      await page.mouse.down({ button: 'left' });
      await page.mouse.up({ button: 'left' });
      const ok = await capture(tier, `${id}-fire`, 'game.combat.getState().shots > window.__w1Shots && Math.abs(layer.wp.state.recoil.pitch ?? 0) > 0.01', 5000)
        .then(() => true, error => { if (attempt >= 3) throw error; return false; });
      if (ok) break;
      await delay(600);
    }
    // a second shot timed from the click (the photographs above take longer than the recoil does)
    await delay(900);
    const pending = page.evaluate(() => new Promise(done => {
      const layer = window.__opencity.player.weapon, shots = window.__opencity.combat.getState().shots, start = performance.now();
      let t0 = null, peak = 0, peakAt = 0;
      (function tick(now) {
        if (t0 === null && now - start > 4000) return done({ peak: 0, settle: null, shot: false });
        if (t0 === null && window.__opencity.combat.getState().shots > shots) t0 = now;
        const r = Math.abs(layer.wp.state.recoil.pitch ?? 0);
        if (t0 !== null && r > peak) { peak = r; peakAt = (now - t0) / 1000; }
        if (t0 !== null && peak > 0 && r < peak * 0.1) done({ peak, peakAt, settle: (now - t0) / 1000, aimError: layer.out.stats.aimError });
        else if (t0 !== null && now - t0 > 2000) done({ peak, peakAt, settle: null, aimError: layer.out.stats.aimError });
        else requestAnimationFrame(tick);
      })(performance.now());
    }));
    // the click after the tick loop starts, so the loop sees the shot land
    await delay(50);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    const recovery = await pending;
    report.tiers[tier][`${id}Recoil`] = recovery;
    await delay(500);
  }
  // reload (R) mid-way, still aiming
  if (want('reload')) {
    await key('KeyR');
    await capture(tier, `${id}-reload`, "layer.wp.state.reload.on && layer.wp.state.reload.u > 0.5 && layer.out.magazine.state === 'hand'");
    await wait(() => !window.__opencity.combat.reloading, 4000);
    await delay(300);
  }
  await page.mouse.up({ button: 'right' });
  await delay(600);
}

/** The reserved officers in a ring 9 m ahead of the player, alerted by the spawn's gunshot stimulus. */
async function spawnOfficers() {
  return page.evaluate(origin => {
    const ids = [];
    for (let i = 0; i < 4; i++) {
      const a = -0.55 + i * 0.37;
      const id = window.__opencityTest.moneyFixture.arrestOfficer({
        position: [origin[0] + Math.sin(a) * 9, origin[1], origin[2] + Math.cos(a) * 9], seedHeat: i === 0 });
      if (id) ids.push(id);
    }
    window.__opencityTest.benchmarkContinuousRender();
    return ids;
  }, origin);
}
const officerStats = () => page.evaluate(() => window.__opencity.combat.getState().pedestrians.officerWeapons);

async function officers(tier) {
  // a fresh page: the player's own shots above may already have police on the reserved slots
  await stage(tier);
  await key('Digit1');
  const ids = await spawnOfficers();
  const entry = report.tiers[tier].officers = { spawned: ids.length };
  await wait(() => window.__opencity.combat.getState().pedestrians.officerWeapons.held > 0, 12_000);
  // an officer that has stopped and aims at the player (the guard brain aims only while engaged and standing)
  entry.aimed = await wait(() => window.__opencity.combat.getState().pedestrians.officerWeapons.aiming.length > 0, 15_000)
    .then(() => true, () => false);
  await delay(400);
  const shot = await page.waitForFunction(needAim => {
    const game = window.__opencity, st = game.combat.getState().pedestrians.officerWeapons;
    if (!st.held || needAim && !st.aiming.length) return false;
    const { renderer, scene } = window.__opencityTrace;
    const person = window.__opencityTest.person(st.aiming[0] ?? st.ids[0]);
    const [x, y, z] = person.position, [px, , pz] = game.player.getPose().position;
    const yaw = Math.atan2(px - x, pz - z);
    const cam = game.camera.clone(), shots = [];
    for (const [view, a, r, h] of [['side', -Math.PI / 2, 2.7, 1.45], ['front34', -Math.PI / 4, 2.7, 1.45], ['behind', Math.PI * 0.92, 2.2, 1.7]]) {
      cam.position.set(x + Math.sin(yaw + a) * r, y + h, z + Math.cos(yaw + a) * r);
      if (view === 'behind') cam.lookAt(px, y + 1.2, pz); else cam.lookAt(x, y + 1.15, z);
      renderer.render(scene, cam);
      shots.push([view, renderer.domElement.toDataURL('image/png').split(',')[1]]);
    }
    renderer.render(scene, game.camera);
    shots.push(['ots', renderer.domElement.toDataURL('image/png').split(',')[1]]);
    return { shots, probe: st };
  }, { timeout: 8000, polling: 'raf' }, entry.aimed);
  const result = await shot.jsonValue();
  await shot.dispose();
  entry.probe = result.probe;
  entry.files = [];
  for (const [view, png] of result.shots) {
    const file = `${tier.toLowerCase()}-officer-aim-${view}.png`;
    await writeFile(resolve(out, file), Buffer.from(png, 'base64'));
    entry.files.push(file);
  }
  report.tiers[tier].captures.push({ name: 'officer-aim', probe: result.probe, files: entry.files });
  // worst probes over two seconds of the officers tracking the player
  entry.track = await page.evaluate(() => new Promise(done => {
    const t0 = performance.now();
    let palm = 0, blend = 0, aim = 0, fire = 0, held = 0, aimed = 0, n = 0;
    (function tick(now) {
      const st = window.__opencity.combat.getState().pedestrians.officerWeapons;
      palm = Math.max(palm, st.palmGap); blend = Math.max(blend, st.palmGapBlending); aim = Math.max(aim, st.aimErrorDeg); fire = Math.max(fire, st.firingErrorDeg); held += st.held; aimed += st.aiming.length; n++;
      if (now - t0 < 2000) requestAnimationFrame(tick);
      else done({ palmGap: palm, palmGapBlending: blend, aimErrorDeg: aim, firingErrorDeg: fire, meanHeld: held / n, meanAiming: aimed / n, frames: n });
    })(t0);
  }));
}

/** Share of all cores busy since `from` (os.cpus() times): how loaded the machine was while a bench ran. */
const cpuTimes = () => cpus().reduce((t, c) => { const all = Object.values(c.times).reduce((a, b) => a + b, 0); t.all += all; t.idle += c.times.idle; return t; }, { all: 0, idle: 0 });
const cpuBusy = from => { const to = cpuTimes(); return +(100 * (1 - (to.idle - from.idle) / Math.max(1, to.all - from.all))).toFixed(1); };

/**
 * Uncapped frame intervals over `ms` with the player aiming (right mouse held: the player's layer runs every frame; an
 * idle player holds its last pose) and the alerted officers.
 */
async function benchRun(tier, off) {
  await freshPage();
  await stage(tier, off ? '&w1=off' : '');
  // who lets go of the pointer lock (the game pauses with it): time since the stage, the caller, what is on screen
  await page.evaluate(() => {
    const log = window.__w1Unlocks = [], t0 = performance.now(), exit = document.exitPointerLock.bind(document);
    document.exitPointerLock = () => {
      log.push({ t: Math.round(performance.now() - t0), stack: (new Error().stack ?? '').split(/\n/).slice(2, 7).map(s => s.trim()).join(' < ') });
      return exit();
    };
  });
  await key('Digit1');
  // past the load-in hitches (streaming, shader warm-up) before the officers come. Four armed officers kill a standing
  // player in about 4 s of fire, and a dead player pauses the crowd: a run that waits too long times an idle scene
  await delay(6000);
  const ids = await spawnOfficers();
  // they draw, stop and aim; the window below covers them holding, aiming and firing, and ends before they can kill
  await delay(1500);
  await page.mouse.down({ button: 'right' });
  await delay(300);
  const before = await officerStats();
  // the player's layer timed in place: the in-game cost of one update on this browser's JIT
  const timed = await page.evaluate(() => {
    const wp = window.__opencity.player.weapon?.wp;
    if (!wp) return false;
    const update = wp.update, t = window.__w1Timing = { n: 0, ms: 0 };
    wp.update = (...args) => { const s = performance.now(); const r = update(...args); t.ms += performance.now() - s; t.n++; return r; };
    return true;
  });
  // the game simulates only while it is being played (pointer lock): a run without it measures an idle, paused crowd
  const probe = () => page.evaluate(() => {
    const s = window.__opencity.getState();
    return { steps: s.steps, locked: s.pointerLocked, health: s.combat.health, hidden: document.hidden };
  });
  const s0 = await probe();
  const load = cpuTimes();
  // the game renders on demand: time the frames it rendered (its frame counter moved), not the browser's rAF ticks
  const intervals = await page.evaluate(ms => new Promise(done => {
    const d = [], t0 = performance.now();
    let last = t0, seen = window.__opencity.getFrameCount();
    (function tick(now) {
      const count = window.__opencity.getFrameCount();
      if (count !== seen) { d.push(now - last); last = now; seen = count; }
      if (now - t0 < ms) requestAnimationFrame(tick); else done(d.slice(1));
    })(t0);
  }), 3000);
  const st = await officerStats();
  const s1 = await probe();
  const unlocks = await page.evaluate(() => ({ calls: window.__w1Unlocks,
    shown: [...document.querySelectorAll('body *')].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && e.children.length === 0 && e.textContent.trim())
      .map(e => e.textContent.trim().slice(0, 60)).filter((s, i, all) => all.indexOf(s) === i).slice(0, 25) }));
  await page.mouse.up({ button: 'right' });
  const timing = timed ? await page.evaluate(() => window.__w1Timing) : null;
  const sorted = intervals.slice().sort((a, b) => a - b), q = f => +sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))].toFixed(2);
  const state = await page.evaluate(() => ({ dead: window.__opencity.combat.getState().dead, health: window.__opencity.combat.getState().health }));
  return { w1: off ? 'off' : 'on', frames: intervals.length, mean: +(intervals.reduce((a, b) => a + b, 0) / intervals.length).toFixed(2),
    p50: q(0.5), p95: q(0.95), p99: q(0.99), max: +sorted.at(-1).toFixed(2), officers: ids.length, held: st.held,
    officerUpdates: st.updates - before.updates, playerUpdates: timing?.n ?? 0,
    playerUpdateUs: timing?.n ? +(timing.ms * 1000 / timing.n).toFixed(1) : null, cpuBusy: cpuBusy(load),
    steps: s1.steps - s0.steps, locked: [s0.locked, s1.locked], healthLost: s0.health - s1.health, hidden: s1.hidden,
    unlocks: s1.locked ? undefined : unlocks, ...state };
}

await mkdir(out, { recursive: true });
try {
  if (!opt['existing-dist']) await build({ root: srcRoot, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  assert.ok(existsSync(resolve(dist, 'index.html')), 'Build first');
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(opt.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: chromeArgs(),
    defaultViewport: { width: 960, height: 600, deviceScaleFactor: 1 } });
  await freshPage();
  const tiers = opt.tiers.split(',').filter(Boolean);
  // the frame-time A/B first, so it always fits in the lock hold
  if (opt.bench) {
    const tier = opt['bench-tier'] ?? tiers[0];
    report.bench = { tier, runs: [] };
    // off, on, on, off: a drift over the four runs cancels in the pairs
    for (const off of [true, false, false, true]) {
      try {
        const run = await benchRun(tier, off);
        report.bench.runs.push(run);
        // a run that did not play (the officers never moved the layer) measures nothing: fail it rather than report it
        if (!run.locked.every(Boolean) || !off && !(run.officerUpdates > 0 && run.playerUpdates > 0)) {
          report.errors.push(`bench ${run.w1}: not played (pointer lock ${run.locked}, officer updates ${run.officerUpdates}, ` +
            `player updates ${run.playerUpdates}, steps ${run.steps})`);
        }
      } catch (error) { report.errors.push(`bench ${off ? 'off' : 'on'}: ${error.message}`); }
    }
    await freshPage();
  }
  for (const tier of tiers) {
    // a tier takes about 3.5 minutes: do not start one that would hold the lock past 15
    if (tier !== tiers[0] && Date.now() - started > 10 * 60_000) { (report.skipped ??= []).push(tier); continue; }
    report.tiers[tier] = { captures: [] };
    try {
      await stage(tier);
      if (!report.renderer) {
        report.renderer = await page.evaluate(() => {
          const gl = document.querySelector('#game canvas').getContext('webgl2');
          const info = gl.getExtension('WEBGL_debug_renderer_info');
          return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
        });
        assert.ok(report.renderer && !/swiftshader|llvmpipe|basic render/i.test(report.renderer), report.renderer);
      }
      if (!opt['no-firearms']) {
        await firearm(tier, 1, 'pistol');
        await firearm(tier, 2, 'rifle');
        // holster to fists: the rifle goes back on the sling
        await key('Digit3');
        await capture(tier, 'rifle-holster', "layer && layer.wp.state.draw === 'holstering' && layer.wp.state.u < 0.55");
      }
    } catch (error) {
      // a tier that fails still leaves the others to run
      report.errors.push(`${tier}: ${error.message}`);
      // let go of whatever the failed step held, or the next tier starts with the mouse already down
      for (const button of ['left', 'right']) await page.mouse.up({ button }).catch(() => {});
      for (const code of ['KeyA', 'KeyW', 'ShiftLeft']) await page.keyboard.up(code).catch(() => {});
    }
    try { await officers(tier); } catch (error) { report.errors.push(`officers ${tier}: ${error.message}`); }
  }
  if (opt.evidence) {
    await mkdir(evidence, { recursive: true });
    const { copyFile } = await import('node:fs/promises');
    const first = Object.values(report.tiers)[0];
    for (const entry of first.captures) for (const file of entry.files) await copyFile(resolve(out, file), resolve(evidence, file));
  }
  report.passed = report.errors.length === 0;
} catch (error) {
  report.errors.push(error.stack);
  process.exitCode = 1;
} finally {
  try {
    await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
    await browser?.close();
    await server?.close();
  } finally { release(); }
}
console.log(JSON.stringify({ passed: report.passed, errors: report.errors.slice(0, 5), out }, null, 2));
// exit explicitly: on a farm runner a Chrome child outlived browser.close() and kept the process (and the runner) alive
process.exit(process.exitCode ?? 0);
