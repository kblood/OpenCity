import assert from 'node:assert/strict';
import { lane } from './t6a-a-runner.mjs';

await lane('camera', async ({ open, test, enter, wait, shot, check }) => {
  let page;
  const camera = () => page.evaluate(() => window.__opencity.getState().camera);
  const move = (x, y = 0) => page.evaluate((movementX, movementY) => {
    document.pointerLockElement.dispatchEvent(new MouseEvent('mousemove', { movementX, movementY, bubbles: true }));
  }, x, y);
  const orbit = async () => {
    await move(320, 80);
    await wait(() => Math.abs(window.__opencity.getState().camera.vehicleYaw) > 0.4);
  };
  const neutral = () => wait(() => {
    const { vehicleYaw, vehiclePitch } = window.__opencity.getState().camera;
    return vehicleYaw === 0 && vehiclePitch === 0.19;
  });
  const driver = async () => {
    page = await open();
    const { car } = await test('run', 'vehicle');
    await enter(car);
    return car;
  };

  await check('Pitch clamps and yaw wraps', async () => {
    await driver();
    await move(2000, 1000);
    await wait(() => window.__opencity.getState().camera.vehiclePitch === 0.65);
    const upper = await camera();
    assert.ok(Math.abs(upper.vehicleYaw - (2 * Math.PI - 5)) < 0.01);
    await move(-4000, -2000);
    await wait(() => window.__opencity.getState().camera.vehiclePitch === -0.15);
    const lower = await camera();
    assert.ok(Math.abs(lower.vehicleYaw - (5 - 2 * Math.PI)) < 0.01);
    await shot('clamps');
    return { upper, lower };
  });

  for (const fast of [false, true]) {
    await check('Recenter starts ' + (fast ? 'at road speed' : 'at rest'), async () => {
      page = await open();
      await page.evaluate(() => window.__opencity.waitForActivation());
      if (fast) {
        const { car } = await test('run', 'perf-drive');
        await wait(id => window.__opencityTest.player().car === id, car);
        await page.keyboard.down('w');
      } else {
        const { car } = await test('run', 'vehicle');
        await enter(car);
      }
      try {
        if (fast) await wait(() => window.__opencity.getDriveState().car.speed >= 12);
        const timing = await page.evaluate(async () => {
          const game = window.__opencity;
          const started = performance.now();
          const speedAtStart = game.getDriveState().car.speed;
          document.pointerLockElement.dispatchEvent(new MouseEvent('mousemove', { movementX: 320, bubbles: true }));
          while (performance.now() - started < 5500) {
            await new Promise(requestAnimationFrame);
            const yaw = game.getState().camera.vehicleYaw;
            if (yaw < -0.1 && yaw > -0.78) {
              return { milliseconds: performance.now() - started, speedAtStart,
                speedAtRecenter: game.getDriveState().car.speed };
            }
          }
          throw new Error('Recenter onset was not observed');
        });
        const expected = fast ? 1500 : 3000;
        assert.ok(Math.abs(timing.milliseconds - expected) <= 350, JSON.stringify(timing));
        if (fast) assert.ok(timing.speedAtRecenter >= 11.5, JSON.stringify(timing));
        await neutral();
        return timing;
      } finally { if (fast) await page.keyboard.up('w'); }
    });
  }

  await check('Passenger orbit and held look-back restore previous yaw', async () => {
    const car = await driver();
    await page.keyboard.press('f');
    await wait(() => !window.__opencityTest.player().car);
    await test('approachSeat', car, 'front-passenger');
    await page.keyboard.down('Shift');
    try { await enter(car); } finally { await page.keyboard.up('Shift'); }
    assert.equal((await test('car', car)).occupants['front-passenger'], 'player');
    await orbit();
    const before = await camera();
    await page.keyboard.down('c');
    try {
      await wait(() => window.__opencity.getState().camera.vehicleYaw === Math.PI);
      await shot('passenger-look-back');
    } finally { await page.keyboard.up('c'); }
    await wait(yaw => Math.abs(window.__opencity.getState().camera.vehicleYaw - yaw) < 0.003, before.vehicleYaw);
    return { before, restored: await camera() };
  });

  await check('Building-side orbit shortens the boom and stays outside buildings', async () => {
    page = await open();
    await test('run', 'wall-exit');
    const samples = [];
    for (let step = 0; step < 16; step++) {
      const frame = await page.evaluate(() => window.__opencity.getFrameCount());
      await move(157);
      await wait(frame => window.__opencity.getFrameCount() > frame, frame);
      const pose = await camera();
      const building = await test('buildingAt', pose.position);
      samples.push({ pose, building });
    }
    await shot('building-side');
    assert.ok(samples.some(({ pose }) => pose.obstructed), 'Camera never reported a blocked boom');
    assert.ok(samples.every(({ building }) => !building), 'Camera entered a building');
    return samples;
  });

  await check('Exit and re-entry reset orbit', async () => {
    const car = await driver();
    await orbit();
    await page.keyboard.press('f');
    await wait(() => !window.__opencityTest.player().car);
    await test('approachSeat', car, 'driver');
    await enter(car);
    await neutral();
  });

  await check('Checkpoint load resets orbit and restores the driver', async () => {
    const car = await driver();
    await page.keyboard.press('k');
    await orbit();
    await page.keyboard.press('l');
    await neutral();
    assert.equal((await test('player')).car, car);
    await shot('checkpoint');
  });

  for (const condition of ['tipped', 'burning']) {
    await check('Finite camera during ' + condition + ' vehicle orbit', async () => {
      let car;
      if (condition === 'tipped') {
        page = await open();
        ({ car } = await test('run', 'tipped-car'));
      } else {
        car = await driver();
        await test('setDamageStage', car, 'fire');

      }
      assert.equal((await test('player')).car, car, 'Player must still occupy the vehicle to test orbit');
      await orbit();
      const pose = await camera();
      assert.ok([...pose.position, pose.distance, pose.fov, pose.vehicleYaw, pose.vehiclePitch].every(Number.isFinite));
      await shot(condition);
      return pose;
    });
  }

  await check('Finite camera through occupied-car destruction and recovery', async () => {
    const car = await driver();
    await orbit();
    await test('setDamageStage', car, 'fire');
    await wait(id => window.__opencityTest.car(id)?.destroyed, car);
    const atDestruction = await camera();
    const occupant = await test('player');
    assert.ok([...atDestruction.position, atDestruction.distance, atDestruction.fov,
      atDestruction.vehicleYaw, atDestruction.vehiclePitch].every(Number.isFinite));
    await shot('destroyed');
    if (occupant.dead) {
      await wait(() => !window.__opencityTest.player().dead && !window.__opencityTest.player().car);
      await neutral();
      if (!await page.evaluate(() => Boolean(document.pointerLockElement))) {
        await page.click('#capture');
        await wait(() => Boolean(document.pointerLockElement));
      }
      const { car: replacement } = await test('run', 'vehicle');
      await enter(replacement);
    }
    await orbit();
    const recovered = await camera();
    assert.ok([...recovered.position, recovered.distance, recovered.fov,
      recovered.vehicleYaw, recovered.vehiclePitch].every(Number.isFinite));
    return { atDestruction, occupant, recovered };
  });
});
