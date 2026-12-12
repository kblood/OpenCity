// scripts/slot-batch.mjs with fake `node -e` jobs and an injected sampler: no Chrome, no GPU, no lock.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkManifest, concurrentCost, decide, pauseReason, runBatch } from '../scripts/slot-batch.mjs';
import { SlotPool } from '../scripts/lib/slot-pool.mjs';

delete process.env.OPENCITY_LOCK_ROOT;
const fresh = () => mkdtempSync(join(tmpdir(), 'slot-batch-'));
const HELD = { OPENCITY_LOCK_HELD: '1' };
const noSweep = () => [];

// A job that records when it ran, its slot and its temp folder, then sleeps `ms`.
const sleeper = (id, ms = 600) => ({ id, cost: { vramMb: 800, commitMb: 800 }, argv: ['node', '-e', `
  const fs = require('fs'); const path = require('path'); const t0 = Date.now(); const file = process.argv[1];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  setTimeout(() => fs.writeFileSync(file, JSON.stringify({ t0, t1: Date.now(), slot: process.env.OPENCITY_SLOT, tmp: process.env.TMP,
    tmpExists: fs.existsSync(process.env.TMP) })), ${ms});`, `{out}/${id}.json`] });

// An idle machine: 12 GB VRAM, 1 GB used, 60 GB free commit. `when(roots)` may override per tick.
const fakeSampler = (when = () => ({})) => roots => ({ t: Date.now(), vramUsedMb: 1000, vramTotalMb: 12_288, gpuUtil: 0, commitUsedMb: 40_000,
  commitLimitMb: 100_000, commitFreeMb: 60_000, procs: [], gpu: new Map(), ...when(roots) });

const options = (root, extra = {}) => ({ root, env: HELD, out: join(root, 'batch'), build: 'none', baselineMs: 200, intervalMs: 50, staggerMs: 0,
  costs: join(root, 'costs.json'), slots: 3, jobCapMin: 1, ...extra });
const readRun = (root, phase, id) => JSON.parse(readFileSync(join(root, 'batch', phase, `${id}.json`), 'utf8'));
const overlaps = runs => runs.some((a, i) => runs.some((b, j) => i !== j && a.t0 < b.t1 && b.t0 < a.t1));

test('refuses to start outside the lock', async () => {
  const root = fresh();
  await assert.rejects(runBatch({ ...options(root), env: {}, manifest: { jobs: [sleeper('a')] } }, { sampleOnce: fakeSampler(), sweep: noSweep }), /only under the lock/);
  rmSync(root, { recursive: true, force: true });
});

test('duplicate ids, scripts and out dirs are refused', () => {
  assert.throws(() => checkManifest({ jobs: [sleeper('a'), sleeper('a')] }), /duplicate job id/);
  assert.throws(() => checkManifest({ jobs: [{ id: 'a', argv: ['node', 'scripts/r1-player-smoke.mjs'] }, { id: 'b', argv: ['node', 'scripts/r1-player-smoke.mjs', '--x'] }] }),
    /same script/);
  assert.throws(() => checkManifest({ jobs: [{ id: 'a', argv: ['node', 'scripts/x.mjs', '--out={out}/r'] }, { id: 'b', argv: ['node', 'scripts/y.mjs', '--out={out}/r/'] }] }),
    /same out dir/);
  assert.throws(() => checkManifest({ jobs: [] }), /no jobs/);
});

test('serial phases run one at a time, the concurrent phase overlaps; k from the serial peaks; temp folders and slots', async () => {
  const root = fresh();
  const report = await runBatch({ ...options(root), manifest: { jobs: [sleeper('a'), sleeper('b'), sleeper('c')] } }, { sampleOnce: fakeSampler(), sweep: noSweep, log: () => {} });
  assert.deepEqual(report.phases.map(phase => [phase.name, phase.skipped]), [['s1', null], ['c1', null], ['s2', null]]);
  assert.equal(report.k, 3, 'three 800 MB costs fit 12 GB');
  const s1 = ['a', 'b', 'c'].map(id => readRun(root, 's1', id));
  const c1 = ['a', 'b', 'c'].map(id => readRun(root, 'c1', id));
  assert.equal(overlaps(s1), false);
  assert.equal(overlaps(c1), true);
  assert.deepEqual(s1.map(run => run.slot), ['0', '0', '0']);
  assert.deepEqual(c1.map(run => run.slot).sort(), ['0', '1', '2'], 'each concurrent job in its own slot');
  assert.ok(c1.every(run => run.tmpExists && run.tmp.includes('.build-tmp')), 'own temp folder per job');
  assert.equal(new Set(c1.map(run => run.tmp)).size, 3);
  assert.deepEqual(readdirSync(join(root, '.build-tmp')), [], 'temp folders removed after each job');
  const conc = report.phases[1].jobs;
  assert.ok(conc.every(job => job.concurrentWith.length >= 1));
  for (const job of conc) for (const other of job.concurrentWith) assert.ok(conc.find(each => each.id === other).concurrentWith.includes(job.id), 'symmetric');
  assert.ok(report.phases[0].jobs.every(job => job.ranAlone));
  assert.ok(existsSync(join(root, 'batch', 'slot-batch.json')));
  assert.ok(readFileSync(join(root, 'batch', 'samples.ndjson'), 'utf8').length > 0);
  assert.ok(['GO', 'NO-GO', 'CPU-BOUND'].includes(report.decision.verdict));
  rmSync(root, { recursive: true, force: true });
});

test('k < 2 is recorded as "does not fit" and the batch stops there', async () => {
  const root = fresh();
  // 25 GB free commit - 24 GB reserve leaves 1 GB: one 800 MB job fits, two do not.
  const report = await runBatch({ ...options(root), manifest: { jobs: [sleeper('a', 100), sleeper('b', 100)] } },
    { sampleOnce: fakeSampler(() => ({ commitFreeMb: 25_000 })), sweep: noSweep, log: () => {} });
  assert.equal(report.k, 1);
  assert.equal(report.phases[1].skipped, 'does not fit (k < 2)');
  assert.equal(report.phases[2].skipped, 'stopped');
  assert.equal(report.decision.verdict, 'DOES-NOT-FIT');
  rmSync(root, { recursive: true, force: true });
});

test('the hold cap skips the phases that would run past it', async () => {
  const root = fresh();
  // Hold 6 s, no start with under 2.6 s left, a sleeps 3.5 s: a starts and fits with seconds to spare however slow the
  // machine is (it used to be 2 s against 2.4 s and failed under a loaded full suite), b never starts after it, the
  // concurrent phase cannot fit a 3.5 s run, and the second serial phase (elapsed + 3.5 s makespan) passes the cap.
  const report = await runBatch({ ...options(root), maxHoldMin: 0.1, minStartMs: 2600, manifest: { jobs: [sleeper('a', 3500), sleeper('b', 900)] } },
    { sampleOnce: fakeSampler(), sweep: noSweep, log: () => {} });
  assert.equal(report.phases[0].skipped, null);
  assert.equal(report.phases[0].jobs[0].code, 0);
  assert.match(report.phases[0].jobs[1].skipped, /hold cap/, 'no job starts once the hold (build and baseline included) has run out');
  assert.match(report.phases[1].skipped, /hold cap/);
  assert.match(report.phases[2].skipped, /hold cap/);
  rmSync(root, { recursive: true, force: true });
});

test('exclusive entries run alone in the concurrent phase', async () => {
  const root = fresh();
  const report = await runBatch({ ...options(root), phases: ['concurrent'], manifest: { jobs: [sleeper('a', 500), { ...sleeper('x', 500), exclusive: true }, sleeper('b', 500)] } },
    { sampleOnce: fakeSampler(), sweep: noSweep, log: () => {} });
  const runs = Object.fromEntries(['a', 'b', 'x'].map(id => [id, readRun(root, 'c1', id)]));
  assert.equal(overlaps([runs.x, runs.a]) || overlaps([runs.x, runs.b]), false, 'x shares the machine with nobody');
  assert.deepEqual(report.phases[0].jobs.find(job => job.id === 'x').concurrentWith, []);
  rmSync(root, { recursive: true, force: true });
});

test('a guard breach stops the youngest job by its own tree, ends the phase, and spares a process outside the tree', async () => {
  const root = fresh();
  const outsider = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { windowsHide: true, stdio: 'ignore' });
  try {
    // Free commit falls under the concurrent floor once two job trees are tracked.
    const report = await runBatch({ ...options(root), phases: ['concurrent'], slots: 2,
      manifest: { jobs: [sleeper('a', 4000), sleeper('b', 4000), sleeper('c', 300)] } },
    { sampleOnce: fakeSampler(roots => (roots.length >= 2 ? { commitFreeMb: 10_000 } : {})), sweep: noSweep, log: () => {} });
    const jobs = Object.fromEntries(report.phases[0].jobs.map(job => [job.id, job]));
    assert.equal(report.guard.length, 1);
    assert.equal(report.guard[0].victim, 'b', 'the youngest');
    assert.equal(jobs.b.code, 137);
    assert.match(jobs.b.guard.reason, /free commit/);
    assert.equal(jobs.a.code, 0, 'the older job finishes');
    assert.equal(jobs.c.skipped, 'guard trip ended the phase');
    assert.equal(outsider.exitCode, null, 'a process outside the job trees survives');
    assert.doesNotThrow(() => process.kill(outsider.pid, 0));
  } finally {
    outsider.kill();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the pool stops every recorded child tree when the host goes down', async () => {
  const root = fresh();
  const pool = new SlotPool({ tempBase: root, sweep: noSweep, guard: null });
  const handle = pool.start({ id: 'long', argv: ['node', '-e', 'setTimeout(() => {}, 60000)'], cwd: root, slot: 1 });
  const outsider = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { windowsHide: true, stdio: 'ignore' });
  pool.killAllSync('test');
  const result = await handle.done;
  assert.notEqual(result.code, 0);
  assert.equal(outsider.exitCode, null);
  outsider.kill();
  rmSync(root, { recursive: true, force: true });
});

test('decide: GO, CPU-BOUND and NO-GO from phase figures', () => {
  const job = (id, code, wallMs, extra = {}) => ({ id, code, wallMs, peaks: { sharedMb: 100 }, ...extra });
  const machine = (extra = {}) => ({ peakVramMb: 9000, minCommitFreeMb: 40_000, peakSharedMb: 300, cpuCoresMean: 3, ...extra });
  const report = (conc = {}, guard = []) => ({ k: 3, guard, phases: [
    { kind: 'serial', makespanMs: 300_000, jobs: [job('a', 0, 100_000), job('b', 1, 100_000), job('c', 0, 100_000)], machine: machine() },
    { kind: 'concurrent', makespanMs: 200_000, jobs: [job('a', 0, 150_000), job('b', 1, 160_000), job('c', 0, 170_000)], machine: machine(), ...conc },
    { kind: 'serial', makespanMs: 300_000, jobs: [job('a', 0, 100_000), job('b', 1, 100_000), job('c', 0, 100_000)], machine: machine() },
  ] });
  assert.equal(decide(report()).verdict, 'GO');
  assert.equal(decide(report()).speedup, 1.5);
  assert.equal(decide(report({ makespanMs: 280_000, machine: machine({ cpuCoresMean: 7.5 }) }), { cpuCapCores: 8 }).verdict, 'CPU-BOUND');
  assert.equal(decide(report({ makespanMs: 280_000, machine: machine({ cpuCoresMean: 2 }) }), { cpuCapCores: 8 }).verdict, 'NO-GO');
  assert.equal(decide(report({ machine: machine({ peakVramMb: 11_000 }) })).verdict, 'NO-GO');
  assert.equal(decide(report({ machine: machine({ peakSharedMb: 900 }) })).verdict, 'NO-GO');
  assert.equal(decide(report({ machine: machine({ minCommitFreeMb: 20_000 }) })).verdict, 'NO-GO');
  assert.equal(decide(report({}, [{ reason: 'x' }])).verdict, 'NO-GO');
  const mismatch = report({ jobs: [job('a', 1, 150_000), job('b', 1, 160_000), job('c', 0, 170_000)] });
  assert.deepEqual(decide(mismatch).mismatched, ['a']);
  assert.equal(decide({ k: 1, guard: [], phases: [] }).verdict, 'DOES-NOT-FIT');
  assert.equal(decide({ k: null, guard: [], phases: [{ kind: 'serial', makespanMs: 1, jobs: [] }] }).verdict, 'INCOMPLETE');
});

test('the concurrent cost comes from a serial run only when that run was a full, clean load', () => {
  const job = { seedCost: { vramMb: 11_500, commitMb: 20_000, source: 'seed' } };
  const peaks = { vramMb: 3000, commitMb: 6000, samples: 20 };
  assert.deepEqual(concurrentCost(job, { code: 0, peaks }), { vramMb: 3800, commitMb: 7500, source: 'serial peak' });
  for (const bad of [{ code: 1, peaks }, { code: 0, peaks: { ...peaks, samples: 0 } }, { code: 137, peaks, guard: { reason: 'x' } },
    { code: 124, peaks, capped: true }, undefined]) {
    const cost = concurrentCost(job, bad);
    assert.deepEqual([cost.vramMb, cost.commitMb], [11_500, 20_000], JSON.stringify(bad));
  }
});

test('refuses to run as a farm job; PAUSE holds new starts', async () => {
  const root = fresh();
  await assert.rejects(runBatch({ ...options(root), env: { ...HELD, OPENCITY_FARM_JOB: 'j1' }, manifest: { jobs: [sleeper('a')] } },
    { sampleOnce: fakeSampler(), sweep: noSweep }), /farm job/);
  const file = join(root, 'PAUSE');
  writeFileSync(file, JSON.stringify({ by: 'bench', until: new Date(Date.now() + 60_000).toISOString() }));
  assert.match(pauseReason(file), /paused by bench/);
  writeFileSync(file, JSON.stringify({ until: new Date(Date.now() - 1000).toISOString() }));
  assert.equal(pauseReason(file), null, 'a lapsed pause');
  assert.equal(pauseReason(join(root, 'none')), null);
  let pausedFor = 2;
  const t0 = Date.now();
  const report = await runBatch({ ...options(root), phases: ['serial'], manifest: { jobs: [sleeper('a', 100)] } },
    { sampleOnce: fakeSampler(), sweep: noSweep, log: () => {}, pauseReason: () => (pausedFor-- > 0 ? 'paused by test' : null) });
  assert.equal(report.phases[0].jobs[0].code, 0);
  assert.ok(Date.now() - t0 >= 400, 'waited out the pause');
  rmSync(root, { recursive: true, force: true });
});

test('the pool drops OPENCITY_SMOKE_PORT, so slots never share one fixed port', async () => {
  const root = fresh();
  const pool = new SlotPool({ tempBase: root, sweep: noSweep, guard: null });
  const out = join(root, 'port.json');
  const handle = pool.start({ id: 'p', argv: ['node', '-e', `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.env.OPENCITY_SMOKE_PORT ?? null))`],
    cwd: root, slot: 1, env: { OPENCITY_SMOKE_PORT: '5564' } });
  await handle.done;
  assert.equal(JSON.parse(readFileSync(out, 'utf8')), null);
  rmSync(root, { recursive: true, force: true });
});
