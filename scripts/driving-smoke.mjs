import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { VEHICLE_ORBIT } from '../src/game/camera.js';
import { districtParking, parkedCars } from '../src/game/vehicles/parking.js';
import { kerbSlots, lotSlots } from '../src/game/parking/city-slots.js';
import { solidPosts } from '../src/game/props/layout.js';
import { buildingAhead, colliderBoxes, laneLap } from './lib/spots.mjs';

async function followRoute(page, waypoints, limit, stopOnImpact = false) {
  return page.evaluate(async ({ waypoints, limit, stopOnImpact }) => {
    const keys = new Set();
    function set(code, down) {
      if (keys.has(code) === down) return;
      if (down) keys.add(code);
      else keys.delete(code);
      window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true }));
    }

    const { car, impacts, steps } = window.__opencity.getDriveState();
    const points = [[car.position[0], car.position[2]], ...waypoints];
    let segment = 0;
    let maxSpeed = 0;
    const reached = [];
    // 85 s was set for the 168 m legacy plaza lap; a longer route (a real-world block) gets the same time per metre.
    const routeMetres = waypoints.reduce((sum, point, i) => sum + Math.hypot(point[0] - points[i][0], point[1] - points[i][1]), 0);
    const deadline = performance.now() + Math.max(85_000, routeMetres * 506);
    try {
      while (performance.now() < deadline) {
        await new Promise(requestAnimationFrame);
        const now = window.__opencity.getDriveState();
        const { position: [x, , z], quaternion: [qx, qy, qz, qw], speed } = now.car;
        const yaw = Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qx ** 2 + qy ** 2));
        maxSpeed = Math.max(maxSpeed, speed);
        if (stopOnImpact && now.impacts > impacts) return { hit: true, position: now.car.position, maxSpeed };

        const [fromX, fromZ] = points[segment];
        const [toX, toZ] = points[segment + 1];
        const dx = toX - fromX, dz = toZ - fromZ;
        const length = Math.hypot(dx, dz);
        const progress = ((x - fromX) * dx + (z - fromZ) * dz) / length;
        const passed = Math.hypot(x - toX, z - toZ) < 3.2 || progress >= length;
        if (passed) {
          reached.push([x, z]);
          segment++;
          if (segment === points.length - 1) return { reached, maxSpeed, position: now.car.position };
        }

        let ahead = (passed ? 0 : Math.max(0, progress)) + 4.2 + Math.max(0, speed) * 0.21;
        let targetX, targetZ;
        for (let look = segment; look < points.length - 1; look++) {
          const [sx, sz] = points[look], [ex, ez] = points[look + 1];
          const distance = Math.hypot(ex - sx, ez - sz);
          if (ahead <= distance || look === points.length - 2) {
            targetX = sx + (ex - sx) * Math.min(1, ahead / distance);
            targetZ = sz + (ez - sz) * Math.min(1, ahead / distance);
            break;
          }
          ahead -= distance;
        }
        const desired = Math.atan2(targetX - x, targetZ - z);
        const error = Math.atan2(Math.sin(desired - yaw), Math.cos(desired - yaw));
        set('KeyA', error > 0.065);
        set('KeyD', error < -0.065);
        const speedTarget = stopOnImpact ? limit : Math.min(limit, Math.abs(error) > 0.36 ? 5 : 8);
        set('KeyW', speed < speedTarget);
        set('KeyS', speed > speedTarget + 0.9);
      }
      const failed = window.__opencity.getDriveState();
      throw new Error(`Route stuck on segment ${segment} after ${failed.steps - steps} ticks at ${JSON.stringify(failed.car.position)}`);
    } finally {
      for (const code of keys) set(code, false);
    }
  }, { waypoints, limit, stopOnImpact });
}

export async function smokeDriving({ page, state, waitFor, sampleFrameTimes, city, report, out }) {
  const driving = report.driving = { tiers: {} };
  await page.evaluate(spawn => window.__opencity.player.teleport(spawn), city.spawns.player);
  await page.keyboard.down('s');
  await waitFor(() => !document.getElementById('vehicle-prompt').hidden);
  await page.keyboard.up('s');
  await page.screenshot({ path: resolve(out, 'aster-enter-prompt.png') });
  // The drive HUD and the door transfer use different animation milestones.
  await page.evaluate(() => {
    const observed = window.__smokeEntryDoors = { ids: new Set(), frame: null };
    const sample = () => {
      for (const { id, core } of window.__opencity.getState().vehicles.cars) {
        if (Object.entries(core.parts).some(([part, door]) => part.startsWith('door_') && door.fraction > 0)) {
          observed.ids.add(id);
        }
      }
      observed.frame = requestAnimationFrame(sample);
    };
    sample();
  });
  await page.keyboard.press('f');
  await waitFor(() => {
    const { car } = window.__opencity.getDriveState();
    return car?.occupants.driver === 'player' && !document.getElementById('drive-hud').hidden;
  });
  const entered = await state();
  const id = entered.vehicles.currentId;
  const current = ({ vehicles }) => vehicles.cars.find(car => car.id === id);
  assert.ok(current(entered).core.running);
  await waitFor(id => window.__smokeEntryDoors.ids.has(id), id);
  await page.evaluate(() => {
    const observed = window.__smokeEntryDoors;
    cancelAnimationFrame(observed.frame);
    delete window.__smokeEntryDoors;
  });
  // The vehicle table holds the original pool (the legacy kerb cars and one district car each) once, plus the street parking
  // (T2) cars the parking layer has built round the viewer, each in its own slot. The count was written before T2 and took
  // every car for a pool car.
  const parked = parkedCars(city);
  const street = entered.vehicles.cars.filter(car => car.parkedSlot);
  assert.equal(entered.vehicles.cars.length - street.length, parked.length + districtParking(city, parked.length + 1).length,
    `pool cars (${street.length} street-parked cars left out of ${entered.vehicles.cars.length})`);
  assert.equal(new Set(street.map(car => car.parkedSlot)).size, street.length, 'two street-parked cars share a slot');
  await waitFor(id => {
    const { vehicles } = window.__opencity.getState();
    return (!vehicles.transfer || vehicles.transfer.kind === 'seated') &&
      Object.values(vehicles.cars.find(car => car.id === id).core.parts).every(part => !part.fraction && !part.target);
  }, id);
  await page.keyboard.press('k');
  await waitFor(seed => localStorage.getItem(`opencity:quicksave:${seed}`) !== null, city.seed);
  const saved = current(await state());
  report.checks.push('Walked into door reach, entered the Aster, animated the door and started the engine');

  for (const tier of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) {
    const previous = await state();
    await page.keyboard.press('q');
    await waitFor((tier, frames) => window.__opencity.getState().quality === tier &&
      window.__opencity.getState().frames > frames, tier, previous.frames);
    await page.keyboard.press('l');
    const dynamicsTier = tier === 'HIGH' ? 'high' : 'medium';
    await waitFor(expected => {
      const { camera } = window.__opencity.getState();
      const { car } = window.__opencity.getDriveState();
      return car.tier === expected && Math.abs(car.speed) < 0.08 && camera.fov < 59.05;
    }, dynamicsTier);
    const before = await state();
    assert.equal(current(before).tier, dynamicsTier);
    assert.equal(current(before).mesh, 0);
    await page.keyboard.down('ArrowUp');
    let times, after;
    try {
      // The simulation caps catch-up after slow frames. Hold throttle for at least 1.5 seconds of physics.
      times = await sampleFrameTimes(1900);
      await waitFor(steps => window.__opencity.getDriveState().steps >= steps + 180, before.steps);
      after = await state();
    } finally {
      await page.keyboard.up('ArrowUp');
    }
    assert.ok(Math.abs(current(after).speed) > 0.55,
      `${tier} Aster drove under throttle (speed ${current(after).speed} m/s after ${after.steps - before.steps} steps)`);
    assert.ok(after.camera.fov > before.camera.fov, 'chase FOV widens under acceleration');
    driving.tiers[tier] = {
      ...times, calls: after.calls, triangles: after.triangles, bodies: after.bodies,
      suspensionRays: after.vehicles.rays - before.vehicles.rays, ticks: after.steps - before.steps,
      dynamics: current(after).tier, mesh: current(after).mesh,
    };
    await page.screenshot({ path: resolve(out, `aster-${tier.toLowerCase()}.png`) });
  }
  await page.keyboard.press('l');
  await waitFor(id => Math.abs(window.__opencity.getDriveState().car.speed) < 0.08 && !!id, id);
  // the quick load put the car back where it was saved (on the ground plane: the legacy Aster faces -z, the real one runs along x,
  // and a z-only check passed in the real world whatever x the car came back to)
  const reloaded = current(await state()).position;
  assert.ok(Math.hypot(reloaded[0] - saved.position[0], reloaded[2] - saved.position[2]) < 0.12,
    `quick load restores the car (${reloaded} vs ${saved.position})`);
  await page.keyboard.down('r');
  await waitFor(() => window.__opencity.getDriveState().car.speed < -0.85);
  assert.equal(await page.$eval('#gear', node => node.textContent), 'R');
  await page.keyboard.up('r');
  await page.keyboard.press('l');
  await waitFor(() => Math.abs(window.__opencity.getDriveState().car.speed) < 0.08);
  const chase = (await state()).camera.position;
  await page.keyboard.down('c');
  // look-back swings the camera to the car's front: more than 6 m across the ground whichever way the car faces (the check was
  // on z alone, the legacy Aster's heading; the real one heads along x)
  await waitFor(([x, z]) => {
    const [cx, , cz] = window.__opencity.getState().camera.position;
    return Math.hypot(cx - x, cz - z) > 6;
  }, [chase[0], chase[2]]);
  await page.keyboard.up('c');
  report.checks.push('Sampled driving load at every tier and verified reverse and look-back');

  // A right-turn lap round the block beside the car, read from the lane graph (lib/spots.mjs laneLap): in the legacy world the
  // plaza block the old literal loop [[2.3, 0], [48, 0], [48, 48], [0, 48], [0, 20]] went round, in the real world a downtown block.
  const lapStart = current(await state());
  const [qx, qy, qz, qw] = lapStart.quaternion;
  // The lap keeps to the line the traffic drives (life.js laneOffsets): a lane with cars parked along it (the vehicle layer's
  // curbLanes: the pool cars' lanes and every street-parking slot's) 1.25 m in from its centre. The car pulls out from the kerb
  // first: the street parking (T2) fills the slot ahead of it, and the old lap from the kerb along the lane centre ran into it.
  const parkedPool = parkedCars(city);
  const curbLanes = new Set([...parkedPool, ...districtParking(city, parkedPool.length + 1), ...kerbSlots(city), ...lotSlots(city)]
    .map(entry => entry.lane).filter(Boolean));
  const lap = laneLap(city, lapStart.position, Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qx ** 2 + qy ** 2)),
    { offset: lane => curbLanes.has(lane.id) ? -1.25 : 0, pullOut: 3 });
  const loop = lap.points;
  driving.lap = lap;
  driving.route = await followRoute(page, loop, 8);
  assert.equal(driving.route.reached.length, loop.length);
  for (const [i, [x, z]] of driving.route.reached.entries()) {
    assert.ok(Math.hypot(x - loop[i][0], z - loop[i][1]) < 5, `stayed near route waypoint ${i + 1}`);
  }
  assert.ok(driving.route.maxSpeed >= 5);
  const routed = current(await state());
  // the odometer covered most of the lap (155 m of the legacy plaza lap's 168 m before)
  assert.ok(routed.core.distanceM - saved.core.distanceM > lap.metres * 0.9, `odometer ${routed.core.distanceM - saved.core.distanceM} m of a ${lap.metres} m lap`);
  report.checks.push('Drove a keyboard-scripted lap around the block beside the parked car');

  // The nearest building the car can drive straight into, from the game's own colliders (a block building that B9 sites replaced is
  // gone from the game, so it is never the target).
  // The parked cars are in the way too (the street parking lines the kerbs, a car in about two slots of five): every other car
  // in the vehicle table, as a box a car wide where it stands. From the lap's end on along its first lane (the car carries on
  // round the block), the first spot with a building it can drive straight into through a gap; the run goes there first.
  // The bollards and signal poles are solid metal posts in the street (props/layout.js solidPosts), not in the city's collider chunks.
  // The street parking builds its cars only near the player: a slot further on holds no car yet, but its planned car stands there by
  // the time the run passes (the real run met one), so the plan's cars count as well as the live ones.
  const lapEnd = routed.position;
  const carBox = (position, orientation) => ({ center: [position[0], 0.75, position[2]], size: [2, 1.5, 4.6], orientation });
  const planned = await page.evaluate(([x, z]) => window.__opencity.parkedPlan(x, z, 200), [lapEnd[0], lapEnd[2]]);
  const obstacles = [...colliderBoxes(city), ...solidPosts(city)];
  // the cars block the line inside a building's parcel too (a real site's lot or drive in front of its wall: the run met one there)
  const movers = [...(await state()).vehicles.cars.filter(car => car.id !== id && car.position).map(car => carBox(car.position, car.quaternion)),
    ...planned.map(({ position, yaw }) => carBox(position, [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)]))];
  // Only a building ahead of the car on its lane (buildingAhead's heading cone): the nearest one in any direction from the legacy
  // lap's end stood behind it, and the run's U-turn towards it hit the plaza block's wall on the way, before the camera check.
  // The car carries on round the block, leg by leg (from the lap's end on its first lane, then each corner on), to the first spot
  // with one: the real downtown's first lane has none past its parked cars and bollards on some loads.
  const points = lap.points;
  const legs = [[points.at(-1), points[1]], ...points.slice(1, -1).map((corner, i) => [corner, points[i + 2]])];
  let building = null, runFrom = null, via = [], searched = 0;
  for (const [k, [[ex, ez], [cx, cz]]] of legs.entries()) {
    const leg = Math.hypot(cx - ex, cz - ez), yaw = Math.atan2(cx - ex, cz - ez);
    for (let ahead = 0; ahead < leg - 6 && !building; ahead += 4) {
      runFrom = ahead || k ? [ex + (cx - ex) * ahead / leg, ez + (cz - ez) * ahead / leg] : [lapEnd[0], lapEnd[2]];
      try { building = buildingAhead(city, [runFrom[0], 0, runFrom[1]], { boxes: obstacles, movers, yaw }); } catch { building = null; }
    }
    searched += leg;
    if (building) { via = points.slice(1, k + 1); break; }
  }
  assert.ok(building, `a building the car can drive straight into from the lap (${searched.toFixed(0)} m searched)`);
  // round the corners and on to the run's start at the lap's pace (the run at 13 m/s from a corner swung wide into a signal pole)
  if (via.length) await followRoute(page, [...via, runFrom], 8);
  const atEnd = via.length ? true : runFrom[0] === lapEnd[0] && runFrom[1] === lapEnd[2];
  driving.wall = { ...await followRoute(page, [...(atEnd ? [] : [runFrom]), [building.x, building.z]], 13, true),
    target: building, from: runFrom, via };
  assert.ok(driving.wall.hit, 'vehicle reported a wall impact');
  const crash = await state();
  driving.wall.impact = crash.vehicles.events.filter(event => event.type === 'vehicle:impact' && event.id === id).at(-1);
  driving.wall.health = current(crash).health;
  assert.equal(driving.wall.impact.surface, 'concrete', `the run met ${JSON.stringify(driving.wall.impact)} at ${current(crash).position}, ` +
    `not the wall of ${JSON.stringify(building)} (from ${runFrom})`);
  assert.ok(driving.wall.health < 1, 'collision damaged the car');
  await page.keyboard.down('s');
  await page.keyboard.down('Space');
  await waitFor(() => Math.hypot(...window.__opencity.getDriveState().car.linear) < 0.43);
  await page.keyboard.up('Space');
  await page.keyboard.up('s');
  await page.screenshot({ path: resolve(out, 'aster-wall-impact.png') });
  await page.evaluate(({ building, runFrom, sensitivity }) => {
    const game = window.__opencity;
    const { car } = game.getDriveState();
    const { camera } = game.getState();
    const [x, , z] = car.position;
    const { clamp } = game.THREE.MathUtils;
    const wallX = clamp(x, building.x - building.width / 2, building.x + building.width / 2);
    const wallZ = clamp(z, building.z - building.depth / 2, building.z + building.depth / 2);
    // A site's footprint is its parcel and the car stands inside it, at the wall the run met: back along the run from there.
    const wallYaw = building.site ? Math.atan2(runFrom[0] - building.wall[0], runFrom[1] - building.wall[1]) : Math.atan2(x - wallX, z - wallZ);
    const forward = new game.THREE.Vector3(0, 0, 1)
      .applyQuaternion(new game.THREE.Quaternion().fromArray(car.quaternion));
    const carYaw = Math.atan2(forward.x, forward.z);
    const turn = camera.vehicleYaw + carYaw - wallYaw;
    // The impact can rotate the car. Aim the camera boom towards the wall from its resting pose.
    document.dispatchEvent(new MouseEvent('mousemove', { movementX: Math.round(Math.atan2(Math.sin(turn), Math.cos(turn)) / sensitivity) }));
  }, { building, runFrom, sensitivity: VEHICLE_ORBIT.sensitivity });
  try {
    await waitFor(() => window.__opencity.getState().camera.obstructed);
  } catch (error) {
    const now = await state();
    const car = current(now);
    throw new Error(`${error.message}: the camera aimed at the wall never met it; camera ${JSON.stringify(now.camera)}, car at ` +
      `${car.position} speed ${car.speed}, target ${JSON.stringify(building)} from ${runFrom}, impact ${JSON.stringify(driving.wall.impact)}`);
  }
  driving.wall.cameraClearance = (await state()).camera.distance;
  await page.keyboard.press('f');
  await waitFor(() => window.__opencity.getDriveState().car === undefined);
  await waitFor(() => window.__opencity.getState().player.grounded);
  const exited = await state();
  driving.exitPosition = exited.player.position;
  assert.equal(current(exited).core.running, false);
  assert.ok(!exited.vehicles.events.some(event => event.type === 'vehicle:pedestrian-hit'));
  await page.screenshot({ path: resolve(out, 'aster-exit.png') });
  await page.keyboard.press('l');
  await waitFor(() => window.__opencity.getDriveState().car?.health === 1);
  const restored = current(await state());
  assert.ok(Math.hypot(...restored.position.map((value, i) => value - saved.position[i])) < 0.15);
  assert.ok(Math.abs(restored.core.fuel.amountL - saved.core.fuel.amountL) < 0.002);
  assert.equal(restored.occupants.driver, 'player');
  report.checks.push('Hit a building, exited without a self-hit and restored pose, seats, damage and fuel from the quick slot');

  await page.keyboard.press('f');
  await waitFor(() => {
    const now = window.__opencity.getState();
    return now.player.grounded && !now.vehicles.currentId && !now.vehicles.protectedId;
  });
  const footSave = (await state()).player.position;
  await page.keyboard.press('k');
  await page.keyboard.down('w');
  await waitFor(([x, , z]) => {
    const [px, , pz] = window.__opencity.getState().player.position;
    return Math.hypot(px - x, pz - z) > 0.65;
  }, footSave);
  await page.keyboard.up('w');
  await page.keyboard.press('l');
  await waitFor(([x, , z]) => {
    const now = window.__opencity.getState();
    return !now.vehicles.currentId && Math.hypot(now.player.position[0] - x, now.player.position[2] - z) < 0.03;
  }, footSave);
  report.checks.push('Quick-loaded an on-foot checkpoint after walking away');

  // P2 has no traffic AI. Start a rolling, unoccupied Aster from a real checkpoint
  // to exercise the same collision and player event path that traffic will use.
  await page.evaluate(({ seed, id }) => {
    const key = `opencity:quicksave:${seed}`;
    const original = localStorage.getItem(key);
    const saved = JSON.parse(original);
    const { pose, dynamics } = saved.state.driving;
    const car = dynamics.vehicles.find(car => car.id === id);
    const [x, , z] = car.motion.position;
    // ahead of the car along its own heading (the legacy Aster faces -z; the real one faces +x, and a push along -z slid it sideways
    // into the far kerb's parked cars, where its tyres stopped it short of the player)
    const [qx, qy, qz, qw] = car.motion.quaternion;
    const forward = [2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy)];
    pose.position = [x + forward[0] * 5.2, 0, z + forward[1] * 5.2];
    car.motion.linear = [forward[0] * 8, 0, forward[1] * 8];
    car.coreMotion.speed = 8;
    window.__pedestrianHit = null;
    window.__opencity.on('player:knock-down', event => { window.__pedestrianHit = { id: event.id, speed: event.speed }; });
    try {
      localStorage.setItem(key, JSON.stringify(saved));
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyL' }));
    } finally {
      localStorage.setItem(key, original);
    }
  }, { seed: city.seed, id });
  await waitFor(() => window.__pedestrianHit?.speed >= 2);
  driving.pedestrianHit = await page.evaluate(() => window.__pedestrianHit);
  assert.equal(driving.pedestrianHit.id, id);
  assert.ok(Math.hypot(...(await state()).player.velocity) > 0.1);
  report.checks.push('A rolling unoccupied Aster pushed the on-foot player and emitted the knock-down hook');
}
