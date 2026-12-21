// scripts/lib/job-hygiene.mjs: the temp folder and the post-exit sweep every local job gets (gpu-run --local,
// with-build-lock, the slot pool).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pruneTempDirs, runHygienic, runsSlotBatch, shouldMeasure, stopTree, sweepLeftovers, timeoutSeconds } from '../scripts/lib/job-hygiene.mjs';
import { hiddenStepsCommand } from '../scripts/lib/hidden-steps.mjs';
import { parseArgs } from '../scripts/gpu-run.mjs';

delete process.env.OPENCITY_LOCK_ROOT;
const fresh = () => mkdtempSync(join(tmpdir(), 'job-hygiene-'));
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

test('sweepLeftovers stops only the descendants of the recorded pid started after it', () => {
  const procs = [
    { pid: 50, ppid: 1, started: 10_000 }, //    the job (already exited)
    { pid: 51, ppid: 50, started: 15_000 }, //   its chrome, orphaned
    { pid: 52, ppid: 51, started: 16_000 }, //   chrome's gpu process
    { pid: 53, ppid: 50, started: 1000 }, //     a recycled pid: older than the job
    { pid: 60, ppid: 1, started: 15_000 }, //    a neighbour
  ];
  const stopped = [];
  const result = sweepLeftovers(50, 10_000, { list: () => procs, stop: pid => stopped.push(pid), exempt: [52] });
  assert.deepEqual(result.sort(), [51]);
  assert.deepEqual(stopped, [51]);
  assert.deepEqual(sweepLeftovers(0, 0, { list: () => procs, stop: () => assert.fail() }), []);
  assert.deepEqual(sweepLeftovers(50, 0, { list: () => { throw new Error('no ps'); }, stop: () => assert.fail() }), []);
});

test('pruneTempDirs deletes only old job temp folders', () => {
  const base = fresh();
  mkdirSync(join(base, '.build-tmp', 'old'), { recursive: true });
  mkdirSync(join(base, '.build-tmp', 'new'), { recursive: true });
  const old = new Date(Date.now() - 2 * 24 * 3600_000);
  utimesSync(join(base, '.build-tmp', 'old'), old, old);
  assert.equal(pruneTempDirs(base), 1);
  assert.deepEqual(readdirSync(join(base, '.build-tmp')), ['new']);
  rmSync(base, { recursive: true, force: true });
});

test('runHygienic: own TMP, removed afterwards; leftovers swept before release()', async () => {
  const base = fresh();
  const order = [];
  const release = () => order.push('release');
  release.adopt = child => order.push(`adopt ${child.pid}`);
  const report = join(base, 'tmp.json');
  const { code, leftovers } = await runHygienic([process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(report)}, JSON.stringify({ tmp: process.env.TMP, temp: process.env.TEMP }))`],
    { cwd: base, lockRoot: base, id: 'jtest', release, sweep: (pid, since) => { order.push('sweep'); return []; }, log: () => {} });
  assert.equal(code, 0);
  assert.equal(leftovers, 0);
  const seen = JSON.parse(readFileSync(report, 'utf8'));
  assert.equal(seen.tmp, join(base, '.build-tmp', 'jtest'));
  assert.equal(seen.temp, seen.tmp);
  assert.equal(existsSync(seen.tmp), false, 'the temp folder is gone');
  assert.match(order[0], /^adopt \d+$/);
  assert.deepEqual(order.slice(1), ['sweep', 'release'], 'the sweep runs before the lock is released');
  rmSync(base, { recursive: true, force: true });
});

test('runHygienic stops an orphan the command left behind, and nothing else', { skip: process.platform !== 'win32' && 'orphans re-parent on Linux; the farm step sweep covers them' }, async () => {
  const base = fresh();
  const pidFile = join(base, 'orphan.pid');
  const outsider = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { windowsHide: true, stdio: 'ignore' });
  try {
    // The command starts a detached grandchild and exits at once: the grandchild is an orphan with our child as ppid.
    const script = `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
      require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); c.unref();`;
    let aliveAtRelease = null;
    const release = () => { aliveAtRelease = alive(Number(readFileSync(pidFile, 'utf8'))); };
    const { code, leftovers } = await runHygienic([process.execPath, '-e', script], { cwd: base, lockRoot: base, release, log: () => {} });
    assert.equal(code, 0);
    assert.equal(leftovers, 1);
    assert.equal(aliveAtRelease, false, 'the orphan was gone before the lock was released');
    assert.equal(alive(outsider.pid), true, 'a process outside the job survives');
  } finally {
    outsider.kill();
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('sweepLeftovers with `seen`: only pids the job was seen with, and what descends from them (pid reuse)', () => {
  const procs = [
    { pid: 50, ppid: 1, started: 30_000 }, //    the job's pid, recycled by a new process after the job exited
    { pid: 51, ppid: 50, started: 15_000 }, //   the job's orphaned chrome (seen while the job ran)
    { pid: 52, ppid: 51, started: 16_000 }, //   chrome's gpu process (started after the last sample)
    { pid: 55, ppid: 50, started: 31_000 }, //   a child of the recycled process: not the job's
    { pid: 56, ppid: 55, started: 31_500 }, //   and its child
  ];
  const stopped = [];
  const result = sweepLeftovers(50, 10_000, { list: () => procs, stop: pid => stopped.push(pid), seen: new Set([50, 51]) });
  assert.deepEqual(result.sort(), [51, 52]);
  assert.deepEqual(sweepLeftovers(50, 10_000, { list: () => procs, stop: () => {}, seen: new Set([50, 51]), exempt: [51, 52] }), []);
  assert.deepEqual(sweepLeftovers(50, 10_000, { list: () => procs, stop: () => {} }).sort(), [51, 52, 55, 56], 'without seen: the old scope');
});

test('who is measured and guarded: holders of the lock, not exclusive jobs, not slot-batch, not with OPENCITY_PEAKS=0', () => {
  const smoke = ['node', 'scripts/gate-smoke.mjs'];
  assert.equal(shouldMeasure(smoke, { cls: 'gpu', env: {} }), true);
  assert.equal(shouldMeasure(smoke, { cls: 'exclusive', env: {} }), false, 'a bench never shares the CPU with the sampler');
  assert.equal(shouldMeasure(smoke, { cls: 'gpu', env: { OPENCITY_LOCK_HELD: '1' } }), false);
  assert.equal(shouldMeasure(smoke, { cls: 'gpu', env: { OPENCITY_FARM_JOB: 'j1' } }), false);
  assert.equal(shouldMeasure(smoke, { cls: 'gpu', env: { OPENCITY_PEAKS: '0' } }), false);
  assert.equal(runsSlotBatch(['node', 'scripts\\slot-batch.mjs', '--x']), true);
  assert.equal(shouldMeasure(['node', 'scripts/slot-batch.mjs'], { cls: 'gpu', env: {} }), false);
});

test('runHygienic with measure: the solo guard stops the job past its floor (exit 137)', async () => {
  const root = fresh();
  const stopped = [];
  let tick = null;
  const sampler = ({ onSample }) => { tick = onSample; return { pid: null, track() {}, stop() {} }; };
  const run = runHygienic([process.execPath, '-e', 'setTimeout(() => {}, 1500)'], { cwd: root, lockRoot: root, measure: true, cls: 'gpu', log: () => {},
    sampler, sweep: () => [], stdio: 'ignore', platform: 'win32',
    stop: pid => { stopped.push(pid); try { process.kill(pid); } catch { /* gone */ } } });
  await new Promise(done => setTimeout(done, 300));
  tick({ t: Date.now(), commitFreeMb: 4000, procs: [], gpu: new Map() });
  const result = await run;
  assert.equal(result.code, 137);
  assert.match(result.guard.reason, /free commit 4000 MB/);
  assert.equal(stopped.length, 1);
  rmSync(root, { recursive: true, force: true });
});

test('stopTree: the root and its descendants started after it, top-down, repeated for late children; never a recycled pid', () => {
  let procs = [
    { pid: 70, ppid: 1, started: 10_000 }, //    the job (hidden-steps)
    { pid: 71, ppid: 70, started: 11_000 }, //   private-desktop.ps1
    { pid: 72, ppid: 71, started: 12_000 }, //   the player on the private desktop
    { pid: 73, ppid: 70, started: 1000 }, //     a recycled pid: older than the job
    { pid: 80, ppid: 1, started: 11_000 }, //    a neighbour
  ];
  const killed = [];
  const kill = pid => {
    killed.push(pid);
    if (pid === 72) procs = [...procs, { pid: 74, ppid: 72, started: 13_000 }]; // started while the tree was being stopped
  };
  assert.deepEqual(stopTree(70, 10_000, { list: () => procs, kill }), [70, 71, 72, 74]);
  assert.deepEqual(killed, [70, 71, 72, 74]);
  assert.deepEqual(stopTree(70, 10_000, { list: () => procs, kill: () => {}, exempt: [71] }), [70, 72, 74]);
  assert.deepEqual(stopTree(70, 10_000, { list: () => { throw new Error('no ps'); }, kill: () => {} }), [70], 'no process list: still the root');
  let calls = 0;
  const flaky = () => (calls++ ? procs : []); // the first query failed (listProcesses gives []): the next pass finds the tree
  assert.deepEqual(stopTree(70, 10_000, { list: flaky, kill: () => {} }), [70, 71, 72, 74]);
  assert.deepEqual(stopTree(0, 0, { list: () => procs, kill: () => assert.fail() }), []);
});

test('gpu-run --timeout: both spellings parse, bad values are refused, unknown options are reported', () => {
  assert.equal(timeoutSeconds('1800'), 1800);
  assert.equal(timeoutSeconds('30m'), 1800);
  assert.equal(timeoutSeconds('2h'), 7200);
  assert.equal(timeoutSeconds(true), null);
  assert.equal(timeoutSeconds('soon'), null);
  assert.equal(timeoutSeconds('0'), null);
  const spaced = parseArgs(['--local', '--timeout', '1800', '--lane=x', '--', 'OpenCity.exe', '--', '--smoke', '--timeout', '1800']);
  assert.equal(spaced.options.timeout, '1800');
  assert.deepEqual(spaced.unknown, []);
  assert.deepEqual(spaced.command, ['OpenCity.exe', '--', '--smoke', '--timeout', '1800'], 'the command keeps its own --timeout');
  assert.equal(parseArgs(['--timeout=30m', '--', 'x']).options.timeout, '30m');
  assert.equal(parseArgs(['--timeout', '--local', '--', 'x']).options.timeout, true, 'a missing value is not taken from the next option');
  assert.deepEqual(parseArgs(['--timout=5', '--lane', 'y', '--', 'x']).unknown, ['--timout=5', 'y']);
});

// The local path of gpu-run as it is: runHygienic -> hidden-steps.mjs -> (Windows) private-desktop.ps1 -> the step. The step is
// a node parent with a node child; both ignore SIGTERM and never exit. After the timeout every pid of that tree must be gone.
test('runHygienic timeoutMs: stops the whole job tree (private-desktop launcher, parent, child), exit 124, lock released', async () => {
  const base = fresh();
  const pidFile = join(base, 'tree.json');
  const parent = join(base, 'parent.cjs');
  writeFileSync(parent, `const { spawn } = require('child_process');
    process.on('SIGTERM', () => {});
    const c = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 60000)"], { windowsHide: true, stdio: 'ignore' });
    require('fs').writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ launcher: process.ppid, parent: process.pid, child: c.pid }));
    setInterval(() => {}, 60000);`);
  const [argv, env] = hiddenStepsCommand([process.execPath, parent], { OPENCITY_FOCUS_WATCH_MS: '0' });
  let root = null;
  const said = [];
  let releasedWith = null;
  let gone = false;
  const started = Date.now();
  const tree = () => (existsSync(pidFile) ? JSON.parse(readFileSync(pidFile, 'utf8')) : null);
  try {
    const result = await runHygienic(argv, { cwd: base, lockRoot: base, env, stdio: 'ignore', windowsHide: true, log: () => {}, say: line => said.push(line),
      release: () => { releasedWith = tree(); }, timeoutMs: process.platform === 'win32' ? 3000 : 2000, killGraceMs: 5000,
      spawnImpl: (file, args, options) => { const child = spawn(file, args, options); root = child.pid; return child; } });
    assert.equal(result.code, 124);
    assert.equal(result.timedOut, true);
    assert.ok(Date.now() - started < 20_000, 'the timeout fired');
    assert.match(said.join('\n'), /^\[timeout\] the job ran past its \d+ s timeout; stopped its process tree \(root pid \d+\)/m);
    const pids = releasedWith;
    assert.ok(pids, 'the step had started its child before the timeout');
    const all = [root, pids.launcher, pids.parent, pids.child];
    if (process.platform === 'win32') assert.notEqual(pids.launcher, root, 'on Windows the step runs under private-desktop.ps1');
    for (let i = 0; i < 20 && all.some(alive); i += 1) await new Promise(done => setTimeout(done, 100));
    assert.deepEqual(all.filter(alive), [], 'every pid of the job tree is gone');
    gone = true;
  } finally {
    // Only after a failure (the pids may still be ours); once they are confirmed gone, a pid may already belong to someone else.
    const left = gone ? null : tree();
    for (const pid of [left?.child, left?.parent].filter(Boolean)) { try { process.kill(pid); } catch { /* gone */ } }
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
