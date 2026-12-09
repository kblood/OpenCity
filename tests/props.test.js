import assert from 'node:assert/strict';
import test from 'node:test';
import { createSmashables, STREET_KINDS } from '../src/vendor/extensions/smashables/index.js';
import { createPhysics } from '../src/vendor/extensions/host/physics-backends.js';
import { createStaticInstances } from '../src/vendor/extensions/static-instances/index.js';
import * as THREE from 'three';

const GROUPS = { solid: 1, hits: -1, debris: 32, debrisMask: 33 };
const STEP = 1 / 120;

async function world(backend, tier = 'HIGH') {
  const adapter = await createPhysics({ backend, fixedStep: STEP, allowSleep: true, friction: 0.65, restitution: 0 });
  adapter.addBody({ type: 'box', size: [200, 1, 200] }, 0, { position: [0, -0.5, 0] }, { group: 1, userData: { surface: 'asphalt' } });
  const events = [];
  const smash = createSmashables({ physics: adapter, emit: (name, detail) => events.push({ name, ...detail }), tier, groups: GROUPS });
  return { adapter, smash, events };
}
const car = (x, z, speed, extra = {}) => ({
  id: 'car', kind: 'vehicle', owner: 'player', position: [x, 0.5, z], velocity: [0, 0, speed], yaw: 0, half: [0.9, 2.2], height: 1.4,
  massKg: 1300, apply() { this.pushed = (this.pushed ?? 0) + 1; }, crumple(hit) { this.dents = (this.dents ?? []).concat(hit); }, ...extra,
});
function drive(smash, adapter, mover, seconds, steps = 0) {
  const dt = 1 / 60;
  for (let t = 0; t < seconds; t += dt) {
    mover.position[2] += mover.velocity[2] * dt;
    smash.update(dt, [mover]);
    for (let i = 0; i < 2; i++) adapter.stepFixed(STEP);
    steps++;
  }
  return steps;
}

for (const backend of ['jolt', 'cannon']) {
  test(`${backend}: a bin is idle until a car is near, then knocked loose, tumbles, sleeps and resets`, async t => {
    const { adapter, smash, events } = await world(backend);
    t.after(() => adapter.dispose());
    smash.add([{ id: 'bin-1', kind: 'bin', x: 0, y: 0, z: 10, yaw: 0, tile: 'a' }, { id: 'bin-far', kind: 'bin', x: 60, y: 0, z: 60, yaw: 0, tile: 'b' }]);
    assert.equal(smash.stats().armed, 0, 'no bodies before anyone is near');
    assert.equal(smash.active, false);
    const mover = car(0, 0, 9);
    drive(smash, adapter, mover, 1.0);
    const hit = events.find(e => e.name === 'prop:smash');
    assert.ok(hit, 'bin smashed');
    assert.equal(hit.id, 'bin-1');
    assert.equal(hit.mode, 'tumble');
    assert.equal(hit.owner, 'player');
    assert.ok(mover.pushed >= 1, 'car pays for the prop by losing speed');
    assert.equal(mover.dents, undefined, 'a bin does not dent a car');
    assert.equal(smash.get('bin-far').state, 'intact');
    assert.equal(smash.stats().armed <= 1, true);
    let moved = false;
    smash.eachLoose((prop, pose) => { moved = Math.hypot(pose.position[0], pose.position[2] - 10) > 0.1; });
    assert.ok(moved || smash.stats().loose === 1);
    // Move the car away; the bin settles and sleeps.
    drive(smash, adapter, car(40, -40, 0, { id: 'car' }), 12);
    assert.equal(smash.stats().awake, 0, 'settled');
    assert.equal(smash.active, false, 'no idle cost once settled');
    smash.resetTile('a');
    assert.equal(smash.get('bin-1').state, 'intact');
    assert.ok(events.some(e => e.name === 'prop:reset' && e.id === 'bin-1'));
    assert.equal(smash.stats().loose, 0);
  });

  test(`${backend}: a bollard never breaks and a lamp snaps and falls away from the car`, async t => {
    const { adapter, smash, events } = await world(backend);
    t.after(() => adapter.dispose());
    smash.add([{ id: 'lamp-1', kind: 'lamp', x: 0, y: 0, z: 12, yaw: 0, tile: 'a' }, { id: 'bollard-1', kind: 'bollard', x: 20, y: 0, z: 12, yaw: 0, tile: 'a' }]);
    const mover = car(0, 0, 14);
    drive(smash, adapter, mover, 0.9);
    const hit = events.find(e => e.name === 'prop:smash');
    assert.equal(hit.mode, 'snap');
    assert.equal(hit.major, true);
    assert.ok(mover.dents?.length >= 1, 'a lamp dents the car on the crumple path');
    assert.ok(mover.dents[0].deltaV > 1.2, 'above the crumple threshold');
    let top;
    smash.eachLoose((prop, pose) => { top = pose.position; });
    drive(smash, adapter, car(0, -50, 0), 3);
    smash.eachLoose((prop, pose) => { top = pose.position; });
    assert.ok(top[2] > 12 + 1, 'the pole fell forward, away from the car');
    assert.ok(top[1] < 1.5, 'and lies near the ground');
    const lamp = createSmashables({ physics: adapter, tier: 'MINIMAL', groups: GROUPS });
    lamp.add([{ id: 'l', kind: 'lamp', x: 0, y: 0, z: 90 }]);
    drive(lamp, adapter, car(0, 78, 12), 1);
    assert.equal(lamp.get('l').state, 'gone', 'MINIMAL has no debris: the pole just goes');
    assert.equal(lamp.stats().loose, 0);
    // Bollards are not smashables: they must never be armed.
    smash.add([{ id: 'bollard-2', kind: 'bollard', x: 30, y: 0, z: 12 }]);
    drive(smash, adapter, car(30, 0, 20), 1);
    assert.equal(smash.get('bollard-2').state, 'intact');
  });

  test(`${backend}: a hydrant pops, leaves a 20-30 s jet and a cap that flies`, async t => {
    const { adapter, smash, events } = await world(backend);
    t.after(() => adapter.dispose());
    smash.add([{ id: 'hydrant-1', kind: 'hydrant', x: 0, y: 0, z: 10 }]);
    drive(smash, adapter, car(0, 0, 11), 1.0);
    const hit = events.find(e => e.name === 'prop:smash');
    assert.equal(hit.mode, 'pop');
    assert.ok(hit.jetSeconds >= 20 && hit.jetSeconds <= 30);
    smash.resetAll();
    assert.equal(smash.get('hydrant-1').state, 'intact');
  });

  test(`${backend}: the dynamic count is capped by tier and a person walking into a bin knocks it`, async t => {
    const { adapter, smash, events } = await world(backend, 'LOW');
    t.after(() => adapter.dispose());
    const list = [];
    for (let i = 0; i < 20; i++) list.push({ id: `bin-${i}`, kind: 'bin', x: -20 + i * 2, y: 0, z: 5 });
    smash.add(list);
    const mover = car(-20, 0, 0, { velocity: [0, 0, 0] });
    for (let i = 0; i < 20; i++) {
      mover.position = [-20 + i * 2, 0.5, 0]; mover.velocity = [0, 0, 12];
      drive(smash, adapter, mover, 0.3);
      mover.position[2] = 0;
    }
    assert.ok(events.filter(e => e.name === 'prop:smash').length >= 12);
    assert.ok(smash.stats().loose <= 12, `LOW cap, got ${smash.stats().loose}`);
    const walker = { id: 'p', kind: 'person', owner: 'player', position: [0, 0.9, 4], velocity: [0, 0, 5.5], yaw: 0, half: [0.3, 0.3], height: 1.8, massKg: 75 };
    smash.add([{ id: 'walk-bin', kind: 'bin', x: 0, y: 0, z: 8 }]);
    drive(smash, adapter, walker, 1);
    assert.equal(smash.get('walk-bin').state === 'intact', false, 'a person at a run knocks a bin over');
  });
}

test('static instances: a hidden prop leaves its batch without changing the batch and comes back on reset', () => {
  const parent = new THREE.Group();
  const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial();
  const instances = [0, 1, 2].map(i => ({ id: `p${i}`, matrix: new THREE.Matrix4().makeTranslation(i * 10, 0, 0), level: i === 2 ? 1 : 0 }));
  const batch = createStaticInstances({ THREE, parent, geometry, material, instances, cellSize: Infinity, levelCount: 2 });
  assert.equal(parent.children.length, 1, 'one draw for all');
  const mesh = parent.children[0];
  batch.setLevel(1);
  assert.equal(mesh.count, 3);
  assert.ok(batch.hide('p1'));
  assert.equal(batch.hide('p1'), false, 'hiding twice is a no-op');
  assert.equal(batch.hiddenCount, 1);
  const m = new THREE.Matrix4();
  mesh.getMatrixAt(1, m);
  assert.equal(m.elements[0], 0, 'collapsed to a point');
  assert.equal(mesh.count, 3, 'count and bounds are untouched');
  batch.reset();
  mesh.getMatrixAt(1, m);
  assert.equal(m.elements[12], 10);
  assert.equal(batch.hiddenCount, 0);
  assert.equal(batch.hide('nope'), false);
});

test('every kind has a sensible mass and bollards never break', () => {
  assert.equal(STREET_KINDS.bollard.knock.vehicle, Infinity);
  assert.ok(STREET_KINDS.lamp.massKg > STREET_KINDS.bin.massKg);
});

test('a kerb-step contact with the player on foot is the player\'s hit, and an airborne player knocks nothing by sweep', async t => {
  const { footMover } = await import('../src/game/props/index.js');
  const adapter = await createPhysics({ backend: 'jolt', fixedStep: STEP, allowSleep: true, friction: 0.65, restitution: 0 });
  t.after(() => adapter.dispose());
  let contact = null;
  const physics = Object.create(adapter);
  physics.onContact = cb => { contact = cb; return adapter.onContact(cb); };
  const events = [];
  const smash = createSmashables({ physics, emit: (name, detail) => events.push({ name, ...detail }), tier: 'HIGH', groups: GROUPS });
  smash.add([{ id: 'bin-1', kind: 'bin', x: 0, y: 0.15, z: 0.6, yaw: 0, tile: 'a' }]);
  const person = { id: 'player', kind: 'person', owner: 'player', position: [0, 0, 0], velocity: [0, 0, 0], yaw: 0, half: [0.3, 0.3],
    height: 1.8, massKg: 75 };
  // Stepping up the kerb: upward speed, so the player reads as airborne for the step, running straight at the bin.
  const airborne = { position: [0, 0.1, 0], velocity: [0, 1.2, 5.5], yaw: 0, grounded: false };
  smash.update(1 / 60, [footMover(person, airborne)]);
  assert.equal(events.some(event => event.name === 'prop:smash'), false, 'the swept test leaves an airborne player alone');
  assert.deepEqual(person.velocity, [0, 0, 0]);
  // The player's body touches the bin: the contact names the player, and the player is in this frame's movers.
  contact({ a: { userData: { smashable: 'bin-1' } }, b: { userData: { player: true } }, speed: 4, point: [0, 0.5, 0.4] });
  smash.update(1 / 60, [footMover(person, airborne)]);
  const hit = events.find(event => event.name === 'prop:smash');
  assert.equal(hit?.id, 'bin-1');
  assert.equal(hit.owner, 'player');
  // Grounded again, the mover carries the walking speed for the swept test.
  footMover(person, { ...airborne, grounded: true });
  assert.deepEqual(person.velocity, [0, 0, 5.5]);
  // Settling after a teleport (airborne, at rest) lists nobody, so no props are armed round a player who then stands idle.
  assert.equal(footMover(person, { position: [0, 0.4, 0], velocity: [0, -2, 0], yaw: 0, grounded: false }), null);
  assert.equal(footMover(person, { position: [0, 0.1, 0], velocity: [0, 0, 0], yaw: 0, grounded: true }), person);
});

test('the props host lets the props armed round a mover go once nobody can hit anything', async t => {
  const { createProps } = await import('../src/game/props/index.js');
  const { generateCity } = await import('../src/game/city/generate.js');
  const city = generateCity({ seed: 1704, expanded: false });
  const adapter = await createPhysics({ backend: 'jolt', fixedStep: STEP, allowSleep: true, friction: 0.65, restitution: 0 });
  t.after(() => adapter.dispose());
  const bin = (await import('../src/game/props/layout.js')).streetProps(city).props.find(prop => prop.kind === 'bin');
  const pose = { position: [bin.x + 3, bin.y, bin.z], velocity: [1.5, 0, 0], yaw: 0, grounded: true };
  const player = { active: true, getPose: () => pose };
  const vehicles = { driving: false, target: { x: bin.x, z: bin.z }, propMovers: () => [] };
  const props = createProps({ parent: new THREE.Group(), city, adapter, vehicles, player, tier: 'HIGH' });
  t.after(() => props.dispose());
  for (let i = 0; i < 30; i++) props.update(1 / 60);
  assert.ok(props.stats().armed > 0, 'a walking player arms the props round them');
  // The player stops: nothing can hit anything, and within a couple of seconds no prop is left armed.
  player.active = false;
  for (let i = 0; i < 180; i++) props.update(1 / 60);
  assert.equal(props.stats().armed, 0);
  // Idle from then on, the host does no work (the kit's rules are not run).
  const calls = { count: 0 };
  const update = props.smash.update;
  props.smash.update = (...args) => { calls.count++; return update.apply(props.smash, args); };
  for (let i = 0; i < 60; i++) props.update(1 / 60);
  assert.equal(calls.count, 0);
});
