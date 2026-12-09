// scripts/lib/job-hygiene.mjs: the temp folder and the post-exit sweep every local job gets (gpu-run --local,
// with-build-lock, the slot pool).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pruneTempDirs, runHygienic, sweepLeftovers } from '../scripts/lib/job-hygiene.mjs';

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
  const outsider = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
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
