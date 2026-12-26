import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { parseCardLine, parsePmon, STALE_MS, watchNvidia } from '../scripts/lib/nvidia-card.mjs';
import { guardCheck, linuxSample } from '../scripts/lib/peaks.mjs';
import { besideLimits, claimRoom, noteSpan, stepAside } from '../scripts/gpu-farm/core.mjs';

test('nvidia-smi: a line of the card, and what is none', () => {
  assert.deepEqual(parseCardLine('3164, 32607, 0'), { vramUsedMb: 3164, vramTotalMb: 32607, gpuUtil: 0 });
  assert.deepEqual(parseCardLine('3164, 32607, [N/A]'), { vramUsedMb: 3164, vramTotalMb: 32607, gpuUtil: null });
  for (const line of ['', '[N/A], 32607, 0', 'Unable to determine the device handle for GPU0: 0000:01:00.0: GPU is lost.', 'No devices were found', '0, 0, 0', undefined]) {
    assert.equal(parseCardLine(line), null, String(line));
  }
});

test('nvidia-smi pmon: graphics programs too, only the first card, "-" is nothing', () => {
  const held = parsePmon('# gpu         pid   type     fb   ccpm    command \n# Idx           #    C/G     MB     MB    name \n    0       2267     G    155      0    kwin_wayland   \n    0      91459   C+G    296      0                   \n    0       5000     C      -      -    x\n    1       6000     G    900      0    y\n');
  assert.deepEqual([...held], [[2267, 155], [91459, 296]]);
  assert.equal(parsePmon('').size, 0);
});

/** A made-up nvidia-smi that says what the test writes. */
function madeUp() {
  const children = [];
  const spawnImpl = (file, args) => {
    const child = Object.assign(new EventEmitter(), { file, args, stdout: new EventEmitter(), killed: false, kill() { child.killed = true; child.emit('close', null); } });
    children.push(child);
    return child;
  };
  return { children, spawnImpl };
}

test('the watch: reads lines cut anywhere, forgets an old reading, starts again when nvidia-smi ends, and stops', async () => {
  const { children, spawnImpl } = madeUp();
  let now = 1000;
  const watch = watchNvidia({ spawnImpl, now: () => now, restartMs: 5 });
  const none = { vramUsedMb: null, vramTotalMb: null, gpuUtil: null };
  assert.deepEqual(watch.latest(), none);
  children[0].stdout.emit('data', '3164, 32');
  assert.deepEqual(watch.latest(), none, 'half a line is no reading');
  children[0].stdout.emit('data', '607, 7\n25944, 326');
  assert.equal(watch.latest().vramUsedMb, 3164);
  now += STALE_MS;
  assert.deepEqual(watch.latest(), none, 'a nvidia-smi that hangs does not look like a card with room');
  children[0].emit('error', new Error('gone'));
  children[0].emit('close', 15);
  await new Promise(done => setTimeout(done, 30));
  assert.equal(children.length, 2, 'error and close together start one, not two');
  children[1].stdout.emit('data', '25944, 32607, 99\n');
  assert.equal(watch.latest().vramUsedMb, 25944);
  watch.stop();
  assert.ok(children[1].killed);
  await new Promise(done => setTimeout(done, 30));
  assert.equal(children.length, 2, 'stopped is stopped');
});

test('the watch: pmon is asked at most every two seconds, and one that fails leaves nothing old behind', () => {
  const asked = [];
  let now = 0;
  const watch = watchNvidia({ spawnImpl: madeUp().spawnImpl, now: () => now, execImpl: (file, args, options, done) => asked.push(done) });
  assert.equal(watch.held().size, 0);
  asked[0](null, '0 77 C+G 1800 0 OpenCityBevy\n');
  assert.equal(watch.held().get(77), 1800);
  assert.equal(asked.length, 1);
  now = 2000;
  watch.held();
  assert.equal(asked.length, 2);
  asked[1](new Error('lost'));
  assert.equal(watch.held().size, 0);
  watch.stop();
});

test('the Linux sampler takes the card and each tree from nvidia-smi, and its guard sees them', { skip: process.platform !== 'linux' }, context => {
  const nvidia = { latest: () => ({ vramUsedMb: 31000, vramTotalMb: 32607, gpuUtil: 42 }), held: () => new Map([[process.pid, 1800], [1, 22000]]) };
  const sample = linuxSample([{ pid: process.pid, since: 0 }], nvidia);
  if (sample.vramTotalMb !== 32607) { context.skip('this machine has an AMD card, whose sysfs goes first'); return; }
  assert.deepEqual([sample.vramUsedMb, sample.gpuUtil], [31000, 42]);
  assert.equal(sample.gpu.get(process.pid).dedicatedMb, 1800);
  assert.equal(sample.gpu.has(1), false, 'another program is not the job\'s');
  const jobs = [{ id: 'A', class: 'gpu', startedAt: 1, usage: { vramMb: 1800, sharedMb: 0, commitMb: 0, pids: [process.pid] } }];
  assert.match(guardCheck(sample, jobs, { minAvailableMb: 0 }, { platform: 'linux' }).reason, /VRAM 31000\/32607 MB over 85 %/);
});

test('making room: a job that leaves too little free steps aside, after the time it has to do so itself', () => {
  const card = used => ({ vramUsedMb: used, vramTotalMb: 32607 });
  const limits = { minFreeVramMb: 24000, asideSeconds: 10 };
  assert.deepEqual(stepAside(card(8000), limits), { lowSince: null, reason: null });
  assert.deepEqual(stepAside(card(27000), limits, null, 50_000), { lowSince: 50_000, reason: null });
  assert.deepEqual(stepAside(card(27000), limits, 50_000, 59_999), { lowSince: 50_000, reason: null });
  assert.match(stepAside(card(27000), limits, 50_000, 60_000).reason, /5607 MB of video memory free, 24000 MB must stay free/);
  assert.equal(stepAside(card(8000), limits, 50_000, 60_000).lowSince, null, 'the time starts anew once there was room');
  assert.match(stepAside(card(27000), { minFreeVramMb: 24000 }).reason, /must stay free/, 'at once unless asideSeconds says so');
  assert.equal(stepAside(card(32000), {}).reason, null, 'off by default');
  assert.equal(stepAside({}, limits, 1, 1e9).reason, null, 'unknown stops nothing');
});

test('claiming: room for one job on top of what must stay free; unknown is no room', () => {
  const card = used => ({ vramUsedMb: used, vramTotalMb: 32607 });
  const limits = { minFreeVramMb: 24000, jobVramMb: 2000 };
  assert.equal(claimRoom(card(6607), limits), null);
  assert.match(claimRoom(card(6608), limits), /25999 MB of video memory free, a job needs 26000 MB/);
  assert.match(claimRoom({}, limits), /unknown/);
  assert.equal(claimRoom({}, {}), null, 'off by default');
});

test('beside a model: its own limits while it is on the card, one program of the job, the old ones when it is gone', () => {
  const settings = { minFreeVramMb: 24000, jobVramMb: 3500, asideSeconds: 10, beside: { process: 'model', minFreeVramMb: 4000, jobVramMb: 1500 } };
  const card = (used, programs = 0) => ({ vramUsedMb: used, vramTotalMb: 32607, programs });
  const [gone, on] = [besideLimits(settings, 0), besideLimits(settings, 22600)];
  assert.match(claimRoom(card(25900), gone), /a job needs 27500 MB/);
  assert.equal(claimRoom(card(25900), on), null);
  assert.match(claimRoom(card(27200), on), /5407 MB of video memory free, a job needs 5500 MB/);
  assert.equal(stepAside(card(27000, 1), on, 0, 60_000).reason, null, 'one may stay');
  assert.equal(stepAside(card(27000, 2), on, 55_000, 60_000).reason, null, 'two have the time to become one');
  assert.match(stepAside(card(27000, 2), on, 50_000, 60_000).reason, /2 of its programs on the card, 1 may be beside the model/);
  assert.match(stepAside(card(28700, 1), on, 50_000, 60_000).reason, /3907 MB of video memory free, 4000 MB must stay free/, 'others need the card');
  assert.equal(stepAside(card(6500, 3), gone, 50_000, 60_000).reason, null, 'no limit to the programs without the model');
  assert.deepEqual(besideLimits({ minFreeVramMb: 24000 }, 22600), { minFreeVramMb: 24000 }, 'off by default');
});

test('when the model was on the card: spans, a short gap is none', () => {
  const spans = [];
  for (const [at, on] of [[0, false], [1000, true], [2000, true], [3000, false], [12_000, true], [60_000, true], [61_000, true]]) noteSpan(spans, on, at);
  assert.deepEqual(spans, [{ from: 1000, to: 12_000 }, { from: 60_000, to: 61_000 }]);
});
