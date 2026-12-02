import assert from 'node:assert/strict';
import { DEFAULT_MODEL } from '../src/game/vehicles/catalog.js';

const MODELS = [DEFAULT_MODEL, 'vireo_coupe', 'mote_hatch', 'halden_suv'];

export async function smokeVehicleModels({ page, waitFor, report, base, startupTimeout = 36_000 }) {
  const run = (name, options) => page.evaluate((name, options) => window.__opencityTest.run(name, options), name, options);
  const carState = id => page.evaluate(id => window.__opencityTest.car(id), id);
  const inventory = () => page.evaluate(() => window.__opencityTest.inventory());
  const approach = (id, part) => page.evaluate((id, part) => window.__opencityTest.approachPart(id, part), id, part);
  const seat = (id, name) => page.evaluate((id, name) => window.__opencityTest.seat(id, name), id, name);
  const part = (id, key, open) => waitFor((id, key, open) => {
    const fraction = window.__opencityTest.car(id).parts[key].fraction;
    return open ? fraction > 0.99 : fraction < 0.01;
  }, id, key, open);
  const onFoot = () => waitFor(() => {
    const player = window.__opencityTest.player();
    return player.car === null && player.grounded;
  });
  const stop = id => waitFor(id => {
    const car = window.__opencityTest.car(id);
    return Math.hypot(...car.linear) < 0.35 && Math.hypot(...car.angular) < 0.4;
  }, id);

  const open = async () => {
    await page.goto(new URL('?test=1&debug=1&quality=minimal', base).href, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0,
      { polling: 120, timeout: startupTimeout });
    await page.click('#capture');
    await waitFor(() => Boolean(document.pointerLockElement));
  };
  const results = report.vehicleModels = {};
  for (const modelId of MODELS) {
    await open();
    const { car, cargoPart } = await run('vehicle', { modelId });
    const initial = await carState(car);
    const driver = await seat(car, 'driver');
    assert.equal(initial.modelId, modelId);
    await page.keyboard.press('f');
    await waitFor(id => window.__opencityTest.car(id).occupants.driver === 'player', car);
    const seated = await page.evaluate(() => window.__opencityTest.player().position);
    assert.ok(driver.entry[0] < initial.position[0] && seated[0] < initial.position[0]);
    assert.ok(Math.hypot(...driver.position.map((value, i) => value - seated[i])) < 0.12);
    await waitFor(id => window.__opencityTest.car(id).lod === 0, car);
    await page.keyboard.down('w');
    await waitFor(id => window.__opencityTest.car(id).speed > 1, car);
    await page.keyboard.up('w');
    await page.keyboard.down('s');
    await stop(car);
    await page.keyboard.up('s');
    await page.keyboard.press('f');
    await onFoot();

    await page.evaluate(id => window.__opencityTest.approachSeat(id, 'rear-left'), car);
    await page.keyboard.down('Shift');
    await page.keyboard.press('f');
    await page.keyboard.up('Shift');
    const rear = await seat(car, 'rear-left');
    const riding = await carState(car);
    assert.equal(riding.occupants['rear-left'], 'player');
    assert.equal(riding.running, false);
    assert.equal(riding.parts[rear.door].target, 1);
    if (rear.requiresFrontSeatFolded) {
      assert.match(await page.$eval('#vehicle-message', el => el.textContent), /front seat folded/i);
    }
    await stop(car);
    await page.keyboard.press('f');
    await onFoot();

    assert.equal(await page.evaluate(id => window.__opencityTest.openPart(id, 'hood'), car), true);
    await part(car, 'hood', true);
    await approach(car, 'hood');
    await page.keyboard.press('e');
    await part(car, 'hood', false);
    await approach(car, cargoPart);
    assert.equal(await page.evaluate(id => window.__opencityTest.putCargo(id).ok, car), false);
    await page.keyboard.press('e');
    await part(car, cargoPart, true);
    await waitFor(() => !document.querySelector('#cargo-prompt').hidden);
    await page.keyboard.press('1');
    const before = await inventory();
    if (modelId === 'vireo_coupe') {
      assert.equal(await page.evaluate(id => window.__opencityTest.putCargo(id).ok, car), true);
    } else await page.keyboard.press('x');
    await waitFor(id => window.__opencityTest.car(id).cargo.items.length === 1, car);
    const loaded = await carState(car);
    const stored = await inventory();
    const payload = loaded.cargo.massKg;
    assert.ok(payload > 0 && Math.abs(loaded.massKg - initial.massKg - payload) < 1e-8);
    assert.ok(stored.ammo[0].reserve < before.ammo[0].reserve);
    await waitFor((id, mass) => Math.abs(window.__opencityTest.car(id).physicalMassKg - mass) < 1e-8, car, loaded.massKg);
    await page.keyboard.press('k');
    await page.keyboard.press('t');
    assert.deepEqual(await inventory(), before);
    assert.equal((await carState(car)).cargo.items.length, 0);
    await page.keyboard.press('l');
    assert.equal((await carState(car)).modelId, modelId);
    assert.deepEqual((await carState(car)).cargo.items, loaded.cargo.items);
    assert.deepEqual(await inventory(), stored);
    assert.equal(await page.evaluate(id => window.__opencityTest.takeCargo(id).ok, car), true);
    assert.deepEqual(await inventory(), before);

    const target = await run('traffic-car', { modelId });
    assert.ok((await carState(target.car)).driver);
    await page.keyboard.press('1');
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
        await waitFor(() => window.__opencity.combat.getState().readyToFire);
        await page.mouse.down();
        await page.mouse.up();
        await waitFor(shots => window.__opencity.combat.getState().shots > shots, shots);
        if ((await carState(target.car)).tires.FL.damage) break;
      }
    } finally { await page.mouse.up({ button: 'right' }); }
    const lastShot = await page.evaluate(() => window.__opencity.combat.getState().lastShot);
    assert.equal((await carState(target.car)).tires.FL.damage, 0.28, JSON.stringify(lastShot));
    await waitFor(id => !window.__opencityTest.car(id).driver, target.car);

    const theft = await page.evaluate(modelId => {
      const fixture = window.__opencityTest.run('carjack', { modelId, variant: 'moving' });
      // Dispatch the same input action before the moving fixture can drive away.
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', key: 'f' }));
      return fixture;
    }, modelId);
    assert.ok(theft.initialSpeed > 0.5);
    await waitFor(id => window.__opencityTest.car(id).occupants.driver === 'player', theft.car);
    assert.equal((await carState(theft.car)).driver, false);
    results[modelId] = { driverDoor: driver.door, entryLocalX: driver.entry[0] - initial.position[0],
      driverLocalX: driver.position[0] - initial.position[0], rearDoor: rear.door, folded: Boolean(rear.requiresFrontSeatFolded),
      cargoPart, payloadKg: payload, tire: lastShot.surface, carjackInitialMps: theft.initialSpeed };
    report.checks.push(`${modelId} streamed LOD0, drove, used driver and rear seats, restored ammo cargo, took a tire hit and supported carjacking`);
  }

  const chain = await run('explosion-chain', { count: MODELS.length, models: MODELS });
  await waitFor(ids => ids.every(id => window.__opencityTest.car(id)?.destroyed), chain.cars);
  report.checks.push('One ignition destroyed a mixed-model fleet through the normal explosion chain');
  for (const modelId of MODELS.slice(1)) {
    const tipped = await run('tipped-car', { modelId, orientation: 'side' });
    await stop(tipped.car);
    await page.keyboard.press('g');
    await waitFor(id => {
      const { quaternion: [x, , z] } = window.__opencityTest.car(id);
      return 1 - 2 * (x * x + z * z) > 0.95;
    }, tipped.car);
  }
  report.checks.push('The coupé, hatch and SUV could each recover from a rollover');
}
