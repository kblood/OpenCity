// B11 moving-car transfers on a headless avatar: the sprint alongside and running entry, the step-out, the ragdoll
// dive (a scripted stand-in for hitreact) and the running carjack, on every tier, against a car that keeps rolling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { headsFromSidecar } from '../src/vendor/extensions/humanoid/index.js';
import { anchorSeat, createCarActor } from '../src/game/vehicles/car-actions.js';
import { createCarEntry, toLocal, toWorld } from '../src/game/vehicles/car-entry.js';
import { ENTER_MAX, STEP_AWAY } from '../src/game/vehicles/moving-transfer.js';

const heads = headsFromSidecar(JSON.parse(readFileSync(new URL('../public/avatar-assets/base_body.joints.json', import.meta.url), 'utf8')));
const TIERS = ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL'];
const yawQuaternion = yaw => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];

function vec() { return { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }; }
function quat() { return { x: 0, y: 0, z: 0, w: 1, set(x, y, z, w) { Object.assign(this, { x, y, z, w }); return this; } }; }
function fakeCharacter() {
  return { root: { position: vec(), quaternion: quat(), scale: { setScalar() {} } }, restHeads: () => heads, applyPose() {} };
}
function fakePlayer(position, facing = 0) {
  const character = fakeCharacter();
  const group = { position: vec(), quaternion: quat() };
  return {
    character, group, rider: null, facing,
    getPose: () => ({ position: [...position] }),
    setRider(r) { this.rider = r; },
    frame(dt = 1 / 60) { this.rider?.render(dt, group, character.root); },
  };
}
/** A car rolling along its heading at `speed` m/s (the test advances it every frame). */
function rollingCar(modelId, yaw, speed, position = [10, 0, -5]) {
  const q = yawQuaternion(yaw);
  const car = { position: [...position], quaternion: q, modelId, speed,
    get linear() { return [Math.sin(yaw) * car.speed, 0, Math.cos(yaw) * car.speed]; },
    step(dt) { car.position[0] += Math.sin(yaw) * car.speed * dt; car.position[2] += Math.cos(yaw) * car.speed * dt; } };
  return car;
}
function fakePool(tier = 'MEDIUM') {
  let taken = 0, released = 0;
  const puppet = { actor: createCarActor(fakeCharacter(), { tier }), character: null, busy: false };
  puppet.character = puppet.actor.character;
  puppet.release = () => { if (puppet.busy) { puppet.busy = false; released++; } };
  return { take() { if (puppet.busy) return null; puppet.busy = true; taken++; return puppet; }, setTier(t) { puppet.actor.setTier(t); },
    get counts() { return { taken, released }; }, puppet };
}
/** hitreact stand-in: knocked down, the body slides with the given velocity (decaying), rests, recovers, stands. */
function fakeRagdoll(log) {
  return character => {
    let state = 'standing', t = 0, vel = [0, 0, 0], rest = 0;
    const reactor = {
      get state() { return state; }, get ragdollActive() { return state === 'downed'; },
      driver: { get active() { return state === 'downed'; } },
      reaction: { recover() { if (state === 'downed') { state = 'recovering'; t = 0; } } },
      knockdown({ velocity }) { state = 'downed'; vel = [...velocity]; log.knock.push([...velocity]); return state; },
      takeRecenter() { return [0.2, 0, -0.1]; },
      update(dt) {
        t += dt;
        if (state === 'downed') {
          // the body (pose root offset) slides on, the host keeps moving the root under it
          character.root.position.x += vel[0] * dt; character.root.position.z += vel[2] * dt;
          const decay = Math.exp(-3 * dt); vel[0] *= decay; vel[2] *= decay;
          if (Math.hypot(vel[0], vel[2]) < 0.15 && (rest += dt) > 0.4) { state = 'recovering'; t = 0; }
        } else if (state === 'recovering' && t > 0.9) state = 'standing';
        log.frames++;
        return { state, events: [], ragdoll: state === 'downed', blend: state === 'recovering' ? 1 - t / 0.9 : 0 };
      },
      dispose() { log.disposed++; },
    };
    return reactor;
  };
}

test('B11 running entry: sprint alongside a car rolling at 10 km/h and board it, every tier, no pops', () => {
  for (const tier of TIERS) {
    for (const [modelId, seatId] of [['aster_sedan', 'driver'], ['halden_suv', 'driver'], ['mote_hatch', 'front-passenger']]) {
      const car = rollingCar(modelId, 0.6, 10 / 3.6);
      const seat = anchorSeat(modelId, seatId);
      // the player stands 4 m behind the door and a little out to the side
      const start = toWorld(car, [seat.side * 1.8, 0, -4]);
      const player = fakePlayer(start, 0.6);
      const doors = new Map(), markers = [];
      let seated = 0, aborted = null;
      const entry = createCarEntry({ player, tier, carState: () => car, setDoor: (id, door, f) => doors.set(door, f),
        doorFraction: (id, door) => doors.get(door) ?? 0, onEvent: e => markers.push(e.name) });
      assert.ok(entry.enterMoving({ id: 'car', modelId, entrySeat: seatId, start: { position: start, yaw: 0.6, velocity: [0, 0, 0] },
        onSeated: () => seated++, onAbort: (at, yaw, v, reason) => { aborted = reason; } }));
      assert.equal(entry.phase, 'match');
      let maxSwing = 0, maxStep = 0, last = null, matched = null, phase = null;
      for (let i = 0; i < 60 * 10 && !entry.seated && !aborted; i++) {
        car.step(1 / 60);
        player.frame();
        maxSwing = Math.max(maxSwing, entry.swingDoor('car')?.fraction ?? 0);
        const p = entry.position();
        if (!p) continue;
        // root motion relative to the car: no frame-to-frame pop (the run-up, the hand-over into the clip, the leap)
        const local = toLocal(car, p);
        if (last && phase === entry.phase) maxStep = Math.max(maxStep, Math.hypot(local[0] - last[0], local[2] - last[2]));
        if (phase === 'match' && entry.phase !== 'match') matched = { local, last };
        last = local; phase = entry.phase;
      }
      const label = `${tier} ${modelId} ${seatId}`;
      assert.equal(aborted, null, `${label} not aborted`);
      assert.ok(entry.seated, `${label} seated (phase ${entry.phase})`);
      assert.equal(seated, 1, label);
      for (const name of ['door_handle_grab', 'door_open', 'leap', 'seat_contact', 'door_close']) assert.ok(markers.includes(name), `${label} ${name}`);
      assert.ok(maxSwing > 0.4, `${label} the drawn door opened (${maxSwing.toFixed(2)})`);
      assert.ok(maxStep < 0.12, `${label} no pop in the car frame (${maxStep.toFixed(3)} m/frame)`);
      assert.ok(matched && Math.hypot(matched.local[0] - matched.last[0], matched.local[2] - matched.last[2]) < 0.1, `${label} run-up hands over smoothly`);
      assert.equal(entry.movingTransfer, false, 'seated: the car is the player\'s to drive');
    }
  }
});

test('B11 running entry: the run-up legs stride at the car\'s ground speed', () => {
  const car = rollingCar('aster_sedan', 0, 10 / 3.6);
  const seat = anchorSeat('aster_sedan', 'driver');
  const start = toWorld(car, [seat.side * 1.6, 0, -2.5]);
  const player = fakePlayer(start);
  const entry = createCarEntry({ player, tier: 'HIGH', carState: () => car, setDoor() {}, doorFraction: () => 0 });
  entry.enterMoving({ id: 'car', modelId: 'aster_sedan', entrySeat: 'driver', start: { position: start, yaw: 0, velocity: [0, 0, 2] } });
  const speeds = [];
  for (let i = 0; i < 60 * 6 && !entry.seated; i++) {
    car.step(1 / 60); player.frame();
    const d = entry.debug();
    if (d?.phase === 'enter' && entry.actor.t > 0.1 && entry.actor.t < 0.8) speeds.push(d.groundSpeed);
  }
  assert.ok(speeds.length > 10);
  const mean = speeds.reduce((a, b) => a + b, 0) / speeds.length;
  assert.ok(Math.abs(mean - car.speed) < 0.6, `legs stride ${mean.toFixed(2)} m/s on a ${car.speed.toFixed(2)} m/s car`);
});

test('B11 running entry: a car that gets too fast, or cannot be reached in time, hands back on foot with the run-up velocity', () => {
  for (const [speed, reason] of [[ENTER_MAX * 1.3, 'too-fast'], [ENTER_MAX * 0.95, 'timeout']]) {
    const car = rollingCar('vireo_coupe', 0, speed);
    const seat = anchorSeat('vireo_coupe', 'driver');
    const start = toWorld(car, [seat.side * 2, 0, -9]);
    const player = fakePlayer(start);
    let aborted = null;
    const entry = createCarEntry({ player, carState: () => car, setDoor() {}, doorFraction: () => 0 });
    entry.enterMoving({ id: 'car', modelId: 'vireo_coupe', entrySeat: 'driver', start: { position: start, yaw: 0 },
      onAbort: (at, yaw, velocity, why) => { aborted = { at, velocity, why }; } });
    for (let i = 0; i < 60 * 5 && !aborted; i++) { car.step(1 / 60); player.frame(); }
    assert.ok(aborted, `${reason} aborted`);
    assert.equal(aborted.why, reason);
    assert.equal(player.rider, null, 'on foot again');
    if (reason === 'timeout') assert.ok(Math.hypot(aborted.velocity[0], aborted.velocity[2]) > 3, 'still running when it gives up');
  }
});

test('B11 blocked run-up stops at the wall and hands back', () => {
  const car = rollingCar('aster_sedan', 0, 2.5);
  const start = toWorld(car, [-2, 0, -4]);
  const player = fakePlayer(start);
  let aborted = null;
  const entry = createCarEntry({ player, carState: () => car, setDoor() {}, doorFraction: () => 0 });
  entry.enterMoving({ id: 'car', modelId: 'aster_sedan', entrySeat: 'driver', start: { position: start, yaw: 0 },
    blocked: (a, b) => b[2] > start[2] + 1.5, onAbort: (at, yaw, v, why) => { aborted = { at, why }; } });
  for (let i = 0; i < 60 * 4 && !aborted; i++) { car.step(1 / 60); player.frame(); }
  assert.equal(aborted?.why, 'blocked');
  assert.ok(aborted.at[2] <= start[2] + 1.5, 'stopped short of the wall');
});

test('B11 a pole on the run-up line is run round, and the runner still boards', () => {
  const run = blocked => {
    const car = rollingCar('aster_sedan', 0, 10 / 3.6);
    const start = toWorld(car, [anchorSeat('aster_sedan', 'driver').side * 1.8, 0, -4]);
    const player = fakePlayer(start);
    const path = [];
    let aborted = null, maxStep = 0;
    const entry = createCarEntry({ player, carState: () => car, setDoor() {}, doorFraction: () => 0 });
    entry.enterMoving({ id: 'car', modelId: 'aster_sedan', entrySeat: 'driver', start: { position: start, yaw: 0 }, blocked,
      onAbort: (at, yaw, v, why) => { aborted = why; } });
    for (let i = 0; i < 60 * 6 && !entry.seated && !aborted; i++) {
      car.step(1 / 60); player.frame();
      const p = entry.phase === 'match' && entry.position();
      if (p) {
        if (path.length) maxStep = Math.max(maxStep, Math.hypot(p[0] - path.at(-1)[0], p[2] - path.at(-1)[2]));
        path.push([...p]);
      }
    }
    return { entry, aborted, path, maxStep };
  };
  // the clear run-up, then a 0.12 m pole planted where the runner was a third of the way along it
  const clear = run(() => false);
  assert.ok(clear.entry.seated);
  const pole = clear.path[Math.floor(clear.path.length / 3)], radius = 0.12;
  const near = (a, b) => {
    const dx = b[0] - a[0], dz = b[2] - a[2], len = dx * dx + dz * dz;
    const t = len ? Math.max(0, Math.min(1, ((pole[0] - a[0]) * dx + (pole[2] - a[2]) * dz) / len)) : 0;
    return Math.hypot(a[0] + dx * t - pole[0], a[2] + dz * t - pole[2]) < radius;
  };
  const round = run(near);
  assert.equal(round.aborted, null, 'not given up');
  assert.ok(round.entry.seated, 'boarded');
  const closest = Math.min(...round.path.map(p => Math.hypot(p[0] - pole[0], p[2] - pole[2])));
  assert.ok(closest > radius, `kept clear of the pole (${closest.toFixed(2)} m)`);
  assert.ok(round.maxStep < 0.12, `no pop going round (${round.maxStep.toFixed(3)} m/frame)`);
});

test('B11 step out at walking pace: the car rolls on, the player lands beside its path running at its speed, every tier', () => {
  for (const tier of TIERS) {
    for (const [modelId, seatId] of [['aster_sedan', 'driver'], ['tolvan_box', 'driver'], ['halden_suv', 'front-passenger']]) {
      const car = rollingCar(modelId, -0.4, 5 / 3.6);
      const player = fakePlayer([0, 0, 0]);
      const markers = [];
      const entry = createCarEntry({ player, tier, carState: () => car, setDoor() {}, doorFraction: () => 0, onEvent: e => markers.push(e.name) });
      assert.ok(entry.seat({ id: 'car', modelId, seatId }));
      for (let i = 0; i < 20; i++) { car.step(1 / 60); player.frame(); }
      let done = null, maxSwing = 0, maxStep = 0, last = null;
      assert.ok(entry.stepOut({ id: 'car', modelId, seatId, onDone: (at, yaw, velocity) => { done = { at, yaw, velocity }; } }));
      assert.equal(entry.movingTransfer, true);
      for (let i = 0; i < 60 * 4 && !done; i++) {
        car.step(1 / 60); player.frame();
        maxSwing = Math.max(maxSwing, entry.swingDoor('car')?.fraction ?? 0);
        const p = entry.position();
        if (p) { const local = toLocal(car, p); if (last) maxStep = Math.max(maxStep, Math.hypot(local[0] - last[0], local[2] - last[2])); last = local; }
      }
      const label = `${tier} ${modelId} ${seatId}`;
      assert.ok(done, `${label} stepped out`);
      assert.ok(markers.includes('foot_out') && markers.includes('land'), `${label} markers ${markers}`);
      assert.ok(maxSwing > 0.4, `${label} drawn door ${maxSwing}`);
      assert.ok(maxStep < 0.1, `${label} no pop (${maxStep.toFixed(3)})`);
      const local = toLocal(car, done.at), seat = anchorSeat(modelId, seatId);
      assert.ok(Math.sign(local[0]) === seat.side && Math.abs(local[0]) > 0.75, `${label} landed beside the car (${local.map(v => v.toFixed(2))})`);
      // hands back at the car's velocity plus a sidestep away from the door (car-local: +z forward, x toward the seat's side)
      const [vx, , vz] = car.linear, side = toLocal(car, [done.at[0] + done.velocity[0] - vx, done.at[1], done.at[2] + done.velocity[2] - vz]);
      const away = [side[0] - local[0], side[2] - local[2]];
      assert.ok(Math.abs(away[1]) < 0.05 && Math.abs(away[0] - seat.side * STEP_AWAY) < 0.05,
        `${label} hands back at the car's velocity plus a sidestep (${away.map(v => v.toFixed(2))})`);
      assert.equal(player.rider, null);
    }
  }
});

test('B11 dive at 60 km/h: swing out, ragdoll tumble carrying the car velocity, the camera frame follows the body, get-up', () => {
  const log = { knock: [], frames: 0, disposed: 0 };
  const car = rollingCar('aster_sedan', 0.3, 60 / 3.6);
  const player = fakePlayer([0, 0, 0]);
  // the host's clearance test: the body is clear of the car on its third downed frame
  const clearAsks = [];
  const entry = createCarEntry({ player, tier: 'HIGH', carState: () => car, setDoor() {}, doorFraction: () => 0, ragdoll: fakeRagdoll(log),
    ragdollClear: (reactor, id) => clearAsks.push(id) >= 3 });
  assert.ok(entry.seat({ id: 'car', modelId: 'aster_sedan', seatId: 'driver' }));
  player.frame();
  let done = null, sawTumble = false, door = null;
  const startZ = car.position[2];
  assert.ok(entry.bail({ id: 'car', modelId: 'aster_sedan', seatId: 'driver', velocity: car.linear, onDone: (at, yaw) => { done = { at, yaw }; } }));
  const groupTrack = [];
  for (let i = 0; i < 60 * 12 && !done; i++) {
    car.step(1 / 60); player.frame();
    door ??= entry.swingDoor('car');
    if (entry.debug()?.tumble) { sawTumble = true; groupTrack.push(player.group.position.z); }
  }
  assert.ok(door?.fraction > 0, 'the door swings open');
  assert.ok(sawTumble, 'ragdoll tumble ran');
  assert.equal(log.knock.length, 1);
  const knock = log.knock[0];
  assert.ok(Math.hypot(knock[0], knock[2]) > car.speed * 0.95, `ragdoll starts at the car's speed (${Math.hypot(knock[0], knock[2]).toFixed(1)})`);
  assert.ok(groupTrack.at(-1) - groupTrack[0] > 3, `the frame (camera) follows the sliding body (${(groupTrack.at(-1) - groupTrack[0]).toFixed(1)} m)`);
  assert.ok(done, 'got up and handed back');
  assert.ok(done.at[2] - startZ > 4, `ended down the road from the bail point (${(done.at[2] - startZ).toFixed(1)} m)`);
  assert.equal(log.disposed, 1);
  assert.equal(player.rider, null);
  assert.deepEqual(clearAsks, ['car', 'car', 'car'], 'asked about the car it came out of until clear, then no more');
});

test('B11 running carjack at 8 km/h: the driver is pulled out at speed and tumbles off, the attacker ends seated', () => {
  for (const [tier, ragdoll] of [['HIGH', true], ['MINIMAL', false]]) {
    const log = { knock: [], frames: 0, disposed: 0 };
    const car = rollingCar('vireo_coupe', 1.1, 8 / 3.6);
    const seat = anchorSeat('vireo_coupe', 'driver');
    const start = toWorld(car, [seat.side * 1.7, 0, -3]);
    const player = fakePlayer(start);
    const pool = fakePool(tier);
    let released = 0, pulled = 0, landed = null, aborted = null;
    const markers = [];
    const entry = createCarEntry({ player, tier, puppets: pool, carState: () => car, setDoor() {}, doorFraction: () => 0,
      onEvent: e => markers.push(e.name), ragdoll: ragdoll ? fakeRagdoll(log) : () => null });
    assert.ok(entry.jack({ id: 'car', modelId: 'vireo_coupe', entrySeat: 'driver', occupant: { look: 0 }, moving: true,
      start: { position: start, yaw: 1.1, velocity: [0, 0, 0] },
      onRelease: () => released++, onPulled: () => pulled++, onVictimDone: at => { landed = at; }, onAbort: (...args) => { aborted = args[3]; } }));
    assert.equal(entry.phase, 'jack-match');
    let releasePoint = null, seatedWithVictim = 0, heldWhileSeated = 0, freeBeforeSeated = 0;
    for (let i = 0; i < 60 * 14 && !(entry.seated && landed) && !aborted; i++) {
      car.step(1 / 60); player.frame();
      if (released && !releasePoint) releasePoint = [...car.position];
      // the car waits while the jack plays, then the attacker drives off while the thrown driver still tumbles
      if (entry.seated && entry.victim) { seatedWithVictim++; if (entry.holdsCar) heldWhileSeated++; }
      if (!entry.seated && !entry.holdsCar) freeBeforeSeated++;
    }
    const label = `${tier}`;
    assert.equal(aborted, null, `${label} not aborted`);
    assert.equal(released, 1, `${label} released once`);
    assert.equal(pulled, 1, `${label} seat claimed once`);
    assert.ok(entry.seated, `${label} seated (phase ${entry.phase})`);
    assert.ok(markers.includes('grab') && markers.includes('seat_contact'), `${label} ${markers}`);
    assert.ok(landed, `${label} the driver landed and got up`);
    // the driver tumbled on along the road from where they were pulled, and the car has rolled on past them
    const local = toLocal(car, landed);
    assert.ok(local[2] < -1, `${label} the car rolled on past the driver (${local.map(v => v.toFixed(2))})`);
    if (ragdoll) assert.ok(log.knock.length === 1 && Math.hypot(log.knock[0][0], log.knock[0][2]) > car.speed * 0.9, `${label} ragdoll at car speed`);
    assert.ok(seatedWithVictim > 0, `${label} seated while the driver still tumbles`);
    assert.equal(heldWhileSeated, 0, `${label} the car is the attacker's to drive at once`);
    assert.equal(freeBeforeSeated, 0, `${label} the car waits for the jack`);
    assert.deepEqual(pool.counts, { taken: 1, released: 1 });
  }
});
