// B11 player check: getting into and out of MOVING cars in the built game, with real keys on every quality tier, and
// chase-camera screenshot strips: sprint after a car rolling at ~10 km/h and get in on the run (Shift+W, F), a running
// carjack on a slow NPC car (F), stepping out at walking pace (W, F) and jumping out at 60+ km/h (W, held F). Also checks
// the 'too fast' prompt and refusal, and an NPC driver who floors it. The GameSystems bump B11 needs also brings
// weapon-pose f4c0f0a, so each tier first draws and fires the pistol (1) and the carbine (2) on foot, with no console
// errors. Writes test-results/b11-moving-car/ (frames, one strip per case and tier, report.json). Build first (npm run
// build) or set OPENCITY_SMOKE_BUILD. Runs on the GPU farm:
//   node scripts/gpu-run.mjs --tier=HIGH -- npx vite build '&&' node scripts/b11-moving-car-smoke.mjs [case ...]
//   cases: weapons enter toofast carjack floor step dive          --tiers=MEDIUM,LOW (or OPENCITY_B11_TIERS) picks tiers
//   --ambient keeps ambient life on (traffic and pedestrians, as in play) and writes test-results/b11-moving-car-ambient/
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
import { THRESHOLDS } from '../src/game/vehicles/moving-transfer.js';

const root = process.cwd();
const AMBIENT = process.argv.includes('--ambient');
const out = resolve(root, AMBIENT ? 'test-results/b11-moving-car-ambient' : 'test-results/b11-moving-car');
const build = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync);
const tiersArg = process.argv.find(arg => arg.startsWith('--tiers='))?.slice(8);
const TIERS = (tiersArg ?? process.env.OPENCITY_B11_TIERS)?.split(',') ?? ['MEDIUM', 'HIGH', 'LOW', 'MINIMAL'];
const release = await acquireBuildLock(root);
const report = { checks: [], errors: [], strips: {}, cases: {}, passed: false };
const cases = new Set(process.argv.slice(2).filter(arg => !arg.startsWith('--')));
let server, browser, page;

const wait = (fn, timeout = 15000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args);
const T = () => page.evaluate(() => window.__opencityTest.player());
const carSpeed = car => page.evaluate(car => { const l = window.__opencityTest.car(car)?.linear ?? [0, 0, 0]; return Math.hypot(l[0], l[2]); }, car);
const prompt = () => page.evaluate(() => {
  // the raw vehicles.hud().nearby text ('enter', 'carjack — too fast', ...); the prompt shows it in words (P1)
  const p = document.querySelector('#vehicle-prompt');
  return p && !p.hidden ? p.dataset.action ?? null : null;
});
const events = type => page.evaluate(type => window.__b11.filter(e => e.type === type), type);
async function frame() {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  return page.screenshot({ encoding: 'base64' });
}

/** A strip: frames captured every `every` ms while `until` is false (and at most `max`), saved and laid out in a row. */
async function strip(name, { every = 320, max = 10, until, timeout = 12000, label = () => '' }) {
  const frames = [];
  const t0 = Date.now();
  while (frames.length < max && Date.now() - t0 < timeout) {
    const shot = await frame();
    const info = await label().catch(() => '');
    frames.push({ shot, info, t: ((Date.now() - t0) / 1000).toFixed(2) });
    if (until && await until().catch(() => false)) break;
    await delay(every);
  }
  for (const [i, f] of frames.entries()) await writeFile(resolve(out, 'frames', `${name}-${String(i).padStart(2, '0')}.png`), f.shot, 'base64');
  await composeStrip(name, frames);
  return frames.length;
}
async function composeStrip(name, frames) {
  const sheet = await browser.newPage();
  const cols = Math.min(5, frames.length), w = 360, h = Math.round(w * 760 / 1200);
  await sheet.setViewport({ width: cols * (w + 6) + 6, height: 200, deviceScaleFactor: 1 });
  const cells = frames.map(f => `<figure><img src="data:image/png;base64,${f.shot}"><figcaption>${f.t} s ${f.info}</figcaption></figure>`).join('');
  await sheet.setContent(`<!doctype html><style>body{margin:0;background:#111;color:#ddd;font:12px system-ui;padding:6px}
    h1{font-size:14px;margin:0 0 6px}main{display:grid;grid-template-columns:repeat(${cols},${w}px);gap:6px}
    figure{margin:0}img{width:${w}px;height:${h}px;display:block}figcaption{padding:2px 0}</style>
    <h1>${name}</h1><main>${cells}</main>`);
  await sheet.evaluate(() => Promise.all([...document.images].map(img => img.decode())));
  const path = resolve(out, `${name}.png`);
  await sheet.screenshot({ path, fullPage: true });
  await sheet.close();
  report.strips[name] = path;
}

async function start(tier) {
  // parking=off: the carjack fixture spawns its NPC car on a kerb lane, and a street-parked car that fills a slot ahead
  // of it after the teleport stops it dead (farm run 5); street parking has its own smoke
  const params = new URLSearchParams({ test: '1', debug: '1', seed: '1704', parking: 'off' });
  if (!AMBIENT) params.set('ambient', 'off');
  if (tier) params.set('quality', tier);
  page = await freshPage(browser, page);
  page.on('pageerror', error => report.errors.push('pageerror ' + (error.stack || error.message)));
  page.on('console', message => { if (message.type() === 'error') report.errors.push('console ' + message.text()); });
  await page.goto(new URL('?' + params, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0 && window.__opencityTest, { timeout: 60_000 });
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await page.evaluate(() => {
    window.__b11 = [];
    for (const type of ['vehicle:transfer-marker', 'vehicle:seated', 'vehicle:transfer-done', 'vehicle:bailed', 'vehicle:stepped-out',
      'vehicle:carjacked', 'vehicle:carjack-landed', 'vehicle:exited', 'vehicle:entry-started']) {
      window.__opencity.on(type, detail => window.__b11.push({ type, at: performance.now(), ...JSON.parse(JSON.stringify(detail ?? {})) }));
    }
  });
  // the carjack puppets load 6 s after start-up
  await wait(() => (window.__opencity.getState().vehicles.puppets?.ready ?? 0) >= 2, 45_000);
  // let shader warm-up (and a busy GPU) settle: physics catches up at most 6 steps a frame, so a 3 fps start runs the
  // game at a third of real time and every wall-clock wait below would be too short
  const t0 = Date.now();
  let fps = 0;
  while (Date.now() - t0 < 30_000) {
    const a = await page.evaluate(() => window.__opencity.getFrameCount());
    await delay(1000);
    fps = await page.evaluate(() => window.__opencity.getFrameCount()) - a;
    if (fps >= 24) break;
  }
  report.warmup ??= {};
  report.warmup[tier ?? 'default'] = { fps, seconds: (Date.now() - t0) / 1000 };
}

async function register(name, label, fn) {
  if (cases.size && !cases.has(name)) return;
  console.log('RUN ' + label);
  const t0 = Date.now();
  try {
    const result = await fn();
    report.cases[label] = { ...(result ?? {}), seconds: (Date.now() - t0) / 1000 };
    report.checks.push(label);
    console.log('PASS ' + label + ` (${((Date.now() - t0) / 1000).toFixed(1)} s)`, JSON.stringify(result ?? {}));
  } catch (error) {
    report.errors.push(label + '\n' + error.stack);
    report.cases[label] = { failed: error.message, player: await T().catch(() => null),
      events: await page.evaluate(() => window.__b11).catch(() => null) };
    await writeFile(resolve(out, 'failure-' + label.replace(/\W+/g, '-') + '.png'), await frame().catch(() => ''), 'base64').catch(() => {});
    console.error('FAIL ' + label, error.message);
  } finally {
    for (const key of ['Shift', 'w', 's', 'f']) await page.keyboard.up(key).catch(() => {});
    await page.evaluate(() => { window.__b11.length = 0; window.__opencityTest.clearLookAt(); }).catch(() => {});
  }
}

const transferLabel = () => page.evaluate(() => {
  const p = window.__opencityTest.player(), t = p.transfer;
  return t ? `${t.kind}/${t.phase}${t.ragdoll ? ' ragdoll' : t.tumble ? ' tumble' : ''}` : p.car ? 'seated' : 'on foot';
});

/** A strip caption: the transfer state and the car's speed. */
const carLabel = car => async () => `${await transferLabel()} · car ${(await carSpeed(car) * 3.6).toFixed(0)} km/h`;
/** A strip's stop test that turns true `ms` after `done` first does (a few frames of what follows). */
const untilAfter = (done, ms) => {
  let at = null;
  return async () => {
    if (at === null && await done()) at = Date.now();
    return at !== null && Date.now() - at >= ms;
  };
};
const seatedIn = car => page.evaluate(car => window.__opencityTest.player().transfer?.kind === 'seated' &&
  window.__opencityTest.player().car === car, car);

/** F at the door of a parked car, wait for the seated loop. */
async function enterParked(car) {
  await page.evaluate(car => window.__opencityTest.approachSeat(car, 'driver'), car);
  await wait(() => window.__opencity.player.getPose().grounded);
  await page.keyboard.press('f');
  await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 15000, car);
  await delay(300);
}

try {
  assert.ok(chrome, 'Set CHROME_PATH to Chrome or Edge');
  await mkdir(resolve(out, 'frames'), { recursive: true });
  server = await preview({ root, build: { outDir: build },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_B11_PORT ?? 5497), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1200, height: 760, deviceScaleFactor: 1 } });
  report.thresholds = THRESHOLDS;

  for (const tier of TIERS) {
    await start(tier);
    if (!report.renderer) {
      report.renderer = await page.evaluate(() => {
        const gl = document.querySelector('#game canvas').getContext('webgl2');
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
      });
      assert.ok(report.renderer && !/swiftshader|llvmpipe|basic render/i.test(report.renderer), report.renderer);
    }

    // -------------------------------------------------------------- the 0.2 weapons on foot with weapon-pose f4c0f0a
    // f4c0f0a keeps the layer busy until its stance weights and the support hand settle, and the game keeps animating
    // (and rendering) while it is busy, so the drawn, idle gun must also settle
    await register('weapons', `${tier} draw and fire the pistol and the carbine on foot`, async () => {
      const pageErrors = () => report.errors.filter(e => /^(console|pageerror) /.test(e));
      const errorsBefore = pageErrors().length;
      await page.evaluate(() => {
        window.__opencityTest.moneyFixture.grantWeapon('tern');
        window.__weaponsDone = false;
      });
      await wait(() => window.__opencity.player.getPose().grounded);
      const stats = () => page.evaluate(() => window.__opencity.combat.getState());
      const filming = strip(`${tier}-weapons`, { every: 260, max: 20, timeout: 20000,
        label: () => page.evaluate(() => {
          const s = window.__opencity.combat.getState();
          return `${s.selected}${s.drawn ? (window.__opencity.player.weaponReady ? ' ready' : ' drawing') : ''}${s.aiming ? ' aiming' : ''} · shots ${s.shots}`;
        }),
        until: () => page.evaluate(() => window.__weaponsDone) });
      const result = {};
      try {
        for (const [key, id, fire] of [['1', 'kestrel', 'taps'], ['2', 'tern', 'hold']]) {
          await page.keyboard.press(key);
          // the pose layer must hold the new weapon: right after the key, weaponReady still reports the one being
          // holstered (farm run 7, MINIMAL: the carbine was still being drawn when the trigger went down)
          await wait(id => {
            const s = window.__opencity.combat.getState(), w = window.__opencity.player.weapon;
            return s.selected === id && s.drawn && (!w || w.selected?.id === id) && window.__opencity.player.weaponReady;
          }, 5000, id);
          await page.mouse.down({ button: 'right' });
          await wait(() => window.__opencity.combat.getState().aiming, 3000);
          await delay(250);
          const before = (await stats()).shots;
          if (fire === 'taps') {
            for (let i = 0; i < 3; i++) {
              await page.mouse.down({ button: 'left' });
              await delay(60);
              await page.mouse.up({ button: 'left' });
              await delay(320);
            }
          } else {
            await page.mouse.down({ button: 'left' });
            await delay(700);
            await page.mouse.up({ button: 'left' });
            await delay(200);
          }
          const shots = (await stats()).shots - before;
          assert.ok(shots >= (fire === 'taps' ? 2 : 3), `${id}: ${shots} shots`);
          await page.mouse.up({ button: 'right' });
          // drawn and idle: the layer settles, so the body stops animating
          const t0 = Date.now();
          await wait(() => !window.__opencity.player.weapon?.busy, 4000);
          result[id] = { shots, settledMs: Date.now() - t0 };
        }
        await page.keyboard.press('3');
        await wait(() => window.__opencity.combat.getState().selected === 'fists' && !window.__opencity.player.weapon?.busy, 5000);
        await delay(300);
      } finally {
        await page.mouse.up({ button: 'left' }).catch(() => {});
        await page.mouse.up({ button: 'right' }).catch(() => {});
        await page.evaluate(() => { window.__weaponsDone = true; }).catch(() => {});
        result.frames = await filming;
      }
      const errors = pageErrors().slice(errorsBefore);
      assert.equal(errors.length, 0, 'console errors while drawing and firing: ' + errors.join(' | '));
      return result;
    });

    // -------------------------------------------------------------- sprint after a car rolling at 10 km/h, get in on the run
    await register('enter', `${tier} enter a car rolling at 10 km/h`, async () => {
      const { car } = await page.evaluate(() => window.__opencityTest.run('rolling-car', { speed: 10 / 3.6, behind: 6 }));
      await delay(300);
      await page.keyboard.down('Shift');
      await page.keyboard.down('w');
      // film from the start of the sprint: the run-up, the grab, the swing in and the seated car rolling on
      const filming = strip(`${tier}-enter-rolling`, { every: 300, max: 24, timeout: 25000, label: carLabel(car), until: () => seatedIn(car) });
      let speedAtF, frames;
      try {
        await wait(() => !document.querySelector('#vehicle-prompt').hidden && document.querySelector('#vehicle-prompt').dataset.action === 'enter', 12000);
        speedAtF = await carSpeed(car);
        await page.keyboard.press('f');
        await wait(() => window.__opencityTest.player().transfer?.kind === 'enter', 3000);
        await page.keyboard.up('w');
        await page.keyboard.up('Shift');
        await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 15000, car);
      } finally {
        frames = await filming;
      }
      const markers = (await events('vehicle:transfer-marker')).map(e => e.name);
      for (const name of ['door_open', 'leap', 'seat_contact', 'door_close']) assert.ok(markers.includes(name), name + ' in ' + markers);
      assert.ok(markers.length && (await events('vehicle:transfer-marker')).every(e => e.moving), 'markers flagged moving');
      const speedSeated = await carSpeed(car);
      assert.ok(speedSeated > 1.5, `the car still rolls when seated (${speedSeated.toFixed(2)} m/s)`);
      return { speedAtF: +(speedAtF * 3.6).toFixed(1) + ' km/h', speedSeated: +(speedSeated * 3.6).toFixed(1) + ' km/h', frames, markers };
    });

    // -------------------------------------------------------------- too fast: the prompt says so and F refuses (MEDIUM)
    if (tier === 'MEDIUM') await register('toofast', `${tier} a car rolling at 25 km/h is too fast`, async () => {
      const { car } = await page.evaluate(() => window.__opencityTest.run('rolling-car', { speed: 25 / 3.6, behind: 0.6 }));
      // the car rolls past in about a second; the prompt names it as too fast once it is moving
      await wait(() => !document.querySelector('#vehicle-prompt').hidden &&
        document.querySelector('#vehicle-prompt').dataset.action?.endsWith('too fast'), 1500).catch(() => {});
      const text = await prompt();
      assert.ok(text?.endsWith('too fast'), `prompt '${text}'`);
      await page.keyboard.press('f');
      await delay(150);
      const p = await T();
      assert.equal(p.transfer, null, 'no transfer started');
      assert.ok(/too fast/i.test(p.message ?? ''), `message '${p.message}'`);
      await page.evaluate(car => window.__opencityTest.cruise(car, 0), car);
      return { prompt: text, message: p.message };
    });

    // -------------------------------------------------------------- running carjack on a slow NPC car (driver rolls on)
    await register('carjack', `${tier} running carjack on a slow NPC car`, async () => {
      const { car, initialSpeed } = await page.evaluate(() => {
        window.__opencityTest.jackReaction('coast');
        return window.__opencityTest.run('carjack', { variant: 'moving', speed: 2.4 });
      });
      await wait(() => window.__opencity.player.getPose().grounded);
      const speedAtF = await carSpeed(car);
      await page.keyboard.press('f');
      await wait(() => window.__opencityTest.player().transfer?.kind === 'jack', 3000);
      const frames = await strip(`${tier}-carjack-moving`, { every: 380, max: 15, label: transferLabel,
        until: () => page.evaluate(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car &&
          window.__b11.some(e => e.type === 'vehicle:carjack-landed'), car) });
      await wait(car => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencityTest.player().car === car, 15000, car);
      // the attacker drives off at once, while the thrown driver is still down (the car does not wait for them)
      const victimDown = await page.evaluate(() => !window.__b11.some(e => e.type === 'vehicle:carjack-landed'));
      const speedSeated = await carSpeed(car);
      await page.keyboard.down('w');
      await delay(900);
      await page.keyboard.up('w');
      const speedDriven = await carSpeed(car);
      assert.ok(speedDriven > speedSeated + 1, `W drives off (${speedSeated.toFixed(2)} -> ${speedDriven.toFixed(2)} m/s)`);
      await wait(() => window.__b11.some(e => e.type === 'vehicle:carjack-landed'), 10000);
      const [landed] = await events('vehicle:carjack-landed');
      const [jacked] = await events('vehicle:carjacked');
      assert.ok(landed.exit.every(Number.isFinite));
      const pulledAt = jacked.position, travelled = Math.hypot(landed.exit[0] - pulledAt[0], landed.exit[2] - pulledAt[2]);
      await page.evaluate(() => window.__opencityTest.jackReaction(null));
      return { initialSpeed: +(initialSpeed * 3.6).toFixed(1) + ' km/h', speedAtF: +(speedAtF * 3.6).toFixed(1) + ' km/h',
        victimLandedFromPull: +travelled.toFixed(2) + ' m', frames,
        droveOff: `${(speedSeated * 3.6).toFixed(1)} -> ${(speedDriven * 3.6).toFixed(1)} km/h${victimDown ? ', driver still down' : ''}` };
    });

    // -------------------------------------------------------------- the NPC driver floors it from a run-up behind (MEDIUM)
    if (tier === 'MEDIUM') await register('floor', `${tier} an NPC driver floors it and gets away`, async () => {
      const { car } = await page.evaluate(() => {
        window.__opencityTest.jackReaction('floor');
        return window.__opencityTest.run('carjack', { variant: 'moving', speed: 3.2 });
      });
      // start the run-up three metres behind the door
      await page.evaluate(car => {
        const test = window.__opencityTest, s = test.seat(car, 'driver'), c = test.car(car);
        const [qx, qy, qz, qw] = c.quaternion, yaw = Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy));
        const p = window.__opencity.player.getPose().position;
        window.__opencity.player.teleport({ position: [s.exit[0] - Math.sin(yaw) * 3, p[1], s.exit[2] - Math.cos(yaw) * 3], yaw });
      }, car);
      await delay(150);
      await page.keyboard.press('f');
      // the car gets away within a second or so: keep filming 1.5 s after the run-up ends, so the strip shows it pull away
      // ends on foot (it got away) or seated (the runner caught it anyway)
      const settled = () => { const t = window.__opencityTest.player().transfer; return !t || t.kind === 'seated'; };
      const frames = await strip(`${tier}-carjack-floored`, { every: 120, max: 16, label: carLabel(car),
        until: untilAfter(() => page.evaluate(settled), 1500) });
      await wait(settled, 8000);
      const p = await T();
      // the car must really drive off, on screen, not only report a speed. Farm run 7 left its body frozen once the jack
      // aborted (nothing stepped an ambient car with ambient life off); in run 8 the body moved but its model stayed put
      // (life only redrew ambient cars when the observer moved)
      const at = () => page.evaluate(car => ({ body: window.__opencityTest.car(car).position, drawn: window.__opencityTest.drawnAt(car) }), car);
      const from = await at(), speedAfter = +((await carSpeed(car)) * 3.6).toFixed(1);
      await delay(1000);
      const to = await at(), metres = key => +Math.hypot(to[key][0] - from[key][0], to[key][2] - from[key][2]).toFixed(1);
      const moved = { body: metres('body'), drawn: metres('drawn') };
      await page.evaluate(() => window.__opencityTest.jackReaction(null));
      if (!p.car) {
        assert.ok(moved.body > 2, `the car got away but its body moved only ${moved.body} m in the next second`);
        assert.ok(Math.abs(moved.drawn - moved.body) < 0.5, `the car's model moved ${moved.drawn} m, its body ${moved.body} m`);
      }
      return { outcome: p.car ? 'caught it anyway' : p.message, speedAfter: speedAfter + ' km/h', movedNextSecond: moved, frames };
    });

    // -------------------------------------------------------------- step out at walking pace; the car rolls on
    await register('step', `${tier} step out at walking pace`, async () => {
      const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { road: true }));
      await enterParked(car);
      // short taps of gas or brake into a walk-to-jog pace (5 to 9 km/h). It barely slows on its own (about 0.1 m/s^2).
      // Only taps: S held below 1 m/s reverses, and a held key overshoots on a slow frame (farm run 7, HIGH)
      for (let v = await carSpeed(car), t0 = Date.now(); !(v > 1.4 && v < 2.5) && Date.now() - t0 < 12000; v = await carSpeed(car)) {
        const key = v <= 1.4 ? 'w' : 's';
        await page.keyboard.down(key);
        await delay(key === 'w' ? 100 : 50);
        await page.keyboard.up(key);
        await delay(90);
      }
      await wait(car => { const l = window.__opencityTest.car(car).linear, v = Math.hypot(l[0], l[2]); return v < 2.6 && v > 1.3; }, 4000, car);
      const speedAtF = await carSpeed(car);
      // film from F to a second after the player is back on foot (running on beside the car rolling away)
      const onFoot = () => page.evaluate(() => !window.__opencityTest.player().transfer && !window.__opencityTest.player().car);
      const filming = strip(`${tier}-step-out`, { every: 220, max: 16, timeout: 12000, label: carLabel(car), until: untilAfter(onFoot, 1200) });
      let handBack, speedAfter, frames;
      try {
        await page.keyboard.press('f');
        await wait(() => window.__opencityTest.player().transfer?.kind === 'step', 2000);
        await wait(() => !window.__opencityTest.player().transfer && !window.__opencityTest.player().car, 8000);
        handBack = await page.evaluate(() => window.__opencity.player.getPose().velocity);
        speedAfter = await carSpeed(car);
      } finally {
        frames = await filming;
      }
      assert.ok(Math.hypot(handBack[0], handBack[2]) > 0.8, `the player runs on (${handBack.map(v => v.toFixed(2))})`);
      assert.ok(speedAfter > 0.6, `the car rolls on driverless (${speedAfter.toFixed(2)} m/s)`);
      await delay(700);
      const after = await frame();
      await writeFile(resolve(out, 'frames', `${tier}-step-out-after.png`), after, 'base64');
      const p = await T();
      assert.ok(!p.dead && p.health > 99, 'no damage stepping out');
      return { speedAtF: +(speedAtF * 3.6).toFixed(1) + ' km/h', handBackSpeed: +Math.hypot(handBack[0], handBack[2]).toFixed(2),
        carAfter: +(speedAfter * 3.6).toFixed(1) + ' km/h', frames };
    });

    // -------------------------------------------------------------- jump out at 60+ km/h on the highway (held F)
    await register('dive', `${tier} jump out at 60+ km/h`, async () => {
      const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { road: 'highway' }));
      await enterParked(car);
      // armour soaks damage first: count both
      const before = await T().then(p => p.health + p.armor);
      await page.keyboard.down('w');
      await wait(car => { const l = window.__opencityTest.car(car).linear; return Math.hypot(l[0], l[2]) > 17.2; }, 25000, car);
      const speedAtF = await carSpeed(car);
      await page.keyboard.down('f');
      await delay(600);
      await page.keyboard.up('f');
      await page.keyboard.up('w');
      await wait(() => window.__b11.some(e => e.type === 'vehicle:bailed'), 3000);
      let ragdoll = false;
      const frames = await strip(`${tier}-dive`, { every: 260, max: 15, timeout: 15000, label: async () => {
        const text = await carLabel(car)();
        if (text.includes('ragdoll')) ragdoll = true;
        return text;
      }, until: () => page.evaluate(() => !window.__opencityTest.player().transfer) });
      await wait(() => !window.__opencityTest.player().transfer && window.__opencity.player.getPose().grounded, 15000);
      const [bailed] = await events('vehicle:bailed');
      const p = await T();
      const carAfter = await carSpeed(car);
      assert.ok(bailed.speed > 16.6, `bailed at ${bailed.speed}`);
      assert.ok(!p.dead, 'survived');
      assert.ok(before - (p.health + p.armor) >= bailed.damage - 0.5, `took the dive damage (${before} -> ${p.health} + ${p.armor} armour, ${bailed.damage})`);
      if (tier !== 'MINIMAL') assert.ok(ragdoll, 'ragdoll tumble on this tier');
      return { speedAtF: +(speedAtF * 3.6).toFixed(1) + ' km/h', damage: bailed.damage, healthAndArmour: [before, p.health + p.armor], ragdoll,
        carAfter: +(carAfter * 3.6).toFixed(1) + ' km/h', frames };
    });
  }
  report.passed = report.errors.filter(e => !e.startsWith('console')).length === 0;
} catch (error) {
  report.errors.push(error.stack);
  console.error(error);
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await server?.close();
  release();
  console.log(report.passed ? 'B11 PASS' : 'B11 FAIL', report.checks.length, 'checks', report.errors.length, 'errors');
  process.exit(report.passed ? 0 : 1);
}
