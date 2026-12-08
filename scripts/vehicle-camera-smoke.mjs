import assert from 'node:assert/strict';

export async function smokeVehicleCamera({ page, state, waitFor, report, base, startupTimeout = 36_000 }) {
  await page.goto(new URL('?test=1&debug=1&quality=minimal&ambient=off', base).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0,
    { polling: 120, timeout: startupTimeout });
  await page.click('#capture');
  await waitFor(() => window.__opencity.getState().pointerLocked);
  await page.mouse.move(640, 400);
  const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle'));
  const beforeEntry = await page.evaluate(() => window.__opencity.getFrameCount());
  await page.keyboard.press('f');
  await waitFor(frames => window.__opencity.getDriveState().car?.occupants.driver === 'player' &&
    window.__opencity.getFrameCount() > frames, beforeEntry);
  const initial = (await state()).camera;

  await page.keyboard.down('w');
  try {
    await waitFor(() => window.__opencity.getDriveState().car.speed > 1.5);
    await page.mouse.move(860, 450);
    await waitFor(() => {
      const { camera } = window.__opencity.getState();
      return camera.vehicleYaw < -0.4 && camera.vehiclePitch > 0.25;
    });
  } finally { await page.keyboard.up('w'); }
  const driverOrbit = (await state()).camera;
  assert.ok(driverOrbit.fov > initial.fov && driverOrbit.distance > initial.distance);
  report.checks.push('Pointer-locked mouse orbited the driver view under throttle while chase FOV and distance grew');

  await page.keyboard.down('s');
  try {
    await waitFor(() => Math.hypot(...window.__opencity.getDriveState().car.linear) < 0.35);
  } finally { await page.keyboard.up('s'); }
  await waitFor(() => window.__opencity.getState().camera.vehicleYaw === 0);
  assert.equal((await state()).camera.vehiclePitch, initial.vehiclePitch);
  const parked = await page.evaluate(async () => {
    const game = window.__opencity;
    const before = game.getState();
    const started = performance.now();
    await new Promise(resolve => setTimeout(resolve, 1000));
    const after = game.getState();
    return { milliseconds: performance.now() - started, frames: after.frames - before.frames,
      steps: after.steps - before.steps, suspensionRays: after.vehicles.rays - before.vehicles.rays,
      speed: game.getDriveState().car.speed };
  });
  await page.keyboard.press('f');
  // B1: leaving the car is an animated transfer
  await page.waitForFunction(() => !window.__opencity.getDriveState().car && window.__opencity.getState().player.grounded && !window.__opencityTest.player().transfer,
    { polling: 50, timeout: 90_000 });
  report.checks.push('Driver orbit returned to chassis heading and neutral pitch after mouse inactivity');

  await page.evaluate(id => window.__opencityTest.approachSeat(id, 'front-passenger'), car);
  await page.keyboard.down('Shift');
  try { await page.keyboard.press('f'); }
  finally { await page.keyboard.up('Shift'); }
  await waitFor(() => window.__opencity.getDriveState().car?.occupants['front-passenger'] === 'player');
  assert.equal((await state()).camera.vehicleYaw, 0);
  await page.mouse.move(660, 420);
  await waitFor(() => window.__opencity.getState().camera.vehicleYaw > 0.4);
  const passengerOrbit = (await state()).camera;
  await page.keyboard.down('c');
  try {
    await waitFor(() => window.__opencity.getState().camera.vehicleYaw === Math.PI);
    assert.equal((await state()).camera.vehiclePitch, initial.vehiclePitch);
  } finally { await page.keyboard.up('c'); }
  await waitFor(yaw => window.__opencity.getState().camera.vehicleYaw === yaw, passengerOrbit.vehicleYaw);
  await waitFor(() => window.__opencity.getState().camera.vehicleYaw === 0);
  assert.equal((await state()).camera.vehiclePitch, initial.vehiclePitch);
  report.checks.push('A front passenger could orbit, hold look-back, resume the previous view and recenter');
  report.vehicleCamera = { driverOrbit, passengerOrbit, parked };
}
