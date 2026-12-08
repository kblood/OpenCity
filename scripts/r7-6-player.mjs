// R7-6 businesses and sites, verified as the player in ?world=real: walk into the plaza row's market, armory, barber and
// outfitter with real keys, open each shop (J) and buy something; then photograph the other sites with the chase camera.
//
//   node scripts/gpu-run.mjs --lane=r7-6 -- node scripts/r7-6-player.mjs
//   node scripts/gpu-run.mjs --lane=r7-6 -- node scripts/r7-6-player.mjs --tiers high --hours 14 --out test-results/r7-6/x
//
// Per tier and hour (14:00, 21:30): for each shop teleport to the pavement in front of its door, hold W until the shop prompt names
// it, photograph the chase camera, press J, photograph the dialog, buy the first affordable item, leave. Then a chase-camera
// shot at every other site (gas station, motel, parking garage, lock-ups, high street, a suburb lanai). Report: out/player.json.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { build, preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';
import './lib/polling-floor.mjs';
import { generateRealCity } from '../src/game/city/real-city.js';
import { PLAZA } from '../src/game/city/real-slots.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, hours: { type: 'string', default: '14,21.5' },
  'existing-dist': { type: 'boolean' }, port: { type: 'string', default: '5776' }, 'no-shops': { type: 'boolean' },
  out: { type: 'string', default: 'test-results/r7-6/player' }, width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' },
} }).values;
const tiers = options.tiers.toUpperCase().split(',');
const hours = options.hours.split(',').map(Number);
const out = resolve(root, options.out);
const dist = resolve(root, 'node_modules/.cache/r7-6-dist');
const width = Number(options.width), height = Number(options.height);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

const city = generateRealCity();
const origins = city.economy.locations;
const siteById = id => city.sites.find(s => s.site.request === id);
/** Lot-local point to world (world = lot + Ry(yaw) * local) and a pose standing there, looking at the lot origin's side. */
const world = (lot, [lx, lz]) => [lot.x + lx * Math.cos(lot.yaw) + lz * Math.sin(lot.yaw), 0.16, lot.z - lx * Math.sin(lot.yaw) + lz * Math.cos(lot.yaw)];
const faceTo = (from, to) => Math.atan2(to[0] - from[0], to[2] - from[2]);
/** On the street side of the lot (lot +z), just past its edge, looking back at the site. */
const frontOf = site => {
  const p = world(site.lot, [0, site.footprint.depth / 2 + 3]), c = [site.lot.x, 0, site.lot.z];
  return { position: p, yaw: faceTo(p, c) };
};
/** In the back garden of a house, looking at its lanai. */
const backOf = site => {
  const p = world(site.lot, [0, -14]);
  return { position: p, yaw: faceTo(p, [site.lot.x, 0, site.lot.z]) };
};
const siteSpots = ['heron-fuel', 'sawgrass-motel', 'ledger-parking', 'cinder-lockups', 'high-street', 'service-row', 'wren-garage', 'cinder-warehouse'].map(id => [id, siteById(id)]).filter(([, s]) => s);
const lanai = city.sites.find(s => s.site.archetype === 'house-real' && s.site.district === 'suburb');
const report = { query: 'world=real', runs: [] };
let server, browser;
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000,
    defaultViewport: { width, height }, args: chromeArgs() });
  for (const tier of tiers) for (const hour of hours) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const run = { tier, hour, shots: [], shops: [], errors: [] };
    page.on('pageerror', error => { run.errors.push(error.stack ?? error.message); console.log('  [pageerror]', (error.stack ?? error.message).slice(0, 600)); });
    page.on('console', message => { if (message.type() === 'error') { run.errors.push(message.text()); console.log('  [console.error]', message.text().slice(0, 400)); } });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', world: 'real', quality: tier, hour: String(hour), daySeconds: '1e15', tips: 'off' });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, timeout = 30_000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args);
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, 150_000);
    await page.evaluate(() => window.__opencity.waitForActivation());
    const frames = async n => { const f = await page.evaluate(() => window.__opencity.getFrameCount()); await wait((f, n) => window.__opencity.getFrameCount() >= f + n, 30_000, f, n); };
    const place = async ({ position, yaw }) => { await page.evaluate((position, yaw) => window.__opencity.player.teleport({ position, yaw }), position, yaw); await frames(6); };
    const label = hour < 18 ? 'day' : 'night';
    const snap = async name => {
      await delay(500);
      const state = await page.evaluate(() => { const { calls, triangles } = window.__opencity.getState(); return { calls, triangles, heap: performance.memory?.usedJSHeapSize ?? null, at: window.__opencity.player.getPose()?.position ?? null }; });
      const file = `${tier.toLowerCase()}-${label}-${name}.png`;
      await page.screenshot({ path: resolve(out, file) });
      run.shots.push({ name, file, ...state });
      console.log(tier, hour, name, JSON.stringify({ calls: state.calls }));
    };
    await page.click('#capture');
    await wait(() => document.pointerLockElement, 10_000);
    await page.mouse.move(width / 2, height / 2);
    await page.evaluate(() => window.__opencityTest.moneyFixture.grantCash(3000));
    const cash = () => page.evaluate(() => window.__opencity.economy.cash);
    const hold = async (code, check, ...args) => {
      await page.keyboard.down(code);
      try { await wait(check, 12_000, ...args); } catch { run.errors.push(`timed out walking (${code})`); } finally { await page.keyboard.up(code); }
    };

    await place({ position: [origins.store[0], 0.16, origins.store[2] - 22], yaw: 0 });
    await delay(3000);
    if (!options['no-shops']) for (const unit of PLAZA.units) {
      const o = origins[unit.id], rec = { id: unit.id, name: unit.name };
      // street side is world -z of the origin: the row's face is 3.4 m in front of it
      const closed = unit.id === 'armory' && hour >= 21;      // Latch & Lead keeps shop hours (B9 sites: OPEN_HOUR to CLOSE_HOUR)
      await place({ position: [o[0], 0.16, o[2] - 9], yaw: 0 });
      await hold('KeyW', (name, z) => document.querySelector('.wallet-prompt')?.textContent.includes(name) || window.__opencity.player.getPose().position[2] > z, unit.name, o[2] - 1.2);
      await wait(name => document.querySelector('.wallet-prompt')?.textContent.includes(name), 4000, unit.name).catch(() => {});
      if (closed) run.errors = run.errors.filter(e => !e.startsWith('timed out walking'));
      rec.prompt = await page.$eval('.wallet-prompt', n => n.textContent).catch(() => '');
      rec.promptOk = rec.prompt.includes(unit.name);
      rec.closedAtNight = closed;
      if (closed) { await snap(`${unit.id}-closed`); run.shops.push(rec); continue; }
      if (!rec.promptOk) run.errors.push(`${unit.id}: no prompt at the counter ("${rec.prompt}")`);
      await snap(`${unit.id}-inside`);
      await page.evaluate(() => window.__opencityTest.moneyFixture.hurt(30)).catch(() => {});
      const before = await cash();
      await page.keyboard.press('KeyJ');
      try {
        await wait(() => document.querySelector('dialog[open]'), 8000);
        await delay(900);
        await snap(`${unit.id}-dialog`);
        rec.bought = await page.evaluate(() => {
          const d = document.querySelector('dialog[open]');
          const all = [...d.querySelectorAll('button')];
          const label = x => (x.dataset.command ?? x.textContent.trim()).slice(0, 40);
          if (d.querySelector('.outfitter-tabs')) {
            // the barber and the outfitter: choose a look that is not the current one, then Buy
            const looks = all.filter(x => !x.classList.contains('outfitter-tab') && !x.closest('.shop-actions') && !x.disabled && !/^(None|Buy|Leave|Undo)/i.test(x.textContent.trim())
              && !x.classList.contains('selected') && x.getAttribute('aria-pressed') !== 'true' && !x.classList.contains('active'));
            const pick = looks.find(x => /$/.test(x.textContent)) ?? looks[0];
            if (!pick) return null;
            pick.click();
            return label(pick);
          }
          const b = all.find(x => !x.disabled && /[$]/.test(x.textContent) && !/leave|close|back/i.test(x.textContent) && !/^tab/.test(x.dataset.command ?? ''));
          if (!b) return null; b.click(); return label(b);
        });
        if (rec.bought && await page.$('dialog[open] .outfitter-tabs')) {
          await delay(1200);
          await page.evaluate(() => [...document.querySelectorAll('dialog[open] button')].find(x => /^Buy/.test(x.textContent.trim()) && !x.disabled)?.click());
        }
        await delay(700);
        rec.spent = before - await cash();
        await snap(`${unit.id}-bought`);
        await page.evaluate(() => { const d = document.querySelector('dialog[open]'); [...d.querySelectorAll('button')].find(x => /leave|close|back/i.test(x.textContent))?.click(); });
        await delay(500);
        if (!rec.bought) run.errors.push(`${unit.id}: nothing to buy`);
      } catch (error) { run.errors.push(`${unit.id}: dialog did not open (${error.message.slice(0, 60)})`); }
      try { await wait(() => document.pointerLockElement, 3000); } catch { await page.click('#capture').catch(() => {}); }
      run.shops.push(rec);
    }

    // the plaza from the street, chase camera, then the other sites
    await place({ position: [origins.store[0], 0.16, origins.store[2] - 22], yaw: 0 });
    await snap('plaza');
    for (const [id, site] of siteSpots) { await place(frontOf(site)); await snap(id); }
    // R7-6b: the high street from across the road, so every unit's own name is in one frame
    const street = siteById('high-street');
    if (street) for (const [tag, dx] of [['left', -24], ['right', 24]]) {
      const p = world(street.lot, [dx, street.footprint.depth / 2 + 7]);
      await place({ position: p, yaw: faceTo(p, world(street.lot, [-dx * 0.4, 0])) });
      await snap(`high-street-${tag}`);
    }
    // R7-6b: the economy's anchors that moved to real units: the Wren Flat desk and bay, the respray bay and the police station
    run.anchors = {};
    for (const [id, o, yaw] of [['wren-desk', origins.homeDesk, 0], ['wren-bay', origins.homeBay, 0], ['respray', origins.respray, origins.station.yaw + Math.PI],
      ['station', origins.station.position, origins.station.yaw + Math.PI]]) {
      await place({ position: [o[0], 0.16, o[2]], yaw });
      await delay(400);
      run.anchors[id] = await page.$eval('.wallet-prompt', n => n.textContent).catch(() => '');
      await snap(id);
    }
    if (lanai) { await place(backOf(lanai)); await snap('suburb-lanai'); }
    if (run.errors.length) console.warn(tier, hour, run.errors.slice(0, 6));
    report.runs.push(run);
    await context.close();
  }
} finally {
  await browser?.close();
  await server?.close();
}
await writeFile(resolve(out, 'player.json'), JSON.stringify(report, null, 2) + '\n');
console.log('wrote', out);
if (report.runs.some(run => run.errors.length)) process.exitCode = 1;
await new Promise(done => setTimeout(done, 5_000));
setTimeout(() => process.exit(), 10_000).unref();
