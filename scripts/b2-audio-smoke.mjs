import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD, gameCity } from './lib/world.mjs';
import { colliderBoxes, openRun } from './lib/spots.mjs';
import { shopCollisionLayout } from '../src/game/economy/locations.js';

const release = await acquireBuildLock(process.cwd());
// The parked crash needs 30 m of open ground from the rammer to the parked car. The legacy fixture yard's (0, 4) is now inside
// the R7-6 plaza shop row, so both cars go on the nearest open run from the yard's (0, -26) (unchanged where it is open, as in the
// real world), written as yard offsets for 'vehicle-crash'.
const city = await gameCity();
const yard = city.anchors['fixture-yard'].position;
const solids = [...colliderBoxes(city), ...(city.real && !city.economy ? [] : shopCollisionLayout(city).flatMap(shop => shop.boxes))];
const [runX, runZ] = openRun(city, [yard[0], 0, yard[2] - 26], 0, { boxes: solids, ahead: 36, behind: 3, radius: 30 });
const crashRun = { dx: runX - yard[0], dz: runZ - yard[2] };
const out = process.env.OPENCITY_B2_OUT ?? 'test-results/b2-audio';
let server, browser, page, graphSession, audioContext;
const audioNodes = new Map();
const report = { errors: [], failures: {}, traces: {}, tiers: {} };
const read = () => page.evaluate(() => window.__opencity.combat.audioStats());
const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 25000 }, ...args);
async function readGraph() {
  const nodes = {};
  for (const { contextId, nodeType } of audioNodes.values()) {
    if (contextId === audioContext?.contextId) nodes[nodeType] = (nodes[nodeType] ?? 0) + 1;
  }
  if (!audioContext) return { nodes };
  try {
    const { realtimeData } = await graphSession.send('WebAudio.getRealtimeData', { contextId: audioContext.contextId });
    return { context: audioContext, nodes, realtimeData };
  } catch {
    return { context: audioContext, nodes };
  }
}
const scenario = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
async function enter(car) {
  await scenario('approachSeat', car, 'driver');
  await wait(() => !document.getElementById('vehicle-prompt').hidden &&
    document.getElementById('vehicle-prompt').dataset.action === 'enter');
  await page.keyboard.press('f');
  await wait(id => window.__opencity.getDriveState().car?.id === id, car);
}
async function ram(car, target) {
  await page.evaluate(({ car, target }) => {
    window.__b2Impact = null;
    window.__opencity.on('vehicle:impact', hit => {
      const other = hit.other?.userData;
      if (hit.id === car && (other?.vehicleId ?? other?.surface) === target) window.__b2Impact = hit.speed;
    });
  }, { car, target });
  await page.keyboard.down('w');
  try { await wait(() => window.__b2Impact > 1.4); }
  finally { await page.keyboard.up('w'); }
  await delay(250);
}

async function check(name, run) {
  try {
    await run();
    console.log('PASS ' + name);
  } catch (error) {
    report.failures[name] = error.stack;
    console.error(name + ' ' + error.message);
  }
}
async function capture(name, run, expected) {
  const beginning = (await read()).events.at(-1)?.time ?? 0;
  const samples = [], fired = new Map();
  let running = true;
  const track = (async () => {
    while (running) {
      const { events, ...sample } = await page.evaluate(() => {
        const { rms, active, buses, voiceCap, events, audioTime, loopState } = window.__opencity.combat.audioStats();
        const car = window.__opencity.getDriveState().car;
        return { t: performance.now(), audioTime, rms, active, buses, voiceCap, loopState, events: events.slice(-16),
          rpm: car?.rpm, gear: car?.gear, speed: car?.speed };
      });
      samples.push(sample);
      for (const event of events) if (event.time > beginning) fired.set(JSON.stringify(event), event);
      await delay(55);
    }
  })();
  try { await run(); }
  finally {
    running = false;
    await track;
    const graph = await read();
    const voices = [...fired.values()];
    report.traces[name] = { samples, graph, voices, webAudio: await readGraph() };
    await page.screenshot({ path: out + '/' + name + '.png' });
  }
  const { graph, voices } = report.traces[name];
  assert.equal(graph.loadErrors, 0);
  assert.ok(samples.every(value => value.active <= value.voiceCap), name + ' voice cap');
  for (const key of expected) assert.ok(voices.some(voice => voice.key.startsWith(key) && voice.gain > .01), name + ' missing ' + key);
  assert.ok(samples.some(value => value.rms > .001), name + ' audible output');
}
try {
  await mkdir(out, { recursive: true });
  const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  server = await preview({ preview: { host: '127.0.0.1', port: 5525, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, ignoreDefaultArgs: ['--mute-audio'],
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 800 } });
  const session = await browser.target().createCDPSession();
  report.gpu = (await session.send('SystemInfo.getInfo')).gpu;
  page = await browser.newPage();
  graphSession = await page.target().createCDPSession();
  graphSession.on('WebAudio.contextCreated', ({ context }) => { audioContext = context; });
  graphSession.on('WebAudio.contextChanged', ({ context }) => { audioContext = context; });
  graphSession.on('WebAudio.audioNodeCreated', ({ node }) => audioNodes.set(node.nodeId, node));
  graphSession.on('WebAudio.audioNodeWillBeDestroyed', ({ nodeId }) => audioNodes.delete(nodeId));
  await graphSession.send('WebAudio.enable');
  page.on('pageerror', error => report.errors.push(error.message));
  const open = async (query = '', checkSettings = false) => {
    const loading = Date.now();
    await page.goto(new URL('?test=1&debug=1&seed=1704&world=' + WORLD + query, server.resolvedUrls.local[0]).href);
    // Building the city is the page load, not an in-game wait: the real world's generation is CPU-bound and on a capped farm job it
    // can take longer than the 25 s the in-game waits get, so the load gets the same budget the other smokes give it (and is reported).
    await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0 && !document.querySelector('#capture').disabled, { timeout: 120_000 })
      .catch(async error => {
        const state = await page.evaluate(() => ({ frames: window.__opencity?.getFrameCount?.(), capture: document.querySelector('#capture')?.textContent?.trim() }));
        throw new Error(`${error.message}: page never became playable ${JSON.stringify(state)}`, { cause: error });
      });
    (report.loadSeconds ??= []).push(Number(((Date.now() - loading) / 1000).toFixed(2)));
    assert.equal((await read()).unlocked, false);
    await page.click('#capture');
    await wait(() => Boolean(document.pointerLockElement)).catch(error => { throw new Error(`${error.message}: no pointer lock`, { cause: error }); });
    await wait(() => window.__opencity.combat.audioStats().ready).catch(async error => {
      const { unlocked, ready, loadErrors, decoded } = await read();
      throw new Error(`${error.message}: audio not ready ${JSON.stringify({ unlocked, ready, loadErrors, decoded })}`, { cause: error });
    });
    if (checkSettings) {
      // The sound panel lives on the pause menu's Settings page (navigation/menu.js), no longer on the entry card.
      await page.keyboard.press('Escape');
      await page.waitForSelector('.pause-menu[open]');
      await page.click('.pause-menu [data-tab="settings"]');
      await page.click('.pause-menu .sound-settings summary');
      await page.focus('.pause-menu .sound-settings input[type=range]');
      await page.keyboard.press('ArrowLeft');
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('opencity.sound')));
      assert.equal(saved.levels.master, .69);
      await page.keyboard.press('ArrowRight');
      await page.screenshot({ path: out + '/settings.png' });
      await page.click('.pause-menu .sound-settings summary');
      await page.click('.pause-menu [data-tab="resume"]');
      await wait(() => Boolean(document.pointerLockElement) && !document.querySelector('.pause-menu[open]'));
    }
  };
  await open('&ambient=off', true);
  for (const [tier, cap] of Object.entries({ HIGH: 48, MEDIUM: 32, LOW: 16, MINIMAL: 8 })) {
    for (let i = 0; i < 4; i++) {
      if (await page.$eval('#quality', value => value.textContent) === tier) break;
      await page.keyboard.press('q');
      await delay(130);
    }
    const before = await read();
    await delay(800);
    const after = await read();
    report.tiers[tier] = { before, after, idleMixMs: after.mixMs - before.mixMs,
      idleUpdates: after.mixUpdates - before.mixUpdates, webAudio: await readGraph() };
    await page.screenshot({ path: out + '/idle-' + tier.toLowerCase() + '.png' });
    assert.equal(after.voiceCap, cap);
    assert.equal(after.active, 0);
    assert.equal(after.rays - before.rays, 0);
  }
  await check('footsteps', async () => {
    await capture('footsteps', async () => {
      await page.keyboard.down('w');
      await delay(800);
      await page.keyboard.up('w');
      await page.keyboard.down('a');
      await delay(1700);
      await page.keyboard.up('a');
      await delay(200);
    }, ['footstep_concrete', 'footstep']);
    await page.keyboard.press('m');
    assert.equal((await read()).muted, true);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('opencity.sound')).muted), true);
    await page.keyboard.press('m');
    assert.equal((await read()).muted, false);
  });
  await check('drive', async () => {
    await open('&ambient=off');
    await capture('drive', async () => {
      const { cars: [car] } = await scenario('run', 'vehicle-crash', {
        cars: [{ modelId: 'aster_sedan', at: [0, -26] }],
      });
      await enter(car);
      await delay(350);
      await page.keyboard.press('h');
      await page.keyboard.down('w');
      await delay(4600);
      await page.keyboard.down('Space');
      await page.keyboard.down('a');
      await delay(800);
      await page.keyboard.up('a');
      await page.keyboard.up('Space');
      await page.keyboard.up('w');
    }, ['door_hinge_creak', 'engine', 'honk', 'skid']);
  });
  await check('parked-crash', async () => {
    await open('&ambient=off');
    await capture('parked-crash', async () => {
      const { cars: [target, car] } = await scenario('run', 'vehicle-crash', { cars: [
        { modelId: 'vireo_coupe', at: [crashRun.dx, crashRun.dz + 30], yaw: Math.PI / 2 },
        { modelId: 'aster_sedan', at: [crashRun.dx, crashRun.dz + 2] },
      ] });
      await enter(car);
      await ram(car, target);
    }, ['contact_metal_']);
  });
  await check('wall-crash', async () => {
    await open('&ambient=off');
    await capture('wall-crash', async () => {
      const plaza = await scenario('plaza');
      const line = await page.evaluate(([x, y, z]) => {
        for (const dx of [0, 6, -6, 12, -12, 18, -18]) {
          for (let dz = 30; dz < 140; dz += .5) {
            if (window.__opencityTest.buildingAt([x + dx, y + 1, z + dz])) return dx;
          }
        }
        return null;
      }, plaza);
      assert.notEqual(line, null);
      const { cars: [car] } = await scenario('run', 'vehicle-crash', {
        cars: [{ modelId: 'aster_sedan', at: [line, -26] }],
      });
      await enter(car);
      await ram(car, 'concrete');
    }, ['contact_concrete_']);
    assert.ok(report.traces['wall-crash'].samples.some(sample => sample.gear >= 2), 'gear shift');
    assert.ok(report.traces['wall-crash'].samples.some(sample => sample.rpm >= 3500), 'engine rev');
  });
  await check('police', async () => {
    await open('&quality=high');
    await wait(() => window.__opencity.combat.getState().pedestrians.actors.length >= 4);
    await page.evaluate(() => {
      window.__b2Wanted = [];
      window.__opencity.on('wanted:state', change => window.__b2Wanted.push(change.state));
    });
    await capture('police', async () => {
      await page.keyboard.press('1');
      await page.evaluate(() => {
        const [x, , z] = window.__opencity.player.getPose().position;
        window.__opencity.combat.aimAt([x, 2.1, z - 15]);
      });
      await page.mouse.down({ button: 'right' });
      await wait(() => !document.getElementById('crosshair').hidden);
      await page.mouse.click(640, 400);
      await page.mouse.up({ button: 'right' });
      await page.waitForFunction(() => window.__opencity.combat.audioStats().events.some(event => event.key === 'pursuit'),
        { timeout: 62000 });
      await delay(2500);
    }, ['shot', 'pursuit']);
    report.traces.police.wanted = await page.evaluate(() => window.__b2Wanted);
    assert.ok(report.traces.police.wanted.includes('pursuit'));
  });
  assert.deepEqual(report.errors, []);
  if (Object.keys(report.failures).length) throw new Error('Some sound scenarios failed');
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
  console.error(error);
} finally {
  await browser?.close();
  if (server) {
    server.httpServer.closeAllConnections();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
  release();
}
