import { mkdirSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Shared browser-build lock: the directory `<root>/.build-lock` holds one `owner-<pid>-<time>-<uuid>.json`.
// The directory can vanish at any moment (another lane reclaims a stale owner, a PowerShell wrapper runs
// Remove-Item, antivirus holds a handle on Windows). None of that may end a run: ENOENT or a transient
// EPERM/EBUSY/EACCES while taking or releasing the lock means "look again", never "exit".

const ownerPattern = /^owner-(\d+)-(\d+)-[\da-f-]+\.json$/;
const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
const transient = new Set(['ENOENT', 'EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY', 'EEXIST']);
// A directory with no owner file is a crash between mkdir and the owner write, or a lane about to write.
const EMPTY_GRACE_MS = 10_000;

function dead(pid) {
  try { process.kill(pid, 0); }
  catch (error) { return error.code === 'ESRCH'; }
  return false;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Runs one filesystem step. A step that fails with a transient code is reported as `false`.
function attempt(step) {
  try { step(); return true; }
  catch (error) {
    if (transient.has(error.code)) return false;
    throw error;
  }
}

// Removes the owner files named in `owners` and then the directory. Every step tolerates a lock that
// has already gone, so two reclaimers or a reclaimer and a releaser never throw at each other.
function removeLock(lock, owners) {
  for (const owner of owners) attempt(() => unlinkSync(resolve(lock, owner)));
  return attempt(() => rmdirSync(lock));
}

function inspect(lock) {
  let entries;
  try { entries = readdirSync(lock); }
  catch (error) {
    if (transient.has(error.code)) return { state: 'gone' };
    throw error;
  }
  if (entries.length === 0) {
    let age = 0;
    try { age = Date.now() - statSync(lock).mtimeMs; }
    catch (error) { if (transient.has(error.code)) return { state: 'gone' }; throw error; }
    return age > EMPTY_GRACE_MS ? { state: 'stale', owners: [] } : { state: 'held' };
  }
  const matches = entries.map((name) => ownerPattern.exec(name));
  if (matches.every((match) => match && dead(Number(match[1])))) return { state: 'stale', owners: entries };
  return { state: 'held' };
}

export async function acquireBuildLock(root, { signal, timeoutMs = 20 * 60_000, pollMs = 2000 } = {}) {
  if (process.env.OPENCITY_LOCK_HELD === '1') return () => {};
  // OPENCITY_LOCK_ROOT lets agents in separate git worktrees share the main checkout's GPU lock.
  const lock = resolve(process.env.OPENCITY_LOCK_ROOT || root, '.build-lock');
  const deadline = Date.now() + timeoutMs;
  let owner;
  let time;
  while (!owner) {
    signal?.throwIfAborted();
    if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + lock);
    let made = false;
    try { mkdirSync(lock); made = true; }
    catch (error) {
      if (error.code === 'ENOENT' && !existsSync(root)) throw error;
      if (!transient.has(error.code)) throw error;
    }
    if (made) {
      time = Date.now();
      const name = 'owner-' + process.pid + '-' + time + '-' + randomUUID() + '.json';
      // The directory may be removed between mkdir and this write; then look again from the top.
      if (attempt(() => writeFileSync(resolve(lock, name), JSON.stringify({ pid: process.pid, time }), { flag: 'wx' }))) {
        let entries = [];
        try { entries = readdirSync(lock); } catch { /* checked below */ }
        if (entries.includes(name)) owner = name;
      }
      continue;
    }
    const seen = inspect(lock);
    if (seen.state === 'gone') continue;
    if (seen.state === 'stale') {
      removeLock(lock, seen.owners);
      continue;
    }
    if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + lock);
    await delay(pollMs, undefined, { signal });
  }

  let released = false;
  const handlers = Object.entries(signals).map(([name, code]) => [name, () => {
    // When the caller handles the signal, keep the lock through its cleanup.
    if (process.listenerCount(name) === 1) process.exit(code);
  }]);
  const release = () => {
    if (released) return;
    released = true;
    process.off('exit', release);
    for (const [name, handler] of handlers) process.off(name, handler);
    // Never throw from release: it runs from `finally` and from the process exit handler.
    for (let tries = 0; tries < 10; tries += 1) {
      let entries;
      try { entries = readdirSync(lock); }
      catch (error) {
        if (error.code === 'ENOENT') return;
        sleepSync(100);
        continue;
      }
      // Our owner is gone: the directory was reclaimed and now belongs to another lane (or nobody).
      if (!entries.includes(owner)) return;
      if (removeLock(lock, [owner]) || !existsSync(lock)) return;
      sleepSync(100);
    }
  };
  process.once('exit', release);
  for (const [name, handler] of handlers) process.prependListener(name, handler);
  return release;
}
