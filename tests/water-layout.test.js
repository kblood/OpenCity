// C15: the city's water layout (src/game/water/layout.js) read through the GameSystems water world, as the game does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SEED, generateCity } from '../src/game/city/generate.js';
import { createWaterWorld } from '../src/vendor/extensions/water/index.js';

const city = generateCity({ seed: DEFAULT_SEED, expanded: true });
const layout = city.water;
const world = createWaterWorld({ seed: DEFAULT_SEED, bodies: layout.bodies, shelter: layout.shelter });
const inRect = (x, z, { min, max }, margin = 0) =>
  x >= min[0] - margin && x <= max[0] + margin && z >= min[1] - margin && z <= max[1] + margin;
const wet = (x, z) => world.getDepth(x, z) > 0;
const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b}`);

test('water: the expanded city has the bay, canal, pond, lido and fen; the core map has none; one seed, one layout', () => {
  assert.deepEqual(layout.bodies.map(b => b.id), ['bay', 'canal', 'pond', 'lido', 'fen']);
  assert.equal(generateCity({ seed: DEFAULT_SEED, expanded: false }).water, undefined);
  // The queries and the custom bed are not enumerable, so whole cities compare (and serialise) as plain data.
  assert.deepEqual(generateCity({ seed: DEFAULT_SEED, expanded: true }).water, layout);
  assert.equal(typeof layout.bedAt, 'function');
  assert.ok(!Object.keys(layout).includes('bedAt'));
});

test('water: each body has the depth it was designed for', () => {
  assert.ok(world.getDepth(260, 40) >= 6, 'harbour off the quay');
  assert.ok(world.getDepth(400, 0) > world.getDepth(260, 40), 'the open sea is deeper than the harbour');
  const canal = layout.rects.canal;
  assert.ok(world.getDepth(200, (canal.min[1] + canal.max[1]) / 2) >= 2.5, 'canal');
  assert.ok(world.getDepth(24, 168) > 1, 'pond');
  const lido = layout.rects.lido, lz = (lido.min[1] + lido.max[1]) / 2;
  const shallow = world.getDepth(lido.min[0] + 1, lz), deep = world.getDepth(lido.max[0] - 1, lz);
  assert.ok(shallow > 0.9 && shallow < 1.5 && deep > 1.9, `lido shallow ${shallow} and deep ${deep} ends`);
  assert.ok(world.getDepth(-216, 216) < 0.6 && world.getDepth(-216, 216) > 0, 'the fen is shallows');
});

test('water: the beach shelves from dry sand into the sea', () => {
  const z = -262, level = layout.seaLevel;
  let last = Infinity, firstWet = null;
  for (let x = 250; x <= 340; x += 2) {
    const bed = world.getBedHeight(x, z);
    assert.ok(bed <= last + 1e-9, `the bed never rises seawards (x ${x})`);
    last = bed;
    if (firstWet === null && bed < level) firstWet = x;
  }
  assert.ok(world.getBedHeight(252, z) > level, 'sand above the waterline at the top of the beach');
  assert.ok(firstWet > 270 && firstWet < 310, `the waterline (x ${firstWet}) is a beach's width out`);
  assert.ok(world.getDepth(340, z) > 5, 'deep water past the shelf');
});

test('water: roads stay dry, except where bridges carry them over the canal', () => {
  const { minX, maxX, minZ, maxZ } = city.roadBounds;
  const canal = layout.rects.canal;
  for (const x of city.roadCoordinates.x) {
    for (let z = minZ; z <= maxZ; z += 1) if (wet(x, z)) assert.ok(inRect(x, z, canal), `road x=${x} wet at z=${z}`);
  }
  for (const z of city.roadCoordinates.z) {
    for (let x = minX; x <= Math.min(maxX, layout.quay - 0.5); x += 1) if (wet(x, z)) assert.ok(inRect(x, z, canal), `road z=${z} wet at x=${x}`);
  }
  // Every x road that crosses the canal has a solid deck over it, its top at street level and its soffit above the water.
  const crossing = city.roadCoordinates.x.filter(x => x > canal.min[0] && x < canal.max[0]);
  assert.ok(crossing.length >= 2, 'at least two road bridges');
  for (const x of crossing) {
    // the deck starts at the road's west kerb (the edge road's deck runs on to the quay)
    const deck = layout.structures.find(s => s.surface && s.solid && Math.abs(s.x - s.width / 2 - (x - city.grid.roadWidth / 2)) < 1e-6);
    assert.ok(deck, `deck at x=${x}`);
    assert.ok(Math.abs(deck.y + deck.height / 2) < 1e-6, 'deck top at street level');
    assert.ok(deck.depth >= canal.max[1] - canal.min[1], 'the deck spans the canal');
    assert.ok(deck.y - deck.height / 2 > layout.seaLevel + 1, 'room above the water under the deck');
  }
});

test('water: nothing stands in the water and nobody spawns in it', () => {
  for (const block of [...city.blocks, ...city.districtBlocks]) {
    for (const b of block.buildings) {
      const hw = b.width / 2, hd = b.depth / 2;
      for (const [x, z] of [[b.x - hw, b.z - hd], [b.x + hw, b.z - hd], [b.x - hw, b.z + hd], [b.x + hw, b.z + hd], [b.x, b.z]]) {
        assert.ok(!layout.inHole(x, z, -0.01), `building at ${b.x}, ${b.z}`);
      }
    }
    for (const t of block.trees) assert.ok(!layout.inHole(t.x, t.z, 1), `tree at ${t.x}, ${t.z}`);
  }
  for (const { position: [x, , z] } of city.spawns.sidewalks) assert.ok(!wet(x, z), `sidewalk spawn at ${x}, ${z}`);
});

test('water: highway supports that stand in the bay reach its bed', () => {
  let checked = 0;
  for (const tile of city.tiles.values?.() ?? city.tiles) {
    for (const s of tile.structures) {
      if (!s.support) continue;
      const bed = layout.bedAt(s.x, s.z);
      if (bed === null || bed >= 0) continue;
      assert.ok(s.y - s.height / 2 <= bed, `support at ${s.x.toFixed(1)}, ${s.z.toFixed(1)} stops above the bed`);
      checked++;
    }
  }
  assert.ok(checked > 0, 'some supports stand in the bay');
});

test('water: quays, canal walls, the mole and supports in the water are obstacles (foam lips); the harbour is murky', () => {
  const w = createWaterWorld({ seed: DEFAULT_SEED, bodies: layout.bodies, shelter: layout.shelter, obstacles: layout.obstacles });
  const segments = layout.obstacles.filter(o => o.type === 'segment');
  const supports = layout.obstacles.filter(o => o.type === 'circle');
  assert.ok(segments.length >= 12 && supports.length > 0, `${segments.length} walls, ${supports.length} supports`);
  for (const { center: [x, z] } of supports) {
    assert.ok(layout.bedAt(x, z) < layout.seaLevel, `support at ${x.toFixed(1)}, ${z.toFixed(1)} stands in water`);
  }
  assert.equal(w.edges.length, segments.length + supports.length);
  const { quay, north, mole } = layout;
  assert.ok(w.murk(quay + 20, (mole.z + north) / 2) > 0.4, 'harbour murk');
  assert.equal(w.murk(layout.edge + 200, 0), 0, 'open sea is clear');
});

test('water: the fen has an irregular, rounded waterline inside a lawn rim', () => {
  const fenBody = layout.bodies.find(b => b.id === 'fen');
  const { heights } = fenBody.bed;
  const n = heights.length, last = n - 1;
  // the cut-out's edge is lawn height all round, so no wall or step shows
  for (let i = 0; i < n; i++) {
    for (const y of [heights[0][i], heights[last][i], heights[i][0], heights[i][last]]) close(y, city.grid.curb, 1e-9);
  }
  // corners are dry well inside the cut-out (rounded), and the waterline is not a fixed distance from the edge
  assert.ok(heights[2][2] > fenBody.level && heights[2][last - 2] > fenBody.level, 'rounded corners');
  const firstWet = [];
  for (let c = 4; c < last - 4; c++) {
    let r = 0;
    while (r < n && heights[r][c] > fenBody.level) r++;
    firstWet.push(r);
  }
  assert.ok(Math.max(...firstWet) - Math.min(...firstWet) >= 1, `waterline rows ${firstWet}`);
});
