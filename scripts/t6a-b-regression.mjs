import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { generateCity } from '../src/game/city/generate.js';
import { carjack, run } from './t6a-runner.mjs';

await run('b', 'regression', async ({ open, capture, check, fixture, wait, report }) => {
  const start = async (tier = 'minimal') => {
    const page = await open('quality=' + tier);
    await capture();
    return page;
  };

  await check('carjacking', async () => {
    const page = await start();
    return carjack({ page, fixture, wait }, 'moving', report.carjack = {});
  });
  await check('traffic-flow', async () => {
    const page = await start('low');
    const city = generateCity();
    const [x, , z] = city.spawns.player.position;
    const flow = report.flow = [];
    for (let index = 0; index <= 3; index++) {
      if (index) await delay(20_000);
      flow.push(await page.evaluate(() => {
        const { time, completed, throughput, recoveries } = window.__opencity.life.getState();
        return { time, completed, throughput, recoveries };
      }));
    }
    assert.ok(flow.slice(1).every((sample, index) => sample.completed > flow[index].completed));
    const nearby = city.laneGraph.intersections.filter(at => Math.hypot(at.x - x, at.z - z) < 70);
    const recurring = nearby.map(({ id }) => ({ id, completed: flow.map(sample => sample.throughput[id] ?? 0) }))
      .filter(({ completed }) => completed.slice(1).filter((value, index) => value > completed[index]).length >= 2);
    assert.ok(recurring.length > 0, 'Expected recurring traffic at a nearby intersection');
    return { flow, recurring };
  });
  await check('wanted-escalation', async () => {
    const page = await start();
    await page.evaluate(() => {
      window.__t6aPolice = [];
      for (const type of ['police:dispatched', 'police:roadblock', 'police:on-foot']) {
        window.__opencity.on(type, detail => window.__t6aPolice.push({ type, ...detail }));
      }
    });
    const stars = [];
    for (let level = 0; level <= 5; level++) stars.push((await fixture('wanted-level', { stars: level })).wanted.stars);
    assert.deepEqual(stars, [0, 1, 2, 3, 4, 5]);
    const dispatched = await page.waitForFunction(() => window.__t6aPolice.find(event => event.type === 'police:dispatched'),
      { timeout: 25_000, polling: 150 });
    const event = await dispatched.jsonValue();
    return { stars, event, wanted: await page.evaluate(() => window.__opencityTest.wanted()) };
  });
  await check('firearms', async () => {
    const page = await start();
    const { car } = await fixture('traffic-car');
    await page.keyboard.press('1');
    await page.mouse.down({ button: 'right' });
    try {
      await page.evaluate(id => window.__opencityTest.trackWheel(id, 'FL'), car);
      for (let attempt = 0; attempt < 4; attempt++) {
        await wait(() => window.__opencity.combat.getState().readyToFire && !document.querySelector('#crosshair').hidden);
        const shots = await page.evaluate(() => window.__opencity.combat.getState().shots);
        await page.mouse.down();
        await page.mouse.up();
        await wait(count => window.__opencity.combat.getState().shots > count, shots);
        const damage = await page.evaluate(id => window.__opencityTest.car(id).tires.FL.damage, car);
        if (damage > 0) return { shots: shots + 1, damage };
      }
      assert.fail('No pistol round damaged the tracked tire');
    } finally { await page.mouse.up({ button: 'right' }); }
  });
  await check('explosion-chain', async () => {
    const page = await start();
    await page.evaluate(() => {
      window.__t6aBlasts = {};
      window.__opencity.on('combat:explosion', ({ id }) => { window.__t6aBlasts[id] = window.__opencity.getFrameCount(); });
    });
    const { cars } = await fixture('explosion-chain', { count: 4 });
    await page.waitForFunction(ids => ids.every(id => window.__opencityTest.car(id)?.destroyed &&
      Object.hasOwn(window.__t6aBlasts, id)), { timeout: 36_000, polling: 150 }, cars);
    const frames = await page.evaluate(ids => ids.map(id => window.__t6aBlasts[id]), cars);
    assert.equal(new Set(frames).size, cars.length);
    return { cars, frames };
  });
  await check('checkpoint-save-load', async () => {
    const page = await start();
    const { car } = await fixture('vehicle');
    const snapshot = () => page.evaluate(id => ({
      car: window.__opencityTest.car(id), inventory: window.__opencityTest.inventory(),
    }), car);
    await page.evaluate(id => window.__opencityTest.setDamageStage(id, 'light'), car);
    const saved = await snapshot();
    await page.keyboard.press('k');
    await page.evaluate(id => window.__opencityTest.setDamageStage(id, 'dark'), car);
    assert.equal((await snapshot()).car.engineStage, 'dark');
    await page.keyboard.press('l');
    const loaded = await snapshot();
    assert.equal(saved.car.engineStage, 'light');
    assert.equal(loaded.car.engineStage, saved.car.engineStage);
    assert.equal(loaded.car.engineHealth, saved.car.engineHealth);
    assert.deepEqual(loaded.inventory, saved.inventory);
    return { saved, loaded };
  });
});
