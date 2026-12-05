// Runs one command while holding the shared .build-lock: `node scripts/with-build-lock.mjs -- npm run build`.
// The lock is taken before the command starts and released when it exits (even if it fails). Keep each run under 15 minutes.
// With OPENCITY_GPU_FARM=1 the command goes to scripts/gpu-run.mjs instead: the first free GPU (this PC or a farm runner)
// runs it and the results come back here (docs/GPU_FARM.md). Without the flag nothing below changes.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acquirePatiently } from './a7f-lock.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const split = process.argv.indexOf('--');
const command = process.argv.slice(split + 1);
if (split < 0 || !command.length) {
  console.error('usage: node scripts/with-build-lock.mjs -- <command> [args...]');
  process.exit(2);
}
if (process.env.OPENCITY_GPU_FARM === '1') {
  const { gpuRun } = await import('./gpu-run.mjs');
  process.exit(await gpuRun(command, { root }));
}
const release = await acquirePatiently(root);
const started = Date.now();
console.error(`[lock] held, running: ${command.join(' ')}`);
const child = spawn(command[0], command.slice(1), { stdio: 'inherit', shell: process.platform === 'win32', cwd: root,
  env: { ...process.env, OPENCITY_LOCK_HELD: '1' } });
const code = await new Promise(done => child.on('exit', (status, signal) => done(status ?? (signal ? 1 : 0))));
release();
console.error(`[lock] released after ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(code);
