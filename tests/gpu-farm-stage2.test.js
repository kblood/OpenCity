// Farm stage 2: tier-aware routing, gate protection, runner slots with admission, releases, reservation windows, the
// idle notice, and compatibility with runners and clients from before stage 2. No GPU, no browser, no live broker.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import {
  CLIENT_STALE_MS, DEFAULT_STEP_MS, GATE_PENDING_MAX_MS, JobQueue, PAUSE_MAX_MS, expectedMs, isGateJob, jobPortsInSlot, normalizeSlots, parseWhen,
  lateForWindow, pauseWindow, routeTier, runnerTakes, statusIdle, testsAllTiers,
} from '../scripts/gpu-farm/core.mjs';
import { moduleClosure } from '../scripts/gpu-farm/config.mjs';
import { fits } from '../scripts/lib/admission.mjs';
import { classifyJob } from '../scripts/lib/job-class.mjs';
import { LAUNCHER_VERSION } from '../scripts/lib/launcher-version.mjs';

const sha = 'a'.repeat(40);
let serial = 0;
const job = (extra = {}) => ({ ref: `gpu/lane/j${serial += 1}`, sha, steps: [['node', 'scripts/r1-player-smoke.mjs']], launcherVersion: LAUNCHER_VERSION, ...extra });
const cpuJob = (extra = {}) => job({ steps: [['node', 'scripts/farm-sleep-job.mjs', '--seconds=5']], class: 'cpu', ports: [], slotSafe: true, ...extra });
const big = { machine: 'Big', gpu: 'NVIDIA GeForce RTX 5090', platform: 'win32', launcherVersion: LAUNCHER_VERSION };
const mint = { machine: 'Mint', gpu: 'AMD Radeon RX 7900 XTX', platform: 'linux', maxTier: 'MEDIUM' };
// A slotted runner with plenty of free memory (128 GB commit, 32 GB VRAM, idle desktop at 2 GB / 10 GB).
const roomy = { vramTotalMb: 32_000, vramUsedMb: 2000, idleVramMb: 2000, commitLimitMb: 128_000, commitUsedMb: 10_000, idleCommitMb: 10_000 };
const slotted = (extra = {}) => ({ ...big, slots: { gpu: 1, cpu: 2 }, nextSlot: 0, running: [], state: { ...roomy }, ...extra });

// ---------------------------------------------------------------- routing
test('routing: an untiered browser job and every gate need an uncapped runner; cpu jobs and builds go anywhere', () => {
  const smoke = { steps: [{ kind: 'node', argv: ['scripts/r1-player-smoke.mjs'] }] };
  assert.equal(routeTier(smoke), 'HIGH', 'a browser job naming no tier may render anything');
  assert.equal(runnerTakes(smoke, mint), false, 'so a MEDIUM-capped runner does not take it');
  assert.equal(runnerTakes(smoke, big), true);
  const medium = { steps: [{ kind: 'node', argv: ['scripts/w0-build-smoke.mjs', '--tier=medium'] }] };
  assert.equal(routeTier(medium), 'MEDIUM');
  assert.equal(runnerTakes(medium, mint), true, 'a named tier the runner covers');
  const matrix = { steps: [{ kind: 'node', argv: ['scripts/world-matrix.mjs', '--tier=LOW'] }] };
  assert.equal(testsAllTiers(matrix), true);
  assert.equal(routeTier(matrix), 'HIGH', 'world-matrix judges every tier, whatever tier it names');
  const gate = { lane: 'farm-gate', steps: [{ kind: 'node', argv: ['scripts/c1-missions-smoke.mjs', '--tier=LOW'] }] };
  assert.equal(isGateJob(gate), true);
  assert.equal(runnerTakes(gate, mint), false, 'a gate lane job needs maxTier null or HIGH');
  assert.equal(runnerTakes(gate, { ...mint, maxTier: 'HIGH' }), true);
  assert.equal(isGateJob({ lane: 'gate-0.3' }), true);
  assert.equal(isGateJob({ lane: 'gatekeeper' }), false);
  assert.equal(isGateJob({ lane: 'lane-gate' }), false);
  const cpu = { class: 'cpu', steps: [{ kind: 'node', argv: ['scripts/farm-sleep-job.mjs'] }] };
  assert.equal(routeTier(cpu), null);
  assert.equal(runnerTakes(cpu, { ...mint, browser: false }), true, 'a cpu-class job goes to a browser-less, capped runner');
  const build = { steps: [{ kind: 'vite', argv: ['build'] }] };
  assert.equal(runnerTakes(build, { ...mint, browser: false }), true);
  const pinned = { machine: 'Mint', steps: smoke.steps };
  assert.equal(routeTier(pinned), null, 'a job pinned to a runner is routed by the tier it names only (how a capped runner qualifies)');
  assert.equal(runnerTakes(pinned, mint), true);
  // A class of cpu from the client is only kept when the script names agree (JobQueue.add).
  const queue = new JobQueue();
  assert.equal(queue.add(job({ class: 'cpu' })).class, 'gpu', 'a smoke claimed to be cpu stays gpu');
  assert.equal(queue.add(cpuJob()).class, 'cpu');
  assert.equal(queue.add(job()).class, null, 'an old client sends no class: null, which admission treats as exclusive');
  assert.equal(classifyJob([['node', 'scripts/farm-sleep-job.mjs']]).class, 'cpu');
});

test('routing in the queue: Mint (MEDIUM) leaves untiered smokes and gates to the uncapped runner', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const smoke = queue.add(job());
  now += 1;
  const gate = queue.add(job({ lane: 'gate', steps: [['node', 'scripts/gate-smoke.mjs', '--tier=MEDIUM']] }));
  now += 1;
  const sleep = queue.add(cpuJob());
  assert.equal(queue.claim(mint).id, sleep.id, 'Mint takes the cpu job');
  assert.equal(queue.claim(mint), null);
  assert.equal(queue.claim(big).id, gate.id, 'gates first');
  assert.equal(queue.claim(big).id, smoke.id);
});

// ---------------------------------------------------------------- gates
test('gates: claimed first, never reaped for client silence (up to 6 h), cancelled only by their own lane', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const older = queue.add(job({ lane: 'w5' }));
  now += 1;
  const gate = queue.add(job({ lane: 'farm-gate' }));
  assert.equal(queue.cancelRefusal(gate, 'w5') !== null, true, 'another lane may not cancel a gate');
  assert.equal(queue.cancelRefusal(gate, null) !== null, true, 'nor a client that does not say its lane (older gpu-run)');
  assert.equal(queue.cancelRefusal(gate, 'farm-gate'), null, 'its own lane may');
  assert.equal(queue.cancelRefusal(older, null), null, 'other jobs: as before');
  // Nobody polls for either job: the ordinary one is reaped after CLIENT_STALE_MS, the gate keeps its place.
  const pass = ms => { for (let t = 0; t < ms; t += 30_000) { now += 30_000; queue.reap(); } };
  pass(CLIENT_STALE_MS + 60_000);
  assert.equal(older.status, 'cancelled');
  assert.equal(gate.status, 'pending');
  pass(GATE_PENDING_MAX_MS);
  assert.equal(gate.status, 'cancelled', 'a gate whose client is gone for 6 h is dropped after all');

  const order = new JobQueue({ now: () => now });
  const first = order.add(job({ lane: 'w5' }));
  now += 1;
  const second = order.add(job({ lane: 'gate' }));
  assert.equal(order.claim(big).id, second.id, 'the gate jumps the older job (legacy runner)');
  assert.equal(order.claim(slotted({ machine: 'B2' })).id, first.id);
});

test('gates run under a feature lane\'s name (farm-gate --lane=m1e) are protected too; world-matrix is only routed as one', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const older = queue.add(job({ lane: 'w5' }));
  now += 1;
  const gate = queue.add(job({ lane: 'm1e', steps: [['npx', 'vite', 'build'], ['node', 'scripts/gate-smoke.mjs', '--world=both']] }));
  assert.equal(isGateJob(gate), true, 'npm run gate -- --lane=m1e submits vite build && gate-smoke under lane m1e');
  assert.equal(isGateJob({ lane: 'bus-2', steps: [{ kind: 'node', argv: ['scripts/farm-gate.mjs'] }] }), true);
  const matrix = { lane: 'w5', steps: [{ kind: 'node', argv: ['scripts/world-matrix.mjs'] }] };
  assert.equal(isGateJob(matrix), false, 'world-matrix is a lane check: routed HIGH, not protected');
  assert.equal(routeTier(matrix), 'HIGH');
  assert.notEqual(queue.cancelRefusal(gate, 'w5'), null, 'another lane may not cancel it');
  assert.equal(queue.cancelRefusal(gate, 'm1e'), null, 'its own lane may');
  const pass = ms => { for (let t = 0; t < ms; t += 30_000) { now += 30_000; queue.reap(); } };
  pass(CLIENT_STALE_MS + 60_000);
  assert.equal(older.status, 'cancelled');
  assert.equal(gate.status, 'pending', 'not reaped for client silence');
  const order = new JobQueue({ now: () => now });
  const first = order.add(job({ lane: 'w5' }));
  now += 1;
  const second = order.add(job({ lane: 'm1e', steps: [['node', 'scripts/gate-smoke.mjs']] }));
  assert.equal(order.claim(big).id, second.id, 'claimed before the older job');
  assert.equal(order.claim(big).id, first.id);
});

// ---------------------------------------------------------------- slots and admission
test('slots: normalised, at most four in all, default one gpu slot', () => {
  assert.deepEqual(normalizeSlots(undefined), { gpu: 1, cpu: 0 });
  assert.deepEqual(normalizeSlots({ gpu: 1, cpu: 2 }), { gpu: 1, cpu: 2 });
  assert.deepEqual(normalizeSlots({ gpu: 3, cpu: 3 }), { gpu: 3, cpu: 1 }, 'cpu slots give way first');
  assert.deepEqual(normalizeSlots({ gpu: 0, cpu: 0 }), { gpu: 1, cpu: 0 });
  assert.deepEqual(normalizeSlots({ gpu: 'x', cpu: -1 }), { gpu: 1, cpu: 0 });
  assert.deepEqual(jobPortsInSlot({ ports: [5564], slotSafe: true }, 1), [15564]);
  assert.deepEqual(jobPortsInSlot({ ports: [5564], slotSafe: false }, 1), [5564, 15564], 'a port that may not move counts both ways');
  assert.equal(jobPortsInSlot({ ports: null }, 1), null);
});

test('slots: a runner with free slots gets more non-exclusive jobs while admission says they fit', () => {
  let now = 100_000;
  const queue = new JobQueue({ now: () => now });
  const a = queue.add(cpuJob());
  now += 1;
  const b = queue.add(cpuJob());
  now += 1;
  const c = queue.add(cpuJob());
  now += 1;
  const d = queue.add(cpuJob());
  const first = queue.claim(slotted());
  assert.equal(first.id, a.id);
  assert.deepEqual([first.slot, first.slotIndex], ['cpu', 0]);
  const running = [{ id: a.id, class: 'cpu', slot: 'cpu', slotIndex: 0, startedAgoMs: 1000 }];
  const second = queue.claim(slotted({ nextSlot: 1, running, state: { ...roomy, lastStartAgoMs: null } }));
  assert.equal(second.id, b.id, 'a cpu job is not staggered behind another');
  assert.equal(second.slotIndex, 1);
  running.push({ id: b.id, class: 'cpu', slot: 'cpu', slotIndex: 1, startedAgoMs: 500 });
  const third = queue.claim(slotted({ nextSlot: 2, running }));
  assert.equal(third.id, c.id, 'a cpu job may also take the free gpu slot');
  assert.equal(third.slot, 'gpu');
  running.push({ id: c.id, class: 'cpu', slot: 'gpu', slotIndex: 2, startedAgoMs: 10 });
  assert.equal(queue.claim(slotted({ nextSlot: 3, running })), null, 'all three slots are full');
  assert.match(queue.runners.get('Big').waiting, /no free/);
  assert.equal(d.status, 'pending');
  // /health: the runner with jobs is not idle.
  const view = queue.liveRunners().find(runner => runner.machine === 'Big');
  assert.equal(view.idle, false);
  assert.deepEqual(view.running.sort(), [a.id, b.id, c.id].sort());
  assert.equal(view.idleSince, null);
  assert.equal(view.state, undefined, 'the bulky claim report is not shown');
});

test('slots: memory decides, the stagger holds a second gpu job, unknown memory keeps one at a time', () => {
  let now = 100_000;
  const queue = new JobQueue({ now: () => now });
  const gpuA = queue.add(job({ class: 'gpu', ports: [5564], slotSafe: true }));
  now += 1;
  const gpuB = queue.add(job({ class: 'gpu', ports: [5564], slotSafe: true, steps: [['node', 'scripts/r2-sidewalk-smoke.mjs']] }));
  const twoGpu = (extra = {}) => slotted({ slots: { gpu: 2, cpu: 0 }, ...extra });
  assert.equal(queue.claim(twoGpu()).id, gpuA.id);
  const running = [{ id: gpuA.id, class: 'gpu', slot: 'gpu', slotIndex: 0, startedAgoMs: 5000 }];
  assert.equal(queue.claim(twoGpu({ nextSlot: 1, running, state: { ...roomy, lastStartAgoMs: 5000, vramRiseMb: 900 } })), null);
  assert.match(queue.runners.get('Big').waiting, /stagger/);
  // The seed cost of a gpu job is 11.5 GB VRAM: two do not fit in 16 GB.
  const small = { ...roomy, vramTotalMb: 16_000, lastStartAgoMs: 60_000 };
  assert.equal(queue.claim(twoGpu({ nextSlot: 1, running, state: small })), null);
  assert.match(queue.runners.get('Big').waiting, /VRAM/);
  // Unknown memory (no sampler yet): nothing starts next to a running job.
  assert.equal(queue.claim(twoGpu({ nextSlot: 1, running, state: { lastStartAgoMs: 60_000 } })), null);
  const second = queue.claim(twoGpu({ nextSlot: 1, running, state: { ...roomy, lastStartAgoMs: 60_000 } }));
  assert.equal(second.id, gpuB.id, 'after the stagger, with room, the second gpu job starts in slot 1 (port 15564)');
  assert.equal(second.slotIndex, 1);
});

test('slots: an exclusive job (or an old client\'s, with no class) drains the runner and then runs alone', () => {
  let now = 100_000;
  const queue = new JobQueue({ now: () => now });
  const sleeper = queue.add(cpuJob());
  now += 1;
  const legacy = queue.add(job()); // old client: no class, no ports -> exclusive
  now += 1;
  const later = queue.add(cpuJob());
  assert.equal(queue.claim(slotted()).id, sleeper.id);
  const running = [{ id: sleeper.id, class: 'cpu', slot: 'cpu', slotIndex: 0, startedAgoMs: 1000 }];
  assert.equal(queue.claim(slotted({ nextSlot: 1, running })), null, 'no backfill past an exclusive head');
  assert.match(queue.runners.get('Big').waiting, /draining for exclusive/);
  assert.equal(later.status, 'pending');
  queue.finish(sleeper.id, sleeper.token, { exitCode: 0, durationMs: 1000 });
  const alone = queue.claim(slotted());
  assert.equal(alone.id, legacy.id, 'the machine is empty: the exclusive job starts');
  const withExclusive = [{ id: legacy.id, class: 'exclusive', slot: 'gpu', slotIndex: 0, startedAgoMs: 1000 }];
  assert.equal(queue.claim(slotted({ nextSlot: 1, running: withExclusive })), null, 'nothing joins an exclusive job');
  assert.match(queue.runners.get('Big').waiting, /exclusive/);
});

test('compatibility: a runner from before stage 2 (no slots) claims oldest-first as before', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const a = queue.add(job());
  now += 1;
  const b = queue.add(cpuJob());
  const old = { machine: 'Old', gpu: 'NVIDIA GeForce RTX 3080 Ti' }; // what a stage-1 runner sends
  const claimed = queue.claim(old);
  assert.equal(claimed.id, a.id);
  assert.equal(claimed.slot, null);
  assert.equal(claimed.slotIndex, null);
  assert.equal(queue.claim(old).id, b.id, 'it does its own one-at-a-time; the broker does not second-guess it');
  assert.equal(queue.liveRunners()[0].idle, false);
});

test('yield: a runner yielding its GPU takes only cpu jobs, and only when it says it may (cpuOk)', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const smoke = queue.add(job({ class: 'gpu' }));
  now += 1;
  const sleeper = queue.add(cpuJob());
  assert.equal(queue.claim(slotted({ yielding: true, reason: 'GPU busy at 45%' })), null, 'an older runner yielding: nothing');
  assert.equal(queue.claim(slotted({ yielding: true, cpuOk: true })).id, sleeper.id);
  assert.equal(queue.claim(slotted({ yielding: true, cpuOk: true })), null, 'the smoke waits for the GPU');
  assert.equal(smoke.status, 'pending');
  // An exclusive head is not jumped by cpu jobs while the GPU is busy (the e2e run caught exactly this).
  const drain = new JobQueue({ now: () => now });
  const exclusive = drain.add(job({ class: 'exclusive', steps: [['node', 'scripts/farm-sleep-job.mjs']] }));
  now += 1;
  const behind = drain.add(cpuJob());
  assert.equal(drain.claim(slotted({ yielding: true, cpuOk: true })), null);
  assert.match(drain.runners.get('Big').waiting, /draining for exclusive/);
  assert.equal(behind.status, 'pending');
  assert.equal(drain.claim(slotted()).id, exclusive.id, 'once the GPU is quiet the exclusive job starts');
});

test('admission: a cpu job is not staggered; others are', () => {
  const machine = { now: 100_000, lastStartAt: 99_000, running: [{ id: 'x', class: 'gpu', slot: 'gpu', ports: [5564], cost: { vramMb: 0, commitMb: 0 } }], ...roomy };
  const cap = { slots: { gpu: 2, cpu: 1 } };
  assert.equal(fits({ id: 'c', class: 'cpu', cost: { vramMb: 0, commitMb: 2000 }, ports: [] }, machine, cap).ok, true);
  const gpu = fits({ id: 'g', class: 'gpu', cost: { vramMb: 1000, commitMb: 2000 }, ports: [15564] }, machine, cap);
  assert.equal(gpu.ok, false);
  assert.match(gpu.reason, /stagger/);
});

// ---------------------------------------------------------------- release and reservations
test('release: a claimed job goes back to pending at its old place, with no attempt counted; fenced by the claim', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const a = queue.add(job());
  now += 1;
  const b = queue.add(job());
  const claimed = queue.claim(big);
  assert.equal(claimed.attempts, 1);
  assert.equal(queue.release(a.id, 'wrong', 'x'), null);
  const back = queue.release(a.id, claimed.token, 'reserved by owner until 21:00');
  assert.equal(back.status, 'pending');
  assert.equal(back.attempts, 0);
  assert.equal(back.releases, 1);
  assert.deepEqual(back.lastRelease, { at: now, by: 'Big', reason: 'reserved by owner until 21:00' });
  assert.equal(back.claimedBy, null);
  assert.equal(queue.finish(a.id, claimed.token, { exitCode: 0 }), null, 'the old claim is void');
  assert.equal(queue.claim(big).id, a.id, 'it keeps its place ahead of b');
  assert.equal(b.status, 'pending');
});

test('reservations: a runner reserved soon is offered only jobs expected to end before it', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  assert.equal(expectedMs({ steps: [1, 2] }), 2 * DEFAULT_STEP_MS, 'nothing learned: 10 min per step');
  const long = queue.add(job());
  // Learn r1-player-smoke: p90 of 20 min runs.
  for (let i = 0; i < 5; i += 1) queue.learnDuration(long, 20 * 60_000 + i * 1000);
  assert.equal(queue.expectedMs(long), 20 * 60_000 + 4000);
  now += 1;
  const quick = queue.add(cpuJob());
  queue.learnDuration(quick, 30_000);
  assert.equal(queue.expectedMs(quick), 45_000, 'one sample: the longest seen plus half');
  const reserved = { ...big, reservedInMs: 10 * 60_000 };
  assert.equal(queue.claim(reserved).id, quick.id, 'the 20 min smoke would run into the window; the sleeper fits');
  assert.equal(queue.claim({ ...big, reservedInMs: 10 * 60_000 }), null);
  assert.equal(queue.claim({ ...big, reservedInMs: 30 * 60_000 }).id, long.id);
  // Durations survive a restart, and a finished job teaches its script's time.
  const dir = mkdtempSync(join(tmpdir(), 'farm-durations-'));
  try {
    const file = join(dir, 'state.json');
    const saved = new JobQueue({ file, now: () => now });
    const x = saved.add(cpuJob());
    const claimed = saved.claim(big);
    saved.finish(x.id, claimed.token, { exitCode: 0, durationMs: 12_345 });
    assert.deepEqual(new JobQueue({ file }).durations['farm-sleep-job'], [12_345]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('reservations: failed runs and guard kills teach no run time (a fast failure would let a long job into a window)', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const failing = queue.add(job());
  const claimed = queue.claim(big);
  queue.finish(failing.id, claimed.token, { exitCode: 1, durationMs: 4000 });
  assert.equal(queue.durations['r1-player-smoke'], undefined, 'a 4 s fetch failure is not a run time');
  const killed = queue.add(job());
  const second = queue.claim(big);
  queue.finish(killed.id, second.token, { exitCode: 137, durationMs: 20_000 });
  assert.equal(queue.durations['r1-player-smoke'], undefined, 'nor a guard kill');
  const fixed = queue.add(job());
  assert.equal(queue.expectedMs(fixed), DEFAULT_STEP_MS, 'still the 10 min default');
  assert.equal(queue.claim({ ...big, reservedInMs: 60_000 }), null, 'so it is not offered a minute before a window');
  const local = queue.add({ id: 'jlocal1', status: 'local', steps: [], lane: 'x' });
  queue.finishLocal(local.id, { exitCode: 2, durationMs: 3000 });
  assert.equal(Object.keys(queue.durations).length, 0, 'nor a failed local run');
  const third = queue.claim({ ...big, reservedInMs: 30 * 60_000 });
  queue.finish(third.id, third.token, { exitCode: 0, durationMs: 600_000 });
  assert.deepEqual(queue.durations['r1-player-smoke'], [600_000], 'a run that exited 0 counts');
});

test('admission: a single-slot runner tolerating a small model (yield.vramMb 4000) still gets GPU jobs', () => {
  const queue = new JobQueue();
  const smoke = queue.add(job({ class: 'gpu', ports: [5173], slotSafe: true, tier: 'MEDIUM', steps: [['node', 'scripts/r1-player-smoke.mjs', '--tier=medium']] }));
  // Mint: one slot, no sampler (memory unknown), Ollama holds 2.5 GB, its own yield threshold is 4000 MB.
  const mintRunner = { ...mint, slots: { gpu: 1, cpu: 0 }, nextSlot: 0, running: [], state: { foreignVramMb: 2500 } };
  assert.equal(queue.claim(mintRunner), null, 'with the default 1500 MB limit the broker refuses it');
  assert.match(queue.runners.get('Mint').waiting, /VRAM/);
  const claimed = queue.claim({ ...mintRunner, capacity: { yieldVramMb: 4000 } });
  assert.equal(claimed?.id, smoke.id, 'the runner sends its own yield threshold, so the broker agrees with it');
});

test('admission: a gpu job still in checkout / npm ci counts as just started, so the stagger holds the next one', () => {
  const queue = new JobQueue();
  const first = queue.add(job({ class: 'gpu', ports: [5173], slotSafe: true }));
  assert.equal(queue.claim(slotted({ slots: { gpu: 2, cpu: 0 } }))?.id, first.id);
  const second = queue.add(job({ class: 'gpu', ports: [5173], slotSafe: true, steps: [['node', 'scripts/c14-animals-smoke.mjs']] }));
  const runner = slotted({ slots: { gpu: 2, cpu: 0 }, nextSlot: 1,
    running: [{ id: first.id, class: 'gpu', slot: 'gpu', slotIndex: 0, startedAgoMs: 120_000, usage: { vramMb: 0, commitMb: 0 } }],
    state: { ...roomy, lastStartAgoMs: 0, vramRiseMb: 0 } });
  assert.equal(queue.claim(runner), null, 'the first job has not loaded anything yet');
  assert.match(queue.runners.get('Big').waiting, /stagger/);
  const later = { ...runner, state: { ...roomy, lastStartAgoMs: 60_000, vramRiseMb: 0 } };
  assert.equal(queue.claim(later)?.id, second.id, 'once its steps began and the stagger passed, the second one starts');
});

test('PAUSE windows: plain pause, upcoming and active reservations, and their end', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  assert.equal(pauseWindow(null, now, now).state, 'none');
  const plain = pauseWindow({ by: 'bench' }, now - 1000, now);
  assert.equal(plain.state, 'active');
  assert.equal(plain.release, false, 'a plain pause lets running jobs finish');
  assert.equal(pauseWindow({}, now - PAUSE_MAX_MS - 1, now).state, 'none', 'a forgotten pause lapses after 3 h');
  const upcoming = pauseWindow({ by: 'owner', from: '2026-12-09T12:30:00Z', until: '2026-12-09T13:30:00Z' }, now, now);
  assert.equal(upcoming.state, 'upcoming');
  assert.equal(upcoming.inMs, 30 * 60_000);
  const active = pauseWindow({ by: 'owner', from: '2026-12-09T11:30:00Z', until: '2026-12-09T13:30:00Z' }, now, now);
  assert.equal(active.state, 'active');
  assert.equal(active.release, true, 'from `from` on, running jobs go back to the queue');
  assert.match(active.reason, /reserved by owner until 2026-12-09T13:30/);
  assert.equal(pauseWindow({ from: '2026-12-09T10:00:00Z', until: '2026-12-09T11:00:00Z' }, now, now).state, 'none');
  assert.equal(pauseWindow({ from: '2026-12-09T08:00:00Z' }, now, now).state, 'none', 'without until: from + 3 h');

  assert.equal(parseWhen('now', now), now);
  assert.equal(parseWhen('+30m', now), now + 30 * 60_000);
  assert.equal(parseWhen('+2h', now), now + 2 * 3600_000);
  assert.equal(parseWhen('+10s', now), now + 10_000);
  assert.equal(parseWhen('2026-12-09T15:00:00Z', now), Date.parse('2026-12-09T15:00:00Z'));
  const clock = new Date(parseWhen('00:01', now));
  assert.ok(clock.getTime() > now && clock.getTime() - now <= 24 * 3600_000, 'HH:MM is the next such time');
  assert.equal(parseWhen('soon', now), null);
});

test('a job claimed on a poll sent before the reservation was written is handed back unstarted', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  const upcoming = pauseWindow({ by: 'owner', from: '2026-12-09T12:00:20Z', until: '2026-12-09T13:00:00Z' }, now, now);
  assert.match(lateForWindow({ expectedMs: 170_000 }, upcoming), /reserved by owner .*expected to run 170 s/);
  assert.equal(lateForWindow({ expectedMs: 10_000 }, upcoming), null, 'a job that ends before `from` runs');
  assert.equal(lateForWindow({}, upcoming), null, 'an older broker sends no expectedMs: the job runs');
  const active = pauseWindow({ by: 'owner', from: '2026-12-09T11:59:00Z', until: '2026-12-09T13:00:00Z' }, now, now);
  assert.match(lateForWindow({ expectedMs: 1000 }, active), /reserved by owner/);
  assert.equal(lateForWindow({ expectedMs: 1000 }, pauseWindow(null, now, now)), null);
  assert.equal(lateForWindow({ expectedMs: 1000 }, pauseWindow({ by: 'x' }, now, now)), 'paused by x until 2026-12-09T15:00:00.000Z',
    'a plain pause written during the poll also gives the job back');

  const queue = new JobQueue({ file: null });
  const claimed = queue.add(cpuJob());
  assert.equal(queue.claim(slotted()).id, claimed.id);
  assert.ok(Number.isFinite(queue.expectedMs(claimed)), 'the broker sends this with the claim');
  assert.equal(queue.release(claimed.id, claimed.token, 'reserved').status, 'pending');
  assert.equal(claimed.attempts, 0, 'the hand-back counts no attempt');
});

test('idle notice: status.json with jobs is busy; none, a dead runner or an empty list is idle', () => {
  assert.equal(statusIdle(null), true);
  assert.equal(statusIdle({ state: 'running', jobs: ['a'] }), false);
  assert.equal(statusIdle({ state: 'running', jobs: ['a'] }, false), true, 'the runner pid is gone');
  assert.equal(statusIdle({ state: 'idle', jobs: [] }), true);
  assert.equal(statusIdle({ state: 'running', job: 'a' }), false, 'a status written before stage 2');
  assert.equal(statusIdle({ state: 'idle', job: null }), true);
});

test('self-update watches every module the runner imports, scripts/lib included', () => {
  const files = {
    'scripts/gpu-farm/runner.mjs': "import { a } from './core.mjs';\nimport { b } from '../lib/admission.mjs';\nconst x = await import('../lib/dyn.mjs');",
    'scripts/gpu-farm/core.mjs': "export { c } from '../lib/job-class.mjs';\n// see './lib/not-a-file.mjs'\nimport 'node:fs';",
    'scripts/lib/admission.mjs': "import { d } from './job-class.mjs';",
    'scripts/lib/job-class.mjs': "import { e } from '../gpu-farm/core.mjs';",
    'scripts/lib/dyn.mjs': '',
  };
  const read = file => {
    const key = Object.keys(files).find(rel => file.replace(/\\/g, '/').endsWith(rel));
    if (!key) throw new Error('ENOENT');
    return files[key];
  };
  assert.deepEqual(moduleClosure('/repo', ['scripts/gpu-farm/runner.mjs'], read),
    ['scripts/gpu-farm/core.mjs', 'scripts/gpu-farm/runner.mjs', 'scripts/lib/admission.mjs', 'scripts/lib/dyn.mjs', 'scripts/lib/job-class.mjs']);
  // The real runner: its lib modules are watched.
  const real = moduleClosure(process.cwd(), ['scripts/gpu-farm/runner.mjs']);
  for (const file of ['scripts/lib/admission.mjs', 'scripts/lib/peaks.mjs', 'scripts/lib/job-hygiene.mjs', 'scripts/build-lock.mjs']) assert.ok(real.includes(file), file);
});

// ---------------------------------------------------------------- CLIs
const farmEnv = dir => {
  const configFile = join(dir, 'config.json');
  writeFileSync(configFile, JSON.stringify({ machine: 'TestBox', home: join(dir, 'home') }));
  return { ...process.env, OPENCITY_GPU_FARM_CONFIG: configFile };
};

test('reserve.mjs writes the window, refuses another machine, shows and clears it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'farm-reserve-'));
  try {
    const env = farmEnv(dir);
    const run = args => spawnSync(process.execPath, ['scripts/gpu-farm/reserve.mjs', ...args], { env, encoding: 'utf8', windowsHide: true });
    assert.equal(run(['--from=+1h', '--minutes=30', '--machine=Other']).status, 2);
    assert.equal(existsSync(join(dir, 'home', 'PAUSE')), false);
    const wrote = run(['--from=+1h', '--minutes=30', '--machine=testbox', '--by=bench']);
    assert.equal(wrote.status, 0, wrote.stderr);
    const pause = JSON.parse(readFileSync(join(dir, 'home', 'PAUSE'), 'utf8'));
    assert.equal(pause.by, 'bench');
    assert.equal(Date.parse(pause.until) - Date.parse(pause.from), 30 * 60_000);
    assert.ok(Math.abs(Date.parse(pause.from) - Date.now() - 3600_000) < 60_000);
    assert.match(run([]).stdout, /upcoming: reserved by bench/);
    assert.equal(run(['--from=never']).status, 2);
    // Someone else's live window is neither replaced nor cleared without --force.
    const other = run(['--from=now', '--minutes=10', '--by=owner']);
    assert.equal(other.status, 2, 'bench holds the window');
    assert.match(other.stdout, /by bench/);
    assert.equal(JSON.parse(readFileSync(join(dir, 'home', 'PAUSE'), 'utf8')).by, 'bench');
    assert.equal(run(['--clear']).status, 2, '--clear by the default owner refuses bench\'s window');
    assert.equal(run(['--from=+2h', '--minutes=30', '--by=bench']).status, 0, 'its owner may move it');
    assert.equal(run(['--clear', '--by=bench']).status, 0);
    assert.equal(existsSync(join(dir, 'home', 'PAUSE')), false);
    // A plain PAUSE written by hand (no `by`) is the owner's: kept unless forced.
    writeFileSync(join(dir, 'home', 'PAUSE'), '');
    assert.equal(run(['--from=+1h', '--minutes=30', '--by=lane']).status, 2, 'a plain pause is not turned into an upcoming window');
    assert.equal(readFileSync(join(dir, 'home', 'PAUSE'), 'utf8'), '');
    assert.equal(run(['--clear']).status, 2);
    assert.equal(run(['--clear', '--force']).status, 0);
    assert.equal(existsSync(join(dir, 'home', 'PAUSE')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('wait-idle.mjs returns once status.json shows no running job, and 124 on its timeout', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'farm-idle-'));
  try {
    const env = farmEnv(dir);
    const status = join(dir, 'home', 'status.json');
    spawnSync(process.execPath, ['-e', `require('fs').mkdirSync(${JSON.stringify(join(dir, 'home'))}, { recursive: true })`]);
    // No runner at all: idle.
    assert.equal(spawnSync(process.execPath, ['scripts/gpu-farm/wait-idle.mjs'], { env, encoding: 'utf8', windowsHide: true }).status, 0);
    // A live runner (this test's pid) with a job: busy until the job ends.
    writeFileSync(status, JSON.stringify({ state: 'running', job: 'j1', jobs: ['j1'], running: 1, pid: process.pid }));
    assert.equal(spawnSync(process.execPath, ['scripts/gpu-farm/wait-idle.mjs', '--timeout=2s'], { env, encoding: 'utf8', windowsHide: true }).status, 124);
    const waiter = spawn(process.execPath, ['scripts/gpu-farm/wait-idle.mjs', '--timeout=30s'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    waiter.stdout.on('data', data => { out += data; });
    const exited = new Promise(done => waiter.once('exit', done));
    for (let i = 0; i < 300 && !/waiting for j1/.test(out); i += 1) await delay(100);
    assert.equal(waiter.exitCode, null, 'still waiting while the job runs');
    writeFileSync(status, JSON.stringify({ state: 'idle', job: null, jobs: [], running: 0, pid: process.pid, idleSince: new Date().toISOString() }));
    assert.equal(await exited, 0);
    assert.match(out, /waiting for j1[\s\S]*idle since/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- broker over HTTP
test('broker over HTTP: admission marker, slot claims, release, gate cancel refusal, idle in /health', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-stage2-'));
  const port = 47950 + Math.floor(Math.random() * 40);
  const configFile = join(dir, 'config.json');
  writeFileSync(configFile, JSON.stringify({ listen: { host: '127.0.0.1', port }, spool: join(dir, 'spool'), broker: `http://127.0.0.1:${port}` }));
  const broker = spawn(process.execPath, ['scripts/gpu-farm/broker.mjs'], { env: { ...process.env, OPENCITY_GPU_FARM_CONFIG: configFile }, stdio: 'ignore', windowsHide: true });
  const base = `http://127.0.0.1:${port}`;
  const json = async (path, options = {}) => {
    const response = await fetch(base + path, { ...options, headers: { 'content-type': 'application/json', ...options.headers } });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const post = (path, body) => json(path, { method: 'POST', body: JSON.stringify(body) });
  try {
    for (let i = 0; i < 40; i += 1) { try { await fetch(base + '/health'); break; } catch { await delay(100); } }
    const a = (await post('/jobs', cpuJob({ lane: 'farm2' }))).body;
    const b = (await post('/jobs', cpuJob({ lane: 'farm2' }))).body;
    const gate = (await post('/jobs', job({ lane: 'farm-gate' }))).body;
    assert.equal(a.class, 'cpu');
    // Gate protection over HTTP.
    assert.equal((await post(`/jobs/${gate.id}/cancel?lane=farm2`, {})).status, 403);
    assert.equal((await post(`/jobs/${gate.id}/cancel`, {})).status, 403, 'an older client (no lane) cannot cancel a gate');
    assert.equal((await post(`/jobs/${gate.id}/cancel?lane=farm-gate`, {})).body.cancelled, true);
    // A slotted runner: two cpu jobs at once.
    const runner = { ...slotted({ machine: 'farm2-test' }), waitMs: 0 };
    const first = (await post('/claim', runner)).body;
    assert.equal(first.admission, 2);
    assert.equal(first.job.id, a.id);
    assert.equal(first.job.slot, 'cpu');
    assert.ok(first.job.expectedMs > 0, 'the claim carries the expected run time (the runner re-checks a late reservation)');
    const second = (await post('/claim', { ...runner, nextSlot: 1, running: [{ id: a.id, class: 'cpu', slot: 'cpu', slotIndex: 0, startedAgoMs: 100 }] })).body;
    assert.equal(second.job.id, b.id);
    assert.equal(second.job.slotIndex, 1);
    let health = (await json('/health')).body;
    let mine = health.runners.find(each => each.machine === 'farm2-test');
    assert.equal(mine.idle, false);
    assert.deepEqual(mine.running.sort(), [a.id, b.id].sort());
    // Release: fenced, back to pending, no attempt.
    assert.equal((await post(`/jobs/${b.id}/release?token=wrong`, { reason: 'x' })).status, 409);
    const released = await post(`/jobs/${b.id}/release?token=${second.job.token}`, { reason: 'reserved by test' });
    assert.equal(released.status, 200);
    assert.equal(released.body.status, 'pending');
    assert.equal(released.body.attempts, 0);
    assert.equal(released.body.token, undefined);
    assert.match(await (await fetch(`${base}/jobs/${b.id}/log?from=0`)).text(), /released by farm2-test \(reserved by test\)/);
    // Finish a; the runner reports itself idle on its next poll.
    assert.equal((await post(`/jobs/${a.id}/done?token=${first.job.token}`, { exitCode: 0, files: [], durationMs: 2000 })).body.status, 'done');
    const idleSince = new Date().toISOString();
    const reserved = (await post('/claim', { ...runner, idleSince, reservedInMs: 1000 })).body;
    assert.equal(reserved.job, null, 'b is expected to take 3 s (learned from a): it would run into a window 1 s away');
    health = (await json('/health')).body;
    mine = health.runners.find(each => each.machine === 'farm2-test');
    assert.equal(mine.idle, true);
    assert.equal(mine.idleSince, idleSince);
    // An old runner (no slots) still claims through the same endpoint.
    const old = (await post('/claim', { machine: 'old', gpu: 'NVIDIA GeForce RTX 3080 Ti', waitMs: 0, launcherVersion: LAUNCHER_VERSION })).body;
    assert.equal(old.job.id, b.id);
    assert.equal(old.job.slot, null);
    // With nothing to claim, the long poll really waits (on Node 24 req.destroyed is true once the body is read; checking
    // it ended every poll at once).
    const started = Date.now();
    assert.equal((await post('/claim', { machine: 'poller', gpu: 'g', waitMs: 1500, launcherVersion: LAUNCHER_VERSION })).body.job, null);
    assert.ok(Date.now() - started >= 1200, `the long poll waited ${Date.now() - started} ms`);
  } finally {
    broker.kill();
    await new Promise(done => broker.once('exit', done));
    rmSync(dir, { recursive: true, force: true });
  }
});
