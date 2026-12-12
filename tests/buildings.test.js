import assert from 'node:assert/strict';
import test from 'node:test';
import { cityCollisionLayout, DEFAULT_SEED, generateCity } from '../src/game/city/generate.js';
import { applySites, SITES, siteFootprints, waterfrontSites } from '../src/game/buildings/sites.js';
import { streetProps } from '../src/game/props/layout.js';
import { districtParking, parkedCars, PARKED_SLOT_POOL } from '../src/game/vehicles/parking.js';
import { activityCourses } from '../src/game/activities/courses.js';
import { economyLocations } from '../src/game/economy/locations.js';
import { isAllowed } from '../src/vendor/extensions/buildings/index.js';

const grow = ({ min, max }, by) => ({ min: [min[0] - by, min[1] - by], max: [max[0] + by, max[1] + by] });
const inside = (r, x, z) => x >= r.min[0] && x <= r.max[0] && z >= r.min[1] && z <= r.max[1];
const overlaps = (a, b) => a.min[0] < b.max[0] && a.max[0] > b.min[0] && a.min[1] < b.max[1] && a.max[1] > b.min[1];

function built(seed = DEFAULT_SEED) {
  const city = generateCity({ seed, expanded: true });
  return { city, sites: applySites(city) };
}

/** Every world point a system reads from the city layout: course gates, spawns, shop counters. */
function points(value, out = []) {
  if (Array.isArray(value) && value.length >= 2 && value.length <= 3 && value.every(Number.isFinite)) out.push(value.length === 3 ? [value[0], value[2]] : value);
  else if (Array.isArray(value)) for (const item of value) points(item, out);
  else if (value && typeof value === 'object') {
    if (Number.isFinite(value.x) && Number.isFinite(value.z)) out.push([value.x, value.z]);
    else for (const item of Object.values(value)) points(item, out);
  }
  return out;
}

test('every B9 site stands on its lot, inside its block and clear of the generic buildings', () => {
  const { city, sites } = built();
  assert.deepEqual(sites.map(site => site.id), SITES.map(site => site.id));
  const blocks = [...city.blocks, ...city.districtBlocks];
  for (const site of sites) {
    const block = blocks.find(b => b.row === site.site.block[0] && b.column === site.site.block[1]);
    assert.ok(block, `${site.id} block`);
    const island = { min: [block.x - 18, block.z - 18], max: [block.x + 18, block.z + 18] };
    assert.ok(inside(island, ...site.bounds.min) && inside(island, ...site.bounds.max), `${site.id} inside its block island`);
    for (const building of block.buildings) {
      const rect = { min: [building.x - building.width / 2, building.z - building.depth / 2], max: [building.x + building.width / 2, building.z + building.depth / 2] };
      assert.ok(!overlaps(rect, site.bounds), `${site.id} overlaps a generic building`);
    }
    for (const tree of block.trees) assert.ok(!inside(site.bounds, tree.x, tree.z), `${site.id} has a tree inside`);
  }
  for (let i = 0; i < sites.length; i++) for (let j = i + 1; j < sites.length; j++) {
    assert.ok(!overlaps(sites[i].bounds, sites[j].bounds), `${sites[i].id} overlaps ${sites[j].id}`);
  }
});

test('street props, parked cars, course gates, spawns and shops keep off the sites and their driveways', () => {
  const { city, sites } = built();
  const props = streetProps(city);
  for (const [kind, list] of Object.entries(props)) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const [x, , z] = item.center ?? [item.x, 0, item.z];
      for (const site of sites) assert.ok(!inside(grow(site.bounds, 0.5), x, z), `${kind} prop inside ${site.id}`);
    }
  }
  for (const { anchor: [x, , z] } of [...parkedCars(city, PARKED_SLOT_POOL), ...districtParking(city, PARKED_SLOT_POOL)]) {
    for (const site of sites) assert.ok(!inside(grow(site.bounds, 4), x, z), `parked car in front of ${site.id}`);
  }
  // The plaza row is built round the kiosks it replaces: their origins are its counters and fitting spots.
  const { store, armory, outfitter, barber, ...locations } = economyLocations(city);
  const marks = points([activityCourses(city), city.spawns, locations]);
  assert.ok(marks.length > 100);
  for (const [x, z] of marks) for (const site of sites) assert.ok(!inside(grow(site.bounds, 1), x, z), `${x},${z} inside ${site.id}`);
  const row = sites.find(site => site.id === 'plaza-row');
  for (const [x, , z] of [store, armory, outfitter, barber]) {
    assert.ok(inside(row.bounds, x, z), `${x},${z} is a plaza-row unit`);
    for (const site of sites) if (site !== row) assert.ok(!inside(grow(site.bounds, 1), x, z), `${x},${z} inside ${site.id}`);
  }
});

test('shells become tile structures (one batch) and colliders, in the tile that holds them', () => {
  const plain = generateCity({ seed: DEFAULT_SEED, expanded: true });
  const before = cityCollisionLayout(plain).chunks.reduce((n, chunk) => n + chunk.buildings.length, 0);
  const { city } = built();
  let solid = 0, total = 0;
  for (const tile of city.tiles) for (const s of tile.structures) {
    if (!s.b9) continue;
    total++;
    if (s.solid) solid++;
    assert.ok(s.x >= tile.minX - 1e-6 && s.x <= tile.maxX + 30 && s.z >= tile.minZ - 1e-6 && s.z <= tile.maxZ + 30, 'structure near its tile');
  }
  assert.ok(total > 300 && solid > 100, `${total} structures, ${solid} solid`);
  const after = cityCollisionLayout(city).chunks.reduce((n, chunk) => n + chunk.buildings.length, 0);
  assert.ok(after - before >= solid * 0.9, `colliders grew by ${after - before} for ${solid} solid structures`);
});

test('site names are original, unique and stable for a seed; applySites is idempotent', () => {
  const a = built(), b = built();
  const names = siteFootprints(a.city).map(site => site.name);
  assert.deepEqual(names, siteFootprints(b.city).map(site => site.name));
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.ok(isAllowed(name), name);
  assert.equal(applySites(a.city), a.sites);
  const core = generateCity({ seed: DEFAULT_SEED, expanded: false });
  assert.deepEqual(applySites(core), []);
});

test('garages and doors come with what the adapter needs: slots, entries, world yaw', () => {
  const { sites } = built();
  const garages = sites.flatMap(site => site.garages);
  assert.ok(garages.find(g => g.kind === 'safehouse' && g.owned), 'a free safehouse garage');
  assert.ok(garages.filter(g => g.kind === 'lockup').length >= 2 && garages.some(g => g.kind === 'warehouse'));
  for (const g of garages) {
    assert.ok(g.slots.length >= 1 && g.slots.every(slot => slot.at.every(Number.isFinite) && Number.isFinite(slot.yaw)), g.id);
    assert.ok(g.entry?.every(Number.isFinite), `${g.id} entry`);
  }
  for (const door of sites.flatMap(site => site.doors)) assert.ok(Number.isFinite(door.yaw), `${door.id} yaw`);
});

test('the C15 waterfront hook turns the water edge of a site with its lot', () => {
  const { city } = built();
  assert.deepEqual(waterfrontSites(city), []);
  const [normal] = waterfrontSites(city, SITES.map(site => site.id === 'wren-garage' ? { ...site, waterfront: '-z' } : site)).map(site => site.normal);
  // Wren Flat's lot turns +z (its street side) to -x, so its back (-z) faces +x.
  assert.ok(Math.abs(normal[0] - 1) < 1e-9 && Math.abs(normal[1]) < 1e-9, JSON.stringify(normal));
});

test('the plaza row takes over the four kiosks round their economy origins', async () => {
  const { fittingRooms } = await import('../src/game/economy/locations.js');
  const { cityBirdSites } = await import('../src/game/animals/sites.js');
  const { city, sites } = built();
  const row = sites.find(site => site.id === 'plaza-row');
  assert.deepEqual([...city.replacedKiosks].sort(), ['armory', 'barber', 'outfitter', 'store']);
  const at = economyLocations(city);
  const solid = city.tiles.flatMap(tile => tile.structures).filter(s => s.solid && s.b9 && !s.pitch);
  const blocked = (x0, x1, z0, z1) => solid.filter(s => s.x + s.width / 2 > x0 && s.x - s.width / 2 < x1 && s.z + s.depth / 2 > z0
    && s.z - s.depth / 2 < z1 && s.y - s.height / 2 < 2.1 && s.y + s.height / 2 > 0.25);
  for (const id of ['store', 'armory', 'outfitter', 'barber']) {
    const door = row.doors.find(d => d.id === `plaza-row:${id}-door`);
    assert.ok(Math.abs(door.at[0] - at[id][0]) < 1e-3, `${id} door on its origin's x (C8's smoke walks straight in)`);
    assert.ok(door.at[2] < at[id][2] - 2 && door.lock === 'hours', `${id} door in front of its origin`);
    assert.ok(row.businesses.some(slot => slot.kiosk === id), `${id} slot names its kiosk`);
    // From the canopy to the origin the way is clear.
    assert.deepEqual(blocked(at[id][0] - 0.45, at[id][0] + 0.45, door.at[2] - 1.5, at[id][2] - 0.4), [], `${id} walk-in`);
  }
  assert.equal(row.businesses.find(slot => slot.kiosk === 'armory').hours.open, 9);
  // The economy's counter hit zones (economy/shops.js) and C16's walk-in areas hold no solid part.
  const [sx, , sz] = at.store, [ax, , az] = at.armory;
  // The market counter stands on the origin (front face 0.35 m short of it), the zone's last few cm run into it.
  assert.deepEqual(blocked(sx - 2.18, sx + 2.18, sz - 1.95, sz - 0.4), [], 'market counter zone');
  assert.deepEqual(blocked(ax - 2.95, ax + 2.95, az - 2.35, az + 0.63), [], 'armory counter zone');
  for (const id of ['outfitter', 'barber']) {
    const [x, , z] = at[id], room = fittingRooms[id];
    assert.deepEqual(blocked(x - room.halfWidth, x + room.halfWidth, z + room.from, z + room.to), [], `${id} walk-in area`);
    // The mirror camera clips everything 1.62 m past the origin: nothing of the row stands between that plane and the spot.
    const between = [...row.boxes, ...row.details].filter(b => !b.cover && b.at[1] > 0.25 && b.at[1] < 3.6 && Math.abs(b.at[0] - x) < room.halfWidth
      && b.at[2] - b.size[2] / 2 < z + 1.62 && b.at[2] + b.size[2] / 2 > z + room.spot[2]);
    assert.deepEqual(between, [], `${id}: nothing between the mirror and the spot`);
  }
  // The plaza pigeons keep off the row.
  for (const flock of cityBirdSites(city).filter(site => site.key.startsWith('pigeon:plaza'))) {
    const { min, max } = flock.area;
    assert.ok(!overlaps({ min, max }, row.bounds), `${flock.key} inside the row`);
  }
});

test('a garage that comes with a rental opens its rent page until rented, in both worlds (never bought for free)', async () => {
  const { rentalPlace } = await import('../src/game/buildings/index.js');
  const { generateLegacyWorld } = await import('../src/game/city/legacy-world.js');
  const { generateRealCity } = await import('../src/game/city/real-city.js');
  for (const city of [generateLegacyWorld(), generateRealCity()]) {
    const rentals = city.buildingSites.flatMap(site => site.garages.filter(g => g.property).map(g => ({ site, g })));
    assert.ok(rentals.length > 0);
    for (const { site, g } of rentals) {
      assert.ok(site.properties.some(p => p.id === g.property && p.kind === 'rent'), `${g.id} links a rent property of its site`);
      assert.deepEqual(rentalPlace(g, false), { kind: 'room', property: g.property });
      assert.equal(rentalPlace(g, true), null, 'once rented it is an ordinary garage');
    }
    for (const g of city.buildingSites.flatMap(site => site.garages.filter(g => !g.property))) assert.equal(rentalPlace(g, false), null);
  }
});
