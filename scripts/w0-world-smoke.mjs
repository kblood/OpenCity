// W0 world smoke: the world-layout adapter changes nothing the player sees, and each world loads, walks and drives.
//
//   node scripts/w0-world-smoke.mjs [--world=legacy|real] [--before=<dist of master>] [--dist=dist] [--tiers=MINIMAL,LOW,MEDIUM,HIGH]
//
// Legacy (the default world): on each tier it opens three runs of this build: `legacy` (the default layout), `again` (the same,
// a second time: the run-to-run noise of each fixed view) and `solvarra` (?world=solvarra, the macro layout that holds today's
// city as its metro). The fixed shots of `solvarra` must differ from `legacy` by no more than `again` does (plus 0.5 %), and
// solvarra must load its 10 sections. With --before=<dist> the original W0 A/B runs too: `before` (that build) is the
// reference every run is compared with.
// Real (--world=real): one run per tier (?world=real): the adapter reports the real layout, the player walks and drives, and the
// three fixed views (the spawn, a downtown street, the high viewpoint, from the anchors) are kept as screenshots.
// In every run the player walks with W and drives a car with W (chase-camera screenshots); the fixed cameras are captured
// first, at noon in clear weather. Tiers above OPENCITY_MAX_TIER are skipped (capTiers). Takes the shared GPU lock
// (OPENCITY_LOCK_ROOT) and gives up after 15 minutes.
//
// SMOKE-FIX: the smoke used to need a `dist-w0-before` build of master that no checkout has, so a plain run waited 45 s
// for a page that never loaded, 16 times, and timed out. The A/B against master is now opt-in (--before); the default
// compares the layouts within this build, which is what "the adapter changes nothing" means once master has the adapter.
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
import { capTiers } from './lib/tier-cap.mjs';
import { WORLD } from './lib/world.mjs';

const arg = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const before = arg('before', null);
const dists = { after: arg('dist', process.env.OPENCITY_SMOKE_BUILD ?? 'dist'), ...(before ? { before } : {}) };
const out = resolve(arg('out', `test-results/w0-world/${WORLD}`));
const port = Number(arg('port', 5671));
const tiers = capTiers(arg('tiers', 'MINIMAL,LOW,MEDIUM,HIGH').split(','));
const executablePath = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
// [name, build, query]. The reference is the first run; `again` repeats it: its difference is the run-to-run noise floor.
const RUNS = WORLD === 'real' ? [['real', 'after', '&world=real']]
  : before ? [['before', 'before', ''], ['again', 'before', ''], ['legacy', 'after', ''], ['solvarra', 'after', '&world=solvarra']]
    : [['legacy', 'after', ''], ['again', 'after', ''], ['solvarra', 'after', '&world=solvarra']];
const REFERENCE = RUNS[0][0];
// Legacy [name, eye, target]: the plaza, a district street and the elevated highway, from fixed cameras. Real: from the anchors.
const LEGACY_VIEWS = [
  ['plaza', [19, 5, 47], [16, 32, -26]],
  ['brindle-quay', [181, 5, 1], [216, 16, 24]],
  ['outer-reach', [-43, 9.5, -294], [35, 7.8, -296]],
];
async function views(page) {
  if (WORLD !== 'real') return LEGACY_VIEWS;
  return page.evaluate(() => {
    const a = name => window.__opencityTest.anchor(name);
    const street = (name, up) => { const { position: [x, y, z], yaw } = a(name); return [[x - Math.sin(yaw) * 9, y + up, z - Math.cos(yaw) * 9], [x + Math.sin(yaw) * 20, y + 2, z + Math.cos(yaw) * 20]]; };
    const high = a('viewpoint-high');
    return [['spawn', ...street('spawn', 5)], ['downtown-street', ...street('downtown-street', 5)], ['viewpoint-high', high.position, high.look]];
  });
}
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
  for (const [view, eye, target] of await views(page)) {
    await page.evaluate(({ eye, target }) => {
      window.__opencity.player.teleport({ position: [eye[0], 0.16, eye[2]], yaw: 0 });
      window.__opencityTest.lookAt(eye, target);
    }, { eye, target });
    await delay(900);
    result.fixed[view] = await shot(view);
  }
  // SMOKE-FIX (speed): `again` is the reference loaded a second time for the fixed views' noise floor; the reference run itself walks
  // and drives the same build and world, so `again` stops here (four game loads' worth of walking and driving fewer per legacy run).
  if (name === 'again') { result.errors = errors; return result; }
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
    assert.ok(existsSync(resolve(outDir, 'index.html')), `${key} build ${outDir} has no index.html (vite build first)`);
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
        sections: r.world?.sections?.length ?? null, tilesBySection: r.world?.tilesBySection ?? null, rebases: r.world?.rebases ?? null,
        shots: Object.fromEntries(Object.entries(r.fixed).map(([view, shot]) => [view, shot.path])) };
      report.errors.push(...r.errors.map(e => `${tier} ${name}: ${e}`));
      if (name !== 'again' && !(r.walked >= 3)) report.failures.push(`${tier} ${name}: walked only ${r.walked} m`);
      if (name !== 'again' && !(r.drove >= 5)) report.failures.push(`${tier} ${name}: drove only ${r.drove} m`);
      if (name !== REFERENCE) {
        summary[name].diff = {};
        for (const view of Object.keys(r.fixed)) {
          summary[name].diff[view] = +(await diff(page, runs[REFERENCE].fixed[view].data, r.fixed[view].data)).toFixed(5);
        }
      }
    }
    // A view passes when a layout differs from the reference by no more than the reference differs from itself (plus 0.5 %).
    for (const name of Object.keys(runs).filter(name => name !== REFERENCE && name !== 'again')) {
      for (const [view, f] of Object.entries(summary[name].diff)) {
        const noise = summary.again.diff[view];
        if (f > noise + 0.005) report.failures.push(`${tier} ${name} ${view}: ${(f * 100).toFixed(2)} % of pixels differ from ${REFERENCE} (noise ${(noise * 100).toFixed(2)} %)`);
      }
    }
    if (WORLD === 'real') {
      if (runs.real.world?.name !== 'real') report.failures.push(`${tier}: ?world=real reports the ${runs.real.world?.name} layout`);
    } else {
      if (runs.legacy.world?.name !== 'legacy') report.failures.push(`${tier}: default world is ${runs.legacy.world?.name}`);
      if (runs.solvarra.world?.name !== 'solvarra' || runs.solvarra.world?.sections?.length !== 10) report.failures.push(`${tier}: ?world=solvarra did not load the 10-section layout`);
    }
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
