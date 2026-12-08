import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD } from './lib/world.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(root, 'test-results/b9');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const parts = new Set((process.argv.find(arg => arg.startsWith('--only='))?.slice(7) ?? 'wall,traffic,tiers').split(','));
const report = { errors: [], cases: {}, tiers: {}, passed: false };
let server, browser, page;

const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 13000, polling: 40 }, ...args);
const call = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
const snap = name => page.screenshot({ path: resolve(out, `${name}.png`) });
const yawOf = ([x, y, z, w]) => Math.atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y));

async function boot(quality, quiet = false) {
  await page?.close();
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.stack ?? error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', response => { if (response.status() >= 400) report.errors.push(`${response.status()} ${response.url()}`); });
  const query = new URLSearchParams({ test: '1', world: WORLD, debug: '1', seed: '1704' });
  if (quality) query.set('quality', quality);
  if (quiet) query.set('ambient', 'off');
  await page.goto(`${server.resolvedUrls.local[0]}?${query}`);
  await page.waitForFunction(() => window.__opencityTest?.capture && window.__opencity.getFrameCount() > 0,
    { timeout: 45000, polling: 80 });
  await page.click('#capture');
  await wait(() => document.pointerLockElement);
  await page.evaluate(() => {
    window.crashes = [];
    for (const type of ['vehicle:impact', 'vehicle:crumple']) window.__opencity.on(type, detail => {
      window.crashes.push({ type, id: detail.id, other: detail.other?.userData?.vehicleId ?? detail.other?.userData?.surface,
        deltaV: detail.deltaV, speed: detail.speed, time: window.__opencityTest.capture().time });
    });
  });
  return page.$eval('#quality', element => element.textContent);
}

async function takeCar(id) {
  await call('approachSeat', id, 'driver');
  await wait(() => !document.getElementById('vehicle-prompt').hidden);
  await page.keyboard.press('KeyF');
  await wait(id => window.__opencityTest.player().car === id, id);
  await delay(800);
}

async function drive(car, other, point) {
  let left = false, right = false, hit;
  const started = Date.now();
  try {
    await page.keyboard.down('KeyW');
    while (!hit && Date.now() - started < 18_000) {
      const state = await call('car', car);
      if (other !== 'concrete') point = (await call('car', other))?.position ?? point;
      const [x, , z] = state.position;
      const angle = Math.atan2(point[0] - x, point[2] - z) - yawOf(state.quaternion);
      const error = Math.atan2(Math.sin(angle), Math.cos(angle));
      if (left !== (error > .045)) {
        left = !left;
        await page.keyboard[left ? 'down' : 'up']('KeyA');
      }
      if (right !== (error < -.045)) {
        right = !right;
        await page.keyboard[right ? 'down' : 'up']('KeyD');
      }
      hit = await page.evaluate((car, other) => window.crashes.find(event =>
        event.id === car && event.other === other && event.type === 'vehicle:impact' && event.speed > 3), car, other);
      if (!hit) await delay(25);
    }
  } finally {
    for (const key of ['KeyW', 'KeyA', 'KeyD']) await page.keyboard.up(key);
  }
  assert.ok(hit, `Keyboard drive missed ${other}`);
  await delay(600);
  return hit;
}

async function seek(time) {
  const state = (await call('capture')).viewer;
  const slider = await page.$('[data-scrub]');
  const box = await slider.boundingBox();
  const fraction = Math.max(0, Math.min(1, (time - state.start) / (state.end - state.start)));
  await page.mouse.click(box.x + 7 + fraction * (box.width - 14), box.y + box.height * .5);
  await wait(() => {
    const viewer = window.__opencityTest.capture().viewer;
    return viewer.frame === viewer.cursor;
  });
  await delay(80);
  return (await call('capture')).viewer;
}

async function drag(dx, dy) {
  await page.mouse.move(640, 310);
  await page.mouse.down();
  await page.mouse.move(640 + dx, 310 + dy, { steps: 9 });
  await page.mouse.up();
}

const damage = (viewer, id) => viewer.history?.cars.find(car => car.id === id)?.damage?.dentedMeshes ?? 0;

async function checkPart(name, run) {
  try { await run(); }
  catch (error) {
    report.errors.push(`${name}: ${error.stack ?? error.message}`);
    await snap(`${name}-failed`).catch(() => {});
    console.error(`${name}: ${error.message}`);
  }
}

async function replayCase(name, car, impact, target) {
  const check = (report.cases[name] = { impact, car, target, liveDent: await call('dentField', car) });
  assert.ok(check.liveDent?.vertices > 0, 'Live contact left no measured dent');
  if (name === 'wall') await page.keyboard.press('KeyV');
  else {
    await page.keyboard.press('Escape');
    await wait(() => document.querySelector('.pause-menu[open]'));
    await page.click('[data-viewer=replay]');
  }
  await wait(() => window.__opencityTest.capture().viewer?.history);
  const frozen = await call('capture');
  const live = await call('car', car);
  // Look back at the nose from the near side and frame the bodywork.
  await drag(170, 38);
  await page.mouse.wheel({ deltaY: -165 });
  await seek(impact.time - 650);
  await wait(id => window.__opencityTest.capture().viewer?.history?.cars.some(car => car.id === id && car.lod === 0), car);
  check.before = (await call('capture')).viewer;
  assert.equal(damage(check.before, car), 0);
  await snap(`${name}-orbit-before`);
  await page.select('[data-speed]', '.25');
  await page.click('[data-play]');
  await wait(id => window.__opencityTest.capture().viewer?.history?.cars.some(car => car.id === id && car.damage?.dentedMeshes > 0), car);
  await page.click('[data-play]');
  check.after = (await call('capture')).viewer;
  assert.ok(damage(check.after, car) > 0);
  await snap(`${name}-orbit-after`);
  if (target) {
    check.targetDent = damage(check.after, target) || damage(await seek(impact.time + 440), target);
    assert.ok(check.targetDent > 0, 'Moving traffic target did not crumple in replay');
  }
  const rewind = await seek(impact.time - 800);
  assert.equal(damage(rewind, car), 0, 'Scrubbing backward did not restore the clean bodywork');
  await page.select('[data-camera]', 'chase');
  await snap(`${name}-chase`);
  await page.select('[data-camera]', 'free');
  await page.keyboard.down('KeyE');
  await delay(230);
  await page.keyboard.up('KeyE');
  check.free = (await call('capture')).viewer.camera;
  assert.equal(check.free.mode, 'free');
  const still = await call('capture');
  assert.equal(still.steps, frozen.steps);
  assert.equal(still.time, frozen.time);
  const now = await call('car', car);
  assert.deepEqual(now.position, live.position);
  assert.deepEqual(now.quaternion, live.quaternion);
  assert.equal(now.health, live.health);
  await page.click('[data-close]');
  await wait(time => {
    const state = window.__opencityTest.capture();
    return !state.viewer && state.time > time;
  }, frozen.time);
}

async function photo(quality, menu = false, name = `${quality.toLowerCase()}-photo`) {
  if (menu) {
    await page.keyboard.press('Escape');
    await wait(() => document.querySelector('.pause-menu[open]'));
    await page.click('[data-viewer=photo]');
  } else await page.keyboard.press('KeyZ');
  await wait(() => window.__opencityTest.capture().viewer?.mode === 'photo');
  const advanced = quality === 'MEDIUM' || quality === 'HIGH';
  assert.equal(Boolean(await page.$('[data-dof]')), advanced);
  const before = await call('capture');
  await drag(-36, 20);
  await page.keyboard.down('KeyD');
  await delay(250);
  await page.keyboard.up('KeyD');
  await page.click('[data-fov]', { offset: { x: 52, y: 7 } });
  await page.click('[data-roll]', { offset: { x: 70, y: 7 } });
  await page.click('[data-exposure]', { offset: { x: 80, y: 7 } });
  if (advanced) await page.click('[data-dof]');
  await wait(advanced => window.__opencityTest.capture().viewer.depthOfField === advanced, advanced);
  const after = await call('capture');
  assert.equal(after.time, before.time);
  assert.equal(after.steps, before.steps);
  assert.notDeepEqual(after.viewer.camera.position, before.viewer.camera.position);
  assert.equal(await page.$eval('#game', node => node.dataset.captureHud), 'hidden');
  await snap(`${name}-mode`);
  if (quality === 'MEDIUM') {
    const downloads = resolve(out, 'downloads');
    await mkdir(downloads, { recursive: true });
    const old = await readdir(downloads);
    const client = await page.createCDPSession();
    await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await page.click('[data-save]');
    await wait(() => document.querySelector('[data-status]').textContent === 'PNG saved.');
    let file;
    for (let i = 0; i < 50 && !file; i++) {
      await delay(100);
      file = (await readdir(downloads)).find(name => name.endsWith('.png') && !old.includes(name));
    }
    assert.ok(file, 'Browser did not save a PNG');
    const png = await readFile(resolve(downloads, file));
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), 1280);
    assert.equal(png.readUInt32BE(20), 800);
    await writeFile(resolve(out, `${name}.png`), png);
  }
  await page.click('[data-close]');
  return after.viewer;
}

const unlock = await acquireBuildLock(root);
try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: process.env.OPENCITY_REPLAY_BUILD ? { outDir: process.env.OPENCITY_REPLAY_BUILD } : undefined,
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_REPLAY_PORT ?? 5593), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 } });
  const cdp = await browser.target().createCDPSession();
  const { gpu } = await cdp.send('SystemInfo.getInfo');
  report.gpu = gpu;
  assert.match(gpu.auxAttributes.glRenderer, /D3D11|Vulkan|OpenGL/i);
  assert.doesNotMatch(gpu.auxAttributes.glRenderer, /SwiftShader|llvmpipe/i);
  if (parts.has('wall')) await checkPart('wall', async () => {
    assert.equal(await boot(undefined, true), 'MEDIUM');
    await snap('default-boot');
    // SMOKE-FIX: the wall used to be found with buildingAt, which only knows the legacy block buildings (the real city's are B9 sites,
    // so there was "no wall north of the plaza"), and the line to it was never checked: a parked car, a kerb post or a storefront on
    // the way dented the car before the wall did. Now the physics picks the line: from the car's start, 26 m south of the fixture yard,
    // five rays (both sides of the car, low and high) must all meet one concrete wall 56-100 m north (inside the loaded physics tiles),
    // with nothing else in between, and the start must be open ground.
    const plaza = await call('plaza');
    const line = await page.evaluate(([x, y, z]) => {
      const T = window.__opencityTest;
      for (const dx of [0, 6, -6, 12, -12, 18, -18, 24, -24, 30, -30, 36, -36]) {
        const sx = x + dx, sz = z - 26;
        const floor = T.rayFirst([sx, y + 30, sz], [sx, y - 2, sz]);
        if (!floor || floor.point[1] > y + 0.3) continue;
        const hits = [[-1.2, 0.55], [0, 0.55], [1.2, 0.55], [-1.2, 1.3], [1.2, 1.3]]
          .map(([side, up]) => T.rayFirst([sx + side, y + up, sz], [sx + side, y + up, sz + 100]));
        if (hits.some(hit => !hit || hit.surface !== 'concrete' || hit.distanceM < 56)) continue;
        const near = Math.min(...hits.map(hit => hit.distanceM)), far = Math.max(...hits.map(hit => hit.distanceM));
        if (far - near < 1.5) return { dx, wall: near - 26 };
      }
      return null;
    }, plaza);
    assert.ok(line, 'No clear run at a wall north of the fixture yard');
    const { cars: [car] } = await call('run', 'vehicle-crash', {
      cars: [{ modelId: 'aster_sedan', at: [line.dx, -26], yaw: 0 }], watch: [line.dx - 5, -29],
    });
    await takeCar(car);
    const impact = await drive(car, 'concrete', [plaza[0] + line.dx, 0, plaza[2] + line.wall + 5]);
    await replayCase('wall', car, impact);
    report.cases.wall.photo = await photo('MEDIUM', false, 'wall-photo');
    console.log(`wall: ${(impact.speed * 3.6).toFixed(1)} km/h, dents replayed and PNG saved`);
  });
  if (parts.has('traffic')) await checkPart('traffic', async () => {
    await boot();
    await snap('default-traffic-city');
    // SMOKE-FIX: in the real city the plaza street (the traffic-crash default) is a busy downtown street; ambient cars queued between the test
    // car and its target and the chase ran into them. Clear the ambient traffic round the run before staging, as the L1 LOD shots do.
    const yard = await call('plaza');
    await call('clearTraffic', yard[0], yard[2], 160);
    const { traffic, other: car } = await call('run', 'traffic-crash', { role: 'victim', gap: 34, speed: 8, testModel: 'aster_sedan' });
    await takeCar(car);
    const impact = await drive(car, traffic, (await call('car', traffic)).position);
    await replayCase('traffic', car, impact, traffic);
    console.log(`traffic: ${(impact.speed * 3.6).toFixed(1)} km/h, both cars dented`);
  });
  if (parts.has('tiers')) for (const quality of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) await checkPart(quality.toLowerCase(), async () => {
    assert.equal(await boot(quality), quality);
    await call('run', 'perf-drive');
    await call('benchmarkContinuousRender');
    await page.keyboard.down('ArrowUp');
    for (let leg = 0; leg < 4; leg++) {
      await delay(5400);
      if (leg < 3) await call('benchmarkAction');
    }
    await page.keyboard.up('ArrowUp');
    const state = await call('capture');
    report.tiers[quality] = { recording: state.recording };
    if (quality === 'MINIMAL') {
      assert.equal(state.recording.samples, 0);
      await page.keyboard.press('KeyV');
      assert.match(await page.$eval('#vehicle-message', element => element.textContent), /available on Low/);
    } else {
      assert.ok(state.recording.samples >= 130, 'Insufficient timing samples');
      if (quality === 'MEDIUM') assert.ok(state.recording.p95 <= .3);
      await page.keyboard.press('KeyV');
      await wait(() => window.__opencityTest.capture().viewer?.history);
      const { viewer } = await call('capture');
      report.tiers[quality].length = viewer.end - viewer.start;
      assert.ok(report.tiers[quality].length > 19_800 && report.tiers[quality].length <= 20_000);
      await snap(`${quality.toLowerCase()}-replay`);
      await page.click('[data-close]');
    }
    report.tiers[quality].photo = await photo(quality, quality === 'MINIMAL');
    console.log(`${quality} recording: ${JSON.stringify(state.recording)}`);
  });
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  if (page) await snap('failed').catch(() => {});
  report.failure = error.stack ?? error.message;
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.close();
  unlock();
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
}
