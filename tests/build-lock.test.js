import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireBuildLock } from '../scripts/build-lock.mjs';

// The lock prefers OPENCITY_LOCK_ROOT over the root it is given; clear it so
// these tests lock their temp folders, never the shared GPU lock.
delete process.env.OPENCITY_LOCK_ROOT;
delete process.env.OPENCITY_LOCK_HELD;

const fresh = () => mkdtempSync(join(tmpdir(), 'build-lock-'));

async function deadPid() {
  const child = spawn(process.execPath, ['-e', '0']);
  await new Promise((done) => child.once('exit', done));
  return child.pid;
}

test('acquire and release leave no lock directory', async () => {
  const root = fresh();
  const release = await acquireBuildLock(root, { pollMs: 20 });
  assert.equal(readdirSync(join(root, '.build-lock')).length, 1);
  release();
  assert.equal(existsSync(join(root, '.build-lock')), false);
  release(); // idempotent
  rmSync(root, { recursive: true });
});

test('release survives a lock directory that vanished', async () => {
  const root = fresh();
  const release = await acquireBuildLock(root, { pollMs: 20 });
  rmSync(join(root, '.build-lock'), { recursive: true });
  assert.doesNotThrow(release);
  rmSync(root, { recursive: true });
});

test('release leaves a rebuilt lock that belongs to another owner', async () => {
  const root = fresh();
  const release = await acquireBuildLock(root, { pollMs: 20 });
  const lock = join(root, '.build-lock');
  rmSync(lock, { recursive: true });
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${process.pid}-1-aaaa.json`), '{}');
  assert.doesNotThrow(release);
  assert.equal(readdirSync(lock).length, 1);
  rmSync(root, { recursive: true });
});

test('a dead owner is reclaimed and the lock is taken', async () => {
  const root = fresh();
  const lock = join(root, '.build-lock');
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${await deadPid()}-1-aaaa.json`), '{}');
  const release = await acquireBuildLock(root, { pollMs: 20, timeoutMs: 5000 });
  assert.equal(readdirSync(lock).length, 1);
  release();
  rmSync(root, { recursive: true });
});

test('a live owner blocks acquisition until it releases, and a vanishing lock never throws', async () => {
  const root = fresh();
  const lock = join(root, '.build-lock');
  const first = await acquireBuildLock(root, { pollMs: 20 });
  let got = false;
  const second = acquireBuildLock(root, { pollMs: 20, timeoutMs: 5000 }).then((release) => { got = true; return release; });
  await new Promise((done) => setTimeout(done, 150));
  assert.equal(got, false);
  // The waiter races a lock directory that disappears under it.
  rmSync(lock, { recursive: true });
  const release = await second;
  assert.equal(got, true);
  assert.doesNotThrow(first);
  release();
  assert.equal(existsSync(lock), false);
  rmSync(root, { recursive: true });
});

test('an empty lock directory left by a crash is reclaimed after the grace period', async () => {
  const root = fresh();
  const lock = join(root, '.build-lock');
  mkdirSync(lock);
  const old = new Date(Date.now() - 60_000);
  (await import('node:fs')).utimesSync(lock, old, old);
  const release = await acquireBuildLock(root, { pollMs: 20, timeoutMs: 5000 });
  release();
  assert.equal(existsSync(lock), false);
  rmSync(root, { recursive: true });
});

test('many contenders each get the lock exactly once while it is torn down under them', async () => {
  const root = fresh();
  const lock = join(root, '.build-lock');
  let inside = 0;
  let overlap = 0;
  const runs = Array.from({ length: 6 }, async () => {
    const release = await acquireBuildLock(root, { pollMs: 5, timeoutMs: 20_000 });
    inside += 1;
    if (inside > 1) overlap += 1;
    await new Promise((done) => setTimeout(done, 15));
    inside -= 1;
    release();
  });
  const chaos = setInterval(() => { try { rmdirSync(lock); } catch { /* held with an owner file */ } }, 3);
  await Promise.all(runs);
  clearInterval(chaos);
  assert.equal(overlap, 0);
  assert.equal(existsSync(lock), false);
  rmSync(root, { recursive: true });
});

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const queueOf = (root) => join(root, '.build-lock-queue');

test('waiters are served in arrival order and a greedy re-acquirer queues behind them', async () => {
  const root = fresh();
  const order = [];
  const hold = async (name, release) => { order.push(name); await wait(40); release(); };
  // The greedy lane holds the lock and asks again the instant it releases, polling hard, like a back-to-back chain.
  const greedy = (async () => {
    let release = await acquireBuildLock(root, { pollMs: 1 });
    order.push('greedy');
    // Hold until the three waiters have queued (by ticket, not by a fixed sleep: timers drift under load).
    for (const until = Date.now() + 3000; Date.now() < until; await wait(5)) {
      if (existsSync(queueOf(root)) && readdirSync(queueOf(root)).length >= 3) break;
    }
    release();
    release = await acquireBuildLock(root, { pollMs: 1, timeoutMs: 10_000 });
    await hold('greedy again', release);
  })();
  await wait(20);
  const waiters = [];
  for (const name of ['w1', 'w2', 'w3']) {
    // A slow plain poller each; arrival order is the only thing that separates them.
    waiters.push(acquireBuildLock(root, { pollMs: 25, timeoutMs: 10_000 }).then((release) => hold(name, release)));
    await wait(30);
  }
  await Promise.all([greedy, ...waiters]);
  assert.deepEqual(order, ['greedy', 'w1', 'w2', 'w3', 'greedy again']);
  assert.deepEqual(readdirSync(queueOf(root)), []);
  rmSync(root, { recursive: true });
});

test('acquirePatiently waits in the same queue', async () => {
  const root = fresh();
  const { acquirePatiently } = await import('../scripts/a7f-lock.mjs');
  const order = [];
  const first = await acquireBuildLock(root, { pollMs: 5 });
  // A slow plain poller first; the old fs.watch wrapper used to grab the lock ahead of it within a millisecond.
  const plain = acquireBuildLock(root, { pollMs: 1000, timeoutMs: 10_000 }).then((release) => { order.push('plain'); release(); });
  await wait(30);
  const patient = acquirePatiently(root).then((release) => { order.push('patient'); release(); });
  await wait(30);
  first();
  await Promise.all([plain, patient]);
  assert.deepEqual(order, ['plain', 'patient']);
  rmSync(root, { recursive: true });
});

test('tickets of dead or stalled waiters are reaped', async () => {
  const root = fresh();
  const queue = queueOf(root);
  mkdirSync(queue);
  writeFileSync(join(queue, 'ticket-1.json'), JSON.stringify({ pid: await deadPid(), time: 1 }));
  writeFileSync(join(queue, 'ticket-2.json'), JSON.stringify({ pid: process.pid, time: 1 })); // live pid, never refreshed
  const old = new Date(Date.now() - 120_000);
  (await import('node:fs')).utimesSync(join(queue, 'ticket-2.json'), old, old);
  const release = await acquireBuildLock(root, { pollMs: 20, timeoutMs: 2000 });
  release();
  assert.deepEqual(readdirSync(queue), []);
  rmSync(root, { recursive: true });
});

test('a holder running older code (no ticket) is still respected, and a timed-out waiter leaves the queue', async () => {
  const root = fresh();
  const lock = join(root, '.build-lock');
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${process.pid}-1-aaaa.json`), '{}');
  await assert.rejects(acquireBuildLock(root, { pollMs: 20, timeoutMs: 200 }), /Timed out/);
  assert.deepEqual(readdirSync(queueOf(root)), []);
  const waiting = acquireBuildLock(root, { pollMs: 20, timeoutMs: 5000 });
  await wait(100);
  rmSync(lock, { recursive: true }); // the old holder releases
  (await waiting)();
  assert.equal(existsSync(lock), false);
  rmSync(root, { recursive: true });
});

// A holder in its own process: takes the lock, spawns a job (`node <job.mjs>`, which can start a grandchild), adopts
// it, prints the pids (its guard's too) and then waits, or exits at once with `exit`.
function startHolder(root, { grandchild = false, exit = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'build-lock-holder-'));
  const lockUrl = new URL('../scripts/build-lock.mjs', import.meta.url).href;
  writeFileSync(join(dir, 'job.mjs'), `import { spawn } from 'node:child_process';
const extra = ${grandchild} ? spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }) : null;
console.log('grandchild ' + (extra?.pid ?? 0));
setTimeout(() => {}, 60000);
`);
  writeFileSync(join(dir, 'holder.mjs'), `import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireBuildLock } from ${JSON.stringify(lockUrl)};
const root = ${JSON.stringify(root)};
const release = await acquireBuildLock(root, { pollMs: 20 });
// detached: Node's own Windows job object would kill the job with this holder. On Windows only the holder's direct
// child dies with it; what that child started survives (silent breakaway), and that is what this job stands in for.
const job = spawn(process.execPath, [${JSON.stringify(join(dir, 'job.mjs'))}], { stdio: ['ignore', 'pipe', 'inherit'], detached: true });
release.adopt(job);
const lock = join(root, '.build-lock');
const guard = readdirSync(lock).map((name) => JSON.parse(readFileSync(join(lock, name), 'utf8'))).find((entry) => entry.guard)?.pid ?? 0;
job.stdout.once('data', (data) => {
  console.log('job ' + job.pid + ' guard ' + guard + ' ' + String(data).trim());
  if (${exit}) process.exit(5);
});
setTimeout(() => {}, 60000);
`);
  const holder = spawn(process.execPath, [join(dir, 'holder.mjs')], { stdio: ['ignore', 'pipe', 'inherit'] });
  const pids = new Promise((done) => holder.stdout.on('data', (data) => {
    const match = /job (\d+) guard (\d+) grandchild (\d+)/.exec(String(data));
    if (match) done({ job: Number(match[1]), guard: Number(match[2]), grandchild: Number(match[3]) });
  }));
  return { holder, pids, dir };
}

const running = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (check, ms) => { for (const end = Date.now() + ms; !check() && Date.now() < end;) await wait(100); };

test('a holder killed outright (Stop-Process) leaves the lock held until its guard has stopped the whole job', async () => {
  const root = fresh();
  const { holder, pids, dir } = startHolder(root, { grandchild: true });
  const { job, guard, grandchild } = await pids;
  assert.ok(guard > 0, 'adopt started a guard');
  assert.equal(readdirSync(join(root, '.build-lock')).length, 3, 'the holder, its job and the guard each own an entry');
  const gone = new Promise((done) => holder.once('exit', done));
  holder.kill('SIGKILL'); // TerminateProcess on Windows: no exit handler runs, as with Stop-Process
  await gone;
  // While the job runs on, nobody gets the lock.
  if (running(job)) await assert.rejects(acquireBuildLock(root, { pollMs: 20, timeoutMs: 300 }), /Timed out/);
  const release = await acquireBuildLock(root, { pollMs: 50, timeoutMs: 60_000 });
  assert.equal(running(job), false, 'the guard stopped the job before the lock came free');
  assert.equal(running(grandchild), false, 'and what the job started');
  release();
  await until(() => !running(guard), 5000);
  assert.equal(running(guard), false, 'the guard exits');
  rmSync(root, { recursive: true });
  rmSync(dir, { recursive: true });
});

test('a holder that ends early stops its whole job tree and its guard before it lets go', async () => {
  const root = fresh();
  const { holder, pids, dir } = startHolder(root, { grandchild: true, exit: true });
  const { job, guard, grandchild } = await pids;
  const code = await new Promise((done) => holder.once('exit', done));
  assert.equal(code, 5);
  await until(() => !running(job) && !running(grandchild) && !running(guard), 5000);
  assert.equal(running(job), false, 'the job was stopped');
  assert.equal(running(grandchild), false, 'and what the job started');
  assert.equal(running(guard), false, 'and the guard');
  assert.equal(existsSync(join(root, '.build-lock')), false, 'then the lock was released');
  rmSync(root, { recursive: true });
  rmSync(dir, { recursive: true });
});

test('a job entry whose pid now belongs to a later process does not hold the lock', async () => {
  const root = fresh();
  const lock = join(root, '.build-lock');
  const later = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  await wait(300);
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${await deadPid()}-1-aaaa.json`), '{}'); // the killed holder
  // Written a minute before `later` started: the job that had this pid is gone, and the pid was reused.
  writeFileSync(join(lock, `owner-${later.pid}-2-bbbb.json`), JSON.stringify({ pid: later.pid, time: Date.now() - 60_000, job: true }));
  const release = await acquireBuildLock(root, { pollMs: 20, timeoutMs: 20_000 });
  release();
  // The same entry written after `later` started is that job: it holds.
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${await deadPid()}-3-cccc.json`), '{}');
  writeFileSync(join(lock, `owner-${later.pid}-4-dddd.json`), JSON.stringify({ pid: later.pid, time: Date.now(), job: true }));
  await assert.rejects(acquireBuildLock(root, { pollMs: 20, timeoutMs: 1500 }), /Timed out/);
  later.kill();
  rmSync(root, { recursive: true, force: true });
});
