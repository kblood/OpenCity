import assert from 'node:assert/strict';
import test from 'node:test';
import { chunkMeans, classify, classifyPersistent, slopePerMinute } from '../scripts/leak-analysis.mjs';

const series = (values, step = 30) => values.map((value, index) => ({ seconds: index * step, value }));

test('slope is per minute and null without a span', () => {
  assert.equal(slopePerMinute(series([0, 1, 2, 3, 4])), 2);
  assert.equal(slopePerMinute(series([5])), null);
  assert.equal(slopePerMinute([{ seconds: 3, value: 1 }, { seconds: 3, value: 2 }]), null);
});

test('chunk means split a 20 minute run into four five-minute windows', () => {
  const rows = series(Array.from({ length: 41 }, (_, index) => Math.floor(index / 10)));
  assert.deepEqual(chunkMeans(rows, 300).map(Math.round), [0, 1, 2, 3]);
  assert.deepEqual(chunkMeans([], 300), []);
});

test('a curve that climbs during warm-up and then plateaus is bounded, not a leak', () => {
  const rows = series(Array.from({ length: 41 }, (_, index) => index < 10 ? 100 + index * 90 : 1000));
  const result = classify(rows, { tolerance: 8 });
  assert.equal(result.verdict, 'bounded');
  assert.ok(Math.abs(result.slopePerMinute) < 1e-9);
});

test('continuous growth after warm-up is flagged with its hourly projection', () => {
  const rows = series(Array.from({ length: 41 }, (_, index) => 50 + index * 0.5));
  const result = classify(rows, { tolerance: 8 });
  assert.equal(result.verdict, 'growing');
  assert.ok(Math.abs(result.slopePerMinute - 1) < 1e-9);
  assert.ok(result.projected > 59 && result.projected < 61);
});

test('noise within tolerance is flat', () => {
  const noise = [54.2, 54.5, 54.3, 54.4, 54.1, 54.6, 54.3, 54.2, 54.5, 54.4];
  const rows = series(Array.from({ length: 41 }, (_, index) => noise[index % noise.length]));
  assert.equal(classify(rows, { tolerance: 1 }).verdict, 'flat');
});

test('a run shorter than the warm-up window cannot be judged', () => {
  assert.equal(classify(series([1, 2, 3, 4]), { warmupSeconds: 300 }).verdict, 'insufficient');
});

test('the five-minute gate flags persistent growth and accepts a late upload step', () => {
  const options = { warmupSeconds: 120, projectSeconds: 300, tolerance: 8 };
  const leak = classifyPersistent(series(Array.from({ length: 11 }, (_, i) => 100 + 2 * i)), options);
  assert.equal(leak.verdict, 'growing');
  assert.equal(leak.tail.slopePerMinute, 4);
  assert.deepEqual(leak.persistenceWindows.map(window => window.slopePerMinute), [4, 4]);

  const upload = series([442, 442, 442, 442, 471, 471, 471, 500, 500, 500, 500]);
  assert.equal(classify(upload, options).verdict, 'growing');
  assert.equal(classifyPersistent(upload, options).verdict, 'bounded');
});
