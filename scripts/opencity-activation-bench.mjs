import { mkdir, rmdir } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const root = new URL('../', import.meta.url);
const lock = new URL('.build-lock', root);
const deadline = Date.now() + 20 * 60_000;
for (;;) {
  try { await mkdir(lock); break; }
  catch (error) {
    if (error.code !== 'EEXIST' || Date.now() >= deadline) throw error;
    await sleep(5000);
  }
}

try {
  process.argv.splice(2, 0, '--existing-dist', '--port=5421', '--activation-trace', '--scenarios=walk,drive,firefight');
  await import('./opencity-gpu-bench.mjs');
} finally {
  await rmdir(lock);
}
