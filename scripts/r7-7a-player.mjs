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
import { slotPort } from './lib/slot-port.mjs';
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
import { freshPage } from './smoke-page.mjs';
import { REAL_FRAME, generateRealCity } from '../src/game/city/real-city.js';
import { lotSlots } from '../src/game/parking/city-slots.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, hours: { type: 'string', default: '14,21.5' },
  spots: { type: 'string', default: 'downtown,midrise,suburb' }, modes: { type: 'string', default: 'drive,bus' },
  'existing-dist': { type: 'boolean' }, 'drive-seconds': { type: 'string', default: '45' }, trace: { type: 'boolean' }, port: { type: 'string', default: String(slotPort(5777)) }, seconds: { type: 'string', default: '300' },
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
const midStops = city.transitData.lines.flatMap(l => { const legs = new Map(); for (const id of l.stops) { const k = id.replace(/d+$/, ''); (legs.get(k) ?? legs.set(k, []).get(k)).push(id); } return l.id === 'D1' ? l.stops.slice(1, -1) : [...legs.values()].flatMap(ids => ids.slice(1, -1)); });
midStops.push('r1-b1', 'r2-b1', 'r2-b2');
const drivePoint = spot => {
  let best = null;
  for (const e of city.laneGraph.edges) {
    if (e.kind !== 'lane' || e.path.length < 2) continue;
    const a = e.path[0], z = e.path.at(-1), len = Math.hypot(z.x - a.x, z.z - a.z);
    if (len < 90) continue;
    const t = 0.3, x = a.x + (z.x - a.x) * t, zz = a.z + (z.z - a.z) * t;
    const d = Math.hypot(x - spot.position[0], zz - spot.position[2]);
    if (!best || d < best.d) best = { d, x, z: zz, yaw: Math.atan2(z.x - a.x, z.z - a.z), edge: e.id, class: e.class };
  }
  return best;
};
const byId = new Map(city.laneGraph.edges.map(e => [e.id, e]));
const outgoing = new Map();
for (const e of city.laneGraph.edges) { if (!outgoing.has(e.from)) outgoing.set(e.from, []); outgoing.get(e.from).push(e); }
const points = e => {
  if (e.kind === 'lane') return e.path.map(p => [p.x, p.z]);
  const p = e.path;
  if (p.length !== 3) return p;
  const out = [];
  for (let k = 0; k <= 8; k++) { const u = k / 8; out.push([(1 - u) * (1 - u) * p[0][0] + 2 * u * (1 - u) * p[1][0] + u * u * p[2][0], (1 - u) * (1 - u) * p[0][1] + 2 * u * (1 - u) * p[1][1] + u * u * p[2][1]]); }
  return out;
};
// the path a driver follows: the lane, then each junction straight on where there is one, else a right turn, else a left turn
function routeFrom(edgeId, metres) {
  const out = [];
  let edge = byId.get(edgeId), length = 0, turns = 0;
  while (edge && length < metres) {
    const raw = points(edge), pts = [];
    for (let k = 0; k < raw.length; k++) { pts.push(raw[k]); if (k + 1 < raw.length) { const n = Math.ceil(Math.hypot(raw[k + 1][0] - raw[k][0], raw[k + 1][1] - raw[k][1]) / 2); for (let j = 1; j < n; j++) pts.push([raw[k][0] + (raw[k + 1][0] - raw[k][0]) * j / n, raw[k][1] + (raw[k + 1][1] - raw[k][1]) * j / n]); } }
    for (const [x, z] of pts) { const last = out.at(-1); if (!last || Math.hypot(x - last.x, z - last.z) > 0.5) { if (last) length += Math.hypot(x - last.x, z - last.z); out.push({ x, z, limit: Math.min(edge.speedLimit ?? 12, 17) }); } }
    const next = outgoing.get(edge.to) ?? [];
    if (edge.kind === 'lane') {
      const pick = next.find(n => n.turn === 'straight') ?? next.find(n => n.turn === 'right' && !n.uTurn) ?? next.find(n => !n.uTurn);
      edge = pick; if (pick && pick.turn !== 'straight') turns++;
    } else edge = next[0];
  }
  return out;
}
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
    const run = { tier, hour, drives: [], bus: null, soak: null, park: null, errors: [] };
    const watch = tab => {
      tab.on('pageerror', error => { run.errors.push(error.stack ?? error.message); console.log('  [pageerror]', (error.stack ?? error.message).slice(0, 600)); });
      tab.on('console', message => { if (message.type() === 'error') { run.errors.push(message.text()); console.log('  [console.error]', message.text().slice(0, 400)); } });
      tab.on('response', response => { if (response.status() >= 400) run.errors.push(`${response.status()} ${response.url()}`); });
    };
    let page = await freshPage(browser, null, { context, setup: watch });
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
    // A clean world between modes: a new page in the same context, not a reload, which would keep the old load alive in
    // the tab (docs/GPU_FARM.md, the C16 pattern).
    const fresh = async () => { await page.keyboard.up('KeyW'); const again = page.url(); page = await freshPage(browser, page, { setup: watch }); await page.goto(again, { waitUntil: 'load' }); await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, 120_000); await page.evaluate(() => window.__opencity.waitForActivation()); await page.click('#capture'); await wait(() => document.pointerLockElement, 10_000); };
    const teleport = spot => page.evaluate(s => window.__opencity.player.teleport({ position: s.position, yaw: s.yaw }), spot);
    await teleport(spots[0][1]);
    await delay(2000);
    await page.click('#capture');
    await wait(() => document.pointerLockElement, 10_000);
    await page.mouse.move(width / 2, height / 2);

    if (modes.has('drive')) for (const [name, spot] of spots) {
      await page.keyboard.up('KeyW');
      if (name !== spots[0][0]) { await fresh(); }
      await teleport(spot);
      await delay(3500);
      // A kerb-parked car is boxed in by its own row, so the player takes a car put on the nearest long travel lane instead.
      const lane = drivePoint(spot);
      const spawnNear = () => page.evaluate(l => { const id = window.__opencityTest.spawnCar([l.x, 0.4, l.z], { yaw: l.yaw }); return { id, d: 0 }; }, lane).catch(e => { run.errors.push(String(e)); return null; });
      let near = await spawnNear();
      await page.evaluate(l => window.__opencity.player.teleport({ position: [l.x - Math.sin(l.yaw) * 3, 0.16, l.z - Math.cos(l.yaw) * 3], yaw: l.yaw }), lane);
      await delay(1500);
      const drive = { spot: name, car: near?.id ?? null, carDistance: null, lane: lane.edge, class: lane.class };
      if (near) {
        await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), near.id);
        await delay(500);
        await page.keyboard.press('KeyF');
        await delay(1500);
        drive.entered = await page.evaluate(() => window.__opencity.getDriveState().car != null);
        // The spawned car is an ordinary traffic car: when it has pulled away before the player reached it ("too fast to get in") the harness puts
        // another on the lane, up to twice, so a race at the start is not counted as a held drive.
        for (let attempt = 0; !drive.entered && attempt < 2; attempt++) {
          await page.evaluate(id => window.__opencityTest.removeCar?.(id), near.id).catch(() => null);
          near = await spawnNear() ?? near;
          await page.evaluate(l => window.__opencity.player.teleport({ position: [l.x - Math.sin(l.yaw) * 3, 0.16, l.z - Math.cos(l.yaw) * 3], yaw: l.yaw }), lane);
          await delay(1500);
          await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), near.id);
          await delay(500);
          await page.keyboard.press('KeyF');
          await delay(1500);
          drive.entered = await page.evaluate(() => window.__opencity.getDriveState().car != null);
          drive.car = near.id;
        }
        await snap(`${name}-drive0`);
        const speeds = [];
        let from = await page.evaluate(id => window.__opencityTest.car(id)?.position ?? null, near.id);
        const route = routeFrom(lane.edge, 1200);
        drive.dbg = { lane: [lane.x, lane.z], r0: [route[0].x, route[0].z], car: await page.evaluate(id => window.__opencityTest.car(id)?.position, near.id) };
        const keys = { KeyW: false, KeyS: false, KeyA: false, KeyD: false };
        const hold = async (code, down) => { if (keys[code] === down) return; keys[code] = down; await page.keyboard[down ? 'down' : 'up'](code); };
        let off = 0, travelled = 0, prev = null, heading = lane.yaw, hint = 0, stillTicks = 0;
        const trail = [];
        const ticks = Math.round(Number(options['drive-seconds']) / 0.2);
        for (let i = 0; i < ticks; i++) {
          await delay(150);
          const v = await page.evaluate(id => window.__opencityTest.car(id), near.id).catch(() => null);
          if (!v) break;
          const [px, , pz] = v.position, speed = Math.abs(v.speed ?? 0);
          if (prev && Math.hypot(px - prev[0], pz - prev[1]) > 0.12 && speed > 0.8) heading = Math.atan2(px - prev[0], pz - prev[1]);
          if (prev) travelled += Math.hypot(px - prev[0], pz - prev[1]);
          prev = [px, pz];
          let best = hint, bestD = Infinity;
          for (let k = i === 0 ? 0 : Math.max(0, hint - 5); k < (i === 0 ? route.length : Math.min(route.length, hint + 60)); k++) { const d = Math.hypot(route[k].x - px, route[k].z - pz); if (d < bestD) { bestD = d; best = k; } }
          hint = best;
          if (i % 5 === 0) { const nan = await page.evaluate(() => (window.__opencity.life?.trafficProbe?.() ?? []).filter(q => !Number.isFinite(q.x) || !Number.isFinite(q.z) || !Number.isFinite(q.speed) || !Number.isFinite(q.toEnd)).map(q => ({ id: q.id, edge: q.edge, kind: q.kind, speed: q.speed, x: q.x, z: q.z, toEnd: q.toEnd, physics: q.physics })).slice(0, 3)).catch(() => []); if (nan.length) (drive.nan ??= []).push({ t: +(i * 0.2).toFixed(1), nan }); }
          if (bestD > 7) { if (++off > 6) break; } else { off = 0; speeds.push(speed); }
          if (options.trace && speed < 1 && bestD <= 7 && i % 5 === 0) (drive.trace ??= []).push(await page.evaluate(([id, bot]) => { const c = window.__opencityTest.car(id), p = c.position; const near = (window.__opencity.life.trafficProbe() ?? []).filter(q => Math.hypot(q.x - p[0], q.z - p[2]) < 40).sort((a, b) => Math.hypot(a.x - p[0], a.z - p[2]) - Math.hypot(b.x - p[0], b.z - p[2])).slice(0, 4).map(q => ({ id: q.id, k: q.kind, sp: +q.speed.toFixed(1), e: q.edge, sig: q.signal, g: q.green, grp: q.group, te: q.toEnd, held: q.held, w: q.waited, gate: q.gate, role: q.role, st: q.stationary, bl: q.blockers, dx: Math.round(q.x - p[0]), dz: Math.round(q.z - p[2]) })); return { bot, x: +p[0].toFixed(1), z: +p[2].toFixed(1), junction: window.__opencity.life.signalProbe?.(p[0], p[2], 45) ?? null, near }; }, [near.id, { keys: Object.keys(keys).filter(k => keys[k]).join(""), h: +heading.toFixed(2), bd: +bestD.toFixed(1), brg: +Math.atan2(route[Math.min(route.length - 1, best + 3)].x - px, route[Math.min(route.length - 1, best + 3)].z - pz).toFixed(2), still: stillTicks }]).then(r => ({ t: +(i * 0.2).toFixed(1), ...r })).catch(() => null));
          let target = route[Math.min(route.length - 1, best + 1)], acc = 0;
          for (let k = best; k < route.length - 1 && acc < 6 + speed * 0.9; k++) { acc += Math.hypot(route[k + 1].x - route[k].x, route[k + 1].z - route[k].z); target = route[k + 1]; }
          let err = Math.atan2(target.x - px, target.z - pz) - heading;
          err = Math.atan2(Math.sin(err), Math.cos(err));
          await hold('KeyA', err > 0.07); await hold('KeyD', err < -0.07);
          // A turn is taken at a crawl: with a heading error past 0.9 rad the old rule let go of the throttle for good (the heading only updates
          // while moving), so a car stopped before a sharp right turn sat there for 15 s or more. Below 3 m/s the bot keeps its foot down.
          stillTicks = speed < 0.8 ? stillTicks + 1 : 0;
          // Still for 2 s with the heading error past 1.9 rad: the heading estimate is stale (it only updates while moving), so creep on anyway.
          await hold('KeyW', speed < route[best].limit * 0.95 && (Math.abs(err) < 0.9 || speed < 3 && (Math.abs(err) < 1.9 || stillTicks > 10)));
          await hold('KeyS', speed > route[best].limit * 1.1 || Math.abs(err) > 1.2 && speed >= 3);
          // Stuck on street furniture or a kerb (no car within 11 m in its path, throttle down, not 0.4 m further on in 5 s): back off and steer the other way
          // for 1.4 s, as a person would, then face the way of the route again (the reversing must not turn the heading estimate round). A car held
          // by a queue or a signal ahead has a car within 11 m, so the hold counts only what traffic does.
          trail.push([px, pz]);
          if (trail.length > 25 && keys.KeyW && Math.hypot(px - trail[trail.length - 26][0], pz - trail[trail.length - 26][1]) < 0.4 &&
              !(await page.evaluate(([id, h]) => { const p = window.__opencityTest.car(id).position, sx = Math.sin(h), sz = Math.cos(h); return (window.__opencity.life.trafficProbe() ?? []).some(q => { const ax = q.x - p[0], az = q.z - p[2], f = ax * sx + az * sz; return f > 0 && f < 11 && Math.abs(ax * sz - az * sx) < 3.5; }); }, [near.id, heading]).catch(() => true))) {
            drive.recoveries = (drive.recoveries ?? 0) + 1;
            for (const code of ['KeyW', 'KeyA', 'KeyD']) await hold(code, false);
            await hold('KeyS', true); await hold(err > 0 ? 'KeyD' : 'KeyA', true);
            await delay(1400);
            for (const code of ['KeyS', 'KeyA', 'KeyD']) await hold(code, false);
            heading = Math.atan2(route[Math.min(route.length - 1, best + 1)].x - route[best].x, route[Math.min(route.length - 1, best + 1)].z - route[best].z);
            prev = null;
            trail.length = 0;
          }
          if (i === Math.round(ticks * 0.4)) drive.shot = await snap(`${name}-drive`);
        }
        for (const code of Object.keys(keys)) await hold(code, false);
        drive.onRouteSeconds = +(speeds.length * 0.2).toFixed(0); drive.leftRoute = off > 6; drive.offRoute = +Math.hypot(prev?.[0] - route[hint].x, prev?.[1] - route[hint].z).toFixed(1);
        drive.around = await page.evaluate(id => { const p = window.__opencityTest.car(id).position; return (window.__opencity.life.trafficProbe() ?? []).filter(c => Math.hypot(c.x - p[0], c.z - p[2]) < 45).map(c => ({ id: c.id, k: c.kind, sp: +c.speed.toFixed(1), e: c.edge, sig: c.signal, g: c.green, grp: c.group, sg: c.sinceGreen, te: c.toEnd, cm: c.committed, dx: Math.round(c.x - p[0]), dz: Math.round(c.z - p[2]) })); }, near.id).catch(e => String(e));
        await page.keyboard.up('KeyW');
        const to = await page.evaluate(id => window.__opencityTest.car(id)?.position ?? null, near.id);
        Object.assign(drive, stats(speeds), { metres: Math.round(travelled) });
        await page.keyboard.press('KeyF');
        await delay(1200);
      } else run.errors.push(`${name}: no parked car near the player`);
      console.log(tag, 'drive', JSON.stringify(drive));
      run.drives.push(drive);
    }

    if (modes.has('bus')) {
      if (modes.has('drive')) await fresh();
      const bus = {};
      await page.keyboard.up('KeyW');
      // mid-line stops only: a terminus holds a bus in layover in the lane, which hides whether the stop itself works
      const soon = await page.evaluate(ids => { const t = window.__opencityTest.transit; let best = null; for (const id of ids) { const n = t.core.arrivals(id, 1)[0]; if (n && (!best || n.eta < best.eta)) best = { id, eta: n.eta }; } return best; }, midStops);
      bus.stop = soon?.id ?? null; bus.eta = Math.round(soon?.eta ?? -1);
      if (soon) {
        await page.evaluate(id => window.__opencityTest.transit.goToStop(id), soon.id);
        await delay(2500);
        bus.where = await page.evaluate(id => { const t = window.__opencityTest.transit, stop = t.core.stop(id), p = window.__opencity.player.getPose().position; return { name: stop.name, at: stop.at, player: [Math.round(p[0] * 10) / 10, Math.round(p[2] * 10) / 10], away: Math.round(Math.hypot(p[0] - stop.at[0], p[2] - stop.at[1])) }; }, soon.id);
        bus.atStop = await snap('bus-1-stop');
        let boardable = false;
        for (let i = 0; i < 160 && !boardable; i++) { boardable = Boolean(await page.evaluate(() => window.__opencityTest.transit.boardable())); if (!boardable) await delay(1000); if (i % 20 === 5) console.log('  bus wait', i, JSON.stringify(await page.evaluate(() => { const t = window.__opencityTest.transit; const p = window.__opencity.player.getPose().position; return { s: t.stats().near, runs: t.debug().runs.filter(r => Math.hypot(r.x - p[0], r.z - p[2]) < 200).map(r => ({ id: r.id, lv: r.level, ph: r.phase, d: Math.round(Math.hypot(r.x - p[0], r.z - p[2])), sp: r.speed, st: r.stopAt?.id ?? r.next })) }; })).slice(0, 700)); }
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
      if (modes.has('drive') || modes.has('bus')) await fresh();
      const lots = lotSlots(city);
      const pick = tag => lots.find(s => s.tags.includes(tag));
      const park = { shots: [] };
      for (const [name, tagName] of [['driveway', 'driveway'], ['lot', 'lot'], ['garage', 'garage']]) {
        const slot = pick(tagName);
        if (!slot) continue;
        await page.evaluate(s => window.__opencity.player.teleport({ position: [s.position[0] + Math.sin(s.yaw) * 11, 0.16, s.position[2] + Math.cos(s.yaw) * 11], yaw: s.yaw + Math.PI }), slot);
        await delay(4000);
        park.shots.push(await snap(`park-${name}`));
      }
      const kerb = spots[0][1];
      await teleport(kerb); await delay(4000); park.shots.push(await snap('park-kerb'));
      park.cars = await page.evaluate(() => window.__opencity.getState().vehicles.cars.length);
      run.park = park;
    }

    if (modes.has('soak')) {
      if (modes.size > 1) await fresh();
      const seconds = Number(options.seconds);
      const soak = { seconds, redLight: [], stuck: [], entries: 0, maxSimultaneous: 0 };
      const seen = new Map(), stationary = new Map(), prevProbe = new Map();
      const route = [spots[0][1], spots[1][1], spots[2][1]];
      const started = Date.now();
      let leg = -1;
      while ((Date.now() - started) / 1000 < seconds) {
        const t = (Date.now() - started) / 1000;
        if (Math.floor(t / (seconds / 3)) !== leg) { leg = Math.min(2, Math.floor(t / (seconds / 3))); await teleport(route[leg]); }
        const probe = await page.evaluate(() => window.__opencity.life?.trafficProbe?.() ?? []);
        soak.maxSimultaneous = Math.max(soak.maxSimultaneous, probe.length);
        for (const q of probe) if (!Number.isFinite(q.x) || !Number.isFinite(q.z) || !Number.isFinite(q.speed) || !Number.isFinite(q.toEnd)) (soak.nan ??= []).push({ t: Math.round(t), id: q.id, edge: q.edge, kind: q.kind, speed: q.speed, x: q.x, z: q.z, toEnd: q.toEnd, physics: q.physics });
        for (const car of probe) {
          if (car.kind === 'connector' && car.signal && !seen.has(`${car.id}|${car.intersection}`)) {
            seen.set(`${car.id}|${car.intersection}`, true);
            soak.entries++;
            if (car.green !== car.group && (car.sinceGreen === null || car.sinceGreen > 2.6) && !car.reckless) soak.redLight.push({ id: car.id, at: car.intersection, green: car.green, group: car.group, sinceGreen: car.sinceGreen, t: Math.round(t), physics: car.physics, speed: car.speed, edge: car.edge, committed: car.committed, toEnd: car.toEnd, previous: prevProbe.get(car.id) ?? null });
          }
          const key = car.id;
          // a unit posted on purpose (a police car on station, a roadblock) is stationary by design, not stuck
          if (car.speed < 0.3 && !car.stationary) {
            const was = stationary.get(key);
            if (!was || Math.hypot(was.x - car.x, was.z - car.z) > 1) stationary.set(key, { x: car.x, z: car.z, since: t });
            else if (t - was.since > 100 && !soak.stuck.some(s => s.id === key)) soak.stuck.push({ id: key, edge: car.edge, signal: car.signal, green: car.green, group: car.group, seconds: Math.round(t - was.since), role: car.role, held: car.held, waited: car.waited, gate: car.gate, stationary: car.stationary, toEnd: car.toEnd, at: [car.x, car.z], blockers: car.blockers });
          } else stationary.delete(key);
        }
        for (const car of probe) prevProbe.set(car.id, { edge: car.edge, speed: car.speed, toEnd: car.toEnd, physics: car.physics });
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
