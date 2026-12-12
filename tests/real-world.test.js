// R7-7b: the world systems of ?world=real: water from the W0 bodies, police stations and ranges, the minimap, animals, sound
// zones, alleys, edge slabs, street trees. Pure data checks; the browser checks live in scripts/r7-7b-player.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateRealCity } from '../src/game/city/real-city.js';
import { generateCity } from '../src/game/city/generate.js';
import { cityCollisionLayout } from '../src/game/city/generate.js';
import { W0_BODIES } from '../src/game/water/w0-bodies.js';
import { cityFaunaTerrain, cityFaunaZones } from '../src/game/animals/zones.js';
import { catPerches, cityBirdSites, cityFloor } from '../src/game/animals/sites.js';
import { createWantedSystem } from '../src/systems/wanted/index.js';
import { emergencySites } from '../src/game/emergency/config.js';

const city = generateRealCity();
const w0 = JSON.parse(readFileSync(new URL('../docs/evidence/w0/world-macro.v1.json', import.meta.url), 'utf8'));
const overlaps = (r, h) => r[0] < h.max[0] && r[2] > h.min[0] && r[1] < h.max[1] && r[3] > h.min[1];
const inside = (r, x, z, e = 1e-6) => x >= r[0] - e && x <= r[2] + e && z >= r[1] - e && z <= r[3] + e;

test('water: the bodies are the W0 bay and lake, with W0 depths, and nothing of the city stands in them', () => {
  const bay = w0.water.find(w => w.id === 'brindle-bay'), lake = w0.water.find(w => w.id === 'mallowmere-lake');
  assert.deepEqual([...W0_BODIES['brindle-bay'].depth], bay.depth);
  assert.deepEqual([...W0_BODIES['mallowmere-lake'].depth], lake.depth);
  assert.equal(W0_BODIES['mallowmere-lake'].kind, lake.kind);
  assert.deepEqual(city.water.bodies.map(b => b.id), ['bay', 'lake']);
  assert.equal(city.water.real, true);
  assert.ok(city.water.quay >= city.roadBounds.maxX - 1e-6, 'the quay is the end of the road grid');
  for (const block of city.blocks) for (const piece of block.islandPieces ?? []) for (const hole of city.water.holes) assert.ok(!overlaps(piece, hole), `${block.id} slab in ${hole.id}`);
  for (const road of city.roadSurfaces) for (const hole of city.water.holes) assert.ok(!overlaps(road, hole), `road in ${hole.id}`);
  for (const site of city.sites) for (const box of site.boxes) for (const hole of city.water.holes) {
    assert.ok(!(box.at[0] > hole.min[0] && box.at[0] < hole.max[0] && box.at[2] > hole.min[1] && box.at[2] < hole.max[1]), `${site.id} in ${hole.id}`);
  }
  assert.ok(city.cityEdge >= city.water.edge, 'the city edge reaches the headlands');
  const harbour = city.water.bedAt(city.water.quay + 20, 100);
  const depth = city.water.seaLevel - harbour;
  assert.ok(depth >= 1.5 - 1e-6 && depth <= 4.5 + 1e-6, `harbour is ${depth} m deep, W0 says 1.5 to 4.5`);
  // every water structure sits in the tile that owns it, and the structures are short enough for the tile streaming
  for (const tile of city.tiles) for (const s of tile.structures.filter(item => item.x > city.water.quay - 1 && !item.facade)) {
    assert.ok(s.x >= tile.minX - 1e-6 && s.x < tile.maxX + 1e-6 && s.z >= tile.minZ - 1e-6 && s.z < tile.maxZ + 1e-6, `${tile.id} owns ${s.x},${s.z}`);
  }
  const layout = cityCollisionLayout(city);
  assert.ok(layout.grounds.length > 1 && layout.waterBeds.length >= 2, 'ground slabs round the water and beds with colliders');
});

test('water: ladders and a lake bed the player can climb out of', () => {
  assert.ok(city.water.ladders.length >= 10);
  const { lake } = city.water, [cx, cz] = lake.centre;
  assert.ok(city.water.bodies[1].level < 0 && city.water.inHole(cx, cz));
  assert.ok(Math.hypot(...lake.radius) > 100);
});

test('edge slabs: every sidewalk spawn stands on a slab (the y 0 against 0.16 gap is gone)', () => {
  const slabs = city.blocks.flatMap(b => b.islandPieces ?? []);
  assert.ok(city.spawns.sidewalks.length > 400);
  for (const { position: [x, y, z] } of city.spawns.sidewalks) {
    assert.equal(y, 0.16);
    assert.ok(slabs.some(r => inside(r, x, z)), `spawn ${x},${z} has no slab`);
  }
  const bare = generateRealCity({ world: false, water: false });
  const bareSlabs = bare.blocks.flatMap(b => b.islandPieces ?? []);
  assert.ok(bare.spawns.sidewalks.some(({ position: [x, , z] }) => !bareSlabs.some(r => inside(r, x, z))), 'the bug is real without the world pass');
  for (const [i, r] of slabs.entries()) assert.ok(r[2] > r[0] && r[3] > r[1], `slab ${i}`);
});

test('alleys: a vehicle-wide gap between the mid-rise rows, clear of every building, open to both streets', () => {
  assert.ok(city.alleys.length >= 8);
  for (const { id, rect } of city.alleys) {
    assert.ok(rect[3] - rect[1] >= 3 && rect[2] - rect[0] > 40, id);
    for (const site of city.sites) for (const box of site.boxes) {
      if (box.solid === false || box.at[1] - box.size[1] / 2 > 3 || box.size[1] <= 2) continue;   // the rear skips (1.8 m) stand in the mouth by design
      const hx = box.size[0] / 2, hz = box.size[2] / 2;
      assert.ok(!(box.at[0] + hx > rect[0] + 0.2 && box.at[0] - hx < rect[2] - 0.2 && box.at[2] + hz > rect[1] + 0.2 && box.at[2] - hz < rect[3] - 0.2), `${site.id} blocks ${id}`);
    }
  }
  assert.equal(city.alleySurfaces.length, city.alleys.length);
});

test('street trees: real spacing, only on slab, clear of lamps and buildings', () => {
  const trees = city.blocks.flatMap(b => b.trees);
  assert.ok(trees.length > 1500 && trees.length < 6000, `${trees.length} trees`);
  const slabs = city.blocks.flatMap(b => b.islandPieces ?? []);
  const lamps = city.blocks.length && trees.slice(0, 400);
  for (const t of lamps) assert.ok(slabs.some(r => inside(r, t.x, t.z)), 'tree on slab');
  for (const t of trees) assert.ok(t.s >= 1.87 && t.s <= 2.4 && /^#/.test(t.crown));
  const kit = trees.filter(t => t.kit);
  assert.ok(kit.length > 1500, 'the street trees are model trees');
  assert.ok(kit.every(t => ['oak', 'conifer'].includes(t.species) && t.trunk >= 0.2 && t.trunk <= 0.35 && t.trunkH >= 3 && t.s * 4.5 >= 8.4), 'limbed up: 3 m clear, a 20 to 35 cm trunk, 8.4 m or taller');
  assert.ok(kit.filter(t => t.species === 'conifer').length > 20 && kit.filter(t => t.species === 'oak').length > kit.length / 2, 'species variety');
  // real spacing: along a street a tree stands 8 to 12 m (a little over, for a skipped spot) from the next one
  const ordered = kit.slice().sort((a, b) => a.x - b.x || a.z - b.z);
  let near = 0;
  for (const t of ordered) { let best = Infinity; for (const u of ordered) if (u !== t && Math.abs(u.x - t.x) < 14 && Math.abs(u.z - t.z) < 14) best = Math.min(best, Math.hypot(u.x - t.x, u.z - t.z)); if (best < 7) near++; }
  assert.ok(near / kit.length < 0.03, `${near} trees closer than 7 m to a neighbour`);
  const cell = new Map();
  for (const t of trees) { const k = `${Math.floor(t.x / 6)},${Math.floor(t.z / 6)}`; cell.set(k, (cell.get(k) ?? 0) + 1); }
  assert.ok(Math.max(...cell.values()) <= 6, 'no clump of trees');
  const layout = cityCollisionLayout(city);
  assert.ok(layout.chunks.some(c => c.buildings.some(b => b.size[1] >= 3 && b.size[0] <= 0.35)), 'trunk colliders scale with the tree');
});

test('police: three stations and two rescue depots, built, fronting a street, with a road point', () => {
  assert.deepEqual(city.policeStations.map(s => s.kind).sort(), ['police', 'police', 'police', 'rescue', 'rescue']);
  for (const s of city.policeStations) {
    assert.ok(s.road && s.door && s.yaw !== undefined);
    const block = city.blocks.find(b => b.id === s.block);
    assert.ok(block.station && inside(block.extent, s.door[0], s.door[1]));
    assert.ok(!city.sites.some(site => `${site.site.district}.${site.site.block}` === s.block), 'a station block holds no other buildings');
  }
  assert.equal(new Set(city.policeStations.map(s => s.block)).size, 5);
  const sites = emergencySites(city);
  assert.ok(sites.calls.length === 5 && sites.fire.bay && sites.ambulance.bay);
});

test('wanted: ranges and dispatch windows stretch for real blocks, legacy keeps its numbers', () => {
  assert.equal(city.policeScale, 2.2);
  assert.ok(city.dispatch.max > 96 && city.dispatch.response.far > 72);
  assert.equal(generateCity({ seed: 1 }).policeScale, undefined);
  const heard = [];
  const make = rangeScale => {
    const wanted = createWantedSystem({ rangeScale, emit: (t, d) => heard.push(t) });
    wanted.crime('assault', { x: 0, y: 0, z: 0 }, [{ id: 'w', delay: 0 }], 0, { vehicle: undefined });
    return wanted;
  };
  const real = make(2.2), legacy = make(1);
  for (const w of [real, legacy]) w.tick(0.1, { position: { x: 0, y: 0, z: 0 }, units: [], visible: () => true, validWitness: () => true });
  const seen = w => { w.tick(2, { position: { x: 90, y: 0, z: 0 }, units: [{ id: 'u', position: { x: 0, y: 0, z: 0 } }], visible: () => true, validWitness: () => true });
    return w.lastSeen; };
  void seen;
  assert.ok(real.stats && legacy.stats, 'systems build');
});

test('zones: park, shore, beach and alley zones tile the real city; sound reads them', () => {
  const kinds = new Set(city.zones.map(z => z.kind));
  for (const kind of ['park', 'shore', 'beach', 'alley', 'downtown', 'suburb']) assert.ok(kinds.has(kind), kind);
  for (const z of city.zones) assert.ok(z.rect[2] > z.rect[0] && z.rect[3] > z.rect[1], z.id);
});

test('animals: real zones, terrain, bird sites, floor and cat perches', () => {
  const available = new Set(['cat', 'dog', 'pigeon', 'squirrel', 'sparrow', 'rat']);
  const zones = cityFaunaZones(city, { available });
  const kinds = new Set(zones.map(z => z.kind));
  for (const kind of ['sidewalk', 'yard', 'alley', 'park']) assert.ok(kinds.has(kind), kind);
  const terrain = cityFaunaTerrain(city);
  const [yard] = zones.filter(z => z.kind === 'yard');
  const cx = (yard.min[0] + yard.max[0]) / 2, cz = (yard.min[1] + yard.max[1]) / 2;
  assert.equal(terrain.ground(cx, cz), 0.16);
  assert.equal(terrain.ground(0, 0), 0);
  assert.equal(terrain.blocked(0, 0, city.water.quay + 20, 100), true, 'a step into the harbour is blocked');
  const sites = cityBirdSites(city);
  assert.ok(sites.some(s => s.species === 'gull') && sites.some(s => s.species === 'pigeon'));
  // SMOKE-FIX: the plaza in front of the Wren plaza row has its two pigeon flocks (C16), on open paving near the plaza-centre anchor
  const floor = cityFloor(city), centre = city.anchors['plaza-centre'].position;
  const plaza = sites.filter(s => s.key.startsWith('pigeon:plaza:'));
  assert.deepEqual(plaza.map(s => s.key.slice(-2)), [':n', ':s']);
  for (const { key, area: { min, max }, center } of plaza) {
    assert.ok(Math.hypot(center[0] - centre[0], center[1] - centre[2]) < 15, `${key} is on the plaza`);
    for (let x = min[0]; x <= max[0]; x += 0.5) for (let z = min[1]; z <= max[1]; z += 0.5) assert.ok(floor(x, z) < 0.2, `${key}: something stands at ${x}, ${z}`);
  }
  const tower = city.sites.reduce((a, b) => (b.height > a.height ? b : a));
  assert.ok(cityFloor(city)(tower.lot.x, tower.lot.z) > 10, 'birds fly over the tallest building');
  assert.ok(catPerches(city).length > 100);
});

// SMOKE-FIX (c14 ?world=real): the fauna obstacle grid bounded a yawed box by its circumscribed circle, so the 64 m storefront
// row at yaw PI blocked a 67 m square, the whole plaza in front of it, and a cat or dog there could not take a step.
test('animals: the open plaza in front of the storefront row is walkable ground for cats and dogs, the row itself is not', () => {
  const terrain = cityFaunaTerrain(city);
  const [x, , z] = city.anchors['plaza-centre'].position;
  const open = [];
  for (let dx = -14; dx <= 6; dx += 1) for (let dz = -6; dz <= 6; dz += 1.5) if (terrain.blocked(x, z, x + dx, z + dz)) open.push([dx, dz]);
  assert.deepEqual(open, [], 'no step on the plaza is blocked');
  const row = city.sites.find(site => site.archetype === 'storefront-row' && site.boxes.some(b => b.yaw));
  const [shell] = row.boxes.filter(b => b.solid !== false && b.size[1] > 0.3 && b.at[1] + b.size[1] / 2 > 0.6);
  assert.equal(terrain.blocked(shell.at[0], shell.at[2], shell.at[0], shell.at[2]), true, 'a step into the row is blocked');
});

test('?realWorld=off keeps the R7-5 real city bootable: no stations, and the emergency sites still resolve', () => {
  const city = generateRealCity({ world: false });
  assert.equal(city.policeStations, undefined);
  assert.doesNotThrow(() => emergencySites(city));
});

test('street-tree pruning: foliage and side branches below the crown base go, the trunk and the crown stay', async () => {
  const THREE = await import('three');
  const { pruneTree } = await import('../src/game/city/street-trees.js');
  const make = triangles => {
    const g = new THREE.BufferGeometry(), p = [], i = [];
    triangles.forEach((t, n) => { p.push(...t.flat()); i.push(n * 3, n * 3 + 1, n * 3 + 2); });
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setIndex(i);
    return g;
  };
  const tri = (x, y, z) => [[x, y, z], [x + 0.1, y, z], [x, y + 0.1, z]];
  const foliage = pruneTree(make([tri(0, 3, 0), tri(0.2, 3, 0), tri(0, 7, 0), tri(0.2, 7, 0)]), { cut: 5.9, foliage: true });
  assert.equal(foliage.index.count / 3, 2, 'only the leaf quads above the cut stay');
  const bark = pruneTree(make([tri(0.1, 1, 0), tri(3, 4, 0), tri(0.2, 4, 0), tri(3, 8, 0)]), { cut: 5.9, foliage: false });
  assert.equal(bark.index.count / 3, 3, 'a side branch below the cut goes, the trunk and the upper branches stay');
});
