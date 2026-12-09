// W0 Phase 2 smoke: the world-layout adapter changes nothing the player sees.
//
//   node scripts/w0-world-smoke.mjs --before=<dist of master> --after=<dist of this branch>
//
// On each tier (MINIMAL, LOW, MEDIUM, HIGH) it opens four runs: `before` and `again` (master build, twice: the second
// measures run-to-run noise), `legacy` (this build, default world) and `solvarra` (this build, ?world=solvarra). In each run the player walks with W and drives a car with the
// W (chase-camera screenshots), then three fixed cameras are captured at noon in clear weather. The fixed
// shots of `legacy` and `solvarra` are compared pixel by pixel with `before`. The run takes the shared GPU lock
// (OPENCITY_LOCK_ROOT) and gives up after 15 minutes.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { freshPage } from './smoke-page.mjs';

const arg = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const dists = { before: arg('before', 'dist-w0-before'), after: arg('after', 'dist-w0') };
const out = resolve(arg('out', 'test-results/w0-world'));
const port = Number(arg('port', 5671));
const tiers = arg('tiers', 'MINIMAL,LOW,MEDIUM,HIGH').split(',');
const executablePath = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
// `again` repeats master: its difference from `before` is the run-to-run noise floor of each fixed view.
const RUNS = [['before', 'before', ''], ['again', 'before', ''], ['legacy', 'after', ''], ['solvarra', 'after', '&world=solvarra']];
// [name, eye, target]: the plaza, a district street and the elevated highway, from fixed cameras.
const VIEWS = [
  ['plaza', [19, 5, 47], [16, 32, -26]],
  ['brindle-quay', [181, 5, 1], [216, 16, 24]],
  ['outer-reach', [-43, 9.5, -294], [35, 7.8, -296]],
];
const report = { renderer: null, tiers: {}, errors: [], failures: [] };
const started = Date.now();
await mkdir(out, { recursive: true });
const release = await acquireBuildLock(process.cwd());
const servers = {};
let browser;

function timeLeft() {
  if (Date.now() - started > 15 * 60_000) throw new Error('w0 smoke: over the 15 minute GPU budget');
}

async function run(page, tier, name, base, query) {
  const errors = [];
  page.removeAllListeners('pageerror');
  page.removeAllListeners('console');
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 45_000 }, ...args);
  await page.goto(`${base}/?debug=1&test=1&seed=1704&hour=12&ambient=off&quality=${tier}${query}`);
  await wait(() => window.__opencity?.getFrameCount() > 0);
  const quality = await page.evaluate(() => window.__opencity.getState().quality);
  assert.equal(quality, tier);
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await page.mouse.move(640, 396);
  await page.evaluate(() => window.__opencity.waitForActivation());
  const result = { quality, world: await page.evaluate(() => window.__opencity.world?.() ?? null) };
  const pose = () => page.evaluate(() => window.__opencity.player.getPose());
  const shot = async label => {
    const path = resolve(out, `${tier}-${name}-${label}.png`);
    const data = await page.screenshot({ encoding: 'base64' });
    await writeFile(path, Buffer.from(data, 'base64'));
    return { path, data };
  };

  // Fixed cameras at noon, clear weather, first: before walking and driving, so no car, crowd or camera blend differs.
  result.fixed = {};
  const spawn = await pose();
  await page.evaluate(() => {
    const kinds = window.__opencity.weather?.kinds ?? [];
    window.__opencityTest.setEnvironment({ hour: 12, weather: kinds.includes('clear') ? 'clear' : kinds[0] });
  });
  for (const [view, eye, target] of VIEWS) {
    await page.evaluate(({ eye, target }) => {
      window.__opencity.player.teleport({ position: [eye[0], 0.16, eye[2]], yaw: 0 });
      window.__opencityTest.lookAt(eye, target);
    }, { eye, target });
    await delay(900);
    result.fixed[view] = await shot(view);
  }
  await page.evaluate(spawn => {
    window.__opencityTest.clearLookAt();
    window.__opencity.player.teleport({ position: spawn.position, yaw: spawn.yaw ?? 0 });
  }, spawn);
  await delay(600);

  // Walk as the player, from the spawn point.
  const a = await pose();
  await page.keyboard.down('w');
  await delay(2500);
  await page.keyboard.up('w');
  const b = await pose();
  result.walked = +Math.hypot(b.position[0] - a.position[0], b.position[2] - a.position[2]).toFixed(1);
  await shot('walk');

  // Drive: a car next to the player, enter with F, accelerate with W (the game's drive keys are WASD).
  const id = await page.evaluate(() => {
    const t = window.__opencityTest, p = window.__opencity.player.getPose();
    const car = t.spawnCar([p.position[0] + 2.5, 0.02, p.position[2]], { yaw: p.yaw ?? 0 });
    t.approachSeat(car, 'driver');
    return car;
  });
  await page.keyboard.press('f');
  // The animated entry (walk-up, door, sit) must finish before the pedals answer.
  await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, id);
  await delay(300);
  const c = (await page.evaluate(() => window.__opencity.getDriveState().car.position));
  await page.keyboard.down('w');
  await delay(3000);
  await page.keyboard.up('w');
  const d = (await page.evaluate(() => window.__opencity.getDriveState().car.position));
  result.drove = +Math.hypot(d[0] - c[0], d[2] - c[2]).toFixed(1);
  await shot('drive');
  await page.evaluate(() => window.__opencityTest.reset());

  result.errors = errors;
  return result;
}

// Fraction of pixels whose largest channel difference exceeds `tolerance` (compared in a page canvas).
async function diff(page, a, b, tolerance = 24) {
  return page.evaluate(async (a, b, tolerance) => {
    const load = src => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = `data:image/png;base64,${src}`; });
    const [x, y] = await Promise.all([load(a), load(b)]);
    const canvas = new OffscreenCanvas(x.width, x.height), ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(x, 0, 0); const p = ctx.getImageData(0, 0, x.width, x.height).data;
    ctx.clearRect(0, 0, x.width, x.height); ctx.drawImage(y, 0, 0); const q = ctx.getImageData(0, 0, x.width, x.height).data;
    let changed = 0;
    for (let i = 0; i < p.length; i += 4) {
      if (Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2])) > tolerance) changed++;
    }
    return changed / (p.length / 4);
  }, a, b, tolerance);
}

try {
  for (const [key, outDir] of Object.entries(dists)) {
    servers[key] = await preview({ build: { outDir }, preview: { host: '127.0.0.1', port: port + (key === 'after' ? 1 : 0), strictPort: true } });
  }
  browser = await puppeteer.launch({ executablePath, headless: true,
    args: ['--enable-gpu', '--enable-webgl', '--ignore-gpu-blocklist'], defaultViewport: { width: 1280, height: 800 } });
  const session = await browser.target().createCDPSession();
  report.renderer = (await session.send('SystemInfo.getInfo')).gpu.auxAttributes?.glRenderer;
  assert.ok(report.renderer && !/swiftshader|llvmpipe/i.test(report.renderer), `hardware WebGL (${report.renderer})`);
  let page;
  for (const tier of tiers) {
    const runs = {};
    for (const [name, build, query] of RUNS) {
      timeLeft();
      page = await freshPage(browser, page); // a new tab per load: reloading one tab keeps earlier worlds in memory
      runs[name] = await run(page, tier, name, `http://127.0.0.1:${port + (build === 'after' ? 1 : 0)}`, query);
    }
    const summary = report.tiers[tier] = {};
    for (const [name, r] of Object.entries(runs)) {
      summary[name] = { walked: r.walked, drove: r.drove, errors: r.errors, world: r.world?.name ?? null,
        sections: r.world?.sections?.length ?? null, tilesBySection: r.world?.tilesBySection ?? null, rebases: r.world?.rebases ?? null };
      report.errors.push(...r.errors.map(e => `${tier} ${name}: ${e}`));
      if (r.walked < 3) report.failures.push(`${tier} ${name}: walked only ${r.walked} m`);
      if (r.drove < 5) report.failures.push(`${tier} ${name}: drove only ${r.drove} m`);
      if (name !== 'before') {
        summary[name].diff = {};
        for (const view of Object.keys(r.fixed)) {
          summary[name].diff[view] = +(await diff(page, runs.before.fixed[view].data, r.fixed[view].data)).toFixed(5);
        }
      }
    }
    // A view passes when the build differs from master by no more than master differs from itself (plus 0.5 %).
    for (const name of ['legacy', 'solvarra']) {
      for (const [view, f] of Object.entries(summary[name].diff)) {
        const noise = summary.again.diff[view];
        if (f > noise + 0.005) report.failures.push(`${tier} ${name} ${view}: ${(f * 100).toFixed(2)} % of pixels differ from master (noise ${(noise * 100).toFixed(2)} %)`);
      }
    }
    if (runs.legacy.world?.name !== 'legacy') report.failures.push(`${tier}: default world is ${runs.legacy.world?.name}`);
    if (runs.solvarra.world?.name !== 'solvarra' || runs.solvarra.world?.sections?.length !== 10) report.failures.push(`${tier}: ?world=solvarra did not load the 10-section layout`);
    console.log(tier, JSON.stringify(summary));
  }
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.failures, []);
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const s of Object.values(servers)) await s.close();
  release();
  report.seconds = Math.round((Date.now() - started) / 1000);
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ renderer: report.renderer, seconds: report.seconds, failures: report.failures, errors: report.errors.slice(0, 10), failure: report.failure }, null, 2));
}
