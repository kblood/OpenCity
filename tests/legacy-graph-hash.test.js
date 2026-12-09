import assert from 'node:assert/strict';
import test from 'node:test';

// R7-2 step zero: the legacy profile's graph, traffic network, sidewalk graph and kerb slots hash to what they did before the
// multi-lane work (measured on the unmodified master e80543b). A change here means the legacy city changed.
// Kerb slots changed on purpose once: the two slots on the depots' service bays (lane:i:4:3:i:3:3 #0 and #3) are gone, as street
// parking there blocked the paramedic and firefighter vehicles (emergency/config.js serviceBayExclusions). Nothing else moved.
const BASELINE = {
  combined: '266f99e526aafc3af1ffad1275a4afdda3d63c472d5d885c0f610048e5d6758d',
  'plain.laneGraph': '92364b3ed0ae45ebb50ccb30fd625430bb57427a478e1f666b613c6d7cefbfc1',
  'expanded.laneGraph': '47ac0156689e35892b06fab5a8a123f15c521dfdef7d87a1d92a63a767b325a9',
  'plain.traffic': '6ee14f62368aaa4e95fea58763118154c13f0b8e4d3775627c5310edcad08338',
  'expanded.traffic': '44401113b50882a1e505fafa8679848e9e38b74fc03e96855a339162d27d69e5',
  'plain.sidewalks': '759871d10738a8e07268fb3008c0e0414c944ae1beaafc1fa62b367d60d1de4d',
  'expanded.kerbSlots': 'ec67268e0599b0c320784ed93d10ed5f5f84e5441997db120ada971e5f755008',
};

test('R7-2: the legacy graph, traffic network, sidewalks and kerb slots are bit-for-bit what they were', async () => {
  const { parts, combined } = await import('../tools/legacy-graph-hash.mjs');
  for (const [key, hash] of Object.entries(BASELINE)) assert.equal(key === 'combined' ? combined : parts[key], hash, key);
  assert.equal(parts['plain.edges'], '596');
  assert.equal(parts['expanded.edges'], '2162');
});
