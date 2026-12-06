// R7-7a movement systems, verified as the player on ?world=real: real keys and mouse, the game's own chase camera, per quality tier,
// day and night.
//   node scripts/gpu-run.mjs --lane=r7-7a -- node scripts/r7-7a-player.mjs [--tiers high,medium,low,minimal] [--hours 14,21.5]
//   modes (default drive,bus):  --modes drive,bus,soak,park
// drive: in downtown, the mid-rise district and the suburb, enter the nearest parked car with F and drive 22 s on W (steering round a
//        queue like a driver would), recording speed every 0.4 s; chase-cam pictures.
// bus:   stand at the stop nearest the player, wait for a bus, board with F, ride, skip with E, get off with F.
// soak:  300 s of ambient traffic with the player moving between three districts; every junction entry and every stationary car is
//        checked (red-light running, deadlock) from life.trafficProbe().
// park:  walk the parking sources (kerb strips, lot fields, driveways, garage) and photograph parked cars.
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
import { REAL_FRAME, generateRealCity } from '../src/game/city/real-city.js';
import { lotSlots } from '../src/game/parking/city-slots.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, hours: { type: 'string', default: '14,21.5' },
  spots: { type: 'string', default: 'downtown,midrise,suburb' }, modes: { type: 'string', default: 'drive,bus' },
  'existing-dist': { type: 'boolean' }, port: { type: 'string', default: '5777' }, seconds: { type: 'string', default: '300' },
  out: { type: 'string', default: 'test-results/r7-7a/player' }, width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' },
} }).values;
const tiers = options.tiers.toUpperCase().split(',');
const hours = options.hours.split(',').map(Number);
const modes = new Set(options.modes.split(','));
const out = resolve(root, options.out);
const dist = resolve(root, 'node_modules/.cache/r7-7a-dist');
const width = Number(options.width), height = Number(options.height);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

const city = generateRealCity();
const spotFor = id => {
  const d = REAL_FRAME.districts.find(x => x.id === id);
  const xs = d.polygon.map(p => p[0]), zs = d.polygon.map(p => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  const best = city.spawns.sidewalks.reduce((a, b) => Math.hypot(a.position[0] - cx, a.position[2] - cz) < Math.hypot(b.position[0] - cx, b.position[2] - cz) ? a : b);
  return { position: best.position, yaw: best.yaw };
};
const spots = options.spots.split(',').map(id => [id, spotFor(id)]);
const stats = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = p => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
  return { mean: +(values.reduce((a, b) => a + b, 0) / Math.max(1, values.length)).toFixed(1), p50: +at(0.5).toFixed(1), max: +Math.max(0, ...values).toFixed(1),
    slow: +(values.filter(v => v < 1).length / Math.max(1, values.length)).toFixed(2) };
};
const report = { runs: [] };
let server, browser;
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 600_000, defaultViewport: { width, height }, args: chromeArgs() });
  for (const tier of tiers) for (const hour of hours) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const run = { tier, hour, drives: [], bus: null, soak: null, park: null, errors: [] };
    page.on('pageerror', error => { run.errors.push(error.stack ?? error.message); console.log('  [pageerror]', (error.stack ?? error.message).slice(0, 600)); });
    page.on('console', message => { if (message.type() === 'error') { run.errors.push(message.text()); console.log('  [console.error]', message.text().slice(0, 400)); } });
    page.on('response', response => { if (response.status() >= 400) run.errors.push(`${response.status()} ${response.url()}`); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', world: 'real', quality: tier, hour: String(hour), daySeconds: '1e15', tips: 'off' });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, timeout = 90_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, 120_000);
    await page.evaluate(() => window.__opencity.waitForActivation());
    const tag = `${tier.toLowerCase()}-${hour < 18 ? 'day' : 'night'}`;
    const snap = async name => {
      await delay(400);
      const file = `${tag}-${name}.png`;
      await page.screenshot({ path: resolve(out, file) });
      console.log(tag, name);
      return file;
    };
    const teleport = spot => page.evaluate(s => window.__opencity.player.teleport({ position: s.position, yaw: s.yaw }), spot);
    await teleport(spots[0][1]);
    await delay(2000);
    await page.click('#capture');
    await wait(() => document.pointerLockElement, 10_000);
    await page.mouse.move(width / 2, height / 2);

    if (modes.has('drive')) for (const [name, spot] of spots) {
      await page.keyboard.up('KeyW');
      await teleport(spot);
      await delay(3500);
      const near = await page.evaluate(() => {
        const s = window.__opencity.getState(); const p = window.__opencity.player.getPose().position;
        const cars = s.vehicles.cars.filter(c => c.position && !c.destroyed && !String(c.id).startsWith('traffic'));
        cars.sort((a, b) => Math.hypot(a.position[0] - p[0], a.position[2] - p[2]) - Math.hypot(b.position[0] - p[0], b.position[2] - p[2]));
        return cars[0] ? { id: cars[0].id, d: Math.hypot(cars[0].position[0] - p[0], cars[0].position[2] - p[2]) } : null;
      });
      const drive = { spot: name, car: near?.id ?? null, carDistance: near ? +near.d.toFixed(1) : null };
      if (near) {
        await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), near.id);
        await delay(500);
        await page.keyboard.press('KeyF');
        await delay(1500);
        drive.entered = await page.evaluate(() => window.__opencity.getDriveState().car != null);
        await snap(`${name}-drive0`);
        const speeds = [];
        let from = await page.evaluate(id => window.__opencityTest.car(id)?.position ?? null, near.id);
        await page.keyboard.down('KeyW');
        for (let i = 0; i < 150; i++) {
          await delay(400);
          const v = await page.evaluate(id => window.__opencityTest.car(id), near.id).catch(() => null);
          speeds.push(Math.abs(v?.speed ?? 0));
          // behind a queue: pull out like a driver, a short steer left then right
          if (i >= 8 && i % 12 === 8 && speeds.slice(-6).every(s => s < 2)) {
            await page.keyboard.down('KeyA'); await delay(500); await page.keyboard.up('KeyA'); await page.keyboard.down('KeyD'); await delay(300); await page.keyboard.up('KeyD'); drive.pullouts = (drive.pullouts ?? 0) + 1;
          }
          if (i === 40) drive.shot = await snap(`${name}-drive`);
        }
        await page.keyboard.up('KeyW');
        const to = await page.evaluate(id => window.__opencityTest.car(id)?.position ?? null, near.id);
        Object.assign(drive, stats(speeds), { metres: from && to ? +Math.hypot(to[0] - from[0], to[2] - from[2]).toFixed(0) : null });
        await page.keyboard.press('KeyF');
        await delay(1200);
      } else run.errors.push(`${name}: no parked car near the player`);
      console.log(tag, 'drive', JSON.stringify(drive));
      run.drives.push(drive);
    }

    if (modes.has('bus')) {
      const bus = {};
      await page.keyboard.up('KeyW');
      const soon = await page.evaluate(() => window.__opencityTest.transit.soonestStop());
      bus.stop = soon?.id ?? null; bus.eta = Math.round(soon?.eta ?? -1);
      if (soon) {
        await page.evaluate(id => window.__opencityTest.transit.goToStop(id), soon.id);
        await delay(2500);
        bus.atStop = await snap('bus-1-stop');
        let boardable = false;
        for (let i = 0; i < 160 && !boardable; i++) { boardable = Boolean(await page.evaluate(() => window.__opencityTest.transit.boardable())); if (!boardable) await delay(1000); if (i % 20 === 5) console.log('  bus wait', i, JSON.stringify(await page.evaluate(() => { const t = window.__opencityTest.transit; return { stats: t.stats(), debug: t.debug?.() }; })).slice(0, 700)); }
        bus.waited = boardable;
        if (boardable) {
          bus.busAtStop = await snap('bus-2-bus-at-stop');
          await page.keyboard.press('KeyF');
          await delay(2500);
          bus.riding = await page.evaluate(() => Boolean(window.__opencityTest.transit.stats().riding));
          const a = await page.evaluate(() => window.__opencity.player.getPose().position);
          bus.ride = await snap('bus-3-riding');
          await delay(14_000);
          bus.moved = await page.evaluate(a => { const b = window.__opencity.player.getPose().position; return Math.round(Math.hypot(b[0] - a[0], b[2] - a[2])); }, a);
          bus.ride2 = await snap('bus-4-ride');
          await page.keyboard.press('KeyE');
          await delay(7000);
          bus.skipped = await snap('bus-5-next-stop');
          await page.keyboard.press('KeyF');
          await delay(2500);
          bus.alighted = await page.evaluate(() => !window.__opencityTest.transit.stats().riding);
          bus.stats = await page.evaluate(() => window.__opencityTest.transit.stats());
        } else run.errors.push(`no bus came to ${soon.id}`);
      } else run.errors.push('no bus stop with a bus due');
      console.log(tag, 'bus', JSON.stringify(bus));
      run.bus = bus;
    }

    if (modes.has('park')) {
      const lots = lotSlots(city);
      const pick = tag => lots.find(s => s.tags.includes(tag));
      const park = { shots: [] };
      for (const [name, tagName] of [['driveway', 'driveway'], ['lot', 'lot'], ['garage', 'garage']]) {
        const slot = pick(tagName);
        if (!slot) continue;
        await page.evaluate(s => window.__opencity.player.teleport({ position: [s.position[0] - Math.sin(s.yaw) * 14, 0.16, s.position[2] - Math.cos(s.yaw) * 14], yaw: s.yaw }), slot);
        await delay(4000);
        park.shots.push(await snap(`park-${name}`));
      }
      const kerb = spots[0][1];
      await teleport(kerb); await delay(4000); park.shots.push(await snap('park-kerb'));
      park.cars = await page.evaluate(() => window.__opencity.getState().vehicles.cars.length);
      run.park = park;
    }

    if (modes.has('soak')) {
      const seconds = Number(options.seconds);
      const soak = { seconds, redLight: [], stuck: [], entries: 0, maxSimultaneous: 0 };
      const seen = new Map(), stationary = new Map();
      const route = [spots[0][1], spots[1][1], spots[2][1]];
      const started = Date.now();
      let leg = -1;
      while ((Date.now() - started) / 1000 < seconds) {
        const t = (Date.now() - started) / 1000;
        if (Math.floor(t / (seconds / 3)) !== leg) { leg = Math.min(2, Math.floor(t / (seconds / 3))); await teleport(route[leg]); }
        const probe = await page.evaluate(() => window.__opencityTest.life?.trafficProbe?.() ?? []);
        soak.maxSimultaneous = Math.max(soak.maxSimultaneous, probe.length);
        for (const car of probe) {
          if (car.kind === 'connector' && car.signal && !seen.has(`${car.id}|${car.intersection}`)) {
            seen.set(`${car.id}|${car.intersection}`, true);
            soak.entries++;
            if (car.green !== car.group && (car.sinceGreen === null || car.sinceGreen > 2.6) && !car.reckless) soak.redLight.push({ id: car.id, at: car.intersection, green: car.green, group: car.group, sinceGreen: car.sinceGreen, t: Math.round(t) });
          }
          const key = car.id;
          if (car.speed < 0.3) {
            const was = stationary.get(key);
            if (!was || Math.hypot(was.x - car.x, was.z - car.z) > 1) stationary.set(key, { x: car.x, z: car.z, since: t });
            else if (t - was.since > 100 && !soak.stuck.some(s => s.id === key)) soak.stuck.push({ id: key, edge: car.edge, signal: car.signal, green: car.green, group: car.group, seconds: Math.round(t - was.since) });
          } else stationary.delete(key);
        }
        if (Math.floor(t) % 100 === 50) await snap(`soak-${Math.floor(t)}`);
        await delay(1000);
      }
      console.log(tag, 'soak', JSON.stringify({ ...soak, redLight: soak.redLight.length, stuck: soak.stuck.length }));
      run.soak = soak;
    }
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
