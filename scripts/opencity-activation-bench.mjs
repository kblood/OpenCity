import { fileURLToPath } from 'node:url';
import { acquireBuildLock } from './build-lock.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const unlock = await acquireBuildLock(root);
try {
  process.argv.splice(2, 0, '--existing-dist', '--port=5421', '--activation-trace', '--scenarios=walk,drive,firefight');
  await import('./opencity-gpu-bench.mjs');
} finally {
  unlock();
}
