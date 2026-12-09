// R7-6: B9 SITES and B10 LOT_PLAN as slot requests resolved by the real city; the economy's shops keyed by unit id.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRealCity } from '../src/game/city/real-city.js';
import { BUSINESS_REQUESTS, HIGH_STREET, PLAZA, SITE_REQUESTS, resolveBusinessRequests, resolveSiteRequests, registrableSlots, rowLines } from '../src/game/city/real-slots.js';
import { economyLocations, fittingRooms, shopCollisionLayout } from '../src/game/economy/locations.js';
import { generateCity } from '../src/game/city/generate.js';
import { LOT_PLAN } from '../src/game/business/lots.js';

const city = generateRealCity();
const site = id => city.sites.find(s => s.site.request === id);
const unit = id => city.sites.flatMap(s => s.businesses).find(slot => slot.kiosk === id);

test('every B9 site request is resolved to a placed site of its archetype and district, one site per request', () => {
  assert.deepEqual(city.requests.sites.unresolved, []);
  const taken = new Set();
  for (const request of SITE_REQUESTS) {
    const placed = site(request.id);
    assert.ok(placed, `${request.id} resolved`);
    assert.equal(placed.site.district, request.district, request.id);
    assert.equal(placed.site.archetype, request.archetype, request.id);
    assert.ok(!taken.has(placed.id), `${request.id} has a site of its own`);
    taken.add(placed.id);
    assert.equal(city.requests.sites.resolved[request.id], placed.id);
  }
});

test('resolution is deterministic and prefers the site nearest the request reference', () => {
  const fake = [{ id: 'a', site: { archetype: 'x', district: 'd' }, lot: { x: 100, z: 0 } }, { id: 'b', site: { archetype: 'x', district: 'd' }, lot: { x: 10, z: 0 } },
    { id: 'c', site: { archetype: 'x', district: 'e' }, lot: { x: 0, z: 0 } }];
  const out = resolveSiteRequests(fake, [{ id: 'r1', archetype: 'x', district: 'd', reference: [0, 0] }, { id: 'r2', archetype: 'x', district: 'd', reference: [0, 0] },
    { id: 'r3', archetype: 'x', district: 'd' }]);
  assert.deepEqual(out, { resolved: { r1: 'b', r2: 'a' }, unresolved: ['r3'] });
  assert.deepEqual(generateRealCity().requests, city.requests);
});

test('sites are at real sizes: a 250 to 400 m2 market, a gas station with six islands, a motel, a two-bay garage, lock-ups', () => {
  const market = unit('store').interior.size;
  const area = market[0] * market[2];
  assert.ok(area >= 250 && area <= 400, `market ${area.toFixed(0)} m2`);
  for (const id of ['armory', 'barber', 'outfitter']) { const [w, , d] = unit(id).interior.size; assert.ok(d >= 15 && d <= 21, `${id} depth`); assert.ok(w >= 11, `${id} width`); }
  const gas = site('heron-fuel');
  assert.deepEqual(gas.footprint, { width: 50, depth: 45 });
  assert.ok(gas.plan.store.area >= 250 && gas.plan.store.area <= 320, 'gas store 250-320 m2');
  assert.ok(gas.businesses.find(b => b.type === 'fuel').service.filter(s => s.kind === 'pump').length >= 8, 'at least 8 pumps (legacy had 4)');
  const motel = site('sawgrass-motel');
  assert.deepEqual(motel.footprint, { width: 60, depth: 45 });
  assert.ok(motel.plan.building.width >= 50);
  const garage = site('ledger-parking');
  assert.ok(garage.plan.building.width >= 36 && garage.plan.building.depth >= 50, 'a multi-bay structure on the 36.6 m module');
  const lockups = site('cinder-lockups');
  assert.ok(lockups.garages.length >= 4 && lockups.doors.length >= lockups.garages.length, 'lock-up units with doors');
});

test('doors exist on every building with an interior', () => {
  for (const s of city.sites) {
    const full = s.cells.length > 0;
    if (full) assert.ok(s.doors.length > 0, `${s.id} has cells but no door`);
  }
  const interiors = city.sites.filter(s => s.cells.length > 0).length;
  assert.ok(interiors >= 40, `${interiors} sites with interiors`);
});

test('the plaza row holds the four economy shops, by unit id, built round their origins', () => {
  const { locations } = city.economy;
  assert.deepEqual(city.economy.unitIds, PLAZA.units.map(u => u.id));
  for (const { id } of PLAZA.units) {
    const slot = unit(id);
    assert.ok(slot, `${id} slot`);
    const origin = locations[id], door = slot.entrances[0].position;
    assert.ok(Math.abs(door[0] - origin[0]) < 0.01, `${id}: the door stands on the origin's x`);
    assert.ok(Math.abs(door[2] - origin[2] - -4.3) < 0.01 || door[2] < origin[2], `${id}: the door is in front of the origin (to -z)`);
    assert.ok(Math.abs(origin[2] - door[2]) > 3.3 && Math.abs(origin[2] - door[2]) < 5, `${id}: origin about 3.4 m behind the door line`);
    const [cx, , cz] = slot.interior.center, [w, , d] = slot.interior.size;
    assert.ok(Math.abs(origin[0] - cx) <= w / 2 && Math.abs(origin[2] - cz) <= d / 2, `${id}: origin inside the unit`);
  }
  assert.deepEqual([...city.replacedKiosks].sort(), ['armory', 'barber', 'home', 'outfitter', 'respray', 'station', 'store']);
  assert.equal(economyLocations(city), locations, 'economyLocations reads the real city');
});

test('each shop counter zone and fitting room is walkable: no solid part of the building stands in it', () => {
  const plaza = site('plaza-row');
  const solids = [...plaza.boxes.filter(b => b.solid !== false), ...plaza.details.filter(d => d.solid)]
    .filter(b => b.at[1] + b.size[1] / 2 > 0.3 && b.at[1] - b.size[1] / 2 < 1.7);
  // The counter's own face may touch the zone's edge (the zone is the customer's spot, a capsule's width from it): 5 cm of play.
  const hits = (x0, z0, x1, z1) => solids.filter(b => b.at[0] - b.size[0] / 2 < x1 - 0.05 && b.at[0] + b.size[0] / 2 > x0 + 0.05 && b.at[2] - b.size[2] / 2 < z1 - 0.05 && b.at[2] + b.size[2] / 2 > z0 + 0.05);
  const { locations } = city.economy;
  const zones = { store: [2.18, -1.95, -0.33], armory: [2.95, -2.35, 0.63] };
  for (const [id, [half, from, to]] of Object.entries(zones)) {
    const [x, , z] = locations[id];
    assert.deepEqual(hits(x - half, z + from, x + half, z + to).map(b => b.id ?? b.at), [], `${id} counter zone clear`);
  }
  for (const [id, room] of Object.entries(fittingRooms)) {
    const [x, , z] = locations[id];
    assert.deepEqual(hits(x - room.halfWidth, z + room.from, x + room.halfWidth, z + room.to).map(b => b.id ?? b.at), [], `${id} fitting room clear`);
  }
});

test('the ATM booths stand on the plaza block, clear of the row', () => {
  const { locations } = city.economy, face = city.plaza.face, row = site('plaza-row');
  const inside = ([x, , z]) => x > face[0] && x < face[2] && z > face[1] && z < face[3];
  for (const p of locations.atms) assert.ok(inside(p), String(p));
  for (const p of locations.atms) {
    assert.ok(!(p[0] > row.bounds.min[0] - 3 && p[0] < row.bounds.max[0] + 3 && p[2] > row.bounds.min[1] - 3 && p[2] < row.bounds.max[1] + 3), `${p} clear of the row`);
  }
  const layout = shopCollisionLayout(city);
  assert.ok(layout.flatMap(entry => entry.boxes).length > 0, 'the ATMs collide');
  assert.ok(layout.every(entry => entry.boxes.length > 0 && entry.origin !== locations.respray), 'no empty compound, no respray fixture: the unit is a building');
});

test('R7-6b: the respray bay and the police station are units of the service row, the home bay stands before the Wren Flat shell', () => {
  const { locations, replaced } = city.economy, row = site('service-row'), flat = site('wren-garage');
  assert.ok(replaced.has('respray') && replaced.has('station') && replaced.has('home'));
  assert.deepEqual(row.units?.map(u => u.id) ?? row.businesses.map(b => b.unit ?? b.id.split(':').pop()), ['respray', 'station']);
  for (const [id, p] of [['respray', locations.respray], ['station', locations.station.position]]) {
    const near = row.businesses.find(b => b.id.endsWith(`:${id}`));
    assert.ok(near, `${id} unit slot`);
    const door = near.entrances[0].position;
    assert.ok(Math.hypot(p[0] - door[0], p[2] - door[2]) < 8, `${id}: the economy origin stands in front of its unit (${p})`);
  }
  assert.ok(Math.abs(locations.station.yaw - row.lot.yaw) < 1e-9, 'the station faces the street its unit faces');
  // The Wren Flat garage door is 3.4 m left of centre in lot space and faces world -z; the bay is out in front of it, the desk beside it.
  assert.ok(Math.abs(Math.cos(flat.lot.yaw) + 1) < 1e-9, 'the flat faces world -z, the axis the home bay runs along');
  assert.ok(Math.abs(locations.homeBay[0] - (flat.lot.x + 3.4)) < 0.01);
  assert.ok(locations.homeBay[2] < flat.lot.z - 6.5 && locations.homeBay[2] > flat.lot.z - 12, 'the bay is in front of the door');
  assert.ok(Math.hypot(locations.homeDesk[0] - locations.homeBay[0], locations.homeDesk[2] - locations.homeBay[2]) < 5);
});

test('every B10 LOT_PLAN request is resolved to a business slot of a placed site, or says why not', () => {
  assert.equal(BUSINESS_REQUESTS.length, LOT_PLAN.length);
  const { resolved, unresolved } = city.requests.businesses;
  assert.equal(Object.keys(resolved).length + unresolved.length, LOT_PLAN.length);
  const registered = new Set(registrableSlots(city.sites).map(s => s.id));
  const seen = new Set();
  for (const [request, slotId] of Object.entries(resolved)) {
    assert.ok(registered.has(slotId), `${request} -> ${slotId} is a registrable slot`);
    assert.ok(!seen.has(slotId), `${slotId} answers one request`);
    seen.add(slotId);
    assert.equal(registrableSlots(city.sites).find(s => s.id === slotId).type, LOT_PLAN.find(e => e.id === request).type, request);
  }
  assert.deepEqual(unresolved.map(u => u.id), [], 'burger-1 has a unit on the high street (R7-6b)');
  assert.ok(resolved['burger-1'].startsWith(site('high-street').id), 'the burger bar is a high-street unit');
  // the gas station and its store come from the site B9's heron-fuel names
  assert.equal(resolved['gas-1'].split(':fuel')[0], site('heron-fuel').id);
  assert.equal(resolveBusinessRequests(city.sites).unresolved.length, 0);
});

test('B10 registers the real slots: no kiosk, only types the kit trades, every id unique', () => {
  const slots = city.businessLots.slots;
  assert.ok(slots.length >= 30, `${slots.length} business slots`);
  assert.ok(slots.every(s => !s.kiosk));
  assert.equal(new Set(slots.map(s => s.id)).size, slots.length);
  assert.ok(slots.some(s => s.type === 'fuel') && slots.some(s => s.type === 'bank') && slots.some(s => s.type === 'supermarket'));
  for (const unit of HIGH_STREET.units) assert.ok(slots.some(s => s.id.endsWith(`:${unit.id}`)), unit.id);
});

test('row lines are centred and contiguous', () => {
  const lines = rowLines([16, 12, 20, 16]);
  assert.deepEqual(lines, [-32, -16, -4, 16, 32]);
});

test('legacy is untouched: the legacy city carries no economy, requests or slots', () => {
  const legacy = generateCity({ expanded: true });
  assert.equal(legacy.economy, undefined);
  assert.equal(legacy.requests, undefined);
  assert.ok(economyLocations(legacy).store);
});

test('R7-6b: the real city sign atlas holds every face (no black fascia), at a readable density', async () => {
  const { layoutAtlas } = await import('../src/vendor/extensions/buildings/index.js');
  const { signAtlasWidth } = await import('../src/game/buildings/view.js');
  const signs = city.sites.flatMap(s => s.signs);
  const atlas = layoutAtlas(signs, { width: signAtlasWidth(signs), maxHeight: 1024 });
  assert.deepEqual(atlas.overflow, [], 'no sign face is left out of the atlas');
  assert.ok(atlas.pixelsPerMetre >= 40, `density ${atlas.pixelsPerMetre} px/m`);
  // every business unit's real name is on a sign of its site
  const names = new Set(signs.map(s => String(s.text ?? s.lines?.join(' ') ?? '').toUpperCase()));
  for (const unit of [...HIGH_STREET.units, ...PLAZA.units]) assert.ok(names.has(unit.name.toUpperCase()), `${unit.name} has a sign`);
});
