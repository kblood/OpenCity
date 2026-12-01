import { spawn } from 'node:child_process';
import { mkdir, rmdir } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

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
  process.exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/opencity-gpu-bench.mjs', '--existing-dist', '--port=5421',
      '--activation-trace', '--scenarios=walk,drive,firefight', ...process.argv.slice(2)],
    { cwd: fileURLToPath(root), stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  });
} finally {
  await rmdir(lock);
}
