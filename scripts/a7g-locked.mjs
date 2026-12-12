// A7g: runs one command while holding the shared OpenCity `.build-lock` (at most `--max` minutes, default 15).
//   node scripts/a7g-locked.mjs [--max=15] -- node scripts/crime-smoke.mjs
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquirePatiently } from './a7f-lock.mjs';
import { hiddenStepsCommand, visibleProblem } from './lib/hidden-steps.mjs';
import { LAUNCHER_VERSION, checkLauncher } from './lib/launcher-version.mjs';

const args = process.argv.slice(2);
const split = args.indexOf('--');
const max = Number(args.slice(0, split).find(arg => arg.startsWith('--max='))?.slice(6) ?? 15);
const [command, ...rest] = args.slice(split + 1);
const root = fileURLToPath(new URL('../', import.meta.url));
const lockRoot = process.env.OPENCITY_LOCK_ROOT ?? resolve(root, '../../OpenCity');
// Nothing it starts may show on this PC's desktop (docs/GPU_FARM.md): refused when stale or asking for a window; on
// Windows the command runs on a private desktop (scripts/lib/hidden-steps.mjs).
const refused = checkLauncher({ here: root }) ?? (visibleProblem([[command, ...rest]]) && `REFUSED: ${visibleProblem([[command, ...rest]])}`);
if (refused) { console.error(`a7g-locked: ${refused}`); process.exit(2); }
const release = await acquirePatiently(lockRoot, { launcher: LAUNCHER_VERSION });
const [argv, env] = process.platform === 'win32' ? hiddenStepsCommand([command, ...rest], { OPENCITY_LOCK_HELD: '1' }) : [[command, ...rest], { OPENCITY_LOCK_HELD: '1' }];
const child = spawn(argv[0], argv.slice(1), { stdio: 'inherit', shell: false, windowsHide: true, env: { ...process.env, ...env } });
const limit = setTimeout(() => { console.error(`a7g-locked: ${max} min limit, stopping`); child.kill(); }, max * 60_000);
child.on('exit', code => {
  clearTimeout(limit);
  release();
  process.exit(code ?? 1);
});
