// V2 social smoke, as the player with real keys: greet / compliment / insult (4 / 5 / 6), overhear a conversation and
// linger until told off, follow a walker until they react, yell from a car, walk past people armed and unarmed, and fire
// a gun (panic barks, the police call). Screenshots of the captions and the bark log go to test-results/v2/.
//   OPENCITY_SMOKE_GPU=1 OPENCITY_LOCK_ROOT=<repo> node scripts/v2-social-smoke.mjs [--existing-dist] [--tiers HIGH,MEDIUM,LOW,MINIMAL]
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { freshPage } from './lib/fresh-page.mjs';
import { capTiers } from './lib/tier-cap.mjs';
import { build, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD } from './lib/world.mjs';

const options = parseArgs({ options: { world: { type: 'string' }, 'existing-dist': { type: 'boolean' }, tiers: { type: 'string', default: 'HIGH,MEDIUM,LOW,MINIMAL' },
  only: { type: 'string' }, port: { type: 'string', default: '5571' } } }).values;
const root = process.cwd();
const out = resolve(root, 'test-results/v2');
const dist = resolve(root, 'test-results/v2/dist');
const report = { started: new Date().toISOString(), errors: [], scenarios: {}, tiers: {}, checks: [] };
const only = options.only ? new Set(options.only.split(',')) : null;
const want = name => !only || only.has(name);
const lockStart = Date.now();
const release = await acquireBuildLock(process.env.OPENCITY_LOCK_ROOT || root, { timeoutMs: 3 * 3600_000, pollMs: 500 });
let server, browser, page;
const sleep = ms => delay(ms);
const ev = (fn, ...args) => page.evaluate(fn, ...args);
const social = () => ev(() => window.__opencityTest.social.debug());
const stats = () => ev(() => window.__opencityTest.social.stats());
const pose = () => ev(() => window.__opencity.player.getPose().position);
const snap = async name => { await page.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 72 }); return `${name}.jpg`; };
const check = (ok, text) => { report.checks.push({ ok: Boolean(ok), text }); console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`); };
const yawTo = (from, to) => Math.atan2(to[0] - from[0], to[2] - from[2]);
async function face(point) {
  const p = await pose();
  await ev((position, yaw) => window.__opencity.player.teleport({ position, yaw }), [p[0], p[1] - 0.9, p[2]], yawTo(p, point));
}
async function teleport(position, yaw = 0) {
  await ev((position, yaw) => window.__opencity.player.teleport({ position, yaw }), position, yaw);
  await sleep(300);
}
async function key(code, hold = 60) {
  await page.keyboard.down(code);
  await sleep(hold);
  await page.keyboard.up(code);
}
const since = async t => (await social()).log.filter(entry => entry.t >= t);
const time = () => ev(() => window.__opencityTest.social.stats().time);

// One game load per tab (scripts/lib/fresh-page.mjs): a reload in the same tab kept every earlier document's wasm and buffers, and
// the fourth load (MEDIUM, after three HIGH loads) no longer reached its first frame inside 60 s (5090, master).
const watch = tab => {
  tab.setDefaultTimeout(20000);
  tab.on('pageerror', error => { report.errors.push(error.message); console.error('pageerror', error.message); });
};
async function load(tier, extra = '') {
  page = await freshPage(browser, page, watch);
  await page.goto(new URL(`?test=1&debug=1&seed=1704&quality=${tier}${extra}&world=${WORLD}`, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0 && window.__opencityTest?.social, { timeout: 60000 });
  await page.mouse.move(640, 400);
  await page.click('#capture');
  await page.waitForFunction(() => Boolean(document.pointerLockElement));
  await page.waitForFunction(() => window.__opencity.getFrameCount() > 6);
  await page.waitForFunction(() => window.__opencityTest.social.stats()?.voices > 0, { timeout: 15000 }).catch(() => {});
}
// Headless Chrome sometimes drops pointer lock (the game then pauses behind "Click to look around"); take it back with a
// real click at the centre before each scenario, and count the losses in the report.
async function ensureLock(where) {
  if (await ev(() => Boolean(document.pointerLockElement))) return;
  report.lockLosses = [...(report.lockLosses ?? []), where];
  await page.mouse.move(640, 400);
  const capture = await page.$('#capture');
  if (capture && await capture.isVisible()) await capture.click();
  else await page.mouse.click(640, 400);
  await page.waitForFunction(() => Boolean(document.pointerLockElement), { timeout: 5000 }).catch(() => {});
  await sleep(400);
}
// SMOKE-FIX: the stage is the `plaza-centre` anchor (city/anchors.js). `__opencityTest.plaza()` is the legacy plaza block centre
// and, in the real world, the player's spawn on a downtown kerb: there the conversing pair (6 m off it) stood in the
// carriageway. In the legacy world the anchor is the same point.
const stage = () => ev(() => window.__opencityTest.anchor('plaza-centre').position);
async function people(radius = 30) {
  const p = await pose();
  const list = await ev(() => window.__opencityTest.pedestrians().actors.filter(a => a.visible && !a.expired && a.health > 0));
  return list.map(a => ({ ...a, d: Math.hypot(a.simPosition[0] - p[0], a.simPosition[2] - p[2]) })).filter(a => a.d < radius).sort((a, b) => a.d - b.d);
}

async function verbs(tier, full) {
  const plaza = await stage();
  await teleport(plaza, 0);
  const spots = [[plaza[0], plaza[1], plaza[2] + 2.4], [plaza[0] + 2.6, plaza[1], plaza[2] + 1.6], [plaza[0] - 2.6, plaza[1], plaza[2] + 1.6]];
  const ids = await ev(spots => window.__opencityTest.meleeTargets(spots), spots);
  await sleep(900);
  const shots = [];
  const sequence = full ? [['Digit4', 'greet'], ['Digit5', 'compliment'], ['Digit6', 'insult'], ['Digit6', 'insult'], ['Digit6', 'insult']] : [['Digit4', 'greet'], ['Digit6', 'insult']];
  for (const [i, spot] of spots.entries()) {
    if (!full && i) break;
    await face(spot);
    await sleep(250);
    for (const [code, verb] of sequence) {
      await key(code);
      await sleep(1250);
      if (verb !== 'insult' || full) shots.push(await snap(`${tier.toLowerCase()}-verb-${i}-${verb}-${shots.length}`));
      await sleep(900);
    }
  }
  const debug = await social();
  const done = debug.interactions.filter(x => x.verb);
  report.scenarios[`verbs-${tier}`] = { ids, interactions: done, log: debug.log.slice(-30), shots, people: debug.people.filter(p => ids.includes(p.id)) };
  check(done.length >= sequence.length && done.every(x => x.target && x.outcome), `${tier}: every verb reached a faced person and got an outcome`);
  check(debug.log.some(x => x.speaker === 'You') && debug.log.some(x => x.speaker !== 'You'), `${tier}: the player's line and a reply were barked and captioned`);
}

async function conversation() {
  await ensureLock('conversation');
  const plaza = await stage();
  const a = [plaza[0] + 6, plaza[1], plaza[2] - 6], b = [plaza[0] + 7.3, plaza[1], plaza[2] - 6];
  const ids = await ev(spots => window.__opencityTest.meleeTargets(spots), [a, b]);
  await ev(ids => window.__opencityTest.social.converse(ids[0], ids[1]), ids);
  // SMOKE-FIX: the walk up starts 12 m short of the pair on the open plaza side (-z) and heads +z. From the old start, 12 m on
  // the +z side, the player stood inside the plaza row (its shopfront is 1.6 m past the anchor in the legacy world) and
  // walked into the glass, 8 m short of the pair, so "mind your business" never came.
  await teleport([plaza[0] + 6.6, plaza[1], plaza[2] - 18], 0);
  await sleep(1200);
  const far = await snap('conversation-far');
  // Walk up with real keys until within earshot and close; then stand there.
  await page.keyboard.down('KeyW');
  const t0 = Date.now();
  while (Date.now() - t0 < 9000) {
    const p = await pose();
    if (Math.hypot(p[0] - (a[0] + b[0]) / 2, p[2] - (a[2] - 1)) < 2.6) break;
    await sleep(80);
  }
  await page.keyboard.up('KeyW');
  await sleep(2500);
  const overhear = await snap('conversation-overheard');
  let warned = null;
  const t1 = Date.now();
  while (Date.now() - t1 < 12000 && !warned) {
    warned = (await social()).interactions.find(x => x.event === 'mind_your_business');
    await sleep(200);
  }
  await sleep(700);
  const told = await snap('conversation-mind-your-business');
  let left = null;
  const t2 = Date.now();
  while (Date.now() - t2 < 9000 && !left) {
    left = (await social()).interactions.find(x => x.event === 'leave' || x.event === 'confront');
    await sleep(250);
  }
  const debug = await social();
  report.scenarios.conversation = { ids, warned, left, shots: [far, overhear, told], log: debug.log.filter(x => x.category === 'smalltalk' || x.category === 'mind_your_business' || x.category === 'threaten') };
  check(debug.log.some(x => x.category === 'smalltalk'), 'conversation: smalltalk lines overheard (captioned)');
  check(warned, 'conversation: lingering got "mind your business"');
  check(left, 'conversation: lingering longer broke it up (leave or confront)');
}

async function follow() {
  await ensureLock('follow');
  // Find a walker and follow them with real keys (W), turning the view toward a point behind them.
  // SMOKE-FIX: the nearest drawn walker, not only one within 40 m (the player is then put 5 m behind them, wherever they are).
  // Walkers keep to the sidewalk walk graph, which in the real world passes no nearer than 31 m to the plaza-centre stage, so
  // no walker was within 40 m there ("follow: found a walker"). In the legacy world the walks pass 17 m from the plaza and
  // the nearest walker is the one picked before. (Starting from the spawn pavement instead made the real crowd, which had
  // drifted to the plaza with the player, too far, and changed the legacy walker.)
  let target = null;
  for (let attempt = 0; attempt < 12 && !target; attempt++) {
    target = (await people(150)).find(a => !a.police && a.mode === 'wander' && a.speed > 0.6 && a.d > 4);
    if (!target) await sleep(500);
  }
  if (!target) { check(false, 'follow: found a walker'); return; }
  let last = target.simPosition;
  await sleep(400);
  const read = async () => (await ev(id => window.__opencityTest.pedestrians().actors.find(a => a.id === id), target.id));
  let me = await read();
  const dir = [me.simPosition[0] - last[0], me.simPosition[2] - last[2]];
  const len = Math.hypot(...dir) || 1;
  await teleport([me.simPosition[0] - dir[0] / len * 5, me.simPosition[1], me.simPosition[2] - dir[1] / len * 5], Math.atan2(dir[0], dir[1]));
  const phases = [];
  const t0 = Date.now();
  let walking = false, view = NaN;
  const shots = [];
  while (Date.now() - t0 < 40000) {
    me = await read();
    if (!me || me.health <= 0) break;
    const p = await pose();
    const d = Math.hypot(me.simPosition[0] - p[0], me.simPosition[2] - p[2]);
    const yaw = Math.atan2(me.simPosition[0] - p[0], me.simPosition[2] - p[2]);
    if (!(Math.abs(Math.atan2(Math.sin(yaw - view), Math.cos(yaw - view))) <= 0.35)) { await face(me.simPosition); view = yaw; }
    const go = d > 3.6;
    if (go && !walking) await ensureLock('follow-walk');
    if (go !== walking) { walking = go; if (go) await page.keyboard.down('KeyW'); else await page.keyboard.up('KeyW'); }
    const debug = await social();
    const mine = debug.interactions.filter(x => x.follow);
    for (const x of mine) if (!phases.some(y => y.t === x.t)) { phases.push(x); shots.push(await snap(`follow-${x.follow}`)); }
    if (phases.some(x => x.follow === 'react')) break;
    if (d > 25) break;
    await sleep(120);
  }
  if (walking) await page.keyboard.up('KeyW');
  await sleep(1200);
  shots.push(await snap('follow-after'));
  const debug = await social();
  report.scenarios.follow = { target: target.id, phases, shots, log: debug.log.filter(x => x.why === 'followed' || x.category === 'call_police') };
  check(phases.some(x => x.follow === 'uneasy'), 'follow: the walker grew uneasy (suspicious remark, faster walk)');
  const react = phases.find(x => x.follow === 'react');
  check(react, 'follow: the walker reacted (confront, flee or call the police)');
  check(react && debug.log.some(x => x.why === 'followed' && x.t >= react.t - 0.1), 'follow: the reaction was said out loud');
}

async function armedWalk() {
  await ensureLock('armedWalk');
  const result = {};
  for (const armed of [false, true]) {
    if (armed) {
      await key('Digit1');
      await sleep(600);
    }
    const t = await time();
    // Walk along the plaza through people with real keys.
    const plaza = await stage();
    // SMOKE-FIX: two people stand beside the walk (on the open -z side, clear of the legacy plaza row 1.6 m past the anchor).
    // The walk used to pass whoever was left on the plaza, in practice the conversing pair from the conversation scenario; the
    // car yell's bystander now takes one of those fixture slots, and walkers keep 17 m (legacy) to 31 m (real) off the plaza.
    await ev(spots => window.__opencityTest.meleeTargets(spots), [[plaza[0] - 10, plaza[1], plaza[2] - 2.2], [plaza[0] - 6, plaza[1], plaza[2] - 3.4]]);
    await sleep(400);
    await teleport([plaza[0] - 14, plaza[1], plaza[2]], Math.PI / 2);
    await page.keyboard.down('KeyW');
    await sleep(6500);
    await page.keyboard.up('KeyW');
    await sleep(800);
    const shot = await snap(armed ? 'walk-armed' : 'walk-unarmed');
    const log = await since(t);
    const reactions = (await social()).interactions.filter(x => x.witness && x.t >= t);
    result[armed ? 'armed' : 'unarmed'] = { log, reactions, shot, weapon: await ev(() => window.__opencity.combat.getState().selected) };
  }
  report.scenarios.armedWalk = result;
  const reacted = [...result.armed.log.filter(x => ['weapon', 'aim'].includes(x.why)), ...result.armed.reactions.filter(x => ['weapon', 'aim'].includes(x.stimulus))];
  check(result.armed.weapon !== 'fists', 'armed walk: a weapon was drawn');
  check(reacted.length > 0, 'armed walk: people reacted to the weapon (comments, stepping aside, fleeing)');
  check(!result.unarmed.reactions.some(x => ['flee', 'cower', 'call_police'].includes(x.witness)), 'unarmed walk: nobody panicked at an unarmed stranger');
}

async function gunfire() {
  await ensureLock('gunfire');
  const t = await time();
  const p = await pose();
  await page.mouse.down({ button: 'right' });
  await ev(point => window.__opencityTest.aimAt(point), [p[0] + 3, p[1] + 9, p[2] + 8]);
  await sleep(300);
  for (let i = 0; i < 3; i++) { await page.mouse.down(); await sleep(70); await page.mouse.up(); await sleep(260); }
  await page.mouse.up({ button: 'right' });
  await sleep(900);
  const panic = await snap('gunfire-panic');
  let called = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 9000 && !called.length) {
    called = (await since(t)).filter(x => x.category === 'call_police');
    await sleep(300);
  }
  const call = await snap('gunfire-call-police');
  const log = await since(t);
  const wanted = await ev(() => window.__opencityTest.wanted());
  report.scenarios.gunfire = { log, shots: [panic, call], wanted: { stars: wanted.stars, heat: wanted.heat } };
  check(log.some(x => x.category === 'gunfire_panic'), 'gunfire: panic barks');
  check(called.length > 0, 'gunfire: a witness called the police (bark at the report)');
}

async function carYell() {
  await ensureLock('carYell');
  const state = await ev(() => window.__opencity.getState());
  const car = state.vehicles?.cars?.[0];
  if (!car) { check(false, 'car yell: a car to drive'); return; }
  await ev(id => window.__opencityTest.approachSeat(id, 'driver'), car.id);
  const door = await pose();
  await page.waitForFunction(() => !document.getElementById('vehicle-prompt').hidden, { timeout: 15000 }).catch(() => {});
  await key('KeyF');
  await page.waitForFunction(id => window.__opencity.getDriveState().car?.id === id, { timeout: 15000 }, car.id);
  await sleep(800);
  const t = await time();
  await page.keyboard.down('KeyW');
  await sleep(1400);
  await page.keyboard.up('KeyW');
  await key('Space', 900);
  // SMOKE-FIX: a pedestrian stands where the player got in, a few metres behind the car (a yell reaches 14 m). Whether a
  // walker or another car's driver happened to be in range of car 0 was chance: legacy passed once and failed once with
  // nobody there.
  const [bystander] = await ev(spots => window.__opencityTest.meleeTargets(spots), [[door[0], door[1] - 0.9, door[2]]]);
  await sleep(600);
  const shots = [];
  for (const [code, name] of [['Digit4', 'greet'], ['Digit6', 'insult'], ['Digit6', 'insult2'], ['Digit5', 'compliment']]) {
    await key(code);
    await sleep(1300);
    shots.push(await snap(`car-${name}`));
    await sleep(700);
  }
  const debug = await social();
  const yells = debug.interactions.filter(x => x.verb && x.inVehicle);
  const at = await pose();
  report.scenarios.carYell = { yells, log: await since(t), shots, bystander, bystanderDistance: +Math.hypot(at[0] - door[0], at[2] - door[2]).toFixed(1) };
  check(yells.length >= 4, 'car yell: every key yelled from the car');
  check(yells.some(x => x.target), 'car yell: a pedestrian or driver within range answered');
  await key('KeyF');
  await sleep(1500);
}

// The social job's real rate while the game runs (pointer locked, so the sim is active): ticks per wall second against
// the tier's target, beside every other scheduler job, so a starved job would show here.
const SOCIAL_HZ = { HIGH: 10, MEDIUM: 8, LOW: 6, MINIMAL: 5 };
async function rate(tier, seconds = 5) {
  await ensureLock(`rate ${tier}`);
  const read = () => ev(() => { const state = window.__opencity.getState();
    return { wall: performance.now(), sim: state.simulation, frames: window.__opencity.getFrameCount(), deaths: state.combat.deaths,
      dead: state.combat.dead, locked: Boolean(document.pointerLockElement) }; });
  const a = await read();
  await sleep(seconds * 1000);
  const b = await read();
  const s = (b.wall - a.wall) / 1000;
  const jobs = Object.fromEntries(Object.entries(b.sim.tasks).map(([id, t]) => {
    const p = a.sim.tasks[id] ?? { calls: 0, ms: 0 };
    const calls = t.calls - p.calls;
    return [id, { hz: +(calls / s).toFixed(2), msPerCall: calls ? +((t.ms - p.ms) / calls).toFixed(3) : 0 }];
  }));
  const result = { died: b.deaths !== a.deaths || b.dead, lockedAtEnd: b.locked, seconds: +s.toFixed(2), fps: +((b.frames - a.frames) / s).toFixed(1), schedulerTicksPerSecond: +((b.sim.ticks - a.sim.ticks) / s).toFixed(1), jobs };
  (report.rates ??= {})[tier] = result;
  const hz = jobs.social?.hz ?? 0;
  // parked-cars runs at a fixed 10 Hz while the city is active: when the whole frame loop slows (a loaded machine), every
  // job drops together, so social is judged against its own target OR against that peer's share (not starved by others).
  const share = hz / SOCIAL_HZ[tier], peer = (jobs['parked-cars']?.hz ?? 0) / 10;
  result.socialShare = +share.toFixed(2);
  result.peerShare = +peer.toFixed(2);
  console.log(`rate ${tier}: social ${hz} Hz (target ${SOCIAL_HZ[tier]}), peer share ${result.peerShare}, fps ${result.fps}, jobs ${JSON.stringify(jobs)}`);
  check(share >= 0.8 || share >= peer * 0.8, `${tier}: the social job keeps its rate while playing (${hz} of ${SOCIAL_HZ[tier]} Hz; parked-cars at ${result.peerShare} of its rate)`);
}

try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist'] || !existsSync(resolve(dist, 'index.html'))) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, ignoreDefaultArgs: ['--mute-audio'],
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--autoplay-policy=no-user-gesture-required'], defaultViewport: { width: 1280, height: 800 } });
  const tiers = capTiers(options.tiers.split(','));
  for (const tier of tiers) {
    await load(tier);
    const full = tier === tiers[0];
    if (want('verbs')) await verbs(tier, full);
    report.tiers[tier] = await stats();
    // Measure the rate on a fresh page: the verbs leave insulted people fighting the player, and a knocked-down player
    // pauses the sim (the job is meant to stop then).
    if (want('rate')) { if (want('verbs')) await load(tier); await rate(tier); }
    if (!full) continue;
    // The full verb run ends with three insulted people fighting the player; start the rest from a fresh page.
    if (want('verbs')) await load(tier);
    if (want('conversation')) await conversation();
    if (want('follow')) await follow();
    if (want('car')) await carYell();
    if (want('armed')) await armedWalk();
    if (want('gunfire')) await gunfire();
    report.final = { stats: await stats(), debug: await social() };
  }
} catch (error) {
  report.errors.push(error.stack);
  console.error(error);
  if (page) await snap('error').catch(() => {});
} finally {
  report.lockSeconds = Math.round((Date.now() - lockStart) / 1000);
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1));
  await browser?.close();
  await server?.close();
  await release();
  const failed = report.checks.filter(c => !c.ok).length;
  console.log(`checks ${report.checks.length - failed}/${report.checks.length}, errors ${report.errors.length}, lock ${report.lockSeconds}s -> ${out}/report.json`);
  process.exitCode = failed || report.errors.length ? 1 : 0;
}
