// W0 Phase 2: today's city inside the world-layout frame, with no change to what it generates.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DEFAULT_SEED, generateCity } from '../src/game/city/generate.js';
import { createWorld, cityExtent, cityTileBounds, legacyLayoutDoc, METRO_CORE, solvarraLayoutDoc, WORLD_GRID, worldFrom }
  from '../src/game/world/index.js';
import { validateLayout } from '../src/vendor/extensions/world-layout/index.js';

const v1 = JSON.parse(readFileSync(new URL('../docs/evidence/w0/world-macro.v1.json', import.meta.url), 'utf8'));
const cities = { expanded: generateCity({ expanded: true }), core: generateCity({}) };
const tilesOf = city => city.tiles ?? city.chunks;

test('?world picks legacy unless solvarra is asked for', () => {
  assert.equal(worldFrom(new URLSearchParams('')), 'legacy');
  assert.equal(worldFrom(new URLSearchParams('world=solvarra')), 'solvarra');
  assert.equal(worldFrom(new URLSearchParams('world=nope')), 'legacy');
});

for (const [kind, city] of Object.entries(cities)) {
  for (const [name, doc] of [['legacy', () => legacyLayoutDoc(city)], ['solvarra', () => solvarraLayoutDoc(v1, city)]]) {
    test(`${kind} city in the ${name} world: every tile is one aligned kit tile owned by the metro core`, () => {
      const world = createWorld(city, doc());
      const keys = new Set();
      for (const tile of tilesOf(city)) {
        const info = world.tile(tile);
        assert.ok(info, 'tile has world info');
        const b = cityTileBounds(city, tile);
        assert.deepEqual(world.grid.tileBounds(info.i, info.j), [b.minX, b.minZ, b.maxX, b.maxZ]);
        assert.equal(info.section, METRO_CORE);
        assert.ok(Number.isInteger(info.seed) && info.seed >= 0);
        keys.add(info.key);
      }
      assert.equal(keys.size, tilesOf(city).length);
      assert.deepEqual(world.inspect().tilesBySection, { [METRO_CORE]: tilesOf(city).length });
      assert.equal(world.sectionAt(0, 0), METRO_CORE);
    });
  }
}

test('kit tile (0, 0) is centred on the origin; legacy tiles start at -144 on the 96 m pitch', () => {
  const world = createWorld(cities.expanded, legacyLayoutDoc(cities.expanded));
  assert.deepEqual(world.grid.tileBounds(0, 0), [-48, -48, 48, 48]);
  assert.deepEqual(world.grid.tileOf(-144, -144), [-1, -1]);
  assert.equal(cityExtent(cities.expanded), 432);
  assert.equal(cityExtent(cities.core), 144);
});

test('the world is read-only: attaching it leaves the generated city identical', () => {
  const fresh = generateCity({ expanded: true });
  const before = JSON.stringify(fresh);
  createWorld(fresh, legacyLayoutDoc(fresh));
  createWorld(fresh, solvarraLayoutDoc(v1, fresh));
  assert.equal(JSON.stringify(fresh), before);
  assert.equal(JSON.stringify(fresh), JSON.stringify(generateCity({ expanded: true })));
});

test('floating origin: the whole legacy city lies inside one threshold, so it never rebases', () => {
  const world = createWorld(cities.expanded, solvarraLayoutDoc(v1, cities.expanded));
  const e = cityExtent(cities.expanded);
  assert.ok(e < world.origin.threshold);
  for (const [x, z] of [[-e, -e], [e, e], [e, -e], [0, 0]]) assert.equal(world.origin.update(x, z), null);
  assert.equal(world.origin.rebases, 0);
  assert.deepEqual(world.origin.origin, [0, 0]);
  assert.equal(WORLD_GRID.cell % WORLD_GRID.tile, 0);
});

test('tile seeds are stable per (world seed, section, tile) and differ between tiles', () => {
  const a = createWorld(cities.expanded, solvarraLayoutDoc(v1, cities.expanded));
  const b = createWorld(generateCity({ expanded: true }), legacyLayoutDoc(cities.expanded));
  const seeds = tilesOf(cities.expanded).map(t => a.tile(t).seed);
  assert.equal(new Set(seeds).size, seeds.length);
  assert.deepEqual(a.tileAt(0, 0).seed, b.tileAt(0, 0).seed, 'same seed and section give the same tile seed in either world');
  assert.equal(a.inspect().seed, DEFAULT_SEED);
});

test('the full-state layout validates with the kit, and the legacy core sits inside S1', () => {
  const world = createWorld(cities.expanded, solvarraLayoutDoc(v1, cities.expanded));
  const report = validateLayout(world.layout, { coverage: false });
  assert.deepEqual(report.errors, []);
  const { minX, maxX, minZ, maxZ } = v1.legacyCore;
  for (const [x, z] of [[minX + 1, minZ + 1], [maxX - 1, maxZ - 1], [0, 0]]) assert.equal(world.sectionAt(x, z), METRO_CORE);
  assert.equal(world.inspect().sections.length, 10);
});
