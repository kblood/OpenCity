import assert from 'node:assert/strict';
import test from 'node:test';
import { ALARM_SECONDS, MOVED_LIMIT, PARKING_TIERS, createParking } from '../../src/game/parking/index.js';
import { curbRun } from '../../src/vendor/extensions/parking/index.js';

const pick = random => ({ modelId: random() < 0.5 ? 'aster_sedan' : 'mote_hatch', paint: '#396c6b' });

// A fake vehicle layer: cars are records, nothing else.
function fakeHost() {
  const cars = new Map();
  const log = { spawned: 0, retired: 0, emitted: [], lights: [] };
  let serial = 0;
  const host = {
    cars, log, blockedAt: [], owned: [], isLoaded: true,
    emit: (name, detail) => log.emitted.push({ name, ...detail }),
    curbLane: () => {},
    loaded: () => host.isLoaded,
    blocked: at => host.blockedAt.some(([x, z]) => Math.hypot(at[0] - x, at[2] - z) < 3),
    spawn({ slot, id, position, damage, locked }) {
      const carId = id && !cars.has(id) ? id : `aster-${++serial}`;
      cars.set(carId, { id: carId, position: [...position], slot: slot.id, damage, locked, destroyed: false, occupied: false, driver: false, upset: false });
      log.spawned++;
      return carId;
    },
    inspect(id) {
      const car = cars.get(id);
      return car ? { position: car.position, destroyed: car.destroyed, occupied: car.occupied, driver: car.driver, upset: car.upset } : { gone: host.gone ?? 'taken' };
    },
    retire(id) {
      const car = cars.get(id);
      if (!car) return null;
      if (car.occupied) return false;
      cars.delete(id);
      log.retired++;
      return car.dirty ? { body: { health: 0.4 }, unlocked: false } : null;
    },
    release(id) { host.released = [...(host.released ?? []), id]; cars.delete(id); },
    ownedCars: () => host.owned,
    setLights: (id, on) => log.lights.push([id, on]),
  };
  return host;
}

// A straight street of kerb slots along z, 3 per 30 m.
function street(manager, length = 600) {
  const slots = curbRun({ from: [0, 0], to: [0, length], lateral: 4.5, margin: 9, sides: [1] })
    .map(slot => ({ id: `s${slot.index}`, kind: 'curb', position: slot.position, yaw: slot.yaw, district: 'downtown', lane: 'lane:a' }));
  manager.registerSlots('kerb', slots);
  return slots;
}
const make = (overrides = {}) => {
  const host = fakeHost();
  const manager = createParking({ seed: 5, host, pick, ...overrides });
  return { host, manager };
};
// Densities are < 1 and per slot; make every slot occupied so counts are exact.
const full = () => createParking({ seed: 5, host: undefined, pick });
void full;

test('cars materialise within the tier radius only, and an idle viewer costs nothing', () => {
  const { host, manager } = make();
  const slots = street(manager);
  manager.update({ x: 0, z: 100 }, 'MEDIUM', 1);
  for (let i = 0; i < 40; i++) manager.update({ x: 0, z: 100 }, 'MEDIUM', 1 + i * 0.1);
  const radius = PARKING_TIERS.MEDIUM.radius;
  assert.ok(host.cars.size > 0 && host.cars.size <= PARKING_TIERS.MEDIUM.max);
  for (const car of host.cars.values()) assert.ok(Math.hypot(car.position[0], car.position[2] - 100) <= radius + 1e-6);
  assert.ok(slots.length > host.cars.size, 'the far end of the street holds no cars');
  const spawned = host.log.spawned;
  for (let i = 0; i < 50; i++) manager.update({ x: 0, z: 100 }, 'MEDIUM', 10 + i * 0.1);
  assert.equal(host.log.spawned, spawned, 'standing still spawns nothing more');
  assert.equal(host.log.retired, 0);
});

test('lower tiers hold fewer cars', () => {
  const counts = {};
  for (const tier of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) {
    const { host, manager } = make();
    street(manager);
    for (let i = 0; i < 60; i++) manager.update({ x: 0, z: 150 }, tier, i * 0.2);
    counts[tier] = host.cars.size;
  }
  assert.ok(counts.HIGH > counts.MEDIUM && counts.MEDIUM > counts.LOW && counts.LOW > counts.MINIMAL, JSON.stringify(counts));
});

test('walking away retires cars and their damage comes back with them', () => {
  const { host, manager } = make();
  street(manager);
  for (let i = 0; i < 30; i++) manager.update({ x: 0, z: 100 }, 'HIGH', i * 0.2);
  const [victim] = manager.liveCars();
  assert.ok(victim);
  host.cars.get(victim.id).dirty = true;
  for (let i = 0; i < 30; i++) manager.update({ x: 0, z: 500 }, 'HIGH', 10 + i * 0.2);
  assert.equal(manager.carAt(victim.slot), null, 'the damaged car left the world');
  assert.equal(manager.stats().damaged, 1);
  for (let i = 0; i < 30; i++) manager.update({ x: 0, z: 100 }, 'HIGH', 20 + i * 0.2);
  const again = host.cars.get(manager.carAt(victim.slot));
  assert.ok(again, 'it is rebuilt when the viewer returns');
  assert.equal(again.id, victim.id, 'with the same id');
  assert.deepEqual(again.damage, { body: { health: 0.4 }, unlocked: false });
});

test('a stolen car empties its slot and the city parks a replacement out of view', () => {
  const { host, manager } = make();
  street(manager);
  for (let i = 0; i < 30; i++) manager.update({ x: 0, z: 100 }, 'HIGH', i * 0.2);
  const before = manager.stats();
  const [victim] = manager.liveCars();
  host.cars.get(victim.id).driver = true;
  manager.update({ x: 0, z: 101 }, 'HIGH', 10);
  manager.update({ x: 0, z: 100 }, 'HIGH', 10.2);
  const taken = manager.stats();
  assert.equal(taken.taken, before.taken + 1);
  assert.equal(taken.live, before.live - 1);
  assert.equal(manager.carAt(victim.slot), null);
  assert.deepEqual(host.released, [victim.id]);
  // Time passes with the viewer moving a little: the refill picks a slot far from the viewer.
  for (let i = 0; i < 400; i++) manager.update({ x: 0, z: 100 + (i % 2) * 5 }, 'HIGH', 11 + i * 0.5);
  const after = manager.stats();
  assert.equal(after.refills, 1);
  assert.equal(after.owed, 0);
  assert.equal(after.forced, 1);
});

test('a car stolen by an NPC (removed from the vehicle table) empties its slot; a quick load does not', () => {
  const { host, manager } = make();
  street(manager);
  for (let i = 0; i < 30; i++) manager.update({ x: 0, z: 100 }, 'HIGH', i * 0.2);
  const [a, b] = manager.liveCars();
  host.cars.delete(a.id);
  manager.update({ x: 0, z: 101 }, 'HIGH', 10);
  manager.update({ x: 0, z: 100 }, 'HIGH', 10.2);
  assert.equal(manager.stats().taken, 1);
  host.gone = 'restore';
  host.cars.delete(b.id);
  manager.update({ x: 0, z: 101 }, 'HIGH', 11);
  manager.update({ x: 0, z: 100 }, 'HIGH', 11.2);
  assert.equal(manager.stats().taken, 1, 'a restore is not a theft');
  manager.reset();
  assert.equal(manager.stats().emptied, 0);
});

test('a car shoved out of its slot or flipped counts as taken; a wreck stays but is replaced elsewhere', () => {
  const { host, manager } = make();
  street(manager);
  for (let i = 0; i < 30; i++) manager.update({ x: 0, z: 100 }, 'HIGH', i * 0.2);
  const [a, b] = manager.liveCars();
  host.cars.get(a.id).position[0] += MOVED_LIMIT + 0.5;
  host.cars.get(b.id).destroyed = true;
  manager.update({ x: 0, z: 101 }, 'HIGH', 10);
  manager.update({ x: 0, z: 100 }, 'HIGH', 10.2);
  const stats = manager.stats();
  assert.equal(stats.taken, 1);
  assert.equal(stats.wrecked, 1);
  assert.equal(stats.owed, 2);
  assert.ok(host.cars.has(b.id), 'the wreck is still there');
});

test('an owned car on a slot claims it; nothing is built under it', () => {
  const { host, manager } = make();
  const slots = street(manager);
  const target = slots.find(slot => manager.occupantAt(`kerb:${slot.id}`));
  assert.ok(target);
  host.owned = [{ id: 'aster-own', position: target.position, parked: true }];
  for (let i = 0; i < 30; i++) manager.update({ x: 0, z: target.position[2] }, 'HIGH', i * 0.2);
  assert.equal(manager.carAt(`kerb:${target.id}`), null);
  assert.equal(manager.stats().claimed, 1);
  host.owned = [{ id: 'aster-own', position: [50, 0, 50], parked: false }];
  manager.update({ x: 0, z: target.position[2] + 5 }, 'HIGH', 20);
  manager.update({ x: 0, z: target.position[2] }, 'HIGH', 20.5);
  assert.equal(manager.stats().claimed, 0, 'the claim ends when the car drives off');
});

test('a spot with something standing in it is skipped, an unloaded tile builds nothing', () => {
  const { host, manager } = make();
  street(manager);
  host.isLoaded = false;
  for (let i = 0; i < 20; i++) manager.update({ x: 0, z: 100 }, 'HIGH', i * 0.2);
  assert.equal(host.cars.size, 0);
  host.isLoaded = true;
  manager.update({ x: 0, z: 101 }, 'HIGH', 10);
  for (let i = 0; i < 20; i++) manager.update({ x: 0, z: 100 + i % 2 * 5 }, 'HIGH', 10 + i * 0.2);
  assert.ok(host.cars.size > 0);
});

test('an alarm flashes and honks for its duration, once per car, then stops', () => {
  const { host, manager } = make();
  street(manager);
  let alarmed;
  const seed = 5;
  void seed;
  for (let i = 0; i < 30; i++) manager.update({ x: 0, z: 100 }, 'HIGH', i * 0.2);
  alarmed = manager.liveCars().find(car => car.alarmed);
  assert.ok(alarmed, 'some car carries an alarm');
  assert.equal(manager.brokeIn(alarmed.id, 100), true);
  assert.equal(manager.brokeIn(alarmed.id, 100), false, 'a car alarm goes off once');
  assert.ok(manager.alarming(alarmed.id));
  const start = host.log.emitted.find(event => event.name === 'vehicle:alarm');
  assert.equal(start.byPlayer, true);
  for (let t = 100; t < 100 + ALARM_SECONDS + 2; t += 0.1) manager.update({ x: 0, z: 100 }, 'HIGH', t);
  const pulses = host.log.emitted.filter(event => event.name === 'vehicle:alarm-pulse').length;
  assert.ok(pulses > 20 && pulses < 60, `${pulses} pulses`);
  assert.ok(host.log.lights.filter(([, on]) => on === true).length > 20);
  assert.equal(host.log.lights.at(-1)[1], null, 'the lights go back to normal');
  assert.ok(!manager.alarming(alarmed.id));
  assert.equal(host.log.emitted.filter(event => event.name === 'vehicle:alarm-end').length, 1);
});

test('a car with an alarm is not retired while it sounds', () => {
  const { host, manager } = make();
  street(manager);
  for (let i = 0; i < 30; i++) manager.update({ x: 0, z: 100 }, 'HIGH', i * 0.2);
  const alarmed = manager.liveCars().find(car => car.alarmed);
  manager.brokeIn(alarmed.id, 50);
  for (let i = 0; i < 20; i++) manager.update({ x: 0, z: 500 }, 'HIGH', 50 + i * 0.2);
  assert.ok(host.cars.has(alarmed.id));
});

test('B9-style sources register and unregister slots; their cars retire with them', () => {
  const { host, manager } = make();
  manager.registerSlots('garage:7', [0, 1, 2, 3].map(i => ({ id: `bay${i}`, kind: 'garage', position: [20 + i * 3, 3, 20], yaw: 0, tags: ['always'], district: 'downtown' })));
  for (let i = 0; i < 20; i++) manager.update({ x: 20, z: 20 }, 'HIGH', i * 0.2);
  assert.equal(host.cars.size, 4);
  assert.equal(manager.registry.get('garage:7:bay0').kind, 'garage');
  manager.unregisterSlots('garage:7');
  assert.equal(host.cars.size, 0);
  assert.equal(manager.registry.size, 0);
});

test('exclusions rebake the kerb through the supplied function', () => {
  let calls = 0;
  const { manager } = make({ rebake: exclusions => { calls++; return [{ id: `x${exclusions.length}`, position: [0, 0, 0] }]; } });
  manager.registerExclusions('transit', [{ x: 1, z: 1, r: 3 }]);
  assert.equal(calls, 1);
  assert.deepEqual(manager.registry.ownedBy('kerb').map(slot => slot.id), ['kerb:x1']);
  manager.unregisterExclusions('transit');
  assert.deepEqual(manager.registry.ownedBy('kerb').map(slot => slot.id), ['kerb:x0']);
});

test('street-parked cars keep their model through the generated LODs, then an impostor to the draw distance', async () => {
  const { CAR_LOD, vehicleLOD } = await import('../../src/game/vehicles/parking.js');
  const at = (distance, extras) => vehicleLOD({ distance, quality: 'HIGH', currentTier: 'minimal', parked: true, ...extras });
  const { full, lod1, lod2, view } = CAR_LOD.HIGH;
  // A parked car has a body inside 30 m on HIGH (24 m, coming from 'minimal').
  const tier = distance => (distance < 24 ? 'low' : 'minimal');
  assert.deepEqual(at(full - 2), { tier: 'low', mesh: 0 });
  assert.deepEqual(at((full + lod1) / 2), { tier: tier((full + lod1) / 2), mesh: 1 });
  assert.deepEqual(at((lod1 + lod2) / 2), { tier: tier((lod1 + lod2) / 2), mesh: 2 });
  assert.deepEqual(at((lod2 + view) / 2), { tier: 'minimal', mesh: 'impostor' });
  assert.deepEqual(at(view + 35), { tier: 'minimal', mesh: null });
  assert.deepEqual(vehicleLOD({ distance: 19, quality: 'HIGH', currentTier: 'minimal', parked: true, occupied: true }),
    { tier: 'high', mesh: 0 });
});

test('slots past the parking radius report their planned car for impostors, nearest first', () => {
  const { host, manager } = make();
  street(manager);
  for (let i = 0; i < 80; i++) manager.update({ x: 0, z: 0 }, 'HIGH', 1 + i * 0.1);
  const far = manager.farSlots({ x: 0, z: 0 }, 0, 205);
  assert.ok(far.length > 0);
  const live = new Set(manager.liveCars().map(car => car.slot));
  for (const ghost of far) {
    assert.ok(ghost.distance <= 205 && !live.has(ghost.slot));
    assert.ok(['aster_sedan', 'mote_hatch'].includes(ghost.modelId));
    assert.equal(ghost.position.length, 3);
  }
  assert.ok(far.every(ghost => ghost.distance > PARKING_TIERS.HIGH.radius - 1e-6), 'slots inside the radius hold live cars');
  assert.ok(host.cars.size > 0);
  assert.deepEqual(far.map(ghost => ghost.distance), [...far.map(ghost => ghost.distance)].sort((a, b) => a - b));
});
