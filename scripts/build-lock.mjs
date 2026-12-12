import { mkdirSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, utimesSync, watch, writeFileSync, existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LAUNCHER_VERSION, MIN_LOCK_LAUNCHER } from './lib/launcher-version.mjs';

// Shared browser-build lock: the directory `~/.opencity/locks/.build-lock-v5` (lockBase, LOCK below) holds one
// `owner-<pid>-<time>-<uuid>.json`. One folder per user, whatever checkout a launcher runs from (launcher v5): a separate
// clone without OPENCITY_LOCK_ROOT used to take a lock of its own in its own folder and ran next to the real holder.
// The directory can vanish at any moment (another lane reclaims a stale owner, a PowerShell wrapper runs
// Remove-Item, antivirus holds a handle on Windows). None of that may end a run: ENOENT or a transient
// EPERM/EBUSY/EACCES while taking or releasing the lock means "look again", never "exit".
// The job a holder runs gets an owner file of its own (`release.adopt(child)`), so killing only the holder (as a
// `Stop-Process` on every gpu-run did on 2026-12-05) cannot hand the GPU to the next lane while the job still runs.

const ownerPattern = /^owner-(\d+)-(\d+)-[\da-f-]+\.json$/;
const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
const transient = new Set(['ENOENT', 'EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY', 'EEXIST']);
// A directory with no owner file is a crash between mkdir and the owner write, or a lane about to write.
const EMPTY_GRACE_MS = 10_000;

// Fairness: waiters queue in `<root>/.build-lock-queue` with numbered tickets (`ticket-<n>.json`, n = highest + 1,
// created exclusively), and only the lowest live ticket may take the lock. The winner drops its ticket, so a
// process that releases and asks again queues behind everyone already waiting. A ticket is reaped when its pid
// is dead or its waiter stopped refreshing it. The lock directory and owner files are unchanged, so processes
// running older code still interoperate (they just do not queue). If the queue directory is unusable the lock
// falls back to the old first-come polling rather than failing.
// The lock and its queue are named after MIN_LOCK_LAUNCHER (scripts/lib/launcher-version.mjs): only a launcher that
// knows the current name can take the GPU lock. Older names are RETIRED: `retireOldLocks` turns each into a plain file
// once nobody holds it, so code from before (v1-v3: `.build-lock`) fails with ENOTDIR the moment it asks for the lock,
// before anything starts, instead of running its job on this PC's desktop next to the real lock holder (2026-12-11: a
// v1 worktree's gpu-run took `.build-lock` and ran its job on the user's desktop; the broker's 409 came after).
// Launcher v5 retires them in the per-user folder and in every old lock folder it knows (OPENCITY_LOCK_ROOT, the main
// checkout of the job's and of this script's repo); scripts/orphan-shells.mjs retires them in separate clones too.
export const lockNames = (version = MIN_LOCK_LAUNCHER) => version <= 3
  ? { lock: '.build-lock', queue: '.build-lock-queue' } : { lock: `.build-lock-v${version}`, queue: `.build-lock-v${version}-queue` };
export const LOCK = lockNames().lock;
export const QUEUE = lockNames().queue;
/** Lock names of older launcher generations: each becomes a file (never a directory again) at the first new acquire. */
export const RETIRED_LOCKS = [...new Set(Array.from({ length: Math.max(0, MIN_LOCK_LAUNCHER - 3) }, (_, i) => lockNames(3 + i).lock))];
const RETIRED_TEXT = `RETIRED: this PC's GPU lock is ~/.opencity/locks/${LOCK} (launcher v${MIN_LOCK_LAUNCHER}+). Code that still asks for this name `
  + 'is an out-of-date checkout and would show windows on the user desktop: rebase your worktree on origin/master and '
  + 'run its own scripts/gpu-run.mjs. Running a GPU, browser or player job without the lock breaks the rules (docs/GPU_FARM.md).\n';
const ticketPattern = /^ticket-(\d+)\.json$/;
const TICKET_STALE_MS = 60_000;
const HEAD_POLL_MS = 100;
const WAITER_POLL_MS = 10_000; // the longest a waiter goes without refreshing its ticket

function dead(pid) {
  try { process.kill(pid, 0); }
  catch (error) { return error.code === 'ESRCH'; }
  return false;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Runs one filesystem step. A step that fails with a transient code is reported as `false`.
function attempt(step) {
  try { step(); return true; }
  catch (error) {
    if (transient.has(error.code)) return false;
    throw error;
  }
}

// Removes the owner files named in `owners` and then the directory. Every step tolerates a lock that
// has already gone, so two reclaimers or a reclaimer and a releaser never throw at each other.
function removeLock(lock, owners) {
  for (const owner of owners) attempt(() => unlinkSync(resolve(lock, owner)));
  return attempt(() => rmdirSync(lock));
}

function tickets(queue) {
  let names;
  try { names = readdirSync(queue); } catch { return []; }
  return names.map((name) => [name, ticketPattern.exec(name)]).filter(([, match]) => match)
    .map(([name, match]) => ({ name, n: Number(match[1]) })).sort((a, b) => a.n - b.n);
}

// Takes the next ticket; null when the queue cannot be used (then the caller polls the old way).
function takeTicket(queue, base) {
  for (let tries = 0; tries < 50; tries += 1) {
    try { mkdirSync(queue); }
    catch (error) {
      if (error.code === 'ENOENT' && !existsSync(base)) throw error;
      if (error.code !== 'EEXIST' && !transient.has(error.code)) return null;
    }
    const n = (tickets(queue).at(-1)?.n ?? 0) + 1;
    const name = `ticket-${n}.json`;
    try {
      writeFileSync(resolve(queue, name), JSON.stringify({ pid: process.pid, time: Date.now(), launcher: LAUNCHER_VERSION }), { flag: 'wx' });
      return name;
    } catch (error) {
      if (!transient.has(error.code)) return null;
    }
  }
  return null;
}

// A ticket is live while its pid runs and its waiter keeps touching it. A file still being written (empty) counts
// as live until it is stale.
function liveTicket(queue, name) {
  const path = resolve(queue, name);
  let age;
  try { age = Date.now() - statSync(path).mtimeMs; } catch { return false; }
  let pid = 0;
  try { pid = Number(JSON.parse(readFileSync(path, 'utf8')).pid) || 0; } catch { /* being written */ }
  if (age < TICKET_STALE_MS && !(pid && dead(pid))) return true;
  attempt(() => unlinkSync(path));
  return false;
}

// True when no live ticket is older than ours.
function myTurn(queue, mine) {
  const n = Number(ticketPattern.exec(mine)[1]);
  return tickets(queue).every((ticket) => ticket.n >= n || !liveTicket(queue, ticket.name));
}

function inspect(lock) {
  let entries;
  try { entries = readdirSync(lock); }
  catch (error) {
    if (transient.has(error.code)) return { state: 'gone' };
    throw error;
  }
  if (entries.length === 0) {
    let age = 0;
    try { age = Date.now() - statSync(lock).mtimeMs; }
    catch (error) { if (transient.has(error.code)) return { state: 'gone' }; throw error; }
    return age > EMPTY_GRACE_MS ? { state: 'stale', owners: [] } : { state: 'held' };
  }
  const matches = entries.map((name) => ownerPattern.exec(name));
  if (!matches.every(Boolean)) return { state: 'held' };
  const live = matches.filter((match) => !dead(Number(match[1])));
  // A job's own entry (see `adopt`) keeps the lock while the job runs, even after its holder was killed. Its pid only
  // counts while it is still that job: a process that later got the same pid started after the entry was written.
  if (live.every((match) => !jobRunning(lock, match[0], Number(match[1])))) return { state: 'stale', owners: entries };
  return { state: 'held' };
}

// Entries written by `adopt` carry { job: true, time }. Any other live owner is a holder and counts as running.
const jobVerdicts = new Map();
function jobRunning(lock, name, pid) {
  let entry = null;
  try { entry = JSON.parse(readFileSync(resolve(lock, name), 'utf8')); } catch { return true; } // being written
  if (!entry?.job) return true;
  if (!jobVerdicts.has(name)) {
    const started = processStartMs(pid);
    jobVerdicts.set(name, started === null || started <= Number(entry.time) + 2000);
  }
  return jobVerdicts.get(name);
}

// When a process started (ms since the epoch), or null when that cannot be told. Only called for an entry whose
// holder is gone, so the cost of asking PowerShell is rare.
export function processStartMs(pid) {
  try {
    if (process.platform === 'win32') {
      const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `(Get-Process -Id ${Number(pid)} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`],
      { encoding: 'utf8', timeout: 15_000, windowsHide: true });
      const ms = Date.parse(result.stdout.trim());
      return Number.isFinite(ms) ? ms : null;
    }
    if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${Number(pid)}/stat`, 'utf8');
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
      const boot = Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))[1]);
      return Number.isFinite(ticks) && Number.isFinite(boot) ? boot * 1000 + ticks * 10 : null; // CLK_TCK 100
    }
  } catch { /* unknown */ }
  return null;
}

// Kills `pid` and everything it started, synchronously (it runs from exit handlers).
export function killTreeSync(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', timeout: 15_000, windowsHide: true });
    return;
  }
  const children = new Map();
  try {
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
        const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
        if (!children.has(ppid)) children.set(ppid, []);
        children.get(ppid).push(Number(name));
      } catch { /* exited */ }
    }
  } catch { /* no /proc: only the process itself */ }
  const tree = [pid];
  for (let i = 0; i < tree.length; i += 1) tree.push(...(children.get(tree[i]) ?? []));
  for (const each of tree) { try { process.kill(each, 'SIGKILL'); } catch { /* gone */ } }
}

/** This user's lock folder, the one every launcher on this PC queues in (launcher v5). */
export const LOCKS_HOME = resolve(homedir(), '.opencity', 'locks');

/** Is this process node's test runner (a test file)? Only then may a lock live anywhere but LOCKS_HOME. */
export const underTest = (env = process.env, execArgv = process.execArgv) => Boolean(env.NODE_TEST_CONTEXT) || execArgv.some(arg => /^--test\b/.test(arg));

/**
 * The folder that holds this PC's GPU lock: LOCKS_HOME, whatever `root` or OPENCITY_LOCK_ROOT say (a lane that sets
 * OPENCITY_LOCK_ROOT queues with everyone else). Only under node's test runner does the lock stay where the tests put
 * it: OPENCITY_TEST_LOCKS_DIR, else the pre-v5 place (checkoutLockBase: OPENCITY_LOCK_ROOT, else the checkout), so a
 * test never touches this PC's real lock.
 */
export function lockBase(root, env = process.env, execArgv = process.execArgv) {
  if (underTest(env, execArgv)) return resolve(env.OPENCITY_TEST_LOCKS_DIR || checkoutLockBase(root ?? '.', env));
  return LOCKS_HOME;
}

/**
 * The folder whose lock a checkout used before launcher v5 (and where its job temp folders still go): OPENCITY_LOCK_ROOT
 * if set, else the repo's main checkout. A linked git worktree (`.git` is a file naming `<main>/.git/worktrees/<name>`)
 * maps to its main checkout. Launcher v5 retires the old lock names there (legacyLockBases).
 */
export function checkoutLockBase(root, env = process.env) {
  if (env.OPENCITY_LOCK_ROOT) return resolve(env.OPENCITY_LOCK_ROOT);
  const here = resolve(root);
  try {
    const dotGit = resolve(here, '.git');
    if (!statSync(dotGit).isFile()) return here;
    const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
    if (!gitdir) return here;
    const linked = resolve(here, gitdir);
    const common = resolve(linked, readFileSync(resolve(linked, 'commondir'), 'utf8').trim());
    // The common dir is <main>/.git for an ordinary repo; a bare or unusual layout keeps the checkout's own lock.
    return /[\\/]\.git$/.test(common) ? resolve(common, '..') : here;
  } catch { return here; }
}

/** This script's own checkout (its main checkout's folder is an old lock folder too). */
const SCRIPT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The old (pre-v5) lock folders a launcher retires the old lock names in: OPENCITY_LOCK_ROOT, the main checkout of
 * `root` (the job's checkout) and of this script's checkout, when they exist. Never the current lock folder.
 */
export function legacyLockBases(root, env = process.env, execArgv = process.execArgv) {
  if (underTest(env, execArgv)) return []; // tests pass `legacy` themselves
  const bases = [env.OPENCITY_LOCK_ROOT ? resolve(env.OPENCITY_LOCK_ROOT) : null, root ? checkoutLockBase(root, { ...env, OPENCITY_LOCK_ROOT: '' }) : null,
    checkoutLockBase(SCRIPT_ROOT, { ...env, OPENCITY_LOCK_ROOT: '' })];
  const current = lockBase(root, env, execArgv).toLowerCase();
  return [...new Set(bases.filter(Boolean))].filter(base => base.toLowerCase() !== current && existsSync(base));
}

/**
 * Why a caller may not take the GPU lock, or null. Only a launcher (gpu-run, with-build-lock, a7g-locked, m1c-locked,
 * the farm runner) passes `launcher` (its LAUNCHER_VERSION): it runs the job on a private desktop under the lock. A
 * script that asks for the lock by itself (a smoke started bare, `node scripts/x-smoke.mjs`) would start Chrome or a
 * player on the user's desktop, so it is refused unless OPENCITY_ALLOW_VISIBLE=1 (the owner's visible opt-in).
 */
export function lockClientProblem(launcher, { env = process.env, script = process.argv[1] ?? 'this script' } = {}) {
  if ((Number(launcher) || 0) >= MIN_LOCK_LAUNCHER) return null;
  if (env.OPENCITY_ALLOW_VISIBLE === '1') return null;
  const name = String(script).replace(/\\/g, '/').replace(/^.*\/scripts\//, 'scripts/');
  return `REFUSED (nothing was started): ${name} asked for this PC's GPU lock without a launcher`
    + `${launcher ? ` (launcher v${launcher}, the lock needs v${MIN_LOCK_LAUNCHER}+)` : ''}. A job holding the lock bare runs on the user's `
    + `desktop; run it as \`node scripts/gpu-run.mjs -- node ${name} ...\` from your own up-to-date worktree. A GPU, browser or `
    + 'player job that runs without the lock, or takes it without a launcher, breaks the rules (docs/GPU_FARM.md "For lanes").';
}

const pauseFor = (ms, signal) => new Promise((done, fail) => {
  const onAbort = () => { clearTimeout(timer); fail(signal.reason ?? new DOMException('This operation was aborted', 'AbortError')); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); done(); }, Math.max(0, ms));
  signal?.addEventListener('abort', onAbort, { once: true });
});

/**
 * Turns every retired lock name under `base` (RETIRED_LOCKS) into a plain file. A retired lock an old holder still has
 * is waited for (its job runs to the end; nobody can take that name again afterwards). Resolves when every name is a
 * file; rejects on `signal` or after `deadline` (ms since the epoch).
 */
export async function retireOldLocks(base, { names = RETIRED_LOCKS, deadline = Infinity, signal, pollMs = 1000 } = {}) {
  for (const name of names) {
    const path = resolve(base, name);
    for (let spins = 0; ; spins += 1) {
      signal?.throwIfAborted();
      let stat = null;
      try { stat = statSync(path); }
      catch (error) {
        if (error.code !== 'ENOENT' && !transient.has(error.code)) throw error;
        if (!existsSync(base)) throw error;
      }
      if (stat?.isFile()) break;
      if (!stat) {
        // EEXIST: an old client made it its lock a moment ago; look again.
        if (attempt(() => writeFileSync(path, RETIRED_TEXT, { flag: 'wx' }))) continue;
      } else {
        const seen = inspect(path);
        if (seen.state === 'stale') { removeLock(path, seen.owners); continue; }
        if (seen.state === 'gone') continue;
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${path}: an out-of-date launcher still holds the retired lock`);
      if (spins === 1) console.error(`[lock] waiting for an out-of-date launcher to finish with the retired ${name}; it is retired after that`);
      await pauseFor(Math.min(stat ? pollMs : 20, Math.max(0, deadline - Date.now())), signal);
    }
  }
}

export async function acquireBuildLock(root, { signal, timeoutMs = 20 * 60_000, pollMs = 2000, launcher = 0, base: given = null, legacy = null } = {}) {
  if (process.env.OPENCITY_LOCK_HELD === '1') return () => {};
  const refused = lockClientProblem(launcher);
  if (refused) throw Object.assign(new Error(refused), { code: 'ELAUNCHER' });
  // One lock per user and machine: ~/.opencity/locks (lockBase), whatever checkout `root` is. `base` is for tests.
  const base = given ? resolve(given) : lockBase(root);
  mkdirSync(base, { recursive: true });
  const lock = resolve(base, LOCK);
  const queue = resolve(base, QUEUE);
  const deadline = Date.now() + timeoutMs;
  // Old launchers' lock names become files first, here and in the old lock folders: from then on such a client cannot
  // take the GPU lock at all. The old folders are polled fast: an old waiter there takes a freed name within 100 ms.
  await retireOldLocks(base, { deadline, signal, pollMs: Math.min(pollMs, 1000) });
  for (const old of legacy ?? (given ? [] : legacyLockBases(root))) {
    await retireOldLocks(old, { deadline, signal, pollMs: Math.min(pollMs, 50) });
  }
  let owner;
  let time;
  let ticket = null;
  let wake = null;
  let watcher = null;
  const dropTicket = () => {
    if (ticket) attempt(() => unlinkSync(resolve(queue, ticket)));
    ticket = null;
  };
  // Sleeps `ms`, or less when the lock root changes (a release), or rejects when the caller aborts.
  const pause = (ms) => new Promise((done, fail) => {
    const finish = (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      wake = null;
      if (error) fail(error); else done();
    };
    const onAbort = () => finish(signal.reason ?? new DOMException('This operation was aborted', 'AbortError'));
    const timer = setTimeout(finish, ms);
    wake = () => finish();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  process.once('exit', dropTicket);
  try {
  while (!owner) {
    signal?.throwIfAborted();
    if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + lock);
    if (!ticket) {
      ticket = takeTicket(queue, base);
      if (ticket && !watcher) {
        try {
          watcher = watch(base, (event, name) => { if (!name || name === LOCK) wake?.(); });
          watcher.on('error', () => {}); // a watcher failure only costs the wake-up; polling still works
        } catch { watcher = null; }
      }
    } else if (!attempt(() => { const now = new Date(); utimesSync(resolve(queue, ticket), now, now); })) {
      ticket = null; // reaped while this process was stalled: queue again at the back
      continue;
    }
    if (ticket && !myTurn(queue, ticket)) {
      await pause(Math.min(pollMs, WAITER_POLL_MS, Math.max(0, deadline - Date.now())));
      continue;
    }
    let made = false;
    try { mkdirSync(lock); made = true; }
    catch (error) {
      if (error.code === 'ENOENT' && !existsSync(base)) throw error;
      if (!transient.has(error.code)) throw error;
    }
    if (made) {
      time = Date.now();
      const name = 'owner-' + process.pid + '-' + time + '-' + randomUUID() + '.json';
      // The directory may be removed between mkdir and this write; then look again from the top.
      if (attempt(() => writeFileSync(resolve(lock, name), JSON.stringify({ pid: process.pid, time, launcher: LAUNCHER_VERSION }), { flag: 'wx' }))) {
        let entries = [];
        try { entries = readdirSync(lock); } catch { /* checked below */ }
        if (entries.includes(name)) owner = name;
      }
      continue;
    }
    const seen = inspect(lock);
    if (seen.state === 'gone') continue;
    if (seen.state === 'stale') {
      removeLock(lock, seen.owners);
      continue;
    }
    if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + lock);
    await pause(Math.min(ticket ? HEAD_POLL_MS : pollMs, Math.max(0, deadline - Date.now())));
  }
  } finally {
    watcher?.close();
    dropTicket(); // held or given up: either way this waiter leaves the queue
    process.off('exit', dropTicket);
  }

  let released = false;
  let job = null;
  const handlers = Object.entries(signals).map(([name, code]) => [name, () => {
    // When the caller handles the signal, keep the lock through its cleanup. The exit handler (release) stops the job.
    if (process.listenerCount(name) === 1) process.exit(code);
  }]);
  const release = () => {
    if (released) return;
    released = true;
    process.off('exit', release);
    for (const [name, handler] of handlers) process.off(name, handler);
    // The lock never outlives this holder while its job runs on: a holder that ends early (signal, crash, error)
    // stops the job's whole tree before it lets go.
    if (job && job.child.exitCode === null && job.child.signalCode === null) {
      try { killTreeSync(job.child.pid); } catch { /* best effort; its owner entry still guards the lock */ }
      if (!dead(job.child.pid)) return; // still running: leave both entries, the job's keeps the lock until it ends
    }
    if (job?.guard) { try { process.kill(job.guard.pid); } catch { /* gone */ } }
    const mine = job ? [owner, job.name, ...(job.guard ? [job.guard.name] : [])] : [owner];
    // Never throw from release: it runs from `finally` and from the process exit handler.
    for (let tries = 0; tries < 10; tries += 1) {
      let entries;
      try { entries = readdirSync(lock); }
      catch (error) {
        if (error.code === 'ENOENT') return;
        sleepSync(100);
        continue;
      }
      // Our owner is gone: the directory was reclaimed and now belongs to another lane (or nobody).
      if (!entries.includes(owner)) return;
      if (removeLock(lock, mine) || !existsSync(lock)) return;
      sleepSync(100);
    }
  };
  // Registers the job this holder spawned: it gets its own owner entry, so the lock stays held while the job runs
  // even if the holder itself is killed outright (no exit handler runs then), and release() stops its tree first.
  release.adopt = (child) => {
    if (released || job || !child?.pid) return;
    let entries = [];
    try { entries = readdirSync(lock); } catch { return; }
    if (!entries.includes(owner)) return; // reclaimed: not ours to extend
    const time = Date.now();
    const name = 'owner-' + child.pid + '-' + time + '-' + randomUUID() + '.json';
    if (!attempt(() => writeFileSync(resolve(lock, name), JSON.stringify({ pid: child.pid, time, job: true, holder: process.pid }), { flag: 'wx' }))) return;
    job = { name, child, guard: null };
    // The guard (scripts/lock-guard.mjs) outlives a holder that is killed outright, stops the job's whole tree, and
    // only then lets the lock go. Detached, so it is not in this process's Windows job object and survives it.
    try {
      const id = randomUUID();
      const guard = spawn(process.execPath, [fileURLToPath(new URL('./lock-guard.mjs', import.meta.url)), lock,
        `owner-PID-${time}-${id}.json`, String(process.pid), String(child.pid), String(time - 5000)],
      { detached: true, stdio: 'ignore', windowsHide: true });
      guard.on('error', () => {});
      guard.unref();
      if (guard.pid) {
        const guardName = `owner-${guard.pid}-${time}-${id}.json`;
        if (attempt(() => writeFileSync(resolve(lock, guardName), JSON.stringify({ pid: guard.pid, time, job: true, guard: true }), { flag: 'wx' }))) {
          job.guard = { name: guardName, pid: guard.pid };
        } else { try { process.kill(guard.pid); } catch { /* gone */ } }
      }
    } catch { /* no guard: the job's own entry still holds the lock while the job's direct child lives */ }
  };
  process.once('exit', release);
  for (const [name, handler] of handlers) process.prependListener(name, handler);
  return release;
}
