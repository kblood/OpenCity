import assert from 'node:assert/strict';

export async function smokeScenarios({ page, waitFor, report, base }) {
  const setup = (name, options) => page.evaluate((name, options) => window.__opencityTest.run(name, options), name, options);
  const player = () => page.evaluate(() => window.__opencityTest.player());
  const carState = id => page.evaluate(id => window.__opencityTest.car(id), id);
  const stopped = id => waitFor(id => {
    const car = window.__opencityTest.car(id);
    return Math.hypot(...car.linear) <= 0.5 && Math.hypot(...car.angular) <= 0.6;
  }, id);
  const open = async tier => {
    await page.goto(new URL(`?test=1&debug=1&quality=${tier}`, base).href, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0,
      { polling: 120, timeout: 36_000 });
  };
  const capture = async () => {
    if (await page.evaluate(() => Boolean(document.pointerLockElement))) return;
    await page.click('#capture');
    await waitFor(() => Boolean(document.pointerLockElement));
  };
  const measured = report.scenarios = {};
  await open('minimal');

  const wall = await setup('wall-exit');
  await stopped(wall.car);
  await page.keyboard.press('f');
  assert.equal((await player()).car, null);
  assert.ok((await player()).position[0] > wall.wallX + 2.5);
  const boxed = await setup('boxed-exit');
  await stopped(boxed.car);
  await page.keyboard.press('f');
  assert.equal((await player()).car, null);
  assert.ok((await player()).position[0] > (await carState(boxed.car)).position[0] + 1.5);
  const enclosed = await setup('boxed-exit', { both: true });
  await stopped(enclosed.car);
  await page.keyboard.press('f');
  assert.equal((await player()).car, enclosed.car);
  assert.match((await player()).message, /Both exits are blocked/);
  report.checks.push('Exit used the free door beside a wall or car and preserved the seat when both doors were blocked');

  for (const [scenario, message] of [['burning-car', /on fire/], ['destroyed-car', /destroyed/]]) {
    await setup(scenario);
    await page.keyboard.press('f');
    assert.equal((await player()).car, null);
    assert.match((await player()).message, message);
  }
  await setup('entry-under-fire');
  const hurt = await player();
  assert.equal(hurt.entry, null);
  assert.equal(hurt.car, null);
  assert.ok(hurt.health < 100);
  assert.match(hurt.message, /Entry interrupted/);
  report.checks.push('Burning and wrecked Asters refused entry and a shot interrupted a break-in');

  const roof = await setup('tipped-car');
  await stopped(roof.car);
  await page.keyboard.press('f');
  assert.equal((await player()).car, null);
  const side = await setup('tipped-car', { orientation: 'side' });
  await stopped(side.car);
  await page.keyboard.press('g');
  assert.ok(1 - 2 * (await carState(side.car)).quaternion[2] ** 2 > 0.95);
  await capture();
  const ai = await setup('tipped-car', { driver: 'civilian', orientation: 'side' });
  await waitFor(id => {
    const { quaternion: [x, , z], ambient } = window.__opencityTest.car(id);
    return ambient && 1 - 2 * (x * x + z * z) > 0.95;
  }, ai.car);
  report.checks.push('Player exited an overturned Aster and both player and civilian recovery righted cars');

  const seated = await setup('seated-death');
  assert.equal((await player()).dead, true);
  await waitFor(() => !window.__opencityTest.player().dead);
  assert.equal((await player()).car, null);
  assert.deepEqual((await carState(seated.car)).occupants, {});
  assert.equal((await player()).health, 100);
  assert.equal(await page.$eval('#drive-hud', hud => hud.hidden), true);
  report.checks.push('Lethal damage while seated released the driver seat and returned the player to the hospital on foot');

  for (let stars = 0; stars <= 5; stars++) assert.equal((await setup('wanted-level', { stars })).wanted.stars, stars);
  const chain = await setup('explosion-chain', { count: 4 });
  await page.waitForFunction(ids => ids.every(id => window.__opencityTest.car(id)?.destroyed) &&
    window.__opencity.combat.getState().vehicles.exploded >= 4, { polling: 150, timeout: 36_000 }, chain.cars);
  measured.chain = { cars: chain.cars.length, ...await page.evaluate(() => window.__opencityTest.frameTimes()) };
  report.checks.push('A single ignition propagated through a four-car explosion chain');

  await open('high');
  const hits = await setup('simultaneous-hits', { count: 12 });
  assert.equal(hits.people.length, 12);
  assert.equal(hits.effects.particles, hits.effects.limits.blood);
  await waitFor(() => window.__opencityTest.effects().ragdolls > 0);
  const activeRagdolls = await page.evaluate(() => window.__opencityTest.effects().ragdolls);
  assert.equal(activeRagdolls, hits.effects.limits.ragdolls);
  await waitFor(() => {
    const effects = window.__opencityTest.effects();
    return effects.particles === 0 && effects.bloodDecals > 0;
  });
  measured.hits = await page.evaluate(() => window.__opencityTest.effects());
  measured.hits.peakRagdolls = activeRagdolls;
  measured.hits.peakParticles = hits.effects.particles;
  assert.ok(measured.hits.bloodDecals <= hits.effects.limits.decals);
  report.checks.push('Twelve simultaneous NPC hits exercised the HIGH ragdoll, particle and decal limits');

  await open('minimal');
  await capture();
  const flat = await setup('traffic-flat');
  assert.equal((await carState(flat.car)).tires.FL.state, 'flat');
  await waitFor(id => !window.__opencityTest.car(id)?.driver, flat.car);
  for (const [role, key, amount] of [['civilian', '1', 0.28], ['police', '2', 0.52]]) {
    await capture();
    const target = await setup('traffic-car', { role });
    const { speed: startMps, driver } = await carState(target.car);
    assert.ok(driver && startMps > 0.5);
    if (role === 'police') {
      const wanted = await page.evaluate(() => window.__opencityTest.wanted());
      assert.equal(wanted.state, 'pursuit');
      assert.ok(wanted.units >= 1);
    }
    await page.keyboard.press(key);
    if (role === 'police') await page.keyboard.press('b');
    await page.mouse.down({ button: 'right' });
    try {
      const frames = await page.evaluate(id => {
        window.__opencityTest.trackWheel(id, 'FL');
        return window.__opencity.getFrameCount();
      }, target.car);
      await waitFor(frames => window.__opencity.getFrameCount() > frames &&
        !document.querySelector('#crosshair').hidden, frames);
      for (let attempt = 0; attempt < 4; attempt++) {
        const shots = await page.evaluate(() => window.__opencity.combat.getState().shots);
        await page.mouse.click(640, 400);
        await waitFor(shots => window.__opencity.combat.getState().shots > shots, shots);
        if ((await carState(target.car)).tires.FL.damage) break;
      }
    } finally { await page.mouse.up({ button: 'right' }); }
    const damaged = await carState(target.car);
    const lastShot = await page.evaluate(() => window.__opencity.combat.getState().lastShot);
    assert.equal(damaged.tires.FL.damage, amount, `Expected a round to puncture the ${role} tire: ${JSON.stringify(lastShot)}`);
    assert.equal(damaged.health, 1, 'a tire shot leaves chassis health intact');
    await page.keyboard.press('k');
    const savedTire = (await carState(target.car)).tires.FL;
    assert.equal(savedTire.state, 'punctured', 'save while the tire is still deflating');
    await waitFor(id => {
      const car = window.__opencityTest.car(id);
      return car && !car.driver && !car.running && Math.abs(car.speed) <= 0.5;
    }, target.car);
    await waitFor(id => window.__opencityTest.car(id)?.tires.FL.state === 'flat' &&
      Number.isFinite(window.__opencityTest.tireVisualScale(id, 'FL')), target.car);
    const deflated = await carState(target.car);
    assert.ok(deflated.tires.FL.radiusDropM > 0.07);
    const rubberScale = await page.evaluate(id => {
      const test = window.__opencityTest;
      return test.tireVisualScale(id, 'FL') / test.tireVisualScale(id, 'FR');
    }, target.car);
    assert.ok(Math.abs(rubberScale - deflated.tires.FL.radiusScale) < 0.001, 'the rendered tire shrank with the physics radius');
    await page.keyboard.press('l');
    const restored = await carState(target.car);
    assert.equal(restored.tires.FL.damage, amount);
    assert.equal(restored.tires.FL.state, savedTire.state);
    assert.ok(restored.tires.FL.pressure > 0);
    measured[role] = { startMps, stopMps: deflated.speed, damage: amount,
      radiusDropM: deflated.tires.FL.radiusDropM, rubberScale, savedStage: restored.tires.FL.state };
    report.checks.push(`A ${role} vehicle braked and lost its driver after a tire shot, sagged, and restored its saved tire`);
  }
}
