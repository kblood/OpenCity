import { existsSync } from 'node:fs';
import { acquireBuildLock } from './build-lock.mjs';

// Waits as long as it takes for the shared build lock. The wait goes through build-lock's FIFO ticket queue, which
// wakes the waiter whose turn it is when the lock is released. One call, never re-called on a wake-up: re-calling
// would drop this waiter's ticket and queue it again at the back.
// Only launchers call it, with their `launcher` version (build-lock.mjs lockClientProblem).
export async function acquirePatiently(root, { launcher = 0 } = {}) {
  for (;;) {
    try {
      return await acquireBuildLock(root, { timeoutMs: Infinity, launcher });
    } catch (error) {
      if (error.code === 'ENOENT' && existsSync(root)) continue; // The lock vanished mid-step: look again.
      throw error;
    }
  }
}
