import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCity } from '../src/game/city/generate.js';
import { createCrimeWorld } from '../src/game/city/crime-world.js';
import { vehicleModel } from '../src/game/vehicles/catalog.js';
import { PARKED_REFILL, PARKED_SLOT_POOL, REFILL_CLEARANCE, freshParked, parkedCars, placeParked } from '../src/game/vehicles/parking.js';

const city = generateCity();

test('fresh kerb cars are deterministic, use a known model and keep the original placement rule', () => {
  const slots = parkedCars(city);
  assert.equal(slots.length, 10);
  // The refill pool extends the starting spots without moving them.
  assert.deepEqual(parkedCars(city, PARKED_SLOT_POOL).slice(0, 10), slots);
  assert.equal(parkedCars(city, PARKED_SLOT_POOL).length, PARKED_SLOT_POOL);
  assert.deepEqual(slots.map(slot => slot.slot), [...slots.keys()]);
  const make = seed => {
    let state = seed;
    return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  };
  for (const slot of slots) {
    const car = freshParked(make(slot.slot + 1));
    assert.deepEqual(car, freshParked(make(slot.slot + 1)));
    assert.match(car.paint, /^#[0-9a-f]{6}$/i);
    assert.ok(vehicleModel(car.modelId));
    // The shift only slides the car along the kerb to fit its length, so it stays on the slot.
    const { position } = placeParked(slot, car.modelId);
    assert.ok(Math.hypot(position[0] - slot.anchor[0], position[2] - slot.anchor[2]) < REFILL_CLEARANCE / 2);
    assert.deepEqual(placeParked(slot, slot.modelId).position, slot.position, 'the original cars use the same placement');
  }
});

test('refill tiers cap the maintained population and MINIMAL never refills', () => {
  assert.equal(PARKED_REFILL.MINIMAL.max, 0);
  assert.ok(PARKED_REFILL.LOW.max < PARKED_REFILL.MEDIUM.max);
  for (const tier of ['HIGH', 'MEDIUM', 'LOW']) assert.ok(PARKED_REFILL[tier].delay > 0 && PARKED_REFILL[tier].max <= 9);
});

// A world with only the refill's dependencies: the kerb slots, a viewer, the camera view and the tier.
function refillWorld({ quality = 'MEDIUM', targets = 9, slots, seen = () => false, viewer = { x: 0, z: 0 } } = {}) {
  const handlers = new Map(), emitted = [];
  const state = { time: 0, targets, added: [], occupied: new Set(), failAdd: false };
  const vehicles = {
    parkedTargets: () => [], // All existing kerb cars can be in streamed-out tiles.
    parkedPopulation: () => Array.from({ length: state.targets }, (_, i) => `aster-${i + 2}`),
    parkedSlots: () => slots.map(({ slot, position }) => ({ slot, position, occupied: state.occupied.has(slot) })),
    addParked(slot, spec) {
      if (state.failAdd || state.occupied.has(slot)) return null;
      state.occupied.add(slot);
      state.targets++;
      state.added.push({ slot, ...spec });
      return `aster-${10 + state.added.length}`;
    },
  };
  const world = createCrimeWorld({
    city, traffic: { cars: [] }, pedestrians: { crime: {} }, vehicles,
    host: { on: (name, handler) => { handlers.set(name, handler); return () => {}; }, emit: (name, detail) => emitted.push({ name, detail }) },
    visibleAt: point => seen(point), lineOfSight: () => true, witnesses: () => [], officerReports: () => [],
    time: () => state.time, observer: () => viewer, quality: () => quality, pool: () => ({}), release: () => false,
  });
  const tick = seconds => { state.time += seconds; world.tick(state.time); };
  return { world, state, emitted, tick, load: () => handlers.get('city:quick-load')({}) };
}

const slotsAt = positions => positions.map(([x, z], slot) => ({ slot, position: { x, z }, anchor: [x, 0, z], yaw: 0 }));

test('a refill parks a fresh car at a free slot the player cannot see, then stops at the tier cap', () => {
  const slots = [...slotsAt([[100, 0], [-100, 0], [0, 100], [10, 10]]),
    { slot: PARKED_SLOT_POOL, position: { x: 250, z: 250 } }];
  const seen = ({ x }) => x === 100; // the first slot is in view, the last is too close to the viewer
  const { state, emitted, tick, load } = refillWorld({ slots, seen, targets: 7 });
  tick(60);
  assert.equal(state.added.length, 0, 'nothing happens until something asks for a refill');
  load();
  tick(1);
  assert.equal(state.added.length, 0, 'the first check waits for the settle delay');
  tick(2.5);
  assert.deepEqual(state.added.map(car => car.slot), [state.added[0].slot]);
  assert.ok([1, 2].includes(state.added[0].slot), 'only the unseen, distant, free slots qualify');
  assert.equal(emitted.at(-1).name, 'city:parked-refilled');
  assert.equal(emitted.at(-1).detail.parked, 8);
  tick(30);
  assert.equal(state.added.length, 1, 'refills are spaced by the tier delay');
  tick(100);
  assert.equal(state.added.length, 2);
  assert.equal(state.targets, 9);
  assert.deepEqual(new Set(state.added.map(car => car.slot)), new Set([1, 2]));
  tick(600);
  assert.equal(state.added.length, 2, 'at the cap nothing more is parked');
});

test('a slot far past the street-parking hold radius counts as unseen even inside the view cone', () => {
  const slots = slotsAt([[100, 0], [600, 0]]);
  const { state, tick, load } = refillWorld({ slots, seen: () => true, targets: 8 });
  load();
  tick(5);
  assert.deepEqual(state.added.map(car => car.slot), [1], 'the slot 600 m away is refilled; the one 100 m away in view is not');
});

test('refill retries while every free slot is seen, occupied or the add fails, and never at MINIMAL', () => {
  const slots = slotsAt([[100, 0], [-100, 0]]);
  let visible = true;
  const { state, tick, load } = refillWorld({ slots, seen: () => visible, targets: 8 });
  load();
  tick(5);
  tick(20);
  assert.equal(state.added.length, 0, 'seen slots are skipped');
  visible = false;
  state.failAdd = true;
  tick(10);
  assert.equal(state.added.length, 0);
  state.failAdd = false;
  tick(10);
  assert.equal(state.added.length, 1, 'the next retry parks a car');

  const minimal = refillWorld({ slots, quality: 'MINIMAL', targets: 0 });
  minimal.load();
  minimal.tick(5);
  minimal.tick(500);
  assert.equal(minimal.state.added.length, 0);
});
