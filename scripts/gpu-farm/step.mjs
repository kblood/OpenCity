// R3 farm: running one step of a job, and cleaning up after it. Split out of runner.mjs so the failure modes that hung
// jobs on the 5090 can be tested without a broker (tests/gpu-farm.test.js).
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readlinkSync, rmSync } from 'node:fs';
import { STEP_CAP_MS, STEP_GRACE_MS, descendantPids } from './core.mjs';

// Windows: every process with its start time and parent. Orphans keep their dead parent's pid, so a step's leftovers
// can still be traced back to it after the step exited.
function windowsProcesses() {
  const script = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToUniversalTime().ToString(\'o\'))" }';
  const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return String(run.stdout ?? '').split(/\r?\n/).map(line => line.trim().split(' ')).filter(parts => parts.length === 3)
    .map(([pid, ppid, started]) => ({ pid: Number(pid), ppid: Number(ppid), started: Date.parse(started) }));
}

// Linux: processes still running in the job checkout. A step's leftovers can be in their own process group (Puppeteer
// starts Chrome detached), and orphans are re-parented, so they are found by working directory instead.
function linuxLeftovers(dir) {
  const pids = [];
  if (!dir) return pids;
  for (const name of readdirSync('/proc')) {
    const pid = Number(name);
    if (!pid || pid === process.pid) continue;
    try {
      const cwd = readlinkSync(`/proc/${pid}/cwd`);
      if (cwd === dir || cwd.startsWith(`${dir}/`)) pids.push(pid);
    } catch { /* gone, or not ours */ }
  }
  return pids;
}

/**
 * Stops a step and everything it started, also after the step's own process has exited (its children may still be
 * running and holding its output pipes). The step is found by the pid recorded when it was spawned (`child.pid`,
 * `child.startedAt`). Every blocking call has a timeout: this runs on the runner's event loop, which also heartbeats
 * the job. Returns how many leftover processes it found.
 */
export function killStepTree(child, { windows = process.platform === 'win32', dir = null } = {}) {
  if (!child.pid) return 0;
  const alive = child.exitCode === null && child.signalCode === null;
  if (windows) {
    const leftovers = descendantPids(windowsProcesses(), child.pid, child.startedAt);
    for (const pid of alive ? [child.pid, ...leftovers] : leftovers) {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 20_000 });
    }
    return leftovers.length;
  }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone */ }
  if (alive) { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  const leftovers = linuxLeftovers(dir);
  for (const pid of leftovers) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
  return leftovers.length;
}

/**
 * Runs argv and resolves its exit code (124 on the step cap, 137 when `child.memoryGuard` was set, 127 when it cannot
 * start). It resolves when the step's own process exits (plus at most `graceMs` for output still buffered), never
 * later: processes the step started that still hold its stdout/stderr are stopped, not waited for, and the cap stops
 * the whole tree by the recorded pid. Whatever the step left running is swept before this resolves.
 *   out(text)       the step's output          note(text)   a runner message for the job log
 *   onStart(child)  the child was spawned      onEnd()      the step is over (resolved or about to)
 *   kill(child)     stops a step's tree (default: killStepTree)
 *   hide            Windows: start the step's windows hidden (default). A Unity player must not be: a player whose window
 *                   starts hidden (SW_HIDE) keeps its loop running but draws nothing (0 draw calls, no GPU time, a black
 *                   back buffer), so its smoke numbers are void.
 *   spawnImpl       as child_process.spawn (tests)
 */
export function runStep(argv, { cwd, env = process.env, cap = STEP_CAP_MS, graceMs = STEP_GRACE_MS, windows = process.platform === 'win32', nice = 0,
  out = () => {}, note = () => {}, onStart = () => {}, onEnd = () => {}, dir = null, kill = null, label = argv.join(' '), hide = true, spawnImpl = spawn } = {}) {
  const stop = kill ?? (child => killStepTree(child, { windows, dir }));
  return new Promise(done => {
    note(`$ ${label}`);
    const [command, ...args] = nice ? ['nice', '-n', String(nice), ...argv] : argv;
    const child = spawnImpl(command, args, { cwd, env, detached: !windows, windowsHide: hide, shell: false });
    child.startedAt = Date.now();
    onStart(child);
    child.stdout?.on('data', data => out(data.toString()));
    child.stderr?.on('data', data => out(data.toString()));
    let grace = null;
    let finished = false;
    const finish = (code, signal) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(grace);
      // Nothing a step starts may outlive it: a leftover browser or server would hold the GPU and the next job's port.
      let leftovers = 0;
      try { leftovers = stop(child); } catch (error) { note(`could not stop the step's leftovers: ${error.message}`); }
      if (leftovers) note(`stopped ${leftovers} process(es) the step left running`);
      onEnd();
      done(child.capped ? 124 : child.memoryGuard ? 137 : code ?? (signal ? 1 : 0));
    };
    const timer = setTimeout(() => {
      note(`step cap ${cap >= 60_000 ? `${Math.round(cap / 60_000)} min` : `${cap / 1000} s`} reached, stopping`);
      child.capped = true;
      try { stop(child); } catch (error) { note(`could not stop the step: ${error.message}`); }
      // The step's own 'exit' ends it. If that never comes (an unkillable process), end it here after the grace.
      grace ??= setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); finish(null, 'SIGKILL'); }, graceMs);
    }, cap);
    child.on('error', error => { note(`spawn failed: ${error.message}`); if (child.pid === undefined) finish(127, null); });
    // 'close' waits for every process holding the step's stdout/stderr. If the step has exited but something it started
    // still holds them, stop waiting after graceMs: stop the leftovers and keep the step's own exit code.
    child.on('exit', (code, signal) => {
      clearTimeout(grace);
      grace = setTimeout(() => {
        note(`the step exited, but processes it started still held its output after ${graceMs / 1000} s; stopping them`);
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(code, signal);
      }, graceMs);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

/**
 * Deletes a folder without ever throwing: a Chrome that was still shutting down holds files in a job's temp dir, and an
 * EPERM from here used to escape the runner's `finally`, skip the upload and the `done` call, and leave the job claimed
 * (jmxcee5poc00d and six more, 2026-12-06). Returns true when it is gone.
 */
export function removeTree(path, { rm = rmSync, retries = 3 } = {}) {
  try { rm(path, { recursive: true, force: true, maxRetries: retries, retryDelay: 200 }); return true; }
  catch { return false; }
}
