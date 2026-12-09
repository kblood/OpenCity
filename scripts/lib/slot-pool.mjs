// Farm scheduling, stage 1: running several jobs side by side inside one hold of the machine's lock. Used by
// scripts/slot-batch.mjs now and by the farm runner in stage 2.
//   - each job gets its own temp folder, OPENCITY_SLOT=k (scripts/lib/slot-port.mjs shifts its ports) and its env;
//   - the child pid is recorded; after the child exits its start-time-scoped leftovers are swept and the temp folder goes;
//   - on exit, an uncaught error or a signal, every recorded child tree is stopped (killTreeSync), so a crashed host
//     cannot leak smokes past the lock;
//   - the guard (scripts/lib/peaks.mjs guardCheck) runs on every sample and stops the job causing a breach (else the
//     youngest); a job already being stopped is not picked again;
//   - concurrentWith records which jobs overlapped in time (symmetric).
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { killTreeSync } from '../build-lock.mjs';
import { guardCheck, PeakTracker } from './peaks.mjs';
import { jobTempDir, removeQuietly, sweepLeftovers, tempEnv } from './job-hygiene.mjs';

export class SlotPool {
  /**
   * tempBase  the folder whose .build-tmp/ holds job temp folders
   * guard     guard floors (peaks.mjs DEFAULT_GUARD overrides); null turns the guard off
   * onBreach  (breach, handle) after the victim was stopped
   * killTree / sweep  injectable for tests
   */
  constructor({ tempBase, guard = {}, platform = process.platform, log = () => {}, onBreach = () => {}, onSample = () => {}, sampler = null,
    killTree = killTreeSync, sweep = sweepLeftovers } = {}) {
    Object.assign(this, { tempBase, guard, platform, log, onBreach, onSampleHook: onSample, sampler, killTree, sweep });
    this.running = new Map();
    this.finished = [];
    this.breaches = [];
    this.installed = null;
  }

  /** Stops every recorded child tree from exit, uncaught-error and signal handlers. Idempotent. */
  install() {
    if (this.installed) return this;
    const onExit = () => this.killAllSync('host exiting');
    const onSignal = signal => { this.killAllSync(signal); process.exit(130); };
    const onError = error => { this.killAllSync(`uncaught ${error?.message ?? error}`); console.error(error); process.exit(1); };
    process.on('exit', onExit);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])]) process.on(signal, onSignal);
    process.on('uncaughtException', onError);
    process.on('unhandledRejection', onError);
    this.installed = { onExit, onSignal, onError };
    return this;
  }

  uninstall() {
    if (!this.installed) return;
    const { onExit, onSignal, onError } = this.installed;
    process.off('exit', onExit);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.off(signal, onSignal);
    process.off('uncaughtException', onError);
    process.off('unhandledRejection', onError);
    this.installed = null;
  }

  killAllSync(why = 'stopping') {
    for (const handle of this.running.values()) {
      if (handle.child.exitCode !== null || handle.child.signalCode !== null) continue;
      this.log(`${handle.id}: ${why}; stopping its tree (pid ${handle.child.pid})`);
      try { this.killTree(handle.child.pid); } catch { /* best effort */ }
    }
  }

  /**
   * Starts a job. job: { id, argv, cwd, env, slot, class, logFile, capMs, meta }. argv[0] 'node' runs this node.
   * Resolves `handle.done` to the result: { id, slot, code, wallMs, startedAt, endedAt, peaks, concurrentWith, guard, capped, leftovers }.
   */
  start(job) {
    const tmp = jobTempDir(this.tempBase, `${job.id}-${Date.now().toString(36)}`);
    const env = { ...process.env, ...job.env, ...tempEnv(tmp), OPENCITY_SLOT: String(job.slot ?? 0), OPENCITY_SMOKE_GPU: '1' };
    // A fixed port override would put every slot on one port (the port scan assumes slotPort-shifted defaults).
    if (env.OPENCITY_SMOKE_PORT !== undefined) {
      this.log(`${job.id}: ignoring OPENCITY_SMOKE_PORT=${env.OPENCITY_SMOKE_PORT} (ports come from the slot)`);
      delete env.OPENCITY_SMOKE_PORT;
    }
    const [command, ...args] = job.argv[0] === 'node' ? [process.execPath, ...job.argv.slice(1)] : job.argv;
    let fd = 'ignore';
    if (job.logFile) { mkdirSync(dirname(job.logFile), { recursive: true }); fd = openSync(job.logFile, 'a'); }
    const startedAt = Date.now();
    const child = spawn(command, args, { cwd: job.cwd, env, stdio: ['ignore', fd, fd], windowsHide: true, shell: false });
    if (typeof fd === 'number') closeSync(fd);
    const handle = { id: job.id, slot: job.slot ?? 0, class: job.class ?? 'gpu', meta: job.meta ?? {}, child, startedAt, tmp,
      tracker: new PeakTracker(child.pid, startedAt), concurrentWith: new Set(), guard: null, capped: false, usage: null };
    for (const other of this.running.values()) { other.concurrentWith.add(job.id); handle.concurrentWith.add(other.id); }
    this.running.set(job.id, handle);
    this.sampler?.track?.(child.pid, startedAt);
    this.log(`${job.id}: started in slot ${handle.slot} (pid ${child.pid}): ${job.argv.join(' ')}`);
    const cap = job.capMs ? setTimeout(() => {
      handle.capped = true;
      this.log(`${job.id}: cap of ${Math.round(job.capMs / 1000)} s reached; stopping its tree`);
      try { this.killTree(child.pid); } catch { /* best effort */ }
    }, job.capMs) : null;
    handle.done = new Promise(resolve => {
      let settled = false;
      const end = (code, signal, spawnError = null) => {
        if (settled) return;
        settled = true;
        clearTimeout(cap);
        // Scoped to the pids this job's tree was seen with, and never a pid another running job owns (pid reuse).
        const others = [...this.running.values()].filter(other => other !== handle)
          .flatMap(other => [other.child.pid, ...(other.usage?.pids ?? []), ...other.tracker.seen]);
        const leftovers = child.pid ? this.sweep(child.pid, startedAt, { seen: handle.tracker.seen, exempt: [...others, ...(this.sampler?.pid ? [this.sampler.pid] : [])] }) : [];
        if (leftovers.length) this.log(`${job.id}: stopped ${leftovers.length} process(es) it left running`);
        removeQuietly(tmp);
        this.sampler?.untrack?.(child.pid);
        this.running.delete(job.id);
        const endedAt = Date.now();
        const result = { id: job.id, slot: handle.slot, class: handle.class, meta: handle.meta, pid: child.pid ?? null,
          code: handle.capped ? 124 : handle.guard ? 137 : spawnError ? 127 : code ?? (signal ? 1 : 0),
          wallMs: endedAt - startedAt, startedAt, endedAt, peaks: { ...handle.tracker.peaks }, concurrentWith: [...handle.concurrentWith].sort(),
          guard: handle.guard, capped: handle.capped, leftovers: leftovers.length, spawnError };
        this.finished.push(result);
        this.log(`${job.id}: exit ${result.code} after ${Math.round(result.wallMs / 1000)} s`);
        resolve(result);
      };
      child.on('error', error => { if (child.pid === undefined) end(null, null, error.message); });
      child.on('exit', (code, signal) => end(code, signal));
    });
    return handle;
  }

  /** Feeds one sample: updates every running job's peaks, then runs the guard. Returns the breach or null. */
  onSample(sample) {
    const jobs = [];
    for (const handle of this.running.values()) {
      if (handle.child.exitCode !== null) continue;
      handle.usage = handle.tracker.add(sample);
      jobs.push({ id: handle.id, class: handle.class, startedAt: handle.startedAt, usage: handle.usage, stopping: Boolean(handle.guard || handle.capped) });
    }
    try { this.onSampleHook(sample, jobs); } catch { /* reporting only */ }
    if (this.guard === null || !jobs.length) return null;
    const breach = guardCheck(sample, jobs, this.guard, { platform: this.platform });
    if (!breach) return null;
    const victim = this.running.get(breach.victim);
    if (!victim || victim.guard) return null; // guardCheck never names a job that is already stopping
    victim.guard = { reason: breach.reason, at: Date.now(), runningWith: jobs.map(job => job.id).filter(id => id !== victim.id) };
    this.log(`GUARD: ${breach.reason}; stopping ${victim.id} (pid ${victim.child.pid})`);
    try { this.killTree(victim.child.pid); } catch { /* best effort */ }
    this.breaches.push({ ...breach, at: victim.guard.at });
    try { this.onBreach(breach, victim); } catch { /* reporting only */ }
    return breach;
  }

  /** Resolves when every running job has ended. */
  async drain() {
    await Promise.all([...this.running.values()].map(handle => handle.done));
  }
}

/** The lowest slot index in 0..max-1 that no running job uses and `allowed` (ports outside excluded ranges) permits. */
export function freeSlotIndex(pool, max, allowed = () => true) {
  const used = new Set([...pool.running.values()].map(handle => handle.slot));
  for (let slot = 0; slot < max; slot += 1) if (!used.has(slot) && allowed(slot)) return slot;
  return null;
}

export const logPath = (out, id) => join(out, `${id}.log`);
