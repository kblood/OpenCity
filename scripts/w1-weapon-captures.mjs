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
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { build, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';

const { values: opt } = parseArgs({ options: {
  'existing-dist': { type: 'boolean' }, tiers: { type: 'string', default: 'MEDIUM' }, evidence: { type: 'boolean' },
  out: { type: 'string', default: 'test-results/w1/captures' }, port: { type: 'string', default: '5613' },
  only: { type: 'string', default: '' }, bench: { type: 'boolean' }, 'no-firearms': { type: 'boolean' },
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

const wait = (fn, timeout = 8000, ...args) => page.waitForFunction(fn, { timeout, polling: 'raf' }, ...args);
async function key(code, hold = 0) {
  await page.keyboard.down(code);
  if (hold) await delay(hold);
  await page.keyboard.up(code);
}

async function stage(tier, extra = '') {
  const query = `?debug=1&trace=1&test=1&ambient=off&seed=1704${tier === 'MEDIUM' ? '' : '&quality=' + tier}${extra}`;
  await page.goto(new URL(query, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { timeout: 40_000 });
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

// Probes + four cameras from one live animation sample. The camera clones never steer the game.
async function capture(tier, name, when = 'true') {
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
  `), { timeout: 8000, polling: 'raf' });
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
  await key(`Digit${slot}`);
  // the draw: mid-way out of the holster, then in the hand at low ready
  if (want('draw')) await capture(tier, `${id}-draw`, "layer && layer.wp.state.draw === 'drawing' && layer.wp.state.u > 0.45");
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
    await page.evaluate(() => { window.__w1Shots = window.__opencity.combat.getState().shots; });
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    await capture(tier, `${id}-fire`, 'game.combat.getState().shots > window.__w1Shots && Math.abs(layer.wp.state.recoil.pitch ?? 0) > 0.01');
    const recovery = await page.evaluate(() => new Promise(done => {
      const t0 = performance.now(), layer = window.__opencity.player.weapon;
      let peak = 0;
      (function tick(now) {
        const r = Math.abs(layer.wp.state.recoil.pitch ?? 0);
        peak = Math.max(peak, r);
        if (r < peak * 0.1 && now - t0 > 50) done({ peak, settle: (now - t0) / 1000, aimError: layer.out.stats.aimError });
        else if (now - t0 > 2000) done({ peak, settle: null, aimError: layer.out.stats.aimError });
        else requestAnimationFrame(tick);
      })(t0);
    }));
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
  const ids = await spawnOfficers();
  const entry = report.tiers[tier].officers = { spawned: ids.length };
  await wait(() => window.__opencity.combat.getState().pedestrians.officerWeapons.held > 0, 12_000);
  await delay(1500);
  const shot = await page.waitForFunction(() => {
    const game = window.__opencity, st = game.combat.getState().pedestrians.officerWeapons;
    if (!st.held) return false;
    const { renderer, scene } = window.__opencityTrace;
    const person = window.__opencityTest.person(st.ids[0]);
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
  }, { timeout: 8000, polling: 'raf' });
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
    let palm = 0, aim = 0, held = 0, n = 0;
    (function tick(now) {
      const st = window.__opencity.combat.getState().pedestrians.officerWeapons;
      palm = Math.max(palm, st.palmGap); aim = Math.max(aim, st.aimErrorDeg); held += st.held; n++;
      if (now - t0 < 2000) requestAnimationFrame(tick); else done({ palmGap: palm, aimErrorDeg: aim, meanHeld: held / n, frames: n });
    })(t0);
  }));
}

/** Uncapped frame intervals over `ms` with the armed player and the alerted officers. */
async function benchRun(tier, off) {
  await stage(tier, off ? '&w1=off' : '');
  await key('Digit1');
  const ids = await spawnOfficers();
  await delay(3500);
  await officerStats();
  const intervals = await page.evaluate(ms => new Promise(done => {
    const d = [], t0 = performance.now();
    let last = t0;
    (function tick(now) { d.push(now - last); last = now; if (now - t0 < ms) requestAnimationFrame(tick); else done(d.slice(1)); })(t0);
  }), 6000);
  const st = await officerStats();
  const sorted = intervals.slice().sort((a, b) => a - b), q = f => +sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))].toFixed(2);
  const state = await page.evaluate(() => ({ dead: window.__opencity.combat.getState().dead, health: window.__opencity.combat.getState().health }));
  return { w1: off ? 'off' : 'on', frames: intervals.length, mean: +(intervals.reduce((a, b) => a + b, 0) / intervals.length).toFixed(2),
    p50: q(0.5), p95: q(0.95), p99: q(0.99), max: +sorted.at(-1).toFixed(2), officers: ids.length, held: st.held, layerUpdates: st.updates, ...state };
}

await mkdir(out, { recursive: true });
try {
  if (!opt['existing-dist']) await build({ root: srcRoot, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  assert.ok(existsSync(resolve(dist, 'index.html')), 'Build first');
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(opt.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--disable-gpu-vsync', '--disable-frame-rate-limit'],
    defaultViewport: { width: 960, height: 600, deviceScaleFactor: 1 } });
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  for (const tier of opt.tiers.split(',')) {
    report.tiers[tier] = { captures: [] };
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
    try { await officers(tier); } catch (error) { report.errors.push(`officers ${tier}: ${error.message}`); }
    if (Date.now() - started > 12 * 60_000) { report.errors.push('stopped early: lock budget'); break; }
  }
  if (opt.bench && Date.now() - started < 12 * 60_000) {
    const tier = opt.tiers.split(',')[0];
    report.bench = { tier, runs: [] };
    for (const off of [true, false, true, false]) report.bench.runs.push(await benchRun(tier, off));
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
