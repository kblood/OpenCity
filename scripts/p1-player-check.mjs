// P1 player check: the playtest fixes, played with real keys on the built game, on each tier.
//   node scripts/gpu-run.mjs -- npx vite build '&&' node scripts/p1-player-check.mjs --tiers=minimal,low,medium,high --out=test-results/p1/check
// Per tier, a fresh browser profile (so the first-run tips show), at the player's settings:
//   tips      the first-run card appears, W walks it on, Shift+W sprints it on, Backspace skips the rest for good;
//   sheet     F1 opens the controls sheet over a paused game, F1 closes it again; Esc › Controls shows the same list;
//   prompts   "[F] Get in" at a parked car (one car line: a free passenger seat folds in), "[F] Steal car (pull the driver out)" at an
//             occupied car stopped at a red, at most one car line at the C16 kerb spot,
//             "[J] Use ATM · Quay Credit" at an ATM; the hint bar on foot and in a car;
//   pole      the player's car set on the road aimed at a traffic-light pole, then W held: the car must stop at the pole;
//   reds      60 s of ambient traffic near the start: no civilian car may enter a signal crossing on red.
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { generateCity } from '../src/game/city/generate.js';
import { economyLocations } from '../src/game/economy/locations.js';
import { signalPoles } from '../src/game/props/layout.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const option = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const dist = option('dist', 'dist');
const out = resolve(root, option('out', 'test-results/p1/check'));
const tiers = option('tiers', 'minimal,low,medium,high').split(',');
const parts = option('parts', 'tips,sheet,prompts,pole,reds').split(',');
const redSeconds = Number(option('red-seconds', '60'));
const port = Number(option('port', '5398'));
const width = 1600, height = 900;
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const city = generateCity({ expanded: true });
const poles = signalPoles(city);
const { atms } = economyLocations(city);
const report = { schema: 1, machine: hostname(), date: new Date().toISOString(), runs: [], errors: [] };
let server, browser;

async function runTier(tier) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const run = { tier, checks: {}, errors: [] };
  page.on('pageerror', error => run.errors.push(error.stack ?? error.message));
  page.on('console', message => { if (message.type() === 'error') run.errors.push(message.text()); });
  const wait = (fn, timeout = 20_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
  const shot = name => page.screenshot({ path: resolve(out, `${tier}-${name}.png`) });
  const text = selector => page.evaluate(selector => {
    const node = document.querySelector(selector);
    return node && !node.hidden && node.getClientRects().length ? node.innerText.replace(/\s+/g, ' ').trim() : null;
  }, selector);
  const me = () => page.evaluate(() => window.__opencityTest.player());
  await page.goto(`${server.resolvedUrls.local[0]}?test=1&debug=1&tips=on&activationGate=on&quality=${tier}`);
  await wait(() => window.__opencity && !document.getElementById('capture').disabled, 180_000);
  await page.click('#capture');
  await wait(() => document.pointerLockElement, 10_000);
  await page.mouse.move(width / 2, height / 2);
  await delay(1500);

  if (parts.includes('tips')) {
    const first = await text('.onboarding-hint');
    await shot('tip-1');
    // Hold the keys until the tip moves on (a slow frame rate walks fewer metres a second), at most 15 s.
    const holdUntil = async (codes, pattern) => {
      for (const code of codes) await page.keyboard.down(code);
      await wait(source => new RegExp(source, 'i').test(document.querySelector('.onboarding-hint')?.innerText ?? ''), 15_000, pattern.source)
        .catch(() => {});
      for (const code of [...codes].reverse()) await page.keyboard.up(code);
      await delay(400);
    };
    await holdUntil(['KeyW'], /sprint/);
    const second = await text('.onboarding-hint');
    await holdUntil(['ShiftLeft', 'KeyW'], /get in/);
    const third = await text('.onboarding-hint');
    await shot('tip-3');
    run.checks.tips = { first, second, third };
    assert.match(first ?? '', /Tip 1 of \d+/i, 'the first tip shows on a fresh profile');
    assert.match(second ?? '', /sprint/i, 'walking moves the tips on to sprinting');
    assert.match(third ?? '', /get in/i, 'sprinting moves the tips on to cars');
  }

  if (parts.includes('sheet')) {
    await page.keyboard.press('F1');
    await wait(() => document.querySelector('dialog.controls-sheet')?.open, 5000);
    await delay(400);
    await shot('controls-sheet');
    const sheet = await page.evaluate(() => ({
      sections: [...document.querySelectorAll('dialog.controls-sheet h3')].map(node => node.textContent),
      rows: document.querySelectorAll('dialog.controls-sheet dt').length,
      steal: [...document.querySelectorAll('dialog.controls-sheet dd')].some(node => /Steal a car/.test(node.textContent)),
    }));
    const pausedAt = (await me()).position;
    await page.keyboard.down('KeyW');
    await delay(800);
    await page.keyboard.up('KeyW');
    const stillAt = (await me()).position;
    await page.keyboard.press('F1');
    await wait(() => !document.querySelector('dialog.controls-sheet')?.open, 5000);
    await wait(() => document.pointerLockElement, 5000).catch(() => {});
    run.checks.sheet = { ...sheet, pausedMoved: +Math.hypot(stillAt[0] - pausedAt[0], stillAt[2] - pausedAt[2]).toFixed(2),
      relocked: await page.evaluate(() => Boolean(document.pointerLockElement)) };
    assert.ok(sheet.rows > 30 && sheet.steal, 'the sheet lists every group, stealing a car included');
    assert.ok(run.checks.sheet.pausedMoved < 0.05, 'the game is paused while the sheet is open');
    // Esc › Controls: the same list in the pause menu.
    if (!run.checks.sheet.relocked) { await page.click('canvas'); await wait(() => document.pointerLockElement, 5000).catch(() => {}); }
    await page.keyboard.press('Escape');
    await wait(() => document.querySelector('dialog.pause-menu')?.open, 5000);
    await page.click('dialog.pause-menu [data-tab="controls"]');
    await delay(300);
    await shot('pause-controls');
    run.checks.pauseControls = await page.evaluate(() => document.querySelectorAll('dialog.pause-menu [data-controls-grid] dt').length);
    assert.ok(run.checks.pauseControls > 30, 'the pause menu shows the controls list');
    await page.click('dialog.pause-menu [data-tab="resume"]');
    await wait(() => !document.querySelector('dialog.pause-menu')?.open, 5000);
    await wait(() => document.pointerLockElement, 5000).catch(async () => { await page.click('canvas'); await wait(() => document.pointerLockElement, 5000); });
    await delay(500);
  }
  if (parts.includes('tips')) {
    await page.keyboard.press('Backspace');
    await delay(300);
    run.checks.tipsSkipped = await page.evaluate(() => JSON.parse(localStorage.getItem('opencity.tips') ?? 'null'));
    assert.equal(await text('.onboarding-hint'), null, 'Backspace skips the tips');
    assert.equal(run.checks.tipsSkipped?.skipped, true, 'skipping is remembered');
  }

  if (parts.includes('prompts')) {
    run.checks.barOnFoot = await text('#hint-bar');
    await shot('bar-foot');
    // An occupied car waiting at a red (the same fixture the main smoke uses), the player at its driver door.
    const lanes = city.laneGraph.edges.filter(edge => edge.kind === 'lane' && edge.id.endsWith(':i:3:3')).map(edge => edge.id);
    const victim = await page.evaluate(lanes => {
      for (const lane of lanes) {
        const fixture = window.__opencity.life.spawnStopped(lane);
        if (fixture) { window.__opencity.player.teleport(fixture); return fixture; }
      }
      return null;
    }, lanes);
    assert.ok(victim, 'an occupied car waits at a red');
    await wait(() => document.getElementById('vehicle-prompt').dataset.action === 'carjack' && !document.getElementById('vehicle-prompt').hidden);
    run.checks.carjackPrompt = await text('#vehicle-prompt');
    await shot('prompt-steal');
    assert.match(run.checks.carjackPrompt, /^F Steal car \(pull the driver out\)$/);
    const home = (await me()).position;
    // The C16 cat-wall spot: a suburb kerb with a parked car 1.7 m off, out of a camera aimed away. At most one car line.
    await page.evaluate(() => window.__opencity.player.teleport({ position: [-218.2, 0, -190], yaw: Math.PI }));
    await wait(() => !document.getElementById('vehicle-prompt').hidden || !document.getElementById('seat-prompt').hidden, 8000)
      .catch(() => {});
    await delay(400);
    run.checks.kerbLines = { car: await text('#vehicle-prompt'), seat: await text('#seat-prompt'), panel: await text('#panel-prompt') };
    await shot('prompt-kerb');
    assert.ok(!(run.checks.kerbLines.car && run.checks.kerbLines.seat), 'at most one car line beside a parked car');
    // back to the start (parking streams the kerb cars of a spot it left out, so the parked-car search runs here)
    await page.evaluate(([x, y, z]) => window.__opencity.player.teleport({ position: [x, y, z], yaw: 0 }), home);
    await delay(1500);
    // A parked car.
    const position = (await me()).position;
    const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
    const cars = (await page.evaluate(() => window.__opencity.getState().vehicles.cars))
      .filter(car => car.position && !car.destroyed && !car.ambient && !/^traffic/.test(car.id))
      .sort((a, b) => flat(a.position, position) - flat(b.position, position));
    let parked = null;
    for (const car of cars.slice(0, 4)) {
      await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), car.id);
      try { await wait(() => document.getElementById('vehicle-prompt').dataset.action === 'enter', 8000); parked = car.id; break; }
      catch { /* locked or refused: the next one */ }
    }
    assert.ok(parked, 'a parked car offers F to get in');
    run.checks.enterPrompt = await text('#vehicle-prompt');
    run.checks.enterSeatLine = await text('#seat-prompt');
    await shot('prompt-enter');
    assert.match(run.checks.enterPrompt, /^F Get in( · Shift \+ F rides as passenger)?$/);
    assert.equal(run.checks.enterSeatLine, null, 'one car line: the passenger seat folds into the F prompt');
    // An ATM.
    const [ax, ay, az] = atms[0];
    await page.evaluate(([x, y, z]) => window.__opencity.player.teleport({ position: [x, y + 0.05, z - 1.2], yaw: 0 }), [ax, ay, az]); // its front faces -z (shops.js)
    await wait(() => /ATM/.test(document.querySelector('.wallet-prompt')?.innerText ?? '') || /ATM/.test(document.querySelector('.biz-prompt')?.innerText ?? ''), 8000)
      .catch(() => {});
    run.checks.atmPrompt = (await text('.wallet-prompt')) ?? (await text('.biz-prompt'));
    await shot('prompt-atm');
    assert.match(run.checks.atmPrompt ?? '', /^J Use ATM/, 'the ATM prompt names the key and the verb');
    // Into the parked car with F, for the driving hint bar.
    await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), parked);
    await wait(() => document.getElementById('vehicle-prompt').dataset.action === 'enter', 8000);
    await page.keyboard.press('KeyF');
    await wait(id => { const p = window.__opencityTest.player(); return p.car === id && p.transfer?.kind === 'seated'; }, 30_000, parked);
    await delay(600);
    run.checks.barDriving = await text('#hint-bar');
    await shot('bar-driving');
    assert.match(run.checks.barDriving, /Radio/);
    run.parked = parked;
  }

  if (parts.includes('pole')) {
    if (!run.parked) {
      const position = (await me()).position;
      const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
      const car = (await page.evaluate(() => window.__opencity.getState().vehicles.cars))
        .filter(item => item.position && !item.ambient && !/^traffic/.test(item.id))
        .sort((a, b) => flat(a.position, position) - flat(b.position, position))[0];
      await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), car.id);
      await wait(() => document.getElementById('vehicle-prompt').dataset.action === 'enter', 8000);
      await page.keyboard.press('KeyF');
      await wait(id => window.__opencityTest.player().car === id && window.__opencityTest.player().transfer?.kind === 'seated', 30_000, car.id);
      run.parked = car.id;
    }
    const [sx, , sz] = city.spawns.player.position;
    const pole = [...poles].sort((a, b) => Math.hypot(a.x - sx, a.z - sz) - Math.hypot(b.x - sx, b.z - sz))[2];
    const side = [-pole.dz, pole.dx];
    const run_ = 26;
    const start = [pole.x - pole.dx * run_ - side[0] * 2.2, 0.4, pole.z - pole.dz * run_ - side[1] * 2.2];
    const yaw = Math.atan2(pole.x - start[0], pole.z - start[2]);
    await page.evaluate((id, start, yaw) => window.__opencityTest.placeCar(id, start, yaw), run.parked, start, yaw);
    await delay(1200);
    const samples = [];
    await page.keyboard.down('KeyW');
    const began = Date.now();
    let shotTaken = false;
    while (Date.now() - began < 7000) {
      const car = await page.evaluate(id => window.__opencityTest.car(id), run.parked);
      const along = (car.position[0] - pole.x) * Math.sin(yaw) + (car.position[2] - pole.z) * Math.cos(yaw);
      samples.push({ t: Date.now() - began, along: +along.toFixed(2), speed: +Math.abs(car.speed).toFixed(2), health: car.health });
      if (!shotTaken && along > -4 && samples.length > 3) { await delay(250); await shot('pole-impact'); shotTaken = true; }
      await delay(100);
    }
    await page.keyboard.up('KeyW');
    await delay(600);
    await shot('pole-after');
    const peak = Math.max(...samples.map(sample => sample.speed));
    const furthest = Math.max(...samples.map(sample => sample.along));
    run.checks.pole = { pole: pole.id, peakKmh: +(peak * 3.6).toFixed(1), furthestPastPole: furthest, end: samples.at(-1), samples: samples.filter((_, i) => i % 5 === 0) };
    // The car's front reaches the pole about 2.3 m before its centre would: centre must stop short of the pole.
    assert.ok(peak > 6, 'the car got up to speed before the pole');
    assert.ok(furthest < 0.5, `the car stopped at the pole instead of driving through (furthest ${furthest} m)`);
  }

  if (parts.includes('reds')) {
    // Watch ambient traffic near the start for violations: a non-reckless car entering a signal crossing whose movement has
    // not had green for 2.5 s (a car that committed in the last moment of green is still crossing legally).
    await page.evaluate(() => { const p = window.__opencityTest.player(); return p; });
    const entries = [], seen = new Map(), last = new Map();
    let sampledAt = null;
    const began = Date.now();
    let violations = 0, signalEntries = 0;
    while (Date.now() - began < redSeconds * 1000) {
      const cars = await page.evaluate(() => window.__opencity.life.trafficProbe());
      const gap = sampledAt === null || !cars[0] ? null : +(cars[0].time - sampledAt).toFixed(2);
      if (cars[0]) sampledAt = cars[0].time;
      for (const car of cars) {
        const before = seen.get(car.id);
        const previous = last.get(car.id);
        seen.set(car.id, car.edge);
        last.set(car.id, car);
        if (!before || before === car.edge || !car.signal || car.kind === 'lane') continue;
        signalEntries++;
        const red = car.green !== car.group && (car.sinceGreen === null || car.sinceGreen > 2.5);
        if (red && !car.reckless) violations++;
        entries.push({ ...car, red, sampleGap: gap, previous: previous && { edge: previous.edge, toEnd: previous.toEnd, speed: previous.speed,
          committed: previous.committed, green: previous.green, time: previous.time } });
      }
      await delay(100);
    }
    run.checks.reds = { seconds: redSeconds, signalEntries, violations, sample: entries.slice(0, 30) };
    assert.ok(signalEntries > 0, 'cars crossed signal intersections during the watch');
    assert.equal(violations, 0, `no ambient car entered on red: ${JSON.stringify(entries.filter(entry => entry.red))}`);
  }
  run.quality = await page.evaluate(() => window.__opencity.getState().quality);
  await context.close();
  return run;
}

try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', `--window-size=${width},${height}`],
    defaultViewport: { width, height, deviceScaleFactor: 1 } });
  for (const tier of tiers) {
    let run;
    try { run = await runTier(tier); }
    catch (error) { run = { tier, failure: error.stack ?? error.message }; process.exitCode = 1; console.error(tier, run.failure); }
    report.runs.push(run);
    report.errors.push(...(run.errors ?? []));
    console.log(`p1-check ${tier}`, JSON.stringify(run.checks ?? run.failure));
  }
} catch (error) {
  report.failure = error.stack ?? error.message;
  console.error(report.failure);
  process.exitCode = 1;
} finally {
  await writeFile(resolve(out, 'check.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await new Promise(done => server?.httpServer.close(done) ?? done());
  console.log(`p1-check: ${process.exitCode ? 'FAILED' : 'passed'}; ${report.errors.length} page error(s)`);
}
