import assert from 'node:assert/strict';
import test from 'node:test';

// R7-8: `?world=legacy` is the frozen fixture world. These hashes are the generated layout (blocks, buildings, tiles, collision layout),
// the B9 sites, the B10 business lots and plaza units, the water, the economy's anchor points, the spawns, the landmarks and the
// named anchors of the legacy world, measured on master 81ac0f6 before the anchors existed (every part but `anchors`). A change here means
// the fixture moved: the smokes that run against it would pass or fail for a reason that is not theirs. Change them only on purpose
// (and say so in the commit), like the graph hash in legacy-graph-hash.test.js.
// Changed on purpose: `economy` and `anchors` (atm-1, atm-2) when the plaza ATMs moved off the walk strip behind the sidewalk
// (economy/locations.js; their B10 booths stood on the strip and walkers stalled in them, tests/plaza-walk.test.js).
const BASELINE = {
  'core.blocks': 'b99fa4e016834379b9f38b6e188f3cfee66e40b054eae3a01624474669e4774e',
  'core.tiles': '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
  'core.districtBlocks': '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
  'core.collision': '16f7ac2b428adf2b8ed0a641833a2c2250701e46100d30836d137847f3cae3d6',
  'core.spawns': 'b4187790835ead72f0f99bf482c912c51c6d86cda4f64f56b77a32363a63d129',
  'core.economy': '62fb552c4f7ac280d0de50127095b6f5871a3584c3c0f95887c96968634c9190',
  'core.landmarks': '9e50dc80164627bd3c47bbe830c27607a1fe8879fd46c587a108a65d5eeada94',
  'expanded.blocks': '864c0b92eab21bae58b3ee028d801d2853575fd9f185e7cc5be5a89178a01513',
  'expanded.tiles': '555162dfe4465070e604b5d61b2b1fcb763cbac71427eed51eeaeae9fc5a30d7',
  'expanded.districtBlocks': '4da7e566aab974b357290fcd8c99a3de81bdf79f204986b48e7542a4bb87f98b',
  'expanded.collision': 'c2d59e2756631e0985dba5b64f96dd1319f0249bfcca12f0a5ea5568aa6804c3',
  'expanded.spawns': 'eb7c56e80c10f38230c1d075a24a7b7ea088ee6761158f9db6aa063a4bf7d444',
  'expanded.economy': '62fb552c4f7ac280d0de50127095b6f5871a3584c3c0f95887c96968634c9190',
  'expanded.landmarks': 'b8802a59cd8466a25a6ee0431492903891d70935aef74b44022c2c761927d9a2',
  'full.blocks': '773d668514adb2cf163fd65819240d6c651fdfe25a695287e91d17f129761d5f',
  'full.tiles': '8a9e1100664e3e6208d0cb0e2b42c293a732ab6d7dc16005d5c17494ec17f611',
  'full.districtBlocks': 'db2daf9cb4f9d848a0310a87a80f92d90effa7d2b1429b9bec3c860eff8ba8c3',
  'full.collision': 'eb9e5287d28b8692b1995d7a5f820ffbab8168ee6194505567b8d71b5cd7f7ef',
  'full.spawns': 'eb7c56e80c10f38230c1d075a24a7b7ea088ee6761158f9db6aa063a4bf7d444',
  'full.economy': '62fb552c4f7ac280d0de50127095b6f5871a3584c3c0f95887c96968634c9190',
  'full.landmarks': 'b8802a59cd8466a25a6ee0431492903891d70935aef74b44022c2c761927d9a2',
  'full.sites': 'c1d18edb017ffb7cf585a9465abc3677aeff89fe58a18c38576f4c4627892d48',
  'full.businessLots': 'd6b0fbca2829632d3686c8cdf30b05e79c80a1ea7aced568068cf20bb05bc55e',
  'full.plazaUnits': 'e4159abd0dddf5b59ad27343414d37861eb4c2444481c6c0607eb3049bdf5139',
  'anchors': '579f7749e8cce0a8bb2bf285edd745fd7e9c18b66c2231344608bd38202684e3',
};

test('R7-8: the legacy fixture world (layout, sites, shops, water, spawns, anchors) is bit-for-bit what it was', async () => {
  const { parts } = await import('../tools/legacy-fixture-hash.mjs');
  for (const [key, hash] of Object.entries(BASELINE)) assert.equal(parts[key], hash, key);
  assert.deepEqual(Object.keys(parts).sort(), Object.keys(BASELINE).sort(), 'no part was added or dropped');
});
