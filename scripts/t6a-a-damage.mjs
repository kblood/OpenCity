import assert from 'node:assert/strict';
import { generateCity } from '../src/game/city/generate.js';
import { lane } from './t6a-a-runner.mjs';

const models = ['aster_sedan', 'vireo_coupe', 'mote_hatch', 'halden_suv'];
const tiers = { high: 4, medium: 3, low: 2, minimal: 1 };

await lane('damage', async ({ open, test, enter, wait, shot, check }) => {
  let page;
  const lineup = async tier => {
    page = await open(tier);
    const { cars } = await test('run', 'vehicle-damage');
    await wait(ids => ids.every(id => Number.isInteger(window.__opencityTest.car(id)?.lod)), cars);
    return cars;
  };
  const apply = (ids, stage) => page.evaluate((ids, stage) => ids.map(id =>
    window.__opencityTest.setDamageStage(id, stage)), ids, stage);
  const read = ids => page.evaluate(ids => ids.map(id => window.__opencityTest.car(id)), ids);
  const fireVisible = ids => wait(ids => {
    const { vehicleEffects, effects } = window.__opencityTest.effects();
    return ids.every(id => vehicleEffects.burning.includes(id)) &&
      effects.flames.drawn > 0 && vehicleEffects.smoke > 0;
  }, ids);

  for (const stage of ['clean', 'light', 'dark', 'fire']) {
    await check('Four models at ' + stage + ' damage stage', async () => {
      const cars = await lineup('high');
      await apply(cars, stage);
      if (stage === 'fire') await fireVisible(cars);
      if (stage === 'light' || stage === 'dark') {
        await wait(stage => window.__opencityTest.effects().vehicleEffects.engineSmoke[stage] >= 8, stage);
      }
      const states = await read(cars);
      assert.deepEqual(states.map(car => car.modelId), models);
      assert.ok(states.every(car => car.engineStage === stage));
      if (stage === 'clean') {
        assert.equal((await test('effects')).vehicleEffects.engineSmoke.particles, 0);
      }
      await shot('lineup-' + stage);
      return states.map(({ modelId, engineStage, engineHealth }) => ({ modelId, engineStage, engineHealth }));
    });
  }

  await check('Real front collision damages the chassis and engine', async () => {
    page = await open();
    const seed = await page.evaluate(() => window.__opencity.getState().seed);
    const city = generateCity({ seed });
    const plaza = city.blocks.find(block => block.plaza);
    const closest = city.blocks.flatMap(block => block.buildings).sort((a, b) =>
      Math.hypot(a.x - plaza.x, a.z - plaza.z) - Math.hypot(b.x - plaza.x, b.z - plaza.z))[0];
    const yaw = Math.atan2(closest.x - plaza.x, closest.z - plaza.z);
    const { car } = await test('run', 'vehicle', { yaw });
    await enter(car);
    await page.keyboard.down('w');
    try {
      await wait(id => {
        const car = window.__opencityTest.car(id);
        return car.health < 1 && car.engineHealth < 1 && window.__opencity.getDriveState().impacts > 0;
      }, car);
    } finally { await page.keyboard.up('w'); }
    await shot('collision');
    return await test('car', car);
  });

  await check('Dark engine takes longer to accelerate from rest to 15 m/s', async () => {
    const samples = {};
    for (const stage of ['clean', 'dark']) {
      page = await open();
      const { car } = await test('run', 'perf-drive');
      await page.keyboard.down('Space');
      try {
        await wait(() => Math.abs(window.__opencity.getDriveState().car.speed) < 0.15);
      } finally { await page.keyboard.up('Space'); }
      await apply([car], stage);
      samples[stage] = await page.evaluate(async () => {
        const game = window.__opencity;
        const { steps: start, impacts } = game.getDriveState();
        let maxSpeed = 0;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
        try {
          while (game.getDriveState().steps - start < 1320) {
            await new Promise(requestAnimationFrame);
            const state = game.getDriveState();
            maxSpeed = Math.max(maxSpeed, state.car.speed);
            if (state.impacts > impacts) return { collision: true, maxSpeed };
            if (maxSpeed >= 15) return { stepsTo15: state.steps - start, maxSpeed };
          }
          return { stepsTo15: null, maxSpeed };
        } finally { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' })); }
      });
    }
    const { clean, dark } = samples;
    assert.ok(!clean.collision && !dark.collision && clean.stepsTo15 &&
      (dark.stepsTo15 === null ? dark.maxSpeed < 15 : dark.stepsTo15 > clean.stepsTo15 * 1.1),
      JSON.stringify(samples));
    return samples;
  });

  for (const [tier, cap] of Object.entries(tiers)) {
    await check(tier + ' smoke, fire and four-burning-car frame times', async () => {
      const cars = await lineup(tier);
      await page.evaluate(() => window.__opencity.waitForActivation());
      await apply(cars, 'dark');
      await wait(cap => {
        const smoke = window.__opencityTest.effects().vehicleEffects.engineSmoke;
        return smoke.emitters === cap && smoke.dark > 0;
      }, cap);
      const smoke = (await test('effects')).vehicleEffects.engineSmoke;
      await shot(tier + '-smoke');
      await apply(cars, 'fire');
      await fireVisible(cars);
      const intervals = await page.evaluate(async ids => {
        const samples = [];
        const started = performance.now();
        let frames = window.__opencity.getFrameCount();
        let previous = started;
        while (performance.now() - started < 900) {
          const now = await new Promise(requestAnimationFrame);
          const effects = window.__opencityTest.effects().vehicleEffects;
          if (!ids.every(id => effects.burning.includes(id))) break;
          const rendered = window.__opencity.getFrameCount();
          if (rendered !== frames) {
            samples.push(now - previous);
            frames = rendered;
            previous = now;
          }
        }
        return samples.sort((a, b) => a - b);
      }, cars);
      assert.ok(intervals.length >= 5, 'Insufficient rendered frames: ' + intervals.length);
      await shot(tier + '-fire');
      return { smoke, count: intervals.length, medianMs: intervals[Math.floor(intervals.length / 2)],
        p95Ms: intervals[Math.ceil(intervals.length * 0.95) - 1], maxMs: intervals.at(-1) };
    });
  }

  await check('Quick-load restores the remaining fuse and the car explodes', async () => {
    page = await open();
    const { car } = await test('run', 'vehicle');
    const storage = () => page.evaluate(id => {
      const key = 'opencity:quicksave:' + window.__opencity.getState().seed;
      return JSON.parse(localStorage.getItem(key))?.state.driving.engineEffects?.find(effect => effect.id === id);
    }, car);
    await apply([car], 'fire');
    await wait(() => window.__opencityTest.effects().vehicleEffects.smoke > 0);
    await new Promise(resolve => setTimeout(resolve, 750));
    await page.keyboard.press('k');
    const saved = await storage();
    assert.ok(saved?.stage === 'fire' && saved.fuse > 0 && saved.fuse < 2.9, JSON.stringify(saved));
    await apply([car], 'clean');
    assert.equal((await test('car', car)).engineStage, 'clean');
    await page.keyboard.press('l');
    await wait(id => window.__opencityTest.car(id)?.engineStage === 'fire', car);
    await page.keyboard.press('k');
    const loaded = await storage();
    assert.ok(loaded?.stage === 'fire' && loaded.fuse <= saved.fuse && loaded.fuse > saved.fuse - 0.5,
      JSON.stringify({ saved, loaded }));
    await shot('restored-fire');
    await wait(id => window.__opencityTest.car(id)?.destroyed &&
      window.__opencityTest.effects().vehicleEffects.exploded > 0, car);
    await shot('exploded');
    return { saved, loaded };
  });

  await check('NPC traffic keeps engine damage and its tire can still be shot', async () => {
    page = await open();
    const { car } = await test('run', 'traffic-car');
    assert.ok((await test('car', car)).driver);
    await apply([car], 'dark');
    await page.keyboard.press('1');
    await page.mouse.down({ button: 'right' });
    try {
      await test('trackWheel', car, 'FL');
      await wait(() => !document.querySelector('#crosshair').hidden);
      for (let attempt = 0; attempt < 4; attempt++) {
        const count = await page.evaluate(() => window.__opencity.combat.getState().shots);
        await wait(() => window.__opencity.combat.getState().readyToFire);
        await page.mouse.down();
        await page.mouse.up();
        await wait(shots => window.__opencity.combat.getState().shots > shots, count);
        if ((await test('car', car)).tires.FL.damage) break;
      }
    } finally { await page.mouse.up({ button: 'right' }); }
    const result = await test('car', car);
    assert.equal(result.engineStage, 'dark');
    assert.ok(result.tires.FL.damage > 0, 'No tire damage after four tracked shots');
    await shot('traffic-tire');
    return result;
  });

  await check('Damage follows a carjacked vehicle into player ownership', async () => {
    page = await open();
    const { car } = await test('run', 'carjack', { variant: 'passenger' });
    await apply([car], 'light');
    const before = await test('car', car);
    assert.ok(before.driver && before.driver !== 'player');
    await enter(car);
    const after = await test('car', car);
    assert.equal(after.occupants.driver, 'player');
    assert.equal(after.engineStage, 'light');
    assert.equal(after.engineHealth, before.engineHealth);
    await shot('carjacked');
    return { before, after };
  });
});
