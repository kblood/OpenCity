import assert from 'node:assert/strict';
import test from 'node:test';

// R7-8: `?world=legacy` is the frozen fixture world. These hashes are the generated layout (blocks, buildings, tiles, collision layout),
// the B9 sites, the B10 business lots and plaza units, the water, the economy's anchor points, the spawns, the landmarks and the
// named anchors of the legacy world, measured on master 81ac0f6 before the anchors existed (every part but `anchors`). A change here means
// the fixture moved: the smokes that run against it would pass or fail for a reason that is not theirs. Change them only on purpose
// (and say so in the commit), like the graph hash in legacy-graph-hash.test.js.
// Changed on purpose: `economy`, `anchors` (atm-1, atm-2) and, for their booths, expanded/full `tiles`, `collision` and `plazaUnits`,
// when the plaza ATMs moved off the walk strip behind the sidewalk (economy/locations.js; the B10 booths stood on the strip and
// walkers stalled in them, tests/plaza-walk.test.js).
// BUS-2 (on purpose): the transit structures are the real bus shelter, slab track, overhead line and 40 m platforms, so the tiles
// and the collision layout of the expanded and full worlds moved; nothing else did.
// SMOKE-FIX people (on purpose): the 2.45 m legacy pavement holds no bus shelter (transit/structures.js stopLayout: it closed the
// footway and walkers stalled at its end walls, tests/bus-stop-walk.test.js), so a stop is its pole: expanded/full `tiles` and
// `collision` moved again; nothing else did.
const BASELINE = {
  'core.blocks': 'b99fa4e016834379b9f38b6e188f3cfee66e40b054eae3a01624474669e4774e',
  'core.tiles': '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
  'core.districtBlocks': '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
  'core.collision': '16f7ac2b428adf2b8ed0a641833a2c2250701e46100d30836d137847f3cae3d6',
  'core.spawns': 'b4187790835ead72f0f99bf482c912c51c6d86cda4f64f56b77a32363a63d129',
  'core.economy': '62fb552c4f7ac280d0de50127095b6f5871a3584c3c0f95887c96968634c9190',
  'core.landmarks': '9e50dc80164627bd3c47bbe830c27607a1fe8879fd46c587a108a65d5eeada94',
  'expanded.blocks': '864c0b92eab21bae58b3ee028d801d2853575fd9f185e7cc5be5a89178a01513',
  'expanded.tiles': '9760807ded244fbf73d4d84fdd073d85bb22791b3fc2e6869556a2b1ec45779e',
  'expanded.districtBlocks': '4da7e566aab974b357290fcd8c99a3de81bdf79f204986b48e7542a4bb87f98b',
  'expanded.collision': '95d99c016d226cc3570c0aaedf5d1e8000f04568f3660151c1150d89b52892ae',
  'expanded.spawns': 'eb7c56e80c10f38230c1d075a24a7b7ea088ee6761158f9db6aa063a4bf7d444',
  'expanded.economy': '62fb552c4f7ac280d0de50127095b6f5871a3584c3c0f95887c96968634c9190',
  'expanded.landmarks': '9946a45e8f2078da6d7c822eb6bd2c95b3512122395e7a15bb0de81be30e5068',
  'full.blocks': '773d668514adb2cf163fd65819240d6c651fdfe25a695287e91d17f129761d5f',
  'full.tiles': '611eee407ee2f7094ae4f348f97b336b2d6c95235ee26e6993ec545a533f487f',
  'full.districtBlocks': 'db2daf9cb4f9d848a0310a87a80f92d90effa7d2b1429b9bec3c860eff8ba8c3',
  'full.collision': 'bd640b6312cd132baeeead3a589d088ab3bdcc94753c43ee45bb26aa6dbeb4ca',
  'full.spawns': 'eb7c56e80c10f38230c1d075a24a7b7ea088ee6761158f9db6aa063a4bf7d444',
  'full.economy': '62fb552c4f7ac280d0de50127095b6f5871a3584c3c0f95887c96968634c9190',
  'full.landmarks': '9946a45e8f2078da6d7c822eb6bd2c95b3512122395e7a15bb0de81be30e5068',
  'full.sites': 'c1d18edb017ffb7cf585a9465abc3677aeff89fe58a18c38576f4c4627892d48',
  'full.businessLots': 'd6b0fbca2829632d3686c8cdf30b05e79c80a1ea7aced568068cf20bb05bc55e',
  'full.plazaUnits': '79c1e84c3ac0e4a3847ba0734791baba76293cf718603a50049c9f169ab07f7f',
  // SMOKE-FIX: + the `safehouse` and `safehouse-bed` anchors (the missions' Wren Flat phone and cot, where they always stood), and
  // atm-1/atm-2 moved behind the sidewalk with the plaza ATMs (84aa3eec: walkers stalled inside the booths); nothing else moved
  'anchors': '014ff9462cee415330ba14224495562e461cb8b96cdf8ba579ba903517edce69',
};

test('R7-8: the legacy fixture world (layout, sites, shops, water, spawns, anchors) is bit-for-bit what it was', async () => {
  const { parts } = await import('../tools/legacy-fixture-hash.mjs');
  for (const [key, hash] of Object.entries(BASELINE)) assert.equal(parts[key], hash, key);
  assert.deepEqual(Object.keys(parts).sort(), Object.keys(BASELINE).sort(), 'no part was added or dropped');
});
