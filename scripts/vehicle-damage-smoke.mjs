import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(root, 'test-results/opencity-damage');
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find(existsSync);
const report = { passed: false, stages: {}, caps: {}, errors: [] };
let server, browser, page;

async function smoke() {
  assert.ok(chrome, 'Set CHROME_PATH to a Chrome or Edge executable');
  const outDir = process.env.OPENCITY_DAMAGE_BUILD ?? 'dist';
  assert.ok(existsSync(resolve(root, outDir, 'index.html')), 'Run npm run build first');
  server = await preview({ root, build: { outDir }, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_DAMAGE_PORT ?? 5441), strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs(),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  report.browser = await browser.version();
  report.renderer = 'hardware (ANGLE default)';
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', response => {
    const url = new URL(response.url());
    const asset = extname(url.pathname);
    if (response.status() >= 400 || asset && asset !== '.html' && response.headers()['content-type']?.includes('text/html')) {
      report.errors.push(`Invalid response ${response.status()} for ${response.url()}`);
    }
  });
  const wait = (predicate, ...args) => page.waitForFunction(predicate, { polling: 120, timeout: 36_000 }, ...args);
  const shot = name => page.screenshot({ path: resolve(out, `${name}.png`) });
  const fixture = (name, options) => page.evaluate((name, options) => window.__opencityTest.run(name, options), name, options);
  const carsAt = ids => page.evaluate(ids => ids.map(id => window.__opencityTest.car(id)), ids);
  const effects = () => page.evaluate(() => window.__opencityTest.effects());
  const apply = (ids, stage) => page.evaluate((ids, stage) => {
    const test = window.__opencityTest;
    for (const id of ids) test.setDamageStage(id, stage);
  }, ids, stage);
  const storage = () => page.evaluate(() => {
    const key = `opencity:quicksave:${window.__opencity.getState().seed}`;
    return JSON.parse(localStorage.getItem(key)).state.driving;
  });

  const url = new URL('?test=1&debug=1&ambient=off&quality=high', server.resolvedUrls.local[0]);
  if (process.env.OPENCITY_PHYSICS) url.searchParams.set('physics', process.env.OPENCITY_PHYSICS);
  await page.goto(url.href);
  await wait(() => window.__opencityTest && window.__opencity.getFrameCount() > 0);
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  const { cars } = await fixture('vehicle-damage');
  await wait(ids => ids.every(id => Number.isInteger(window.__opencityTest.car(id)?.lod)), cars);
  const pristine = (await effects()).vehicleEffects.engineSmoke;
  assert.equal(pristine.emitters, 0);
  assert.equal(pristine.particles, 0);
  await shot('clean');

  for (const [stage, health] of [['light', 0.58], ['dark', 0.39], ['fire', 0.22]]) {
    await apply(cars, stage);
    if (stage === 'fire') {
      await wait(ids => {
        const { vehicleEffects, effects } = window.__opencityTest.effects();
        return ids.every(id => vehicleEffects.burning.includes(id)) && effects.flames.drawn === ids.length && vehicleEffects.smoke > 0;
      }, cars);
    } else {
      await wait((size, stage) => {
        const stats = window.__opencityTest.effects().vehicleEffects.engineSmoke;
        return stats.emitters === size && stats[stage] >= size * 2 && (stage !== 'dark' || stats.light === 0);
      }, cars.length, stage);
    }
    const states = await carsAt(cars);
    for (const car of states) {
      assert.equal(car.engineStage, stage);
      assert.ok(Math.abs(car.engineHealth - health) < 1e-12);
    }
    const fx = await effects();
    report.stages[stage] = { models: states.map(car => car.modelId), ...fx.vehicleEffects, flames: fx.effects.flames };
    await shot(stage);
  }

  await page.keyboard.press('k');
  const savedFire = (await storage()).engineEffects.filter(({ id }) => cars.includes(id));
  assert.equal(savedFire.length, cars.length);
  assert.ok(savedFire.every(({ stage, fuse }) => stage === 'fire' && fuse > 0 && fuse < 3.2));
  await apply(cars, 'clean');
  assert.equal((await effects()).vehicleEffects.burning.length, 0);
  await page.keyboard.press('l');
  await wait(ids => ids.every(id => window.__opencityTest.effects().vehicleEffects.burning.includes(id)), cars);
  await page.keyboard.press('k');
  const loadedFire = (await storage()).engineEffects.filter(({ id }) => cars.includes(id));
  assert.equal(loadedFire.length, cars.length);
  assert.ok(loadedFire.every(({ id, fuse }) => fuse <= savedFire.find(saved => saved.id === id).fuse));
  await apply(cars, 'dark');
  await page.keyboard.press('k');
  await apply(cars, 'clean');
  await wait(() => window.__opencityTest.effects().vehicleEffects.engineSmoke.particles === 0);
  await page.keyboard.press('l');
  await wait(ids => ids.every(id => window.__opencityTest.car(id)?.engineStage === 'dark') &&
    window.__opencityTest.effects().vehicleEffects.engineSmoke.dark >= ids.length * 2, cars);
  report.checkpoint = { restoredFire: loadedFire, savedFire, restoredSmoke: true };
  await shot('restored-dark');

  for (const tier of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) {
    const budgets = { HIGH: [4, 32], MEDIUM: [3, 20], LOW: [2, 10], MINIMAL: [1, 4] };
    while (await page.$eval('#quality', node => node.textContent) !== tier) {
      const current = await page.$eval('#quality', node => node.textContent);
      await page.keyboard.press('q');
      await wait(current => document.querySelector('#quality').textContent !== current, current);
    }
    const [maxEmitters, maxParticles] = budgets[tier];
    await wait(count => window.__opencityTest.effects().vehicleEffects.engineSmoke.emitters === count, maxEmitters);
    const stats = (await effects()).vehicleEffects.engineSmoke;
    assert.deepEqual(stats.caps, { emitters: maxEmitters, particles: maxParticles });
    assert.ok(stats.particles > 0 && stats.particles <= maxParticles);
    report.caps[tier] = stats;
  }

  const { car } = await fixture('vehicle', { modelId: 'vireo_coupe' });
  await wait(id => Math.hypot(...window.__opencityTest.car(id).linear) <= 0.5, car);
  await page.keyboard.press('f');
  await wait(id => window.__opencityTest.player().car === id, car);
  await apply([car], 'dark');
  await wait(() => document.querySelector('#vehicle-engine').textContent === '39% · Heavy smoke');
  assert.ok(await page.evaluate(() => document.querySelector('.controls').getBoundingClientRect().bottom
    <= document.querySelector('#drive-hud').getBoundingClientRect().top));
  await shot('driver-hud');

  while (await page.$eval('#quality', node => node.textContent) !== 'HIGH') {
    const current = await page.$eval('#quality', node => node.textContent);
    await page.keyboard.press('q');
    await wait(current => document.querySelector('#quality').textContent !== current, current);
  }

  const impact = (id, amount, localPoint, wheel) => page.evaluate(args => ({
    frame: window.__opencity.getFrameCount(), ...window.__opencityTest.impactDamage(...args),
  }), [id, amount, localPoint, wheel]);
  async function shotAfterFrame(name, frame) {
    await wait(frame => window.__opencity.getFrameCount() > frame, frame);
    await shot(name);
  }
  async function frameCar(id, rear = false, { scale = 1, turn = 0 } = {}) {
    const frame = await page.evaluate((id, rear, scale, turn) => {
      const [x, y, z] = window.__opencityTest.car(id).position;
      const frame = window.__opencity.getFrameCount();
      const sign = rear ? -1 : 1;
      window.__opencity.player.teleport({
        position: [x - 4.3 * sign * scale, y, z + 1.8 * sign * scale],
        yaw: Math.atan2(4.3, -1.8) - 0.23 + turn + (rear ? Math.PI : 0),
      });
      return frame;
    }, id, rear, scale, turn);
    await wait(frame => window.__opencity.getFrameCount() > frame, frame);
  }
  const { car: vireo } = await fixture('vehicle', { modelId: 'vireo_coupe' });
  await frameCar(vireo);
  await wait(id => window.__opencityTest.car(id)?.lod === 0, vireo);
  report.visible = {};
  report.visible.dent = await impact(vireo, 0.30, [-0.88, 0.53, 0.5]);
  assert.ok(report.visible.dent.visual.dentedMeshes > 0);
  assert.equal(report.visible.dent.visual.parts.Door_FL, 'open');
  await shotAfterFrame('dent-open-door', report.visible.dent.frame);
  report.visible.glass = await impact(vireo, 0.14, [-0.86, 0.94, 0.45]);
  assert.equal(report.visible.glass.visual.parts.Glass_Door_FL, 'detached');
  await shotAfterFrame('shattered-glass', report.visible.glass.frame);
  await page.waitForFunction(() => window.__opencityTest.damageDebris() === 0, { polling: 120, timeout: 90_000 });
  const { car: halden } = await fixture('vehicle', { modelId: 'halden_suv' });
  await frameCar(halden);
  await wait(id => window.__opencityTest.car(id)?.lod === 0, halden);
  report.visible.wheel = await impact(halden, 0.65, null, 'FL');
  assert.equal((await carsAt([halden]))[0].tires.FL.state, 'detached');
  assert.equal(report.visible.wheel.visual.parts.Wheel_FL, 'detached');
  await shotAfterFrame('detached-wheel', report.visible.wheel.frame + 14);
  report.visible.peakDebris = await page.evaluate(() => window.__opencityTest.damageDebris());
  assert.ok(report.visible.peakDebris > 0 && report.visible.peakDebris <= 24);
  await page.waitForFunction(() => window.__opencityTest.damageDebris() === 0, { polling: 120, timeout: 90_000 });
  report.visible.finalDebris = 0;

  // Split bumpers, per-pane glass and per-lamp breakage on every model: the left flank takes one
  // head and one tail lamp, a frontal hit takes the front bumper and windshield, a rear hit the rest.
  const rearGlass = { aster_sedan: 'Glass_Rear', vireo_coupe: 'Glass_Rear', mote_hatch: 'Glass_Hatch', halden_suv: 'Glass_Tailgate' };
  report.split = {};
  for (const modelId of ['aster_sedan', 'vireo_coupe', 'mote_hatch', 'halden_suv']) {
    const record = report.split[modelId] = {};
    // Damage subtracts health (a wreck ignores further hits), so each hit gets a fresh car.
    const fresh = async rear => {
      const { car } = await fixture('vehicle', { modelId });
      // Closer than the other shots, turned so the avatar does not cover the car.
      await frameCar(car, rear, { scale: 0.75, turn: Number(process.env.OPENCITY_SPLIT_TURN ?? 0.4) * (rear ? -1 : 1) });
      await wait(id => window.__opencityTest.car(id)?.lod === 0, car);
      return car;
    };
    let subject = await fresh(false);
    record.lamp = await impact(subject, 0.34, [-0.9, 0.5, 0.4]);
    assert.equal(record.lamp.visual.parts.Lamp_Head_L, 'detached', `${modelId} left head lamp`);
    assert.equal(record.lamp.visual.parts.Lamp_Tail_L, 'detached', `${modelId} left tail lamp`);
    assert.equal(record.lamp.visual.parts.Lamp_Head_R, undefined, `${modelId} right head lamp survives`);
    assert.equal(record.lamp.visual.parts.Lamp_Tail_R, undefined, `${modelId} right tail lamp survives`);
    await shotAfterFrame(`split-${modelId}-lamp-left`, record.lamp.frame + 8);
    await page.waitForFunction(() => window.__opencityTest.damageDebris() === 0, { polling: 120, timeout: 90_000 });
    subject = await fresh(false);
    record.front = await impact(subject, 0.5, [0, 0.5, 2.2]);
    assert.equal(record.front.visual.parts.Bumper_Front, 'detached', `${modelId} front bumper`);
    assert.equal(record.front.visual.parts.Glass_Windshield, 'detached', `${modelId} windshield`);
    assert.equal(record.front.visual.parts.Lamp_Head_R, 'detached', `${modelId} right head lamp`);
    assert.equal(record.front.visual.parts[rearGlass[modelId]], undefined, `${modelId} rear glass survives`);
    assert.equal(record.front.visual.parts.Bumper_Rear, undefined, `${modelId} rear bumper survives`);
    await shotAfterFrame(`split-${modelId}-bumper-front`, record.front.frame + 14);
    await page.waitForFunction(() => window.__opencityTest.damageDebris() === 0, { polling: 120, timeout: 90_000 });
    subject = await fresh(true);
    record.rear = await impact(subject, 0.5, [0, 0.5, -2.2]);
    assert.equal(record.rear.visual.parts.Bumper_Rear, 'detached', `${modelId} rear bumper`);
    assert.equal(record.rear.visual.parts[rearGlass[modelId]], 'detached', `${modelId} rear glass`);
    assert.equal(record.rear.visual.parts.Lamp_Tail_R, 'detached', `${modelId} right tail lamp`);
    await shotAfterFrame(`split-${modelId}-bumper-rear`, record.rear.frame + 14);
    await page.waitForFunction(() => window.__opencityTest.damageDebris() === 0, { polling: 120, timeout: 90_000 });
  }

  const chain = await fixture('explosion-chain', { count: 4, models: report.stages.fire.models });
  await wait(ids => ids.every(id => window.__opencityTest.car(id)?.destroyed) &&
    window.__opencityTest.effects().vehicleEffects.exploded >= ids.length, chain.cars);
  await page.keyboard.press('k');
  await page.keyboard.press('l');
  const wrecks = await carsAt(chain.cars);
  assert.ok(wrecks.every(car => car.engineStage === 'wreck'));
  assert.equal((await effects()).vehicleEffects.burning.length, 0);
  report.chain = { destroyed: wrecks.map(car => car.modelId), reignitedAfterLoad: false };
  assert.deepEqual(report.errors, []);
}

await mkdir(out, { recursive: true });
try {
  await smoke();
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  console.error(error);
  if (page) {
    try { await page.screenshot({ path: resolve(out, 'failure.png') }); } catch { /* The browser may have stopped. */ }
  }
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(`Vehicle damage smoke ${report.passed ? 'passed' : 'failed'}: ${out}`);
if (!report.passed) process.exitCode = 1;
