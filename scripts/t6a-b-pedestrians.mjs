import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { COMBAT_QUALITY } from '../src/game/combat/quality.js';
import { generateCity } from '../src/game/city/generate.js';
import { integer, options, run } from './t6a-runner.mjs';

const args = options({ tier: 'MEDIUM', seconds: '300' });
const tier = args.tier.toUpperCase();
assert.ok(['MEDIUM', 'LOW'].includes(tier), 'Choose MEDIUM or LOW');
const seconds = integer(args.seconds, 1, 300);
const city = generateCity();

await run('b', 'pedestrians-' + tier.toLowerCase(), async ({ report, open, capture, check, wait, fixture, screenshot }) => {
  for (const [quality, caps] of Object.entries(COMBAT_QUALITY)) {
    const collisionPage = await open('quality=' + quality.toLowerCase());
    await capture();
    await check('car-hits-pedestrian-' + quality.toLowerCase(), async () => {
      const { car, people } = await fixture('explosion-blast', { distances: [12] });
      await collisionPage.evaluate((id, people) => {
        const test = window.__opencityTest;
        test.setDamageStage(id, 'clean');
        window.__t6aHits = [];
        window.__opencity.on('combat:pedestrian-hit', event => {
          window.__t6aHits.push(event);
          if (event.cause !== 'car' || !people.includes(event.id) || window.__t6aGore) return;
          const start = performance.now();
          const peaks = window.__t6aGore = { particles: 0, bloodDecals: 0, done: false };
          function sample(now) {
            const effects = test.effects();
            for (const key of ['particles', 'bloodDecals']) peaks[key] = Math.max(peaks[key], effects[key]);
            peaks.done = now - start >= 1500;
            if (!peaks.done) requestAnimationFrame(sample);
          }
          requestAnimationFrame(sample);
        });
      }, car, people);
      // The blast fixture holds pedestrians east of the car. Rotate the saved
      // chassis toward them and restore it through the normal checkpoint path.
      await collisionPage.keyboard.press('k');
      await collisionPage.evaluate(id => {
        const key = 'opencity:quicksave:1704';
        const saved = JSON.parse(localStorage.getItem(key));
        const { core, dynamics } = saved.state.driving;
        const yaw = Math.PI / 2;
        core.vehicles.find(car => car.id === id).heading = yaw;
        const car = dynamics.vehicles.find(car => car.id === id);
        car.coreMotion.heading = yaw;
        car.motion.quaternion = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
        localStorage.setItem(key, JSON.stringify(saved));
      }, car);
      await collisionPage.keyboard.press('l');
      await collisionPage.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), car);
      await collisionPage.keyboard.press('f');
      await wait(id => window.__opencityTest.player().car === id, car);
      await collisionPage.keyboard.down('w');
      try {
        await wait(ids => window.__t6aHits.some(hit => ids.includes(hit.id) && hit.cause === 'car'), people);
      } finally {
        await collisionPage.keyboard.up('w');
        report.collisions ??= {};
        report.collisions[quality] = await collisionPage.evaluate((id, people) => ({
          hits: window.__t6aHits, car: window.__opencityTest.car(id),
          people: people.map(window.__opencityTest.person), effects: window.__opencityTest.effects(),
        }), car, people);
      }
      assert.ok(report.collisions[quality].hits.some(hit => people.includes(hit.id) && hit.cause === 'car' && hit.reaction !== 'none'));
      return report.collisions[quality];
    });
    await check('car-hit-gore-' + quality.toLowerCase(), async () => {
      assert.ok(report.collisions?.[quality]?.hits.some(hit => hit.cause === 'car'), 'Collision prerequisite failed');
      await wait(() => window.__t6aGore?.done);
      report.collisionGore ??= {};
      const peaks = report.collisionGore[quality] = await collisionPage.evaluate(() => window.__t6aGore);
      for (const [effect, cap] of [['particles', caps.blood], ['bloodDecals', caps.decals]]) {
        assert.ok(peaks[effect] >= (cap > 0 ? 1 : 0) && peaks[effect] <= cap,
          quality + ' ' + effect + ' peak ' + peaks[effect] + ' outside cap ' + cap);
      }
      return peaks;
    });
  }
  const tiersPage = await open('quality=high');
  await capture();
  await check('runtime-tier-caps', async () => {
    const caps = report.caps = {};
    for (const [quality, cap] of [['HIGH', 8], ['MEDIUM', 6], ['LOW', 4], ['MINIMAL', 2]]) {
      if (quality !== 'HIGH') await tiersPage.keyboard.press('q');
      await wait((quality, cap) => document.querySelector('#quality').textContent === quality &&
        window.__opencityTest.pedestrians().population.active === cap &&
        window.__opencityTest.effects().limits.people === cap, quality, cap);
      caps[quality] = await tiersPage.evaluate(() => window.__opencityTest.pedestrians().population.active);
      await screenshot('cap-' + quality.toLowerCase());
    }
    return caps;
  });

  const page = await open('quality=' + tier);
  await capture();
  const samples = report.samples = [];
  const [x, y, z] = city.spawns.player.position;
  const started = performance.now();
  await check('pedestrian-soak', async () => {
    for (let next = 0; ; next = Math.min(next + 2000, seconds * 1000)) {
      await delay(Math.max(0, started + next - performance.now()));
      if (next % 20_000 === 0) {
        const leg = next / 20_000;
        await page.evaluate((position, yaw) => window.__opencity.player.teleport({ position, yaw }),
          [x, y, z + Math.floor(leg / 2) % 3 * city.grid.pitch], leg % 2 ? Math.PI : 0);
      }
      samples.push(await page.evaluate(() => {
        const { population, actors } = window.__opencityTest.pedestrians();
        return { time: performance.now(), ...population, actors: actors.filter(actor => !actor.expired && actor.health > 0) };
      }));
      if (next === seconds * 1000) break;
    }
    const final = samples.at(-1);
    assert.equal(samples[0].active, tier === 'MEDIUM' ? 6 : 4);
    assert.equal(final.stallEvents, 0);
    assert.ok(final.recycled > 0, 'Expected pedestrian recycling');
    assert.ok(final.crossings > 0, 'Expected completed crossings');
    const minTrips = tier === 'MEDIUM' ? 3 : 2;
    assert.ok(final.destinationsReached >= minTrips, `Expected at least ${minTrips} completed walks on ${tier}`);
    assert.ok(final.hiddenDistance > 30 && samples.some(sample => sample.hiddenSimulated > 0));
    assert.ok(samples.every(sample => Math.abs(sample.meanSpeed - sample.meanClipSpeed) < 0.011));
    assert.ok(final.footSlide.samples >= 100 && final.footSlide.meanMetersPerSecond < 0.04 &&
      final.footSlide.maxMeters < 0.01, JSON.stringify(final.footSlide));
    return final;
  });
}, { watchdogSeconds: 470 });
