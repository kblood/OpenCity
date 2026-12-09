// BUS-2: the metro train, the bus shelter and the shift bus photographed as the player meets them, per quality tier, day and night.
//   node scripts/gpu-run.mjs --lane=bus-2 -- node scripts/bus2-shots.mjs --world real --tiers high [--hours 14,21.5]
//   node scripts/gpu-run.mjs --lane=bus-2 -- node scripts/bus2-shots.mjs --world legacy --tiers high
// real:   a bus shelter from the kerb at 5 m and down the street at 30 m; the player takes a bus shift (J at the stop), gets in (F)
//         and the chase camera follows the bus pulling away; B switches to the driver's seat, then back.
// legacy: the same shelter shots, then the metro: a train passing on the viaduct seen from the street, a train standing at a
//         platform seen from the platform end, and its doors and inside from the platform edge.
// Every shot records the frame's draw calls and the bus and train fleets' levels and draws.
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { build, preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';
import { freshPage } from './smoke-page.mjs';
import './lib/polling-floor.mjs';
import { generateRealCity } from '../src/game/city/real-city.js';
import legacyTransit from '../src/game/transit/data/opencity.transit.json' with { type: 'json' };

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  world: { type: 'string', default: 'real' }, tiers: { type: 'string', default: 'high,medium,low,minimal' }, hours: { type: 'string', default: '14,21.5' },
  'existing-dist': { type: 'boolean' }, port: { type: 'string', default: '5783' }, out: { type: 'string', default: 'test-results/bus-2/shots' },
  width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' }, stop: { type: 'string' }, only: { type: 'string', default: '' },
} }).values;
const real = options.world === 'real';
const tiers = options.tiers.toUpperCase().split(',');
const hours = options.hours.split(',').map(Number);
const only = new Set(options.only ? options.only.split(',') : ['shelter', 'shift', 'train']);
const out = resolve(root, options.out);
const dist = resolve(root, 'node_modules/.cache/bus2-dist');
const width = Number(options.width), height = Number(options.height);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);

const data = real ? generateRealCity().transitData : legacyTransit;
// mid-line stops (a terminus holds a bus in layover)
const midStops = real ? data.lines.flatMap(l => l.id === 'D1' ? l.stops.slice(1, -1) : l.stops.slice(1, -1).concat((l.return ?? []).slice(1, -1)))
  : data.lines.filter(l => l.mode === 'bus').flatMap(l => l.stops.concat(l.return ?? []));
const stopById = new Map(data.stops.map(stop => [stop.id, stop]));
const CURB = 0.16;

const report = { world: options.world, runs: [] };
let server, browser, page;
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 600_000, defaultViewport: { width, height }, args: chromeArgs() });
  for (const tier of tiers) for (const hour of hours) {
    page = await freshPage(browser, page);
    const run = { tier, hour, shots: [], errors: [], checks: {} };
    page.on('pageerror', error => { run.errors.push(error.stack ?? error.message); console.log('  [pageerror]', (error.stack ?? error.message).slice(0, 600)); });
    page.on('console', message => {
      if (message.type() !== 'error') return;
      if (/WebGLProgram: Shader Error|tone ?Mapping|ToneMapping/.test(message.text())) { // known, another lane's: printed, not counted
        if ((run.shaderErrors ?? 0) < 2) console.log('  [shader]', message.text().split('\n').filter(line => !/^\s*\d+: /.test(line)).join('\n').slice(0, 5000));
        run.shaderErrors = (run.shaderErrors ?? 0) + 1;
        return;
      }
      run.errors.push(message.text()); console.log('  [console.error]', message.text().slice(0, 400));
    });
    page.on('response', response => { if (response.status() >= 400) run.errors.push(`${response.status()} ${response.url()}`); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', ...(real ? { world: 'real' } : { seed: '1704' }), quality: tier, hour: String(hour), daySeconds: '1e15', tips: 'off', trace: '1' });
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, timeout = 90_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, 150_000);
    await page.evaluate(() => window.__opencity.waitForActivation());
    const tag = `${options.world}-${tier.toLowerCase()}-${hour < 18 && hour > 6 ? 'day' : 'night'}`;
    const probe = () => page.evaluate(() => {
      const t = window.__opencityTest.transit, s = window.__opencity.getState();
      const bus = t.busView(), train = t.trainView();
      const broken = (window.__opencityTrace?.renderer.info.programs ?? []).filter(p => p.diagnostics && !p.diagnostics.runnable).map(p => p.name);
      return { broken, calls: s.calls ?? s.renderer?.calls ?? null, triangles: s.triangles ?? s.renderer?.triangles ?? null,
        bus: { levels: bus.levels, draws: bus.draws }, train: { levels: train.levels, draws: train.draws, panes: train.panes, phase: train.phase } };
    });
    const snap = async (name, settle = 600) => {
      await delay(settle);
      const file = `${tag}-${name}.png`;
      await page.screenshot({ path: resolve(out, file) });
      const p = await probe();
      run.shots.push({ name, file, ...p });
      console.log(tag, name, JSON.stringify(p));
      return p;
    };
    const look = (eye, target) => page.evaluate((e, t) => window.__opencityTest.lookAt(e, t), eye, target);
    const check = async (name, fn) => {
      try { run.checks[name] = (await fn()) ?? true; console.log('PASS', tag, name); }
      catch (error) { run.errors.push(`${name}: ${error.message}`); console.log('FAIL', tag, name, error.message); }
    };
    await page.click('#capture');
    await wait(() => document.pointerLockElement, 10_000);
    await page.mouse.move(width / 2, height / 2);

    // ---- the shelter at 5 m and 30 m ------------------------------------------------------------------------------------------
    const stopId = options.stop ?? (real ? await page.evaluate(ids => { const t = window.__opencityTest.transit; let best = null; for (const id of ids) { const n = t.core.arrivals(id, 1)[0]; if (n && (!best || n.eta < best.eta)) best = { id, eta: n.eta }; } return best?.id; }, midStops) : 'b1-nw');
    const stop = stopById.get(stopId);
    run.stop = stopId;
    if (only.has('shelter') && stop) await check('shelter', async () => {
      await page.evaluate(id => window.__opencityTest.transit.goToStop(id), stopId);
      await delay(1500);
      const [x, z] = stop.at, [dx, dz] = stop.dir ?? [1, 0];
      const back = [-dz, dx]; // the right of travel: from the kerb to the buildings
      const at = (u, v, y) => [x + back[0] * u + dx * v, CURB + y, z + back[1] * u + dz * v];
      await look(at(-3.6, -3.3, 1.6), at(0.35, -0.4, 1.2));
      await snap('shelter-5m', 1200);
      await look(at(-8.5, -29, 2.1), at(0.2, 0, 1.3));
      await snap('shelter-30m', 900);
      await look(at(-0.4, 3.2, 1.6), at(0.5, -1.6, 1.15)); // the end wall, bench and lit panel from the pavement
      await snap('shelter-pavement', 700);
      await page.evaluate(() => window.__opencityTest.clearLookAt());
    });

    // ---- the shift bus: J at the stop, F into the driver's seat, chase camera, B for the driver's view ---------------------------
    if (only.has('shift') && stop) await check('shift', async () => {
      await page.evaluate(id => window.__opencityTest.transit.goToStop(id), stopId);
      await delay(1500);
      let started = false;
      for (let i = 0; i < 8 && !started; i++) {
        await page.keyboard.press('KeyJ');
        await delay(800);
        started = await page.evaluate(() => Boolean(window.__opencityTest.transit.stats().shift));
        if (!started) await delay(4000);
      }
      if (!started) throw new Error('J did not start a bus shift');
      await delay(1200);
      let seated = null;
      // walk to the driver's door and press F; a first page of a tier can miss on every offset (seen on fresh boots), so a
      // second round follows a pause, and a miss records what F would have done there
      const misses = [];
      for (let round = 0; round < 2 && !(seated?.inBus && seated.driver); round++) {
        if (round) await delay(6000);
        for (const [dx, dz] of [[0, 0], [0.5, 0], [0, -1.2], [0.5, -1.2], [0, 1], [-0.4, 0], [1, 0], [0.8, -0.6]]) {
          await page.evaluate((x, z) => window.__opencityTest.transit.toHeroBus(x, z), dx, dz);
          await delay(700);
          await page.keyboard.press('KeyF');
          await delay(2200);
          seated = await page.evaluate(() => window.__opencityTest.transit.driveState());
          if (seated.inBus && seated.driver) break;
          misses.push(await page.evaluate(() => {
            const p = window.__opencityTest.player(), d = window.__opencityTest.transit.driveState();
            const text = id => { const el = document.getElementById(id); return el && !el.hidden ? el.innerText.replace(/\s+/g, ' ').trim() : ''; };
            return { at: p.position?.map(v => Math.round(v * 10) / 10), bus: [d.x, d.z, d.speed, d.phase], shift: d.shift, car: p.car,
              prompt: text('vehicle-prompt'), said: text('vehicle-message'), message: p.message };
          }));
        }
      }
      run.checks.seatMisses = misses.length;
      if (misses.length) run.checks.missLog = misses;
      if (!seated?.inBus || !seated.driver) throw new Error('F did not seat the player as the bus driver: ' + JSON.stringify({ seated, misses: [misses[0], misses[8], misses.at(-1)] }));
      await snap('shift-chase-stop', 1500);
      // the doors close when the dwell runs out; then W pulls away (a heavy bus: give it time)
      const drive = async (seconds, minSpeed) => {
        await page.keyboard.down('KeyW');
        let state = null;
        for (let i = 0; i < seconds * 2; i++) {
          await delay(500);
          state = await page.evaluate(() => window.__opencityTest.transit.driveState());
          if (state.speed > minSpeed) break;
        }
        return state;
      };
      run.checks.pulledAway = await drive(20, 4);
      await snap('shift-chase-driving', 0);
      await page.keyboard.up('KeyW');
      await page.keyboard.press('KeyB');
      await delay(900);
      await snap('shift-cab', 400);
      await drive(8, 6);
      await snap('shift-cab-driving', 0);
      await page.keyboard.up('KeyW');
      await page.keyboard.press('KeyB');
      await delay(1500);
      const end = await page.evaluate(() => window.__opencityTest.transit.driveState());
      // leave the job as a player would: brake to a stop, F out of the seat, J ends the shift. The later shots (the metro) must
      // not carry the driving HUD or the shift card, and the game must clear both.
      await page.keyboard.down('Space');
      for (let i = 0; i < 16; i++) {
        await delay(500);
        if ((await page.evaluate(() => window.__opencityTest.transit.driveState())).speed < 0.3) break;
      }
      await page.keyboard.up('Space');
      await page.keyboard.press('KeyF');
      await delay(2000);
      await page.keyboard.press('KeyJ');
      await delay(1200);
      const left = await page.evaluate(() => ({ ...window.__opencityTest.transit.driveState(), driveHud: !document.getElementById('drive-hud').hidden,
        shiftCard: /shift - \d+\/\d+ stops/.test(document.body.innerText) }));
      run.checks.leftShift = left;
      if (left.inBus || left.shift || left.driveHud || left.shiftCard) throw new Error('leaving the bus and ending the shift left state behind: ' + JSON.stringify(left));
      return { start: seated, end, moved: Math.hypot(end.x - seated.x, end.z - seated.z) };
    });

    // a failed shift check must not leave its shift (and its HUD card) on the train shots: out of the bus, J ends it
    if (await page.evaluate(() => window.__opencityTest.transit.driveState().shift)) {
      if ((await page.evaluate(() => window.__opencityTest.transit.driveState())).inBus) { await page.keyboard.press('KeyF'); await delay(2000); }
      await page.keyboard.press('KeyJ');
      await delay(1200);
    }

    // ---- the metro (legacy world): a train passing on the viaduct, a train at the platform, its doors -----------------------------
    if (!real && only.has('train')) await check('train', async () => {
      await page.evaluate(() => window.__opencityTest.transit.goToStop('m1-1'));
      await delay(1500);
      // a train running between stations, seen from the street beside the viaduct
      let view = null;
      for (let i = 0; i < 60; i++) {
        view = await page.evaluate(() => {
          const t = window.__opencityTest.transit;
          const runs = t.core.runs.filter(run => t.core.line(run.line).mode !== 'bus' && run.level !== 'schedule' && run.phase === 'move' && (run.pose?.v ?? run.v ?? 0) > 6);
          return runs.length ? t.trainView(runs[0].id) : null;
        });
        if (view?.pose?.cars?.length) break;
        await delay(1000);
      }
      if (!view?.pose?.cars?.length) throw new Error('no running train');
      const lead = view.pose.cars[0];
      const s = Math.sin(lead.yaw), c = Math.cos(lead.yaw);
      // over the viaduct, beside the other track 30 m ahead: the track corridor is clear of buildings by construction, so no tier's
      // streets put a wall between the camera and the train (a street-level camera did on LOW/MINIMAL)
      const side = (r, f, y) => [lead.x - c * r + s * f, lead.y + y, lead.z + s * r + c * f];
      // above the contact wire (a train on the other track passes under the camera, not through it)
      await look(side(-4.4, 30, 6.2), side(-0.6, 4, 1.6));
      await snap('train-approach', 300);
      await delay(1600);
      await snap('train-passing', 0);
      // a train standing at a platform: from the platform end, at eye height, along the doors
      let dwell = null;
      for (let i = 0; i < 120; i++) {
        dwell = await page.evaluate(() => {
          const t = window.__opencityTest.transit;
          const runs = t.core.runs.filter(run => t.core.line(run.line).mode !== 'bus' && run.level !== 'schedule' && run.phase === 'dwell');
          return runs.length ? t.trainView(runs[0].id) : null;
        });
        if (dwell?.pose?.cars?.length) break;
        await delay(1000);
      }
      if (!dwell?.pose?.cars?.length) throw new Error('no train at a platform');
      const front = dwell.pose.cars[0], mid = dwell.pose.cars[dwell.pose.cars.length >> 1];
      const fs = Math.sin(front.yaw), fc = Math.cos(front.yaw);
      // the platform is on the right of travel (local -X): its centre 4.72 m from the line's centre = 2.82 m from the track
      const right = (p, r, f, y) => [p.x - Math.cos(p.yaw) * r + Math.sin(p.yaw) * f, p.y + y, p.z + Math.sin(p.yaw) * r + Math.cos(p.yaw) * f];
      await delay(2600); // doors open
      await look(right(front, 2.6, 13, 2.5), right(mid, 0.4, -4, 1.9));
      await snap('train-platform-end', 300);
      await look(right(mid, 2.9, 3.2, 2.45), right(mid, 0, 1.2, 1.9));
      await snap('train-doors', 300);
      await look(right(mid, -9, -14, 3.6), right(mid, 0, 0, 2.2)); // the other side: over the parapet, the far track's catenary
      await snap('train-far-side', 300);
      await page.evaluate(() => window.__opencityTest.clearLookAt());
      return { passing: view.id, dwelling: dwell.id };
    });
    report.runs.push(run);
  }
} finally {
  await browser?.close().catch(() => {});
  await server?.close?.().catch(() => {});
}
await writeFile(resolve(out, `shots-${options.world}-${tiers.join('_').toLowerCase()}.json`), JSON.stringify(report, null, 2) + '\n');
console.log('wrote', out);
if (report.runs.some(run => run.errors.length)) process.exitCode = 1;
setTimeout(() => process.exit(), 5_000).unref();
