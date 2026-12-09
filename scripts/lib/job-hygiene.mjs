// Farm scheduling, stage 1: what every local job gets, from gpu-run --local, with-build-lock and the slot pool alike.
//   - its own temp folder (TMP/TEMP/TMPDIR), so a Chrome profile or a Vite cache never collides with a neighbour's and
//     is deleted when the job ends;
//   - a sweep after its own process exits: anything it started (start-time scoped, so a recycled pid is never hit) is
//     stopped before the lock is released. An orphaned Chrome used to keep its VRAM into the next lane's run.
// Only processes descended from the job's own recorded child pid are ever stopped, never anything found by name.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { lockBase } from '../build-lock.mjs';
import { descendantPids } from '../gpu-farm/core.mjs';
import { PeakTracker, startSampler } from './peaks.mjs';

/** Every process with its parent and start time (ms): [{ pid, ppid, started }]. [] when it cannot be told. */
export function listProcesses({ platform = process.platform } = {}) {
  try {
    if (platform === 'win32') {
      const script = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { $c = 0; if ($_.CreationDate) { $c = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }; \"$($_.ProcessId) $($_.ParentProcessId) $c\" }";
      const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
      return String(run.stdout ?? '').split(/\r?\n/).map(line => line.trim().split(' ').map(Number)).filter(parts => parts.length === 3 && parts[0] > 0)
        .map(([pid, ppid, started]) => ({ pid, ppid, started }));
    }
    if (platform === 'linux') {
      const boot = Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))[1]) * 1000;
      const out = [];
      for (const name of readdirSync('/proc')) {
        if (!/^\d+$/.test(name)) continue;
        try {
          const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
          const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
          out.push({ pid: Number(name), ppid: Number(fields[1]), started: boot + Number(fields[19]) * 10 });
        } catch { /* exited */ }
      }
      return out;
    }
  } catch { /* unknown */ }
  return [];
}

/** Stops one pid (and, on Windows, its tree). Best effort, never throws. */
export function stopPid(pid, { platform = process.platform } = {}) {
  try {
    if (platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 20_000 });
    else process.kill(pid, 'SIGKILL');
  } catch { /* gone */ }
}

/**
 * Stops whatever a job's own process left running after it exited: the descendants of `pid` started at or after
 * `startedAt` (an orphan on Windows keeps its dead parent's pid as ParentProcessId). Returns the pids it stopped.
 *   list / stop  injectable for tests
 */
export function sweepLeftovers(pid, startedAt, { list = listProcesses, stop = stopPid, exempt = [] } = {}) {
  if (!pid) return [];
  let leftovers = [];
  try { leftovers = descendantPids(list(), pid, startedAt).filter(each => !exempt.includes(each) && each !== process.pid); } catch { return []; }
  for (const each of leftovers) stop(each);
  return leftovers;
}

/** The temp folder of job `id` under `<base>/.build-tmp/`, created. */
export function jobTempDir(base, id) {
  const dir = join(base, '.build-tmp', String(id).replace(/[^\w.-]+/g, '_'));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The env that points a job's temp files at `dir`. */
export const tempEnv = dir => ({ TMP: dir, TEMP: dir, TMPDIR: dir });

/** Deletes a folder without ever throwing (a Chrome still shutting down may hold files for a moment). True when gone. */
export function removeQuietly(dir) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); return true; } catch { return false; }
}

/** Deletes job temp folders under `<base>/.build-tmp/` older than `maxAgeMs` (left by a job that was killed outright). */
export function pruneTempDirs(base, { maxAgeMs = 24 * 3600_000, now = Date.now() } = {}) {
  const root = join(base, '.build-tmp');
  let removed = 0;
  let names = [];
  try { names = readdirSync(root); } catch { return 0; }
  for (const name of names) {
    try { if (now - statSync(join(root, name)).mtimeMs > maxAgeMs && removeQuietly(join(root, name))) removed += 1; } catch { /* raced */ }
  }
  return removed;
}

/**
 * Runs one locked command with the hygiene above: its own temp folder under <lock base>/.build-tmp/<id>, the lock's
 * `release.adopt(child)`, and after the command exits its leftovers swept *before* `release()`, so nothing it started
 * outlives the lock. With `measure`, the command's process tree is sampled (peak VRAM, commit, GPU shared usage).
 * Resolves { code, peaks } (peaks null when nothing was sampled).
 *   command   argv; env   extra env on top of process.env; shell   as child_process.spawn
 *   spawnImpl / sweep / sampler  injectable for tests
 */
export async function runHygienic(command, { cwd, lockRoot = cwd, id = null, release = () => {}, measure = false, env = {}, shell = false, stdio = 'inherit',
  log = message => console.error(`[lock] ${message}`), spawnImpl = spawn, sweep = sweepLeftovers, sampler: makeSampler = startSampler } = {}) {
  const base = lockBase(lockRoot);
  pruneTempDirs(base);
  const tmp = jobTempDir(base, id ?? `local-${process.pid}-${Date.now().toString(36)}`);
  let tracker = null;
  const sampler = measure ? makeSampler({ onSample: sample => { tracker?.add(sample); } }) : null;
  const startedAt = Date.now();
  const child = spawnImpl(command[0], command.slice(1), { stdio, shell, cwd, env: { ...process.env, ...tempEnv(tmp), ...env } });
  tracker = new PeakTracker(child.pid, startedAt);
  sampler?.track?.(child.pid, startedAt);
  release.adopt?.(child); // the lock stays held while this job runs, even if the holder is killed
  const code = await new Promise(done => {
    child.on('exit', (status, signal) => done(status ?? (signal ? 1 : 0)));
    child.on('error', () => { if (child.pid === undefined) done(127); });
  });
  sampler?.stop();
  let leftovers = [];
  try { leftovers = sweep(child.pid, startedAt, { exempt: sampler?.pid ? [sampler.pid] : [] }); } catch { /* best effort */ }
  if (leftovers.length) log(`stopped ${leftovers.length} process(es) the command left running (${leftovers.join(', ')})`);
  release();
  removeQuietly(tmp);
  const { samples, ...peaks } = tracker.peaks;
  return { code, peaks: samples ? peaks : null, leftovers: leftovers.length };
}
