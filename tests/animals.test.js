// C14 animals: habitats from the city plan, the glue's pure decisions, the calm-approach mechanic through the real fauna
// core, and the baked creature-kit assets (docs/C14_ANIMALS_NOTES.md).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { DEFAULT_SEED, generateCity } from '../src/game/city/generate.js';
import { HABITAT_FAUNA, cityFaunaTerrain, cityFaunaZones } from '../src/game/animals/zones.js';
import { ANIMAL_TIERS, carStrikes, clipFor, footNoise, hash32, lodLevel, offersFood, pickVariant, segmentDistance, shotHits,
  sizeJitter, stepKneel, vocalCaption } from '../src/game/animals/logic.js';
import { ANIMAL_SET, canonicalGlb } from '../tools/animals-bake.mjs';
import { FAUNA_SPECIES, createFaunaSystem, planPopulation } from '../src/vendor/extensions/fauna/index.js';

const city = generateCity({ seed: DEFAULT_SEED, expanded: true });
const zones = cityFaunaZones(city);
const terrain = cityFaunaTerrain(city);

test('habitats come from the city plan: sidewalks, yards, park banks, the plaza and alleys', () => {
  const kinds = new Map();
  for (const zone of zones) kinds.set(zone.kind, (kinds.get(zone.kind) ?? 0) + 1);
  for (const kind of ['sidewalk', 'yard', 'park', 'plaza', 'alley']) assert.ok(kinds.get(kind) > 0, `no ${kind} zones`);
  assert.equal(new Set(zones.map(zone => zone.id)).size, zones.length, 'zone ids are unique');
  for (const zone of zones) {
    assert.ok(zone.max[0] - zone.min[0] >= 1.2 && zone.max[1] - zone.min[1] >= 1.2, `${zone.id} is too small`);
    for (const [species] of zone.fauna) assert.ok(['cat', 'dog'].includes(species), `${zone.id} offers ${species} without a model`);
    assert.ok(HABITAT_FAUNA[zone.kind], `${zone.kind} has a habitat row`);
  }
  // a game with pigeon models gets pigeons on the plaza from the same data
  const plaza = cityFaunaZones(city, { available: new Set(['cat', 'dog', 'pigeon']) }).find(zone => zone.kind === 'plaza');
  assert.ok(plaza.fauna.some(([species]) => species === 'pigeon'));
});

test('yards are open lawn, never the house; spawns land on walkable ground', () => {
  for (const zone of zones.filter(z => z.kind === 'yard' || z.kind === 'alley')) {
    const cx = (zone.min[0] + zone.max[0]) / 2, cz = (zone.min[1] + zone.max[1]) / 2;
    assert.equal(terrain.blocked(cx, cz, cx, cz), false, `${zone.id} centre is inside a building`);
  }
  for (const tier of ['minimal', 'low', 'mid', 'high']) {
    const list = planPopulation({ zones, tier, seed: city.seed, center: [0, 0], radius: 80 });
    assert.ok(list.length > 0, `${tier} plans nobody`);
    for (const spawn of list) assert.equal(terrain.blocked(...spawn.position, ...spawn.position), false, `${spawn.key} spawns blocked`);
  }
  const block = city.blocks[0];
  assert.equal(terrain.ground(block.x, block.z), city.grid.curb);
  assert.equal(terrain.ground(block.x + city.grid.pitch / 2, block.z), 0, 'the road is at 0');
});

test('more of the city lives on higher tiers', () => {
  const counts = ['minimal', 'low', 'mid', 'high'].map(tier => planPopulation({ zones, tier, seed: city.seed, center: [0, 0], radius: 80 }).length);
  for (let i = 1; i < counts.length; i++) assert.ok(counts[i] >= counts[i - 1], counts.join(' < '));
  assert.ok(counts[3] > counts[0]);
});

test('clips follow gait and body language', () => {
  assert.equal(clipFor({ gait: 'idle', cue: 'relaxed' }), 'idle');
  assert.equal(clipFor({ gait: 'idle', cue: 'friendly' }), 'idle-happy');
  assert.equal(clipFor({ gait: 'idle', cue: 'alert' }), 'idle-alert');
  assert.equal(clipFor({ gait: 'idle', cue: 'afraid' }), 'idle-fear');
  assert.equal(clipFor({ gait: 'walk', cue: 'wary' }), 'walk-fear');
  assert.equal(clipFor({ gait: 'walk', cue: 'curious' }), 'walk-happy');
  assert.equal(clipFor({ gait: 'walk', cue: 'relaxed' }), 'walk');
  assert.equal(clipFor({ gait: 'run', cue: 'afraid' }), 'run');
  for (const gait of ['sit', 'lie', 'eat']) assert.equal(clipFor({ gait, cue: 'relaxed' }), gait);
});

test('LOD distances grow with the tier and the animal', () => {
  assert.equal(lodLevel(3, 'MINIMAL'), 0);
  assert.equal(lodLevel(9, 'MINIMAL'), 1);
  assert.equal(lodLevel(9, 'HIGH'), 0);
  assert.equal(lodLevel(40, 'HIGH'), 2);
  assert.equal(lodLevel(12, 'MEDIUM', 1.6), 0, 'a big dog keeps detail farther');
  for (const name of ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']) {
    const tier = ANIMAL_TIERS[name];
    assert.ok(tier.lod[0] < tier.lod[1] && tier.lod[1] < tier.draw, name);
  }
  assert.equal(ANIMAL_TIERS.MINIMAL.shadows, false);
});

test('the player kneels only by standing still near a befriendable animal', () => {
  let state = { kneeling: false, still: 0 };
  const step = (input, n = 1) => { for (let i = 0; i < n; i++) state = stepKneel(state, { dt: 0.1, onFoot: true, aiming: false, ...input }); return state; };
  assert.equal(step({ speed: 0, near: 4 }, 5).kneeling, false, 'not yet: 0.5 s');
  assert.equal(step({ speed: 0, near: 4 }, 2).kneeling, true, 'after 0.6 s');
  assert.equal(step({ speed: 0, near: 7.5 }).kneeling, true, 'stays down as the animal moves a little');
  assert.equal(step({ speed: 1.4, near: 4 }).kneeling, false, 'walking stands up');
  state = { kneeling: false, still: 0 };
  assert.equal(step({ speed: 0, near: 9 }, 10).kneeling, false, 'nothing close');
  state = { kneeling: false, still: 0 };
  assert.equal(stepKneel(state, { dt: 1, speed: 0, onFoot: true, aiming: true, near: 2 }).kneeling, false, 'never while aiming');
  assert.equal(stepKneel(state, { dt: 1, speed: 0, onFoot: false, aiming: false, near: 2 }).kneeling, false, 'never in a car');
});

test('footsteps are silent at a walk and loud at a sprint', () => {
  assert.equal(footNoise(0), 0);
  assert.equal(footNoise(1.6), 0);
  assert.ok(footNoise(3.5) > 0.05 && footNoise(3.5) < 0.35);
  assert.equal(footNoise(6), 0.35);
});

test('shots and cars hit animals by their bodies', () => {
  assert.ok(Math.abs(segmentDistance([0, 0, 0], [10, 0, 0], [5, 1, 0]) - 1) < 1e-9);
  assert.equal(shotHits([0, 1, 0], [10, 0.2, 0], [5, 0.6, 0.1], 0.5), true);
  assert.equal(shotHits([0, 1, 0], [10, 1, 0], [5, 0.3, 0.8], 0.3), false);
  const car = { x: 0, z: 0, yaw: 0, speed: 8 }; // heading +Z
  assert.equal(carStrikes(car, 0.3, 1.8), true);
  assert.equal(carStrikes(car, 1.6, 0), false, 'beside the car');
  assert.equal(carStrikes({ ...car, speed: 1 }, 0.3, 1.8), false, 'a creeping car nudges, does not strike');
  assert.equal(carStrikes({ ...car, yaw: Math.PI / 2 }, 1.8, 0.3), true, 'heading +X');
});

test('each animal keeps its look and size', () => {
  const variants = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.equal(pickVariant('cat:7', variants), pickVariant('cat:7', variants));
  assert.equal(pickVariant('x', []), null);
  const seen = new Set(Array.from({ length: 40 }, (_, i) => pickVariant(`k${i}`, variants).id));
  assert.equal(seen.size, 3, 'keys spread over the variants');
  for (let i = 0; i < 200; i++) {
    const s = sizeJitter(`k${i}`);
    assert.ok(s >= 0.96 && s <= 1.04, s);
  }
  assert.equal(hash32('opencity'), hash32('opencity'));
  assert.equal(vocalCaption('cat', 'hiss'), 'The cat hisses');
  assert.equal(vocalCaption('dog', 'bark'), 'The dog barks');
});

/** A yard cat and a player who walks at it: slowly with pauses (and kneels), or at a sprint. */
function encounter({ speed, pauses, rounds = 1 }) {
  const yard = zones.find(zone => zone.kind === 'yard');
  const system = createFaunaSystem({ seed: 3, quality: 'high', ground: terrain.ground, blocked: terrain.blocked });
  system.addZone(yard);
  const cx = (yard.min[0] + yard.max[0]) / 2, cz = (yard.min[1] + yard.max[1]) / 2;
  const { id } = system.spawn({ species: 'cat', position: [cx, terrain.ground(cx, cz), cz], zone: yard.id, key: 'yard-cat', seed: 5,
    clipSpeeds: { walk: 0.35, run: 0.8 } });
  let px = cx - 12, pz = cz, kneel = { kneeling: false, still: 0 }, kneeled = false;
  const outcomes = [];
  const dt = 1 / 30;
  for (let t = 0; t < 40; t += dt) {
    const cat = system.agent(id);
    const d = Math.hypot(cat.x - px, cat.z - pz);
    const moving = d > 1.3 && (!pauses || t % 2.5 < 1);
    const vx = moving ? (cat.x - px) / d * speed : 0, vz = moving ? (cat.z - pz) / d * speed : 0;
    px += vx * dt; pz += vz * dt;
    const pace = Math.hypot(vx, vz);
    kneel = stepKneel(kneel, { dt, speed: pace, onFoot: true, aiming: false, near: d });
    kneeled ||= kneel.kneeling;
    system.setPlayer({ position: [px, 0.16, pz], velocity: [vx, 0, vz], crouched: kneel.kneeling, noise: footNoise(pace), food: true });
    system.step(dt);
    const target = system.interactable([px, 0.16, pz], { maxDistance: 3, food: offersFood(cat) });
    if (target?.ready) {
      const outcome = system.interact(target.id, target.action).ok ? target.action : 'refused';
      outcomes.push(outcome);
      if (outcomes.length === rounds || outcome === 'refused') return { outcome, outcomes, t, kneeled };
    }
    if (cat.state === 'flee') return { outcome: 'flee', outcomes, t, distance: d, kneeled };
  }
  return { outcome: 'none', outcomes, kneeled };
}

test('a slow, pausing approach earns a feed, then a pet; a sprint makes the cat bolt', () => {
  const slow = encounter({ speed: 1.2, pauses: true, rounds: 3 });
  assert.deepEqual(slow.outcomes, ['feed', 'pet', 'feed'], JSON.stringify(slow));
  assert.equal(offersFood({ fed: 0, petted: 0 }), true);
  assert.equal(offersFood({ fed: 1, petted: 0 }), false, 'a pet comes after a treat');
  assert.equal(offersFood({ fed: 1, petted: 1 }), true);
  assert.ok(slow.kneeled, 'the pauses near the cat knelt the player');
  const fast = encounter({ speed: 5.5, pauses: false });
  assert.equal(fast.outcome, 'flee', JSON.stringify(fast));
  assert.ok(fast.distance > 3, `fled while the player was still ${fast.distance?.toFixed(1)} m away`);
  assert.ok(FAUNA_SPECIES.cat.tameable && FAUNA_SPECIES.dog.follows);
});

test('the bake set: six cat coats and nine dogs of seven breeds', () => {
  const cats = ANIMAL_SET.filter(entry => entry.breed.startsWith('cat-'));
  const dogs = ANIMAL_SET.filter(entry => entry.breed.startsWith('dog-'));
  assert.equal(cats.length, 6);
  assert.equal(dogs.length, 9);
  assert.equal(new Set(dogs.map(entry => entry.breed)).size, 7);
  assert.equal(new Set(ANIMAL_SET.map(entry => `${entry.breed}:${entry.coat ?? ''}`)).size, ANIMAL_SET.length);
});

test('the bake writes the same GLB on any Node release: extras rounded, buffers untouched', () => {
  const chunk = (type, data, pad) => {
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4, pad)]);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(padded.length, 0);
    head.writeUInt32LE(type, 4);
    return Buffer.concat([head, padded]);
  };
  const glbOf = json => {
    const body = Buffer.concat([chunk(0x4e4f534a, Buffer.from(JSON.stringify(json)), 0x20),
      chunk(0x004e4942, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), 0)]);
    const head = Buffer.alloc(12);
    head.writeUInt32LE(0x46546c67, 0);
    head.writeUInt32LE(2, 4);
    head.writeUInt32LE(12 + body.length, 8);
    return Buffer.concat([head, body]);
  };
  const read = glb => JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  // Node 22 and Node 24 baked these neighbours (one bit apart) for the same coat colour and seam angle
  const node22 = glbOf({ asset: { version: '2.0', extras: { colour: [0.0062787374773385805, 0.5], seam: 3.269914e-16, joints: 42 } },
    accessors: [{ min: [0.1234567891] }], animations: [{ extras: { speed: 0.31531288620722575 } }] });
  const node24 = glbOf({ asset: { version: '2.0', extras: { colour: [0.00627873747733858, 0.5], seam: 3.051884e-16, joints: 42 } },
    accessors: [{ min: [0.1234567891] }], animations: [{ extras: { speed: 0.3153128862072258 } }] });
  const a = canonicalGlb(node22);
  assert.deepEqual(a, canonicalGlb(node24));
  assert.equal(a.readUInt32LE(8), a.length);
  assert.equal(a.readUInt32LE(12) % 4, 0);
  assert.deepEqual(a.subarray(a.length - 16), node22.subarray(node22.length - 16), 'the binary chunk is copied as is');
  const json = read(a);
  assert.deepEqual(json.asset.extras, { colour: [0.006278737, 0.5], seam: 0, joints: 42 });
  assert.equal(json.animations[0].extras.speed, 0.3153129);
  assert.deepEqual(json.accessors[0].min, [0.1234567891], 'numbers outside extras keep full precision');
  assert.deepEqual(canonicalGlb(a), a, 'canonical twice is canonical');
});

const manifestPath = new URL('../public/animal-assets/manifest.json', import.meta.url);
test('baked assets: CC0-1.0, every clip the glue asks for, three LOD levels', { skip: !existsSync(manifestPath) && 'public/animal-assets not synced' }, () => {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.schema, 'opencity.animal-assets.v1');
  assert.equal(manifest.licence, 'CC0-1.0');
  assert.equal(manifest.individuals.length, ANIMAL_SET.length);
  const clips = ['idle', 'idle-happy', 'idle-alert', 'idle-fear', 'walk', 'walk-happy', 'walk-fear', 'run', 'sit', 'lie', 'eat'];
  for (const individual of manifest.individuals) {
    assert.equal(individual.licence, 'CC0-1.0');
    assert.ok(existsSync(new URL(`../public/animal-assets/${individual.file}`, import.meta.url)), individual.file);
    for (const clip of clips) assert.ok(individual.clips[clip], `${individual.id} lacks ${clip}`);
    assert.ok(individual.clips.run.speed > individual.clips.walk.speed, `${individual.id}: run is faster than walk`);
    assert.equal(individual.triangles.length, 3);
    assert.ok(individual.triangles[0] > individual.triangles[1] && individual.triangles[1] > individual.triangles[2]);
    assert.ok(individual.bytes < 1.6e6, `${individual.id} is ${individual.bytes} bytes`);
    assert.ok(individual.withers > 0.15 && individual.withers < 0.75, `${individual.id} withers ${individual.withers}`);
  }
});
