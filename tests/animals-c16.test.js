// C16 city animals: bird sites, the roof height field, cat perches, the tier budgets, and the flocks running on the real
// city (docs/C16_ANIMALS_NOTES.md).
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SEED, generateCity } from '../src/game/city/generate.js';
import { cityFaunaTerrain } from '../src/game/animals/zones.js';
import { C16_TIERS, catPerches, cityBirdSites, cityFloor, leashHand, planFlocks, unitHash, walksDog } from '../src/game/animals/sites.js';
import { BIRD_BUDGETS, createBirdFlocks, createFaunaSystem } from '../src/vendor/extensions/fauna/index.js';

const city = generateCity({ seed: DEFAULT_SEED, expanded: true });
const sites = cityBirdSites(city);
const floor = cityFloor(city);
const terrain = cityFaunaTerrain(city);

test('bird sites: pigeons on the plaza, some sidewalks and the park; gulls on the quay perches and at the pond', () => {
  const kinds = new Map();
  for (const site of sites) kinds.set(`${site.species}:${site.kind}`, (kinds.get(`${site.species}:${site.kind}`) ?? 0) + 1);
  for (const kind of ['pigeon:plaza', 'pigeon:sidewalk', 'pigeon:park', 'gull:quay', 'gull:pond']) assert.ok(kinds.get(kind) > 0, `no ${kind} site`);
  assert.equal(new Set(sites.map(site => site.key)).size, sites.length, 'site keys are unique');
  for (const site of sites.filter(s => s.kind === 'quay')) {
    assert.ok(site.perches.length >= 4, `${site.key} has perches`);
    for (const [x, y, z] of site.perches) assert.ok(y >= city.grid.curb + 2.4 && Math.abs(floor(x, z) - y) < 0.2, `${site.key} perch on a container or beam top`);
  }
  // pigeon areas are open ground: no roof or container over them
  for (const site of sites.filter(s => s.species === 'pigeon' && s.area?.min)) {
    const [x0, z0] = site.area.min, [x1, z1] = site.area.max;
    assert.ok(x1 > x0 && z1 > z0);
    assert.ok(floor((x0 + x1) / 2, (z0 + z1) / 2) < 1, `${site.key} is under something`);
  }
  assert.deepEqual(cityBirdSites(city).map(s => s.key), sites.map(s => s.key), 'deterministic');
});

test('the floor field: roofs, containers and tree crowns stand above the ground; roads are at 0', () => {
  const tall = city.blocks.flatMap(b => b.buildings).sort((a, b) => b.height - a.height)[0];
  assert.ok(floor(tall.x, tall.z) >= tall.height, 'a tall building roof');
  const tree = city.blocks.find(b => b.plaza).trees[0];
  assert.ok(floor(tree.x, tree.z) > 4, 'a tree crown');
  assert.equal(floor(city.coordinates[1], city.coordinates[1]), 0, 'an intersection');
});

test('cat perches: wall tops at the garden-wall height and doorsteps by a front door, all in Alderbank', () => {
  const spots = catPerches(city);
  assert.ok(spots.some(s => s.kind === 'wall') && spots.some(s => s.kind === 'doorstep'));
  for (const spot of spots) {
    const [x, y, z] = spot.position;
    if (spot.kind === 'wall') assert.ok(Math.abs(y - (city.grid.curb + 0.88)) < 0.01, 'wall top');
    else assert.ok(Math.abs(y - city.grid.curb) < 0.01 && !terrain.blocked(x, z, x, z), 'doorstep in the open');
  }
});

test('tier budgets: MINIMAL is birds only (at most 20), HIGH has 60 birds and 8-12 pets; plans stay in budget', () => {
  assert.equal(C16_TIERS.MINIMAL.pets, 0);
  assert.ok(C16_TIERS.MINIMAL.birds <= 20 && C16_TIERS.HIGH.birds === 60);
  assert.ok(C16_TIERS.HIGH.pets >= 8 && C16_TIERS.HIGH.pets <= 12);
  for (const [tier, config] of Object.entries(C16_TIERS)) {
    assert.equal(config.birds, BIRD_BUDGETS[config.flocks], `${tier} follows the GameSystems bird budget`);
    assert.ok(config.leashed + config.perched <= config.pets);
    const plaza = city.blocks.find(b => b.plaza);
    const plan = planFlocks(sites, { position: [plaza.x, plaza.z], radius: config.radius, budget: config.birds });
    const total = plan.reduce((sum, entry) => sum + entry.count, 0);
    assert.ok(total <= config.birds && total >= Math.min(12, config.birds), `${tier}: ${total} birds round the plaza`);
    assert.ok(plan[0].site.kind === 'plaza', 'the plaza flock comes first there');
  }
});

test('the plaza pigeons run on the real city: forage, flush from a sprinter, never inside a roof, land again', () => {
  const plaza = city.blocks.find(b => b.plaza);
  const flocks = createBirdFlocks({ seed: city.seed, ground: terrain.ground, floor });
  const site = sites.find(s => s.kind === 'plaza');
  const id = flocks.addFlock({ species: 'pigeon', count: site.count, area: site.area, key: site.key });
  for (let i = 0; i < 50; i++) flocks.step(0.1);
  assert.equal(flocks.state(id).ground, site.count);
  // a sprint straight at the flock
  const c = site.center;
  let x = c[0] - 14;
  let flushed = false;
  for (let i = 0; i < 60 && !flushed; i++) {
    x += 0.6;
    flocks.setPeople([{ position: [x, 0.16, c[1]], velocity: [6, 0, 0] }]);
    flocks.step(0.1);
    flushed = flocks.state(id).air >= site.count - 1;
  }
  assert.ok(flushed, 'the sprint flushed the flock');
  flocks.setPeople([]);
  let landed = false;
  for (let i = 0; i < 1200; i++) {
    flocks.step(0.1);
    for (const b of flocks.birds) if (b.mode === 'air') assert.ok(b.y >= floor(b.x, b.z) - 0.05, `bird in a roof at ${b.x.toFixed(1)}, ${b.z.toFixed(1)}`);
    if (i > 100 && flocks.state(id).ground === site.count) { landed = true; break; }
  }
  assert.ok(landed, 'the flock came back down');
  assert.ok(Math.hypot(flocks.state(id).center[0] - plaza.x, flocks.state(id).center[1] - plaza.z) < 20, 'back on the plaza');
});

test('walkers and leashes: about one pedestrian in seven walks a dog, stable per life; guards and the dead never do', () => {
  const people = Array.from({ length: 400 }, (_, i) => ({ id: `p${i}`, generation: 1, agent: { dead: false }, expired: false }));
  const share = people.filter(p => walksDog(p, city.seed)).length / people.length;
  assert.ok(share > 0.08 && share < 0.2, `share ${share}`);
  const walker = people.find(p => walksDog(p, city.seed));
  assert.equal(walksDog(walker, city.seed), true, 'stable');
  assert.equal(walksDog({ ...walker, guard: {} }, city.seed), false);
  assert.equal(walksDog({ ...walker, agent: { dead: true } }, city.seed), false);
  // the hand is at the walker's right hip, in front of the hips
  const hand = leashHand([0, 0, 0], 0);
  assert.ok(hand[0] < -0.2 && hand[2] > 0 && Math.abs(hand[1] - 0.86) < 1e-9);
  assert.ok(unitHash('a') !== unitHash('b'));
});

test('a walked dog keeps to its walker on the sidewalk; a shot dog bolts unharmed', () => {
  const fauna = createFaunaSystem({ seed: 3, ground: terrain.ground, blocked: terrain.blocked });
  const owner = [0, 0.16, 0];
  const dog = fauna.spawn({ species: 'dog', position: [0.6, 0.16, -0.6], key: 'walk:t', leash: { anchor: () => owner, length: 1.8 } });
  for (let i = 0; i < 100; i++) { owner[2] += 0.13; fauna.step(0.1); }
  const a = fauna.agent(dog.id);
  assert.ok(Math.hypot(a.x - owner[0], a.z - owner[2]) <= 1.81, 'within the leash');
  const stray = fauna.spawn({ species: 'dog', position: [5, 0.16, 5], key: 'stray:t' });
  fauna.hit(stray.id, { kind: 'shot', direction: [1, 0, 0], strength: 0.6, harm: false });
  assert.notEqual(fauna.agent(stray.id).state, 'hurt');
  assert.equal(fauna.agent(stray.id).state, 'flee');
});
