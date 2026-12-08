// B1 animated car transfers: anchors coverage per model, the anim-graph actions on every seat, the player controller
// (walk-up, entry, seated loop, exit) on a headless avatar, and the carjack state machine's animated mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { headsFromSidecar } from '../src/vendor/extensions/humanoid/index.js';
import { anchorSeat, createCarActor, createPuppetPool, ROLE_CLIPS, roleOf, vehicleAnchors } from '../src/game/vehicles/car-actions.js';
import { createCarEntry, toWorld } from '../src/game/vehicles/car-entry.js';
import { createCarjack } from '../src/systems/traffic/carjack.js';

const MODELS = ['aster_sedan', 'vireo_coupe', 'mote_hatch', 'halden_suv', 'tolvan_box'];
const sidecar = JSON.parse(readFileSync(new URL('../public/avatar-assets/base_body.joints.json', import.meta.url), 'utf8'));
const heads = headsFromSidecar(sidecar);
const seats = id => JSON.parse(readFileSync(new URL(`../src/vendor/vehicles/${id}.seats.json`, import.meta.url), 'utf8')).seats;

/** A character without a three.js humanoid: the anim-graph binding falls back to applyPose (canonical poses). */
function fakeCharacter() {
  const vec = () => ({ x: 0, y: 0, z: 0, set(x, y, z) { Object.assign(this, { x, y, z }); return this; } });
  const quat = () => ({ x: 0, y: 0, z: 0, w: 1, set(x, y, z, w) { Object.assign(this, { x, y, z, w }); return this; } });
  return {
    root: { position: vec(), quaternion: quat(), scale: { setScalar() {} } },
    restHeads: () => heads,
    poses: 0,
    applyPose() { this.poses++; },
  };
}

const IDENTITY = [0, 0, 0, 1];
const yawQuaternion = yaw => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];

test('every OpenCity seat has interaction anchors on its own door (Tolvan: cab only)', () => {
  for (const id of MODELS) {
    const anchors = vehicleAnchors(id);
    assert.ok(anchors, id);
    for (const seat of seats(id)) {
      const anchor = anchorSeat(id, seat.id);
      assert.ok(anchor, `${id} ${seat.id}`);
      assert.equal(anchor.data.door, seat.door, `${id} ${seat.id} door`);
      // right-hand drive: the driver's door is on -X and plays the authored (unmirrored) clips
      if (seat.id === 'driver') assert.equal(anchor.side, -1, `${id} driver side`);
    }
  }
  assert.equal(anchorSeat('tolvan_box', 'rear-left'), null);
});

test('enter, seated idle and exit play on every seat of every model and tier without NaN', () => {
  const actor = createCarActor(fakeCharacter(), { tier: 'HIGH' });
  for (const tier of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) {
    actor.setTier(tier);
    for (const id of MODELS) {
      for (const { id: seatId } of seats(id)) {
        const seat = anchorSeat(id, seatId);
        const clips = ROLE_CLIPS[roleOf(seat)];
        actor.setFrame([10, 0.1, -4], yawQuaternion(0.7));
        for (const name of [clips.enter, clips.idle, clips.exit]) {
          actor.play(name, seat, { blend: 0 });
          const duration = actor.runner.clip.duration;
          for (let t = 0; t < Math.min(duration, 6); t += 1 / 30) actor.update(1 / 30);
          const p = [0, 0, 0], q = [0, 0, 0, 1];
          actor.placement(p, q);
          assert.ok(p.every(Number.isFinite) && q.every(Number.isFinite), `${tier} ${id} ${seatId} ${name} root`);
          assert.ok(Array.from(actor.pose.q).every(Number.isFinite), `${tier} ${id} ${seatId} ${name} pose`);
        }
      }
    }
  }
});

test('the seated loop puts the hips on the seat anchor of each model', () => {
  const actor = createCarActor(fakeCharacter(), { tier: 'HIGH' });
  for (const id of MODELS) {
    const seat = anchorSeat(id, 'driver');
    const frame = { position: [3, 0.2, 5], quaternion: yawQuaternion(-1.1) };
    actor.setFrame(frame.position, frame.quaternion);
    actor.play('driveIdle', seat, { blend: 0 });
    for (let i = 0; i < 20; i++) actor.update(1 / 30);
    const p = [0, 0, 0], q = [0, 0, 0, 1];
    actor.placement(p, q);
    const seatWorld = toWorld(frame, seat.point('seat'));
    // the root sits under the pelvis; the pelvis is the seat point (within the rig's hip offset)
    assert.ok(Math.hypot(p[0] - seatWorld[0], p[2] - seatWorld[2]) < 0.35, `${id} root ${p} seat ${seatWorld}`);
  }
});

function fakePlayer(position = [0, 0, 0], facing = 0) {
  const character = fakeCharacter();
  const group = { position: { set() {} }, quaternion: { set() {} } };
  const inner = { position: { set() {} }, quaternion: { set() {} } };
  const player = {
    character, rider: null, facing,
    getPose: () => ({ position: [...position] }),
    setRider(r) { this.rider = r; },
    frame(dt = 1 / 60) { this.rider?.render(dt, group, inner); },
  };
  return player;
}

test('player controller: walk up, enter with the door following the clip, seated loop, exit hand-off', () => {
  const car = { position: [20, 0, 10], quaternion: yawQuaternion(Math.PI / 2), modelId: 'aster_sedan' };
  const doors = new Map();
  const seat = anchorSeat('aster_sedan', 'driver');
  const approach = toWorld(car, seat.point('approach'));
  const player = fakePlayer([approach[0] - 1.2, 0, approach[2] + 0.8], 0);
  const markers = [];
  let seated = 0;
  const entry = createCarEntry({
    player, carState: () => car, setDoor: (id, door, f) => doors.set(door, f), doorFraction: (id, door) => doors.get(door) ?? 0,
    onEvent: e => markers.push(e.name),
  });
  assert.ok(entry.enter({ id: 'car', modelId: 'aster_sedan', entrySeat: 'driver', onSeated: () => seated++ }));
  assert.equal(entry.phase, 'walk');
  let maxDoor = 0;
  for (let i = 0; i < 60 * 8 && !entry.seated; i++) { player.frame(); maxDoor = Math.max(maxDoor, doors.get('door_fl') ?? 0); }
  assert.ok(entry.seated, `seated, phase ${entry.phase}`);
  assert.equal(seated, 1);
  assert.ok(maxDoor > 0.4, `door opened ${maxDoor}`);
  assert.equal(doors.get('door_fl'), 0, 'door shut once seated');
  for (const name of ['door_handle_grab', 'door_open', 'seat_contact', 'door_close']) assert.ok(markers.includes(name), name);
  assert.ok(markers.indexOf('door_open') < markers.indexOf('seat_contact'));
  assert.equal(entry.transferring, false);

  let handed = null;
  assert.ok(entry.exit({ id: 'car', modelId: 'aster_sedan', seatId: 'driver', onDone: (at, yaw) => { handed = { at, yaw }; } }));
  assert.equal(entry.transferring, true);
  for (let i = 0; i < 60 * 6 && !handed; i++) player.frame();
  assert.ok(handed, 'exit handed back');
  assert.equal(player.rider, null, 'on-foot controller owns the avatar again');
  const exitPoint = toWorld(car, seat.point('exitPoint'));
  assert.ok(Math.hypot(handed.at[0] - exitPoint[0], handed.at[2] - exitPoint[2]) < 0.8, `exit ${handed.at} near ${exitPoint}`);
});

test('player controller: a passenger enters through the mirrored clip and rides with the hands on the thighs', () => {
  const car = { position: [0, 0, 0], quaternion: IDENTITY, modelId: 'halden_suv' };
  const seat = anchorSeat('halden_suv', 'front-passenger');
  assert.equal(seat.side, 1);
  const approach = toWorld(car, seat.point('approach'));
  const player = fakePlayer(approach, seat.data.approachYaw);
  const entry = createCarEntry({ player, carState: () => car, setDoor() {}, doorFraction: () => 0 });
  assert.ok(entry.enter({ id: 'car', modelId: 'halden_suv', entrySeat: 'front-passenger' }));
  assert.equal(entry.phase, 'enter', 'already at the door: no walk');
  assert.equal(entry.actor.clip.name, 'vehicle_enter_passenger:mirror', 'a +X door plays the mirrored bake');
  for (let i = 0; i < 60 * 6 && !entry.seated; i++) player.frame();
  assert.ok(entry.seated);
  assert.equal(entry.actor.clip.name, 'vehicle_ride_idle:mirror');
});

test('carjack animated mode waits for the clip markers and ejects once', () => {
  const calls = [];
  const carjack = createCarjack({
    unlock: () => calls.push('unlock'), opened: () => calls.push('opened'), eject: () => calls.push('eject'),
    takeSeat: () => { calls.push('seat'); return true; }, cancel: () => calls.push('cancel'),
  });
  assert.ok(carjack.begin({ id: 'c', door: 'door_fl', occupied: true, locked: true, speed: 1, animated: true }));
  for (let i = 0; i < 30; i++) carjack.tick(1 / 60, { speed: 1 });
  assert.equal(carjack.ready, false, 'still breaking in');
  for (let i = 0; i < 60; i++) carjack.tick(1 / 60, { speed: 1 });
  assert.equal(carjack.ready, false, 'car still rolling');
  for (let i = 0; i < 60 * 3; i++) carjack.tick(1 / 60, { speed: 0 });
  assert.ok(carjack.ready, 'stopped and unlocked: the pull may start');
  assert.deepEqual(calls, ['unlock'], 'animated: no timed door or eject');
  assert.ok(carjack.release());
  assert.equal(carjack.release(), false, 'one release');
  assert.ok(carjack.seat());
  assert.deepEqual(calls, ['unlock', 'eject', 'seat']);
  assert.equal(carjack.state, null);
});

test('carjack animated mode gives up after its longer limit', () => {
  const calls = [];
  const carjack = createCarjack({ cancel: () => calls.push('cancel') });
  carjack.begin({ id: 'c', door: 'door_fl', occupied: true, locked: false, speed: 0, animated: true });
  for (let i = 0; i < 60 * 6; i++) carjack.tick(1 / 60, { speed: 0 });
  assert.ok(carjack.state, 'a 6 s animated pull is still in time');
  for (let i = 0; i < 60 * 6; i++) carjack.tick(1 / 60, { speed: 0 });
  assert.equal(carjack.state, null);
  assert.deepEqual(calls, ['cancel']);
});

function fakePool() {
  let taken = 0, released = 0;
  const puppet = { actor: createCarActor(fakeCharacter(), { tier: 'MEDIUM' }), busy: false };
  puppet.release = () => { if (puppet.busy) { puppet.busy = false; released++; } };
  return {
    take() { if (puppet.busy) return null; puppet.busy = true; taken++; return puppet; },
    setTier() {},
    get counts() { return { taken, released }; },
    puppet,
  };
}

test('police extraction: an officer puppet walks up and drags the seated player out (driver and passenger)', () => {
  for (const [modelId, seatId] of [['aster_sedan', 'driver'], ['halden_suv', 'front-passenger'], ['tolvan_box', 'driver'], ['mote_hatch', 'rear-right']]) {
    const car = { position: [5, 0, -3], quaternion: yawQuaternion(0.4), modelId };
    const doors = new Map();
    const pool = fakePool();
    const player = fakePlayer([0, 0, 0], 0);
    const markers = [];
    const entry = createCarEntry({ player, carState: () => car, setDoor: (id, door, f) => doors.set(door, f),
      doorFraction: (id, door) => doors.get(door) ?? 0, onEvent: e => markers.push(e.name) });
    assert.ok(entry.seat({ id: 'car', modelId, seatId }));
    for (let i = 0; i < 10; i++) player.frame();
    const seat = anchorSeat(modelId, seatId);
    const exit = toWorld(car, seat.point('exitPoint'));
    let released = 0, done = null, maxDoor = 0;
    assert.ok(entry.extracted({ id: 'car', modelId, pool, from: { position: [exit[0] + 3, 0, exit[2] + 2], yaw: 0 },
      onRelease: () => released++, onDone: (at, yaw) => { done = { at, yaw }; } }), `${modelId} ${seatId}`);
    assert.equal(entry.kind, 'extract');
    assert.equal(entry.phase, 'extract-walk');
    for (let i = 0; i < 60 * 16 && !done; i++) { player.frame(); maxDoor = Math.max(maxDoor, doors.get(seat.data.door) ?? 0); }
    assert.ok(done, `${modelId} ${seatId} extraction finished (phase ${entry.phase})`);
    assert.equal(released, 1, 'one release');
    assert.ok(maxDoor > 0.4, `${modelId} ${seatId} the officer opened ${seat.data.door}: ${maxDoor}`);
    assert.ok(markers.includes('grab') && markers.includes('release'), markers.join());
    assert.equal(player.rider, null);
    assert.ok(done.at.every(Number.isFinite));
    // the player lands outside the car, near the door
    assert.ok(Math.hypot(done.at[0] - exit[0], done.at[2] - exit[2]) < 2.5, `${modelId} landed ${done.at} near ${exit}`);
    assert.ok(entry.attacker, 'the officer stays at the car until the arrest ends');
    entry.cancel();
    assert.deepEqual(pool.counts, { taken: 1, released: 1 });
  }
});

test('player carjack: the pull waits for ready(), the puppet occupant lands outside and the player ends seated', () => {
  const car = { position: [0, 0, 0], quaternion: IDENTITY, modelId: 'vireo_coupe' };
  const doors = new Map();
  const pool = fakePool();
  const seat = anchorSeat('vireo_coupe', 'driver');
  const approach = toWorld(car, seat.point('approach'));
  const player = fakePlayer([approach[0] - 2, 0, approach[2] + 1], 0);
  let ready = false, released = 0, pulled = 0, landed = null, seated = 0;
  const entry = createCarEntry({ player, puppets: pool, carState: () => car, setDoor: (id, door, f) => doors.set(door, f),
    doorFraction: (id, door) => doors.get(door) ?? 0 });
  assert.ok(entry.jack({ id: 'car', modelId: 'vireo_coupe', entrySeat: 'driver', occupant: { look: 0 }, ready: () => ready,
    onRelease: () => released++, onPulled: () => pulled++, onSeated: () => seated++, onVictimDone: at => { landed = at; } }));
  for (let i = 0; i < 60 * 4; i++) { entry.tick(); player.frame(); }
  assert.equal(entry.phase, 'jack-walk', 'waits at the door until the car is ready');
  ready = true;
  for (let i = 0; i < 60 * 14 && !(entry.seated && landed); i++) { entry.tick(); player.frame(); }
  assert.equal(released, 1);
  assert.equal(pulled, 1);
  assert.ok(landed, 'the occupant puppet landed');
  const exit = toWorld(car, seat.point('exitPoint'));
  assert.ok(Math.hypot(landed[0] - exit[0], landed[2] - exit[2]) < 3, `landed ${landed} near ${exit}`);
  assert.ok(entry.seated, `seated (phase ${entry.phase})`);
  assert.deepEqual(pool.counts, { taken: 1, released: 1 });
});

test('bail: the player swings out of a moving car, slides with its momentum and stops at a wall', () => {
  const car = { position: [0, 0, 0], quaternion: IDENTITY, modelId: 'aster_sedan' };
  const player = fakePlayer();
  const entry = createCarEntry({ player, carState: () => car, setDoor() {}, doorFraction: () => 0 });
  assert.ok(entry.seat({ id: 'car', modelId: 'aster_sedan', seatId: 'driver' }));
  player.frame();
  let done = null, door = null;
  assert.ok(entry.bail({ id: 'car', modelId: 'aster_sedan', seatId: 'driver', velocity: [0, 0, 9],
    slide: (a, b) => (b[2] > 12 ? 0 : 1), onDone: (at, yaw) => { done = { at, yaw }; } }));
  for (let i = 0; i < 60 * 8 && !done; i++) {
    car.position[2] += 9 / 60; // the car rolls on
    player.frame();
    door ??= entry.bailDoor('car');
  }
  assert.ok(door && door.fraction > 0, 'the door swings open on the way out');
  assert.ok(done, 'got up');
  assert.ok(done.at[2] > 1 && done.at[2] < 13.5, `slid with the car's momentum and stopped at the wall: ${done.at}`);
  assert.equal(player.rider, null);
});

function fakePool2() {
  const puppets = [0, 1].map(() => {
    const p = { actor: createCarActor(fakeCharacter(), { tier: 'LOW' }), busy: false };
    p.release = () => { p.busy = false; };
    return p;
  });
  return {
    get ready() { return puppets.filter(p => !p.busy).length; },
    take() { const p = puppets.find(q => !q.busy); if (p) p.busy = true; return p ?? null; },
    puppets,
  };
}

test('NPC carjack scene: the thief puppet pulls the driver puppet out, lands it, then sits; gameplay hears both markers', async () => {
  const { createNpcCarjack } = await import('../src/game/vehicles/car-scenes.js');
  for (const modelId of ['aster_sedan', 'tolvan_box', 'halden_suv']) {
    const car = { position: [-4, 0, 7], quaternion: yawQuaternion(2.2) };
    const seat = anchorSeat(modelId, 'driver');
    const exit = toWorld(car, seat.point('exitPoint'));
    const pool = fakePool2();
    const doors = new Map();
    let ready = false, landed = null, seated = 0;
    const scene = createNpcCarjack({ pool, modelId, carState: () => car, from: { position: [exit[0] + 1.5, 0, exit[2] - 1], yaw: 0 },
      ready: () => ready, setDoor: (door, f) => doors.set(door, f), doorFraction: door => doors.get(door) ?? 0,
      onVictimLanded: at => { landed = at; }, onSeated: () => seated++ });
    assert.ok(scene, modelId);
    assert.equal(pool.ready, 0, 'both puppets in use');
    for (let i = 0; i < 120; i++) assert.ok(scene.update(1 / 60));
    assert.equal(scene.phase, 'wait', 'waits for the stopped car');
    ready = true;
    let maxDoor = 0;
    let frames = 0;
    for (; frames < 60 * 14 && scene.update(1 / 60); frames++) maxDoor = Math.max(maxDoor, doors.get(seat.data.door) ?? 0);
    assert.ok(landed, `${modelId} driver landed`);
    assert.ok(Math.hypot(landed[0] - exit[0], landed[2] - exit[2]) < 3, `${modelId} landed ${landed} near ${exit}`);
    assert.equal(seated, 1, `${modelId} thief seated`);
    assert.ok(maxDoor > 0.4, `${modelId} door ${maxDoor}`);
    assert.equal(doors.get(seat.data.door), 0, 'door shut behind the thief');
    assert.equal(pool.ready, 2, 'puppets back in the pool');
    assert.ok(scene.finished);
  }
});

test('NPC carjack behaviour: an animated pull ejects at the landing point and seats on the markers', async () => {
  const { carjackBehavior } = await import('../src/systems/crime/behaviors.js');
  const person = { position: { x: 1, z: 0 }, alive: true, stuck: 0 };
  const car = { position: { x: 0, z: 0 }, speed: 0, alive: true };
  const calls = [];
  let hooks = null;
  const world = {
    person: () => person, car: () => car, holdCar() {}, walkTo() {}, breakIn() {}, openDoor: (id, open) => calls.push(`door:${open}`),
    ejectDriver: (id, from, landing) => { calls.push(`eject:${landing}`); return { id: 'victim' }; },
    animateCarjack: (id, personId, h) => { hooks = h; calls.push('animate'); return true; },
    endCarjackScene: () => calls.push('end'),
  };
  const incident = { phase: 'approach', state: 'planned', suspectId: 's' };
  const data = { carId: 'c', door: { x: 1, z: 0 }, doorName: 'door_fl', parked: false, pace: 1.1 };
  let handoff = null, committed = null;
  const ctx = { incident, data, world, now: 0, dt: 1 / 30, commit: e => { committed = e; }, handoff: m => { handoff = m; }, cancel: r => calls.push(`cancel:${r}`) };
  carjackBehavior.step(ctx);
  assert.equal(incident.phase, 'jack');
  assert.ok(hooks);
  for (let i = 0; i < 30; i++) { ctx.now += ctx.dt; carjackBehavior.step(ctx); }
  assert.equal(hooks.ready(), true, 'stopped car: the pull may start');
  assert.deepEqual(calls, ['animate'], 'no timed door or eject');
  hooks.landed([2, 0, 1]);
  assert.deepEqual(calls, ['animate', 'eject:2,0,1']);
  assert.equal(committed.victimId, 'victim');
  hooks.seated();
  world.takeCar = () => ({ vehicleId: 'c' });
  carjackBehavior.step(ctx);
  assert.equal(handoff, 'vehicle');
});

test('rear occupants: fixtures override, ambient cars derive one only on four-door models with a front passenger', async () => {
  const { trafficRear } = await import('../src/game/vehicles/catalog.js');
  assert.equal(trafficRear({ id: 'traffic-1', role: 'civilian', passenger: true, rear: 'rear-left', modelId: 'aster_sedan' }), 'rear-left');
  assert.equal(trafficRear({ id: 'traffic-1', role: 'civilian', passenger: true, rear: null, modelId: 'aster_sedan' }), null);
  const counts = {};
  for (const modelId of MODELS) {
    let rear = 0;
    for (let serial = 1; serial <= 400; serial++) {
      const seat = trafficRear({ id: `traffic-${serial}`, role: 'civilian', passenger: true, modelId });
      if (seat) { rear++; assert.equal(seat, 'rear-left', 'behind the driver, on its own door'); }
      assert.equal(trafficRear({ id: `traffic-${serial}`, role: 'civilian', passenger: false, modelId }), null);
      assert.equal(trafficRear({ id: `traffic-${serial}`, role: 'police', passenger: true, modelId }), null);
    }
    counts[modelId] = rear;
  }
  for (const id of ['vireo_coupe', 'mote_hatch', 'tolvan_box']) assert.equal(counts[id], 0, id);
  for (const id of ['aster_sedan', 'halden_suv']) assert.ok(counts[id] > 100 && counts[id] < 220, `${id} ${counts[id]}`);
});

test('player carjack of a rear occupant: the pull lands the passenger and the attacker stays on foot', () => {
  const car = { position: [3, 0, -2], quaternion: yawQuaternion(0.9), modelId: 'halden_suv' };
  const doors = new Map();
  const pool = fakePool();
  const seat = anchorSeat('halden_suv', 'rear-left');
  const approach = toWorld(car, seat.point('approach'));
  const player = fakePlayer([approach[0] - 1, 0, approach[2] - 1], 0);
  let released = 0, pulled = 0, landed = null, done = null;
  const entry = createCarEntry({ player, puppets: pool, carState: () => car, setDoor: (id, door, f) => doors.set(door, f),
    doorFraction: (id, door) => doors.get(door) ?? 0 });
  assert.ok(entry.jack({ id: 'car', modelId: 'halden_suv', entrySeat: 'rear-left', claimSeat: 'rear-left', chain: false,
    occupant: { look: 1 }, onRelease: () => released++, onPulled: () => pulled++, onVictimDone: at => { landed = at; },
    onDone: (at, yaw) => { done = { at, yaw }; } }));
  let maxDoor = 0;
  for (let i = 0; i < 60 * 14 && !(done && landed); i++) {
    entry.tick(); player.frame();
    maxDoor = Math.max(maxDoor, doors.get('door_rl') ?? 0);
  }
  assert.equal(released, 1);
  assert.equal(pulled, 1);
  assert.ok(landed, 'the rear passenger landed');
  assert.ok(done && done.at.every(Number.isFinite), 'the attacker handed back on foot');
  assert.ok(maxDoor > 0.4, `rear door opened ${maxDoor}`);
  assert.equal(entry.action, null);
  assert.equal(player.rider, null);
  const exit = toWorld(car, seat.point('exitPoint'));
  assert.ok(Math.hypot(done.at[0] - exit[0], done.at[2] - exit[2]) < 2.5, `attacker at ${done.at} near the rear door ${exit}`);
});

test('occupant exits: the others climb out through their own doors and land beside the car on every model', async () => {
  const { createOccupantExit } = await import('../src/game/vehicles/car-scenes.js');
  for (const modelId of MODELS) {
    for (const { id: seatId } of seats(modelId)) {
      const seat = anchorSeat(modelId, seatId);
      if (seatId !== 'driver' && seat.data.door === anchorSeat(modelId, 'driver').data.door) continue; // fold seats share a door
      const car = { position: [-6, 0.05, 2], quaternion: yawQuaternion(-0.5) };
      const pool = fakePool2();
      const doors = new Map();
      let landed = null;
      const scene = createOccupantExit({ pool, modelId, seatId, carState: () => car, delay: 0.3,
        setDoor: (door, f) => doors.set(door, f), doorFraction: door => doors.get(door) ?? 0, onLanded: at => { landed = at; } });
      assert.ok(scene, `${modelId} ${seatId}`);
      assert.equal(pool.ready, 1);
      let maxDoor = 0;
      for (let i = 0; i < 60 * 10 && scene.update(1 / 60); i++) maxDoor = Math.max(maxDoor, doors.get(seat.data.door) ?? 0);
      assert.ok(landed, `${modelId} ${seatId} landed`);
      const exit = toWorld(car, seat.point('exitPoint'));
      assert.ok(Math.hypot(landed[0] - exit[0], landed[2] - exit[2]) < 2.5, `${modelId} ${seatId} landed ${landed} near ${exit}`);
      assert.ok(maxDoor > 0.3, `${modelId} ${seatId} door ${maxDoor}`);
      assert.equal(doors.get(seat.data.door), 0);
      assert.equal(pool.ready, 2, 'puppet back in the pool');
    }
  }
});

test('puppet pool: a puppet joins the pool only once prepared (shaders and textures), and a failed prepare still yields it', async () => {
  const character = () => { const c = fakeCharacter(); Object.assign(c.root, { visible: true, traverse() {}, removeFromParent() {} }); c.dispose = () => {}; return c; };
  const prepared = [];
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const scene = { add() {} };
  const pool = createPuppetPool({ scene, looks: [0, 1], size: 2, createCharacter: async () => character(),
    prepare: async root => { prepared.push(root); if (prepared.length === 2) throw new Error('lost context'); await gate; } });
  const loading = pool.preload();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(prepared.length, 2, 'both puppets are being prepared');
  assert.ok(prepared.every(root => root.visible === false), 'prepared while hidden');
  assert.equal(pool.ready, 1, 'the one whose prepare failed is usable; the other waits for its prepare');
  finish();
  await loading;
  assert.equal(pool.ready, 2);
  assert.ok(pool.take(0));
});
