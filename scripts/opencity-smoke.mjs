import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';
import { generateCity } from '../src/game/city/generate.js';
import { smokeDriving } from './driving-smoke.mjs';
import { smokeCombat } from './combat-smoke.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(root, 'test-results/opencity');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find(existsSync);
const report = { checks: [], tiers: {}, errors: [], passed: false };
let page, browser, server;
const state = () => page.evaluate(() => window.__opencity.getState());
const viewport = { width: 1280, height: 800, deviceScaleFactor: 1 };
const city = generateCity();
const [spawnX, , spawnZ] = city.spawns.player.position;
const buildingVolumes = city.blocks.flatMap(block => block.buildings);

function cameraInsideBuilding(position) {
  return buildingVolumes.some(building =>
    Math.abs(position[0] - building.x) < building.width / 2 &&
    Math.abs(position[2] - building.z) < building.depth / 2 &&
    position[1] > city.grid.curb && position[1] < city.grid.curb + building.height);
}

async function newestFile(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  let latest = 0;
  for (const entry of entries) {
    const path = resolve(dir, entry.name);
    latest = Math.max(latest, entry.isDirectory() ? await newestFile(path) : (await stat(path)).mtimeMs);
  }
  return latest;
}

async function waitFor(condition, ...args) {
  await page.waitForFunction(condition, { polling: 50, timeout: 14_000 }, ...args);
}

async function waitFrames(count, tier) {
  const { frames } = await state();
  await waitFor((frames, tier) => {
    const now = window.__opencity.getState();
    return now.frames >= frames && now.quality === tier;
  }, frames + count, tier);
}

async function teleport(pose) {
  await page.evaluate(pose => window.__opencity.player.teleport(pose), pose);
  await waitFor(() => window.__opencity.getState().player.grounded);
}

async function captureTier(tier, first) {
  const old = await state();
  if (!first) await page.keyboard.press('q');
  await waitFor((tier, frames) => {
    const now = window.__opencity.getState();
    return now.quality === tier && now.frames > frames;
  }, tier, first ? 0 : old.frames);
  await waitFor(() => window.__opencity.getState().player.grounded);
  if (tier === 'HIGH' || tier === 'MEDIUM') await waitFrames(2, tier);
  await delay(350);
  const baseline = await state();
  await delay(750);
  const sample = await state();
  assert.ok(sample.calls > 0 && sample.triangles > 0);
  assert.equal(sample.staticBodies, 11);
  assert.equal(sample.bodies, 12 + sample.vehicles.cars.filter(car => car.tier !== 'minimal').length);
  assert.equal(sample.steps - baseline.steps, 0, 'idle physics must stop');
  assert.equal(sample.vehicles.rays - baseline.vehicles.rays, 0, 'parked suspension must idle with the world');
  assert.equal(sample.camera.sweeps, 0);
  if (tier === 'LOW' || tier === 'MINIMAL') assert.equal(sample.frames - baseline.frames, 0, 'idle rendering must stop');
  if (tier === 'HIGH') assert.ok(sample.shadowDraw.calls > sample.calls, 'include the shadow-map refresh in the report');
  else assert.equal(sample.shadowDraw, null);
  report.tiers[tier] = {
    calls: sample.calls, triangles: sample.triangles, shadowRefresh: sample.shadowDraw,
    staticBodies: sample.staticBodies, bodies: sample.bodies, visibleChunks: sample.visibleChunks,
    idleSampleMs: 750, idleFrames: sample.frames - baseline.frames,
    idleSteps: sample.steps - baseline.steps, idleCameraSweepsPerFrame: sample.camera.sweeps,
  };
  await page.screenshot({ path: resolve(out, `opencity-${tier.toLowerCase()}.png`) });
}

async function sampleFrameTimes(durationMs = 900) {
  return page.evaluate(async durationMs => {
    const samples = [];
    let previousFrame = -1;
    let previousTime;
    const end = performance.now() + durationMs;
    while (performance.now() < end) {
      await new Promise(requestAnimationFrame);
      const { frames } = window.__opencity.getState();
      const now = performance.now();
      if (frames !== previousFrame) {
        if (previousTime !== undefined) samples.push(now - previousTime);
        previousFrame = frames;
        previousTime = now;
      }
    }
    samples.sort((a, b) => a - b);
    const percentile = p => samples[Math.min(samples.length - 1, Math.floor(samples.length * p))] ?? 0;
    return {
      renders: samples.length + 1,
      medianMs: Number(percentile(0.5).toFixed(2)),
      p95Ms: Number(percentile(0.95).toFixed(2)),
      maxMs: Number((samples.at(-1) ?? 0).toFixed(2)),
    };
  }, durationMs);
}

async function smoke() {
  assert.ok(chrome, 'Set CHROME_PATH to the Chrome or Edge executable');
  const index = resolve(root, 'dist/index.html');
  assert.ok(existsSync(index), 'Run npm run build first');
  const entryFiles = ['index.html', 'vite.config.js', 'package.json'];
  const timestamps = await Promise.all(entryFiles.map(file => stat(resolve(root, file)).then(info => info.mtimeMs)));
  timestamps.push(await newestFile(resolve(root, 'src/game')));
  assert.ok(Math.max(...timestamps) <= (await stat(index)).mtimeMs, 'dist is older than the game source. Run npm run build.');
  server = await preview({ root, preview: { host: '127.0.0.1', port: 5328 } });
  const base = server.resolvedUrls.local[0];
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    defaultViewport: viewport,
  });
  report.browser = await browser.version();
  report.viewport = viewport;
  report.renderer = 'ANGLE SwiftShader';
  page = await browser.newPage();
  page.setDefaultTimeout(14_000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', response => {
    const url = new URL(response.url());
    const asset = extname(url.pathname);
    if (response.status() >= 400 || asset && asset !== '.html' && response.headers()['content-type']?.includes('text/html')) {
      report.errors.push(`Invalid response ${response.status()} for ${response.url()}`);
    }
  });
  const started = Date.now();
  if (process.argv.includes('--combat-only')) {
    await smokeCombat({ page, state, waitFor, sampleFrameTimes, city, report, out, base });
    assert.deepEqual(report.errors, []);
    report.checks.push('No console, page or asset errors');
    return;
  }
  await page.goto(new URL('?quality=high&debug=1', base).href, { waitUntil: 'load' });
  await waitFor(() => window.__opencity?.getState().frames > 0);
  assert.equal((await state()).quality, 'HIGH');
  report.loadSeconds = Number(((Date.now() - started) / 1000).toFixed(2));
  report.checks.push('Production build loaded with CharacterCreator and HIGH selected by query');
  for (const tier of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) await captureTier(tier, tier === 'HIGH');
  assert.ok(report.tiers.HIGH.calls > report.tiers.MINIMAL.calls);
  assert.ok(report.tiers.HIGH.triangles > report.tiers.MINIMAL.triangles);
  report.checks.push('Q switched all tiers at runtime and idle physics stayed stopped');

  const resourceBaseline = (await state()).memory;
  for (let index = 0; index < 24; index++) {
    const previous = await state();
    await page.keyboard.press('q');
    await waitFor((tier, frames) => {
      const now = window.__opencity.getState();
      return now.quality !== tier && now.frames > frames;
    }, previous.quality, previous.frames);
  }
  await teleport(city.spawns.player);
  const repeatedResources = (await state()).memory;
  report.qualityResources = { baseline: resourceBaseline, after24Switches: repeatedResources };
  assert.deepEqual(repeatedResources, resourceBaseline, 'tier switching must not leak geometries, textures or materials');
  report.checks.push('Renderer geometry, texture and material counts stayed stable after 24 tier switches');

  report.frameTimesByTier = {};
  let measuredTier = (await state()).quality;
  for (const tier of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) {
    if (measuredTier !== tier) {
      const beforeSwitch = await state();
      await page.keyboard.press('q');
      await waitFor((quality, frames) => {
        const now = window.__opencity.getState();
        return now.quality === quality && now.frames > frames;
      }, tier, beforeSwitch.frames);
      measuredTier = tier;
    }
    await page.keyboard.down('w');
    report.frameTimesByTier[tier] = await sampleFrameTimes(900);
    await page.keyboard.up('w');
  }
  await teleport(city.spawns.player);
  report.checks.push('Frame intervals sampled during active walking in every quality tier');

  await page.click('#capture');
  await waitFor(() => window.__opencity.getState().pointerLocked);
  const initialAim = (await state()).player.cameraYaw;
  await page.mouse.move(640, 400);
  await page.mouse.move(670, 400);
  await waitFor(yaw => Math.abs(window.__opencity.getState().player.cameraYaw - yaw) > 0.025, initialAim);
  report.checks.push('Click captured the pointer and mouse movement rotated the camera');
  await teleport(city.spawns.player);

  await page.keyboard.down('w');
  await waitFor(z => {
    const { player } = window.__opencity.getState();
    return player.gait === 'walk' && player.position[2] < z - 0.65;
  }, spawnZ);
  const walked = await state();
  await page.keyboard.down('Shift');
  await waitFor(z => {
    const { player } = window.__opencity.getState();
    return player.gait === 'run' && player.position[2] < z - 0.85;
  }, walked.player.position[2]);
  const ran = await state();
  await page.keyboard.up('Shift');
  await page.keyboard.up('w');
  assert.equal(ran.camera.sweeps, 1, 'a moving camera uses one obstacle sweep per frame');
  report.movement = {
    walkMetres: Number((spawnZ - walked.player.position[2]).toFixed(2)),
    sprintMetres: Number((walked.player.position[2] - ran.player.position[2]).toFixed(2)),
    movingCameraSweepsPerFrame: ran.camera.sweeps,
  };

  await page.keyboard.press('Space');
  await waitFor(() => {
    const { player } = window.__opencity.getState();
    return !player.grounded && player.position[1] > 0.6 && player.gait === 'fall';
  });
  report.movement.jumpSampleY = Number((await state()).player.position[1].toFixed(2));
  await waitFor(() => window.__opencity.getState().player.grounded);
  report.checks.push('W walked, Shift selected the run clip and Space jumped and landed');

  await teleport(city.spawns.player);
  await page.keyboard.down('a');
  await waitFor(x => window.__opencity.getState().player.position[0] < x - 2, spawnX);
  await waitFor(() => window.__opencity.getState().player.position[1] < 0.08);
  await page.keyboard.up('a');
  await page.keyboard.down('d');
  await waitFor(x => {
    const { player } = window.__opencity.getState();
    return player.grounded && player.position[0] >= x - 0.4 && player.position[1] > 0.12;
  }, spawnX);
  await page.keyboard.up('d');
  report.checks.push('Capsule walked down and back up a physical curb');

  const building = city.blocks.find(block => block.row === 2 && block.column === 3).buildings[0];
  const wall = building.x + building.width / 2;
  const wallSpawn = { position: [wall + 0.54, city.grid.curb, building.z], yaw: Math.PI / 2 };
  await teleport(wallSpawn);
  await waitFor(() => window.__opencity.getState().camera.obstructed);
  const wallCameraState = await state();
  report.movement.obstructedCameraMetres = Number(wallCameraState.camera.distance.toFixed(2));
  assert.ok(report.movement.obstructedCameraMetres < 1);
  assert.equal(cameraInsideBuilding(wallCameraState.camera.position), false, 'obstructed camera must remain outside the test building');
  await teleport({ ...wallSpawn, yaw: -Math.PI / 2 });
  await page.keyboard.down('w');
  const beforeWall = await state();
  await waitFor(steps => window.__opencity.getState().steps >= steps + 45, beforeWall.steps);
  await page.keyboard.up('w');
  const stopped = await state();
  assert.ok(stopped.player.position[0] >= wall + 0.29 && stopped.player.position[0] < wall + 0.46);
  report.movement.wallClearanceMetres = Number((stopped.player.position[0] - wall).toFixed(2));
  report.checks.push('Camera shortened against a building and the capsule was stopped by its wall');

  await page.evaluate(() => window.__opencity.player.setInputEnabled(false));
  await waitFor(() => !window.__opencity.getState().pointerLocked);
  await teleport(city.spawns.player);
  await page.keyboard.down('w');
  await delay(400);
  await page.keyboard.up('w');
  assert.ok(Math.abs((await state()).player.position[2] - spawnZ) < 0.01);
  await page.evaluate(() => window.__opencity.player.setInputEnabled(true));
  const poseContract = (await state()).player;
  assert.deepEqual(Object.keys(poseContract).sort(), ['cameraYaw', 'gait', 'grounded', 'pitch', 'position', 'velocity', 'yaw'].sort());
  assert.equal(poseContract.position.length, 3);
  assert.equal(poseContract.velocity.length, 3);
  assert.equal(await page.evaluate(() => {
    try { window.__opencity.player.teleport({ position: [1, 2], yaw: 0 }); return false; }
    catch (error) { return error instanceof TypeError && /teleport needs/.test(error.message); }
  }), true, 'teleport must reject malformed poses');
  report.checks.push('Controller toggled input and teleported in world coordinates');

  await page.keyboard.down('w');
  const beforeBlur = await state();
  await waitFor(z => window.__opencity.getState().player.position[2] < z - 0.25, beforeBlur.player.position[2]);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.keyboard.up('w');
  const afterBlur = await state();
  await delay(500);
  const settledAfterBlur = await state();
  assert.ok(Math.abs(settledAfterBlur.player.position[2] - afterBlur.player.position[2]) < 0.16,
    'window blur must clear held movement');
  report.focusLoss = {
    coastMetres: Number(Math.abs(settledAfterBlur.player.position[2] - afterBlur.player.position[2]).toFixed(3)),
    pointerLocked: settledAfterBlur.pointerLocked,
  };
  await page.click('#capture');
  await waitFor(() => window.__opencity.getState().pointerLocked);
  await page.keyboard.down('w');
  await waitFor(z => window.__opencity.getState().player.position[2] < z - 0.15,
    (await state()).player.position[2]);
  await page.evaluate(() => document.exitPointerLock());
  await waitFor(() => !window.__opencity.getState().pointerLocked);
  await page.keyboard.up('w');
  report.checks.push('Window blur and pointer-lock loss cleared held movement');

  await page.evaluate(spawn => {
    window.__opencity.player.teleport({ position: [spawn[0], 2.2, spawn[1]], yaw: 0 });
    const until = performance.now() + 550;
    while (performance.now() < until) { /* simulate a long main-thread frame */ }
  }, [spawnX, spawnZ]);
  await waitFor(() => window.__opencity.getState().player.grounded);
  report.longFrameLandingY = Number((await state()).player.position[1].toFixed(3));
  assert.ok(report.longFrameLandingY > 0.13 && report.longFrameLandingY < 0.19,
    'a long frame must not let the player fall through the ground');
  report.checks.push('Player landed after a 550 ms main-thread stall');

  const finalPose = await state();
  assert.equal(cameraInsideBuilding(finalPose.camera.position), false, 'follow camera must stay outside building volumes');
  report.checks.push('Follow camera stayed outside building volumes');
  await smokeDriving({ page, state, waitFor, waitFrames, sampleFrameTimes, city, report, out });
  await smokeCombat({ page, state, waitFor, sampleFrameTimes, city, report, out, base });
  assert.deepEqual(report.errors, []);
  report.checks.push('No console, page or asset errors');
}

await mkdir(out, { recursive: true });
try {
  await smoke();
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  if (page) {
    try { report.lastState = await state(); } catch { /* Startup may have failed. */ }
    try { await page.screenshot({ path: resolve(out, 'failure.png') }); } catch { /* Browser may have exited. */ }
  }
  console.error(error);
} finally {
  const cleanup = [];
  if (server) {
    server.httpServer.closeAllConnections();
    cleanup.push(new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve())));
  }
  if (browser) cleanup.push(browser.close());
  for (const result of await Promise.allSettled(cleanup)) {
    if (result.status === 'rejected') {
      report.errors.push(String(result.reason));
      report.passed = false;
    }
  }
  const path = resolve(out, 'report.json');
  await writeFile(path, JSON.stringify(report, null, 2) + '\n');
  console.log(`OpenCity smoke ${report.passed ? 'passed' : 'failed'}. Report: ${path}`);
  if (!report.passed) process.exitCode = 1;
}
