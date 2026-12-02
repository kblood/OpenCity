import { mkdirSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const ownerPattern = /^owner-(\d+)-(\d+)-[\da-f-]+\.json$/;
const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

function dead(pid) {
  try { process.kill(pid, 0); }
  catch (error) { return error.code === 'ESRCH'; }
  return false;
}

function removeOwner(lock, owner) {
  try { unlinkSync(resolve(lock, owner)); }
  catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  rmdirSync(lock);
}

export async function acquireBuildLock(root, { signal } = {}) {
  if (process.env.OPENCITY_LOCK_HELD === '1') return () => {};
  const lock = resolve(root, '.build-lock');
  const deadline = Date.now() + 20 * 60_000;
  for (;;) {
    signal?.throwIfAborted();
    try { mkdirSync(lock); break; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    let entries;
    try { entries = readdirSync(lock); }
    catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const match = entries.length === 1 && ownerPattern.exec(entries[0]);
    if (match && dead(Number(match[1]))) {
      removeOwner(lock, entries[0]);
      continue;
    }
    if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + lock);
    await delay(2000, undefined, { signal });
  }

  const time = Date.now();
  const owner = 'owner-' + process.pid + '-' + time + '-' + randomUUID() + '.json';
  try { writeFileSync(resolve(lock, owner), JSON.stringify({ pid: process.pid, time }), { flag: 'wx' }); }
  catch (error) {
    rmdirSync(lock);
    throw error;
  }

  const handlers = Object.entries(signals).map(([name, code]) => [name, () => {
    // When the caller handles the signal, keep the lock through its cleanup.
    if (process.listenerCount(name) === 1) process.exit(code);
  }]);
  const release = () => {
    process.off('exit', release);
    for (const [name, handler] of handlers) process.off(name, handler);
    removeOwner(lock, owner);
  };
  process.once('exit', release);
  for (const [name, handler] of handlers) process.prependListener(name, handler);
  return release;
}
