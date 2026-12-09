import assert from 'node:assert/strict';
import test from 'node:test';
import {
  guardCheck, jobUsage, MachineTracker, parseFdinfo, parseGpuProcessMemory, parseLinuxMeminfo, parseNvidiaSmi, parseOs, parseProcesses,
  PeakTracker, startSampler, windowsSample,
} from '../scripts/lib/peaks.mjs';

const MB = 1024 * 1024;

test('nvidia-smi CSV', () => {
  assert.deepEqual(parseNvidiaSmi('10879, 12288, 4\r\n'), { vramUsedMb: 10_879, vramTotalMb: 12_288, gpuUtil: 4 });
  assert.deepEqual(parseNvidiaSmi('10879, 12288, 4;500, 8192, 0'), { vramUsedMb: 10_879, vramTotalMb: 12_288, gpuUtil: 4 }, 'first GPU');
  assert.deepEqual(parseNvidiaSmi(''), { vramUsedMb: null, vramTotalMb: null, gpuUtil: null });
  assert.equal(parseNvidiaSmi('[N/A], 12288, 3').vramUsedMb, null);
});

test('CIM fixtures: commit, processes, GPU process memory', () => {
  assert.deepEqual(parseOs({ commitTotalKb: 115_233_792, commitFreeKb: 35_289_088, ramTotalKb: 67_000_000, ramFreeKb: 20_480_000 }),
    { commitLimitMb: 112_533, commitFreeMb: 34_462, commitUsedMb: 78_071, ramTotalMb: 65_430, ramAvailableMb: 20_000 });
  const procs = parseProcesses(`100,4,1700000000000,${512 * MB},50000000;200,100,1700000001000,${1024 * MB},10000;bad;300,200,0,0,0`);
  assert.deepEqual(procs[0], { pid: 100, ppid: 4, started: 1_700_000_000_000, privateMb: 512, cpuMs: 5000 });
  assert.equal(procs.length, 3);
  const gpu = parseGpuProcessMemory(`pid_200_luid_0x00000000_0x0000D2B1_phys_0,${2048 * MB},${64 * MB};pid_200_luid_0x00000000_0x0000AAAA_phys_0,${MB},0;`
    + `pid_300_luid_0x00000000_0x0000D2B1_phys_0,${300 * MB},${700 * MB};_Total,1,1`);
  assert.deepEqual(gpu.get(200), { dedicatedMb: 2049, sharedMb: 64 });
  assert.deepEqual(gpu.get(300), { dedicatedMb: 300, sharedMb: 700 });
  assert.equal(gpu.size, 2);
  const line = JSON.stringify({ t: 5, smi: '9000, 12288, 50', commitTotalKb: 1024 * 100_000, commitFreeKb: 1024 * 40_000, procs: '1,0,0,0,0', gpu: '' });
  const sample = windowsSample(line);
  assert.equal(sample.vramUsedMb, 9000);
  assert.equal(sample.commitFreeMb, 40_000);
  assert.equal(sample.procs.length, 1);
});

test('Linux: meminfo and fdinfo (each drm client counted once)', () => {
  const meminfo = 'MemTotal:       15728640 kB\nMemAvailable:    8388608 kB\nSwapTotal:       2097152 kB\nSwapFree:        1048576 kB\nCommitLimit:    9961472 kB\nCommitted_AS:   7340032 kB\n';
  assert.deepEqual(parseLinuxMeminfo(meminfo), { ramTotalMb: 15_360, ramAvailableMb: 8192, commitLimitMb: 9728, commitUsedMb: 7168, swapUsedMb: 1024 });
  const fd = (client, kib) => `pos:\t0\nflags:\t02100002\ndrm-driver:\tamdgpu\ndrm-client-id:\t${client}\ndrm-memory-vram:\t${kib} KiB\ndrm-memory-gtt:\t2048 KiB\n`;
  assert.equal(parseFdinfo([fd(7, 1024 * 1024), fd(7, 1024 * 1024), fd(9, 512 * 1024), 'pos: 0\n']), 1536);
  assert.equal(parseFdinfo(['drm-memory-vram: 300 MiB\n']), 300);
});

const PROCS = [
  { pid: 10, ppid: 1, started: 1000, privateMb: 100, cpuMs: 10 }, //            the host
  { pid: 20, ppid: 10, started: 2000, privateMb: 200, cpuMs: 1000 }, //          job A
  { pid: 21, ppid: 20, started: 2100, privateMb: 4000, cpuMs: 5000 }, //         A's chrome
  { pid: 30, ppid: 10, started: 3000, privateMb: 300, cpuMs: 2000 }, //          job B
  { pid: 31, ppid: 30, started: 3100, privateMb: 9000, cpuMs: 8000 }, //         B's chrome
  { pid: 32, ppid: 30, started: 500, privateMb: 777, cpuMs: 0 }, //              a recycled pid under B: older than B, not B's
  { pid: 40, ppid: 1, started: 2500, privateMb: 50_000, cpuMs: 0 }, //           unrelated
];
const GPU = new Map([[21, { dedicatedMb: 2500, sharedMb: 100 }], [31, { dedicatedMb: 5000, sharedMb: 2500 }], [40, { dedicatedMb: 3000, sharedMb: 0 }]]);
const sample = (extra = {}) => ({ t: 10_000, vramUsedMb: 9000, vramTotalMb: 12_288, commitFreeMb: 40_000, procs: PROCS, gpu: GPU, ...extra });

test('tree attribution: a job owns its descendants started after it, nothing else', () => {
  const a = jobUsage(sample(), 20, 2000);
  assert.deepEqual(a.pids.sort(), [20, 21]);
  assert.deepEqual([a.vramMb, a.sharedMb, a.commitMb], [2500, 100, 4200]);
  const b = jobUsage(sample(), 30, 3000);
  assert.deepEqual(b.pids.sort(), [30, 31]);
  assert.equal(b.commitMb, 9300);
  const tracker = new PeakTracker(30, 3000);
  tracker.add(sample());
  tracker.add(sample({ gpu: new Map([[31, { dedicatedMb: 1000, sharedMb: 0 }]]) }));
  assert.deepEqual(tracker.peaks, { vramMb: 5000, sharedMb: 2500, commitMb: 9300, samples: 2 });
});

const running = s => [
  { id: 'A', class: 'gpu', startedAt: 2000, usage: jobUsage(s, 20, 2000) },
  { id: 'B', class: 'gpu', startedAt: 3000, usage: jobUsage(s, 30, 3000) },
];

test('a breach stops the youngest non-exclusive job', () => {
  const spill = sample();
  const breach = guardCheck(spill, running(spill), { gpuSharedMaxMb: 2048 }, { platform: 'win32' });
  assert.match(breach.reason, /shared usage 2600 MB/);
  assert.equal(breach.victim, 'B');
  const lowCommit = sample({ gpu: new Map(), commitFreeMb: 14_000 });
  assert.equal(guardCheck(lowCommit, running(lowCommit), { commitFreeMinMb: 16_000 }, { platform: 'win32' }).victim, 'B');
  assert.equal(guardCheck(lowCommit, running(lowCommit), { commitFreeMinMb: 12_000 }, { platform: 'win32' }), null);
  const headroom = sample({ gpu: new Map(), vramUsedMb: 12_100 });
  assert.match(guardCheck(headroom, running(headroom), {}, { platform: 'win32' }).reason, /headroom/);
  // An exclusive job is never the victim while a shareable one runs (it should not be sharing at all, but be safe).
  const jobs = running(spill).map(job => (job.id === 'B' ? { ...job, class: 'exclusive' } : job));
  assert.equal(guardCheck(spill, jobs, {}, { platform: 'win32' }).victim, 'A');
});

test('a job alone is stopped only at the solo floors', () => {
  const alone = s => running(s).slice(1);
  // Spill and the concurrent commit floor do not stop a solo job.
  assert.equal(guardCheck(sample({ commitFreeMb: 9000 }), alone(sample()), { commitFreeMinMb: 16_000 }, { platform: 'win32' }), null);
  assert.equal(guardCheck(sample({ vramUsedMb: 12_200 }), alone(sample()), {}, { platform: 'win32' }), null);
  // Below the solo commit floor it is.
  assert.equal(guardCheck(sample({ commitFreeMb: 5000 }), alone(sample()), {}, { platform: 'win32' }).victim, 'B');
  // One process of the job past 32 GB private (C16's Chrome GPU process hit 41 GB).
  const c16 = sample({ procs: PROCS.map(proc => (proc.pid === 31 ? { ...proc, privateMb: 41_000 } : proc)) });
  assert.match(guardCheck(c16, alone(c16), {}, { platform: 'win32' }).reason, /process 31 of B holds 41000 MB/);
  // An unrelated process that large is not the job's business.
  assert.equal(guardCheck(sample(), [running(sample())[0]], {}, { platform: 'win32' }), null);
  // Linux: MemAvailable and the VRAM % rule (the Mint hang).
  const mint = sample({ ramAvailableMb: 1200, commitFreeMb: null });
  assert.match(guardCheck(mint, alone(mint), {}, { platform: 'linux' }).reason, /MemAvailable 1200/);
  const vram = sample({ vramUsedMb: 22_000, vramTotalMb: 24_560, commitFreeMb: null });
  assert.match(guardCheck(vram, alone(vram), {}, { platform: 'linux' }).reason, /over 85 %/);
});

test('machine tracker: peak VRAM, lowest free commit, CPU cores of the job trees', () => {
  const machine = new MachineTracker({ coreCount: 16 });
  machine.add({ t: 0, vramUsedMb: 5000, commitFreeMb: 40_000 }, [{ cpuMs: 0, sharedMb: 10 }]);
  machine.add({ t: 1000, vramUsedMb: 9000, commitFreeMb: 31_000 }, [{ cpuMs: 4000, sharedMb: 100 }, { cpuMs: 2000, sharedMb: 50 }]);
  machine.add({ t: 2000, vramUsedMb: 7000, commitFreeMb: 35_000 }, [{ cpuMs: 8000, sharedMb: 0 }, { cpuMs: 4000, sharedMb: 0 }]);
  assert.deepEqual(machine.summary, { peakVramMb: 9000, minCommitFreeMb: 31_000, peakSharedMb: 150, cpuCoresPeak: 6, cpuCoresMean: 6, coreCount: 16 });
});

test('the sampler with an injected source: ticks, tracks roots, stops, survives errors', async () => {
  const seen = [];
  let calls = 0;
  const errors = [];
  const sampler = startSampler({ intervalMs: 10, onError: error => errors.push(error.message), sampleOnce: roots => {
    calls += 1;
    if (calls === 2) throw new Error('flaky');
    return { t: calls, roots };
  }, onSample: s => seen.push(s) });
  sampler.track(42, 7);
  await new Promise(done => setTimeout(done, 80));
  sampler.stop();
  const after = calls;
  await new Promise(done => setTimeout(done, 40));
  assert.equal(calls, after, 'no ticks after stop');
  assert.ok(seen.length >= 2);
  assert.deepEqual(seen.at(-1).roots, [{ pid: 42, since: 7 }]);
  assert.deepEqual(errors, ['flaky']);
  assert.equal(sampler.latest(), seen.at(-1));
});

test('the guard stops the job that owns the offending process, not the youngest, and never one already stopping', () => {
  // Older job A's Chrome (21) grows past 32 GB while B runs too: A is the victim.
  const c16 = sample({ procs: PROCS.map(proc => (proc.pid === 21 ? { ...proc, privateMb: 41_000 } : proc)) });
  const jobs = running(c16);
  const breach = guardCheck(c16, jobs, {}, { platform: 'win32' });
  assert.equal(breach.victim, 'A');
  assert.match(breach.reason, /process 21 of A holds 41000 MB/);
  // A spill: the job with the most shared usage (A: 2400 MB) goes, even when it is the older one.
  const spill = sample({ gpu: new Map([[21, { dedicatedMb: 2500, sharedMb: 2400 }], [31, { dedicatedMb: 5000, sharedMb: 100 }]]) });
  assert.equal(guardCheck(spill, running(spill), {}, { platform: 'win32' }).victim, 'A');
  // B is already being stopped (its exit is pending): a fresh breach names A, and with nobody else left nothing is named.
  const lowCommit = sample({ gpu: new Map(), commitFreeMb: 10_000 });
  const stopping = running(lowCommit).map(job => (job.id === 'B' ? { ...job, stopping: true } : job));
  assert.equal(guardCheck(lowCommit, stopping, {}, { platform: 'win32' }).victim, 'A');
  assert.equal(guardCheck(lowCommit, stopping.map(job => ({ ...job, stopping: true })), {}, { platform: 'win32' }), null);
});

test('the tracker remembers the pids its tree had while the root lived (the sweep scope)', () => {
  const tracker = new PeakTracker(30, 3000);
  tracker.add(sample());
  assert.deepEqual([...tracker.seen].sort(), [30, 31]);
  // The root's pid recycled by a process started long after the job: nothing new is remembered.
  tracker.add(sample({ procs: [...PROCS.filter(proc => proc.pid !== 30), { pid: 30, ppid: 1, started: 60_000, privateMb: 1, cpuMs: 0 },
    { pid: 33, ppid: 30, started: 61_000, privateMb: 1, cpuMs: 0 }] }));
  assert.deepEqual([...tracker.seen].sort(), [30, 31]);
});
