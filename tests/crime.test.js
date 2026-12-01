import assert from 'node:assert/strict';
import test from 'node:test';
import { CRIME_QUALITY, INCIDENT_EVENTS, allocateUnits, canTransition, createCrimeRng, createCrimeSystem, createDirector,
  createIncident, eventDetail, playerDemand, snapshot, transition } from '../src/systems/crime/index.js';
import { createFakeWorld, runUntil } from './helpers/crime-world.js';

const CORE_EVENTS = Object.values(INCIDENT_EVENTS);
const PAYLOAD = ['incidentId', 'type', 'suspectId', 'victimId', 'unitIds', 'position', 'outcome'];

function harness(options = {}, systemOptions = {}) {
  const world = createFakeWorld(options);
  const events = [];
  const system = createCrimeSystem({ world, seed: 5, rate: 0, emit: (name, detail) => events.push({ name, detail }), ...systemOptions });
  return { world, system, events };
}
const names = events => events.filter(({ name }) => CORE_EVENTS.includes(name)).map(({ name }) => name);

test('incident state machine only moves forward and stamps every step', () => {
  const incident = createIncident({ id: 'incident-1', type: 'carjack', seed: 1, now: 2, suspectId: 'a', position: { x: 1, z: 2 } });
  assert.equal(incident.state, 'planned');
  assert.equal(canTransition('planned', 'reported'), false);
  assert.throws(() => transition(incident, 'reported', 3), /Illegal incident transition/);
  transition(incident, 'committed', 3);
  transition(incident, 'reported', 4);
  transition(incident, 'dispatched', 5);
  transition(incident, 'pursuit', 6);
  incident.outcome = 'arrested';
  transition(incident, 'resolved', 9);
  assert.deepEqual(incident.times, { created: 2, committed: 3, reported: 4, dispatched: 5, pursuit: 6, resolved: 9 });
  assert.throws(() => transition(incident, 'pursuit', 10), /Illegal/);
  assert.throws(() => createIncident({ id: 'x', type: 'arson', now: 0, position: { x: 0, z: 0 } }), /Unknown incident type/);
  const detail = eventDetail(incident, 9);
  for (const key of PAYLOAD) assert.ok(key in detail, key);
  assert.deepEqual(detail.position, [1, 0, 2]);
  assert.equal(snapshot(incident).state, 'resolved');
});

test('any open incident can close early', () => {
  for (const from of ['planned', 'committed', 'reported', 'dispatched', 'pursuit']) assert.ok(canTransition(from, 'resolved'), from);
  assert.equal(canTransition('resolved', 'resolved'), false);
});

test('seeded rng repeats and forks independently', () => {
  const a = createCrimeRng(42), b = createCrimeRng(42);
  assert.deepEqual([a.next(), a.next(), a.next()], [b.next(), b.next(), b.next()]);
  assert.notEqual(createCrimeRng(42).fork('x').next(), createCrimeRng(42).fork('y').next());
});

test('director honours tier caps, the rate multiplier and the seed', () => {
  const caps = { HIGH: 2, MEDIUM: 1, LOW: 1, MINIMAL: 0 };
  for (const [tier, cap] of Object.entries(caps)) assert.equal(CRIME_QUALITY[tier].concurrent, cap);
  const run = (tier, open, rate = 1, seed = 9) => {
    const director = createDirector({ rng: createCrimeRng(seed), rate });
    const starts = [];
    for (let t = 0; t < 1200; t += 1) { const type = director.due(t, { quality: tier, open }); if (type) starts.push([t, type]); }
    return starts;
  };
  assert.equal(run('MINIMAL', 0).length, 0);
  assert.equal(run('MEDIUM', 1).length, 0, 'a full tier starts nothing');
  assert.equal(run('HIGH', 1).length > 0, true);
  assert.equal(run('HIGH', 2).length, 0);
  assert.equal(run('HIGH', 0, 0).length, 0, 'rate zero is off');
  assert.deepEqual(run('HIGH', 0, 1, 9), run('HIGH', 0, 1, 9));
  assert.ok(run('HIGH', 0, 4).length > run('HIGH', 0, 1).length * 2, 'a higher rate starts more');
  const director = createDirector({ rng: createCrimeRng(1), rate: 1 });
  assert.equal(director.due(0, { quality: 'HIGH', running: false }), null);
  assert.equal(director.nextAt, null, 'a paused game keeps no timer');
});

test('dispatch gives the player priority over incidents', () => {
  assert.equal(playerDemand(0, 5), 0);
  assert.equal(playerDemand(2, 5), 2);
  assert.equal(playerDemand(4, 5), 5);
  const incidents = [
    { id: 'a', severity: 1, createdAt: 1, held: 1, want: 1 },
    { id: 'b', severity: 2, createdAt: 2, held: 0, want: 2 },
  ];
  const free = allocateUnits({ capacity: 4, incidents });
  assert.equal(free.grants.get('b'), 2, 'the more severe incident is served first');
  assert.equal(free.grants.get('a'), 1);
  const wanted = allocateUnits({ capacity: 4, player: { demand: 3, held: 1 }, incidents });
  assert.equal(wanted.reserved, 3);
  assert.equal(wanted.grants.get('b'), 1, 'only what the player leaves');
  assert.equal(wanted.grants.get('a'), 0);
  assert.equal(wanted.revoke.get('a'), 1, 'a held unit goes back to the player');
  const full = allocateUnits({ capacity: 3, player: { demand: 5, held: 3 }, incidents });
  assert.deepEqual([...full.grants.values()], [0, 0]);
  const held = allocateUnits({ capacity: 5, player: { demand: 0, held: 4 }, incidents });
  assert.equal(held.grants.get('b') + held.grants.get('a'), 1, 'units the player already holds stay reserved');
});

test('a carjack runs committed → reported → dispatched → pursuit → arrested', () => {
  const { world, system, events } = harness();
  const { id } = system.trigger('carjack', { seed: 11 });
  assert.ok(id);
  assert.equal(system.incident(id).state, 'planned');
  runUntil(system, world, () => system.incident(id).state === 'resolved');
  const incident = system.incident(id);
  assert.equal(incident.state, 'resolved');
  assert.equal(incident.outcome, 'arrested');
  assert.deepEqual(names(events), CORE_EVENTS);
  for (const { name, detail } of events.filter(item => CORE_EVENTS.includes(item.name))) {
    for (const key of PAYLOAD) assert.ok(key in detail, `${name} lacks ${key}`);
    assert.equal(detail.incidentId, id);
    assert.equal(detail.type, 'carjack');
  }
  const resolved = events.at(-1).detail;
  assert.equal(resolved.outcome, 'arrested');
  assert.ok(resolved.unitIds.length >= 1);
  assert.ok(resolved.victimId, 'the pulled-out driver is the victim');
  assert.equal(incident.suspectVehicleId, incident.victimVehicleId);
  const t = incident.times;
  assert.ok(t.created <= t.committed && t.committed < t.reported && t.reported <= t.dispatched && t.dispatched <= t.pursuit && t.pursuit < t.resolved);
  assert.ok(world.log.some(([name, , open]) => name === 'door' && open === true), 'the door opens before the driver is pulled out');
  assert.ok(world.log.some(([name]) => name === 'eject') && world.log.some(([name]) => name === 'take'));
  assert.equal(world.state.ended.length, 1);
  assert.equal(world.state.ended[0].info.outcome, 'arrested');
  assert.equal(system.active, false);
});

test('a mugging scuffles, the suspect runs on foot and an officer catches them', () => {
  const { world, system, events } = harness();
  const { id } = system.trigger('mugging', { seed: 4 });
  runUntil(system, world, () => system.incident(id).state === 'resolved');
  const incident = system.incident(id);
  assert.equal(incident.outcome, 'arrested');
  assert.deepEqual(names(events), CORE_EVENTS);
  assert.equal(world.log.filter(([name]) => name === 'scuffle').length, 2);
  assert.ok(world.log.some(([name]) => name === 'officer'));
  assert.equal(incident.victimId, [...world.people.keys()].find(key => world.people.get(key).role === 'victim'));
});

test('a mugging victim can be witness and the call comes after the delay', () => {
  const { world, system, events } = harness({ witnessCount: 0 });
  const { id } = system.trigger('mugging', { seed: 4 });
  runUntil(system, world, () => system.incident(id).state === 'resolved' || system.incident(id).times.reported != null);
  const committed = events.find(item => item.name === 'crime:committed').detail.time;
  const reported = events.find(item => item.name === 'incident:reported');
  assert.equal(reported.detail.witnessId, incidentVictim(system, id));
  assert.ok(reported.detail.time - committed >= 2.05 - 1e-9);
  assert.ok(world.state.reported.some(([witness]) => witness === incidentVictim(system, id)), 'the witness is told to make the call');
});
const incidentVictim = (system, id) => system.incident(id).victimId;

test('slow police lose the suspect and the incident closes as escaped', () => {
  const { world, system, events } = harness({ policeSpeed: 3 });
  const { id } = system.trigger('carjack', { seed: 2 });
  runUntil(system, world, () => system.incident(id).state === 'resolved', { limit: 400 });
  assert.equal(system.incident(id).outcome, 'escaped');
  assert.equal(names(events).at(-1), 'incident:resolved');
});

test('a dead suspect closes the incident as suspect-killed', () => {
  const { world, system } = harness();
  const { id } = system.trigger('mugging', { seed: 8 });
  runUntil(system, world, () => system.incident(id).state === 'reported');
  const suspect = world.people.get(system.incident(id).suspectActorId);
  suspect.alive = false;
  runUntil(system, world, () => system.incident(id).state === 'resolved', { limit: 20 });
  assert.equal(system.incident(id).outcome, 'suspect-killed');

  const second = harness();
  const car = second.system.trigger('carjack', { seed: 8 });
  runUntil(second.system, second.world, () => second.system.incident(car.id).state === 'pursuit');
  second.world.cars.get(second.system.incident(car.id).suspectVehicleId).alive = false;
  runUntil(second.system, second.world, () => second.system.incident(car.id).state === 'resolved', { limit: 20 });
  assert.equal(second.system.incident(car.id).outcome, 'suspect-killed');
});

test('an incident nobody reports is abandoned, and a vanished suspect abandons it too', () => {
  const quiet = harness();
  quiet.world.validWitness = () => false;
  const { id } = quiet.system.trigger('mugging', { seed: 1 });
  runUntil(quiet.system, quiet.world, () => quiet.system.incident(id).state === 'resolved', { limit: 120 });
  assert.equal(quiet.system.incident(id).outcome, 'abandoned');
  assert.equal(quiet.system.incident(id).times.reported, null);
  assert.deepEqual(names(quiet.events), ['crime:committed', 'incident:resolved']);

  const gone = harness();
  const car = gone.system.trigger('carjack', { seed: 1 });
  runUntil(gone.system, gone.world, () => gone.system.incident(car.id).state === 'dispatched');
  gone.world.cars.delete(gone.system.incident(car.id).suspectVehicleId);
  runUntil(gone.system, gone.world, () => gone.system.incident(car.id).state === 'resolved', { limit: 20 });
  assert.equal(gone.system.incident(car.id).outcome, 'abandoned');
});

test('an incident whose suspect dies before the crime is cancelled and never committed', () => {
  const { world, system, events } = harness();
  const { id } = system.trigger('carjack', { seed: 3 });
  world.people.get(system.incident(id).suspectId).alive = false;
  system.tick(1);
  assert.equal(system.incident(id).phase, 'cancelled');
  assert.equal(names(events).length, 0);
  assert.ok(events.some(item => item.name === 'incident:cancelled'));
  assert.equal(system.active, false);
});

test('the player wanted state takes units back and incidents wait for the remainder', () => {
  const { world, system, events } = harness({ capacity: 4 });
  const { id } = system.trigger('carjack', { seed: 6 });
  runUntil(system, world, () => system.incident(id).unitIds.length >= 2);
  assert.equal(system.incident(id).unitIds.length, 2);
  world.state.playerDemand = 4;
  system.tick(world.now() + 0.2);
  assert.equal(world.log.filter(([name, , reason]) => name === 'release' && reason === 'player-priority').length, 2);
  assert.ok(events.some(item => item.name === 'incident:unit-released'));
  const before = system.incident(id).unitIds.length;
  runUntil(system, world, () => false, { limit: 8 });
  assert.equal(system.incident(id).unitIds.length, before, 'no new unit while the player needs the pool');
  world.state.playerDemand = 0;
  runUntil(system, world, () => system.incident(id).unitIds.length > before || system.incident(id).state === 'resolved', { limit: 20 });
  assert.ok(system.incident(id).unitIds.length > before || system.incident(id).state === 'resolved');
});

test('with no officer rig the unit alongside makes the arrest', () => {
  const { world, system } = harness({ officersAvailable: false });
  const { id } = system.trigger('carjack', { seed: 11 });
  runUntil(system, world, () => system.incident(id).state === 'resolved');
  assert.equal(system.incident(id).outcome, 'arrested');
  assert.equal(world.log.some(([name]) => name === 'officer'), false);
});

test('the same seed replays the same incident', () => {
  const run = type => {
    const { world, system, events } = harness({ seed: 7 });
    const { id } = system.trigger(type, { seed: 77 });
    runUntil(system, world, () => system.incident(id).state === 'resolved');
    return { incident: system.incident(id), events: events.map(({ name, detail }) => [name, detail.time, detail.outcome]) };
  };
  for (const type of ['carjack', 'mugging']) assert.deepEqual(run(type), run(type));
});

test('a bailing suspect can surrender-or-run: the foot chase still closes', () => {
  // Force the run-on-foot branch so the chase through a bail-out is covered.
  let found = null;
  for (let seed = 1; seed < 40 && !found; seed++) {
    const attempt = harness();
    const { id: attemptId } = attempt.system.trigger('carjack', { seed });
    runUntil(attempt.system, attempt.world, () => attempt.system.incident(attemptId).state === 'resolved');
    if (attempt.world.log.some(([name]) => name === 'bail')) found = { ...attempt, id: attemptId };
  }
  assert.ok(found, 'some seed sends the suspect running');
  assert.equal(found.system.incident(found.id).outcome, 'arrested');
});

test('tick is cheap while idle and honours the tier', () => {
  const { world, system } = harness({}, { rate: 1, quality: 'MINIMAL' });
  for (let t = 0; t < 600; t += 1) { world.advance(1); system.tick(world.now()); }
  assert.equal(system.stats().started, 0, 'MINIMAL never starts an incident');
  assert.equal(system.hz(), 1);
  system.setQuality('HIGH');
  for (let t = 0; t < 900; t += 1) { world.advance(1); system.tick(world.now()); }
  assert.ok(system.stats().started >= 1);
  assert.ok(system.stats().open <= 2);
  assert.throws(() => system.setQuality('ULTRA'), /Unknown crime quality/);
});

test('setRate changes the cadence and rejects bad values', () => {
  const { system } = harness();
  assert.equal(system.setRate(3), 3);
  assert.throws(() => system.setRate(-1), RangeError);
  assert.match(system.trigger('arson').error, /Unknown incident type/);
});
