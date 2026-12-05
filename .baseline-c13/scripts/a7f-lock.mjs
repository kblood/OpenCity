import { existsSync, watch } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireBuildLock } from './build-lock.mjs';

// Wake the normal build-lock acquisition when the current owner releases the directory.
export async function acquirePatiently(root) {
  const lock = resolve(root, '.build-lock');
  let attempt;
  const changes = watch(root, (event, name) => {
    if (name === '.build-lock' && !existsSync(lock)) attempt?.abort();
  });
  changes.on('error', () => {}); // A watcher failure only costs the wake-up; polling still works.
  try {
    for (;;) {
      attempt = new AbortController();
      try {
        return await acquireBuildLock(root, { signal: attempt.signal });
      } catch (error) {
        if (error.name === 'AbortError') continue;
        if (error.code === 'ENOENT' && existsSync(root)) continue; // The lock vanished mid-step: look again.
        if (!error.message.includes('Timed out waiting')) throw error;
        await delay(4000);
      }
    }
  } finally { changes.close(); }
}

