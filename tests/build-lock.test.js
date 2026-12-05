import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireBuildLock } from '../scripts/build-lock.mjs';

// Lanes run `npm run ci` with OPENCITY_LOCK_ROOT (and sometimes OPENCITY_LOCK_HELD) set, and acquireBuildLock prefers that root:
// without this the tests below would take, hold and fight over the REAL shared GPU lock instead of their temp folders.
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
