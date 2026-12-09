// V1 talk smoke, as the player with real keys: walk up to a person, press 7, read the answer, pick choices with 1-6
// (small talk, ask the way, ask for news), then 7 to leave. Per tier and per time of day (day 13:00, night 22:00), in the
// chosen world. Screenshots of the talk panel and captions, plus the talk log, go to test-results/v1/.
//   node scripts/gpu-run.mjs --lane=v1 -- node scripts/v1-talk-smoke.mjs --world=legacy --tiers HIGH,MEDIUM [--times day,night]
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { build, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD, placeAt, yardAt } from './lib/world.mjs';

const options = parseArgs({ options: { world: { type: 'string' }, 'existing-dist': { type: 'boolean' }, tiers: { type: 'string', default: 'HIGH,MEDIUM,LOW,MINIMAL' },
  times: { type: 'string', default: 'day,night' }, port: { type: 'string', default: '5573' } } }).values;
const root = process.cwd();
const out = resolve(root, `test-results/v1/${WORLD}`);
const dist = resolve(root, 'test-results/v1/dist');
const report = { started: new Date().toISOString(), world: WORLD, errors: [], runs: {}, checks: [] };
const HOURS = { day: 13, night: 22 };
const lockStart = Date.now();
const release = await acquireBuildLock(process.env.OPENCITY_LOCK_ROOT || root, { timeoutMs: 3 * 3600_000, pollMs: 500 });
let server, browser, page;
const sleep = ms => delay(ms);
const ev = (fn, ...args) => page.evaluate(fn, ...args);
const social = () => ev(() => window.__opencityTest.social.debug());
const pose = () => ev(() => window.__opencity.player.getPose().position);
const snap = async name => { await page.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 74 }); return `${name}.jpg`; };
const check = (ok, text) => { report.checks.push({ ok: Boolean(ok), text }); console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`); };
async function key(code, hold = 70) {
  await page.keyboard.down(code);
  await sleep(hold);
  await page.keyboard.up(code);
}
/** Frames per second over `ms`, from the game's own frame counter. */
async function fps(ms = 2000) {
  const a = await ev(() => [window.__opencity.getFrameCount(), performance.now()]);
  await sleep(ms);
  const b = await ev(() => [window.__opencity.getFrameCount(), performance.now()]);
  return Math.round((b[0] - a[0]) / ((b[1] - a[1]) / 1000) * 10) / 10;
}
const panel = () => ev(() => { const p = document.querySelector('.social-talk'); return p && !p.hidden ? p.innerText : ''; });
const captions = () => ev(() => [...document.querySelectorAll('.social-captions p')].map(p => p.innerText));

async function load(tier, hour) {
  await page.goto(new URL(`?test=1&debug=1&seed=1704&quality=${tier}&hour=${hour}&world=${WORLD}`, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0 && window.__opencityTest?.social, { timeout: WORLD === 'real' ? 240000 : 90000 });
  await page.mouse.move(640, 400);
  await page.click('#capture');
  await page.waitForFunction(() => Boolean(document.pointerLockElement));
  await page.waitForFunction(() => window.__opencity.getFrameCount() > 6);
  await page.waitForFunction(() => window.__opencityTest.social.stats()?.voices > 0, { timeout: 15000 }).catch(() => {});
}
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

/** Stand in the yard, put two people ahead (one to talk to, a bit to the right so the chase camera sees past the
 *  player; one bystander further left), and face straight ahead: the talk picks the nearest person in the front cone. */
async function stage(dz = 0) {
  await placeAt(page, 'fixture-yard', { dx: 0, dz: -2 + dz, yaw: 0 });
  await sleep(400);
  const p = await pose();
  const [, ground] = await yardAt(page, { dz: -2 + dz });   // the anchor's ground height (the pose is the eye/body height)
  const spots = [[p[0] + 1.5, ground, p[2] + 2.7], [p[0] - 2.3, ground, p[2] + 4.2]];
  const ids = await ev(spots => window.__opencityTest.meleeTargets(spots), spots);
  await sleep(700);
  await ev((position, yaw) => window.__opencity.player.teleport({ position, yaw }), [p[0], ground, p[2]], 0);
  await sleep(500);
  return ids;
}

async function talk(tier, time) {
  const name = `${tier.toLowerCase()}-${time}`;
  await ensureLock(name);
  const ids = await stage();
  const shots = [];
  const idleFps = await fps();
  await key('Digit7');
  await sleep(1700);
  let d = await social();
  const opened = d.talk.current;
  shots.push(await snap(`${name}-open`));
  const run = { ids, opened, panel: await panel(), captions: await captions(), steps: [], idleFps, talkFps: await fps() };
  console.log(`${WORLD} ${name}: ${idleFps} fps before the talk, ${run.talkFps} during it`);
  // Usually the person we placed; a passer-by who steps nearer into the front cone is a fair pick too (the talk takes the nearest one).
  run.placed = opened?.id === ids[0];
  check(opened, `${WORLD} ${name}: 7 started a talk with the person in front (${opened?.with ?? 'nobody'}, ${opened?.temperament} / ${opened?.stance}${run.placed ? '' : ', a passer-by'})`);
  const first = d.talk.history.find(h => h.talk === 'open');
  check(first && (first.open ? /^talk_/.test(first.bark) : first.bark), `${WORLD} ${name}: they answered by mood (${first?.bark}, ${first?.reason})`);
  if (opened && !opened.closing) {
    for (const choice of ['chat', 'directions', 'rumour']) {
      d = await social();
      const list = d.talk.current?.choices ?? [];
      const index = list.indexOf(choice);
      if (!d.talk.current || d.talk.current.closing || index < 0) break;
      await key(`Digit${index + 1}`);
      await sleep(1800);
      d = await social();
      const step = d.talk.history.filter(h => h.talk === choice).at(-1);
      run.steps.push({ ...step, panel: await panel() });
      if (choice !== 'directions') shots.push(await snap(`${name}-${choice}`));
    }
    run.waypoint = await ev(() => window.__opencity.navigation?.waypoint?.() ?? null);
    if (d.talk.current && !d.talk.current.closing) {
      await key('Digit7');
      await sleep(1200);
      shots.push(await snap(`${name}-bye`));
    }
    await sleep(4500);
  } else await sleep(4000);
  d = await social();
  run.shots = shots;
  run.history = d.talk.history;
  run.log = d.log.filter(x => /^talk:/.test(x.why ?? '')).slice(-14);
  run.stats = (await ev(() => window.__opencityTest.social.stats())).talk;
  report.runs[name] = run;
  check(!d.talk.current, `${WORLD} ${name}: the talk ended and the panel went away`);
  const replies = run.log.filter(x => x.speaker !== 'You');
  check(replies.length >= 1, `${WORLD} ${name}: the person's lines were spoken and captioned (${replies.map(r => r.category).join(', ')})`);
  check(replies.every(r => r.audio) || !(await ev(() => window.__opencityTest.social.stats().voices)), `${WORLD} ${name}: their lines came from the voice pack (audio)`);
  check(run.steps.length === 0 || run.steps.every(s => s.bark), `${WORLD} ${name}: every choice got an answer (${run.steps.map(s => `${s.talk}->${s.bark}`).join(', ')})`);
}

try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist'] || !existsSync(resolve(dist, 'index.html'))) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, ignoreDefaultArgs: ['--mute-audio'],
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--autoplay-policy=no-user-gesture-required'], defaultViewport: { width: 1280, height: 800 }, protocolTimeout: 300000 });
  // A fresh tab per run: reloading the real world over and over in one tab ran it out of breath by the fourth load.
  const fresh = async () => {
    await page?.close().catch(() => {});
    page = await browser.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => { report.errors.push(error.message); console.error('pageerror', error.message); });
  };
  report.gpu = null;
  for (const tier of options.tiers.split(',')) {
    for (const time of options.times.split(',')) {
      await fresh();
      await load(tier, HOURS[time]);
      report.gpu ??= await ev(() => { const c = document.createElement('canvas').getContext('webgl2'); const x = c?.getExtension('WEBGL_debug_renderer_info'); return x ? c.getParameter(x.UNMASKED_RENDERER_WEBGL) : null; });
      await talk(tier, time);
    }
  }
} catch (error) {
  report.errors.push(error.stack);
  console.error(error);
  if (page) await snap('error').catch(() => {});
} finally {
  report.lockSeconds = Math.round((Date.now() - lockStart) / 1000);
  await writeFile(`${out}/report-${options.tiers.replaceAll(',', '-')}.json`, JSON.stringify(report, null, 1));
  await browser?.close();
  await server?.close();
  await release();
  const failed = report.checks.filter(c => !c.ok).length;
  console.log(`checks ${report.checks.length - failed}/${report.checks.length}, errors ${report.errors.length}, gpu ${report.gpu}, lock ${report.lockSeconds}s -> ${out}`);
  process.exitCode = failed || report.errors.length ? 1 : 0;
}
