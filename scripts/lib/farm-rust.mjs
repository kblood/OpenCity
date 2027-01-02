// Rust on a Linux farm runner for OpenCityBevy: toolchain, crates and build live in the farm's own folder (<home>/rust).
// Nothing is installed on the machine and there is no sudo. docs/GPU_FARM.md "OpenCityBevy on the farm".
import { createHash } from 'node:crypto';
import { statfsSync } from 'node:fs';

// The official rustup-init for x86_64 Linux and its published sha256. rustup checks every toolchain part it downloads
// against the hashes of the release manifest itself.
export const RUSTUP = { version: '1.29.4', sha256: 'dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13' };
export const rustupUrl = `https://static.rust-lang.org/rustup/archive/${RUSTUP.version}/x86_64-unknown-linux-gnu/rustup-init`;

// Memory. Mint has 15 GB, and other programs on it take some 4 GB, at times 3 GB more. The farm's guard ends a whole job under
// 3000 MB (scripts/gpu-farm/core.mjs), so a compile stops itself before that and goes on with fewer compilers; cargo keeps
// every crate it has finished.
export const MEMORY = { stopMb: 3500, startMb: 5000, waitMs: 5 * 60_000 };
/** Parallel compilers: eight take almost 4 GB together. `stopped`: how often this job ran short of memory, each halves them. */
export function cargoJobs(threads, freeMb = Infinity, stopped = 0) {
  const fit = freeMb >= 9000 ? 8 : freeMb >= 7000 ? 6 : freeMb >= 5500 ? 4 : 2;
  return Math.max(1, Math.min(fit, threads) >> stopped);
}
/** MemAvailable in megabytes from the text of /proc/meminfo; Infinity when it does not say. */
export const freeMemoryMb = meminfo => Number(/MemAvailable:\s+(\d+)/.exec(meminfo)?.[1] ?? Infinity) / 1024;
export const DISK_FLOOR_MB = 10 * 1024; // free disk a job must leave
// What a job may still write: toolchain and crates (measured 909 MB), a build of every dependency (1503 MB), or only our own crates.
export const diskNeedMb = ({ toolchain, built }) => (toolchain ? 0 : 1100) + (built ? 600 : 2400);
// `prepare` stops itself before the farm's 15 minute step cap; cargo goes on from there in the next step.
export const PREPARE_MS = 13 * 60_000;

/** Why a job may not start (or go on, with needMb 0): it would leave less than the floor free. null when it may. */
export function diskProblem({ freeMb, needMb = 0, floorMb = DISK_FLOOR_MB }) {
  if (!Number.isFinite(freeMb)) return 'free disk space is unknown';
  if (freeMb - needMb >= floorMb) return null;
  return needMb ? `${freeMb} MB of disk free and the job may write ${needMb} MB: less than ${floorMb} MB would remain`
    : `only ${freeMb} MB of disk left, under the floor of ${floorMb} MB`;
}
export const freeDiskMb = path => { const info = statfsSync(path); return Math.floor(info.bavail * info.bsize / 2 ** 20); };
export const sha256 = data => createHash('sha256').update(data).digest('hex');

/** Whether a machine can take these jobs: Linux on x86_64 with a C linker, enough threads and RAM. */
export const rustCapable = ({ platform, arch, threads, totalMb, linker }) => platform === 'linux' && arch === 'x64'
  && threads >= 4 && totalMb >= 12_000 && Boolean(linker);

// Every step there is, by name: nothing in a job's arguments becomes part of a command line.
export const STEPS = ['prepare', 'fmt', 'clippy', 'test', 'test-parts', 'test-whole', 'coop', 'build', 'smoke', 'package'];
/** The commands of a step, in order. `release` tests and checks with the release build's dependencies (less disk). */
export function stepCommands(name, { release = false, out = 'test-results' } = {}) {
  const profile = release ? ['--release'] : [];
  const cargo = (...args) => ['cargo', ...args];
  switch (name) {
    case 'prepare': return [release ? cargo('build', '--release', '--locked') : cargo('test', '--workspace', '--locked', '--no-run')];
    case 'fmt': return [cargo('fmt', '--all', '--check')];
    case 'clippy': return [cargo('clippy', '--workspace', '--all-targets', '--locked', '--keep-going', ...profile, '--', '-D', 'warnings')];
    // First a few seconds of the whole game with no window: Bevy finds two systems that clash only when they start. If that
    // fails the tests do not run. The program is the one the tests were built with, so it costs no second build.
    case 'test': return [cargo('test', '--workspace', '--locked', '--no-run', ...profile),
      ['sh', '-c', `exec "$CARGO_TARGET_DIR/${release ? 'release' : 'debug'}/OpenCityBevy" --headless --bot --seconds 5 --limit 90`],
      cargo('test', '--workspace', '--locked', '--no-fail-fast', ...profile)];
    // The same tests in two halves, each with a farm step of its own: together they take longer than the 15 minutes a step may.
    // The choice of crates is the same in all of them, so what one built the next one uses.
    case 'test-parts': return [...stepCommands('test', { release }).slice(0, 2),
      cargo('test', '--workspace', '--locked', '--no-fail-fast', '--lib', '--bins', '--examples', ...profile),
      cargo('test', '--workspace', '--locked', '--no-fail-fast', '--doc', ...profile)];
    case 'test-whole': return [cargo('test', '--workspace', '--locked', '--no-fail-fast', '--test', '*', ...profile)];
    // Only the scene of two whole games against each other: for a fault of co-op that shows now and then.
    case 'coop': return [cargo('test', '-p', 'opencity-bevy', '--test', 'coop', '--locked', '--no-fail-fast', ...profile)];
    case 'build': return [cargo('build', '--release', '--locked')];
    // Both use this commit's program: cargo does nothing when it is up to date.
    case 'smoke': return [cargo('build', '--release', '--locked'), ['node', 'scripts/smoke.mjs', '--out', `${out}/smoke`]];
    case 'package': return [cargo('build', '--release', '--locked'), ['node', 'tools/package.mjs', '--out', `${out}/linux-play`]];
    default: throw new Error(`unknown step: ${name} (${STEPS.join(', ')})`);
  }
}

/** A job's arguments, checked: --sha=<40 hex> --name=<folder> --steps=a,b [--release] [--more]. */
export function parseJob(argv) {
  const job = { release: false, more: false };
  for (const arg of argv) {
    const [, key, value] = /^--(sha|name|steps)=(.+)$/.exec(arg) ?? [];
    if (key) job[key] = value;
    else if (arg === '--release') job.release = true;
    else if (arg === '--more') job.more = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!/^[0-9a-f]{40}$/.test(job.sha ?? '')) throw new Error('--sha needs a full commit id');
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(job.name ?? '')) throw new Error('--name needs a plain folder name');
  job.steps = (job.steps ?? '').split(',');
  for (const name of job.steps) if (!STEPS.includes(name)) throw new Error(`unknown step: ${name || '(none)'} (${STEPS.join(', ')})`);
  return job;
}

/** Adds up cargo's "test result:" lines; null when there are none. */
export function countTests(text) {
  const total = { passed: 0, failed: 0, ignored: 0 };
  let seen = false;
  for (const [, passed, failed, ignored] of text.matchAll(/^test result: \S+ (\d+) passed; (\d+) failed; (\d+) ignored/gm)) {
    seen = true;
    total.passed += Number(passed); total.failed += Number(failed); total.ignored += Number(ignored);
  }
  return seen ? total : null;
}
