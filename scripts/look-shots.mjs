// LOOK-0: the street-level blind-review set. Fixed cameras in ?world=real at the height a player sees the city (1.7 m eye,
// or a close chase view of a car), on each tier, by day and by night, in clear weather. The same cameras before and after a
// look lane lands give a pair a reviewer can score blind against docs/evidence/look-1/RUBRIC.md.
//
//   node scripts/gpu-run.mjs --lane=look1 -- node scripts/look-shots.mjs --out=test-results/look1/before
//   node scripts/gpu-run.mjs --lane=look1 -- node scripts/look-shots.mjs --tiers=high --hours=14 --weather=overcast
//
// Spots (all fixed; the player stands just behind the eye so the streaming centre is the camera's):
//   downtown   along a downtown street from the sidewalk, sun behind and to the side (sun and shade sides of facades)
//   suburb     a suburban street from the sidewalk
//   plaza      the shop plaza from across its forecourt
//   waterfront the quay edge, looking out along the shore and the sea to the far skyline
//   car        the player's car (seated in it), close 3/4 front view: paint, glass and chrome
//   parked     a parked car at the kerb, close 3/4 rear view
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { build, preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';
import { capTiers } from './lib/tier-cap.mjs';
import { freshPage } from './smoke-page.mjs';
import './lib/polling-floor.mjs';
import { REAL_FRAME, generateRealCity } from '../src/game/city/real-city.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, hours: { type: 'string', default: '14,22' },
  weather: { type: 'string', default: 'clear' }, spots: { type: 'string' },
  'existing-dist': { type: 'boolean' }, port: { type: 'string', default: '5781' }, query: { type: 'string' },
  out: { type: 'string', default: 'test-results/look1/shots' }, width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' },
} }).values;
const tiers = capTiers(options.tiers.toUpperCase().split(','));
const hours = options.hours.split(',').map(Number);
const out = resolve(root, options.out);
const dist = resolve(root, 'node_modules/.cache/look1-dist');
const width = Number(options.width), height = Number(options.height);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find(existsSync);

const city = generateRealCity();
const near = id => {
  const d = REAL_FRAME.districts.find(x => x.id === id);
  const xs = d.polygon.map(p => p[0]), zs = d.polygon.map(p => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  return city.spawns.sidewalks.reduce((a, b) => Math.hypot(a.position[0] - cx, a.position[2] - cz) < Math.hypot(b.position[0] - cx, b.position[2] - cz) ? a : b);
};
// A sidewalk eye looking along its street: forward is the spawn's yaw (three.js: -z rotated by yaw), turned by `turn`.
const along = (spawn, { turn = 0, reach = 60, lift = 4, eyeHeight = 1.7, back = 0 } = {}) => {
  const yaw = spawn.yaw + turn, fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const [x, y, z] = spawn.position;
  const eye = [x - fx * back, y + eyeHeight, z - fz * back];
  return { eye, target: [eye[0] + fx * reach, y + lift, eye[2] + fz * reach], stand: [eye[0] - fx * 2.5, y, eye[2] - fz * 2.5] };
};
const { quay } = city.water;
const { plaza } = city;
const downtown = near('downtown'), suburb = near('suburb');
const spots = {
  downtown: along(downtown, { turn: 0, reach: 70, lift: 7 }),
  suburb: along(suburb, { turn: 0, reach: 50, lift: 3 }),
  plaza: { eye: [plaza.lot.x - 22, 1.7, plaza.frontZ - 26], target: [plaza.lot.x + 6, 5, plaza.frontZ], stand: [plaza.lot.x - 24, 0.16, plaza.frontZ - 28] },
  waterfront: { eye: [quay - 4, 1.9, 112], target: [quay + 80, 1, 190], stand: [quay - 7, 0.16, 108] },
  car: { car: 'player', at: downtown },
  parked: { car: 'parked', at: downtown },
};
const chosen = options.spots ? options.spots.split(',') : Object.keys(spots);
const report = { world: 'real', weather: options.weather, width, height, runs: [] };
let server, browser, page;
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000,
    defaultViewport: { width, height }, args: chromeArgs() });
  for (const tier of tiers) for (const hour of hours) {
    const night = hour >= 18 || hour < 6;
    page = await freshPage(browser, page);
    const run = { tier, hour, shots: [], errors: [] };
    page.on('pageerror', error => { run.errors.push(error.stack ?? error.message); console.log('  [pageerror]', (error.stack ?? error.message).slice(0, 600)); });
    page.on('console', message => { if (message.type() === 'error') { run.errors.push(message.text()); console.log('  [console.error]', message.text().slice(0, 400)); } });
    page.on('response', response => { if (response.status() >= 400) run.errors.push(`${response.status()} ${response.url()}`); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', world: 'real', quality: tier, hour: String(hour), daySeconds: '1e15', tips: 'off',
      weather: options.weather, ...Object.fromEntries(options.query ? options.query.split('&').map(pair => pair.split('=')) : []) });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, timeout = 90_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, 180_000);
    await page.evaluate(() => window.__opencity.waitForActivation());
    // The HUD (clock, speed, minimap) is hidden: a blind review must not read the tier or the build off it.
    const snap = async name => {
      // Stable frames: the streaming and the impostor bakes settle, then a second of frames is timed.
      await delay(2500);
      const fps = await page.evaluate(() => new Promise(done => { let n = 0; const t0 = performance.now(); const tick = () => { n++; const t = performance.now() - t0; if (t > 1000) done(+(n / (t / 1000)).toFixed(1)); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); }));
      const state = await page.evaluate(() => {
        const { calls, triangles, quality } = window.__opencity.getState();
        const scene = window.__opencity.scene;
        const w = window.__opencity.weather, hex = c => (c?.isColor ? '#' + c.getHexString() : null);
        const u = w?.skyDome?.uniforms;
        const sky = u && { zenith: hex(u.skyZenith.value), colour: hex(u.skyColour.value), horizon: hex(u.skyHorizon.value), ground: hex(u.skyGround.value),
          state: u.skyState.value.toArray().map(v => +v.toFixed(3)), visible: w.skyDome.mesh.visible };
        return { calls, triangles, quality, environment: Boolean(scene.environment), background: hex(scene.background), fog: hex(scene.fog?.color), sky };
      });
      const file = `${tier.toLowerCase()}-${night ? 'night' : 'day'}-${name}.jpg`;
      const hide = await page.addStyleTag({ content: '#game > :not(canvas) { visibility: hidden !important; }' });
      await delay(100);
      await page.screenshot({ path: resolve(out, file), type: 'jpeg', quality: 92 });
      await hide.evaluate(node => node.remove());
      run.shots.push({ spot: name, file, fps, ...state });
      console.log(tier, hour, name, JSON.stringify({ fps, calls: state.calls, env: state.environment, background: state.background, fog: state.fog, sky: state.sky }));
    };
    let playerCar = null;
    for (const name of chosen) {
      const spot = spots[name];
      if (!spot.car) {
        await page.evaluate(({ stand, eye, target }) => {
          window.__opencity.player.teleport({ position: stand, yaw: Math.atan2(-(target[0] - eye[0]), -(target[2] - eye[2])) });
          window.__opencityTest.lookAt(eye, target);
        }, spot);
        await snap(name);
        continue;
      }
      if (spot.car === 'player') {
        // A kerbside spot on the downtown street, the player seated, the camera riding on the car.
        playerCar = await page.evaluate(start => {
          const t = window.__opencityTest;
          const yaw = start.yaw, fx = -Math.sin(yaw), fz = -Math.cos(yaw);
          // 7.5 m into the road (clear of the kerbside cars) from the sidewalk spawn (to its right), facing along the street.
          const position = [start.position[0] - fz * 7.5, 0.6, start.position[2] + fx * 7.5];
          const id = t.spawnCar(position);
          t.placeCar(id, position, yaw);
          return id;
        }, spot.at);
        await delay(1500);
        // Seated with real input: stand at the driver's door, take the pointer, press F (the game's own entry).
        await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), playerCar);
        await page.click('#capture');
        await wait(() => document.pointerLockElement, 10_000).catch(() => run.errors.push('no pointer lock'));
        await page.keyboard.press('KeyF');
        await wait(() => window.__opencityTest.player().car, 8000).catch(() => run.errors.push('the player did not get into the car'));
        await page.evaluate(id => window.__opencityTest.followCar(id, [1.6, 1.5, 6.2], [0, 0.7, 0.2]), playerCar);
        await snap(name);
        continue;
      }
      // Parked: the street-parking car nearest the downtown spot (the parking manager places them), else a placed one.
      const parked = await page.evaluate(start => {
        const t = window.__opencityTest;
        const cars = (t.parking?.().cars ?? []).filter(car => car.position);
        cars.sort((a, b) => Math.hypot(a.position[0] - start.position[0], a.position[2] - start.position[2])
          - Math.hypot(b.position[0] - start.position[0], b.position[2] - start.position[2]));
        return cars[0] ? { id: cars[0].id, position: cars[0].position } : null;
      }, spot.at);
      if (parked) {
        await page.evaluate(({ id, position }) => {
          window.__opencity.player.teleport({ position: [position[0] + 6, 0.16, position[2] + 6], yaw: 0 });
          window.__opencityTest.followCar(id, [2.6, 1.45, -4.6], [0, 0.6, 0]);
        }, parked);
        run.parked = parked;
      } else run.errors.push('no parked car near the downtown spot');
      await snap(name);
    }
    if (run.errors.length) console.warn(tier, hour, run.errors.slice(0, 5));
    report.runs.push(run);
  }
} finally {
  if (page && !page.isClosed()) await page.close().catch(() => {});
  const chromePid = browser?.process()?.pid;
  await Promise.race([browser?.close(), delay(8000)]).catch(() => {});
  if (chromePid) try { process.kill(chromePid, 'SIGKILL'); } catch { /* already gone */ }   // our own Chrome, by its recorded pid
  await Promise.race([server?.close(), delay(3000)]).catch(() => {});
}
await writeFile(resolve(out, 'shots.json'), JSON.stringify(report, null, 2) + '\n');
console.log('wrote', out);
if (report.runs.some(run => run.errors.length)) process.exitCode = 1;
process.exit(process.exitCode ?? 0);
