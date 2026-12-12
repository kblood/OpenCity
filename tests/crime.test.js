import assert from 'node:assert/strict';
import test from 'node:test';
import { CRIME_QUALITY, INCIDENT_EVENTS, RESPONSE, allocateUnits, canTransition, createCrimeRng, createCrimeSystem, createDirector,
  createIncident, eventDetail, playerDemand, scaleResponse, snapshot, transition } from '../src/systems/crime/index.js';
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
  assert.equal(quiet.events.find(event => event.name === 'incident:resolved').detail.reason, 'unreported');

  const gone = harness();
  const car = gone.system.trigger('carjack', { seed: 1 });
  runUntil(gone.system, gone.world, () => gone.system.incident(car.id).state === 'dispatched');
  gone.world.cars.delete(gone.system.incident(car.id).suspectVehicleId);
  runUntil(gone.system, gone.world, () => gone.system.incident(car.id).state === 'resolved', { limit: 20 });
  assert.equal(gone.system.incident(car.id).outcome, 'abandoned');
  const resolved = gone.events.find(event => event.name === 'incident:resolved').detail;
  assert.equal(resolved.reason, 'suspect-gone');
  assert.ok(gone.events.some(event => event.name === 'incident:dispatched'), 'a dispatched incident whose suspect vanished');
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

const extras = (events, name) => events.filter(item => item.name === name).map(item => item.detail);
const firstState = (system, id, state) => system.incident(id).state === state;

test('a parked carjack breaks in, is reported by the alarm, then drives off and is pursued', () => {
  const { world, system, events } = harness({ parked: true, witnessCount: 0 });
  const { id } = system.trigger('carjack', { seed: 11 });
  runUntil(system, world, () => system.incident(id).state === 'resolved');
  const incident = system.incident(id);
  assert.equal(incident.variant, 'parked');
  assert.equal(incident.victimId, null, 'nobody was pulled out of the car');
  assert.equal(incident.suspectVehicleId, incident.victimVehicleId);
  assert.deepEqual(names(events), CORE_EVENTS);
  const order = world.log.map(([name]) => name);
  assert.ok(order.indexOf('breakin') >= 0 && order.indexOf('breakin') < order.indexOf('take'), 'the glass breaks before the seat is taken');
  assert.equal(order.includes('eject'), false, 'a parked car has no driver to eject');
  assert.ok(world.log.some(([name, , open]) => name === 'door' && open === true));
  assert.match(extras(events, 'incident:reported')[0].witnessId, /^alarm-/);
  assert.equal(extras(events, 'crime:committed')[0].variant, 'parked');
  assert.notEqual(incident.outcome, 'abandoned');
  assert.equal(system.active, false);
});

test('a parked carjack can also be reported by a bystander and replays the same from the same seed', () => {
  const run = () => {
    const { world, system, events } = harness({ parked: true, seed: 9 });
    const { id } = system.trigger('carjack', { seed: 3 });
    runUntil(system, world, () => system.incident(id).state === 'resolved');
    return events.map(({ name, detail }) => [name, detail.time, detail.outcome]);
  };
  const first = run();
  assert.deepEqual(first, run());
  assert.equal(first.some(([name]) => name === 'incident:reported'), true);
});

test('police are routed to where the suspect car is going, not where it was', () => {
  const sample = options => {
    const { world, system } = harness(options);
    const targets = [];
    const original = world.retargetUnit;
    world.retargetUnit = (unit, target, info) => {
      const car = [...world.cars.values()][0];
      if (car.criminal && !car.halted) targets.push(Math.hypot(target.x - car.position.x, target.z - car.position.z));
      original(unit, target, info);
    };
    const { id } = system.trigger('carjack', { seed: 11 });
    runUntil(system, world, () => system.incident(id).state === 'resolved');
    return Math.max(...targets);
  };
  assert.ok(sample({ predictive: true }) > 10, 'units aim well ahead of the moving suspect');
  assert.ok(sample({ predictive: false }) < 2, 'without a prediction they aim at the suspect');
});

test('two units box the suspect car and a lone unit performs a PIT; both end in an arrest', () => {
  const boxed = harness({ capacity: 4 }, { config: { pitRange: 0 } });
  const first = boxed.system.trigger('carjack', { seed: 11 });
  runUntil(boxed.system, boxed.world, () => boxed.system.incident(first.id).state === 'resolved');
  assert.equal(boxed.system.incident(first.id).outcome, 'arrested');
  assert.equal(extras(boxed.events, 'incident:suspect-stopped')[0].method, 'box');

  const lone = harness({ capacity: 1 });
  const second = lone.system.trigger('carjack', { seed: 11 });
  runUntil(lone.system, lone.world, () => lone.system.incident(second.id).state === 'resolved');
  assert.equal(lone.system.incident(second.id).unitIds.length, 1);
  assert.equal(lone.system.incident(second.id).outcome, 'arrested');
  assert.equal(extras(lone.events, 'incident:suspect-stopped')[0].method, 'pit');
});

test('a suspect only escapes after a sustained loss of sight, never early', () => {
  const { world, system, events } = harness({ policeSpeed: 3 });
  const { id } = system.trigger('carjack', { seed: 2 });
  runUntil(system, world, () => system.incident(id).state === 'resolved', { limit: 400 });
  const incident = system.incident(id);
  assert.equal(incident.outcome, 'escaped');
  assert.equal(names(events).includes('incident:pursuit'), false, 'the police never got the car in range');
  const held = incident.times.resolved - incident.times.reported;
  // Dispatch tracks the suspect for 40 s; far from the player, 12 s of lost sight after that is enough.
  assert.ok(held >= 40 + 12 - 1.5, `escaped after only ${held.toFixed(1)} s`);
});

test('a real city stretches the response sight and escape distances; legacy keeps its numbers', () => {
  const scaled = scaleResponse({ ...RESPONSE, range: 175 }, 2.2);
  assert.equal(scaled.sightRange, RESPONSE.sightRange * 2.2);
  assert.equal(scaled.range, 175 * 2.2);
  for (const key of ['engageRange', 'boxRange', 'pitRange', 'deployRange', 'arrestRange', 'trackWindow', 'escapeAfter']) assert.equal(scaled[key], RESPONSE[key], key);
  assert.equal(scaleResponse(RESPONSE, 1), RESPONSE);
  assert.throws(() => scaleResponse(RESPONSE, 0), RangeError);
  // Units that trail the suspect beyond the legacy 55 m sight range: legacy loses it when dispatch's 40 s track window closes;
  // with the real city's scale the same units still see it from up to 121 m, so the contact lasts longer.
  const held = rangeScale => {
    const { world, system } = harness({ policeSpeed: 10 }, { rangeScale });
    world.sees = () => true;
    const { id } = system.trigger('carjack', { seed: 2 });
    runUntil(system, world, () => system.incident(id).state === 'resolved', { limit: 400 });
    const incident = system.incident(id);
    return incident.times.resolved - incident.times.reported;
  };
  const legacy = held(1), real = held(2.2);
  assert.ok(legacy < 40 + 12 + 1, `legacy held ${legacy.toFixed(1)} s`);
  assert.ok(real > legacy + 15, `real held ${real.toFixed(1)} s against legacy ${legacy.toFixed(1)} s`);
});

test('a disabled suspect car turns into a foot chase instead of being abandoned', () => {
  const { world, system, events } = harness();
  const { id } = system.trigger('carjack', { seed: 11 });
  runUntil(system, world, () => firstState(system, id, 'pursuit'));
  const vehicle = world.cars.get(system.incident(id).suspectVehicleId);
  vehicle.disabled = true;
  runUntil(system, world, () => system.incident(id).state === 'resolved');
  const incident = system.incident(id);
  assert.equal(incident.outcome, 'arrested');
  assert.ok(world.log.some(([name]) => name === 'bail-disabled'));
  assert.notEqual(incident.suspectActorId, incident.suspectId, 'a new actor runs');
  assert.equal(incident.phase, 'foot');
  const chase = extras(events, 'incident:foot-chase');
  assert.equal(chase.length, 1);
  assert.equal(chase[0].reason, 'disabled');
  assert.deepEqual(names(events), CORE_EVENTS);
  assert.ok(world.log.some(([name]) => name === 'officer'), 'officers follow on foot');
});

test('a car disabled before anybody reports it still ends as a foot chase', () => {
  const { world, system, events } = harness();
  const { id } = system.trigger('carjack', { seed: 11 });
  runUntil(system, world, () => system.incident(id).suspectVehicleId && system.incident(id).state === 'committed');
  world.cars.get(system.incident(id).suspectVehicleId).disabled = true;
  runUntil(system, world, () => system.incident(id).state === 'resolved');
  assert.ok(extras(events, 'incident:foot-chase').length >= 1);
  assert.notEqual(system.incident(id).outcome, 'abandoned');
});

test('a suspect who dies from any cause closes the incident as suspect-killed', () => {
  // On foot, before anyone has reported it.
  const early = harness({ witnessCount: 0 });
  early.world.validWitness = () => false;
  const mugging = early.system.trigger('mugging', { seed: 8 });
  runUntil(early.system, early.world, () => firstState(early.system, mugging.id, 'committed'));
  early.world.people.get(early.system.incident(mugging.id).suspectActorId).alive = false;
  runUntil(early.system, early.world, () => early.system.incident(mugging.id).state === 'resolved', { limit: 10 });
  assert.equal(early.system.incident(mugging.id).outcome, 'suspect-killed');

  // In the car, before the report.
  const driving = harness();
  const jack = driving.system.trigger('carjack', { seed: 11 });
  runUntil(driving.system, driving.world, () => driving.system.incident(jack.id).suspectVehicleId && firstState(driving.system, jack.id, 'committed'));
  driving.world.cars.get(driving.system.incident(jack.id).suspectVehicleId).alive = false;
  runUntil(driving.system, driving.world, () => driving.system.incident(jack.id).state === 'resolved', { limit: 10 });
  assert.equal(driving.system.incident(jack.id).outcome, 'suspect-killed');

  // During the foot chase after a bail-out.
  const chase = harness();
  const third = chase.system.trigger('carjack', { seed: 11 });
  runUntil(chase.system, chase.world, () => firstState(chase.system, third.id, 'pursuit'));
  chase.world.cars.get(chase.system.incident(third.id).suspectVehicleId).disabled = true;
  runUntil(chase.system, chase.world, () => chase.system.incident(third.id).phase === 'foot');
  chase.world.people.get(chase.system.incident(third.id).suspectActorId).alive = false;
  runUntil(chase.system, chase.world, () => chase.system.incident(third.id).state === 'resolved', { limit: 10 });
  assert.equal(chase.system.incident(third.id).outcome, 'suspect-killed');
});

test('the incident event schema stays stable for the watchdog', () => {
  const { world, system, events } = harness({ parked: true });
  const { id } = system.trigger('carjack', { seed: 5 });
  runUntil(system, world, () => system.incident(id).state === 'resolved');
  const keys = ['incidentId', 'type', 'state', 'time', 'suspectId', 'victimId', 'unitIds', 'position', 'outcome', 'suspectVehicleId', 'victimVehicleId'];
  for (const { name, detail } of events.filter(item => CORE_EVENTS.includes(item.name))) {
    for (const key of keys) assert.ok(key in detail, `${name} lacks ${key}`);
    assert.equal(detail.position.length, 3);
  }
  const resolved = events.at(-1).detail;
  assert.ok(resolved.time - extras(events, 'crime:committed')[0].time < 135);
});

const maneuvers = world => world.log.filter(([name]) => name === 'maneuver');

test('a physical stop replaces the state machine while it works: one unit PITs, two units box, and the stop follows its success', () => {
  const lone = harness({ capacity: 1, physical: 'succeed' });
  const first = lone.system.trigger('carjack', { seed: 11 });
  runUntil(lone.system, lone.world, () => lone.system.incident(first.id).state === 'resolved');
  assert.equal(lone.system.incident(first.id).outcome, 'arrested');
  assert.deepEqual(maneuvers(lone.world).map(([, kind, , units]) => [kind, units]), [['pit', 1]]);
  assert.equal(extras(lone.events, 'incident:suspect-stopped')[0].method, 'pit');
  const started = lone.world.log.findIndex(([name]) => name === 'maneuver'), halted = lone.world.log.findIndex(([name]) => name === 'halt');
  assert.ok(started >= 0 && halted > started, 'the car is halted after the maneuver was started');

  const pair = harness({ capacity: 4, physical: 'succeed' }, { config: { pitRange: 0 } });
  const second = pair.system.trigger('carjack', { seed: 11 });
  runUntil(pair.system, pair.world, () => pair.system.incident(second.id).state === 'resolved');
  assert.equal(pair.system.incident(second.id).outcome, 'arrested');
  assert.deepEqual(maneuvers(pair.world).map(([, kind, , units]) => [kind, units]), [['box', 2]]);
  assert.equal(extras(pair.events, 'incident:suspect-stopped')[0].method, 'box');
});

test('a physical attempt that stalls or fails hands the stop back to the state machine', () => {
  for (const mode of ['stall', 'fail']) {
    const { world, system, events } = harness({ capacity: 1, physical: mode });
    const { id } = system.trigger('carjack', { seed: 11 });
    runUntil(system, world, () => system.incident(id).state === 'resolved');
    assert.equal(system.incident(id).outcome, 'arrested', mode);
    assert.equal(maneuvers(world).length, 1, `${mode}: one attempt only`);
    assert.ok(world.log.some(([name]) => name === 'maneuver-end'), `${mode}: the attempt is ended`);
    assert.equal(extras(events, 'incident:suspect-stopped')[0].method, 'pit', mode);
    assert.ok(world.log.findIndex(([name]) => name === 'maneuver-end') < world.log.findIndex(([name]) => name === 'halt'),
      `${mode}: the state machine stops it after the attempt ended`);
  }
});

test('a heavy suspect (the box truck) is never PIT-ed by a lone unit; two units box it', () => {
  const lone = harness({ capacity: 1, physical: 'succeed', heavy: true });
  const first = lone.system.trigger('carjack', { seed: 11 });
  runUntil(lone.system, lone.world, () => lone.system.incident(first.id).state === 'resolved');
  assert.equal(maneuvers(lone.world).length, 0, 'no PIT attempted');
  assert.equal(extras(lone.events, 'incident:suspect-stopped').length, 0, 'the lone unit does not stop a truck while it drives');
  assert.notEqual(lone.system.incident(first.id).outcome, 'arrested');

  const pair = harness({ capacity: 4, physical: 'succeed', heavy: true });
  const second = pair.system.trigger('carjack', { seed: 11 });
  runUntil(pair.system, pair.world, () => pair.system.incident(second.id).state === 'resolved');
  assert.deepEqual(maneuvers(pair.world).map(([, kind]) => kind), ['box']);
  assert.equal(pair.system.incident(second.id).outcome, 'arrested');
});
