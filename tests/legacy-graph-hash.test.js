import assert from 'node:assert/strict';
import test from 'node:test';

// R7-2 step zero: the legacy profile's graph, traffic network, sidewalk graph and kerb slots hash to what they did before the
// multi-lane work (measured on the unmodified master e80543b). A change here means the legacy city changed.
// BUS-2 (on purpose): no car is parked where a bus pulls in to a stop (parking/city-slots.js busStopExclusions), so the expanded
// kerb slots and the combined hash moved; the graphs, traffic and sidewalks did not.
// SMOKE-FIX missions (on purpose): the slots on the depots' service bays and the emergency call sites are gone too, as street
// parking there blocked the paramedic and firefighter jobs (emergency/config.js emergencySiteExclusions): 1554 -> 1545 expanded
// slots, the other 1545 unchanged. Nothing else moved.
const BASELINE = {
  combined: 'aba2b0b99de7e3c35f9bff8426a28abd73aa6723005780c76ad2231dd0a734ab',
  'plain.laneGraph': '92364b3ed0ae45ebb50ccb30fd625430bb57427a478e1f666b613c6d7cefbfc1',
  'expanded.laneGraph': '47ac0156689e35892b06fab5a8a123f15c521dfdef7d87a1d92a63a767b325a9',
  'plain.traffic': '6ee14f62368aaa4e95fea58763118154c13f0b8e4d3775627c5310edcad08338',
  'expanded.traffic': '44401113b50882a1e505fafa8679848e9e38b74fc03e96855a339162d27d69e5',
  'plain.sidewalks': '759871d10738a8e07268fb3008c0e0414c944ae1beaafc1fa62b367d60d1de4d',
  'expanded.kerbSlots': 'a6e3cfbbbfb6f780d21713ce7a90946d52e61ab6643d0af7f1ab02c529f95376',
};

test('R7-2: the legacy graph, traffic network, sidewalks and kerb slots are bit-for-bit what they were', async () => {
  const { parts, combined } = await import('../tools/legacy-graph-hash.mjs');
  for (const [key, hash] of Object.entries(BASELINE)) assert.equal(key === 'combined' ? combined : parts[key], hash, key);
  assert.equal(parts['plain.edges'], '596');
  assert.equal(parts['expanded.edges'], '2162');
});
