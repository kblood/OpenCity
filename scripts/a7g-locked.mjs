// A7g: runs one command while holding the shared OpenCity `.build-lock` (at most `--max` minutes, default 15).
//   node scripts/a7g-locked.mjs [--max=15] -- node scripts/crime-smoke.mjs
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquirePatiently } from './a7f-lock.mjs';

const args = process.argv.slice(2);
const split = args.indexOf('--');
const max = Number(args.slice(0, split).find(arg => arg.startsWith('--max='))?.slice(6) ?? 15);
const [command, ...rest] = args.slice(split + 1);
const root = fileURLToPath(new URL('../', import.meta.url));
const lockRoot = process.env.OPENCITY_LOCK_ROOT ?? resolve(root, '../../OpenCity');
const release = await acquirePatiently(lockRoot);
const child = spawn(command, rest, { stdio: 'inherit', shell: false, env: { ...process.env, OPENCITY_LOCK_HELD: '1' } });
const limit = setTimeout(() => { console.error(`a7g-locked: ${max} min limit, stopping`); child.kill(); }, max * 60_000);
child.on('exit', code => {
  clearTimeout(limit);
  release();
  process.exit(code ?? 1);
});
