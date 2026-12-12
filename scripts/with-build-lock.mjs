// Runs one command while holding the shared .build-lock: `node scripts/with-build-lock.mjs -- npm run build`.
// The lock is taken before the command starts and released when it exits (even if it fails). Keep each run under 15 minutes.
// With OPENCITY_GPU_FARM=1 the command goes to scripts/gpu-run.mjs instead: the first free GPU (this PC or a farm runner)
// runs it and the results come back here (docs/GPU_FARM.md). Without the flag nothing below changes.
import { fileURLToPath } from 'node:url';
import { acquirePatiently } from './a7f-lock.mjs';
import { exitWith } from './gpu-farm/config.mjs';
import { splitSteps } from './gpu-farm/core.mjs';
import { governSelf } from './gpu-farm/governor.mjs';
import { classifyJob } from './lib/job-class.mjs';
import { runHygienic, shouldMeasure } from './lib/job-hygiene.mjs';
import { hiddenStepsCommand, visibleProblem } from './lib/hidden-steps.mjs';
import { LAUNCHER_VERSION, checkLauncher } from './lib/launcher-version.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const split = process.argv.indexOf('--');
const command = process.argv.slice(split + 1);

async function main() {
  if (split < 0 || !command.length) {
    console.error('usage: node scripts/with-build-lock.mjs -- <command> [args...]');
    return 2;
  }
  if (process.env.OPENCITY_GPU_FARM === '1') {
    const { gpuRun } = await import('./gpu-run.mjs');
    return gpuRun(command, { root });
  }
  // Nothing it starts may show on this PC's desktop (docs/GPU_FARM.md): a stale checkout or a step that asks for a window
  // without OPENCITY_ALLOW_VISIBLE=1 is refused before the lock is even taken.
  const refused = checkLauncher({ here: root, log: message => console.error(`[lock] ${message}`) })
    ?? (visibleProblem(splitSteps(command)) && `REFUSED: ${visibleProblem(splitSteps(command))}`);
  if (refused) { console.error(`[lock] ${refused}`); return 2; }
  const release = await acquirePatiently(root, { launcher: LAUNCHER_VERSION });
  const started = Date.now();
  console.error(`[lock] held, running: ${command.join(' ')}`);
  // Windows: the command and its Chrome run under a CPU cap at low priority, so this desktop stays usable (governor.mjs).
  if (!process.env.OPENCITY_FARM_JOB && process.env.OPENCITY_LOCK_HELD !== '1') { const governed = await governSelf(); if (governed) console.error(`[lock] ${governed}`); }
  // Its own temp folder, the lock adopted by the job (held even if this wrapper is killed), and whatever the command left
  // running stopped before the lock is released (scripts/lib/job-hygiene.mjs). A job that is not exclusive is sampled and
  // guarded (one process past 32 GB private or free commit under 6 GB stops it: the C16 case); OPENCITY_PEAKS=0 turns it off.
  let cls = 'exclusive';
  try { cls = classifyJob(splitSteps(command), { root }).class; } catch { /* unreadable: exclusive, unmeasured */ }
  const measure = shouldMeasure(command, { cls });
  // Windows: every step on a private desktop, Chrome and players included (scripts/lib/hidden-steps.mjs).
  const windows = process.platform === 'win32';
  const [argv, env] = windows ? hiddenStepsCommand(command, { OPENCITY_LOCK_HELD: '1' }) : [command, { OPENCITY_LOCK_HELD: '1' }];
  const { code, peaks, guard } = await runHygienic(argv, { cwd: root, lockRoot: root, release, measure, cls, env, shell: false, windowsHide: windows });
  if (peaks) console.error(`[lock] peaks: VRAM ${peaks.vramMb} MB, commit ${peaks.commitMb} MB, GPU shared ${peaks.sharedMb} MB`);
  if (guard) console.error(`[lock] the guard stopped the command: ${guard.reason}`);
  console.error(`[lock] released after ${Math.round((Date.now() - started) / 1000)} s`);
  return code;
}

// exitWith, not process.exit: the farm client has just used fetch() (see gpu-farm/config.mjs). A signal's 130 wins.
const code = await main();
exitWith(process.exitCode === 130 ? 130 : code);
