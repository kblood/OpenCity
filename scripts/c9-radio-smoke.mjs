// C9 car radio smoke: boots the real game and plays it with real key events.
//   enter a car, confirm the radio streams and the mix is audible (media element + WebAudio graph + analyser),
//   cycle stations with Period / Comma and photograph the HUD toast, check the live clock, leave the car and sample the fade,
//   re-enter for the remembered station, check every quality tier and the Radio volume slider.
// OPENCITY_SMOKE_GPU=1 node scripts/c9-radio-smoke.mjs [--dist=test-results/c9/dist] [--out=test-results/c9/smoke]
// OPENCITY_SMOKE_GPU=1 node scripts/c9-radio-smoke.mjs --bench [--pairs=3] [--seconds=20]
//   --bench drives a car with held W/A/D keys on an uncapped Chrome (no frame limit, no vsync) and compares the same build with
//   ?radio=off against the radio running, interleaved, reporting the frame-time distribution of each.
// The run holds the shared .build-lock (one browser run at a time) and serves the build in --dist (default dist/).
import { slotPort } from './lib/slot-port.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { WORLD } from './lib/world.mjs';
import { freshPage } from './smoke-page.mjs';
import { capTiers } from './lib/tier-cap.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const bench = process.argv.includes('--bench');
const dist = resolve(root, arg('dist', 'dist'));
const out = resolve(root, arg('out', bench ? 'test-results/c9/bench' : 'test-results/c9/smoke'));
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const report = { mode: bench ? 'bench' : 'smoke', renderer: hardware ? 'hardware' : 'swiftshader', checks: {}, errors: [], failures: [] };
let server, browser, page, unlock = () => {}, graph, graphSession;
const nodes = new Map();

const wait = (fn, ...args) => page.waitForFunction(fn, { polling: 60, timeout: 30_000 }, ...args)
  .catch(error => { throw new Error(`${error.message} waiting for ${String(fn).slice(0, 110)}`); });
const T = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
const audio = () => page.evaluate(() => window.__opencity.combat.audioStats());
const radio = async () => (await audio()).radio;
const tap = async (key, hold = 80) => { await page.keyboard.down(key); await sleep(hold); await page.keyboard.up(key); };
const frames = async count => {
  const start = await page.evaluate(() => window.__opencity.getFrameCount());
  await wait((start, count) => window.__opencity.getFrameCount() >= start + count, start, count);
};
const shot = async name => { const path = resolve(out, name + '.png'); await page.screenshot({ path }); return path; };

async function check(name, run) {
  try { report.checks[name] = (await run()) ?? true; console.log('PASS ' + name); }
  catch (error) { report.failures.push({ name, error: error.message }); console.error('FAIL ' + name + ': ' + error.message); }
}

// Listeners and the WebAudio session of every new page.
async function watch(tab) {
  graph = undefined;
  nodes.clear();
  graphSession = await tab.target().createCDPSession();
  graphSession.on('WebAudio.contextCreated', ({ context }) => { graph = context; });
  graphSession.on('WebAudio.contextChanged', ({ context }) => { graph = context; });
  graphSession.on('WebAudio.audioNodeCreated', ({ node }) => nodes.set(node.nodeId, node));
  graphSession.on('WebAudio.audioNodeWillBeDestroyed', ({ nodeId }) => nodes.delete(nodeId));
  await graphSession.send('WebAudio.enable');
  tab.on('pageerror', error => report.errors.push(error.message));
  tab.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
}

// Every boot (each bench run) gets a page of its own; a second load in one tab keeps the first alive (docs/GPU_FARM.md,
// the C16 pattern).
async function boot(query = '', quality = 'medium', setRadioSlider = false) {
  page = await freshPage(browser, page, { setup: watch });
  await page.goto(new URL(`?test=1&debug=1&seed=1704&ambient=off&quality=${quality}${query}&world=${WORLD}`, server.resolvedUrls.local[0]).href);
  await wait(() => window.__opencityTest && window.__opencity.getFrameCount() > 0);
  await page.evaluate(() => window.__opencity.waitForActivation());
  if (setRadioSlider) {
    // The Sound panel is hidden until the pause menu adopts it, so drive the Radio slider's own input event.
    await page.evaluate(() => {
      const input = [...document.querySelectorAll('.sound-settings label')].find(l => l.textContent.startsWith('Radio')).querySelector('input');
      input.value = '.8';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('opencity.sound')));
    assert.equal(saved.levels.radio, .8, 'Radio slider saved');
  }
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement) && window.__opencity.combat.audioStats().ready);
}

async function readyToExit() {
  // The seat transfer has to finish before the exit key does anything.
  await wait(() => window.__opencityTest.player().transfer?.kind === 'seated' && window.__opencity.getDriveState().car);
  await sleep(800);
}

async function enterCar(model = 'aster_sedan', at = [0, -26]) {
  const { cars: [car] } = await T('run', 'vehicle-crash', { cars: [{ modelId: model, at }] });
  await T('approachSeat', car, 'driver');
  await wait(() => window.__opencity.player.getPose().grounded);
  await sleep(400);
  await wait(() => !document.getElementById('vehicle-prompt').hidden &&
    document.getElementById('vehicle-prompt').dataset.action === 'enter');
  await page.keyboard.press('f');
  await wait(id => window.__opencity.getDriveState().car?.id === id, car);
  return car;
}

const playing = state => state.slots.some(slot => !slot.paused && slot.time > .15 && slot.ready >= 2 && slot.gain > .01);
const waitPlaying = () => wait(() => {
  const { radio } = window.__opencity.combat.audioStats();
  return radio.slots.some(slot => !slot.paused && slot.time > .15 && slot.ready >= 2 && slot.gain > .01);
});
const rmsOf = async (samples = 14) => {
  let sum = 0;
  for (let i = 0; i < samples; i++) { sum += (await audio()).rms ?? 0; await sleep(45); }
  return sum / samples;
};

async function functional() {
  await boot('', 'medium', true);
  const requests = [];
  page.on('request', request => { if (request.url().includes('/audio/radio/')) requests.push(request.url().split('/audio/radio/')[1]); });
  report.requestsBeforeCar = requests.length;

  await check('on foot the radio is idle and nothing is fetched', async () => {
    const state = await radio();
    assert.equal(state.carId, null);
    assert.equal(state.slots.length, 0, 'no media elements before the first car');
    assert.deepEqual(requests, []);
    await shot('01-on-foot');
  });

  let car;
  await check('entering a car streams a station and the mix is audible', async () => {
    car = await enterCar();
    await waitPlaying();
    const state = await radio();
    assert.ok(state.station, 'a station is tuned');
    assert.ok(state.loaded && state.stations.length >= 3, 'manifest loaded');
    await wait(() => window.__opencity.combat.audioStats().radio.level > .5);
    assert.ok(requests.includes('stations.json'));
    report.entered = state;
    await shot('02-entered');
    report.rms = { radioOn: await rmsOf() };
    assert.ok(report.rms.radioOn > .003, 'analyser sees output: ' + report.rms.radioOn);
  });

  await check('the WebAudio graph holds a media-element source feeding the destination', async () => {
    const types = {};
    for (const { contextId, nodeType } of nodes.values()) if (contextId === graph?.contextId) types[nodeType] = (types[nodeType] ?? 0) + 1;
    report.graph = types;
    assert.ok(types.MediaElementAudioSource >= 1, JSON.stringify(types));
    assert.ok(types.BiquadFilter >= 1 && types.Analyser >= 1);
    try {
      const { realtimeData } = await graphSession.send('WebAudio.getRealtimeData', { contextId: graph.contextId });
      report.realtime = realtimeData;
      assert.ok(realtimeData.renderCapacity < .5, 'render capacity ' + realtimeData.renderCapacity);
    } catch (error) { if (/render capacity/.test(error.message)) throw error; }
  });

  await check('Period and Comma cycle the stations with a HUD toast', async () => {
    const seen = [], names = (await radio()).stations;
    for (const [key, label] of [['Period', 'next'], ['Period', 'next'], ['Comma', 'previous'], ['Comma', 'previous'], ['Comma', 'previous']]) {
      const before = (await radio()).index;
      await tap(key);
      await wait(before => window.__opencity.combat.audioStats().radio.index !== before, before);
      await wait(() => !document.getElementById('radio-toast')?.hidden);
      const toast = await page.evaluate(() => {
        const element = document.getElementById('radio-toast');
        return { text: element.innerText.replace(/\s+/g, ' ').trim(), hidden: element.hidden, accent: getComputedStyle(element).getPropertyValue('--radio-accent').trim() };
      });
      await sleep(250);
      const state = await radio();
      const label_ = state.index < 0 ? 'Radio off' : names[state.index];
      assert.ok(!toast.hidden && toast.text.includes(label_), `${label}: toast "${toast.text}" wants ${label_}`);
      const path = await shot(`03-toast-${seen.length}-${(state.station ?? 'off').replace(/\W+/g, '-').toLowerCase()}`);
      seen.push({ key, index: state.index, station: state.station, toast: toast.text, path });
      if (state.index >= 0) await waitPlaying();
    }
    assert.ok(new Set(seen.map(item => item.station)).size >= 3, 'visited several stations');
    for (let i = 0; i < 6 && (await radio()).index < 0; i++) { await tap('Period'); await sleep(300); }
    await waitPlaying();
    report.cycle = seen;
  });

  await check('only the tuned station is streamed, and it lands mid-programme on the shared clock', async () => {
    const state = await radio();
    const titles = state.slots.map(slot => slot.title).filter(Boolean);
    assert.ok(titles.length <= 2);
    assert.ok(state.expected, 'schedule position');
    const on = state.slots.find(slot => !slot.paused);
    assert.ok(on.time >= 0 && Math.abs(on.time - state.expected.offset) < 2.5, `element at ${on.time}, schedule says ${state.expected.offset}`);
    const urls = new Set(requests.filter(url => /\.ogg/.test(url)).map(url => url.split('/')[0]));
    assert.ok(urls.size >= 1);
    report.mid = { time: on.time, expected: state.expected };
  });

  await check('Period past the last station turns the radio off, and the next press wraps on', async () => {
    const count = (await radio()).stations.length;
    for (let i = 0; i < count + 1; i++) { const before = (await radio()).index; await tap('Period'); await wait(before => window.__opencity.combat.audioStats().radio.index !== before, before); if ((await radio()).index === -1) break; }
    assert.equal((await radio()).index, -1);
    await wait(() => document.getElementById('radio-toast').innerText.includes('Radio off'));
    await shot('04-radio-off');
    await sleep(500);
    assert.ok((await radio()).slots.every(slot => slot.paused), 'silent');
    report.rms.radioOff = await rmsOf();
    assert.ok(report.rms.radioOn > report.rms.radioOff * 1.25, `the radio adds energy to the mix: ${JSON.stringify(report.rms)}`);
    await tap('Period');
    await wait(() => window.__opencity.combat.audioStats().radio.index === 0);
    await waitPlaying();
  });

  let before;
  await check('leaving the car fades the radio out and releases the streams', async () => {
    before = await radio();
    await tap('Period');
    await wait(index => window.__opencity.combat.audioStats().radio.index !== index, before.index);
    await waitPlaying();
    before = await radio();
    await readyToExit();
    await page.keyboard.press('f');
    const levels = [];
    const t0 = Date.now();
    let left = null;
    while (Date.now() - t0 < 20000 && (left === null || Date.now() - left < 1500)) {
      const state = await radio();
      const gone = await page.evaluate(() => window.__opencity.getDriveState().car == null);
      if (gone && left === null) left = Date.now();
      levels.push({ ms: Date.now() - t0, gone, level: +state.level.toFixed(3), cutoff: Math.round(state.cutoff), rms: (await audio()).rms });
      await sleep(60);
    }
    report.exitFade = levels;
    assert.ok(left !== null, 'the player left the car');
    const peak = levels.reduce((best, item, i) => item.level > levels[best].level ? i : best, 0);
    levels.splice(0, peak);
    assert.ok(levels[0].level > .6, 'peaks near full before fading: ' + levels[0].level);
    assert.ok(levels.at(-1).level < .02, 'ends silent: ' + levels.at(-1).level);
    const falling = levels.filter((item, i) => i === 0 || item.level <= levels[i - 1].level + .02);
    assert.equal(falling.length, levels.length, 'level never rises while exiting');
    assert.ok(Math.min(...levels.map(item => item.cutoff)) < 3000, 'the music dulls as the door closes');
    const state = await radio();
    assert.equal(state.carId, null);
    assert.ok(state.slots.every(slot => slot.paused && slot.ready === 0), 'media elements released: ' + JSON.stringify(state.slots));
    await shot('05-exited');
  });

  await check('the same car remembers its station; a different car starts on its own', async () => {
    await wait(() => !window.__opencityTest.player().transfer);
    await sleep(600);
    await T('approachSeat', car, 'driver');
    await wait(() => window.__opencity.player.getPose().grounded);
    await sleep(400);
    await wait(() => !document.getElementById('vehicle-prompt').hidden &&
      document.getElementById('vehicle-prompt').dataset.action === 'enter');
    await page.keyboard.press('f');
    await wait(() => window.__opencityTest.player().transfer?.kind === 'enter' || window.__opencityTest.player().transfer?.kind === 'seated', 8000)
      .catch(async error => { throw new Error(error.message + ' / ' + JSON.stringify(await page.evaluate(() => ({ player: window.__opencityTest.player(), prompt: document.getElementById('vehicle-prompt').innerText })))); });
    await wait(id => window.__opencity.getDriveState().car?.id === id, car);
    await wait(() => window.__opencity.combat.audioStats().radio.index >= -1 && window.__opencity.combat.audioStats().radio.carId !== null);
    await waitPlaying();
    const state = await radio();
    assert.equal(state.index, before.index, 'remembered ' + before.station);
    assert.equal(state.station, before.station);
    await shot('06-reentered');
    await readyToExit();
    await page.keyboard.press('f');
    await wait(() => window.__opencity.getDriveState().car == null);
    await sleep(1200);
    const second = await enterCar('vireo_coupe', [10, -26]);
    await waitPlaying();
    const other = await radio();
    assert.ok(other.station && other.index >= 0);
    assert.notEqual(other.carId, state.carId);
    report.memory = other.memory;
    assert.ok(Object.keys(other.memory).length >= 1);
    void second;
  });

  await check('the radio plays on every quality tier', async () => {
    const seen = {};
    const sweep = capTiers(['MEDIUM', 'LOW', 'MINIMAL', 'HIGH']).length; // q cycles up to HIGH last
    for (let i = 0; i < sweep; i++) {
      const tier = await page.$eval('#quality', element => element.textContent);
      await waitPlaying();
      const state = await radio();
      seen[tier] = { station: state.station, playing: playing(state), rms: await rmsOf(8) };
      assert.ok(seen[tier].playing, tier + ' plays');
      await page.keyboard.press('q');
      await sleep(250);
    }
    report.tiers = seen;
    assert.ok(Object.keys(seen).length >= sweep, 'visited every tier: ' + Object.keys(seen));
  });

  await check('muting with M silences the radio bus', async () => {
    const loud = await rmsOf(10);
    await page.keyboard.press('m');
    await sleep(400);
    const quiet = await rmsOf(10);
    await page.keyboard.press('m');
    assert.ok(quiet < loud * .5, `${quiet} vs ${loud}`);
  });
}

// ---- uncapped frame-time A/B --------------------------------------------------------------------------------------
async function driveAndMeasure(seconds) {
  const key = { held: new Set() };
  const hold = async (code, on) => {
    if (on === key.held.has(code)) return;
    if (on) { key.held.add(code); await page.keyboard.down(code); } else { key.held.delete(code); await page.keyboard.up(code); }
  };
  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    const tick = now => { window.__frames.push(now - last); last = now; window.__frameLoop = requestAnimationFrame(tick); };
    window.__frameLoop = requestAnimationFrame(tick);
  });
  const t0 = Date.now();
  await hold('KeyW', true);
  let turn = 0;
  while (Date.now() - t0 < seconds * 1000) {
    // A gentle weave keeps the car off the walls and the camera and mixer busy.
    const phase = Math.floor((Date.now() - t0) / 1800) % 4;
    await hold('KeyA', phase === 1);
    await hold('KeyD', phase === 3);
    turn++;
    await sleep(120);
  }
  await hold('KeyA', false); await hold('KeyD', false); await hold('KeyW', false);
  return page.evaluate(() => {
    cancelAnimationFrame(window.__frameLoop);
    const sorted = window.__frames.slice(5).sort((a, b) => a - b);
    const at = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    return { frames: sorted.length, mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
      p50: at(.5), p95: at(.95), p99: at(.99), max: sorted.at(-1), over33: sorted.filter(value => value > 33).length };
  });
}

async function benchmark() {
  const pairs = Number(arg('pairs', 3)), seconds = Number(arg('seconds', 20));
  const results = { off: [], on: [] };
  for (let pair = 0; pair < pairs; pair++) {
    for (const variant of pair % 2 ? ['on', 'off'] : ['off', 'on']) {
      await boot(variant === 'off' ? '&radio=off' : '', arg('quality', 'medium'));
      await enterCar();
      if (variant === 'on') await waitPlaying();
      await sleep(1500);
      const state = await radio();
      const stats = await driveAndMeasure(seconds);
      const after = await audio();
      stats.radioPlaying = variant === 'on' && playing(await radio());
      stats.mixMs = after.mixMs / Math.max(1, after.mixUpdates);
      stats.station = state.station;
      results[variant].push(stats);
      console.log(variant, JSON.stringify(Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, typeof v === 'number' ? +v.toFixed(2) : v]))));
    }
  }
  const mean = (list, key) => list.reduce((sum, item) => sum + item[key], 0) / list.length;
  report.bench = { quality: arg('quality', 'medium'), pairs, seconds, results, summary: Object.fromEntries(['off', 'on'].map(variant => [variant,
    Object.fromEntries(['mean', 'p50', 'p95', 'p99', 'max', 'over33', 'mixMs'].map(key => [key, +mean(results[variant], key).toFixed(3)]))])) };
  console.log(JSON.stringify(report.bench.summary, null, 1));
  assert.ok(results.on.every(item => item.radioPlaying), 'the radio was playing in every measured run');
}

try {
  assert.ok(chrome, 'Set CHROME_PATH');
  await mkdir(out, { recursive: true });
  for (const file of await readdir(out)) if (/\.png$/.test(file)) await rm(resolve(out, file));
  unlock = await acquireBuildLock(root, { timeoutMs: 90 * 60_000 });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_C9_PORT ?? slotPort(5531)), strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 180_000, ignoreDefaultArgs: ['--mute-audio'],
    args: chromeArgs({ uncapped: bench }),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  report.gpu = (await browser.target().createCDPSession().then(session => session.send('SystemInfo.getInfo'))).gpu?.devices?.[0];
  if (bench) await benchmark(); else await functional();
  report.passed = report.failures.length === 0 && report.errors.length === 0;
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  report.failures.push({ name: 'run', error: error.stack });
  process.exitCode = 1;
  console.error(error);
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2)).catch(() => {});
  await browser?.close().catch(() => {});
  if (server) { server.httpServer.closeAllConnections?.(); await new Promise(done => server.httpServer.close(done)); }
  unlock();
  console.log(report.passed ? 'C9 radio smoke passed' : 'C9 radio smoke FAILED: ' + JSON.stringify(report.failures.map(item => item.name)) + ' errors ' + report.errors.length);
}
