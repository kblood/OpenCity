// The local launcher's version: how jobs started on this PC are kept off the user's desktop. Every launcher (gpu-run,
// with-build-lock, a7g-locked, m1c-locked, slot-batch) refuses to start anything when the checkout it runs from, the
// checkout it runs in, origin/master, the broker or a runner on this machine has a newer version than its own: an
// out-of-date checkout once ran OpenCity.exe the old way and opened a 2560x1440 window on the user's desktop.
//
// Bump LAUNCHER_VERSION in the same commit as any change to how local jobs are shown, hidden or placed on a desktop
// (scripts/lib/hidden-steps.mjs, scripts/lib/private-desktop.ps1, the visible opt-in), then redeploy the broker
// (docs/GPU_FARM.md). History:
//   1  headless Unity players run on a private desktop (85343ba6); no marker yet
//   2  every local step on Windows runs on a private desktop; --windowed / --headed / OPENCITY_PRIVATE_DESKTOP=0 need
//      OPENCITY_ALLOW_VISIBLE=1; GUI jobs prefer farm runners; this staleness guard
//   3  jobs and local records carry launcherVersion, and the broker refuses a submit without it (MIN_CLIENT_LAUNCHER) and
//      a claim from an older runner (MIN_RUNNER_LAUNCHER); runners refuse jobs from older clients; a headed / windowed
//      farm job runs only on a Windows runner's private desktop (runner `privateDesktop: true`); player steps are
//      headless on the farm too unless they say --windowed; Unity editor steps need an OpenCityUnity checkout whose
//      unity-run starts the editor on a private desktop; opencity-gpu-bench --headed refuses the user's desktop
//   4  the GPU lock itself is the gate (scripts/build-lock.mjs): it is named after MIN_LOCK_LAUNCHER (.build-lock-v4),
//      the old name `.build-lock` is retired (made a plain file, so v1-v3 code fails before it starts anything), and
//      acquireBuildLock refuses a caller that is not a launcher (a smoke run bare); gpu-run refuses an OpenCityUnity
//      checkout whose unity-run launcher marker is older than its origin/main's; every child process starts hidden
//   5  no listening socket on a non-loopback interface from a local job: a development Unity player's boot.config is
//      held to 127.0.0.1 (scripts/lib/player-network.mjs; its Listen player connection opened Windows Firewall prompts
//      on the user's desktop), and a local player step that would still listen is refused; the GPU lock lives in one
//      per-user folder (~/.opencity/locks/.build-lock-v5, scripts/build-lock.mjs lockBase) whatever the checkout, and
//      .build-lock-v4 is retired there and in every checkout's old lock folder; the origin marker cache is bounded
//      (CACHE_MAX_AGE_MS) and read with one git process (REF_TIMEOUT_MS), and the newest marker any clone of the repo
//      read on this PC counts too (originMarker latest)
//
// Round 6 kept v5 and tightened it: every local player (with or without --artifact) is guarded (gpu-run guardLocalPlayers),
// the watchdog retires the old lock names in every clone and worktree under the projects folder (any depth, bounded), and
// the broker refuses clients below v5.
//
// Round 7 kept v5 too: the guard no longer depends on parsing a command line for a player's name. hidden-steps.mjs (every
// local launcher: gpu-run, with-build-lock, a7g-locked, m1c-locked) scans the folders each step names (PATHEXT-resolved, also
// inside cmd /c, powershell -c, node -e strings and .bat / script files) for Unity players and holds their boot.config to
// loopback (logged), and while the step runs a watch stops any descendant Unity player whose boot.config is not loopback
// (OPENCITY_FOCUS_WATCH_MS, default 3000 ms gap between process queries, 0 = off). The clone sweep goes ten levels deep and
// includes test-results/.
//
// The origin marker checks fail closed (2026-12-11): when git cannot read origin/master's (or origin/main's) marker in
// time (a busy disk, a gc, a held lock), a launcher uses the last version it read from that repo (originMarker, cached
// in ~/.opencity/launcher-origin.json) when that read is at most 30 min old and, without one, refuses with a retry
// message. It never skips the check. When the ref still names the commit the cache was read from, no git runs at all.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export const LAUNCHER_VERSION = 5;
/**
 * The oldest launcher that can take this PC's GPU lock: the lock's directory carries this number (scripts/build-lock.mjs
 * lockNames), so code from before it does not even know where the lock is, and the older names are retired files.
 */
export const MIN_LOCK_LAUNCHER = 5;
/**
 * The oldest client whose jobs the broker queues and runners run. Clients before v3 do not send their version, so a job
 * without one is from a launcher that may start Chrome or a player on the user's desktop (an out-of-date checkout).
 * Focus guard round 6: v5, the version that holds players to loopback and retires the old lock names (a v3 or v4 checkout
 * got a 409 only when it was older than 3, so a stale lane kept submitting; it now gets the rebase message).
 */
export const MIN_CLIENT_LAUNCHER = 5;
/** The oldest runner the broker hands jobs to (v2: private desktop for headless players, version reported on claims). */
export const MIN_RUNNER_LAUNCHER = 2;

/** Why the broker must not queue (or a runner run) a job a client sent with `launcherVersion`, or null. */
export function clientProblem(launcherVersion) {
  const version = Number(launcherVersion ?? 0) || 0;
  if (version >= MIN_CLIENT_LAUNCHER) return null;
  return `stale launcher: this job comes from gpu-run launcher ${version ? `v${version}` : 'v2 or older (it sends no version)'}, the farm needs v${MIN_CLIENT_LAUNCHER}+ `
    + '(an out-of-date checkout can open windows on the user desktop). Pull or rebase your OpenCity worktree on origin/master '
    + 'and run its own scripts/gpu-run.mjs';
}

/** Why the broker must not hand a job to a runner that claims with `launcherVersion`, or null. */
export function runnerProblem(launcherVersion) {
  const version = Number(launcherVersion ?? 0) || 0;
  return version >= MIN_RUNNER_LAUNCHER ? null : `runner launcher ${version ? `v${version}` : 'v1 or older'} is older than v${MIN_RUNNER_LAUNCHER}: update its checkout (it gets no jobs until then)`;
}
/** Where the marker lives in an OpenCity checkout. */
export const LAUNCHER_FILE = 'scripts/lib/launcher-version.mjs';

/** The version a copy of this file declares (0 when the text has no marker). */
export const versionIn = text => Number(/^export const LAUNCHER_VERSION = (\d+);/m.exec(String(text ?? ''))?.[1] ?? 0);

/**
 * The launcher version of the OpenCity checkout at `root`: its marker, else 1 when it has the private-desktop launcher
 * without a marker (85343ba6 .. this file), else 0.
 */
export function checkoutVersion(root) {
  const file = join(root, LAUNCHER_FILE);
  if (existsSync(file)) return versionIn(readFileSync(file, 'utf8'));
  return existsSync(join(root, 'scripts', 'lib', 'private-desktop.ps1')) ? 1 : 0;
}

/**
 * How long the one git process that reads a marker may take (all of it: the ref and the file in one `git cat-file
 * --batch`) before the cached version is used instead. Short on purpose (launcher v5): under full load the old 10 s per
 * `git show`, plus the other git calls, kept a lane waiting half a minute before it failed closed.
 */
export const REF_TIMEOUT_MS = 4_000;
/**
 * How old a cached marker may be when git cannot read the ref in time (launcher v5). Older, the check fails closed: a
 * cached version once let a launcher run while origin had moved to a newer one. A cache entry for the very commit the
 * ref names now (read from the file system, no git) is exact at any age: a commit's files never change.
 */
export const CACHE_MAX_AGE_MS = 30 * 60_000;

/** Where the last marker read from each repo's origin is kept (OPENCITY_LAUNCHER_CACHE overrides it; tests use a temp file). */
export const originCacheFile = (env = process.env) => env.OPENCITY_LAUNCHER_CACHE || join(homedir(), '.opencity', 'launcher-origin.json');

/** The git common dir of the checkout at `root`, read from the file system (no git process): the cache key of its repo. */
export function commonDir(root) {
  const dotGit = join(root, '.git');
  try {
    if (statSync(dotGit).isDirectory()) return resolve(dotGit);
    const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
    if (!gitdir) return resolve(root);
    const dir = isAbsolute(gitdir) ? gitdir : resolve(root, gitdir);
    const common = existsSync(join(dir, 'commondir')) ? readFileSync(join(dir, 'commondir'), 'utf8').trim() : '.';
    return resolve(isAbsolute(common) ? common : join(dir, common));
  } catch { return resolve(root); }
}

/**
 * The commit `ref` (origin/master, refs/remotes/...) names in the repo at `root`, read from the file system (a loose
 * ref, else packed-refs): no git process. null when it cannot be read that way (then git reads it).
 */
export function refShaFromFs(root, ref) {
  const name = ref.startsWith('refs/') ? ref : `refs/remotes/${ref}`;
  const common = commonDir(root);
  try {
    const text = readFileSync(join(common, ...name.split('/')), 'utf8').trim();
    if (/^[0-9a-f]{40}$/.test(text)) return text;
  } catch { /* packed */ }
  try {
    const packed = readFileSync(join(common, 'packed-refs'), 'utf8');
    for (const line of packed.split(/\r?\n/)) {
      if (line.endsWith(` ${name}`) && /^[0-9a-f]{40} /.test(line)) return line.slice(0, 40);
    }
  } catch { /* none */ }
  return null;
}

/**
 * The repo's identity, from its origin URL in .git/config (no git process): `owner/name`, lower case, so every clone and
 * worktree of one GitHub repo on this PC shares the "newest seen" record below. null without an origin.
 */
export function repoId(root) {
  const url = originUrl(root);
  const match = url && /([^/:]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

/** The origin URL in the checkout's .git/config (no git process), or null. */
export function originUrl(root) {
  try { return /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/.exec(readFileSync(join(commonDir(root), 'config'), 'utf8'))?.[1] ?? null; }
  catch { return null; }
}

/** The top folder of the git checkout that holds `dir` (the nearest folder with a .git entry; no git process), or null. */
export function checkoutTop(dir) {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return at;
    if (dirname(at) === at) return null;
  }
}

/**
 * Reads several objects with ONE git process (`git cat-file --batch`): for each spec (`origin/master`,
 * `origin/master:scripts/x.mjs`) { sha, type, text }, or null when it is missing. Throws when git fails or takes longer
 * than `timeout` ms.
 */
export function batchRead(root, specs, timeout) {
  const out = execFileSync('git', ['-C', root, 'cat-file', '--batch'], { windowsHide: true, input: `${specs.join('\n')}\n`, timeout,
    stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1 << 24 });
  const results = [];
  let at = 0;
  for (let i = 0; i < specs.length; i += 1) {
    const end = out.indexOf(0x0a, at);
    if (end < 0) throw new Error(`git cat-file --batch: short output for ${specs[i]}`);
    const header = out.subarray(at, end).toString('utf8');
    at = end + 1;
    const match = /^([0-9a-f]{40,64}) (\w+) (\d+)$/.exec(header);
    if (!match) { results.push(null); continue; } // "<spec> missing" (or ambiguous)
    const size = Number(match[3]);
    results.push({ sha: match[1], type: match[2], text: out.subarray(at, at + size).toString('utf8') });
    at += size + 1;
  }
  return results;
}

/** A commit object's committer time (ms), or 0. */
export const commitTime = text => Number(/^committer .* (\d+) [+-]\d{4}$/m.exec(String(text ?? ''))?.[1] ?? 0) * 1000;

const readCache = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; } };
function writeCache(file, entries) {
  try {
    const cache = readCache(file);
    for (const [key, value] of Object.entries(entries)) cache[key] = value;
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(cache, null, 1)}\n`);
    renameSync(temp, file);
  } catch { /* a cache that cannot be written only costs the fallback */ }
}
const minutes = ms => `${Math.round(ms / 6000) / 10} min`;

/**
 * The marker `file` on `ref` (as last fetched; no network) of the repo at `root`, failing closed. Returns
 * { version, source, problem, latest }:
 *   source 'exact'   the ref names the commit the cache was read from (file system, no git): that commit's version;
 *          'git'     read now with one git process (and cached, with the commit);
 *          'absent'  the ref is there without the file (a ref from before the marker): version 0;
 *          'cache'   git failed or took longer than `timeoutMs`, and the last read of this repo's `ref` is at most
 *                    `maxAgeMs` old: that version (`problem` says so; launchers warn);
 *          'unknown' none of that: version null, `problem` says why; every launcher refuses then.
 * `latest` is the newest marker any checkout of the same GitHub repo on this PC has read from `ref` ({ version, sha,
 * committed, root }, or null): a clone whose own origin/master was never fetched cannot hide a newer launcher.
 */
export function originMarker(root, ref = 'origin/master', file = LAUNCHER_FILE,
  { timeoutMs = REF_TIMEOUT_MS, maxAgeMs = CACHE_MAX_AGE_MS, cacheFile = originCacheFile(), now = Date.now(), read = batchRead,
    refSha = refShaFromFs, repo = repoId(root) } = {}) {
  const key = `${commonDir(root).split('\\').join('/').toLowerCase()}|${ref}|${file}`;
  const latestKey = repo ? `latest|${repo}|${ref}|${file}` : null;
  const cache = readCache(cacheFile);
  const cached = cache[key];
  let latest = latestKey ? cache[latestKey] ?? null : null;
  const sha = refSha(root, ref);
  if (sha && cached?.sha === sha && Number.isFinite(cached?.version)) return { version: cached.version, source: 'exact', problem: null, latest };
  let why;
  try {
    const [commit, blob] = read(root, [ref, `${ref}:${file}`], timeoutMs);
    if (!commit) throw Object.assign(new Error(`there is no ${ref} (never fetched?)`), { missing: true });
    const version = blob ? versionIn(blob.text) : 0;
    const committed = commitTime(commit.text);
    const entries = { [key]: { version, sha: commit.sha, at: now } };
    // The newest commit of this repo's ref seen from any checkout: older commits never replace it (a stale clone), a
    // newer one does, even with a lower marker (a revert).
    if (latestKey && (!latest || committed > (latest.committed ?? 0) || commit.sha === latest.sha)) {
      latest = { version, sha: commit.sha, committed, root: resolve(root), at: now };
      entries[latestKey] = latest;
    }
    if (cached?.sha !== commit.sha || cached?.version !== version || now - (cached?.at ?? 0) > 60_000 || entries[latestKey]) writeCache(cacheFile, entries);
    return { version, source: blob ? 'git' : 'absent', problem: null, latest };
  } catch (error) {
    const stderr = String(error?.stderr ?? '');
    why = error?.missing ? error.message
      : error?.code === 'ETIMEDOUT' || (error?.signal && error?.status == null) ? `git took longer than ${timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`} to read ${ref}:${file}`
        : `git could not read ${ref}:${file} (${stderr.trim().split(/\r?\n/)[0] || error?.code || error?.message || 'unknown error'})`;
  }
  const age = now - (cached?.at ?? 0);
  if (Number.isFinite(cached?.version) && age <= maxAgeMs) {
    return { version: cached.version, source: 'cache', problem: `${why}; using the version read from it ${minutes(age)} ago, v${cached.version}`, latest };
  }
  const stale = Number.isFinite(cached?.version) ? `the last read of ${ref} in ${root} (v${cached.version}) is ${minutes(age)} old, more than ${minutes(maxAgeMs)}`
    : `no earlier read of ${ref} in ${root} is cached`;
  return { version: null, source: 'unknown', problem: `${why}, and ${stale}`, latest };
}

/** The marker on `ref` of the repo at `root` (originMarker's version: exact, from git or the cache), or null when unknown. */
export function refVersion(root, ref = 'origin/master', file = LAUNCHER_FILE, options = {}) {
  return originMarker(root, ref, file, options).version;
}

/** The refusal for an origin marker that could not be read nor taken from the cache (originMarker source 'unknown'). */
export const unknownOriginProblem = (problem, where = 'origin/master') => `cannot tell whether ${where} has a newer launcher: ${problem}. `
  + 'Nothing was started; retry in a minute (git is slow while the disk is busy or a git gc runs), or run git fetch in that checkout first';

/** Where OpenCityUnity keeps its editor launcher's marker (same `export const LAUNCHER_VERSION = n;` line). */
export const UNITY_LAUNCHER_FILE = 'tools/launcher-version.mjs';

/** An OpenCityUnity checkout's editor launcher version: its marker, else 1 with the private-desktop launcher, else 0. */
export function unityCheckoutVersion(root) {
  const file = join(root, UNITY_LAUNCHER_FILE);
  if (existsSync(file)) return versionIn(readFileSync(file, 'utf8'));
  return existsSync(join(root, 'tools', 'private-desktop.ps1')) ? 1 : 0;
}

/**
 * Why this launcher must not start anything, or null. `mine` is this code's version; the others are what was found
 * (null: not known, skipped). `root` is the checkout the job runs in (an OpenCity checkout only), `origin` origin/master's
 * marker, `broker` the broker's, `runners` [{ machine, launcherVersion }] of runners on this machine.
 * Returns { refuse: [messages], warn: [messages] }.
 */
export function launcherProblems({ mine = LAUNCHER_VERSION, here = null, root = null, rootVersion = null, origin = null, originUnknown = null,
  latest = null, broker = null, brokerKnown = false, runners = [] } = {}) {
  const refuse = [];
  const warn = [];
  // Fail closed: an origin marker that could not be read (nor taken from the cache) refuses, it is never skipped.
  if (originUnknown) refuse.push(unknownOriginProblem(originUnknown, `origin/master of ${here ?? 'this checkout'}`));
  const pull = where => `${where} is out of date: pull it (git pull --ff-only, or rebase your branch on origin/master) and run again`;
  // Another clone or worktree of this repo on this PC read a newer origin/master marker than this checkout's (a clone
  // that was never fetched still sees its old origin/master).
  const newest = Number(latest?.version);
  if (Number.isFinite(newest) && newest > mine && newest > (origin ?? 0)) {
    refuse.push(`origin/master had launcher v${newest} at ${String(latest.sha ?? '').slice(0, 10)}${latest.root ? ` (read in ${latest.root})` : ''}, `
      + `this code v${mine}, and this checkout's own origin/master is older: ${pull(here ? `the checkout ${here} (git fetch first)` : 'this checkout (git fetch first)')}`);
  }
  if (rootVersion !== null && rootVersion < mine) {
    refuse.push(`the checkout this job runs in (${root}) has launcher v${rootVersion}${rootVersion ? '' : ' (no private-desktop launcher)'}, `
      + `this gpu-run has v${mine}: ${pull('that checkout')}`);
  }
  if (rootVersion !== null && rootVersion > mine) {
    refuse.push(`the checkout this job runs in (${root}) has launcher v${rootVersion}, newer than the v${mine} of the script you started`
      + `${here ? ` (${here})` : ''}: ${pull('the checkout of that script')}, or run your own checkout's scripts/gpu-run.mjs`);
  }
  if (origin !== null && origin > mine) {
    refuse.push(`origin/master has launcher v${origin}, this code v${mine}: ${pull(here ? `the checkout ${here}` : 'this checkout')}`);
  }
  if (brokerKnown && broker > mine) refuse.push(`the broker runs launcher v${broker}, this code v${mine}: ${pull(here ? `the checkout ${here}` : 'this checkout')}`);
  else if (brokerKnown && broker < mine) {
    warn.push(`the broker runs launcher v${broker || 'none'} (older than this v${mine}): redeploy it from origin/master (docs/GPU_FARM.md "Broker")`);
  }
  for (const runner of runners) {
    const version = Number(runner.launcherVersion ?? 0);
    if (version > mine) refuse.push(`this machine's runner ${runner.machine} has launcher v${version}, this code v${mine}: ${pull(here ? `the checkout ${here}` : 'this checkout')}`);
    else if (version < mine) warn.push(`this machine's runner ${runner.machine} has launcher v${version || 'none'}; it updates itself from origin/master`);
  }
  return { refuse, warn };
}

/**
 * The checks every launcher runs before it starts a job. `here` is the launcher's own checkout, `root` the OpenCity
 * checkout the job runs in (null for a GameSystems or OpenCityUnity job), `health` the broker's /health when one answered,
 * `machine` this machine's runner name, `marker` originMarker (or its result, read once by the caller). Logs warnings;
 * returns the refusal text (one string) or null.
 */
export function checkLauncher({ here, root = null, health = null, machine = null, log = message => console.error(`[launcher] ${message}`), marker = originMarker }) {
  const origin = typeof marker === 'function' ? marker(here) : marker;
  if (origin.source === 'cache') log(`warning: ${origin.problem}`);
  const { refuse, warn } = launcherProblems({
    here, root, rootVersion: root && root !== here ? checkoutVersion(root) : null, origin: origin.version,
    originUnknown: origin.source === 'unknown' ? origin.problem : null, latest: origin.latest ?? null,
    brokerKnown: Boolean(health), broker: Number(health?.launcherVersion ?? 0),
    runners: (health?.runners ?? []).filter(runner => machine && String(runner.machine).toLowerCase() === String(machine).toLowerCase()),
  });
  for (const message of warn) log(`warning: ${message}`);
  if (!refuse.length) return null;
  return `REFUSED (stale launcher, nothing was started): ${refuse.join('; ')}`;
}
