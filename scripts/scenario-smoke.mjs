import assert from 'node:assert/strict';
import { parkedCars } from '../src/game/vehicles/parking.js';
import { WORLD, gameCity } from './lib/world.mjs';

export async function smokeScenarios({ page, waitFor, report, base, startupTimeout = 36_000, fresh }) {
  const setup = (name, options) => page.evaluate((name, options) => window.__opencityTest.run(name, options), name, options);
  const player = () => page.evaluate(() => window.__opencityTest.player());
  const carState = id => page.evaluate(id => window.__opencityTest.car(id), id);
  const stopped = id => waitFor(id => {
    const car = window.__opencityTest.car(id);
    return Math.hypot(...car.linear) <= 0.5 && Math.hypot(...car.angular) <= 0.6;
  }, id);
  // B1: fixture entries and exits are animated transfers; F is ignored mid-entry and the seat is released when the exit clip finishes.
  const transferTimeout = 90_000;
  const settled = () => page.waitForFunction(() => { const pose = window.__opencityTest.player(); return Boolean(pose.car) && (!pose.transfer || pose.transfer.kind === 'seated'); },
    { polling: 50, timeout: transferTimeout });
  const exited = () => page.waitForFunction(() => { const pose = window.__opencityTest.player(); return pose.car === null && !pose.transfer; },
    { polling: 50, timeout: transferTimeout });
  // one game load per page (docs/GPU_FARM.md, the C16 pattern): every load starts on a page from the caller's fresh()
  if (typeof fresh !== 'function') throw new Error('smokeScenarios needs a fresh() callback that returns a new page');
  const open = async (tier, setup) => {
    page = await fresh();
    setup?.(page); // listeners that must see the load's own requests go on the tab that makes them
    await page.goto(new URL(`?test=1&debug=1&quality=${tier}&world=${WORLD}`, base).href, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0,
      { polling: 120, timeout: startupTimeout });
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
  await settled();
  await page.keyboard.press('f');
  await exited();
  assert.equal((await player()).car, null);
  assert.ok((await player()).position[0] > wall.wallX + 2.5);
  const boxed = await setup('boxed-exit');
  await stopped(boxed.car);
  await settled();
  await page.keyboard.press('f');
  await exited();
  assert.equal((await player()).car, null);
  assert.ok((await player()).position[0] > (await carState(boxed.car)).position[0] + 1.5);
  const enclosed = await setup('boxed-exit', { both: true });
  await stopped(enclosed.car);
  await settled();
  await page.keyboard.press('f');
  // What the press did, read once it has: the refusal names both doors; anything else says where the blockers stood.
  const refusal = await waitFor(() => { const pose = window.__opencityTest.player(); return pose.message || pose.car === null || pose.transfer?.kind && pose.transfer.kind !== 'seated'; })
    .then(() => player());
  if (!/Both exits are blocked/.test(refusal.message ?? '')) {
    const around = await page.evaluate(ids => ids.map(id => { const car = window.__opencityTest.car(id); return { id, position: car?.position, yaw: car?.yaw }; }),
      [enclosed.car, ...enclosed.blockers]);
    throw new Error(`the enclosed exit was not refused: ${JSON.stringify({ message: refusal.message, car: refusal.car, transfer: refusal.transfer, around })}`);
  }
  assert.equal(refusal.car, enclosed.car);
  report.checks.push('Exit used the free door beside a wall or car and preserved the seat when both doors were blocked');

  for (const [scenario, message] of [['burning-car', /on fire/], ['destroyed-car', /destroyed/]]) {
    await setup(scenario);
    await page.keyboard.press('f');
    await exited();
    assert.equal((await player()).car, null);
    assert.match((await player()).message, message);
  }
  await setup('entry-under-fire');
  const hurt = await player();
  assert.equal(hurt.entry, null);
  assert.equal(hurt.car, null);
  assert.ok(hurt.health < 100);
  assert.match(hurt.message, /Entry interrupted/);
  report.checks.push('Burning and wrecked Motes refused entry and a shot interrupted a break-in');

  const roof = await setup('tipped-car');
  const tipSteps = await page.evaluate(() => window.__opencity.getDriveState().steps);
  // The fixture releases the car in the air with zero initial velocity.
  await waitFor(steps => window.__opencity.getDriveState().steps >= steps + 12, tipSteps);
  await stopped(roof.car);
  await settled();
  await page.keyboard.press('f');
  await exited();
  assert.equal((await player()).car, null);
  const side = await setup('tipped-car', { orientation: 'side' });
  await stopped(side.car);
  await page.keyboard.press('g');
  // Righting is animated over several frames; wait for it instead of sampling the next frame.
  await waitFor(id => 1 - 2 * window.__opencityTest.car(id).quaternion[2] ** 2 > 0.95, side.car);
  await capture();
  const ai = await setup('tipped-car', { driver: 'civilian', orientation: 'side' });
  await waitFor(id => {
    const { quaternion: [x, , z], ambient } = window.__opencityTest.car(id);
    return ambient && 1 - 2 * (x * x + z * z) > 0.95;
  }, ai.car).catch(async error => {
    const car = await carState(ai.car);
    throw new Error(`${error.message}: the civilian never righted the tipped car ${JSON.stringify(car && { ambient: car.ambient,
      driver: car.driver, quaternion: car.quaternion, position: car.position, speed: car.speed, running: car.running })}`, { cause: error });
  });
  report.checks.push('Player exited an overturned Mote and both player and civilian recovery righted cars');

  const seated = await setup('seated-death');
  assert.equal((await player()).dead, true);
  await waitFor(() => !window.__opencityTest.player().dead);
  assert.equal((await player()).car, null);
  assert.deepEqual((await carState(seated.car)).occupants, {});
  assert.equal((await player()).health, 100);
  assert.equal(await page.$eval('#drive-hud', hud => hud.hidden), true);
  report.checks.push('Lethal damage while seated released the driver seat and returned the player to the hospital on foot');

  for (let stars = 0; stars <= 5; stars++) assert.equal((await setup('wanted-level', { stars })).wanted.stars, stars);
  await page.evaluate(() => {
    const game = window.__opencity;
    window.__chainFrames = {};
    game.on('combat:explosion', ({ id }) => { window.__chainFrames[id] = game.getFrameCount(); });
  });
  const chain = await setup('explosion-chain', { count: 4 });
  await page.waitForFunction(ids => ids.every(id => window.__opencityTest.car(id)?.destroyed) &&
    window.__opencity.combat.getState().vehicles.exploded >= 4, { polling: 150, timeout: 36_000 }, chain.cars);
  const detonationFrames = await page.evaluate(ids => ids.map(id => window.__chainFrames[id]), chain.cars);
  assert.ok(detonationFrames.every(Number.isInteger));
  assert.equal(new Set(detonationFrames).size, chain.cars.length);
  assert.equal(await page.evaluate(() => window.__opencityTest.effects().effects.scorches.live), 0);
  measured.chain = { cars: chain.cars.length, detonationFrames, ...await page.evaluate(() => window.__opencityTest.frameTimes()) };
  report.checks.push('A single ignition propagated through a four-car explosion chain on separate frames');

  await open('high');
  await page.waitForFunction(() => window.__opencity.getFrameCount() >= 3, { polling: 120, timeout: startupTimeout });
  const hits = await page.evaluate(async () => {
    const test = window.__opencityTest;
    const result = test.run('simultaneous-hits', { count: 12 });
    const until = performance.now() + 8_000;
    const activeRagdolls = await new Promise(resolve => {
      let peak = 0;
      function sample(time) {
        peak = Math.max(peak, test.effects().ragdolls);
        if (peak >= result.effects.limits.ragdolls || time >= until) resolve(peak);
        else requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    });
    return { ...result, activeRagdolls };
  });
  assert.equal(hits.people.length, 12);
  assert.equal(hits.effects.particles, hits.effects.limits.blood);
  assert.equal(hits.activeRagdolls, hits.effects.limits.ragdolls);
  await waitFor(() => {
    const effects = window.__opencityTest.effects();
    return effects.particles === 0 && effects.bloodDecals > 0;
  });
  measured.hits = await page.evaluate(() => window.__opencityTest.effects());
  measured.hits.peakRagdolls = hits.activeRagdolls;
  measured.hits.peakParticles = hits.effects.particles;
  assert.ok(measured.hits.bloodDecals <= hits.effects.limits.decals);
  report.checks.push('Twelve simultaneous NPC hits exercised the HIGH ragdoll, particle and decal limits');

  await open('minimal');
  await capture();
  await page.evaluate(() => window.__opencityTest.moneyFixture.grantWeapon('tern'));
  const flat = await setup('traffic-flat');
  assert.equal((await carState(flat.car)).tires.FL.state, 'flat');
  await waitFor(id => !window.__opencityTest.car(id)?.driver, flat.car);
  await page.evaluate(() => {
    window.__carLog = [];
    for (const type of ['vehicle:removed', 'traffic:despawned']) {
      window.__opencity.on(type, detail => window.__carLog.push({ type, id: detail?.id, reason: detail?.reason, frame: window.__opencity.getFrameCount() }));
    }
    window.__scenarioPlayerLog = [];
    for (const type of ['wanted:state', 'player:hurt', 'player:knock-down']) {
      window.__opencity.on(type, detail => window.__scenarioPlayerLog.push({ type, state: detail?.state, cause: detail?.cause,
        frame: window.__opencity.getFrameCount() }));
    }
  });
  for (const [role, key, amount] of [['civilian', '1', 0.28], ['police', '2', 0.52]]) {
    await capture();
    // The gun is drawn before the car comes. A police car that finds a one-star suspect on foot beside it stops and its
    // officer walks up and makes the arrest (economy: arrestEligible), and the arrest clears the aim: drawn after the setup,
    // the draw lost that race (the police shot never fired, aiming false, wanted back to clear). The setup's reset respawns the
    // player, which clears the held aim but not the drawn gun, so the aim is taken again after it.
    await page.keyboard.press(key);
    if (role === 'police') await page.keyboard.press('b');
    await page.mouse.down({ button: 'right' });
    let target, startMps;
    try {
      await waitFor(() => !document.querySelector('#crosshair').hidden && window.__opencity.combat.getState().readyToFire &&
        (window.__opencity.combat.getState().weaponPose?.ready ?? true));
      target = await setup('traffic-car', { role });
      await page.mouse.up({ button: 'right' });
      await page.mouse.down({ button: 'right' });
      const start = await carState(target.car);
      startMps = start.speed;
      assert.ok(start.driver && startMps > 0.5);
      if (role === 'police') {
        const wanted = await page.evaluate(() => window.__opencityTest.wanted());
        assert.equal(wanted.state, 'pursuit');
        assert.ok(wanted.units >= 1);
      }
      const frames = await page.evaluate(id => {
        window.__opencityTest.trackWheel(id, 'FL');
        return window.__opencity.getFrameCount();
      }, target.car).catch(async error => {
        const log = await page.evaluate(id => ({ frame: window.__opencity.getFrameCount(), events: window.__carLog.filter(event => event.id === id) }), target.car);
        throw new Error(`${error.message}: the ${role} target ${target.car} is gone ${JSON.stringify(log)}`, { cause: error });
      });
      await waitFor(frames => window.__opencity.getFrameCount() > frames &&
        !document.querySelector('#crosshair').hidden, frames);
      for (let attempt = 0; attempt < 4; attempt++) {
        const shots = await page.evaluate(() => window.__opencity.combat.getState().shots);
        // The gun has to be up as well: a press during the draw is kept for only a second (combat tick).
        await waitFor(() => { const { readyToFire, weaponPose } = window.__opencity.combat.getState(); return readyToFire && (weaponPose?.ready ?? true); });
        await page.mouse.down();
        await page.mouse.up();
        await waitFor(shots => window.__opencity.combat.getState().shots > shots, shots).catch(async error => {
          const why = await page.evaluate(() => {
            const { selected, drawn, aiming, shots, readyToFire, weaponPose, weapons } = window.__opencity.combat.getState();
            const { health, armor, dead } = window.__opencity.combat.getState();
            return { selected, drawn, aiming: Boolean(aiming), aimHeld: Boolean(window.__opencity.combat.aiming), shots, readyToFire,
              weaponPose: weaponPose && { ready: weaponPose.ready, state: weaponPose.state },
              weapon: weapons.find(weapon => weapon.id === selected), pointerLocked: window.__opencity.getState().pointerLocked,
              health, armor, dead, wanted: window.__opencityTest.wanted(), busted: document.querySelector('.wallet-busted')?.hidden === false,
              events: window.__scenarioPlayerLog };
          });
          throw new Error(`${error.message}: the ${role} shot ${attempt + 1} never fired ${JSON.stringify(why)}`, { cause: error });
        });
        if ((await carState(target.car)).tires.FL.damage) break;
      }
    } finally { await page.mouse.up({ button: 'right' }); }
    const damaged = await carState(target.car);
    const lastShot = await page.evaluate(() => window.__opencity.combat.getState().lastShot);
    assert.equal(damaged.tires.FL.damage, amount, `Expected a round to puncture the ${role} tire: ${JSON.stringify(lastShot)} from ${JSON.stringify(target.shootFrom)} at ${JSON.stringify(damaged.position)}`);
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
    // A flat runs at 0.78 of the tyre's radius (vehicle/dynamics-tuning.js): a drop of over a fifth of the intact radius, whatever
    // the model. The fixed 0.07 m was set for the Aster; the Mote's 0.315 m tyre drops 0.069 m, so it failed on every flat.
    const { radiusM: flatRadius, radiusDropM } = deflated.tires.FL;
    assert.ok(radiusDropM > 0.2 * (flatRadius + radiusDropM), `a flat must drop the wheel: ${radiusDropM} m of ${flatRadius + radiusDropM} m`);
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

  await open('minimal');
  const trackScenarioEvents = () => page.evaluate(() => {
    const debug = window.__opencity;
    const events = window.__scenarioEvents = { carjacks: {}, breakIns: [], playerHits: [], police: [], blasts: {} };
    const at = point => point && debug.combat.getState().pedestrians.actors.find(actor => !actor.expired &&
      Math.hypot(...actor.position.map((value, i) => value - point[i])) < 0.001)?.id;
    debug.on('vehicle:carjacked', event => {
      events.carjacks[event.id] = { ...event, speed: window.__opencityTest.car(event.id).speed,
        driverId: event.animated ? undefined : at(event.exit), passengerId: at(event.passenger) };
    });
    // B1: an animated pull-out hands the driver (and any climbing-out occupant) to the pedestrians where the puppets land.
    debug.on('vehicle:carjack-landed', event => { if (events.carjacks[event.id]) events.carjacks[event.id].driverId = at(event.exit); });
    debug.on('vehicle:occupant-landed', event => {
      const record = events.carjacks[event.id];
      if (record) record.passengerId = at(event.exit) ?? record.passengerId;
    });
    debug.on('vehicle:entry-started', event => { events.entry = event; });
    debug.on('vehicle:break-in', ({ id }) => events.breakIns.push(id));
    debug.on('combat:player-damaged', ({ cause }) => events.playerHits.push(cause));
    debug.on('combat:explosion', event => { events.blasts[event.id] = event; });
    for (const name of ['police:dispatched', 'police:roadblock', 'police:on-foot']) {
      debug.on(name, event => events.police.push({ name, ...event }));
    }
  });

  await trackScenarioEvents();

  const blast = await setup('explosion-blast');
  const before = await page.evaluate(ids => ids.map(window.__opencityTest.person), blast.people);
  assert.ok(before.every(person => person.health === 100));
  await page.waitForFunction(id => Boolean(window.__scenarioEvents.blasts[id]),
    { polling: 120, timeout: 55_000 }, blast.car);
  measured.blast = await page.evaluate(({ car, people }) => {
    const { position, radius } = window.__scenarioEvents.blasts[car];
    return people.map(id => {
      const person = window.__opencityTest.person(id);
      const [x, y, z] = person.position;
      return { distance: Math.hypot(x - position[0], y + 1 - position[1], z - position[2]), health: person.health, radius };
    });
  }, blast);
  for (const { distance, health, radius } of measured.blast) {
    const expected = 100 - 210 * Math.max(0, 1 - distance / radius) ** 2;
    assert.ok(Math.abs(health - expected) < 0.01, `Expected blast falloff at ${distance} m, got ${health} health`);
  }
  const [near, far, outside] = measured.blast.map(({ health }) => health);
  assert.ok(near > 0 && near < far && far < outside && outside === 100);
  report.checks.push('Living pedestrians took distance-scaled blast damage inside the radius and none outside it');

  await capture();
  measured.carjacks = {};
  for (const variant of ['moving', 'passenger', 'fighting', 'locked', 'police']) {
    if (variant === 'police') {
      // The ejected fighter is a live ambient NPC and can interrupt a later entry.
      await open('minimal');
      await trackScenarioEvents();
      await capture();
    }
    // B11: a driver who sees a runner floors it or rolls on, a hash of the car id (SHAKE_CHANCE). This case takes the
    // driver who rolls on; the floor-it escape is b11-moving-car-smoke's.
    if (variant === 'moving') await page.evaluate(() => window.__opencityTest.jackReaction('coast'));
    const { car, initialSpeed } = await setup('carjack', { variant });
    assert.equal((await carState(car)).driver, variant !== 'locked');
    assert.equal((await carState(car)).locked, variant === 'locked');
    const speedAtF = (await carState(car)).speed;
    await page.keyboard.press('f');
    try {
      await waitFor(id => window.__opencityTest.player().car === id, car);
    } catch (error) {
      measured.failedCarjack = await page.evaluate(id => ({
        ...window.__scenarioEvents, target: window.__opencityTest.car(id), wanted: window.__opencityTest.wanted(),
      }), car);
      measured.failedCarjack.variant = variant;
      throw error;
    }
    // B1: the pull-out and climb-in are animated; the eject event and the seated state arrive with the clip markers.
    await settled();
    if (variant !== 'locked') {
      await page.waitForFunction(id => {
        const record = window.__scenarioEvents.carjacks[id];
        return Boolean(record) && (!record.animated || Boolean(record.driverId) && (!record.passenger || record.flee.length > 0 || Boolean(record.passengerId)));
      }, { polling: 50, timeout: transferTimeout }, car);
    }
    const seated = await carState(car);
    assert.equal(seated.occupants.driver, 'player');
    assert.equal(seated.driver, false);
    assert.equal(seated.ambient, false);
    assert.equal(seated.locked, false);
    const ejection = await page.evaluate(id => window.__scenarioEvents.carjacks[id], car);
    if (variant === 'locked') {
      assert.equal(ejection, undefined);
      assert.ok(await page.evaluate(id => window.__scenarioEvents.breakIns.includes(id), car));
      assert.equal((await player()).health, 100);
    } else {
      assert.ok(ejection?.driverId, `Expected an ejected ${variant} driver`);
      assert.equal(ejection.police, variant === 'police');
      assert.equal(ejection.fight, variant === 'fighting');
      if (variant === 'moving') {
        // Before B11 (d9272d1d) every carjack waited for the car to stop (CARJACK_STOPPED) before the pull, so the eject
        // came at under 0.5 m/s. Now a car still rolling at F is jacked on the run: the driver takes the foot off and the
        // car coasts on until the attacker has the wheel. A car that stood at F (a light, a car ahead) still gets the
        // stopped B1 pull-out. Rolling or stopped is the car's speed when the carjack began (the event's): the speed read before
        // the key press raced the frame that handled it (0.63 m/s read, stopped when F was handled, on a car braking).
        const entry = await page.evaluate(() => window.__scenarioEvents.entry);
        const detail = JSON.stringify({ initialSpeed, speedAtF, entry, ejectSpeed: ejection.speed });
        assert.ok(initialSpeed > 1, `The moving carjack car should start rolling: ${detail}`);
        assert.equal(entry?.id, car, `The carjack should start on the scenario car: ${detail}`);
        assert.ok(Number.isFinite(entry.speed), `The carjack start reports the car's speed: ${detail}`);
        assert.equal(entry.moving, Math.abs(entry.speed) > 0.5, `A car rolling at F is jacked on the run, a stopped one is not: ${detail}`);
        if (entry.moving) assert.ok(Math.abs(ejection.speed) <= Math.abs(entry.speed) + 0.1,
          `The driver pulled out on the run rolls on without braking or flooring it: ${detail}`);
        else assert.ok(Math.abs(ejection.speed) < 0.5, `A stopped carjack ejects at a standstill: ${detail}`);
        await page.evaluate(() => window.__opencityTest.jackReaction(null));
      }
      if (variant === 'passenger') {
        assert.ok(ejection.passengerId);
        assert.notEqual(ejection.passengerId, ejection.driverId);
      }
    }
    if (variant === 'fighting') {
      await stopped(car);
      await page.keyboard.press('f');
      await exited();
      assert.equal((await player()).car, null);
      await waitFor(() => window.__scenarioEvents.playerHits.includes('fight'));
    }
    if (variant === 'police') {
      await waitFor(() => window.__opencityTest.wanted().stars >= 2);
      assert.equal(await page.evaluate(id => window.__scenarioEvents.police.some(event => event.vehicleId === id), car), false);
    }
    measured.carjacks[variant] = { initialSpeed, ejection, health: (await player()).health,
      stars: await page.evaluate(() => window.__opencityTest.wanted().stars) };
    report.checks.push(`The ${variant} carjack variant seated the player and completed its expected interaction`);
  }

  const walk = await setup('pedestrian-crossing');
  assert.equal(walk.phase.pedestrian, false);
  const waiting = await page.evaluate(id => window.__opencityTest.person(id), walk.id);
  assert.deepEqual(waiting.position, walk.from);
  assert.equal(waiting.crossing, null);
  try {
    await page.waitForFunction(id => window.__opencityTest.crossing(id).start,
      { polling: 120, timeout: 55_000 }, walk.intersection);
  } catch (error) {
    // why the walker never stepped off: the phase it saw, the cars in the junction and its own state
    const stuck = await page.evaluate(({ id, intersection }) => {
      const test = window.__opencityTest, now = test.crossing(intersection);
      return { ...now, person: test.person(id), cars: now.traffic.map(car => { try { const state = test.car(car);
        return { id: car, speed: state?.speed, position: state?.position, driver: state?.driver }; } catch { return { id: car }; } }) };
    }, { id: walk.id, intersection: walk.intersection });
    error.message += ` (no crossing started: ${JSON.stringify({ walk, stuck })})`;
    throw error;
  }
  const crossing = await page.evaluate(id => window.__opencityTest.crossing(id), walk.intersection);
  // SIG-1's actuated controller (real world) also reports its interval and stage; only the walk fields matter here.
  const { green, pedestrian, remaining } = crossing.start.phase;
  assert.deepEqual({ ...crossing.start, phase: { green, pedestrian, remaining } }, { id: walk.id, intersection: walk.intersection,
    phase: { green: null, pedestrian: true, remaining }, traffic: [] });
  assert.ok(crossing.start.phase.remaining > 0);
  await page.waitForFunction(({ id, to }) => {
    const person = window.__opencityTest.person(id);
    return !person.crossing && Math.hypot(...person.position.map((value, i) => value - to[i])) < 1;
  }, { polling: 120, timeout: 30_000 }, walk);
  measured.crossing = { intersection: walk.intersection, waiting: walk.phase, entering: crossing.start.phase };
  report.checks.push('A pedestrian waited on the curb until WALK and crossed with no vehicle in the intersection');

  await page.evaluate(() => { window.__scenarioEvents.police.length = 0; });
  await setup('wanted-level', { stars: 3 });
  try {
    await page.waitForFunction(() => ['police:dispatched', 'police:roadblock', 'police:on-foot'].every(name =>
      window.__scenarioEvents.police.some(event => event.name === name)), { polling: 160, timeout: 55_000 });
  } catch (error) {
    // which of the three never came, and what did
    const seen = await page.evaluate(() => {
      const test = window.__opencityTest, police = window.__scenarioEvents.police;
      const ids = new Set(police.filter(event => event.name === 'police:dispatched').map(event => event.id));
      const units = window.__opencity.life.getState().cars.filter(car => ids.has(car.id))
        .map(({ id, position, speed, edge, s, stationary, physics }) => ({ id, position, speed, edge, s, stationary, physics }));
      return { police, units, wanted: test.wanted(), player: test.player().position ?? test.player() };
    });
    error.message += ` (police events: ${JSON.stringify(seen)})`;
    throw error;
  }
  measured.policeSpawns = await page.evaluate(() => window.__scenarioEvents.police.map(event => {
    const [x, y, z] = event.position;
    return { ...event, building: window.__opencityTest.buildingAt([x, y + 0.9, z]) };
  }));
  assert.ok(measured.policeSpawns.every(event => event.building === null), JSON.stringify(measured.policeSpawns));
  assert.ok(measured.policeSpawns.filter(event => event.name !== 'police:on-foot').every(event => event.modelId === 'halden_suv'));
  report.checks.push('Dispatched cruisers, roadblocks and deployed officers spawned outside building volumes');

  const requests = { 'mote_hatch.glb': 0, 'mote_hatch_lod1.glb': 0 };
  const countRequests = request => {
    const file = new URL(request.url()).pathname.split('/').at(-1);
    if (Object.hasOwn(requests, file)) requests[file]++;
  };
  const geometries = [], rigLevelUploads = [], animalUploads = [];
  try {
    // on the fresh tab of this load: a listener left on the previous tab counted none of its requests ([0, 0])
    await open('high', tab => tab.on('request', countRequests));
    // Measure LOD reuse after the unrelated background uploads have settled.
    await page.evaluate(() => window.__opencity.waitForActivation());
    // the first parked car of the world the page loaded (generateCity() is only the legacy grid without its sites and lots)
    const { id: parkedId, position: [parkedX, parkedY, parkedZ] } = parkedCars(await gameCity())[0];
    // Both positions stay inside their intended LOD bands with or without vehicle batching.
    for (const [step, offset] of [18, 4, 18, 4].entries()) {
      // From the repeat on, every geometry made is noted with where it was made, until it is disposed: on a failure the
      // ones still alive name what grew.
      if (step === 2) await page.evaluate(() => {
        const { THREE } = window.__opencity, born = window.__lodBorn = new Map(), proto = THREE.BufferGeometry.prototype;
        const where = () => new Error().stack.split(String.fromCharCode(10)).slice(3, 11).map(line => line.trim().replace(/^at /, '').replace(/\(?https?:\/\/[^/]+\//, '(')).join(' < ');
        const originals = { setAttribute: proto.setAttribute, setIndex: proto.setIndex, dispose: proto.dispose };
        window.__lodBornRestore = () => { Object.assign(proto, originals); delete proto.addEventListener; };
        for (const method of ['setAttribute', 'setIndex']) {
          const original = originals[method];
          proto[method] = function (...args) { if (!born.has(this)) born.set(this, where()); return original.apply(this, args); };
        }
        proto.dispose = function () { born.delete(this); return originals.dispose.call(this); };
        // The people's rig mesh levels the renderer uploads from here on (its upload is the first 'dispose' listener a geometry
        // gets): a rig builds them the first time it is seen 12 m off or more and keeps them for its life (rig-lod.js), so
        // pedestrians walking around the two spots add some between the steps, apart from the car's LOD.
        const rigUploads = window.__rigLevelUploads = new Set(), addEventListener = THREE.EventDispatcher.prototype.addEventListener;
        proto.addEventListener = function (type, listener) {
          if (type === 'dispose' && this.userData?.lodOf && !this._listeners?.dispose?.length) rigUploads.add(this);
          return addEventListener.call(this, type, listener);
        };
      });
      await page.evaluate(position => {
        window.__opencity.player.teleport({ position, yaw: -Math.PI / 2 });
      }, [parkedX + offset, parkedY, parkedZ]);
      await page.waitForFunction((id, lod) => window.__opencity.getState().vehicles.cars.find(car => car.id === id).mesh === lod,
        { polling: 150, timeout: 36_000 }, parkedId, offset < 7 ? 0 : 1);
      const frame = await page.evaluate(() => window.__opencity.getFrameCount());
      await page.waitForFunction(frame => window.__opencity.getFrameCount() >= frame + 5,
        { polling: 150, timeout: 36_000 }, frame);
      geometries.push(await page.evaluate(() => window.__opencity.getState().memory.geometries));
      rigLevelUploads.push(await page.evaluate(() => window.__rigLevelUploads?.size ?? 0));
      // The animals' models (a dog walked on a leash, a cat) load the first time an individual of that model comes near, as the
      // people's rig levels do, apart from the car's LOD: the uploaded geometries made since the repeat under an animal's root.
      animalUploads.push(await page.evaluate(() => {
        const born = window.__lodBorn, uploaded = new Set();
        if (!born) return 0;
        window.__opencity.scene.traverse(object => {
          if (object.name.startsWith('animal:')) object.traverse(part => {
            if (part.geometry && born.has(part.geometry) && part.geometry._listeners?.dispose?.length) uploaded.add(part.geometry);
          });
        });
        return uploaded.size;
      }));
    }
  } finally {
    page.off('request', countRequests);
  }
  measured.geometries = geometries;
  measured.rigLevelUploads = rigLevelUploads;
  measured.animalUploads = animalUploads;
  measured.defaultCarRequests = requests;
  assert.deepEqual(Object.values(requests), [1, 1], 'each default-car GLB must load only once for the page');
  const warmed = Math.max(...geometries.slice(0, 2));
  measured.lodBorn = await page.evaluate(() => {
    const held = new Set();
    window.__opencity.scene.traverse(object => { if (object.geometry) held.add(object.geometry); });
    const groups = {};
    for (const [geometry, stack] of window.__lodBorn ?? []) {
      const key = `${held.has(geometry) ? 'in scene' : 'dropped'} ${geometry.type}:${geometry.name} ${stack}`;
      groups[key] = (groups[key] ?? 0) + 1;
    }
    window.__lodBornRestore?.();
    window.__lodBorn = window.__rigLevelUploads = null;
    return Object.fromEntries(Object.entries(groups).sort((a, b) => b[1] - a[1]).slice(0, 10));
  });
  // The renderer's geometries at the repeat, less the people's rig levels and the animals' models uploaded since it began (none of
  // them the car's).
  assert.deepEqual(geometries.slice(2).map((count, i) => count - rigLevelUploads[i + 2] - animalUploads[i + 2]), [warmed, warmed],
    `repeated LOD switches must reuse the uploaded geometry (renderer ${JSON.stringify(geometries)}, people's rig levels uploaded ` +
    `since the repeat ${JSON.stringify(rigLevelUploads)}, animal models ${JSON.stringify(animalUploads)}); made since the repeat ` +
    `and not disposed: ${JSON.stringify(measured.lodBorn)}`);
  report.checks.push('Repeated default-car LOD switches reused both GLBs and their uploaded geometry');
}
