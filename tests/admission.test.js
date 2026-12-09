import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseConcurrent, costFromPeak, fits, freeMemory, pickNext, SEEDS } from '../scripts/lib/admission.mjs';
import { seedCost } from '../scripts/lib/job-class.mjs';

let serial = 0;
const job = (cls, options = {}) => {
  serial += 1;
  const { cost = seedCost(cls, { os: 'win32' }), ports = [5000 + serial], script = `s${serial}`, ...rest } = options;
  return { id: `${cls}-${serial}`, class: cls, cost, ports, script, ...rest };
};

/** Admits from `queue` until nothing more fits, as a scheduler would, with stagger off. Returns the admitted jobs. */
function fill(queue, machine, capacity) {
  const running = [...(machine.running ?? [])];
  const left = [...queue];
  for (;;) {
    const pick = pickNext(left, { ...machine, running, lastStartAt: 0, now: 1e12, gpuQuietMs: 60_000 }, { staggerMs: 0, ...capacity });
    if (!pick.job) return running.filter(each => !(machine.running ?? []).includes(each));
    left.splice(left.indexOf(pick.job), 1);
    running.push({ ...pick.job, slot: pick.slot, startedAt: running.length });
  }
}

const TI = { vramTotalMb: 12_288, idleVramMb: 1500, vramUsedMb: null, commitLimitMb: 112_533, idleCommitMb: 40_000, commitUsedMb: null };
const TI_CAP = { slots: { gpu: 1, cpu: 2 }, reserve: { vramMb: 1500, commitMb: 24_000 } };

test('3080 Ti with seeds: one gpu job plus two cpu jobs', () => {
  const queue = [job('gpu'), job('gpu'), job('gpu'), job('cpu'), job('cpu'), job('cpu')];
  const admitted = fill(queue, TI, TI_CAP);
  assert.deepEqual(admitted.map(each => each.class).sort(), ['cpu', 'cpu', 'gpu']);
});

test('3080 Ti with a learned 3 GB legacy cost and a 2.5 GB baseline: two gpu jobs', () => {
  const legacy = { vramMb: 3000, commitMb: 5000 };
  const queue = [job('gpu', { cost: legacy }), job('gpu', { cost: legacy }), job('gpu', { cost: legacy })];
  const admitted = fill(queue, { ...TI, idleVramMb: 2500 }, { ...TI_CAP, slots: { gpu: 3, cpu: 0 } });
  assert.equal(admitted.length, 2);
});

test('5090 with seeds: two gpu jobs', () => {
  const machine = { vramTotalMb: 32_607, idleVramMb: 2000, commitLimitMb: 128_000, idleCommitMb: 30_000 };
  const queue = [job('gpu'), job('gpu'), job('gpu')];
  const admitted = fill(queue, machine, { slots: { gpu: 3, cpu: 1 }, reserve: { vramMb: 4000, commitMb: 16_000 } });
  assert.equal(admitted.length, 2);
});

test('7900 XTX with 10 GB of foreign VRAM: no gpu job, but blender and cpu jobs start', () => {
  const machine = { vramTotalMb: 24_560, vramUsedMb: 10_000, idleVramMb: 10_000, foreignVramMb: 10_000, commitLimitMb: 15_360, commitUsedMb: 5000, idleCommitMb: 5000 };
  const cap = { slots: { gpu: 1, cpu: 1 }, reserve: { vramMb: 1500, commitMb: 3072 } };
  const linux = cls => job(cls, { cost: seedCost(cls, { os: 'linux' }) });
  const gpuOnly = fill([linux('gpu')], machine, cap);
  assert.equal(gpuOnly.length, 0, 'the gpu job waits, as the binary yield does today');
  const admitted = fill([linux('gpu'), linux('blender'), linux('cpu')], machine, cap);
  assert.deepEqual(admitted.map(each => each.class).sort(), ['blender', 'cpu']);
});

test('a job alone on the machine starts even when its strict seed does not fit (today\'s behaviour)', () => {
  const verdict = fits(job('gpu'), { ...TI, idleVramMb: 4000, now: 1 }, TI_CAP);
  assert.equal(verdict.ok, true);
  assert.equal(freeMemory({ ...TI, idleVramMb: 4000, running: [] }, TI_CAP).vramFreeMb, 12_288 - 4000 - 1843);
});

test('free memory takes the larger of live usage and baseline plus reserved costs', () => {
  const running = [{ cost: { vramMb: 3000, commitMb: 10_000 }, usage: { vramMb: 500, commitMb: 1000 } }];
  const reserved = freeMemory({ ...TI, idleVramMb: 2000, vramUsedMb: 2500, running }, { ...TI_CAP, maxVramPercent: 100 });
  assert.equal(reserved.vramFreeMb, 12_288 - 5000 - 1500, 'reserved cost wins while the job is still loading');
  const grown = [{ ...running[0], usage: { vramMb: 7000, commitMb: 1000 } }];
  const live = freeMemory({ ...TI, idleVramMb: 2000, vramUsedMb: 9000, running: grown }, { ...TI_CAP, maxVramPercent: 100 });
  assert.equal(live.vramFreeMb, 12_288 - 9000 - 1500, 'live usage wins once the job grew past its cost');
});

test('exclusive: drains the machine, blocks everything while it runs, never starts next to anything', () => {
  const bench = job('exclusive');
  const smoke = job('gpu', { cost: { vramMb: 100, commitMb: 100 } });
  const busy = { ...TI, now: 1e12, lastStartAt: 0, gpuQuietMs: 60_000, running: [{ ...job('gpu', { cost: { vramMb: 100, commitMb: 100 } }), slot: 'gpu' }] };
  const cap = { ...TI_CAP, slots: { gpu: 3, cpu: 2 }, staggerMs: 0 };
  const drained = pickNext([bench, smoke], busy, cap);
  assert.equal(drained.job, null);
  assert.equal(drained.drain, true, 'the smoke behind it does not backfill');
  assert.equal(fits(bench, busy, cap).ok, false);
  const running = { ...TI, now: 1e12, lastStartAt: 0, running: [{ ...bench, slot: 'gpu' }] };
  assert.match(fits(smoke, running, cap).reason, /exclusive job is running/);
  assert.match(fits(job('cpu'), running, cap).reason, /exclusive job is running/);
  const idle = { ...TI, now: 1e12, running: [] };
  assert.equal(fits(bench, { ...idle, gpuUtil: 3, gpuQuietMs: 12_000 }, cap).ok, true);
  assert.match(fits(bench, { ...idle, gpuUtil: 3, gpuQuietMs: 4000 }, cap).reason, /not quiet/);
  assert.match(fits(bench, { ...idle, foreignVramMb: 4000 }, cap).reason, /another process/);
  assert.match(fits(bench, idle, { ...cap, exclusiveOk: false }).reason, /does not take exclusive/);
  // A guard-requeued (solo) job behaves the same way.
  assert.equal(pickNext([{ ...smoke, solo: true }], busy, cap).drain, true);
});

test('ports: overlapping ports are refused, unknown ports start only on an empty machine', () => {
  const cap = { ...TI_CAP, slots: { gpu: 3, cpu: 0 }, staggerMs: 0 };
  const small = { vramMb: 100, commitMb: 100 };
  const machine = { ...TI, now: 1e12, lastStartAt: 0, running: [{ ...job('gpu', { cost: small, ports: [5564] }), slot: 'gpu' }] };
  assert.match(fits(job('gpu', { cost: small, ports: [5564, 5600] }), machine, cap).reason, /ports overlap/);
  assert.equal(fits(job('gpu', { cost: small, ports: [15_564] }), machine, cap).ok, true);
  assert.match(fits(job('gpu', { cost: small, ports: null }), machine, cap).reason, /ports unknown/);
  assert.equal(fits(job('gpu', { cost: small, ports: null }), { ...machine, running: [] }, cap).ok, true);
  assert.match(fits(job('gpu', { cost: small, ports: [6000], script: machine.running[0].script }), machine, cap).reason, /already running/);
});

test('stagger and plateau', () => {
  const cap = { ...TI_CAP, slots: { gpu: 3, cpu: 0 }, staggerMs: 45_000, plateauMb: 200 };
  const small = { vramMb: 100, commitMb: 100 };
  const machine = { ...TI, now: 100_000, running: [{ ...job('gpu', { cost: small }), slot: 'gpu' }] };
  const next = job('gpu', { cost: small });
  assert.match(fits(next, { ...machine, lastStartAt: 80_000, vramRiseMb: 900 }, cap).reason, /stagger/);
  assert.equal(fits(next, { ...machine, lastStartAt: 80_000, vramRiseMb: 120 }, cap).ok, true, 'plateaued after 20 s');
  assert.match(fits(next, { ...machine, lastStartAt: 95_000, vramRiseMb: 0 }, cap).reason, /stagger/, 'plateau needs 10 s first');
  assert.equal(fits(next, { ...machine, lastStartAt: 50_000, vramRiseMb: 900 }, cap).ok, true, 'stagger elapsed');
  assert.match(fits(next, { ...machine, lastStartAt: 0, pausedUntil: 160_000 }, cap).reason, /paused/);
  assert.match(fits(next, { ...machine, draining: true }, cap).reason, /draining/);
  assert.match(fits(next, { ...machine, updatePending: true }, cap).reason, /update pending/);
});

test('defaults keep today: one gpu slot, no cpu slot', () => {
  const machine = { ...TI, now: 1e12, lastStartAt: 0, running: [{ ...job('gpu'), slot: 'gpu' }] };
  assert.match(fits(job('cpu'), machine, { staggerMs: 0 }).reason, /no free/);
  assert.match(fits(job('gpu', { cost: { vramMb: 1, commitMb: 1 } }), machine, { staggerMs: 0 }).reason, /no free/);
  assert.equal(fits(job('cpu'), { ...machine, running: [] }, {}).ok, true);
});

test('choosing k for the trial from measured peaks', () => {
  assert.equal(costFromPeak(2000), 2800);
  assert.equal(costFromPeak(6000), 7500);
  const jobs = [{ id: 'a', cost: { vramMb: 3000, commitMb: 6000 } }, { id: 'b', cost: { vramMb: 2800, commitMb: 6000 } }, { id: 'c', cost: { vramMb: 4500, commitMb: 6000 } }];
  assert.deepEqual(chooseConcurrent(jobs, { vramBudgetMb: 12_288 - 1200 - 1500, commitBudgetMb: 30_000 }).map(each => each.id), ['b', 'a']);
  assert.equal(chooseConcurrent(jobs, { vramBudgetMb: 20_000, commitBudgetMb: 30_000 }).length, 3);
  assert.equal(chooseConcurrent(jobs, { vramBudgetMb: 20_000, commitBudgetMb: 30_000, maxK: 2 }).length, 2);
  assert.equal(chooseConcurrent(jobs, { vramBudgetMb: 20_000, commitBudgetMb: 7000 }).length, 1);
  assert.equal(SEEDS.gpu.win32.vramMb, 11_500);
});

test('memory another program takes after the baseline counts, while a running job still holds its full cost', () => {
  // Idle 1500 MB; job A costs 5000 MB but uses 1000 MB while loading; another program takes 3000 MB. Live: 5500 MB.
  const machine = { ...TI, idleVramMb: 1500, vramUsedMb: 5500, running: [{ id: 'A', class: 'gpu', cost: { vramMb: 5000, commitMb: 0 },
    usage: { vramMb: 1000, commitMb: 0 }, ports: [1], script: 'a', slot: 'gpu' }], now: 1e12, lastStartAt: 0 };
  const cap = { ...TI_CAP, slots: { gpu: 2, cpu: 0 }, maxVramPercent: 100, staggerMs: 0 };
  assert.equal(freeMemory(machine, cap).vramFreeMb, 12_288 - (4500 + 5000) - 1500);
  const verdict = fits(job('gpu', { cost: { vramMb: 4000, commitMb: 0 } }), machine, cap);
  assert.equal(verdict.ok, false, 'B (4000 MB) would put about 13.5 GB on a 12 GB card');
  // A job past its cost counts as what it uses.
  const grown = { ...machine, vramUsedMb: 9000, running: [{ ...machine.running[0], usage: { vramMb: 7500, commitMb: 0 } }] };
  assert.equal(freeMemory(grown, cap).vramFreeMb, 12_288 - (1500 + 7500) - 1500);
});

test('a head job that does not fit is backfilled past only for headWaitMs, then the machine drains for it', () => {
  const small = job('gpu', { cost: { vramMb: 1000, commitMb: 1000 } });
  const big = job('gpu', { cost: { vramMb: 9000, commitMb: 1000 }, queuedAt: 0 });
  const running = [{ ...job('gpu', { cost: { vramMb: 3000, commitMb: 1000 } }), slot: 'gpu', startedAt: 0 }];
  const machine = { ...TI, running, lastStartAt: 0, gpuQuietMs: 60_000 };
  const cap = { ...TI_CAP, slots: { gpu: 3, cpu: 0 }, staggerMs: 0, maxVramPercent: 100 };
  assert.equal(pickNext([big, small], { ...machine, now: 60_000 }, cap).job, small, 'backfill while the head is young');
  const late = pickNext([big, small], { ...machine, now: 300_000 }, cap);
  assert.equal(late.job, null);
  assert.equal(late.drain, true);
  assert.match(late.reason, /waited 300 s/);
  assert.equal(pickNext([{ ...big, queuedAt: undefined }, small], { ...machine, now: 1e12 }, cap).job, small, 'no queuedAt: never ages');
});
