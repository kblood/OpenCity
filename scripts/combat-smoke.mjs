import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { Quaternion, Vector3 } from 'three';
import { RESPONSE_FUSE } from '../src/game/emergency/config.js';
import { WORLD } from './lib/world.mjs';

import { capTiers } from './lib/tier-cap.mjs';

export async function smokeCombat({ page, state, waitFor, sampleFrameTimes, city, report, out, base, startupTimeout = 36_000, fresh }) {
  // one game load per page (docs/GPU_FARM.md, the C16 pattern): the caller hands over a fresh page and a fresh() for the next
  if (typeof fresh !== 'function') throw new Error('smokeCombat needs a fresh() callback that returns a new page');
  const tiers = capTiers(['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']); // a capped machine starts at its own top tier
  await page.goto(new URL(`?quality=${tiers[0].toLowerCase()}&debug=1&test=1&world=${WORLD}`, base).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { polling: 120, timeout: startupTimeout });
  await page.evaluate(() => window.__opencityTest.moneyFixture.grantWeapon('tern'));
  const combat = report.combat = { tiers: {} };
  const snapshot = () => page.evaluate(() => window.__opencity.combat.getState());
  const teleport = async position => {
    await page.evaluate(position => window.__opencity.player.teleport({ position, yaw: Math.PI }), position);
    await waitFor(() => window.__opencity.getState().player.grounded);
  };
  const aimAt = async point => {
    const before = await page.evaluate(point => {
      window.__opencity.combat.aimAt(point);
      return window.__opencity.getState().frames;
    }, point);
    await waitFor(frames => {
      const state = window.__opencity.getState();
      return state.camera.fov === 46 && state.frames > frames;
    }, before);
  };
  const clickTrigger = async () => {
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
  };
  const capture = async name => page.screenshot({ path: resolve(out, `combat-${name}.png`) });

  await page.click('#capture');
  await waitFor(() => window.__opencity.getState().pointerLocked);
  // Use the open plaza and hold one student still while the aim camera settles. A regular would walk up and fight a
  // player who aims at them, and the archetype of a staged person depends on how often that slot was recycled.
  const stagedIds = await page.evaluate(() => {
    window.__opencity.player.teleport({ position: window.__opencityTest.yard([22, .16, 16.8]), yaw: 0 });   // R7-8b: fixture-yard offsets
    return [window.__opencityTest.moneyFixture.person(window.__opencityTest.yard([22, .16, 20.8]), 1)];
  });
  const [targetId] = stagedIds;
  await waitFor(id => window.__opencity.player.getPose().grounded && window.__opencityTest.person(id)?.visible, targetId);
  await page.evaluate(() => {
    window.__combatEvents = {};
    window.__opencity.on('combat:player-died', event => { window.__combatEvents.death = event; });
    window.__opencity.on('combat:shot', () => {
      // Panic can expire before Puppeteer polls the page on a busy GPU host.
      window.__combatEvents.firstShot ??= window.__opencity.combat.getState();
    });
  });
  await page.keyboard.press('1');
  await page.mouse.down({ button: 'right' });
  await waitFor(() => !document.getElementById('crosshair').hidden && window.__opencity.combat.getState().drawn);
  const target = (await snapshot()).pedestrians.actors.find(actor => actor.id === targetId);
  const chest = [target.position[0], target.position[1] + 1.18, target.position[2]];
  await aimAt(chest);
  await capture('pistol');
  await page.evaluate(id => {
    const combat = window.__opencity.combat;
    const track = () => {
      const state = combat.getState();
      const actor = state.pedestrians.actors.find(person => person.id === id);
      if (state.shots > 0 || !actor?.visible) return;
      const [x, y, z] = actor.position;
      combat.aimAt([x, y + 1.18, z]);
      requestAnimationFrame(track);
    };
    track();
  }, target.id);
  // An ambient pedestrian can cross the line of fire; the shot must reach the staged target, so wait for a clear line.
  await waitFor((id, staged) => {
    const state = window.__opencity.combat.getState();
    const target = state.pedestrians.actors.find(actor => actor.id === id);
    const [px, , pz] = window.__opencity.player.getPose().position;
    if (!target) return false;
    const [tx, , tz] = target.position;
    const length = Math.hypot(tx - px, tz - pz) || 1;
    return state.pedestrians.actors.every(actor => {
      if (!actor.visible || actor.id === id || staged.includes(actor.id)) return true;
      const t = ((actor.position[0] - px) * (tx - px) + (actor.position[2] - pz) * (tz - pz)) / (length * length);
      if (t < -.1 || t > 1.1) return true;
      return Math.hypot(px + (tx - px) * t - actor.position[0], pz + (tz - pz) * t - actor.position[2]) > 1;
    });
  }, targetId, stagedIds);
  await clickTrigger();
  await waitFor(() => Boolean(window.__combatEvents.firstShot));
  const hit = await page.evaluate(() => window.__combatEvents.firstShot);
  assert.equal(hit.lastShot.id, target.id, JSON.stringify(hit.lastShot));
  assert.equal(hit.weapons[0].rounds, 14);
  assert.equal(hit.pedestrians.reactions, 1);
  assert.ok(hit.pedestrians.heard >= 1);
  assert.ok(hit.pedestrians.actors.some(actor => actor.fleeing));
  assert.equal(hit.audio.unlocked, true);
  combat.firstHit = hit.lastShot;
  await capture('pedestrian-hit');
  report.checks.push('Pistol shot hit a pedestrian, triggered hitreact and alarmed nearby pedestrians');

  await page.keyboard.press('r');
  await waitFor(() => window.__opencity.combat.getState().weapons[0].reloadAt !== null);
  await waitFor(() => window.__opencity.combat.getState().weapons[0].rounds === 15);
  assert.equal((await snapshot()).weapons[0].reserve, 29);
  await page.mouse.up({ button: 'right' });
  const [x, y, z] = city.spawns.player.position;
  await teleport([x, y, z + 3]);
  await waitFor(() => window.__opencity.combat.getState().collected === 1);
  assert.equal((await snapshot()).weapons[0].reserve, 44);
  report.checks.push('Timed reload and sidewalk ammunition pickup updated the independent reserves');

  await teleport(city.spawns.player.position);
  await page.mouse.down({ button: 'right' });
  await page.mouse.wheel({ deltaY: 120 });
  await waitFor(() => window.__opencity.combat.getState().selected === 'tern');
  await page.keyboard.press('b');
  assert.equal((await snapshot()).weapons[1].mode, 'semi');
  await page.keyboard.press('b');
  assert.equal((await snapshot()).weapons[1].mode, 'auto');
  for (const tier of tiers) {
    if (tier !== tiers[0]) await page.keyboard.press('q');
    await waitFor(tier => window.__opencity.getState().quality === tier, tier);
    const warmup = (await state()).frames + 2;
    await waitFor(frames => window.__opencity.getState().frames >= frames, warmup);
    const times = await sampleFrameTimes(2500);
    assert.ok(times.medianMs > 0, `No aim-frame intervals recorded in ${tier}`);
    const tierState = await state();
    combat.tiers[tier] = { ...times, calls: tierState.calls, triangles: tierState.triangles,
      pedestrians: tierState.combat.pedestrians.visible, detailed: tierState.combat.pedestrians.detailed };
    await capture(`aim-${tier.toLowerCase()}`);
  }
  if (tiers[0] === 'HIGH') { // q wraps from MINIMAL back to HIGH; a capped machine never renders it
    await page.keyboard.press('q');
    await waitFor(() => window.__opencity.getState().quality === 'HIGH');
  }
  await page.mouse.up({ button: 'right' });
  report.checks.push('Wheel switched to the Tern and its fire selector worked in all runtime tiers');

  const car = (await state()).vehicles.cars[0];
  const orientation = new Quaternion().fromArray(car.quaternion);
  const origin = new Vector3().fromArray(car.position);
  const atCar = point => new Vector3().fromArray(point).applyQuaternion(orientation).add(origin).toArray();
  await teleport(atCar([-3.0, 0.16, -1.55]));
  await page.mouse.down({ button: 'right' });
  await aimAt(atCar([-0.99, 0.68, -1.5]));
  await clickTrigger();
  await waitFor(() => window.__opencity.combat.getState().shots >= 2);
  const fuelHit = await snapshot();
  assert.equal(fuelHit.lastShot.id, car.id, JSON.stringify(fuelHit.lastShot));
  assert.equal(fuelHit.vehicles.leaking[0], car.id, JSON.stringify(fuelHit.vehicles));
  await waitFor(() => window.__opencity.combat.getState().vehicles.pools.some(pool => pool.components.petrol > 100));
  await capture('fuel-leak');
  combat.fuel = (await snapshot()).vehicles.pools[0];
  assert.ok(combat.fuel.sources[`vehicle:${car.id}:fuel`].petrol > 0);
  report.checks.push('A rear tank hit deposited petrol with vehicle source provenance');

  await page.mouse.up({ button: 'right' });
  await teleport(atCar([0, 0, 6.4]));
  await page.mouse.down({ button: 'right' });
  await aimAt(atCar([0, 0.86, 2.22]));
  await page.mouse.down({ button: 'left' });
  await waitFor(id => window.__opencity.combat.getState().vehicles.burning.includes(id), car.id);
  await page.mouse.up({ button: 'left' });
  await waitFor(() => window.__opencity.combat.getState().vehicles.smoke > 0);
  await capture('engine-fire');
  const burning = await state();
  combat.burning = { health: burning.vehicles.cars[0].health, engineDamage: burning.vehicles.cars[0].engineDamage,
    smoke: burning.combat.vehicles.smoke, shots: burning.combat.weapons[1].shots };
  assert.ok(burning.vehicles.cars[0].zones.front > 0);
  await page.mouse.up({ button: 'right' });
  await page.evaluate(position => window.__opencity.player.teleport({ position, yaw: Math.PI }), atCar([-1.65, 0, 0.05]));
  await page.waitForFunction(() => window.__combatEvents.death, { polling: 50, timeout: (RESPONSE_FUSE + 15) * 1000 });
  const death = await state();
  assert.equal(death.combat.vehicles.exploded, 1);
  assert.equal(death.vehicles.cars[0].destroyed, true);
  assert.equal(death.vehicles.cars[0].core.running, false);
  assert.equal(await page.evaluate(() => window.__combatEvents.death.cause), 'explosion');
  assert.equal(death.combat.hospital, city.spawns.hospitals[0].id);
  await capture('hospital-fade');
  await waitFor(() => window.__opencity.combat.getState().deaths === 1 && !window.__opencity.combat.getState().dead);
  const respawn = await state();
  assert.equal(respawn.combat.health, 100);
  assert.equal(respawn.combat.armor, 40);
  assert.ok(new Vector3().fromArray(respawn.player.position).distanceTo(
    new Vector3().fromArray(city.spawns.hospitals[0].position)) < 0.15);
  combat.respawn = { hospital: respawn.combat.hospital, position: respawn.player.position };
  await capture('respawn');
  await page.evaluate(position => window.__opencity.player.teleport({ position, yaw: 0 }), atCar([0, 0, 6.4]));
  await waitFor(() => window.__opencity.getState().player.grounded);
  await capture('wreck');
  report.checks.push('Engine smoke and fire detonated into a disabled wreck and the blast sent the player to the nearest hospital');

  // Use the real driving checkpoint to place an unoccupied car on a collision
  // course with an ambient actor. Keep mouse capture off so the actor stays put.
  page = await fresh(); // a new tab for the second load
  await page.goto(new URL(`?quality=${tiers[0].toLowerCase()}&debug=1&world=${WORLD}`, base).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { polling: 120, timeout: startupTimeout });
  const struck = await page.waitForFunction(() => {
    const live = window.__opencity.combat.getState().pedestrians.actors
      .filter(actor => actor.visible && !actor.expired && !actor.police && !actor.fleeing && actor.reaction === 'standing' && actor.health > 0);
    return live.length ? live[0].id : false;
  }, { polling: 120, timeout: 20_000 }).then(handle => handle.jsonValue()).catch(async error => {
    const people = await page.evaluate(() => window.__opencity.combat.getState().pedestrians.actors.slice(0, 6));
    throw new Error(`${error.message}: no live ambient pedestrian ${JSON.stringify(people)}`, { cause: error });
  });
  const launch = await page.evaluate(({ seed, id, struck }) => {
    const key = `opencity:quicksave:${seed}`;
    const original = localStorage.getItem(key);
    const press = code => window.dispatchEvent(new KeyboardEvent('keydown', { code }));
    try {
      press('KeyK');
      const saved = JSON.parse(localStorage.getItem(key));
      const actor = window.__opencity.combat.getState().pedestrians.actors.find(actor => actor.id === struck);
      const [x, y, z] = actor.position;
      const { pose, dynamics } = saved.state.driving;
      const car = dynamics.vehicles.find(car => car.id === id);
      pose.position = [x + 4, y, z - 1];
      pose.yaw = pose.cameraYaw = -0.5;
      // Rolling nose first at the pedestrian (heading pi is -z): the car keeps its parked orientation otherwise, and a car
      // parked across the street (the real world's first car faces +x) slid sideways, scrubbed off its speed and stopped on them.
      car.motion.position = [x, y, z + 5.2];
      car.motion.quaternion = [0, 1, 0, 0];
      car.motion.linear = [0, 0, -8];
      car.motion.angular = [0, 0, 0];
      car.coreMotion.heading = Math.PI;
      car.coreMotion.speed = 8;
      window.__carHit = null;
      window.__opencity.on('combat:pedestrian-hit', event => { if (event.cause === 'car') window.__carHit = event; });
      localStorage.setItem(key, JSON.stringify(saved));
      press('KeyL');
      return { actor: actor.id, at: actor.position, car: car.motion.position, quaternion: car.motion.quaternion ?? null };
    } finally {
      if (original === null) localStorage.removeItem(key);
      else localStorage.setItem(key, original);
    }
  }, { seed: city.seed, id: car.id, struck });
  await waitFor(() => window.__carHit).catch(async error => {
    const now = await page.evaluate(({ id, struck }) => ({
      actor: window.__opencity.combat.getState().pedestrians.actors.find(actor => actor.id === struck),
      car: window.__opencity.getState().vehicles.cars.find(car => car.id === id),
      player: window.__opencity.getState().player.position,
    }), { id: car.id, struck });
    throw new Error(`${error.message}: the rolling car never hit ${JSON.stringify({ launch, now })}`, { cause: error });
  });
  combat.carHit = await page.evaluate(() => window.__carHit);
  assert.equal(combat.carHit.reaction, 'downed');
  await waitFor(() => window.__opencity.combat.getState().pedestrians.ragdolls > 0);
  await capture('car-knockdown');
  report.checks.push('A rolling Mote hit an ambient pedestrian and activated its physical ragdoll');
}
