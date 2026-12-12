// T2: parked cars as the player meets them. On each quality tier: stand on a downtown street, look at the cars, walk up to a
// locked one, break in (F), hear the alarm and see the wanted system react, drive it into another parked car, leave and
// come back (the dent is still there), and on HIGH wait for the city to park a replacement for the stolen car.
//   node scripts/gpu-run.mjs -- node scripts/t2-parked-smoke.mjs --tiers=HIGH,MEDIUM,LOW,MINIMAL --out=test-results/t2/smoke
// Real input (pointer capture, F, W). Fixtures only place the player at a door (approachSeat) and set a car down at rest
// (placeCar) so the crash is a real drive-in. Fails on console or page errors or a step that does not happen.
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { WORLD } from './lib/world.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const option = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const dist = option('dist', 'dist');
const out = resolve(root, option('out', 'test-results/t2/smoke'));
const tiers = option('tiers', 'HIGH,MEDIUM,LOW,MINIMAL').split(',');
const refillWait = Number(option('refill-wait', 110)) * 1000;
const port = Number(option('port', 5422));
const ambient = option('ambient', 'off') === 'off' ? '&ambient=off' : '';
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);

// R7-8b: the street and the far spot are anchors (downtown-street, suburb-street), the same names in both worlds; the camera looks along the anchor's heading.
let STREET, AWAY;
const placesFrom = anchors => {
  const a = anchors['downtown-street'], [fx, fz] = [Math.sin(a.yaw), Math.cos(a.yaw)];
  STREET = { stand: a.position, eye: [a.position[0] - fx * 16, 1.7, a.position[2] - fz * 16], look: [a.position[0] + fx * 40, 1.0, a.position[2] + fz * 40] };
  AWAY = anchors['suburb-street'].position;
};
const report = { tiers: {}, errors: [], passed: false };
let server, browser, page;
const wait = (fn, timeout = 20_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const parking = () => page.evaluate(() => window.__opencityTest.parking());
const carState = id => page.evaluate(id => window.__opencityTest.car(id), id);
const teleport = position => page.evaluate(position => window.__opencity.player.teleport({ position, yaw: 0 }), position);

try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 240_000,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 720 } });
  for (const tier of tiers) {
    const record = report.tiers[tier] = { steps: [] };
    const step = (name, detail = {}) => { record.steps.push({ name, ...detail }); console.log(`t2 ${tier} ${name}`, JSON.stringify(detail)); };
    const shot = name => page.screenshot({ path: resolve(out, `${tier}-${name}.png`) });
    page = await browser.newPage();
    page.on('pageerror', error => report.errors.push(`${tier}: ${error.stack ?? error.message}`));
    page.on('console', message => { if (message.type() === 'error') report.errors.push(`${tier}: ${message.text()}`); });
    await page.goto(new URL(`?test=1&debug=1&quality=${tier}${ambient}&world=${WORLD}`, server.resolvedUrls.local[0]).href);
    await wait(() => window.__opencity?.getFrameCount() > 30 && window.__opencityTest, 120_000);
    await page.click('#capture');
    await wait(() => document.pointerLockElement, 10_000);
    placesFrom(await page.evaluate(() => window.__opencityTest.anchors()));

    // 1. The street.
    await teleport(STREET.stand);
    await page.evaluate(({ eye, look }) => window.__opencityTest.lookAt(eye, look), STREET);
    await wait(() => window.__opencityTest.parking().live >= 6, 30_000);
    await delay(2500);
    const street = await parking();
    const view = await page.evaluate(() => window.__opencity.getState());
    step('street', { live: street.live, byDistrict: street.byDistrict, slots: street.slots, draws: view.calls ?? view.draws, triangles: view.triangles, fps: view.fps });
    await shot('1-street');
    await page.evaluate(() => window.__opencityTest.clearLookAt());

    // 2. A locked car, the prompt, the window, the alarm.
    const here = (await page.evaluate(() => window.__opencityTest.player())).position;
    const candidates = [];
    for (const car of (await parking()).cars) {
      const state = await carState(car.id);
      if (state?.locked && car.position && !state.destroyed) candidates.push({ ...car, distance: flat(car.position, here) });
    }
    candidates.sort((a, b) => (b.alarmed - a.alarmed) || a.distance - b.distance);
    const target = candidates.find(car => car.alarmed && car.distance < 40) ?? candidates[0];
    assert.ok(target, 'a locked parked car near the player');
    record.alarmedCar = Boolean(target.alarmed);
    await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), target.id);
    await wait(() => !document.getElementById('vehicle-prompt').hidden, 10_000);
    const prompt = await page.evaluate(() => document.getElementById('vehicle-prompt').dataset.action);
    step('prompt', { text: prompt, car: target.id, alarmed: target.alarmed });
    assert.match(prompt, /break in/i, 'locked cars offer a break-in');
    const shown = await page.evaluate(() => document.getElementById('vehicle-prompt').textContent);
    assert.match(shown, /Break into the car/, 'the prompt text is rendered');
    await page.evaluate(({ eye, look }) => window.__opencityTest.clearLookAt(), STREET);
    await shot('2-prompt');
    const heatBefore = (await page.evaluate(() => window.__opencityTest.wanted())).heat ?? 0;
    await page.keyboard.press('KeyF');
    await wait(() => window.__opencityTest.player().entry, 8_000);
    await delay(400);
    await shot('3-window');
    if (target.alarmed) {
      await wait(() => window.__opencityTest.parking().alarms > 0, 8_000);
      await delay(700);
      await shot('4-alarm-a');
      await delay(350);
      await shot('4-alarm-b');
      const alarm = await parking();
      step('alarm', { alarms: alarm.alarms, total: alarm.alarms });
    }
    await wait(id => { const p = window.__opencityTest.player(); return p.car === id && p.transfer?.kind === 'seated'; }, 40_000, target.id);
    await delay(500);
    const wanted = await page.evaluate(() => window.__opencityTest.wanted());
    step('seated', { heatBefore, heat: wanted.heat, stars: wanted.stars });
    await shot('5-seated');
    const afterTheft = await parking();
    assert.ok(afterTheft.taken >= 1, 'the slot was released by the theft');
    step('theft', { taken: afterTheft.taken, owed: afterTheft.owed, live: afterTheft.live });

    // 3. Drive into another parked car. Set the stolen car down 22 m behind it on its own kerb line, then drive in.
    // SMOKE-FIX: the victim is a kerb car whose own slot gives the heading, and whose 22 m run-up holds no other parked car. The real
    // streets park every kerb slot nose to tail, so the nearest slot (which could be a neighbour) and an unchecked run-up drove the
    // stolen car into the car behind the victim, and the victim's health never moved.
    const others = (await parking()).cars.filter(car => car.id !== target.id && car.position);
    const mine = (await carState(target.id)).position;
    others.sort((a, b) => flat(a.position, mine) - flat(b.position, mine));
    const slotOf = car => page.evaluate((x, z, id) => window.__opencityTest.parkingSlots(x, z, 12).find(slot => slot.id === id),
      car.slotPosition?.[0] ?? car.position[0], car.slotPosition?.[2] ?? car.position[2], car.slot);
    const runUpClear = (car, yaw) => others.every(other => {
      if (other === car) return true;
      const dx = other.position[0] - car.position[0], dz = other.position[2] - car.position[2];
      const along = -(dx * Math.sin(yaw) + dz * Math.cos(yaw)), across = Math.abs(dx * Math.cos(yaw) - dz * Math.sin(yaw));
      return !(along > 0 && along < 24 && across < 2.6);
    });
    let victim = null, slot = null;
    for (const car of others) {
      if (flat(car.position, mine) <= 10) continue;
      const own = await slotOf(car);
      if (own?.kind === 'curb' && runUpClear(car, own.yaw)) { victim = car; slot = own; break; }
    }
    assert.ok(victim, 'another parked car at the kerb with a clear run-up behind it');
    const victimBefore = await carState(victim.id);
    const yaw = slot.yaw;
    const behind = [victim.position[0] - Math.sin(yaw) * 22, victim.position[1] + 0.4, victim.position[2] - Math.cos(yaw) * 22];
    await page.evaluate(({ id, behind, yaw }) => window.__opencityTest.placeCar(id, behind, yaw), { id: target.id, behind, yaw });
    await page.evaluate(({ id }) => window.__opencityTest.followCar(id, [0, 2.6, -7.5], [0, 0.8, 6]), { id: target.id });
    await delay(800);
    await page.keyboard.down('KeyW');
    let impacted = false;
    for (let i = 0; i < 60 && !impacted; i++) {
      await delay(100);
      const now = await carState(victim.id);
      impacted = now && now.health < victimBefore.health - 1e-6;
    }
    await delay(600);
    await shot('6-crash');
    await page.keyboard.up('KeyW');
    await page.keyboard.down('KeyS');
    await delay(1500);
    await page.keyboard.up('KeyS');
    await wait(id => Math.abs(window.__opencityTest.car(id).speed) < 0.4, 20_000, target.id);
    const victimAfter = await carState(victim.id);
    step('crash', { victim: victim.id, healthBefore: +victimBefore.health.toFixed(3), healthAfter: +victimAfter.health.toFixed(3), tier: victimAfter.tier });
    assert.ok(impacted, 'the parked car took damage');
    await page.evaluate(() => window.__opencityTest.clearLookAt());

    // 4. Walk away. A car the crash shoved out of its slot is an ordinary vehicle from then on and stays dented where it
    // stopped; one that stayed in its slot leaves the world with its damage and is the same dented car when the player returns.
    await page.keyboard.press('KeyF');
    await wait(() => window.__opencityTest.player().car === null, 25_000);
    await delay(500);
    const keepSlot = victim.slot;
    const stillParked = (await parking()).cars.some(car => car.id === victim.id && car.slot === keepSlot);
    // The stolen car is left where it stopped, next to the dented car's slot; a car standing in a slot rightly keeps it taken, so move it on.
    await page.evaluate(({ id, away }) => window.__opencityTest.placeCar(id, away, 0), { id: target.id, away: [AWAY[0] - 12, 0.4, AWAY[2] + 12] });
    await teleport(AWAY);
    await delay(1500);
    if (stillParked) {
      await wait(slot => window.__opencityTest.parking().cars.every(car => car.slot !== slot), 30_000, keepSlot);
      const away = await parking();
      step('away', { live: away.live, damaged: away.damaged, retired: away.retired, shoved: false });
      assert.ok(away.damaged >= 1, 'the dent is remembered while the car is away');
      await teleport(STREET.stand);
      await wait(slot => window.__opencityTest.parking().cars.some(car => car.slot === slot), 30_000, keepSlot);
      const again = (await parking()).cars.find(car => car.slot === keepSlot);
      const back = await carState(again.id);
      step('back', { id: again.id, health: +back.health.toFixed(3) });
      assert.ok(back.health < victimBefore.health - 1e-6, 'the dented car is still dented');
    } else {
      const away = await parking();
      step('away', { live: away.live, damaged: away.damaged, retired: away.retired, shoved: true });
      await teleport(STREET.stand);
      await delay(2000);
      const back = await carState(victim.id);
      step('back', { id: victim.id, health: +back.health.toFixed(3), position: back.position.map(v => +v.toFixed(1)) });
      assert.ok(back && back.health < victimBefore.health - 1e-6, 'the shoved car is still dented');
    }
    await shot('7-back');

    // 5. HIGH only: the city parks a replacement for the stolen car (and the crash-wrecked ones) somewhere out of view.
    if (tier === 'HIGH') {
      await teleport(AWAY);
      const started = Date.now();
      await wait(() => window.__opencityTest.parking().refills >= 1, refillWait);
      const refilled = await parking();
      step('refill', { seconds: Math.round((Date.now() - started) / 1000), refills: refilled.refills, forced: refilled.forced, owed: refilled.owed });
    }
    await page.close();
  }
  assert.deepEqual(report.errors, [], 'console or page errors');
  report.passed = true;
} catch (error) {
  report.failure = error.stack ?? error.message;
  console.error(report.failure);
  try { await page.screenshot({ path: resolve(out, 'zz-failure.png') }); } catch { /* no page */ }
  process.exitCode = 1;
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await new Promise(done => server?.httpServer.close(done) ?? done());
  console.log(`t2 smoke: ${report.passed ? 'PASSED' : 'FAILED'}; ${report.errors.length} error(s); ${resolve(out, 'report.json')}`);
}
