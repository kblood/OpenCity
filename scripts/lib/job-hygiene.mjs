// Farm scheduling, stage 1: what every local job gets, from gpu-run --local, with-build-lock and the slot pool alike.
//   - its own temp folder (TMP/TEMP/TMPDIR), so a Chrome profile or a Vite cache never collides with a neighbour's and
//     is deleted when the job ends;
//   - a sweep after its own process exits: anything it started (start-time scoped, so a recycled pid is never hit) is
//     stopped before the lock is released. An orphaned Chrome used to keep its VRAM into the next lane's run.
// Only processes descended from the job's own recorded child pid are ever stopped, never anything found by name.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { checkoutLockBase } from '../build-lock.mjs';
import { descendantPids } from '../gpu-farm/core.mjs';
import { guardCheck, PeakTracker, startSampler } from './peaks.mjs';

/** Whether a command runs scripts/slot-batch.mjs, which samples and guards its own jobs (a second sampler would only add load). */
export const runsSlotBatch = command => command.some(word => /(^|[\\/])slot-batch\.mjs$/.test(String(word)));

/**
 * Whether a locked command gets the sampler and the guard's solo floors: only when this process holds the lock itself,
 * the job is not exclusive (a bench must not share the CPU with the sampler), it is not slot-batch, and OPENCITY_PEAKS is not 0.
 */
export function shouldMeasure(command, { cls, env = process.env } = {}) {
  const holder = !env.OPENCITY_FARM_JOB && env.OPENCITY_LOCK_HELD !== '1';
  return holder && cls !== 'exclusive' && !runsSlotBatch(command) && env.OPENCITY_PEAKS !== '0';
}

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

/** Ends one pid at once (TerminateProcess on Windows, SIGKILL elsewhere); never its tree. Best effort, never throws. */
export function killOne(pid) {
  try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
}

/**
 * Stops a running job's whole tree: `pid` (the process this script spawned) and every process descended from it that
 * started at or after `startedAt` (parent pid walk with creation-time checks, so a recycled pid is never hit; nothing is
 * found by name or command line). Top-down, so a parent cannot start a new child once its own children are gone, and
 * repeated (up to `passes`) for anything started meanwhile. On Windows this reaches a player that private-desktop.ps1
 * started on another desktop: it is that launcher's child. Returns the pids it stopped, root first.
 *   list / kill  injectable for tests
 */
export function stopTree(pid, startedAt, { list = listProcesses, kill = killOne, passes = 3, exempt = [] } = {}) {
  if (!pid) return [];
  const exempted = new Set([...exempt, process.pid]);
  const stopped = [];
  const done = new Set();
  for (let pass = 0; pass < passes; pass += 1) {
    let tree = [pid];
    let listed = false;
    try {
      const procs = list();
      listed = procs.length > 0; // listProcesses gives [] when the query failed: try again on the next pass
      tree = [pid, ...descendantPids(procs, pid, startedAt)];
    } catch { /* the root at least */ }
    const fresh = tree.filter(each => !done.has(each) && !exempted.has(each));
    if (!fresh.length && listed) break;
    for (const each of fresh) { kill(each); done.add(each); stopped.push(each); }
  }
  return stopped;
}

/** Seconds from a --timeout value: 1800, 1800s, 30m, 2h. null when absent or not a positive duration. */
export function timeoutSeconds(value) {
  if (value === undefined || value === null || value === true || value === '') return null;
  const match = /^(\d+(?:\.\d+)?)\s*(s|m|h)?$/i.exec(String(value).trim());
  if (!match) return null;
  const seconds = Number(match[1]) * { s: 1, m: 60, h: 3600 }[(match[2] ?? 's').toLowerCase()];
  return seconds > 0 ? seconds : null;
}

/**
 * Stops whatever a job's own process left running after it exited: the descendants of `pid` started at or after
 * `startedAt` (an orphan on Windows keeps its dead parent's pid as ParentProcessId). Returns the pids it stopped.
 *   seen    pids the job's sampler saw in its tree while it ran (PeakTracker.seen). When given (non-empty), only those and
 *           processes descended from one of them are stopped: once the root has exited, Windows may hand its pid to a new
 *           process, whose children would otherwise look like this job's leftovers.
 *   exempt  pids never stopped (the sampler, the other running jobs' trees)
 *   list / stop  injectable for tests
 */
export function sweepLeftovers(pid, startedAt, { list = listProcesses, stop = stopPid, exempt = [], seen = null } = {}) {
  if (!pid) return [];
  const exempted = new Set(exempt);
  let leftovers = [];
  try {
    const procs = list();
    leftovers = descendantPids(procs, pid, startedAt).filter(each => !exempted.has(each) && each !== process.pid);
    if (seen && seen.size) {
      const parent = new Map(procs.map(proc => [proc.pid, proc.ppid]));
      const fromSeen = each => {
        for (let at = each, hops = 0; at && at !== pid && hops < 64; at = parent.get(at), hops += 1) if (seen.has(at) && at !== pid) return true;
        return false;
      };
      leftovers = leftovers.filter(fromSeen);
    }
  } catch { return []; }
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
 * outlives the lock. With `measure`, the command's process tree is sampled (peak VRAM, commit, GPU shared usage) and the
 * guard's solo floors run on every sample (peaks.mjs guardCheck: free commit under 6 GB, one process past 32 GB private,
 * Linux MemAvailable / VRAM %): a breach stops the job's tree (exit 137). That is the C16 protection for one local job.
 * Without `measure` (benches and other exclusive jobs, so no sampler load skews their numbers) there is no guard.
 * Resolves { code, peaks, guard } (peaks null when nothing was sampled; guard null or { reason, at }).
 *   command   argv; env   extra env on top of process.env; shell, windowsHide   as child_process.spawn (windowsHide: a
 *             headless Unity player job starts hidden; cmd.exe does not pass SW_HIDE on, so gpu-run runs such a job
 *             through scripts/lib/hidden-steps.mjs without a shell)
 *   guard     guard floor overrides (peaks.mjs DEFAULT_GUARD), null turns the guard off; cls   the job's class
 *   timeoutMs the job's wall-clock limit (gpu-run --timeout), 0/null = none. When it passes, the job's whole tree is
 *             stopped (stopTree: the spawned pid and its descendants, the private-desktop player included), a
 *             "[timeout]" line is printed, and the result is exit 124 with `timedOut: true`. If the spawned process
 *             still has not exited `killGraceMs` later (unkillable), this resolves anyway, so the lock is released.
 *   spawnImpl / sweep / sampler / stop / stopTree  injectable for tests
 */
export async function runHygienic(command, { cwd, lockRoot = cwd, id = null, release = () => {}, measure = false, env = {}, shell = false, windowsHide = false, stdio = 'inherit',
  guard = {}, cls = 'gpu', log = message => console.error(`[lock] ${message}`), spawnImpl = spawn, sweep = sweepLeftovers, sampler: makeSampler = startSampler,
  stop = stopPid, platform = process.platform, timeoutMs = 0, killGraceMs = 15_000, stopTree: stopJobTree = stopTree,
  say = message => console.error(message) } = {}) {
  const base = checkoutLockBase(lockRoot);
  pruneTempDirs(base);
  const tmp = jobTempDir(base, id ?? `local-${process.pid}-${Date.now().toString(36)}`);
  let tracker = null;
  let child = null;
  let tripped = null;
  const onSample = sample => {
    if (!tracker) return;
    const usage = tracker.add(sample);
    if (guard === null || tripped || !child?.pid || child.exitCode !== null) return;
    const breach = guardCheck(sample, [{ id: 'job', class: cls, startedAt, usage }], guard, { platform });
    if (!breach) return;
    tripped = { reason: breach.reason, at: new Date().toISOString() };
    log(`GUARD: ${breach.reason}; stopping the job's tree (pid ${child.pid})`);
    stop(child.pid, { platform });
  };
  const sampler = measure ? makeSampler({ onSample }) : null;
  const startedAt = Date.now();
  child = spawnImpl(command[0], command.slice(1), { stdio, shell, windowsHide, cwd, env: { ...process.env, ...tempEnv(tmp), ...env } });
  tracker = new PeakTracker(child.pid, startedAt);
  sampler?.track?.(child.pid, startedAt);
  release.adopt?.(child); // the lock stays held while this job runs, even if the holder is killed
  let timedOut = false;
  let deadline = null;
  let grace = null;
  const code = await new Promise(done => {
    child.on('exit', (status, signal) => { clearTimeout(grace); done(status ?? (signal ? 1 : 0)); });
    child.on('error', () => { if (child.pid === undefined) done(127); });
    if (timeoutMs > 0 && child.pid) {
      deadline = setTimeout(() => {
        timedOut = true;
        let stopped = [];
        try { stopped = stopJobTree(child.pid, startedAt, { exempt: sampler?.pid ? [sampler.pid] : [] }); } catch { /* best effort */ }
        say(`[timeout] the job ran past its ${Math.round(timeoutMs / 1000)} s timeout; stopped its process tree (root pid ${child.pid}): `
          + `${stopped.length ? stopped.join(', ') : 'nothing was left to stop'}`);
        grace = setTimeout(() => { say(`[timeout] pid ${child.pid} has not exited ${killGraceMs / 1000} s after the kill; releasing the lock anyway`); done(124); }, killGraceMs);
      }, timeoutMs);
    }
  });
  clearTimeout(deadline);
  clearTimeout(grace);
  sampler?.stop();
  let leftovers = [];
  try { leftovers = sweep(child.pid, startedAt, { exempt: sampler?.pid ? [sampler.pid] : [], seen: tracker.seen }); } catch { /* best effort */ }
  if (leftovers.length) log(`stopped ${leftovers.length} process(es) the command left running (${leftovers.join(', ')})`);
  release();
  removeQuietly(tmp);
  const { samples, ...peaks } = tracker.peaks;
  return { code: timedOut ? 124 : tripped ? 137 : code, peaks: samples ? peaks : null, leftovers: leftovers.length, guard: tripped, timedOut };
}
